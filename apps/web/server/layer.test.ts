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
  it('模型把整张图的轮廓重画了一遍：细线残影不进图层，外框只围住真正改动的那一块', async () => {
    const base = await img()
    // 改过的图：红块之外，到处是 2px 宽的「重画的轮廓线」（横竖各几条，横跨整张图）
    const line = (x: number, y: number) => (x % 90 < 2 || y % 130 < 2 ? [250, 250, 250] as [number, number, number] : null)
    const edited = await img((x, y) => (x >= 100 && x < 220 && y >= 400 && y < 480 ? [220, 30, 30] : line(x, y)))
    const l = await extractLayer(base, edited)
    // 穿过红块的线会被带进来一小段（不超过长边的 2.5%），远处的线都不进来；旧做法外框是整张图
    expect(l.widthPct).toBeLessThan(60)
    expect(l.area).toBeLessThan(25)
    const { data, info } = await sharp(l.png).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    expect(at(Math.round(info.width / 2), Math.round(info.height / 2))).toBeGreaterThan(240)
    // 轮廓线留在图层以外，算作「别处重画」
    expect(l.outside).toBeGreaterThan(0)
  })
  it('东西和背景颜色接近（白碗放在米色台面上）：轮廓围住的部分整块不透明，不会半透明', async () => {
    const base = await img()
    // 改过的图：一个 120×80 的碗，4px 深色描边；碗里大部分是面和蛋（明显的改动），描边内侧一圈 10px 的碗身和底图几乎一样（差不到 10）
    const edited = await img((x, y) => {
      if (x < 100 || x >= 220 || y < 400 || y >= 480) return null
      if (x < 104 || x >= 216 || y < 404 || y >= 476) return [10, 10, 10]
      if (x >= 114 && x < 206 && y >= 414 && y < 466) return (x + y) % 9 < 4 ? [250, 200, 40] : [200, 120, 60]
      return [40 + (x * 100) / W + 8, 60 + (y * 80) / H + 8, 98]
    })
    const l = await extractLayer(base, edited)
    const { data, info } = await sharp(l.png).raw().toBuffer({ resolveWithObject: true })
    const at = (x: number, y: number) => data[(y * info.width + x) * 4 + 3]
    // 描边内侧那一圈碗身：差值很小，但被描边围住，应该不透明
    const cx = Math.round(((209 / W) * 100 - l.left) / l.widthPct * info.width)
    const cy = Math.round((469 - (l.top / 100) * H) * (info.width / ((l.widthPct / 100) * W)))
    expect(at(cx, cy)).toBeGreaterThan(240)
  })
  it('没改：报错', async () => {
    const base = await img()
    await expect(extractLayer(base, base)).rejects.toThrow(/没有变化/)
  })
})
