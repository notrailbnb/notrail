// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

// TEST-ONLY mocks for the local unit tests. Never deployed to a live network.

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Permit} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";

interface IRouterLike {
    function sell(uint8 venue, address token, uint256 amount, uint256 minOut, address to) external returns (uint256);
    function buy(uint8 venue, address token, uint256 minOut) external payable returns (uint256);
}

/// Mintable ERC-20 with EIP-2612 permit, an optional transfer tax and an optional re-entry hook.
contract MockToken is ERC20Permit {
    uint256 public taxBps; // taken on every transfer that is not a mint/burn, burned
    address public reenterTarget; // if set, the next transfer re-enters this router
    uint8 public reenterMode; // 1 = sell, 2 = buy

    constructor(string memory n) ERC20(n, n) ERC20Permit(n) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        _burn(from, amount);
    }

    function setTax(uint256 bps) external {
        taxBps = bps;
    }

    function setReenter(address target, uint8 mode) external {
        reenterTarget = target;
        reenterMode = mode;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (reenterTarget != address(0)) {
            address t = reenterTarget;
            uint8 m = reenterMode;
            reenterTarget = address(0);
            if (m == 1) IRouterLike(t).sell(0, address(this), 1, 0, address(1));
            else IRouterLike(t).buy{value: 0}(0, address(this), 0);
        }
        if (taxBps != 0 && from != address(0) && to != address(0)) {
            uint256 tax = (value * taxBps) / 10_000;
            super._update(from, address(0), tax);
            value -= tax;
        }
        super._update(from, to, value);
    }
}

/// four.meme TokenManager stand-in: 1 wei BNB = `rate` token units; can hand back `refundWei` on each buy.
contract MockFourTM {
    uint256 public rate = 1000;
    uint256 public refundWei;

    function setRefund(uint256 w) external {
        refundWei = w;
    }

    function buyTokenAMAP(address token, address to, uint256 funds, uint256 minAmount) external payable {
        require(msg.value == funds, "funds");
        uint256 spend = funds - refundWei;
        uint256 out = spend * rate;
        require(out >= minAmount, "Slippage");
        MockToken(token).mint(to, out);
        if (refundWei != 0) {
            (bool ok,) = msg.sender.call{value: refundWei}("");
            require(ok, "refund");
        }
    }

    function sellToken(uint256, address token, uint256 amount, uint256 minFunds, uint256, address) external {
        require(MockToken(token).transferFrom(msg.sender, address(this), amount), "tf");
        MockToken(token).burn(address(this), amount);
        uint256 funds = amount / rate;
        require(funds >= minFunds, "Slippage");
        (bool ok,) = msg.sender.call{value: funds}("");
        require(ok, "pay");
    }

    receive() external payable {}
}

/// flap Portal stand-in. `takeBps` < 10000 makes it pull only part of the input (to test leftovers).
contract MockFlapPortal {
    struct ExactInputParams {
        address inputToken;
        address outputToken;
        uint256 inputAmount;
        uint256 minOutputAmount;
        bytes permitData;
    }

    uint256 public rate = 1000;
    uint256 public takeBps = 10_000;

    function setTakeBps(uint256 b) external {
        takeBps = b;
    }

    function swapExactInput(ExactInputParams calldata p) external payable returns (uint256 out) {
        if (p.inputToken == address(0)) {
            require(msg.value == p.inputAmount, "value");
            out = p.inputAmount * rate;
            require(out >= p.minOutputAmount, "slippage");
            MockToken(p.outputToken).mint(msg.sender, out);
        } else {
            uint256 take = (p.inputAmount * takeBps) / 10_000;
            require(MockToken(p.inputToken).transferFrom(msg.sender, address(this), take), "tf");
            out = take / rate;
            require(out >= p.minOutputAmount, "slippage");
            (bool ok,) = msg.sender.call{value: out}("");
            require(ok, "pay");
        }
    }

    receive() external payable {}
}

/// PancakeSwap V2 router stand-in (only the fee-on-transfer swap pair + WETH()).
contract MockV2Router {
    address public immutable WETH;
    uint256 public rate = 1000;

    constructor(address weth) {
        WETH = weth;
    }

    function swapExactETHForTokensSupportingFeeOnTransferTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
    {
        require(deadline >= block.timestamp, "EXPIRED");
        require(path.length == 2 && path[0] == WETH, "path");
        uint256 before = MockToken(path[1]).balanceOf(to);
        MockToken(path[1]).mint(to, msg.value * rate);
        require(MockToken(path[1]).balanceOf(to) - before >= amountOutMin, "INSUFFICIENT_OUTPUT_AMOUNT");
    }

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external {
        require(deadline >= block.timestamp, "EXPIRED");
        require(path.length == 2 && path[1] == WETH, "path");
        uint256 before = MockToken(path[0]).balanceOf(address(this));
        require(MockToken(path[0]).transferFrom(msg.sender, address(this), amountIn), "tf");
        uint256 got = MockToken(path[0]).balanceOf(address(this)) - before;
        uint256 out = got / rate;
        require(out >= amountOutMin, "INSUFFICIENT_OUTPUT_AMOUNT");
        (bool ok,) = to.call{value: out}("");
        require(ok, "pay");
    }

    receive() external payable {}
}

/// A treasury that refuses BNB (to prove a hostile treasury cannot block sells).
contract RejectingTreasury {
    receive() external payable {
        revert("no");
    }
}

/// A treasury that burns all forwarded gas (FEE_GAS cap must contain it).
contract GasBurningTreasury {
    receive() external payable {
        while (true) {}
    }
}

/// A recipient that refuses BNB.
contract RejectingRecipient {
    function approveAndSell(address router, address token, uint256 amount) external {
        MockToken(token).approve(router, amount);
        IRouterLike(router).sell(0, token, amount, 0, address(this));
    }
}
