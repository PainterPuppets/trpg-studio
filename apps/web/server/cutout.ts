// 抠出透明底：图像模型不会直接画透明背景，就让它在纯绿底上画（立绘、单独的物件），再把连着边框的绿色抠掉。
// 背景色从边框取。绿幕按「绿比红蓝多多少」抠（被发丝围住的绿也抠掉，所以提示词要求主体不用绿色）；
// 别的纯色背景只抠从边框连过来的那一片。边缘按颜色接近程度半透明，再去掉边上泛的绿光。
import sharp from 'sharp'

/** 生图时加在提示词后面 */
export const CUTOUT_PROMPT = '背景必须是均匀的纯绿色（#00FF00，像绿幕），没有渐变、阴影、地面和任何物件；画面主体本身不要用绿色，主体完整地在画面里，四周留一点空。'

export interface Cutout {
  png: Uint8Array
  width: number
  height: number
  /** 抠掉的背景占整张图的百分比：太小说明模型没画纯色背景 */
  removed: number
}

export async function cutout(img: Uint8Array): Promise<Cutout> {
  const { data, info } = await sharp(img).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const w = info.width
  const h = info.height
  const px = w * h
  // 背景色：边框像素各通道的中位数
  const border: number[][] = [[], [], []]
  const take = (x: number, y: number) => {
    const o = (y * w + x) * 4
    for (let c = 0; c < 3; c++) border[c].push(data[o + c])
  }
  for (let x = 0; x < w; x++) {
    take(x, 0)
    take(x, h - 1)
  }
  for (let y = 0; y < h; y++) {
    take(0, y)
    take(w - 1, y)
  }
  const bg = border.map((v) => v.sort((a, b) => a - b)[v.length >> 1])
  const dist = new Float32Array(px)
  for (let i = 0; i < px; i++) {
    const o = i * 4
    dist[i] = Math.max(Math.abs(data[o] - bg[0]), Math.abs(data[o + 1] - bg[1]), Math.abs(data[o + 2] - bg[2]))
  }
  const LO = 30
  const HI = 90
  // 从边框出发，沿着「接近背景色」的像素走：走到的才是背景
  const isBg = new Uint8Array(px)
  const stack: number[] = []
  const seed = (i: number) => {
    if (!isBg[i] && dist[i] < HI) {
      isBg[i] = 1
      stack.push(i)
    }
  }
  for (let x = 0; x < w; x++) {
    seed(x)
    seed((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    seed(y * w)
    seed(y * w + w - 1)
  }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w
    // 只从明显是背景的像素继续往里走，过渡带的像素停下（不顺着头发边一路渗进去）
    if (dist[i] >= LO * 1.5) continue
    if (x > 0) seed(i - 1)
    if (x < w - 1) seed(i + 1)
    if (i >= w) seed(i - w)
    if (i < px - w) seed(i + w)
  }
  const out = Buffer.from(data)
  let removed = 0
  const green = bg[1] > bg[0] + 60 && bg[1] > bg[2] + 60
  for (let i = 0; i < px; i++) {
    const o = i * 4
    let a = 1
    if (isBg[i]) a = Math.min(1, Math.max(0, (dist[i] - LO) / (HI - LO)))
    // 绿幕：被发丝、手臂围住、从边框走不到的绿色也抠掉，按「绿比红蓝多多少」算透明度（主体本身不用绿色）
    const k = data[o + 1] - Math.max(data[o], data[o + 2])
    if (green) a = Math.min(a, 1 - Math.min(1, Math.max(0, (k - 45) / 55)))
    if (a < 0.02) removed++
    // 边上泛绿（半透明的边、发丝缝里透出的一点绿）：绿通道压到不超过红蓝里大的那个
    if (green && (a < 1 || k > 12)) out[o + 1] = Math.min(out[o + 1], Math.max(out[o], out[o + 2]))
    out[o + 3] = Math.round(data[o + 3] * a)
  }
  // 裁到主体外框（四周留 2%）
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (out[(y * w + x) * 4 + 3] > 8) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  if (x1 < 0) throw new Error('抠图后什么都没剩下：模型可能没有画主体')
  const m = Math.round(Math.max(w, h) * 0.02)
  x0 = Math.max(0, x0 - m)
  y0 = Math.max(0, y0 - m)
  x1 = Math.min(w - 1, x1 + m)
  y1 = Math.min(h - 1, y1 + m)
  const png = await sharp(out, { raw: { width: w, height: h, channels: 4 } })
    .extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
    .png({ compressionLevel: 9 })
    .toBuffer()
  return { png: new Uint8Array(png), width: x1 - x0 + 1, height: y1 - y0 + 1, removed: Math.round((removed / px) * 1000) / 10 }
}
