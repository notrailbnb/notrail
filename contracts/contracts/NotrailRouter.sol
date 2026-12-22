// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Permit.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @dev four.meme TokenManager (BSC 0x5c95…762b). Only the two calls the router needs.
interface IFourTokenManager {
    /// Spend exactly `funds` BNB on `token`, deliver the tokens to `to`, revert if fewer than `minAmount`.
    function buyTokenAMAP(address token, address to, uint256 funds, uint256 minAmount) external payable;

    /// Sell `amount` of msg.sender's tokens for BNB paid to msg.sender (`feeRate`/`feeRecipient` unused here: 0 / address(0)).
    function sellToken(uint256 origin, address token, uint256 amount, uint256 minFunds, uint256 feeRate, address feeRecipient)
        external;
}

/// @dev flap.sh Portal (BSC 0xe2ce…9de0). address(0) stands for native BNB. Output goes to msg.sender.
interface IFlapPortal {
    struct ExactInputParams {
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 minOutputAmount;
        bytes permitData;
    }

    function swapExactInput(ExactInputParams calldata params) external payable returns (uint256 outputAmount);
}

/// @dev PancakeSwap V2 router (BSC 0x10ED…024E). Fee-on-transfer variants so tax tokens work.
interface IPancakeV2Router {
    function WETH() external view returns (address);

    function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable;

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

/// @title NotrailRouter
/// @author notrail.fun
/// @notice One call to buy or sell a BNB Chain memecoin on four.meme, flap.sh or PancakeSwap V2, with a small platform fee
///         (capped at 1 % in bytecode) sent to the treasury. Built for notrail's one-time "bag" addresses, but anyone can use it.
/// @dev    Trust model, in short: no proxy, no upgrade, no arbitrary call targets (the three venues are immutable), no token or
///         BNB custody between calls. The owner can only (a) set the fee between 0 and MAX_FEE_BPS, (b) change the treasury,
///         (c) pause and unpause BUYS, (d) hand over ownership. Sells can never be paused or blocked by the owner: if the
///         treasury refuses the fee, the fee is paid to the seller instead. UNAUDITED.
contract NotrailRouter is Ownable2Step, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /// @notice Trading venues. The numeric value is what `buy`/`sell` take and what events carry.
    enum Venue {
        FourMeme, // 0: four.meme bonding curve (BNB-quoted coins)
        Flap, // 1: flap.sh Portal (bonding curve, or its own DEX route once listed)
        PancakeV2 // 2: PancakeSwap V2, token <-> WBNB pair (graduated coins)
    }

    /// @notice Hard ceiling on the platform fee: 100 bps = 1 %. A constant, so no owner action can raise it.
    uint256 public constant MAX_FEE_BPS = 100;
    uint256 private constant BPS = 10_000;
    /// @dev Gas forwarded with the fee transfer, so a hostile treasury cannot burn the caller's gas or block a trade.
    uint256 private constant FEE_GAS = 30_000;

    /// @notice four.meme TokenManager.
    IFourTokenManager public immutable fourTokenManager;
    /// @notice flap.sh Portal.
    IFlapPortal public immutable flapPortal;
    /// @notice PancakeSwap V2 router.
    IPancakeV2Router public immutable pancakeV2Router;
    /// @notice WBNB, read from the PancakeSwap router at deploy time.
    address public immutable wbnb;

    /// @notice Current platform fee in basis points (<= MAX_FEE_BPS).
    uint256 public feeBps;
    /// @notice Where fees go.
    address public treasury;
    /// @notice When true, `buy`/`buyFor` revert. Sells are never affected.
    bool public buysPaused;

    /// @notice A buy went through. `bnbIn` is what the venue spent (msg.value minus fee minus refund).
    event Bought(uint8 indexed venue, address indexed token, uint256 bnbIn, uint256 tokensOut, uint256 fee);
    /// @notice A sell went through. `bnbOut` is what the recipient got after the fee.
    event Sold(uint8 indexed venue, address indexed token, uint256 tokensIn, uint256 bnbOut, uint256 fee);
    event FeeBpsChanged(uint256 feeBps);
    event TreasuryChanged(address treasury);
    event BuysPaused(bool paused);

    error ZeroAddress();
    error ZeroAmount();
    error FeeTooHigh();
    error BuysArePaused();
    error BadToken();
    error BadRecipient();
    error TooLittleReceived(uint256 received, uint256 minimum);
    error BnbTransferFailed();
    error UnexpectedSender();

