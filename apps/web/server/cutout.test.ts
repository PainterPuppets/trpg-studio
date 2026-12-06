import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { cutout } from './cutout'

/** 绿底上一个灰色方块（主体），方块里挖一个被围住的绿色小洞（像发丝之间透出的绿） */
async function greenScreen() {
  const W = 200
  const H = 300
  const px = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3
      const body = x >= 50 && x < 150 && y >= 60 && y < 260
      const hole = x >= 90 && x < 110 && y >= 100 && y < 120
      const c = body && !hole ? [120, 118, 125] : [12, 210, 30]
      px[o] = c[0]
      px[o + 1] = c[1]
      px[o + 2] = c[2]
    }
  return new Uint8Array(await sharp(px, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer())
}

describe('抠透明底', () => {
  it('绿底抠掉，被主体围住的绿也抠掉，主体不透明，裁到主体外框', async () => {
    const c = await cutout(await greenScreen())
    expect(c.removed).toBeGreaterThan(50)
    // 外框：主体 100×200，四周各留长边的 2%（6px）
    expect(c.width).toBe(112)
    expect(c.height).toBe(212)
    const { data, info } = await sharp(c.png).raw().toBuffer({ resolveWithObject: true })
    const alpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    expect(alpha(6 + 10, 6 + 10)).toBe(255) // 主体
    expect(alpha(6 + 50, 6 + 50)).toBe(0) // 被围住的绿洞
    expect(alpha(1, 1)).toBe(0) // 背景
  })
})
