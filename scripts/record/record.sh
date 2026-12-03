#!/usr/bin/env bash
# 录制演示视频并转成 docs/demo.gif（需要 ffmpeg）
set -euo pipefail
cd "$(dirname "$0")"
rm -rf ../../test-results/record
pnpm exec playwright test -c playwright.config.ts
video=$(find ../../test-results/record -name '*.webm' | head -1)
mkdir -p ../../docs
ffmpeg -y -loglevel error -i "$video" -vf "fps=8,scale=960:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" ../../docs/demo.gif
ls -lh ../../docs/demo.gif
