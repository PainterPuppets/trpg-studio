import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { extractLayer } from './layer'

// 一张 400×800 的渐变底图；「改过的图」在 (100,400) 放一个 120×80 的红块，别处加一点重绘噪点
const W = 400
const H = 800
const img = async (paint?: (x: number, y: number) => [number, number, number] | null, noise = 0) => {
  const buf = Buffer.alloc(W * H * 3)
  for (let y = 0; y < H; y++)
    for (let x = 0; x < W; x++) {
      const o = (y * W + x) * 3
      const n = noise ? ((x * 7 + y * 13) % (noise * 2)) - noise : 0
      const c = paint?.(x, y) ?? [40 + (x * 100) / W + n, 60 + (y * 80) / H + n, 90 + n]
      buf[o] = c[0]
      buf[o + 1] = c[1]
      buf[o + 2] = c[2]
    }
  return new Uint8Array(await sharp(buf, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer())
}

describe('从改过的图抠图层', () => {
  it('找到改动的那一块，位置换算成百分比；别处的轻微重绘不算', async () => {
    const base = await img()
    const edited = await img((x, y) => (x >= 100 && x < 220 && y >= 400 && y < 480 ? [220, 30, 30] : null), 4)
    const l = await extractLayer(base, edited)
    // 带一圈留白（长边的 3%）
    expect(l.left).toBeGreaterThan(15)
    expect(l.left).toBeLessThan(25)
    expect(l.top).toBeGreaterThan(44)
    expect(l.top).toBeLessThan(50)
    expect(l.widthPct).toBeGreaterThan(30)
    expect(l.widthPct).toBeLessThan(50)
    expect(l.outside).toBe(0)
    const meta = await sharp(l.png).metadata()
    expect(meta.channels).toBe(4)
    // 红块中心不透明，抠出来的角落透明
    const { data, info } = await sharp(l.png).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    expect(at(Math.round(info.width / 2), Math.round(info.height / 2))).toBeGreaterThan(240)
    expect(at(1, 1)).toBeLessThan(10)
  })
  it('没改：报错', async () => {
    const base = await img()
    await expect(extractLayer(base, base)).rejects.toThrow(/没有变化/)
  })
})
