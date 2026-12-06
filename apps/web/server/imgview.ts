// 给 Agent 看图用的辅助：叠百分比网格、裁出一块放大、把图层叠回原图。
// 模型从图上目测坐标误差很大（几个百分点就偏出一个物件），网格上的刻度让它能「量」而不是猜。
// 刻度永远是原图上的百分比：裁剪放大后读到的数字可以直接写进页面的 left / top / width。
import sharp from 'sharp'

export interface Box {
  /** 百分比，相对原图 */
  left: number
  top: number
  width: number
  height: number
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n))
const r1 = (n: number) => Math.round(n * 10) / 10

/** 裁剪范围收进图内，太小的放大到至少 5% */
export function normBox(b: Box): Box {
  const width = clamp(b.width, 5, 100)
  const height = clamp(b.height, 5, 100)
  return { left: clamp(b.left, 0, 100 - width), top: clamp(b.top, 0, 100 - height), width, height }
}

/** 一段范围（百分比）里画几条线：大约 8–12 条，取 1 / 2 / 5 / 10 / 20 */
function niceStep(span: number): number {
  for (const s of [1, 2, 5, 10, 20]) if (span / s <= 12) return s
  return 25
}

/** 网格 SVG：view 是这块画面在原图上的范围（百分比），w×h 是输出像素 */
function gridSvg(w: number, h: number, view: Box): string {
  const sx = niceStep(view.width)
  const sy = niceStep(view.height)
  const font = Math.round(clamp(Math.min(w, h) / 34, 11, 22))
  const lines: string[] = []
  const labels: string[] = []
  const xAt = (p: number) => ((p - view.left) / view.width) * w
  const yAt = (p: number) => ((p - view.top) / view.height) * h
  for (let p = Math.ceil(view.left / sx) * sx; p <= view.left + view.width + 1e-9; p += sx) {
    const x = r1(xAt(p))
    const major = p % (sx * 5) === 0 || sx >= 10
    lines.push(`<line x1="${x}" y1="0" x2="${x}" y2="${h}" class="${major ? 'M' : 'm'}"/>`)
    if (x > font && x < w - font) labels.push(`<text x="${x + 3}" y="${font + 2}" class="t">${p}</text>`)
  }
  for (let p = Math.ceil(view.top / sy) * sy; p <= view.top + view.height + 1e-9; p += sy) {
    const y = r1(yAt(p))
    const major = p % (sy * 5) === 0 || sy >= 10
    lines.push(`<line x1="0" y1="${y}" x2="${w}" y2="${y}" class="${major ? 'M' : 'm'}"/>`)
    if (y > font * 2 && y < h - 4) labels.push(`<text x="3" y="${y - 3}" class="t">${p}</text>`)
  }
  // 线和字都画两遍（深色描边 + 亮色），深浅背景上都看得清
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><style>
    line { stroke-width: 1; } .M { stroke: rgba(255,40,90,.85); stroke-width: 1.6; } .m { stroke: rgba(255,255,255,.55); stroke-dasharray: 4 4; }
    .t { font: 700 ${font}px sans-serif; fill: #fff; stroke: rgba(0,0,0,.85); stroke-width: 3px; paint-order: stroke; }
  </style>${lines.join('')}${labels.join('')}</svg>`
}

/**
 * 看图：可选裁剪（百分比，放大到长边约 1000px）和网格。
 * 返回 PNG 和说明（网格刻度的含义），说明写进工具结果给模型
 */
export async function viewImage(img: Uint8Array, opts: { grid?: boolean; crop?: Box } = {}): Promise<{ png: Uint8Array; note: string }> {
  const meta = await sharp(img).metadata()
  const W = meta.width ?? 1
  const H = meta.height ?? 1
  const view = opts.crop ? normBox(opts.crop) : { left: 0, top: 0, width: 100, height: 100 }
  const px = { left: Math.round((view.left / 100) * W), top: Math.round((view.top / 100) * H), width: Math.max(1, Math.round((view.width / 100) * W)), height: Math.max(1, Math.round((view.height / 100) * H)) }
  px.width = Math.min(px.width, W - px.left)
  px.height = Math.min(px.height, H - px.top)
  // 整张图长边不超过 1200（模型那边也会缩）；裁剪的放大到长边 1000，但最多放大 4 倍
  const long = Math.max(px.width, px.height)
  const target = opts.crop ? Math.min(1000, long * 4) : Math.min(1200, long)
  const k = target / long
  const w = Math.max(1, Math.round(px.width * k))
  const h = Math.max(1, Math.round(px.height * k))
  let s = sharp(img).extract(px).resize(w, h, { kernel: k > 1 ? 'lanczos3' : 'mitchell' })
  if (opts.grid) s = sharp(await s.png().toBuffer()).composite([{ input: Buffer.from(gridSvg(w, h, view)) }])
  const png = new Uint8Array(await s.png().toBuffer())
  const where = opts.crop ? `原图 left ${r1(view.left)}–${r1(view.left + view.width)}%、top ${r1(view.top)}–${r1(view.top + view.height)}% 这一块，放大了 ${r1(k)} 倍` : '整张图'
  const note = opts.grid ? `${where}。网格刻度是原图上的百分比（横向数字 = left，纵向数字 = top），可以直接用来写位置。` : where
  return { png, note }
}

/**
 * 把图层叠回原图看效果：整张合成图（图层的范围描红框）+ 图层那一块放大的合成图。
 * pos 是图层在原图上的位置（百分比，高度按图层比例）
 */
export async function composeLayer(base: Uint8Array, layer: Uint8Array, pos: { left: number; top: number; width: number }): Promise<{ full: Uint8Array; zoom: Uint8Array; box: Box }> {
  const bm = await sharp(base).metadata()
  const lm = await sharp(layer).metadata()
  const W = bm.width ?? 1
  const H = bm.height ?? 1
  const lw = Math.max(1, Math.round((pos.width / 100) * W))
  const lh = Math.max(1, Math.round(lw * ((lm.height ?? 1) / (lm.width ?? 1))))
  const left = Math.round((pos.left / 100) * W)
  const top = Math.round((pos.top / 100) * H)
  // 超出原图的部分裁掉（composite 不接受越界）
  const cw = Math.min(lw, W - left)
  const ch = Math.min(lh, H - top)
  const scaled = await sharp(layer).resize(lw, lh).extract({ left: 0, top: 0, width: Math.max(1, cw), height: Math.max(1, ch) }).png().toBuffer()
  const merged = await sharp(base).removeAlpha().composite([{ input: scaled, left, top }]).png().toBuffer()
  const box: Box = { left: r1((left / W) * 100), top: r1((top / H) * 100), width: r1((cw / W) * 100), height: r1((ch / H) * 100) }
  const outline = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><rect x="${left + 1}" y="${top + 1}" width="${cw - 2}" height="${ch - 2}" fill="none" stroke="#ff2a5a" stroke-width="3" stroke-dasharray="10 6"/></svg>`)
  // sharp 先缩放再叠加（不管调用顺序），所以描框和缩小分两步：原图比 768 宽时一步做会报「叠加的图比底图大」
  const outlined = await sharp(merged).composite([{ input: outline }]).png().toBuffer()
  const full = new Uint8Array(await sharp(outlined).resize({ width: Math.min(W, 768) }).png().toBuffer())
  // 放大图：图层范围四周各多留 15%，看得到和周围接不接得上
  const padX = box.width * 0.15
  const padY = box.height * 0.15
  const zoom = (await viewImage(new Uint8Array(merged), { grid: true, crop: { left: box.left - padX, top: box.top - padY, width: box.width + padX * 2, height: box.height + padY * 2 } })).png
  return { full, zoom, box }
}
