# notrail — HackQuest submission (BNB Chain Privacy Hackathon)

## Project name
notrail

## One-line intro (short)
Buy memecoins on BNB Chain without leaving a trail back to you.

## Links
- Code: https://github.com/notrailbnb/notrail
- App: https://notrail.fun
- Pitch video (2:37): https://notrail.fun/media/notrail-pitch.mp4
- X post: (link to the pinned launch post on @notrail_fun)

## Tracks
- Shielded Labs × NoirWallet — Bringing ZEC to BNB Chain
- NEAR Intents — Confidential Intents (nomination: confidential DeFi)
- Four.meme — Private Moves, Public Memes

## Images
1-hero.png · 2-how-it-works.png · 3-who-sees-what.png · 4-built-to-be-checked.png (1280×720)

## Description

**Problem.** On BNB Chain every memecoin buy is public. The moment you buy a four.meme or flap.sh coin,
copy-bots, trackers and whales see your wallet, your history and your size. A fresh wallet doesn't fix it:
you fund it from your main wallet or an exchange, and that funding transfer is the link.

**What notrail does.** notrail buys from a fresh one-time address (a "bag") that has never met your wallet.
1. Make a pocket: a key is generated in your browser and saved as a file. No account, no email; nothing
   secret reaches our server.
2. Pay with shielded ZEC from NoirWallet (Zcash Wallet Adapter). NEAR Intents 1Click swaps it to BNB and pays
   a fresh bag derived from your key.
3. The bag buys on four.meme, flap.sh or PancakeSwap — directly or through NotrailRouter.
4. Sell, and the BNB goes back to ZEC or to any address you type.
With a NEAR Intents partner key the pocket becomes a Confidential Intents balance (swaps settle on NEAR's
private shard; bags are funded by signed erc191 intents from the browser); the server switches modes
automatically.

**Privacy model — what stays private, who can still see it.**
- Hidden: which wallet paid for the bag (with shielded ZEC the sender stays in the Zcash shielded pool);
  the pocket key and bag keys (browser only).
- Public: everything the bag does on BNB Chain — it is a normal address, just not linked to you.
- Pairable: in public mode the deposit and the bag funding can be matched by amount and time. notrail adds a
  random delay, splits a buy into several bags and warns on same-size/same-minute patterns.
- NEAR Confidential Intents: NEAR describes it as access control, not cryptography — shard operators can read
  state and solvers see intents. We say so in the app.
- IP: visible to RPCs/APIs unless routed through the Nym mixnet (optional, measured in docs/RESEARCH.md).
- Not a mixer: no pooled funds, no custody; every bag is funded by one person with their own money.

**How others verify the rules.**
- NotrailRouter on BNB Chain: 0x3f179B1F3D5362634c19d5aF913C273423A73560, source verified on Sourcify (exact
  match). Fee 0.30%, hard cap 1% in bytecode; the owner can only change the fee within the cap, change the
  treasury and pause buys — sells can never be paused. No proxy, no custody, fixed venue addresses.
- Every action in the app produces a receipt with explorer links (ZEC txid, 1Click deposit + status, BSC txs),
  exportable as JSON.
- Open source (MIT) with tests: 32 router unit tests + 9 BNB Chain mainnet-fork tests (real four.meme, flap.sh
  and PancakeSwap coins), engine 30, server 24, app 12.

**What is new.** Prior work on BNB privacy mostly hides auctions and launches (sealed bids). notrail protects the
trader: it turns shielded ZEC into unlinked BNB buying power for memecoins, end to end in the browser, with no
account and an honest, written threat model.

**Status / known limitations.** Live: site, app in public mode with real chain data, real round-trip simulation
and real 1Click quotes; NotrailRouter on mainnet. The money-moving steps are mock-tested; the first mainnet run
is pending. Confidential mode needs a 1Click partner key. Coins on PancakeSwap V3/Infinity are not supported yet.
Unaudited — use small amounts. Misuse risks and sanctions/ToS notes are in the threat model.

**Next milestone.** Confidential pocket live; passkey unlock; Nym routing for every request; an OpenFour Hub
module so any OpenFour launch can offer "buy as nobody".

**Tech.** Solidity 0.8.24 + Hardhat + OpenZeppelin, ethers v6, vanilla ES modules (no framework, no CDN),
Node 24 server, NEAR Intents 1Click API, NoirWallet Zcash Wallet Adapter, Nym mix-fetch (optional).

notrail is an independent project. Not affiliated with or endorsed by BNB Chain, NEAR, Zcash, Shielded Labs,
NoirWallet, Nym, four.meme or flap.sh.
