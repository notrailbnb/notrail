#!/bin/bash
# notrail pitch — the ONE command.
#   bash render.sh            # reuse the recorded app screens in G:/notrail-render/pitch/ui-live + ui-sim if present
#   bash render.sh --record   # re-record the real app first (needs the server on :4791, see README.md)
set -e
K="$(cd "$(dirname "$0")" && pwd)"; cd "$K"
export MSYS_NO_PATHCONV=1
if [ "$1" = "--record" ] || [ ! -f G:/notrail-render/pitch/ui-live/ui.json ] || [ ! -f G:/notrail-render/pitch/ui-sim/ui.json ]; then node record-live.mjs; fi
node capture.mjs --timeline-only
python -X utf8 audio/make_soundtrack.py
node capture.mjs                        # -> G:/notrail-render/pitch/frames/h (JPEG)
bash finish.sh                          # -> web/media/notrail-pitch.mp4 + poster + stills.jpg, deletes the frames
ls -la ../../web/media