    /// @param owner_      initial owner (should be a wallet the deployer key does not control)
    /// @param treasury_   fee recipient
    /// @param feeBps_     initial fee, <= MAX_FEE_BPS
    /// @param fourTokenManager_ four.meme TokenManager
    /// @param flapPortal_ flap.sh Portal
    /// @param pancakeV2Router_ PancakeSwap V2 router (WBNB is read from it)
    constructor(
        address owner_,
        address treasury_,
        uint256 feeBps_,
        address fourTokenManager_,
        address flapPortal_,
        address pancakeV2Router_
    ) Ownable(owner_) {
        if (treasury_ == address(0) || fourTokenManager_ == address(0) || flapPortal_ == address(0) || pancakeV2Router_ == address(0)) {
            revert ZeroAddress();
        }
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        fourTokenManager = IFourTokenManager(fourTokenManager_);
        flapPortal = IFlapPortal(flapPortal_);
        pancakeV2Router = IPancakeV2Router(pancakeV2Router_);
        wbnb = IPancakeV2Router(pancakeV2Router_).WETH();
        if (wbnb == address(0)) revert ZeroAddress();
        treasury = treasury_;
        feeBps = feeBps_;
        emit TreasuryChanged(treasury_);
        emit FeeBpsChanged(feeBps_);
    }

    // ───────────────────────────────────────────── buy ─────────────────────────────────────────────

    /// @notice Buy `token` with all of msg.value (minus the fee); tokens go to msg.sender.
    /// @param venue  0 four.meme, 1 flap, 2 PancakeSwap V2
    /// @param token  the memecoin
    /// @param minOut minimum tokens msg.sender must actually receive (measured, so transfer taxes count against it)
    /// @return tokensOut tokens received by msg.sender
    function buy(Venue venue, address token, uint256 minOut) external payable returns (uint256 tokensOut) {
        return _buy(venue, token, minOut, msg.sender);
    }

    /// @notice Same as `buy`, but the tokens go to `to`. Unspent BNB is still refunded to msg.sender.
    function buyFor(Venue venue, address token, uint256 minOut, address to) external payable returns (uint256 tokensOut) {
        return _buy(venue, token, minOut, to);
    }

    function _buy(Venue venue, address token, uint256 minOut, address to) internal nonReentrant returns (uint256 tokensOut) {
        if (buysPaused) revert BuysArePaused();
        if (msg.value == 0) revert ZeroAmount();
        if (to == address(0) || to == address(this)) revert BadRecipient();
        if (token == address(0) || token == wbnb || token.code.length == 0) revert BadToken();

        uint256 fee = (msg.value * feeBps) / BPS;
        uint256 net = msg.value - fee;
        uint256 bnbBefore = address(this).balance - msg.value; // anything not ours (normally 0) is left untouched
        uint256 toBefore = IERC20(token).balanceOf(to);

        if (venue == Venue.FourMeme) {
            fourTokenManager.buyTokenAMAP{value: net}(token, to, net, minOut);
        } else if (venue == Venue.Flap) {
            uint256 held = IERC20(token).balanceOf(address(this));
            flapPortal.swapExactInput{value: net}(
                IFlapPortal.ExactInputParams({inputToken: address(0), outputToken: token, inputAmount: net, minOutputAmount: minOut, permitData: ""})
            );
            uint256 got = IERC20(token).balanceOf(address(this)) - held; // the Portal pays msg.sender: forward it
            if (got != 0) IERC20(token).safeTransfer(to, got);
        } else {
            pancakeV2Router.swapExactETHForTokensSupportingFeeOnTransferTokens{value: net}(minOut, _path(wbnb, token), to, block.timestamp);
        }

        tokensOut = IERC20(token).balanceOf(to) - toBefore;
        if (tokensOut == 0 || tokensOut < minOut) revert TooLittleReceived(tokensOut, minOut);

        // A venue may hand back BNB it did not use (four.meme returns rounding dust, more if the curve fills up).
        // The fee shrinks in proportion, so it is only ever charged on what was actually spent.
        uint256 refund = address(this).balance - bnbBefore - fee;
        uint256 spent = net - refund;
        if (refund != 0) {
            uint256 adjusted = (fee * spent) / net;
            refund += fee - adjusted;
            fee = adjusted;
        }
        if (fee != 0 && !_payFee(fee)) refund += fee; // treasury refused: no fee taken
        if (refund != 0) _sendBnb(msg.sender, refund);

        emit Bought(uint8(venue), token, spent, tokensOut, fee);
    }

    // ───────────────────────────────────────────── sell ─────────────────────────────────────────────

    /// @notice Sell `amount` of msg.sender's `token` for BNB; BNB minus the fee goes to `to`. Needs a prior approve.
    ///         Never pausable.
    /// @param venue  0 four.meme, 1 flap, 2 PancakeSwap V2
    /// @param token  the memecoin
    /// @param amount tokens to pull from msg.sender
    /// @param minOut minimum BNB `to` must receive after the fee
    /// @param to     BNB recipient (e.g. a NEAR Intents deposit address, so proceeds leave in the same tx)
    /// @return bnbOut BNB sent to `to`
    function sell(Venue venue, address token, uint256 amount, uint256 minOut, address to) external returns (uint256 bnbOut) {
        return _sell(venue, token, amount, minOut, to);
    }

