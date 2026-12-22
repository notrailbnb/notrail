# NotrailRouter (notrail.fun) — BNB Chain

One contract, one call. A one-time "bag" address calls `buy` to buy a memecoin on **four.meme**, **flap.sh** or
**PancakeSwap V2**, and later calls `sell` to sell it and send the BNB straight to any address (for notrail: a NEAR
Intents deposit address, so the proceeds leave the bag in the same transaction). A small platform fee (default
0.30 %, hard cap 1 %) goes to the treasury.

> **Unaudited.** Written and tested by the notrail team; no third-party audit. Use small amounts.
> notrail is an independent project, not affiliated with or endorsed by BNB Chain, four.meme, flap.sh or PancakeSwap.

- Source: [`contracts/NotrailRouter.sol`](contracts/NotrailRouter.sol) (MIT, solc 0.8.24, optimizer 200, viaIR, cancun)
- Deployment record: `deployments/bsc-notrail.json` (written by `scripts/deploy.js` once deployed)
- Gas measured on a BSC mainnet fork: [`test-fork/gas-report.json`](test-fork/gas-report.json)

## Functions

| Function | Who | What it does |
|---|---|---|
| `buy(venue, token, minOut)` payable | anyone | Takes `feeBps` of `msg.value` for the treasury, buys `token` with the rest on `venue`, tokens go to `msg.sender`. Reverts if `msg.sender` receives fewer than `minOut` tokens (measured as a balance difference, so transfer taxes count). Unspent BNB a venue returns is refunded to `msg.sender` and the fee shrinks in proportion. |
| `buyFor(venue, token, minOut, to)` payable | anyone | Same, tokens go to `to`. |
| `sell(venue, token, amount, minOut, to)` | anyone | Pulls `amount` tokens from `msg.sender` (needs a prior `approve` to the router), sells them on `venue`, takes `feeBps` of the BNB for the treasury, sends the rest to `to`. Reverts if `to` would get less than `minOut` BNB. Tokens a venue did not take go back to `msg.sender`; the router's approval to the venue is reset to 0. **Never pausable.** |
| `sellWithPermit(venue, token, amount, minOut, to, deadline, v, r, s)` | anyone | `sell` with an EIP-2612 permit instead of a separate approve. Only for tokens that implement permit (most memecoins don't — then use approve + `sell`). The permit is in try/catch so a front-run permit can't block the sell. |
| `setFeeBps(bps)` | owner | `0 … MAX_FEE_BPS (100)`. |
| `setTreasury(addr)` | owner | New fee recipient, non-zero. |
| `setBuysPaused(bool)` | owner | Pauses / resumes **buys only**. |
| `transferOwnership` / `acceptOwnership` / `renounceOwnership` | owner | OpenZeppelin `Ownable2Step` (two-step hand-over). |
| views | — | `feeBps`, `treasury`, `buysPaused`, `MAX_FEE_BPS`, `fourTokenManager`, `flapPortal`, `pancakeV2Router`, `wbnb`, `owner`, `pendingOwner`. |

`venue`: `0` = four.meme, `1` = flap.sh, `2` = PancakeSwap V2.

Events (no identity data beyond what the transaction itself shows):
`Bought(uint8 venue, address token, uint256 bnbIn, uint256 tokensOut, uint256 fee)`,
`Sold(uint8 venue, address token, uint256 tokensIn, uint256 bnbOut, uint256 fee)`,
`FeeBpsChanged`, `TreasuryChanged`, `BuysPaused`.

### How each venue is called

| Venue | Buy | Sell |
|---|---|---|
| four.meme (`0x5c95…762b` TokenManager) | `buyTokenAMAP(token, to, funds, minAmount)` — four.meme delivers the tokens **straight to the bag** | router `transferFrom`s the bag's tokens, approves the TokenManager, `sellToken(0, token, amount, 0, 0, 0x0)`; BNB comes back to the router |
| flap.sh (`0xe2ce…9de0` Portal) | `swapExactInput({BNB → token})`; the Portal pays the router, the router forwards the tokens to the bag in the same call | router pulls, approves the Portal, `swapExactInput({token → BNB})` |
| PancakeSwap V2 (`0x10ED…024E`) | `swapExactETHForTokensSupportingFeeOnTransferTokens` with `to = bag` | router pulls, approves, `swapExactTokensForETHSupportingFeeOnTransferTokens` to the router |

## Trust model (what the owner can and cannot do)

The owner (`0x9AA6…2940`, the project owner's own wallet; the deployer key `0xCEA1…e5F4` holds no role) **can**:
- set the fee anywhere from 0 to 1 % (the 1 % cap is a constant in the bytecode);
- change the treasury;
- pause and resume buys;
- hand over or renounce ownership (if renounced while buys are paused, buys stay paused forever — sells still work).

The owner **cannot**:
- pause, block or tax sells beyond the 1 % cap. If the treasury refuses BNB (or burns gas), the fee transfer gets only
  30 000 gas and on failure the fee is simply not taken — the seller gets it. A hostile treasury can at most add
  ~30k gas to a trade;
- move anyone's tokens or BNB: there is no withdraw, sweep, rescue, arbitrary call, delegatecall, proxy or upgrade;
- change the venues: the three venue addresses and WBNB are immutables set at deploy time;
- receive deposits: plain BNB transfers to the router revert (`receive` only accepts BNB from the three venues and WBNB).

Custody: the router holds tokens and BNB only inside a single `buy`/`sell` call. Tests assert the router's BNB and
token balances are 0 after every call on every venue. `buy`/`sell` are `nonReentrant`.

## What works on the BSC fork (live mainnet state, 2026-12-22, block ≈140 856 900)

`npm run test:fork` forks BSC at the latest block, finds live coins from recent on-chain events (four.meme
`TokenPurchase`, flap `TokenBought` / `LaunchedToDEX`, PancakeSwap V2 `getPair` with > 2 BNB of WBNB) and runs a real
round trip from a **fresh random EOA** funded with `hardhat_setBalance`: `buy` 0.05 BNB → `approve` → `sell` all to a
second fresh address. Every test asserts: fee to the treasury = 0.30 %, tokens to the bag = event, BNB at `to` = event,
router keeps 0 BNB / 0 tokens / 0 allowance.

| Path (coin used in the run) | buy gas | approve gas | sell gas | total |
|---|---:|---:|---:|---:|
| four.meme curve, BNB-quoted ($TNFT `0x8cda…ffff`) | 431 703 | 49 111 | 435 896 | 916 710 |
| four.meme, same coin, **direct from the bag, no router** (baseline) | 392 393 | 49 111 | 245 692 | 687 196 |
| four.meme USDT-quoted coin, **direct via Helper3, no router** ($牛马 `0x6aaf…ffff`) | ≈544 000 | 49 111 | ≈514 000 | ≈1 108 000 |
| flap.sh curve, no tax (`0xa653…8888`) | 233 964 | 48 996 | 258 929 | 541 889 |
| flap.sh curve, 3 % buy/sell tax (`0xb682…7777`) | 381 566 – 432 866 | 48 996 | 391 479 | ≈822 000 – 873 000 |
| PancakeSwap V2, graduated four.meme coin, plain ERC-20 (`0x610f…ffff`) | 191 940 | 49 123 | 463 613 | 704 676 |
| PancakeSwap V2, graduated flap coin with 3 % transfer tax (`0x34c8…7777`) | 226 611 | 48 984 | 298 041 | 573 636 |
| Deploy NotrailRouter | 1 898 653 | | | |

Also on the fork: an impossible `minOut` reverts and leaves no BNB in the router; with buys paused by the real owner
address (impersonated), bags still sell on all three venues.

**How much BNB a bag needs** (for the web): `buy amount + gas`, where gas for the whole life of a bag is
buy + approve + sell ≤ **1 000 000 gas** on the router paths above (≤ 1 150 000 on the Helper3 path), plus 21 000 if
the leftover dust is swept. At the live 0.05 gwei that is ≈ 0.00005 BNB; budget `1 200 000 × gasPrice × 2` (≈ 0.00012
BNB at 0.05 gwei) to survive a price spike. Suggested gas limits: buy 650 000, approve 80 000, sell 700 000. Taxed
coins vary between runs (flap's tax dispatch sometimes swaps inside the trade).

### Limits and what does not go through the router

- **four.meme coins quoted in something other than BNB** (USDT, USD1, …): the TokenManager wants the quote token, not
  BNB, so `buy(0, …)` reverts. four.meme's Helper3 (`0xf251…6034`) can do BNB → quote → coin (`buyWithEth`) and back
  (`sellForEth`), and the fork test proves it works **directly from the bag** (approval goes to the **TokenManager**, not
  to Helper3). Called from a contract, `sellForEth` failed ("ERC20: insufficient allowance") however the router approved,
  so the router does not offer it rather than fake it. The engine trades these coins directly from the bag (no
  platform fee). Some quotes have no Helper3 route at all ("Empty Path", seen for `0xd25b…EF71`).
- four.meme's third-party sell `sellToken(origin, token, from, …)` reverts `Not holder` for any caller other than the
  holder, so the router uses the plain sell of its own (just-pulled) balance. Proven on the fork: four.meme curve tokens
  **can** be `transferFrom`'d by a contract and sold by it.
- **After graduation** four.meme / flap coins trade on PancakeSwap: use venue 2. Coins that graduated to PancakeSwap
  V3 / Infinity are not supported by this router.
- **Tax / fee-on-transfer tokens** work (balance-difference accounting everywhere), but the tax is paid on every hop
  including bag → router on sells; `minOut` is what you actually get.
- **flap coins quoted in a non-BNB token** go through the Portal's own BNB → quote route only when flap enables it
  for that coin (`getTokenV8` word 10); otherwise the Portal reverts. Not covered by the fork test.
- **MEV / sandwiches**: BSC is public mempool. `minOut` is the only protection; the engine must set it from a fresh
  quote (four.meme Helper3 `tryBuy`/`trySell`, flap `quoteExactInput`, PancakeSwap `getAmountsOut`) with a tight
  slippage. There is no deadline parameter (PancakeSwap gets `block.timestamp`), so a transaction stuck in the mempool
  executes at whatever price still satisfies `minOut`.
- **Privacy**: the router adds no identity data, but every bag that uses it is recognisable as a notrail bag (same
  contract), and everything a bag does is public. The router hides nothing by itself; the unlinking happens upstream
  (NEAR Confidential Intents / shielded ZEC), see the notrail threat model.
- Four.meme / flap can change their contracts (both are upgradeable proxies). If they change a function the router
  calls, that venue's path breaks until a new router is deployed; sells on other venues are unaffected.

## Run it

```bash
npm test            # 32 local unit tests with mock venues (fees, cap, pause, reentrancy, refunds, access control)
npm run test:fork   # 9 BSC-mainnet-fork tests (needs internet; BSC_FORK_RPC=<rpc> to change the RPC)
                    # pin coins: FOUR_TOKEN / FOUR_USDT_TOKEN / FLAP_TOKEN / FLAP_TAX_TOKEN / V2_TOKEN / V2_TAX_TOKEN
```

No `npm install` in this repo checkout on the build box: `node_modules` is a junction to a shared hardhat 2.29 /
OpenZeppelin 5.6 install. Anywhere else: `npm i -D hardhat@2.29 @nomicfoundation/hardhat-toolbox @openzeppelin/contracts@5.6`.

## Deploy and verify

```bash
npx hardhat run scripts/deploy.js --network bsc                    # DRY RUN: predicted address, gas, cost, balance
NOTRAIL_FORK=1 CONFIRM_MAINNET=1 npx hardhat run scripts/deploy.js # rehearsal on a local fork
CONFIRM_MAINNET=1 npx hardhat run scripts/deploy.js --network bsc  # real deploy (owner's go only)
node scripts/verify-sourcify.js bsc                                # Sourcify (exact build-info match)
npx hardhat verify --network bsc <address> <args from deployments/bsc-notrail.json>   # BscScan (ETHERSCAN_API_KEY)
```

Dry run on 2026-12-22: deployer `0xCEA1b431ed41A4A4B0508d5aeD9344367f88e5F4`, nonce 0, predicted router address
`0x3f179B1F3D5362634c19d5aF913C273423A73560`, ≈1 915 000 gas ≈ 0.000096 BNB at 0.05 gwei (0.000124 BNB with the 30 %
buffer). The deployer key is read from `~/.codex/private/zhh/deployer.env` in-process and never printed. Constructor:
`(owner = treasury = 0x9AA6…2940, feeBps = 30, four.meme TokenManager, flap Portal, PancakeSwap V2 router)`.

## Files

- `contracts/NotrailRouter.sol` — the router
- `contracts/mocks/Mocks.sol` — test-only mock venues / tokens / hostile treasuries (never deployed)
- `test/router.test.js` — unit tests · `test-fork/router.fork.js` — BSC fork tests · `test-fork/gas-report.json` — measured gas
- `scripts/deploy.js`, `scripts/verify-sourcify.js`, `scripts/lib/bsc.js` (venue addresses + roles)

MIT licence.
