// 从「只改了一处」的图里抠出图层：和原图逐像素比，改动集中的那一块抠成透明背景的 PNG，记下它在原图上的位置。
// 页面把图层按这个位置叠在原图上，看起来就和模型改出来的整张图一样（例如点了「放下夜宵」，茶几上出现夜宵）。
import sharp from 'sharp'

export interface Layer {
  png: Uint8Array
  width: number
  height: number
  /** 在原图上的位置，百分比 */
  left: number
  top: number
  widthPct: number
  /** 改动区域以外，变化明显的像素占多少（百分比）：大说明模型把别处也重画了 */
  outside: number
}

const raw = async (img: Uint8Array, w?: number, h?: number) => {
  const s = sharp(img).removeAlpha()
  const r = await (w && h ? s.resize(w, h, { fit: 'fill' }) : s).raw().toBuffer({ resolveWithObject: true })
  return { data: r.data, width: r.info.width, height: r.info.height }
}

/** 单通道盒式模糊（可分离，两遍） */
function blur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  const n = 2 * r + 1
  for (let y = 0; y < h; y++) {
    let acc = 0
    for (let x = -r; x <= r; x++) acc += src[y * w + Math.min(w - 1, Math.max(0, x))]
    for (let x = 0; x < w; x++) {
      tmp[y * w + x] = acc / n
      acc += src[y * w + Math.min(w - 1, x + r + 1)] - src[y * w + Math.max(0, x - r)]
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0
    for (let y = -r; y <= r; y++) acc += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = acc / n
      acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]
    }
  }
  return out
}

/** 抠图层。改动太小（模型没改）时抛错 */
export async function extractLayer(base: Uint8Array, edited: Uint8Array): Promise<Layer> {
  const a = await raw(base)
  const { width: w, height: h } = a
  const b = await raw(edited, w, h)
  const px = w * h
  // 每个像素三个通道里最大的差
  const d = new Float32Array(px)
  for (let i = 0; i < px; i++) {
    const o = i * 3
    d[i] = Math.max(Math.abs(a.data[o] - b.data[o]), Math.abs(a.data[o + 1] - b.data[o + 1]), Math.abs(a.data[o + 2] - b.data[o + 2]))
  }
  // 主体：模糊后仍然明显的地方（零星的重绘噪点会被抹平）
  const sm = blur(d, w, h, 8)
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (sm[y * w + x] > 22) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) throw new Error('图几乎没有变化：模型没有按要求改')
  const pad = Math.round(Math.max(w, h) * 0.03)
  x0 = Math.max(0, x0 - pad)
  y0 = Math.max(0, y0 - pad)
  x1 = Math.min(w - 1, x1 + pad)
  y1 = Math.min(h - 1, y1 + pad)
  let changedOut = 0
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if ((x < x0 || x > x1 || y < y0 || y > y1) && d[y * w + x] > 40) changedOut++
  // 软遮罩：差得越多越不透明；先扩一点再模糊，边缘羽化；区域边上再淡出，不留硬边
  const m = new Float32Array(px)
  for (let i = 0; i < px; i++) m[i] = Math.min(1, Math.max(0, (d[i] - 12) / 30))
  const grown = blur(m, w, h, 2)
  for (let i = 0; i < px; i++) grown[i] = Math.min(1, grown[i] * 2.2)
  const soft = blur(grown, w, h, 2)
  const cw = x1 - x0 + 1
  const ch = y1 - y0 + 1
  const fade = Math.max(4, Math.round(pad * 0.6))
  const rgba = Buffer.alloc(cw * ch * 4)
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const si = (y0 + y) * w + (x0 + x)
      const edge = Math.min(1, Math.min(x, y, cw - 1 - x, ch - 1 - y) / fade)
      const o = (y * cw + x) * 4
      rgba[o] = b.data[si * 3]
      rgba[o + 1] = b.data[si * 3 + 1]
      rgba[o + 2] = b.data[si * 3 + 2]
      rgba[o + 3] = Math.round(255 * soft[si] * edge)
    }
  const png = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
  const r2 = (n: number) => Math.round(n * 10) / 10
  return { png: new Uint8Array(png), width: cw, height: ch, left: r2((x0 / w) * 100), top: r2((y0 / h) * 100), widthPct: r2((cw / w) * 100), outside: r2((changedOut / px) * 100) }
}
