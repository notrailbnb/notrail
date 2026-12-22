# notrail hackathon pitch

2:37, 30 fps, 1920×1080, H.264 + AAC, about 37 MB. It uses the same pipeline and look as the launch film in `../film/`.

| output | what |
|---|---|
| `web/media/notrail-pitch.mp4` | The pitch. It carries a soft subtitle track "Narration" (mov_text, off by default). |
| `web/media/notrail-pitch-poster.jpg` | Wordmark and tagline frame (frame 350). |
| `video/pitch/narration.srt` | The narration as text, with the same lines and timing as the on-screen narration. |
| `video/pitch/stills.jpg` | 12 review stills pulled from the final mp4. |

There is no voice-over. The story is carried by on-screen headlines plus one narration line at the bottom (42 px), over an original synthesised score. To add a voice later, record or synthesise `narration.srt` line by line and mix it into `audio/soundtrack.wav` before `finish.sh`.

## Re-render (one command)

```bash
cd bull/zhh/video/pitch
bash render.sh            # reuse the recorded app screens in G:/notrail-render/pitch/ui-live + ui-sim (~3 min)
bash render.sh --record   # re-record the real app first (the app changed? the coin graduated? do this)
```

`--record` needs the server on :4791 in **live public mode**, with no partner key and no env file:

```bash
: > G:/notrail-render/pitch/empty.env
NOTRAIL_ENV_FILE=G:/notrail-render/pitch/empty.env ONECLICK_API_KEY= PORT=4791 node bull/zhh/server/server.mjs
```

The frames go to `G:/notrail-render/pitch/frames/h`, about 780 MB. `finish.sh` deletes them after the encode, so nothing large lands on C:.

| step | file | what it does |
|---|---|---|
| 1 | `record-live.mjs` | Part 1 drives the REAL `/app` in live public mode on a 400×860 phone viewport at 2.5×. It runs: Make a pocket → download the key file → pick it back (the forced backup) → pocket → Buy → paste a real four.meme coin (`--coin`, default `$TNFT 0x8cda…ffff`). That produces the real coin card (chain + DexScreener), the real round-trip simulation on BSC mainnet state and a real **dry** 1Click ZEC→BNB quote. It stops before "Get my ZEC deposit address". The throwaway key file goes to `G:/notrail-render/pitch/tmp-key` and is deleted at the end. Key material is never on screen; only the file name is. Part 2 runs `/app?demo` (the labelled simulation): add 12 shielded ZEC → pocket → buy $NOODLE → bought → sell → sold. |
| 2 | `pitch.html` | The pitch: a deterministic canvas timeline. Its opening (trail, Zip's "shh", wordmark, the promise) is copied from `../film/film.html`. Every string, narration line and sound cue lives here. |
| 3 | `capture.mjs` | Serves `/web`, `/ui-live`, `/ui-sim` and `/pitch`. It writes `timeline.json` and `narration.srt` and renders the frames. Other modes: `--sheet out.jpg --frames a,b,c --cols 3 --tw 640` and `--still N --out x.jpg`. It warns if a narration line would wrap. |
| 4 | `audio/make_soundtrack.py` | A fork of the film score with the same instruments and the same intro. The problem and threat-model sections get a tense minor bed. The demo and the architecture get a lighter groove. The tracks section and the end get the full groove plus the hook. Mastered to −16 LUFS. |
| 5 | `finish.sh` | Two-pass x264 at 1.7 Mb/s plus AAC 160k plus the subtitle track, with faststart. It also does the loudness check, the poster, `stills.jpg` and a 1 fps sheet (`G:/notrail-render/pitch/sheet.jpg`), then deletes the frames. `VB=2000k bash finish.sh` would still stay under 40 MB. |

## Scenes (frame ranges)

| frames | scene | content |
|---|---|---|
| 0–285 | trail | The film's cold open. The wallet buys, the trail snaps, the watchers appear, Zip goes "shh" and zips it shut. Captioned "Illustrative coin and numbers". |
| 285–360 | brand | Wordmark plus seam. "Buy memecoins on BNB Chain. No trail back to you." |
| 360–870 | problem | Part 1: a public ledger, with copy bot / tracker / whale reading your row. Part 2: a fresh wallet still gets linked by its funding transfer. |
| 870–1290 | solution | Your money → private pocket → fresh bag → the coin, then the sell path back to the pocket. |
| 1290–1380 | promise | "Your wallet never touches the coin." |
| 1380–2610 | demo | Real app, live public mode: key backup, public-mode warning, the real coin, the real simulation plus the dry quote. Stats are read from `ui-live/ui.json` and linked to the rows in the phone. After that, `/app?demo` for pay → buy → sell, tagged **SIMULATED · first mainnet run pending**. |
| 2610–2820 | evidence | **scene-evidence**: six receipt slots fed by `evidence.json`. |
| 2820–3390 | arch | NoirWallet → NEAR Intents 1Click (public today, Confidential Intents with the partner key) → bag (derived in the browser) → four.meme / flap / PancakeSwap, directly or via NotrailRouter. Below: browser keys, the server (proxy, no logs), the router facts. |
| 3390–4080 | threat | "Who sees what" table (from `web/threat-model.html`), then three known leaks with what helps, then "not a mixer…". |
| 4080–4380 | tracks | Four.meme, Shielded Labs × NoirWallet, NEAR Confidential Intents, plus the repo / MIT / test line. |
| 4380–4530 | next | Confidential pocket, first mainnet run, Nym routing, OpenFour module proposal. |
| 4530–4710 | end | Zip, wordmark, notrail.fun, @notrail_fun, github, plus the disclaimer and the simulated note. |

## Swap in real transaction hashes (after the first mainnet run)

1. Fill in `video/pitch/evidence.json`. Use full values; the scene shortens them as `12…10`. An empty string makes the slot show "pending · first mainnet run".
   - `zecTx`: the Zcash txid of the shielded payment (Zcash explorer).
   - `nearIntents`: the 1Click deposit address, or the intent / NEAR tx hash (explorer.near-intents.org).
   - `bscFund`, `bscBuy`, `bscSell`: the bag's BSC tx hashes.
   - `router`: already filled: NotrailRouter `0x3f179B1F3D5362634c19d5aF913C273423A73560` (deploy tx `0xc9e4…6eee`, block 140865197, Sourcify exact match). The tracks and architecture scenes show the short address.
2. Run `bash render.sh`. It takes about 3 minutes, needs no re-recording, and the music does not change.
   Once at least one trade slot is filled (the router slot doesn't count), the narration switches to "Every step leaves a public receipt. Check each one yourself."
3. Once the real flow runs in the app, also update the honesty copy in `pitch.html`:
   - the demo scene's last `DBEATS` entry (tag `'S'` → `'L'`);
   - the last two demo narration lines ("…demo mode for now", "The first mainnet run is pending…");
   - the end card's fine print.
   Then run `bash render.sh --record`, so the screens come from the live app instead of `/app?demo`.

## Honesty (SPEC §3)

- The words "anonymous", "untraceable" and "100%" never appear. The film says what is hidden from whom, and what still leaks.
- Live parts are tagged **LIVE · real chain data · nothing sent**: the real coin, the real round-trip simulation and the real dry quote. No transaction, no deposit address, no account.
- The simulated part is tagged **SIMULATED · first mainnet run pending**, and the app's own SIMULATED tag stays visible. The narration says "Nothing in this video moved real money".
- The intro coin and the problem-scene addresses are labelled illustrative.
- End card: "Not affiliated with BNB Chain, NEAR, Zcash, four.meme or flap.sh. Unaudited…"
- The music is original synthesis.