    /// @notice `sell` with an EIP-2612 permit instead of a separate approve (only for tokens that implement permit).
    ///         The permit call is wrapped in try/catch so a front-run permit does not block the sell.
    function sellWithPermit(
        Venue venue,
        address token,
        uint256 amount,
        uint256 minOut,
        address to,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external returns (uint256 bnbOut) {
        try IERC20Permit(token).permit(msg.sender, address(this), amount, deadline, v, r, s) {} catch {}
        return _sell(venue, token, amount, minOut, to);
    }

    function _sell(Venue venue, address token, uint256 amount, uint256 minOut, address to) internal nonReentrant returns (uint256 bnbOut) {
        if (amount == 0) revert ZeroAmount();
        if (to == address(0) || to == address(this)) revert BadRecipient();
        if (token == address(0) || token == wbnb || token.code.length == 0) revert BadToken();

        IERC20 t = IERC20(token);
        uint256 held = t.balanceOf(address(this));
        t.safeTransferFrom(msg.sender, address(this), amount);
        uint256 got = t.balanceOf(address(this)) - held; // after any transfer tax
        if (got == 0) revert ZeroAmount();
        uint256 bnbBefore = address(this).balance;

        address spender;
        if (venue == Venue.FourMeme) {
            spender = address(fourTokenManager);
            t.forceApprove(spender, got);
            fourTokenManager.sellToken(0, token, got, 0, 0, address(0));
        } else if (venue == Venue.Flap) {
            spender = address(flapPortal);
            t.forceApprove(spender, got);
            flapPortal.swapExactInput(
                IFlapPortal.ExactInputParams({inputToken: token, outputToken: address(0), inputAmount: got, minOutputAmount: 0, permitData: ""})
            );
        } else {
            spender = address(pancakeV2Router);
            t.forceApprove(spender, got);
            pancakeV2Router.swapExactTokensForETHSupportingFeeOnTransferTokens(got, 0, _path(token, wbnb), address(this), block.timestamp);
        }
        if (t.allowance(address(this), spender) != 0) t.forceApprove(spender, 0);
        uint256 left = t.balanceOf(address(this)) - held; // a venue that took less than offered: give the rest back
        if (left != 0) t.safeTransfer(msg.sender, left);

        uint256 gross = address(this).balance - bnbBefore;
        uint256 fee = (gross * feeBps) / BPS;
        if (fee != 0 && !_payFee(fee)) fee = 0; // a treasury that refuses the fee must never block an exit
        bnbOut = gross - fee;
        if (bnbOut < minOut) revert TooLittleReceived(bnbOut, minOut);
        _sendBnb(to, bnbOut);

        emit Sold(uint8(venue), token, got - left, bnbOut, fee);
    }

    // ───────────────────────────────────────────── owner ─────────────────────────────────────────────

    /// @notice Set the fee. Cannot exceed MAX_FEE_BPS (1 %).
    function setFeeBps(uint256 feeBps_) external onlyOwner {
        if (feeBps_ > MAX_FEE_BPS) revert FeeTooHigh();
        feeBps = feeBps_;
        emit FeeBpsChanged(feeBps_);
    }

    /// @notice Change the fee recipient.
    function setTreasury(address treasury_) external onlyOwner {
        if (treasury_ == address(0)) revert ZeroAddress();
        treasury = treasury_;
        emit TreasuryChanged(treasury_);
    }

    /// @notice Pause or resume BUYS. Sells are not affected, ever.
    function setBuysPaused(bool paused) external onlyOwner {
        buysPaused = paused;
        emit BuysPaused(paused);
    }

    // ───────────────────────────────────────────── internals ─────────────────────────────────────────────

    /// @dev Accept BNB only from the venues and WBNB (swap proceeds and refunds), never as a deposit.
    receive() external payable {
        if (
            msg.sender != address(fourTokenManager) && msg.sender != address(flapPortal) && msg.sender != address(pancakeV2Router)
                && msg.sender != wbnb
        ) revert UnexpectedSender();
    }

    function _payFee(uint256 fee) private returns (bool ok) {
        (ok,) = treasury.call{value: fee, gas: FEE_GAS}("");
    }

    function _sendBnb(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert BnbTransferFailed();
    }

    function _path(address from, address to) private pure returns (address[] memory p) {
        p = new address[](2);
        p[0] = from;
        p[1] = to;
    }
}
