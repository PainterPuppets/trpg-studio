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
  /** 图层以外，变化明显的像素占多少（百分比）：大说明模型把别处也重画了（这些重绘不进图层） */
  outside: number
  /** 图层外框占原图面积的百分比 */
  area: number
  /** 图层由几块改动组成；丢掉了几块（零星的重绘） */
  parts: number
  dropped: number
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

/** 二值图的连通块（4 邻接）：每块的像素数和外框 */
function components(mask: Uint8Array, w: number, h: number): { label: Int32Array; parts: { id: number; area: number; x0: number; y0: number; x1: number; y1: number }[] } {
  const label = new Int32Array(w * h)
  const parts: { id: number; area: number; x0: number; y0: number; x1: number; y1: number }[] = []
  const stack = new Int32Array(w * h)
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || label[i]) continue
    const id = parts.length + 1
    const p = { id, area: 0, x0: w, y0: h, x1: -1, y1: -1 }
    let sp = 0
    stack[sp++] = i
    label[i] = id
    while (sp) {
      const j = stack[--sp]
      const x = j % w
      const y = (j - x) / w
      p.area++
      if (x < p.x0) p.x0 = x
      if (x > p.x1) p.x1 = x
      if (y < p.y0) p.y0 = y
      if (y > p.y1) p.y1 = y
      const push = (k: number) => {
        if (mask[k] && !label[k]) {
          label[k] = id
          stack[sp++] = k
        }
      }
      if (x > 0) push(j - 1)
      if (x < w - 1) push(j + 1)
      if (y > 0) push(j - w)
      if (y < h - 1) push(j + w)
    }
    parts.push(p)
  }
  return { label, parts }
}

/** 填洞：外框 [x0..x1]×[y0..y1] 里，从边上走不到的空白（被围住的）填成 1 */
function fillHoles(m: Float32Array, w: number, h: number, x0: number, y0: number, x1: number, y1: number): Float32Array {
  const out = Float32Array.from(m)
  const reach = new Uint8Array(w * h)
  const stack: number[] = []
  const seed = (x: number, y: number) => {
    const i = y * w + x
    if (!m[i] && !reach[i]) {
      reach[i] = 1
      stack.push(i)
    }
  }
  for (let x = x0; x <= x1; x++) {
    seed(x, y0)
    seed(x, y1)
  }
  for (let y = y0; y <= y1; y++) {
    seed(x0, y)
    seed(x1, y)
  }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w
    const y = (i - x) / w
    if (x > x0) seed(x - 1, y)
    if (x < x1) seed(x + 1, y)
    if (y > y0) seed(x, y - 1)
    if (y < y1) seed(x, y + 1)
  }
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) if (!m[y * w + x] && !reach[y * w + x]) out[y * w + x] = 1
  return out
}

/** 二值图膨胀 / 腐蚀（方形核，半径 r），用盒式模糊实现 */
const dilate = (m: Float32Array, w: number, h: number, r: number) => blur(m, w, h, r).map((v) => (v > 1e-4 ? 1 : 0))
const erode = (m: Float32Array, w: number, h: number, r: number) => blur(m, w, h, r).map((v) => (v > 0.9999 ? 1 : 0))

/**
 * 抠图层。改动太小（模型没改）时抛错。
 *
 * 图像模型改图时，常常把整张图的线条也轻微重画一遍（冰箱、挂架的轮廓挪了一两个像素）。
 * 逐像素比，这些细线和真正的改动混在一起：外框会撑满整张图，叠回去是一圈圈残影。所以：
 * 1. 只看明显的改动（差 > 40），先「开运算」（腐蚀再膨胀）去掉细线，剩下成块的改动；
 * 2. 把相近的碎块连起来，取最大的一块，和面积不小于它 35% 的块（例如开灯时灯和光斑），再把和它们连着的细描边接回来；
 * 3. 图层的透明度只在这些块附近才有，别处的重绘一律透明；轮廓围住的部分整块不透明（白碗放在米色台面上也不会半透明）。
 */
/**
 * 改动的透明度：明显改动成块的部分（和它连着的细描边、被它围住的部分）不透明，边缘羽化，别处透明。
 * softLo：差值低于它的像素不算改动（模型轻微调了色调、重画了木纹，不要带进图层）
 */
