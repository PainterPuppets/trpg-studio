#!/usr/bin/env python3
"""手机录像（390×844）放进 1440×900 的画面中间，字幕画在手机左边，不挡手机界面。

  python3 scripts/record/compose.py phone.webm phone.captions.json 输出.mp4

captions.json 是录制脚本记下的 [{ t: 秒, text }]，每条显示到下一条开始。需要 Pillow。
"""
import json
import subprocess
import sys
import tempfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

src, caps_file, dst = sys.argv[1:4]
caps = json.load(open(caps_file))
dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src], capture_output=True, text=True).stdout)
font = ImageFont.truetype('/System/Library/Fonts/Hiragino Sans GB.ttc', 30)
tmp = Path(tempfile.mkdtemp())


def card(text, path, width=420):
    """白字圆角卡片，按宽度折行"""
    lines, cur = [], ''
    for ch in text:
        if font.getlength(cur + ch) > width - 48:
            lines.append(cur)
            cur = ''
        cur += ch
    lines.append(cur)
    h = 36 + 46 * len(lines)
    im = Image.new('RGBA', (width, h), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((0, 0, width - 1, h - 1), 16, fill=(255, 255, 255, 26), outline=(255, 255, 255, 60))
    for i, l in enumerate(lines):
        d.text((24, 18 + 46 * i), l, font=font, fill=(255, 248, 238, 255))
    im.save(path)
    return h


inputs, chain, last = [], [], '[b]'
for i, c in enumerate(caps):
    end = caps[i + 1]['t'] if i + 1 < len(caps) else dur
    png = tmp / f'{i}.png'
    h = card(c['text'], png)
    inputs += ['-i', str(png)]
    out = f'[v{i}]'
    chain.append(f"{last}[{i + 1}]overlay=x=60:y={(900 - h) // 2}:enable='between(t,{c['t']:.2f},{end:.2f})'{out}")
    last = out
vf = ';'.join(['[0]scale=-2:900,pad=1440:900:(ow-iw)/2:0:color=0x0f1715[b]'] + chain)
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, *inputs, '-filter_complex', vf, '-map', last, '-r', '25', '-an', '-c:v', 'libx264', '-crf', '20', '-pix_fmt', 'yuv420p', dst], check=True)
print(dst)
