#!/bin/bash
# notrail pitch: encode the JPEG frames + soundtrack -> web/media/notrail-pitch.mp4 (H.264 two-pass + AAC, faststart,
# narration.srt muxed as a soft subtitle track), loudness check, 1 fps contact sheet, poster, 12 review stills.
# Deletes the frames after a successful encode (disk is tight). Budget: <= 40 MB.
set -e
K="$(cd "$(dirname "$0")" && pwd -W)"; R=G:/notrail-render/pitch; WEB="$K/../../web/media"
mkdir -p "$WEB"
FR=$R/frames/h
N=$(node -e "console.log(require('$K/timeline.json').TOTAL)")
LAST=$(printf "f%04d.jpg" $((N - 1)))
[ -f "$FR/$LAST" ] || { echo "frames incomplete ($FR, want $LAST)"; exit 1; }
[ -f "$K/audio/soundtrack.wav" ] || { echo "soundtrack.wav missing"; exit 1; }
OUT="$WEB/notrail-pitch.mp4"; VB=${VB:-1700k}
TMP=$R/final.mp4
VF="scale=out_color_matrix=bt709:out_range=tv:in_range=pc,format=yuv420p"
X264="-c:v libx264 -preset slow -tune animation -b:v $VB -maxrate 4M -bufsize 6M -profile:v high -g 60 -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv"
( cd $R && ffmpeg -v error -y -framerate 30 -i "$FR/f%04d.jpg" -vf "$VF" $X264 -pass 1 -passlogfile $R/x264 -an -f mp4 NUL )
( cd $R && ffmpeg -v error -y -framerate 30 -i "$FR/f%04d.jpg" -i "$K/audio/soundtrack.wav" -i "$K/narration.srt" -map 0:v -map 1:a -map 2:s -vf "$VF" $X264 -pass 2 -passlogfile $R/x264 \
  -c:a aac -b:a 160k -ar 48000 -c:s mov_text -metadata:s:s:0 language=eng -metadata:s:s:0 title="Narration" -disposition:s:0 0 -movflags +faststart $TMP )
rm -f $R/x264*
echo "== loudness after AAC"; ffmpeg -nostats -hide_banner -i $TMP -map 0:a -af ebur128=peak=true -f null - 2>&1 | grep -E "^\s+(I:|Peak:)"
ffmpeg -v error -y -i $TMP -vf "fps=1/2,scale=320:-1,tile=8x10:padding=4:color=0x888888" -frames:v 1 -q:v 3 -update 1 $R/sheet.jpg
# poster: the wordmark + tagline frame
ffmpeg -v error -y -i "$FR/f0350.jpg" -q:v 2 -update 1 "$WEB/notrail-pitch-poster.jpg"
# 12 review stills from the FINAL mp4 (one per section)
SEL=$(node -e "const t=require('$K/timeline.json');const c=Object.fromEntries(t.ids.map((id,i)=>[id,t.cuts[i]]));const fr=[200,c.brand+60,c.problem+200,c.problem+460,c.solution+380,c.demo+190,c.demo+620,c.demo+1180,c.evidence+190,c.arch+540,c.threat+360,c.threat+660,c.tracks+280,c.end+150];console.log(fr.filter((_,i)=>![1,4].includes(i)).map(f=>'eq(n\\\\,'+f+')').join('+'))")
ffmpeg -v error -y -i $TMP -vf "select='$SEL',scale=640:-1,tile=3x4:padding=6:color=0x888888" -frames:v 1 -vsync 0 -q:v 3 -update 1 "$K/stills.jpg"
cp $TMP "$OUT" && rm -f $TMP
ffprobe -v error -show_entries format=duration,size:stream=codec_type,codec_name,width,height,r_frame_rate,bit_rate -of compact "$OUT"
rm -rf "$FR"   # frames are only needed for the encode