function objectAlpha(adata: Buffer, bdata: Buffer, w: number, h: number, softLo: number) {
  const a = { data: adata }
  const b = { data: bdata }
  const px = w * h
  // 每个像素三个通道里最大的差
  const d = new Float32Array(px)
  for (let i = 0; i < px; i++) {
    const o = i * 3
    d[i] = Math.max(Math.abs(a.data[o] - b.data[o]), Math.abs(a.data[o + 1] - b.data[o + 1]), Math.abs(a.data[o + 2] - b.data[o + 2]))
  }
  const long = Math.max(w, h)
  const strong = new Float32Array(px)
  for (let i = 0; i < px; i++) strong[i] = d[i] > 40 ? 1 : 0
  // 开运算：宽度不到 ~1% 长边的线条（重绘的轮廓）去掉
  const r = Math.max(2, Math.round(long * 0.004))
  const core = dilate(erode(strong, w, h, r), w, h, r)
  // 相近的碎块连起来（一碗面的碗、蛋、热气是几块）
  const joined = dilate(core, w, h, Math.round(long * 0.012))
  const { label, parts } = components(Uint8Array.from(joined), w, h)
  if (!parts.length) throw new Error('图几乎没有变化：模型没有按要求改')
  // 块的大小按里面真正改动的像素算，不按膨胀后的
  const size = new Float64Array(parts.length + 1)
  for (let i = 0; i < px; i++) if (core[i] && label[i]) size[label[i]]++
  const biggest = Math.max(...size)
  if (biggest < px * 0.0005) throw new Error('图几乎没有变化：模型没有按要求改')
  const kept = new Set(parts.filter((p) => size[p.id] >= biggest * 0.35).map((p) => p.id))
  // 再把和选中块连着的明显改动接回来（碗的细描边在开运算时被当成细线去掉了，但它是碗的一部分）：
  // 从选中块出发，沿着明显改动的像素走（隔几个像素的空隙也跨得过去），只在选中块附近（外扩长边的 2.5%）走，免得顺着重画的长线走遍整张图
  let wx0 = w
  let wy0 = h
  let wx1 = -1
  let wy1 = -1
  for (const p of parts)
    if (kept.has(p.id)) {
      wx0 = Math.min(wx0, p.x0)
      wy0 = Math.min(wy0, p.y0)
      wx1 = Math.max(wx1, p.x1)
      wy1 = Math.max(wy1, p.y1)
    }
  const reach = Math.round(long * 0.025)
  wx0 = Math.max(0, wx0 - reach)
  wy0 = Math.max(0, wy0 - reach)
  wx1 = Math.min(w - 1, wx1 + reach)
  wy1 = Math.min(h - 1, wy1 + reach)
  const path = dilate(strong, w, h, Math.max(1, Math.round(long * 0.006)))
  const sel = new Float32Array(px)
  const stack: number[] = []
  for (let i = 0; i < px; i++)
    if (label[i] && kept.has(label[i]) && (core[i] || strong[i])) {
      sel[i] = 1
      stack.push(i)
    }
  while (stack.length) {
    const i = stack.pop()!
    const x = i % w
    const y = (i - x) / w
    const go = (k: number, kx: number, ky: number) => {
      if (!sel[k] && path[k] && kx >= wx0 && kx <= wx1 && ky >= wy0 && ky <= wy1) {
        sel[k] = 1
        stack.push(k)
      }
    }
    if (x > 0) go(i - 1, x - 1, y)
    if (x < w - 1) go(i + 1, x + 1, y)
    if (y > 0) go(i - w, x, y - 1)
    if (y < h - 1) go(i + w, x, y + 1)
  }
  let x0 = w
  let y0 = h
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (sel[y * w + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  const pad = Math.round(long * 0.03)
  x0 = Math.max(0, x0 - pad)
  y0 = Math.max(0, y0 - pad)
  x1 = Math.min(w - 1, x1 + pad)
  y1 = Math.min(h - 1, y1 + pad)
  // 保留区：选中的部分，再往外放一点并羽化（热气、阴影这类淡的边缘留得住）
  const keep = blur(dilate(sel, w, h, Math.round(pad * 0.5)), w, h, Math.round(pad * 0.5))
  let changedOut = 0
  for (let i = 0; i < px; i++) if (keep[i] < 0.01 && d[i] > 40) changedOut++
  // 实心区：明显改动围起来的部分（碗的轮廓围住的碗身）。碗身和台面颜色接近时逐像素差很小，
  // 只按差值算透明度会让东西变半透明、透出后面的葱；所以先把轮廓「闭合」（膨胀再腐蚀），再把围住的洞填满，整块不透明
  const close = Math.max(2, Math.round(long * 0.006))
  const solidSeed = new Float32Array(px)
  for (let i = 0; i < px; i++) solidSeed[i] = sel[i] && strong[i] ? 1 : 0
  const closed = erode(dilate(solidSeed, w, h, close), w, h, close)
  const solid = fillHoles(closed, w, h, x0, y0, x1, y1)
  const solidSoft = blur(erode(solid, w, h, 1), w, h, 2)
  // 软遮罩：差得越多越不透明；先扩一点再模糊，边缘羽化；区域边上再淡出，不留硬边
  const m = new Float32Array(px)
  for (let i = 0; i < px; i++) m[i] = Math.min(1, Math.max(0, (d[i] - softLo) / 30))
  const grown = blur(m, w, h, 2)
  for (let i = 0; i < px; i++) grown[i] = Math.min(1, grown[i] * 2.2)
  const soft = blur(grown, w, h, 2)
  const alpha = new Float32Array(px)
  for (let i = 0; i < px; i++) alpha[i] = Math.max(soft[i] * Math.min(1, keep[i]), solidSoft[i])
  return { alpha, x0, y0, x1, y1, pad, changedOut, kept, parts }
}

export async function extractLayer(base: Uint8Array, edited: Uint8Array): Promise<Layer> {
  const a = await raw(base)
  const { width: w, height: h } = a
  const b = await raw(edited, w, h)
  const { alpha, x0, y0, x1, y1, pad, changedOut, kept, parts } = objectAlpha(a.data, b.data, w, h, 12)
  const px = w * h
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
      rgba[o + 3] = Math.round(255 * alpha[si] * edge)
    }
  const png = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
  const r2 = (n: number) => Math.round(n * 10) / 10
  return {
    png: new Uint8Array(png),
    width: cw,
    height: ch,
    left: r2((x0 / w) * 100),
    top: r2((y0 / h) * 100),
    widthPct: r2((cw / w) * 100),
    outside: r2((changedOut / px) * 100),
    area: r2(((cw * ch) / px) * 100),
    parts: kept.size,
    dropped: parts.length - kept.size,
  }
}

// ---------- 裁一块改、再缝回去（照 ComfyUI 的 Inpaint Crop & Stitch） ----------
//
// 上面的 extractLayer 是「整张图交给模型改，事后逐像素比较猜它改了哪里」，模型把别处轻微重画就会出残影，
// 和背景颜色接近的东西还会变半透明。成熟工具的做法是反过来：先定好改哪里（mask），只把那一块（连同一圈上下文）
// 交给模型，改完按 mask 贴回原图，mask 以外一个像素都不变，边缘羽化免得有接缝。
// nano banana 没有 mask 参数，所以 mask 是一个矩形（box），由调用方给出；裁出来的图里用红框标出 box 交给模型参考。

/** Gemini 图像模型支持的宽高比（改图时按裁剪窗口挑最接近的） */
export const CROP_ASPECTS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9'] as const
export type CropAspect = (typeof CROP_ASPECTS)[number]

export interface PctBox {
  left: number
  top: number
  width: number
  height: number
}
export interface CropPlan {
  /** 裁剪窗口（原图像素） */
  win: { left: number; top: number; width: number; height: number }
  /** box（原图像素） */
  box: { left: number; top: number; width: number; height: number }
  aspect: CropAspect
  /** 交给模型的图：裁出来的原样，和同一块画上红框（box 的位置）的参考图 */
  crop: Uint8Array
  marked: Uint8Array
  /** 原图尺寸 */
  W: number
  H: number
}

const ratioOf = (a: string) => {
  const [x, y] = a.split(':').map(Number)
  return x / y
}

/**
 * 裁剪窗口：box 四周各外扩 box 尺寸的 25%（至少原图短边的 8%），再把短的一边加长到最接近的支持比例，
 * 推回图内。交给模型的图放大到长边 1024，模型画细节更从容
 */
export async function planCrop(base: Uint8Array, pct: PctBox): Promise<CropPlan> {
  const meta = await sharp(base).metadata()
  const W = meta.width ?? 1
  const H = meta.height ?? 1
  const bx = Math.max(0, Math.round((pct.left / 100) * W))
  const by = Math.max(0, Math.round((pct.top / 100) * H))
  const bw = Math.max(8, Math.min(W - bx, Math.round((pct.width / 100) * W)))
  const bh = Math.max(8, Math.min(H - by, Math.round((pct.height / 100) * H)))
  const ctx = Math.round(Math.min(W, H) * 0.08)
  let ww = Math.min(W, bw + Math.max(ctx * 2, Math.round(bw * 0.5)))
  let wh = Math.min(H, bh + Math.max(ctx * 2, Math.round(bh * 0.5)))
  // 挑最接近的比例，只加长不裁短（加长受原图大小限制）
  const aspect = CROP_ASPECTS.reduce((best, a) => (Math.abs(Math.log(ratioOf(a) / (ww / wh))) < Math.abs(Math.log(ratioOf(best) / (ww / wh))) ? a : best), CROP_ASPECTS[0])
  const r = ratioOf(aspect)
  if (ww / wh < r) ww = Math.min(W, Math.round(wh * r))
  else wh = Math.min(H, Math.round(ww / r))
  // 原图放不下目标比例时，另一边收一点（稍微偏离比例，缝回时按窗口大小缩放，轻微拉伸看不出来）
  if (Math.abs(ww / wh - r) / r > 0.02) {
    if (ww / wh > r) ww = Math.max(bw, Math.round(wh * r))
    else wh = Math.max(bh, Math.round(ww / r))
  }
  const cx = bx + bw / 2
  const cy = by + bh / 2
  const wl = Math.round(Math.min(Math.max(0, cx - ww / 2), W - ww))
  const wt = Math.round(Math.min(Math.max(0, cy - wh / 2), H - wh))
  const win = { left: wl, top: wt, width: ww, height: wh }
  const k = 1024 / Math.max(ww, wh)
  const ow = Math.round(ww * k)
  const oh = Math.round(wh * k)
  const crop = await sharp(base).removeAlpha().extract(win).resize(ow, oh, { kernel: k > 1 ? 'lanczos3' : 'mitchell' }).png().toBuffer()
  const rx = (bx - wl) * k
  const ry = (by - wt) * k
  const stroke = Math.max(3, Math.round(Math.min(ow, oh) / 160))
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ow}" height="${oh}"><rect x="${rx}" y="${ry}" width="${bw * k}" height="${bh * k}" fill="none" stroke="#ff1f3d" stroke-width="${stroke}"/></svg>`
  const marked = await sharp(crop).composite([{ input: Buffer.from(svg) }]).png().toBuffer()
  return { win, box: { left: bx, top: by, width: bw, height: bh }, aspect, crop: new Uint8Array(crop), marked: new Uint8Array(marked), W, H }
}

