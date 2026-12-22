# notrail — integration research (engine)

Date: 2026-12-22. Product name: **notrail** (notrail.fun; folder still `bull/zhh`).
Every claim below cites a doc URL or a live response captured today. Probe scripts that produced the live
answers are in `G:/zhh-tmp/` (not in the repo); the reusable checks are the `LIVE=1` tests in `engine/test/`.
No transaction was broadcast, no account was created, no real funds were touched.

---

## 0. OWNER TODO FIRST — 1Click partner API key (needed for Confidential Intents)

**Sign-up URL: https://partners.near-intents.org/**
(It redirects to `signin.near-intents.org`. Live page text: "Sign in to NEAR Intents Partner Portal — Email /
Continue with Google / Continue with GitHub — Don't have an account? Sign up".)

Steps (the owner does these; we created nothing):
1. Open https://partners.near-intents.org/ → **Sign up** (email, Google or GitHub).
2. Create an API key in the portal. It is shown **once** and expires after 365 days — copy it right away
   (https://docs.near-intents.org/integration/agent-api/authentication.md: "created in the partner portal, shown once, expires 365 days after creation").
3. Save it as `ONECLICK_API_KEY=…` in `~/.codex/private/zhh/zhh.env` (SPEC §6) and in the server env. Never in `web/`, never in git.
4. Write to NEAR Intents (Telegram https://t.me/near_intents, linked from the docs) and ask them to **enable
   Confidential Intents quotes for the key** (`CONFIDENTIAL_INTENTS` deposit/recipient/refund types) and, if
   possible, `/v0/account/history` (live today: `403 "History is invite-only for now"`). Mention the BNB Chain
   Privacy Hackathon and the Confidential Intents track.
5. Tell the engine agent "key is in place" → `LIVE=1 ONECLICK_API_KEY=… node --test engine/test/*.test.mjs` captures
   real confidential **dry** quotes (nothing moves on `dry:true`).

Why it's needed, proven live: with no partner key, every quote that touches Confidential Intents returns
`401 {"message":"User authentication is required for confidential intent quotes"}` — for `confidentiality:"basic"`,
for `recipientType:"CONFIDENTIAL_INTENTS"` and for `depositType:"CONFIDENTIAL_INTENTS"` (probe `G:/zhh-tmp/live/q.mjs`,
cases B–F). A User-Session token does not unlock it: `Authorization: Bearer <user token>` → `401 "Invalid token"`;
`X-User-Session`, `User-Session`, `x-session-token` headers → the same 401 (`G:/zhh-tmp/live/auth2.mjs`).

**Can't be verified without the key:** whether a self-serve key is enough for confidential quotes, or if NEAR must
switch it on. If they don't by ~Jan 8, ship the fallback (§2) and say so in the UI.

---

## 1. Confidential balance path — verdict: **needs partner key** (everything else around it works today)

### 1.1 What Confidential Intents is (and is not)
- Swaps settle on `intents.far`, a permissioned NEAR-protocol chain ("FAR") with no public RPC, instead of NEAR mainnet
  (https://docs.near-intents.org/integration/market-makers/confidential-intents.md).
- NEAR's own wording of the trust model, to copy into our threat model: "It is access control, not cryptography …
  FAR's operators and Defuse can read confidential state and grant others access, the 1Click solver layer sees each
  intent in plaintext, shielding and unshielding appear on the public chain, cross-chain deposits and withdrawals are
  public on their own chains and can be matched by amount and timing"
  (https://docs.near-intents.org/api-reference/executions/withdraw-an-asset-to-an-address-on-any-supported-chain.md).
- Foreign-to-foreign warning: "Don't present this mode to your users as making deposits and withdrawals unlinkable"
  (https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/confidential-swaps.md, ToS §7.1).

### 1.2 The pocket account and signing standard — **erc191 with a derived secp256k1 key**
- An EVM key is an Intents account by itself: `signer_id` = "The address, lowercase", standard `erc191`; no
  `add_public_key` registration (that's only for named NEAR accounts)
  (https://docs.near-intents.org/api-reference/user-auth/authenticate-user-with-signed-data.md, table).
- EVM keys work on `intents.far` too: "Use `depositType` `INTENTS` (or `CONFIDENTIAL_INTENTS` for `intents.far`) …
  the `standard` the key signs: `erc191` for the EVM key" (https://docs.near-intents.org/integration/agent-api/native-accounts.md).
- Why erc191 over raw_ed25519: the same 24 words restore it in any EVM wallet (MetaMask/Rabby) and near.com accepts EVM
  wallets — a real rescue path if notrail disappears. raw_ed25519 would need a Solana-style wallet and a hex signer id.
- Signature format (verified by a live 201): `personal_sign(payload)`, then `secp256k1:` + base58(r‖s‖v) with v ∈ {0,1}
  (docs: "Map wallet values 27 and 28 to 0 and 1"). Implemented: `engine/oneclick.mjs` `signErc191`.

### 1.3 User-Session token (read the confidential balance) — **works today, keyless, verified live**
- `POST /v0/auth/authenticate` with an erc191-signed empty intent:
  `{"signer_id":"0x…lowercase","verifying_contract":"intents.near","deadline":ISO,"nonce":<versioned>,"intents":[]}`.
- Live: `201 {"accessToken":<1027 chars>,"refreshToken":…,"expiresIn":900,"refreshExpiresIn":604800}`; JWT claims
  `account_id, iss, sub, exp, iat, jti`. Then `GET /v0/account/balances` (Bearer) → `200 {"balances":[]}`;
  `POST /v0/auth/refresh` → `201 {accessToken, expiresIn: 900}`; `GET /v0/account/history` → `403 invite-only`.
- The nonce must be a **versioned** nonce, 32 bytes, base64:
  `56 28 f6 c6 | 00 | salt(4) | deadline u64 LE ns | start-time u64 LE ns | 7 random bytes`
  (layout read from `@defuse-protocol/intents-sdk@0.99.0` `dist/src/intents/expirable-nonce.js`).
- **Gotcha found live:** the docs say "production salt `e110f317`" — that's the *private* contract salt. Auth
  verifies against `intents.near`, whose `current_salt` today is **`252812b3`** (NEAR RPC `call_function current_salt`).
  With `e110f317` the server answers `401 "signature verification failed"`; with `252812b3` → 201. The engine fetches
  the salt live (`fetchIntentsSalt`) — never hard-code it. 1Click's own generated nonces also carry `252812b3`.
- CORS on `1click.chaindefuser.com` is `*` for `content-type,authorization` (preflight 204), so the browser talks to
  auth/balances **directly** — our server never sees the user's session token.

### 1.4 Deposit into the pocket (ZEC t-address origin → CONFIDENTIAL_INTENTS)
- One hop: "quote with `depositType: ORIGIN_CHAIN` and `recipientType: CONFIDENTIAL_INTENTS`. 1Click returns a chain
  deposit address; send the tokens there and the output is minted confidentially to `recipient` in one hop. No
  generate-intent or submit-intent needed" (https://docs.near-intents.org/integration/market-makers/confidential-liquidity.md).
- Zcash is **transparent only** on 1Click (`t1`/`t3`) (https://docs.near-intents.org/resources/chain-support.md). Live
  non-dry public quote gave deposit address `t1YFxL7MtNUgP6Xbs1yX2MMF49SdN8Knte7`, deadline +3 days.
- So: NoirWallet pays **from shielded** to that t-address (§3). Observers see a t-address receiving X ZEC out of the
  shielded pool — sender hidden by Zcash, amount and time visible.
- Builder: `qDepositToPocket` (`holdAsset` BNB by default; USDT on BSC is possible to dodge BNB volatility).

### 1.5 Withdraw BNB to a fresh BSC address (fund a bag)
- `depositType: CONFIDENTIAL_INTENTS`, `recipientType: DESTINATION_CHAIN`, `recipient: <bag>`, `refundType:
  CONFIDENTIAL_INTENTS`, `swapType: EXACT_OUTPUT` (so the bag gets exactly buy + gas) → `/v0/generate-intent`
  (erc191, signerId = pocket) → sign the returned `payload` string unchanged → `/v0/submit-intent` → `intentHash` →
  poll `/v0/status?depositAddress=` (https://docs.near-intents.org/integration/distribution-channels/1click-api/quickstart/signed-intent-execution.md).
- `generate-intent`/`submit-intent` need the partner key per docs ("They do not use the end-user User-Session token").
  Live: keyless `generate-intent` on a *public* quote returned 201 with a ready erc191 payload
  (`{"verifying_contract":"intents.near","signer_id":…,"intents":[{"intent":"transfer","receiver_id":<depositAddress>,…}]}`);
  keyless `submit-intent` with junk → `400 "Cannot parse signed intent"`. For confidential quotes we can't get that far
  without the key (the quote itself is 401).
- Builder: `qFundBag`; flow: `NotrailFlow.prepareBuy` → `fundBag` → `waitBagFunded`.

### 1.6 Sell proceeds back into the pocket
- Bag sends its BNB (balance − 21000 × gasPrice) to a 1Click `ORIGIN_CHAIN` deposit address with
  `recipientType: CONFIDENTIAL_INTENTS`, `recipient: <pocket>`; refund goes back to the bag. Builder `qBagToPocket`;
  flow `returnToPocket`.

### 1.7 Cash out
- `CONFIDENTIAL_INTENTS` → `DESTINATION_CHAIN` ZEC to NoirWallet's **transparent** address, then NoirWallet
  `shieldFunds` (§3). Or any asset/address the user types. Builder `qCashOut`; flow `cashOut` → `shield`.

### 1.8 Fees, our appFee, minimums, timings (live numbers)
- Keyless public dry quote 0.1 ZEC ($60.677) → 0.13566 BNB ($60.18): ~0.82 % all-in (includes the extra 25 bps
  "without API key" fee). ZEC refund fee 32000 zats; BNB withdraw fee 0.0000225 BNB. `timeEstimate` 460 s (ZEC origin),
  152 s (BNB origin). Bridge minimum ZEC: `400 "Amount is too low for bridge, try at least 132000"` (0.00132 ZEC).
  No USD minimum for BNB Chain or Zcash (https://docs.near-intents.org/resources/swap-limits.md).
- Fee schedule (https://docs.near-intents.org/resources/fees.md): protocol 0.0001 %; keyless +25 bps; with key 20 bps
  (1 bp stable/same-asset); with key + appFees: split 50/50, 1Click keeps ≥ 20 bps ("`fee: 40` stays 20 and 20").
  Quote-improvement surplus split 50/50. Optional `insured: true` +2 bps.
- **Our platform fee:** `appFees: [{recipient: "0x9aa65d42656459cdc22243c194d9efcf84d62940", fee: <bps>}]`. An EVM
  address is accepted as recipient (live keyless quote with fee 30 → 201). It accrues in the treasury's Intents
  balance; the owner withdraws it on near.com with that EVM wallet. The server proxy forces this (browser can't change it).
  Note: with appFees ≤ 40 bps, 1Click takes 20 bps on top of our half — so `fee: 40` = 20 bps to us, 20 bps to them.
- Same-asset legs (BNB pocket → BNB bag) count as "same-asset multichain" → 1 bp partner fee per docs.

### 1.9 Alternative looked at: Agent API (api.agentsonintents.com)
Custody wallets on OutLayer with owner-signed policies and grants; also partner-key only
(https://docs.near-intents.org/integration/agent-api/overview.md). It holds keys server-side (custodial-ish), so it
does not fit "nothing secret leaves the browser". Not used.

---

## 2. Fallback path — verdict: `basic` **needs partner key**; plain public **works today**

- `confidentiality:"basic"` foreign-to-foreign is just a normal `ORIGIN_CHAIN → DESTINATION_CHAIN` quote plus the
  flag; "You do not need the CONFIDENTIAL_INTENTS type fields or signed-intent execution"
  (confidential-swaps.md). **But live it is also 401 without the partner key** (case B), so it does not rescue us from the key.
- What changes vs §1: no pocket balance; each buy is "shielded ZEC → BNB straight to bag #n" and each sell is
  "bag BNB → ZEC to the NoirWallet t-address". The swap settles privately, the two ends stay public.
- What we must disclose (UI + /threat-model), NEAR's own words: deposit and payout "usually happen close in time and
  carry similar value, so an observer can often pair them and trace the swap end to end". Implemented as
  `WARNINGS.basic`; plus our delay + amount-noise knobs (`privacyPlan`) and the same-size warning (`looksPairable`).
- **Keyless public mode (works today, verified with a dry quote):** identical legs without `confidentiality`. The swap is
  visible on NEAR mainnet; the only thing between the user and the bag is that the ZEC came out of the shielded pool.
  It still beats "fund a fresh wallet from your main wallet", and it is the honest demo if the key never arrives.
  `WARNINGS.public`.

---

## 3. NoirWallet — verdict: **works today**

- Extension is published: Chrome Web Store "Noir Wallet: Zcash & Multichain Crypto Privacy Wallet",
  https://chromewebstore.google.com/detail/noir-wallet/mfoghjbpfanobmnoemoepenjjcmfpmdn — live page: **Version 2.3.0,
  Updated December 21, 2026, 30K users, 24 ratings, 66.5 MiB**. Site https://zknoir.com links it, a BlockSec audit of the
  Zcash WASM, GitHub NoirWallet/noir-wallet, docs https://docs.zknoir.com/, npm `@noir-wallet/sdk`.
- Any dApp page can use it: the extension injects `window.noirwallet = { isNoirWallet, version, zcash }` and fires
  `noirwallet#initialized`; connect opens the wallet's approval window. Nothing to register on their side.
- **Real API, read from the published code** (installed to `G:/zhh-deps/`):
  `@rhea-finance/zcash-wallet-adapter@0.2.13` `dist/wallets/noir-wallet/NoirZcashWalletAdapter.js` and
  `@noir-wallet/sdk@2.2.0` `dist/chains/zcash/index.js`. JSON-RPC methods on `window.noirwallet.zcash.request`:
  `zcash_requestAccounts` (connect, opens approval) / `zcash_getAccounts` (silent) → `{transparent, shielded, accounts[]}`;
  `zcash_getAddresses`; `zcash_getBalance` → decimal-ZEC strings `{transparent, shielded, total?, spendable?, available?, accounts[]}`;
  `zcash_getMaxTransfer`; `zcash_sendTransaction [{to, amount, memo?, fundingSource}]` → txid;
  `zcash_shieldFunds` → txid; `zcash_signMessage`, `zcash_getPublicKey`, `zcash_getTransactionHistory`, `zcash_disconnect`.
  SDK 2.2.0 adds `fundingSource:'bonsai'` and `zcash_shieldBonsaiFunds`.
- Differences from the README to respect: `amount` is a **decimal ZEC string, ≤ 8 decimals** (adapter regex), not zats;
  memo ≤ 512 bytes and only for shielded recipients; `signTransaction` (PCZT) throws "Noir Wallet does not expose PCZT
  signing" — the wallet builds, proves and broadcasts itself. Error codes (adapter `core/errors.js`): 4001/5000 rejected,
  -32002 pending, 4200/-32601 unsupported, 4100 unauthorized.
- Call sequence, deposit: `connect()` → quote (§1.4, refundTo = Noir `transparent`) →
  `zcash_sendTransaction [{to: <1Click t-address>, amount: "0.01", fundingSource: "shielded"}]` → txid →
  optional `POST /v0/deposit/submit {txHash, depositAddress}` → poll status. (`noir.payFromShielded`, `flow.payDepositWithNoir`.)
- Call sequence, receive + shield: quote cash-out to Noir `transparent` → wait `SUCCESS` → `zcash_shieldFunds`
  (`noir.shieldTransparent`, `flow.shield`). Honest note: that t-address belongs to the user's wallet and is public; the
  ZEC landing on it is visible until shielded. Advise a separate Noir account for cash-outs.
- Not exercised against a real extension here (no browser automation of the user's wallet); `engine/test/noir.test.mjs`
  checks the exact request shapes against a fake provider.

---

## 4. Bag trading on BSC from a fresh EOA — verdict: **works today** (eth_call / eth_simulateV1 on mainnet state)

`eth_simulateV1` works on `https://bsc-rpc.publicnode.com` (multi-call sequences with state overrides) — so we
simulate buy → approve → sell for a random fresh address with a 1 BNB balance override. All numbers below are from
`LIVE=1 node --test engine/test/bsc.test.mjs` and `G:/zhh-tmp/bsc/*.mjs`, 0.01 BNB per trade, gas price 0.05 gwei
(`eth_gasPrice` = 50000000).

| Venue | Buy call (value) | Sell call | Approve to | Gas buy / approve / sell | Round-trip result (0.01 BNB) |
|---|---|---|---|---|---|
| four.meme curve (BNB quote) | TokenManager `buyTokenAMAP(token,funds,minAmount)` 0x87f27655 | `sellToken(token,amount)` 0xf464e7db (amount multiple of 1e9, else revert "GW") | TokenManager | 262–367k / 49k / 231–317k | back 0.00961 (−3.9 %) plain coin; 0.00802 (−19.8 %) on a tax-template coin |
| flap curve | Portal `swapExactInput((0x0,token,amt,min,0x))` 0xef7ec2e7 | same struct reversed | Portal | 318–369k / 49k / 286k | back 0.00922 (−7.8 %, 3 %/3 % tax + 1 % fee) |
| PancakeSwap V2 | `swapExactETHForTokensSupportingFeeOnTransferTokens` 0xb6f9de95 | `swapExactTokensForETHSupportingFeeOnTransferTokens` 0x791ac947 | Router | 122–195k / 47k / 106–342k | CAKE −0.49 %; graduated flap coin −6.4 % (3 % tax each way) |
| OpenFour Core (USDT-quoted coin) | Core `buyByBudget(token,maxPay,minOut,2,0x)` | `sell(token,amount,min,2,0x)` | Core | 1.71M / 49k / 0.91M | back 0.00937 (−6.3 %) |

Findings:
- **Sells need an approve** (four.meme: `ERC20: insufficient allowance` without it) → 3 txs per round + 1 sweep.
- **Third-party contracts are fine on all venues while on the curve** (matters for ZhhRouter): a contract forwarder
  (state-override bytecode) calling four.meme `buyTokenAMAP(token, to, funds, min)` (0x7f79f6df) bought for another
  address; flap Portal accepted a contract caller and sent it the tokens; curve tokens transferred EOA→EOA and
  EOA→contract on both four.meme (`_mode()`=1) and flap. TokenManager impl `0x1f3aff43…ea8f` (EIP-1967) contains
  0x87f27655, 0x7f79f6df, 0x5e56c39a, 0xf464e7db, 0xe63aaf36, 0x06e7b98f (fee-taking `sellToken(origin,token,from,amount,minFunds,feeRate,feeRecipient)`).
- `Helper3.tryBuy` over-estimates: 91 % accuracy on a tax-template coin, 97–99 % on plain ones. Use the simulation
  (`simulateRoundTrip`) for the true amount and to show the "round-trip cost" before the user buys.
- Some four.meme coins are quoted in other tokens (`getTokenInfo.quote` ≠ 0); the engine refuses them in plain words.
- Budget per bag (BNB): buy + gas×1.5. four.meme ≈ 0.000049 BNB gas per full round at 0.05 gwei; OpenFour ≈ 0.0002 BNB.
  Plus 1Click BNB withdraw fee ≈ 0.0000225 BNB when funding the bag. Leftover dust after the sweep: 0.
- Read-only BSC RPCs: publicnode (needs a User-Agent from node; browsers send one), NodeReal public key for history
  (50k-block log window). CORS `*` on publicnode (preflight 204).

## 5. OpenFour — what Hub and Boost are, and our honest path

Sources: OpenFour Builder Guide (Notion page `41c82432581b808f939ec82bfda3b890`, read via Notion's public
`loadPageChunk`), https://github.com/four-meme-community/openfour-docs (Integration Guide 0.0.6), and
https://x.com/openfour_dev/status/2114977125715554408 (2026-10-27, "$500,000 for the next launch mechanisms on OpenFour,
in partnership with @GoPlusSecurity").
- **OpenFour** = four.meme's open, modular launch engine (custom curves, trade rules, fees, liquidity/migration),
  BNB Chain + Robinhood Chain. **Hub** = build and list your own *launch mechanism* (modules). **Boost** = white-label
  launchpad (frontend+backend+wallet login+charts) for partners with a community and funding.
- Process: Builder Form https://forms.gle/PHLkDp7UPaMd7tog8 → call → build → multi-round audit → listed. Mechanism
  proposals for the $500K program: https://forms.gle/y7MkHHdj7yGVwS5m7.
- Integration surface for a trading tool (Integration Guide §2, §5, §7): Registry `0x912CEf0C3aE9Ab6eB3Ec87cab69371cFb317Ab94`
  → `openFourCore()` = `0xebe7b6C1089D9F72aD07f34E36d898e44E5e27f3`, `openFourTool()` = `0x97DA82f56FEF1A0B974587a48135fa9dA2A4E905`
  (read live); `core.tokens(token)`, `vault.phase()` (1 = Trading), `tools.estimateBuyByBudget/estimateSell` (non-view,
  eth_call), `core.buyByBudget/sell` with option bit1 = pay/receive BNB via Core's zap.
- **Honest path for notrail:** (1) *done in code and simulated live*: the bag trades any OpenFour Core coin in BNB
  (`venue: 'openfour'` in `engine/bsc.mjs`), so OpenFour coins get private buys like legacy four.meme coins;
  (2) *proposal only, not built*: a Hub trade/launch module where a creator's dev-buy and early buys can arrive from
  notrail bags without exposing the creator wallet — submit via the Builder Form after the hackathon if the owner wants.
  We do not claim any OpenFour listing or partnership. Boost is not relevant to us.

## 6. Nym — verdict: **works today** (optional phase 2)

- `@nymproject/mix-fetch@3.1.2` (installed in `G:/zhh-deps/nym`) routes HTTPS through the mixnet behind `fetch`, in
  browsers and Node ≥ 22; exits at an IPR gateway (https://nym.com/docs/developers/mix-fetch). No per-host allow-list is
  documented for v2+; the exit sees host+port, TLS stays end-to-end.
- Live proof from node 24 (`engine/tools/nym-proof.mjs`): tunnel setup **7.0 s**; exit IP **differs** from ours (exit in
  172.245.x.x); BSC `eth_blockNumber` mixnet **7.6 / 1.7 / 1.05 s** vs clearnet 0.11–0.14 s; 1Click `GET /v0/tokens`
  mixnet **15.0 / 4.7 / 3.3 s** vs 0.19–0.32 s (an earlier run: BSC 3.9 / 0.9 / 0.37 s, 1Click 7.4 / 2.1 / 2.6 s).
- Plug-in point: `createRpc({ fetchImpl: mixFetch })` and `createOneClick({ fetchImpl: mixFetch })` already take a fetch.
- Browser needs (https://nym.com/docs/developers/browser-routing): CSP `worker-src 'self' blob:`, `connect-src` with
  `wss:` and `https://validator.nymtech.net`, and *leave routed hosts out of connect-src* so direct calls fail closed;
  install the fetch/XHR leak guard; one memoised `setupMixTunnel`; several MB WASM chunk (lazy import).
- Routing report needs (https://nym.com/docs/developers/integrating#prove-the-traffic-went-through-the-mixnet):
  detection (leak guard), positive proof (same echo service over both paths, compare source IP — our script does it),
  enforcement (CSP), latency ×3 per endpoint, the list of what can't be routed (NoirWallet's own network calls, the
  wallet extension, images), and what the destination still sees (timing, content, addresses in requests).

---

## Recommended flow (what the engine implements)

**Mode `confidential`** (once the key is enabled):
1. Make pocket: 32 random bytes → backup file `notrail-key-<acct6>-<date>.json` `{v:1, app:'notrail', created, secret,
   mnemonic, account, derivation}`; UI must get the file re-selected (`confirmBackup`) before anything unlocks.
   Signer `m/44'/60'/0'/0/0` (= Intents account, never on BSC), bag n `m/44'/60'/1'/0/n`.
2. Add money: NoirWallet shielded ZEC → 1Click t-address → `CONFIDENTIAL_INTENTS` BNB (one ZEC tx, no signature).
   Or any chain/asset 1Click supports, to a deposit address the user pays from their own wallet.
3. Buy: read coin + simulate round trip → bag size = buy + gas×1.5 (optional ±noise, delay) → signed erc191 intent
   pocket → bag (EXACT_OUTPUT) → wait for BNB → bag buys.
4. Sell: approve + sell from the bag → bag sweeps all BNB to a 1Click deposit → pocket.
5. Cash out: pocket → ZEC to the Noir t-address → `shieldFunds`; or any address.
Balance view: User-Session from the browser directly to 1Click.

**Mode `public`** (works today without any key) / **`basic`** (same + confidentiality flag, needs key): steps 2+3 merge
into "shielded ZEC → BNB straight to bag n", step 4+5 into "bag BNB → ZEC to Noir t-address → shield". UI shows the
pairing warning.

`/api/config` should expose `{ mode, appFeeBps }`; the server picks `confidential` only when the key is present AND a
startup dry confidential quote returns 200.
