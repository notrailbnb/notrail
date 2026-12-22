#!/bin/bash
# notrail film — the ONE command. Re-renders both cuts (16:9 + 9:16) with the brand art and app screens as they are now.
#   bash render.sh            # reuse the recorded app screens (G:/notrail-render/film/ui) if present
#   bash render.sh --record   # re-record the real /app first (needs the dev server: node zhh/web/tools/dev-serve.mjs 4790)
set -e
K="$(cd "$(dirname "$0")" && pwd)"; cd "$K"
export MSYS_NO_PATHCONV=1
if [ "$1" = "--record" ] || [ ! -f G:/notrail-render/film/ui/ui.json ]; then node record-ui.mjs; fi
for C in "h 1920 1080" "v 1080 1920"; do set -- $C
  node capture.mjs --w $2 --h $3 --timeline-only
  python -X utf8 audio/make_soundtrack.py $1
  node capture.mjs --w $2 --h $3          # -> G:/notrail-render/film/frames/$1 (JPEG)
  bash finish.sh $1                       # -> web/media, deletes the frames
done
ls -la ../../web/media