export interface StitchedLayer extends Layer {
  /** box 外圈（应该没变的地方）和原图的平均差，调色以后（0–255）：大说明模型把构图也改了 */
  drift: number
  /** box 里的平均差：太小说明模型没改 */
  change: number
}

/**
 * 缝回去：模型的结果缩回裁剪窗口大小，按 box 外圈（应该没变的地方）把颜色对齐原图（模型常常整体偏一点色），
 * 图层 = box 里新画的东西（逐像素和原图比，成块的改动），边缘羽化；box 里被顺手重画的背景、box 以外都透明
 */
export async function stitchLayer(base: Uint8Array, edited: Uint8Array, plan: CropPlan): Promise<StitchedLayer> {
  const { win, box, W, H } = plan
  const a = await sharp(base).removeAlpha().extract(win).raw().toBuffer()
  const b = Buffer.from(await sharp(edited).removeAlpha().resize(win.width, win.height, { fit: 'fill', kernel: 'lanczos3' }).raw().toBuffer())
  const w = win.width
  const h = win.height
  // box 在窗口里的位置；羽化宽度 = box 短边的 12%，6–32px
  const blend = Math.round(Math.min(32, Math.max(6, Math.min(box.width, box.height) * 0.12)))
  const ix0 = box.left - win.left
  const iy0 = box.top - win.top
  const ix1 = ix0 + box.width - 1
  const iy1 = iy0 + box.height - 1
  const near = (x: number, y: number) => x >= ix0 - blend * 2 && x <= ix1 + blend * 2 && y >= iy0 - blend * 2 && y <= iy1 + blend * 2
  // 外圈：窗口里离 box 有一段距离的地方，按它对齐颜色（每个通道的均值和标准差）
  const ring: number[] = []
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (!near(x, y)) ring.push(y * w + x)
  const gain = [1, 1, 1]
  const shift = [0, 0, 0]
  if (ring.length > 500) {
    for (let c = 0; c < 3; c++) {
      let ma = 0
      let mb = 0
      for (const i of ring) {
        ma += a[i * 3 + c]
        mb += b[i * 3 + c]
      }
      ma /= ring.length
      mb /= ring.length
      let va = 0
      let vb = 0
      for (const i of ring) {
        va += (a[i * 3 + c] - ma) ** 2
        vb += (b[i * 3 + c] - mb) ** 2
      }
      const g = Math.min(1.25, Math.max(0.8, Math.sqrt(va / ring.length) / Math.max(1, Math.sqrt(vb / ring.length))))
      gain[c] = g
      shift[c] = ma - mb * g
    }
    for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) b[i * 3 + c] = Math.max(0, Math.min(255, Math.round(b[i * 3 + c] * gain[c] + shift[c])))
  }
  let drift = 0
  for (const i of ring) drift += Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2])
  drift = ring.length ? drift / ring.length / 3 : 0
  let change = 0
  let n = 0
  for (let y = iy0; y <= iy1; y++)
    for (let x = ix0; x <= ix1; x++) {
      const i = y * w + x
      change += Math.abs(a[i * 3] - b[i * 3]) + Math.abs(a[i * 3 + 1] - b[i * 3 + 1]) + Math.abs(a[i * 3 + 2] - b[i * 3 + 2])
      n++
    }
  change = n ? change / n / 3 : 0
  // 遮罩：box 往外扩 blend/2，再模糊 blend/2 → box 里不透明，往外 blend 像素内淡出
  const m = new Float32Array(w * h)
  const g2 = Math.round(blend / 2)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = x >= ix0 - g2 && x <= ix1 + g2 && y >= iy0 - g2 && y <= iy1 + g2 ? 1 : 0
  const boxMask = blur(m, w, h, g2)
  // box 里也只留真正新画的东西：模型常把框里的背景一起重画（桌面颜色变了、桌边挪了几个像素），
  // 整块贴回去就是一块看得出的补丁。所以框外当作没变，框里按逐像素差找出成块的改动，其余透明，背景还用原图
  const bb = Buffer.from(b)
  for (let i = 0; i < w * h; i++) if (boxMask[i] <= 0) for (let c = 0; c < 3; c++) bb[i * 3 + c] = a[i * 3 + c]
  let obj: Float32Array
  try {
    obj = objectAlpha(a, bb, w, h, 24).alpha
  } catch (e) {
    if (process.env.LAYER_DEBUG) console.error(e)
    obj = new Float32Array(w * h)
  }
  // 原图是透明底（抠好的立绘）时，原图透明的地方图层也透明：改表情时模型顺手画到背景上的东西不留下
  const baseAlpha = await sharp(base).ensureAlpha().extract(win).extractChannel(3).raw().toBuffer()
  const mask = new Float32Array(w * h)
  let lx0 = w
  let ly0 = h
  let lx1 = -1
  let ly1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const v = Math.min(boxMask[i], obj[i]) * (baseAlpha[i] / 255)
      mask[i] = v
      if (v > 1 / 255) {
        if (x < lx0) lx0 = x
        if (x > lx1) lx1 = x
        if (y < ly0) ly0 = y
        if (y > ly1) ly1 = y
      }
    }
  if (lx1 < 0) throw new Error('红框里几乎没有新画的东西：模型没有按要求改')
  const cw = lx1 - lx0 + 1
  const ch = ly1 - ly0 + 1
  const rgba = Buffer.alloc(cw * ch * 4)
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const si = (ly0 + y) * w + (lx0 + x)
      const o = (y * cw + x) * 4
      rgba[o] = b[si * 3]
      rgba[o + 1] = b[si * 3 + 1]
      rgba[o + 2] = b[si * 3 + 2]
      rgba[o + 3] = Math.round(255 * Math.min(1, mask[si]))
    }
  const png = await sharp(rgba, { raw: { width: cw, height: ch, channels: 4 } }).png({ compressionLevel: 9 }).toBuffer()
  const r2 = (v: number) => Math.round(v * 10) / 10
  const gx = win.left + lx0
  const gy = win.top + ly0
  return {
    png: new Uint8Array(png),
    width: cw,
    height: ch,
    left: r2((gx / W) * 100),
    top: r2((gy / H) * 100),
    widthPct: r2((cw / W) * 100),
    outside: 0,
    area: r2(((cw * ch) / (W * H)) * 100),
    parts: 1,
    dropped: 0,
    drift: r2(drift),
    change: r2(change),
  }
}
