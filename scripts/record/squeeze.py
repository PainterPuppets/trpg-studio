#!/usr/bin/env python3
"""把录屏里画面不动的时间压短：有变化的部分照常速度，每段静止最多留 HOLD 秒（字幕来得及读）。

  python3 scripts/record/squeeze.py 输入.webm 输出.mp4 [HOLD 秒，默认 3] [宽 高：缩放并居中补边到这个尺寸]

先用 ffmpeg 的 mpdecimate 找出「和上一帧不一样」的帧的时间点，再按这些时间点算出要保留的区间，用 select 截出来。
"""
import re
import subprocess
import sys

src, dst = sys.argv[1], sys.argv[2]
hold = float(sys.argv[3]) if len(sys.argv) > 3 else 3.0
size = (int(sys.argv[4]), int(sys.argv[5])) if len(sys.argv) > 5 else None

dur = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src], capture_output=True, text=True).stdout)
log = subprocess.run(['ffmpeg', '-hide_banner', '-i', src, '-vf', 'mpdecimate=hi=64*100000:lo=64*20:frac=0.004,showinfo', '-f', 'null', '-'], capture_output=True, text=True).stderr
changed = [float(m) for m in re.findall(r'pts_time:([0-9.]+)', log)]
changed.append(dur)

keep = []
for a, b in zip(changed, changed[1:]):
    end = min(b, a + hold)
    if keep and a - keep[-1][1] < 0.05:
        keep[-1][1] = end
    else:
        keep.append([a, end])

expr = '+'.join(f'between(t,{a:.3f},{b:.3f})' for a, b in keep)
vf = f"select='{expr}',setpts=N/25/TB"
if size:
    w, h = size
    vf += f',scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=0x0f1715'
vf += ',format=yuv420p'
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-vf', vf, '-r', '25', '-an', '-c:v', 'libx264', '-crf', '30', '-preset', 'medium', dst], check=True)
out = float(subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dst], capture_output=True, text=True).stdout)
print(f'{src}: {dur:.0f}s → {out:.0f}s（{len(keep)} 段）')
