import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { extractLayer, planCrop, stitchLayer } from './layer'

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

describe('裁一块改、再缝回去（Crop & Stitch）', () => {
  it('裁剪窗口：box 外扩一圈、挑支持的比例、收在图内；给模型的图长边 1024，另有一张画了红框', async () => {
    const base = await img()
    const p = await planCrop(base, { left: 25, top: 50, width: 30, height: 10 })
    expect(p.box).toEqual({ left: 100, top: 400, width: 120, height: 80 })
    expect(p.win.left).toBeLessThanOrEqual(100)
    expect(p.win.left + p.win.width).toBeGreaterThanOrEqual(220)
    expect(p.win.left).toBeGreaterThanOrEqual(0)
    expect(p.win.left + p.win.width).toBeLessThanOrEqual(W)
    const [x, y] = p.aspect.split(':').map(Number)
    expect(Math.abs(p.win.width / p.win.height - x / y)).toBeLessThan(0.05)
    const m = await sharp(p.crop).metadata()
    expect(Math.max(m.width!, m.height!)).toBe(1024)
    const diff = await sharp(p.marked).raw().toBuffer()
    const orig = await sharp(p.crop).removeAlpha().raw().toBuffer()
    expect(diff.equals(orig)).toBe(false)
  })

  it('缝回：box 里只留新画的东西（模型顺手重画的背景不进图层），模型整体偏的色按外圈对齐回来', async () => {
    const base = await img()
    const p = await planCrop(base, { left: 25, top: 50, width: 30, height: 10 })
    // 「模型的结果」：裁出来的那块整体偏亮 12；box 里画一个红块，红块旁边的背景也被「重画」得再亮 18
    const crop = await sharp(p.crop).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const k = crop.info.width / p.win.width
    const out = Buffer.from(crop.data)
    for (let yy = 0; yy < crop.info.height; yy++)
      for (let xx = 0; xx < crop.info.width; xx++) {
        const o = (yy * crop.info.width + xx) * 3
        const gx = p.win.left + xx / k
        const gy = p.win.top + yy / k
        const red = gx >= 110 && gx < 170 && gy >= 410 && gy < 470
        const inBox = gx >= 100 && gx < 220 && gy >= 400 && gy < 480
        for (let c = 0; c < 3; c++) out[o + c] = red ? [220, 30, 30][c] : Math.min(255, out[o + c] + 12 + (inBox ? 18 : 0))
      }
    const edited = await sharp(out, { raw: { width: crop.info.width, height: crop.info.height, channels: 3 } }).png().toBuffer()
    const l = await stitchLayer(base, new Uint8Array(edited), p)
    expect(l.drift).toBeLessThan(3)
    expect(l.change).toBeGreaterThan(20)
    // 图层只框住红块附近，不是整个 box
    const lx = (l.left / 100) * W
    const lw = (l.widthPct / 100) * W
    expect(lx).toBeGreaterThan(90)
    expect(lx).toBeLessThanOrEqual(110)
    expect(lx + lw).toBeGreaterThanOrEqual(170)
    expect(lx + lw).toBeLessThan(205)
    const { data, info } = await sharp(l.png).raw().toBuffer({ resolveWithObject: true })
    const alphaAt = (gx: number, gy: number) => data[((gy - Math.round((l.top / 100) * H)) * info.width + (gx - Math.round(lx))) * 4 + 3]
    expect(alphaAt(140, 440)).toBe(255)
    // 红块外、box 里被重画的背景：透明
    expect(alphaAt(Math.round(lx + lw) - 2, 440)).toBeLessThan(60)
  })

})
