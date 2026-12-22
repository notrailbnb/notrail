#!/bin/bash
# notrail film: encode one cut's JPEG frames + its soundtrack -> final mp4 (H.264 two-pass + AAC, faststart), loudness check
# after AAC, 1 fps contact sheet, poster (h only). Deletes the frames after a successful encode (disk is tight).
#   bash finish.sh h      -> web/media/notrail-film.mp4 + web/media/notrail-poster.jpg + G:/notrail-render/film/sheet.jpg
#   bash finish.sh v      -> web/media/notrail-film-vertical.mp4 + G:/notrail-render/film/sheet_v.jpg
set -e
K="$(cd "$(dirname "$0")" && pwd -W)"; R=G:/notrail-render/film; WEB="$K/../../web/media"; C=${1:-h}
mkdir -p "$WEB"
FR=$R/frames/$C
[ -f "$FR/f0899.jpg" ] || { echo "frames for $C incomplete ($FR)"; exit 1; }
[ -f "$K/audio/soundtrack_$C.wav" ] || { echo "soundtrack_$C.wav missing"; exit 1; }
if [ "$C" = h ]; then OUT="$WEB/notrail-film.mp4"; VB=2600k; else OUT="$WEB/notrail-film-vertical.mp4"; VB=2600k; fi
TMP=$R/final_$C.mp4
VF="scale=out_color_matrix=bt709:out_range=tv:in_range=pc,format=yuv420p"
X264="-c:v libx264 -preset slow -tune animation -b:v $VB -maxrate 5M -bufsize 6M -profile:v high -g 60 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv"
( cd $R && ffmpeg -v error -y -framerate 30 -i "$FR/f%04d.jpg" -vf "$VF" $X264 -pass 1 -passlogfile $R/x264_$C -an -f mp4 NUL )
( cd $R && ffmpeg -v error -y -framerate 30 -i "$FR/f%04d.jpg" -i "$K/audio/soundtrack_$C.wav" -map 0:v -map 1:a -vf "$VF" $X264 -pass 2 -passlogfile $R/x264_$C \
  -c:a aac -b:a 160k -ar 48000 -shortest -movflags +faststart $TMP )
rm -f $R/x264_$C*
echo "== $C loudness after AAC"; ffmpeg -nostats -hide_banner -i $TMP -map 0:a -af ebur128=peak=true -f null - 2>&1 | grep -E "^\s+(I:|Peak:)"
if [ "$C" = h ]; then
  ffmpeg -v error -y -i $TMP -vf "fps=1,scale=384:-1,tile=6x5:padding=4:color=0x888888" -frames:v 1 -q:v 3 -update 1 $R/sheet.jpg
  # poster: the settled end card
  ffmpeg -v error -y -i "$FR/f0890.jpg" -q:v 2 -update 1 "$WEB/notrail-poster.jpg"
else
  ffmpeg -v error -y -i $TMP -vf "fps=1,scale=216:-1,tile=10x3:padding=4:color=0x888888" -frames:v 1 -q:v 3 -update 1 $R/sheet_v.jpg
fi
cp $TMP "$OUT" && rm -f $TMP
ffprobe -v error -show_entries format=duration,size:stream=codec_name,width,height,r_frame_rate -of compact "$OUT"
rm -rf "$FR"   # frames are only needed for the encode
