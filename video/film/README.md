# notrail launch film

30 s, 30 fps, H.264 + AAC. Two cuts come from one source.

| output | size |
|---|---|
| `web/media/notrail-film.mp4` | 1920×1080, ~10.5 MB |
| `web/media/notrail-film-vertical.mp4` | 1080×1920, ~10.5 MB |
| `web/media/notrail-poster.jpg` | the settled end card (frame 890 of the 16:9 cut) |
| `video/film/stills.jpg`, `stills-vertical.jpg` | review stills pulled from the final mp4s |

## Re-render (one command)

```bash
cd "bull/zhh/video/film"
bash render.sh            # both cuts, reusing the recorded app screens in G:/notrail-render/film/ui
bash render.sh --record   # re-record the real /app first (did the app change? do this)
```

`--record` needs the dev server at http://localhost:4790. Start it with `node zhh/web/tools/dev-serve.mjs 4790`.
The pipeline is the one the qitsune film uses: an HTML canvas timeline, rendered to frames in headless Chrome, then encoded with ffmpeg.

| step | file | what it does |
|---|---|---|
| 1 | `record-ui.mjs` | Drives the real `/app` with Playwright on a 400×860 phone viewport at 2.5× scale. It starts from `?demo`, then adds 12 shielded ZEC, buys $NOODLE for 0.25 BNB with the delay off, and sells it. Each state is shot as layers: the scrollable page, the sticky bar, the tab bar and the toast. It also records the rects of the buttons the film taps. Output goes to `G:/notrail-render/film/ui`. |
| 2 | `film.html` | The film. It is deterministic: frame N always renders the same picture. Zip comes from `web/js/zip-art.js` and the wordmark from `web/js/wordmark-path.js`. The trail and seam geometry follows `web/js/trail.js`. Every string, colour and sound cue lives in this file. |
| 3 | `capture.mjs` | Serves the film with `/web` and `/ui` and renders it. It writes `timeline_WxH.json` (cuts and sound events) and the JPEG frames. Other modes: `--sheet out.jpg --step 15`, `--frames a,b,c` and `--still N`. |
| 4 | `audio/make_soundtrack.py h\|v` | Original score synthesised in numpy, with no samples: 120 BPM toy-pop in F with marimba, plucks, sine bass, kick, clap and shaker. It also builds the SFX from the timeline. The zipper is a click train whose tooth rate follows Zip's eased ride. The music cuts dead on "shh…". The mix is mastered to -15 LUFS. |
| 5 | `finish.sh h\|v` | Two-pass x264 at 2.6 Mb/s plus AAC 160k with faststart. It checks loudness, writes the poster for the h cut, copies the result to `web/media` and **deletes the frames**. |

Disk: one cut's frames take about 300 MB on G:. Nothing goes to C: except the final media and the two soundtrack wavs.

## Shots (beat = 15 frames at 120 BPM, every cut on a beat)

| frames | scene | content |
|---|---|---|
| 0–285 | trail | The wallet card buys $NOODLE (tap). A red dotted trail snaps to the coin and both cards turn "linked". The Copy bot, Tracker and Whale pop up on dotted tendrils, and their pupils follow the trail back to the wallet. Title: "Every buy leaves a trail." Zip drops in surprised, looks at the camera, blinks and goes "shh…" (the music stops). It grabs its own Z pull and rides the slider down the trail. The dots become the gold seam, the watchers get "?" and pop away, and the cards flip to "Not linked to it" and "a fresh bag, no history". Then a butter wipe out of Zip. |
| 285–345 | brand | The `notrail` wordmark lands and a seam zips under it. Zip waves. Line: "Buy memecoins on BNB Chain. No trail back to you." |
| 345–720 | how | The real app in a phone, in 4 beats. 1: Pay with shielded ZEC (tap "Open NoirWallet", then "Money's in your pocket"). 2: It lands in your private pocket (mint ring on "Only you see this"). 3: A fresh bag buys the coin (scroll, tap "Buy as nobody", then "Bought, quietly."). 4: Sell, and the BNB goes back to your pocket (tap "Sell 100%", toast "… BNB back in your pocket"). |
| 720–795 | promise | On ink: "Your wallet never touches the coin." The two cards sit with only a closed seam between them, and Zip holds the bag (butter rim). |
| 795–900 | end | Zip waves, wordmark, `notrail.fun` pill, "Built for the BNB Chain Privacy Hackathon", then the fine print. |

## Honesty (SPEC §3)

- The words "anonymous", "untraceable" and "100%" never appear.
- The cold open is captioned "Illustrative coin and numbers".
- The app beats are captioned "Real app screens · simulated engine (no real chain yet)", and the app's own SIMULATED tag stays visible.
- The end card says: "Not affiliated with BNB Chain, NEAR, Zcash, four.meme or flap.sh. Coin and numbers in this film are illustrative. Simulated app preview."
- The music and sounds are original synthesis.
