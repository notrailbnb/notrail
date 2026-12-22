# notrail

**Buy memecoins on BNB Chain without leaving a trail back to you.**
Live: https://notrail.fun · X: [@notrail_fun](https://x.com/notrail_fun) · Built for the BNB Chain Privacy Hackathon.

**Videos:** [2:37 pitch](https://notrail.fun/media/notrail-pitch.mp4) · [30 s launch film](https://notrail.fun/media/notrail-film.mp4) · [vertical cut](https://notrail.fun/media/notrail-film-vertical.mp4)

<img src="web/og.png" width="600" alt="notrail: a dotted trail from your wallet to a coin, zipped shut by Zip">

On BNB Chain every buy is public. When you buy a four.meme or flap.sh coin, people see your wallet, your
history and your size, and copy-trade you or dump on you. A fresh wallet doesn't fix that: you fund it from
your main wallet or an exchange, and that funding transfer is the link.

notrail buys from a **fresh one-time address (a "bag")** that is funded through NEAR Intents from **shielded
ZEC** (NoirWallet) — so the bag has never met your wallet.

```
NoirWallet (shielded ZEC) ──► NEAR Intents 1Click ──► fresh bag on BNB Chain ──► four.meme / flap.sh / PancakeSwap
        ▲                                                     │
        └──────────── sell → BNB → back to ZEC / any address ◄┘
```

## What is hidden, and what is not

| | Who can see it |
|---|---|
| Which wallet / ZEC funded the bag | Hidden when you pay with shielded ZEC (the sender is inside the Zcash shielded pool) |
| Your pocket secret and bag keys | Only your browser. Never sent to any server. |
| Everything the bag does on BNB Chain | **Public** — it is a normal address. Nobody knows it is yours. |
| The swap on NEAR (public mode) | **Public** on NEAR. Deposit and payout can be paired by amount and time → notrail offers a random delay and splitting into several bags, and warns on same-size/same-minute patterns. |
| Confidential mode (NEAR Confidential Intents) | Swaps settle on NEAR's private shard. NEAR describes this as access control, not cryptography: shard operators can read state, solvers see intents. Needs a 1Click partner key; the server switches automatically when one is present. |
| Your IP | Visible to RPCs/APIs unless you route through the Nym mixnet (optional, see docs/RESEARCH.md §6). |
| That a bag used the NotrailRouter | Public. The more people use notrail, the bigger the crowd a bag hides in. |

Full plain-words threat model: [web/threat-model.html](web/threat-model.html) (live at https://notrail.fun/threat-model).
notrail is **not a mixer**: it never pools or holds other people's money; every bag belongs to one user and is
funded only by that user.

## Verify it

| Thing | Where |
|---|---|
| NotrailRouter (BSC) | [`0x3f179B1F3D5362634c19d5aF913C273423A73560`](https://bscscan.com/address/0x3f179B1F3D5362634c19d5aF913C273423A73560#code) — source verified on [Sourcify](https://repo.sourcify.dev/56/0x3f179B1F3D5362634c19d5aF913C273423A73560) (exact match) |
| Deploy tx | [`0xc9e4e0f5…6eee`](https://bscscan.com/tx/0xc9e4e0f519a91c353aad3acfe0ca3cacff756e180b5203a41d4f4c451ea46eee), block 140865197 |
| Owner / fee treasury | `0x9AA65D42656459cDc22243C194d9EFcF84D62940` |
| Router rules | fee 0.30 %, hard cap 1 % in bytecode; owner can only change fee ≤ cap, treasury, and pause **buys**. Sells can never be paused. No proxy, no custody, fixed venue addresses. |
| Every user action | The app keeps a per-bag receipt (ZEC txid, 1Click deposit + status, BSC txs) with explorer links, exportable as JSON. |

## Repository

| Folder | What |
|---|---|
| `contracts/` | `NotrailRouter.sol` (buy / sell on four.meme, flap.sh, PancakeSwap V2 in one call), Hardhat tests + BSC mainnet-fork tests, deploy + Sourcify scripts. [README](contracts/README.md) |
| `engine/` | Browser + node ES modules: pocket key & HD bags (`keys.mjs`), NEAR 1Click client (`oneclick.mjs`), BSC venue reader/trader (`bsc.mjs`), NoirWallet bridge (`noir.mjs`), the flow state machine (`flow.mjs`), server-side 1Click proxy (`server-proxy.mjs`). |
| `server/` | Dependency-free node server: static site, `/api/config`, `/api/1click/*` proxy (partner key stays server-side, no logs), `/api/coin/:address`. |
| `web/` | The site and app (vanilla HTML/CSS/ES modules, no build step, no CDN). |
| `docs/RESEARCH.md` | Integration research with live evidence: NEAR Intents (incl. confidential), NoirWallet, four.meme / flap / PancakeSwap / OpenFour, Nym. |
| `video/film/`, `video/pitch/` | Launch film and hackathon pitch sources (HTML timeline → frames → ffmpeg). Pitch receipts are filled from `video/pitch/evidence.json`. |
| `deploy/ship.sh` | How notrail.fun is deployed. |

## Run it

Node 24.

```bash
# engine (30 offline tests; LIVE=1 adds read-only mainnet + 1Click checks)
node --test engine/test/*.test.mjs

# server (24 tests) and web bridge (12 tests)
node --test server/test/*.test.mjs
cd web && npm test && cd ..

# site locally → http://127.0.0.1:4690  (public mode without a partner key; /app?demo = simulated pocket)
node server/server.mjs

# contracts: 32 unit tests + 9 BSC mainnet-fork tests
cd contracts && npm install && npx hardhat test && npm run test:fork
```

Optional env for the server: `ONECLICK_API_KEY` (NEAR Intents partner key → confidential mode, fees), `APP_FEE_BPS`.

## Status (honest)

- **Live:** site, app in public mode (real coin data, real round-trip simulation on mainnet state, real 1Click quotes), NotrailRouter on BSC mainnet.
- **Written and mock-tested, first mainnet run pending:** deposit → bag funding → buy → sell → cash-out with real money.
- **Needs a partner key:** NEAR Confidential Intents pocket.
- **Optional / next:** Nym mixnet routing for every RPC/API call; OpenFour Hub module.
- Unaudited. Use small amounts.

## Hackathon tracks

Shielded Labs × NoirWallet (ZEC → BNB Chain) · NEAR Intents — Confidential Intents · Four.meme — Private Moves, Public Memes.

## License

MIT — see [LICENSE](LICENSE). Third-party: ethers v6 (MIT, `web/vendor/`), OpenZeppelin Contracts (MIT),
fonts Mochiy Pop One, Figtree, JetBrains Mono (SIL OFL, `web/fonts/`).

notrail is an independent project. Not affiliated with or endorsed by BNB Chain, NEAR, Zcash, Shielded Labs,
NoirWallet, Nym, four.meme or flap.sh.
