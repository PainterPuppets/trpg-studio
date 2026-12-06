// 页面预览截图：给编辑 Agent 一双眼睛。
// 页面是 AI 写的 HTML，热区、图层、按钮的位置都是百分比，背景图在手机上还会按屏幕比例裁切——
// 位置对不对只能渲染出来看。这里用无头 Chromium 按手机尺寸渲染页面，截图，并量出每个 data-el 元素
// 在屏幕上的位置、是否可见、是否被别的东西挡住、是否超出屏幕，和页面报错一起交给模型。
//
// 页面走和试玩完全一样的沙箱 srcdoc（同一个 buildSrcdoc），素材和库从一个假的来源（http://studio.preview）
// 由 Playwright 拦截后直接从数据库 / 依赖里给，不经过网络，也不依赖服务正在监听哪个端口。
import type { Media, PreviewRequest } from '@trpg/agents'
import { initialState, performAction, Rejected, sceneOf } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'
import type { Browser } from 'playwright-core'
import sharp from 'sharp'

import { buildSrcdoc, type ChatMsg, type FrameInit, type StageState } from '../src/stage/srcdoc'

const ORIGIN = 'http://studio.preview'
const VIEWPORTS = { short: { width: 375, height: 667 }, tall: { width: 375, height: 812 } } as const

export interface PreviewDeps {
  blob(hash: string): { mime: string; data: Uint8Array } | null
  vendor(name: string): Uint8Array | null
}

// ---------- 浏览器：用到时才启动，闲置一分钟关掉 ----------
let browser: Promise<Browser> | null = null
let idle: ReturnType<typeof setTimeout> | null = null
async function getBrowser(): Promise<Browser> {
  if (idle) clearTimeout(idle)
  idle = setTimeout(() => void closePreviewBrowser(), 60_000)
  idle.unref?.()
  if (!browser) {
    browser = import('playwright-core').then(({ chromium }) => chromium.launch({ headless: true }))
    browser.catch(() => (browser = null))
  }
  return browser
}
export async function closePreviewBrowser() {
  const b = browser
  browser = null
  if (b) await (await b.catch(() => null))?.close().catch(() => {})
}

// ---------- 页面看到的状态 ----------

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 按请求推出一份状态：开局状态 → 人站到这个场景页的地点 → 执行动作 → 改变量 → 改时间 */
export function previewState(doc: WorldDoc, req: PreviewRequest): { state: StageState; notes: string[] } {
  const notes: string[] = []
  // 没有玩家角色的作品也能预览：临时补一个
  const d: WorldDoc = doc.investigators.length ? doc : ({ ...doc, investigators: [{ id: '_preview', name: '玩家', occupation: '', public: '', values: {}, items: [] }] } as unknown as WorldDoc)
  let s = initialState(d, [d.investigators[0].id], 'preview')
  const page = d.pages.find((p) => p.id === req.page)
  if (page?.kind === 'scene' && page.place) s.players[0].location = page.place
  s.page = req.page
  // 带参数的动作写成 "feed:who=mom"（多个参数用 & 连）
  for (const id of req.after ?? []) {
    const [aid, q] = id.split(':')
    const args = q ? Object.fromEntries(q.split('&').map((kv) => kv.split('=') as [string, string])) : undefined
    try {
      s = performAction(d, s, aid, undefined, { kind: 'player' }, args).state
    } catch (e) {
      notes.push(`动作「${id}」没有执行：${e instanceof Rejected || e instanceof Error ? e.message : String(e)}`)
    }
  }
  for (const [k, v] of Object.entries(req.vars ?? {})) {
    const def = d.vars.find((x) => x.id === k)
    if (!def && !d.actions.some((a) => a.id === k)) notes.push(`没有变量「${k}」，仍按你给的值放进 studio.state.vars`)
    if (def?.scope === 'character') s.players[0].vars[k] = v as never
    else s.vars[k] = v as never
  }
  if (req.time) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(req.time)
    if (m) s.minute = Number(m[1]) * 60 + Number(m[2])
    else notes.push(`时间「${req.time}」看不懂，要写成「23:40」`)
  }
  const visible = Object.fromEntries(Object.entries(s.vars).filter(([k]) => d.vars.find((v) => v.id === k)?.visibility !== 'kp'))
  const charVars = Object.fromEntries(Object.entries(s.players[0].vars ?? {}).filter(([k]) => d.vars.find((v) => v.id === k)?.visibility === 'player'))
  const here = s.players[0].location
  return {
    notes,
    state: {
      vars: { ...charVars, ...visible },
      items: d.items.filter((it) => s.items[it.id]?.kind === 'player').map((it) => it.id),
      done: s.done ?? [],
      turn: 0,
      day: s.day,
      time: `${pad2(Math.floor(s.minute / 60))}:${pad2(s.minute % 60)}`,
      threads: d.pages
        .filter((p) => p.kind === 'chat')
        .map((p) => ({ page: p.id, name: p.name, npc: p.npc, npcName: d.npcs.find((n) => n.id === p.npc)?.name ?? null, last: '', unread: 0, typing: false })),
      scene: sceneOf(d, s),
      present: d.npcs.filter((n) => s.npcs[n.id]?.location === here).map((n) => ({ id: n.id, name: n.name })),
      here: { id: here, name: d.locations.find((l) => l.id === here)?.name ?? here },
      npcs: Object.fromEntries(d.npcs.map((n) => [n.id, { name: n.name, location: s.npcs[n.id]?.location ?? null, vars: Object.fromEntries(Object.entries(s.npcs[n.id]?.vars ?? {}).filter(([k]) => d.vars.find((v) => v.id === k && v.scope === 'npc')?.visibility === 'player')) }])),
      varNames: Object.fromEntries(d.vars.filter((v) => v.visibility === 'player' && v.display !== 'hidden').map((v) => [v.id, v.name])),
    },
  }
}

/** 对话页预览用的几条示例消息（和编辑器里的预览一样） */
function sampleChat(doc: WorldDoc): ChatMsg[] {
  return [
    ...(doc.meta.opening ? doc.meta.opening.split(/\n{2,}/).map((t, i) => ({ id: `o${i}`, role: 'npc' as const, text: t.trim() })) : [{ id: 'n0', role: 'npc' as const, text: '（对方的消息）' }]),
    { id: 'u', role: 'user', text: '（玩家的消息）' },
  ]
}

// ---------- 在页面里量元素 ----------

interface Measured {
  el: string
  tag: string
  text: string
  action: string | null
  goto: string | null
  asset: string | null
  /** 屏幕百分比 */
  x: number
  y: number
  w: number
  h: number
  /** hidden（data-show-if 不满足、display:none、透明）/ offscreen（完全在屏幕外）/ partial（一部分在屏幕外）/ covered（中心点被别的元素挡住）/ ok */
  status: string
  detail: string
  broken: boolean
}

/** 图层素材在原图上的位置（百分比），id → { of: 原图 id, left, top, width } */
type LayerMap = Record<string, { of: string; left: number; top: number; width: number }>

/** 在页面里运行：量所有 data-el、data-action、data-goto 元素和图片 */
function measureInPage(layers: LayerMap): Measured[] {
  const vw = innerWidth
  const vh = innerHeight
  const r1 = (n: number) => Math.round(n * 10) / 10
  const describe = (e: Element) => {
    const de = e.closest('[data-el]')
    if (de) return `data-el="${(de as HTMLElement).dataset.el}"`
    const cls = typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).join('.') : ''
    return `<${e.tagName.toLowerCase()}${cls}>`
  }
  const assetOf = (src: string) => {
    const m = /\/api\/blobs\/([0-9a-f]+)/.exec(src)
    if (!m) return null
    const assets = (window as unknown as { studio: { assets: Record<string, string> } }).studio?.assets ?? {}
    return Object.keys(assets).find((k) => assets[k].endsWith('/api/blobs/' + m[1])) ?? null
  }
  const seen = new Set<Element>()
  const out: Measured[] = []
  for (const e of Array.from(document.querySelectorAll('[data-el],[data-action],[data-goto],img'))) {
    if (seen.has(e)) continue
    seen.add(e)
    const he = e as HTMLElement
    const r = he.getBoundingClientRect()
    const cs = getComputedStyle(he)
    let status = 'ok'
    let detail = ''
    const hiddenBy = he.closest('[hidden]')
    let op = 1
    for (let p: HTMLElement | null = he; p; p = p.parentElement) op *= Number(getComputedStyle(p).opacity)
    if (hiddenBy) {
      status = 'hidden'
      detail = hiddenBy === he && (he.dataset.showIf || he.dataset.hideIf) ? `按状态隐藏（${he.dataset.showIf ? `data-show-if="${he.dataset.showIf}"` : `data-hide-if="${he.dataset.hideIf}"`}）` : '在隐藏的元素里'
    } else if (r.width === 0 || r.height === 0 || cs.display === 'none') {
      status = 'hidden'
      detail = '大小为 0 或 display:none'
    } else if (cs.visibility === 'hidden' || op < 0.05) {
      status = 'hidden'
      detail = cs.visibility === 'hidden' ? 'visibility:hidden' : `透明（opacity ${r1(op)}）`
    } else {
      const ix = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0))
      const iy = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0))
      const frac = (ix * iy) / (r.width * r.height)
      if (frac === 0) {
        status = 'offscreen'
        detail = '完全在屏幕外'
      } else if (frac < 0.97) {
        status = 'partial'
        detail = `${Math.round((1 - frac) * 100)}% 在屏幕外`
      }
      // 只对点得到的东西查遮挡：pointer-events: none 的提示牌、装饰本来就点不到
      if (status !== 'offscreen' && he.tagName !== 'IMG' && cs.pointerEvents !== 'none') {
        const cx = Math.min(vw - 1, Math.max(0, r.left + r.width / 2))
        const cy = Math.min(vh - 1, Math.max(0, r.top + r.height / 2))
        const top = document.elementFromPoint(cx, cy)
        if (top && top !== he && !he.contains(top) && !top.contains(he)) {
          status = status === 'ok' ? 'covered' : status
          detail = (detail ? detail + '；' : '') + `中心点被 ${describe(top)} 挡住，点不到`
        }
      }
      const layerAsset = he.tagName === 'IMG' ? assetOf((he as HTMLImageElement).currentSrc || (he as HTMLImageElement).src) : null
      const lp = layerAsset ? layers[layerAsset] : undefined
      if (!lp && cs.clipPath && cs.clipPath !== 'none') detail = (detail ? detail + '；' : '') + `有 clip-path: ${cs.clipPath}`
      // 图层素材：按原图在屏幕上的位置 × 图层的百分比位置，算出它该在哪，和实际比；再看有没有被外面的框裁掉
      if (lp) {
        const im = he as HTMLImageElement
        const bases = Array.from(document.images).filter((x) => x !== im && assetOf(x.currentSrc || x.src) === lp.of)
        // 同一个页面可能有好几张原图：取和图层共同祖先最近的那张
        const depth = (x: Element) => { let n = 0; for (let p: Element | null = x; p; p = p.parentElement) n++; return n }
        const common = (a: Element, b: Element) => { for (let p: Element | null = a; p; p = p.parentElement) if (p.contains(b)) return p; return document.documentElement }
        const base = bases.sort((a, b) => depth(common(b, im)) - depth(common(a, im)))[0]
        const issues: string[] = []
        if (!base) issues.push(`页面里没有它的原图 ${lp.of}，图层要叠在原图上才对得齐`)
        else {
          const br = base.getBoundingClientRect()
          const ratio = im.naturalWidth && im.naturalHeight ? im.naturalHeight / im.naturalWidth : r.height / Math.max(1, r.width)
          const ex = { left: br.left + (br.width * lp.left) / 100, top: br.top + (br.height * lp.top) / 100, width: (br.width * lp.width) / 100 }
          const eh = ex.width * ratio
          const tol = Math.max(3, br.width * 0.015)
          const off = Math.abs(r.left - ex.left) > tol || Math.abs(r.top - ex.top) > tol || Math.abs(r.width - ex.width) > tol || Math.abs(r.height - eh) > tol
          if (off) {
            const pct = (v: number) => r1(v)
            issues.push(`没和原图对齐：按原图它应在屏幕 x ${pct((ex.left / vw) * 100)}–${pct(((ex.left + ex.width) / vw) * 100)}%、y ${pct((ex.top / vh) * 100)}–${pct(((ex.top + eh) / vh) * 100)}%，实际在 x ${pct((r.left / vw) * 100)}–${pct((r.right / vw) * 100)}%、y ${pct((r.top / vh) * 100)}–${pct((r.bottom / vh) * 100)}%`)
          }
          // 图层到「和原图共同的容器」之间，有 overflow 裁切或 clip-path 的框
          const stop = common(base, im)
          for (let p = im.parentElement; p && p !== stop; p = p.parentElement) {
            const pc = getComputedStyle(p)
            if ((pc.overflowX !== 'visible' || pc.overflowY !== 'visible') || (pc.clipPath && pc.clipPath !== 'none')) {
              issues.push(`被外面的 <${p.tagName.toLowerCase()}${typeof p.className === 'string' && p.className.trim() ? '.' + p.className.trim().split(/\s+/).join('.') : ''}> 裁掉了一部分（${pc.clipPath && pc.clipPath !== 'none' ? 'clip-path' : 'overflow: ' + pc.overflow}）`)
              break
            }
          }
          if (cs.clipPath && cs.clipPath !== 'none') issues.push('自己有 clip-path，只露出了一块')
        }
        if (issues.length) {
          detail = (detail ? detail + '；' : '') + `这是 ${lp.of} 的图层，${issues.join('；')}。图层要原样放进原图的同一个容器，用 make_layer 给的 left / top / width、高度 auto，不裁、不挪、不缩放；位置或大小不对就调 box 重新生成`
        }
      }
      // 图片显示比例和原图不一样（又没用 object-fit）：被别的 CSS 规则拉伸了
      if (he.tagName === 'IMG') {
        const im = he as HTMLImageElement
        if (im.naturalWidth && im.naturalHeight && (cs.objectFit === 'fill' || !cs.objectFit)) {
          const k = r.width / r.height / (im.naturalWidth / im.naturalHeight)
          if (Math.abs(k - 1) > 0.03) detail = (detail ? detail + '；' : '') + `图片被拉伸变形：原图 ${im.naturalWidth}×${im.naturalHeight}，显示成 ${Math.round(r.width)}×${Math.round(r.height)} px（${k > 1 ? '横向' : '纵向'}拉长 ${Math.round(Math.abs((k > 1 ? k : 1 / k) - 1) * 100)}%）。检查是不是有更具体的选择器（例如给容器里所有 img 设了 height: 100%）盖掉了它的尺寸`
        }
      }
    }
    const img = he.tagName === 'IMG' ? (he as HTMLImageElement) : null
    out.push({
      el: he.dataset.el ?? '',
      tag: he.tagName.toLowerCase(),
      text: (he.innerText || he.getAttribute('alt') || '').trim().replace(/\s+/g, ' ').slice(0, 24),
      action: he.dataset.action ?? null,
      goto: he.dataset.goto ?? null,
      asset: img ? assetOf(img.currentSrc || img.src) : null,
      x: r1((r.left / vw) * 100),
      y: r1((r.top / vh) * 100),
      w: r1((r.width / vw) * 100),
      h: r1((r.height / vh) * 100),
      status,
      detail,
      broken: !!img && img.complete && img.naturalWidth === 0,
    })
  }
  return out
}

/** 在页面里运行：描出 data-el 元素的框和名字；可选屏幕百分比网格 */
function annotateInPage(opts: { annotate: boolean; grid: boolean }) {
  const layer = document.createElement('div')
  layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646'
  if (opts.grid) {
    for (let p = 10; p < 100; p += 10) {
      const v = document.createElement('div')
      v.style.cssText = `position:absolute;top:0;bottom:0;left:${p}%;border-left:1px dashed rgba(255,255,255,.55)`
      const h = document.createElement('div')
      h.style.cssText = `position:absolute;left:0;right:0;top:${p}%;border-top:1px dashed rgba(255,255,255,.55)`
      const t = document.createElement('span')
      t.textContent = String(p)
      t.style.cssText = `position:absolute;left:2px;top:calc(${p}% - 13px);font:700 10px sans-serif;color:#fff;text-shadow:0 0 2px #000,0 0 2px #000`
      const u = document.createElement('span')
      u.textContent = String(p)
      u.style.cssText = `position:absolute;top:2px;left:calc(${p}% + 2px);font:700 10px sans-serif;color:#fff;text-shadow:0 0 2px #000,0 0 2px #000`
      layer.append(v, h, t, u)
    }
  }
  if (opts.annotate) {
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('[data-el],[data-action],[data-goto]'))) {
      if (e.closest('[hidden]')) continue
      const r = e.getBoundingClientRect()
      if (!r.width || !r.height) continue
      const box = document.createElement('div')
      box.style.cssText = `position:absolute;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;outline:1.5px solid #19e3ff;outline-offset:-1px`
      const tag = document.createElement('span')
      tag.textContent = e.dataset.el || e.dataset.action || e.dataset.goto || ''
      tag.style.cssText = 'position:absolute;left:0;top:-13px;font:600 9px/12px sans-serif;color:#001;background:#19e3ff;padding:0 3px;white-space:nowrap'
      box.append(tag)
      layer.append(box)
    }
  }
  document.body.append(layer)
}

const STATUS_LABEL: Record<string, string> = { ok: '可见', hidden: '隐藏', offscreen: '在屏幕外', partial: '部分在屏幕外', covered: '被挡住' }

function report(list: Measured[]): string {
  const rows = list.filter((m) => m.el || m.action || m.goto || m.asset)
  if (!rows.length) return '（没有 data-el、动作、跳转或素材图片）'
  return rows
    .map((m) => {
      const name = m.el ? `data-el="${m.el}"` : m.asset ? `素材 ${m.asset}` : `<${m.tag}>`
      const what = [m.action && `动作 ${m.action}`, m.goto && `跳到 ${m.goto}`, m.asset && m.el && `素材 ${m.asset}`, m.text && `「${m.text}」`].filter(Boolean).join('，')
      const pos = m.status === 'hidden' ? '' : ` 屏幕 x ${m.x}–${Math.round((m.x + m.w) * 10) / 10}%、y ${m.y}–${Math.round((m.y + m.h) * 10) / 10}%`
      return `- ${name}${what ? `（${what}）` : ''}：${STATUS_LABEL[m.status]}${pos}${m.detail ? `；${m.detail}` : ''}${m.broken ? '；图片加载失败' : ''}`
    })
    .join('\n')
}

export type { Measured }
type Shot = { name: string; png: Buffer; list: Measured[]; errors: string[] }

/** 按某个状态渲染一个页面：截图、量元素、收集页面报错。预览和试玩截图共用 */
export async function renderPage(
  doc: WorldDoc,
  pageId: string,
  state: StageState,
  chat: ChatMsg[] | undefined,
  req: { viewport?: 'short' | 'tall' | 'both'; annotate?: boolean; grid?: boolean },
  deps: PreviewDeps,
  signal?: AbortSignal,
): Promise<Shot[]> {
  const page = doc.pages.find((p) => p.id === pageId)
  if (!page) throw new Error(`没有页面「${pageId}」`)
  if (page.kind === 'part') throw new Error(`「${page.name}」是页面片段，不能单独预览；预览引用它的页面`)
  const init: FrameInit = {
    page: page.id,
    kind: page.kind,
    state,
    assets: Object.fromEntries(doc.assets.map((a) => [a.id, `/api/blobs/${a.hash}`])),
    npc: page.npc ? { id: page.npc, name: doc.npcs.find((n) => n.id === page.npc)?.name ?? page.npc } : null,
    title: page.name,
    members: page.members.map((m) => ({ id: m, name: doc.npcs.find((n) => n.id === m)?.name ?? m })),
    mode: 'play',
    chat: chat ? { messages: chat, busy: false } : undefined,
  }
  const layers: LayerMap = Object.fromEntries(doc.assets.filter((a) => a.layer).map((a) => [a.id, a.layer!]))
  const parts = Object.fromEntries(doc.pages.filter((x) => x.kind === 'part').map((x) => [x.id, x.html]))
  const html = buildSrcdoc(page.html, init, ORIGIN, parts)
  const which = req.viewport === 'short' ? (['short'] as const) : req.viewport === 'tall' ? (['tall'] as const) : (['short', 'tall'] as const)
  const b = await getBrowser().catch((e: unknown) => {
    throw new Error(`预览用的浏览器启动不了（${e instanceof Error ? e.message.split('\n')[0] : String(e)}）。服务器上需要先装 Chromium：npx playwright install chromium`)
  })
  const shots: Shot[] = []
  for (const v of which) {
    if (signal?.aborted) throw new Error('已停止')
    const ctx = await b.newContext({ viewport: VIEWPORTS[v], deviceScaleFactor: 2, isMobile: true, hasTouch: true })
    try {
      const errors: string[] = []
      // tsx / esbuild 会在函数里插 __name(...)（保留函数名），传进页面执行的函数要用到它
      await ctx.addInitScript({ content: 'window.__name = (f) => f' })
      await ctx.route(`${ORIGIN}/**`, async (route) => {
        const url = new URL(route.request().url())
        if (url.pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
        const blob = /^\/api\/blobs\/([0-9a-f]+)$/.exec(url.pathname)
        if (blob) {
          const x = deps.blob(blob[1])
          return x ? route.fulfill({ status: 200, contentType: x.mime, body: Buffer.from(x.data) }) : route.fulfill({ status: 404, body: '' })
        }
        const ven = /^\/api\/vendor\/(.+)$/.exec(url.pathname)
        if (ven) {
          const x = deps.vendor(ven[1])
          return x ? route.fulfill({ status: 200, contentType: 'text/javascript; charset=utf-8', body: Buffer.from(x) }) : route.fulfill({ status: 404, body: '' })
        }
        return route.fulfill({ status: 404, body: '' })
      })
      // 别的地址一律不放行（页面本来就不能联网）
      await ctx.route((u) => !u.href.startsWith(ORIGIN), (route) => route.abort())
      const p = await ctx.newPage()
      p.on('pageerror', (e) => errors.push(e.message.split('\n')[0]))
      p.on('console', (m) => {
        if (m.type() === 'error' && !/Content Security Policy|net::ERR_FAILED/.test(m.text())) errors.push(m.text().slice(0, 200))
      })
      await p.goto(`${ORIGIN}/`, { waitUntil: 'load', timeout: 15_000 })
      // 图片解码完、页面脚本画完第一帧、开场过渡（studio-boot 600ms）结束
      await p.evaluate(() => Promise.all(Array.from(document.images).map((i) => (i.complete ? null : new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r) })))))
      await p.waitForTimeout(900)
      const list = await p.evaluate(measureInPage, layers)
      if (req.annotate !== false || req.grid) await p.evaluate(annotateInPage, { annotate: req.annotate !== false, grid: !!req.grid })
      const png = await p.screenshot({ type: 'png' })
      shots.push({ name: `${VIEWPORTS[v].width}×${VIEWPORTS[v].height}`, png, list, errors })
    } finally {
      await ctx.close().catch(() => {})
    }
  }
  return shots
}

/** 一张或两张（并排）截图拼成一张 */
export async function joinShots(shots: Shot[]): Promise<Buffer> {
  // 两个尺寸并排成一张图（顶端对齐，中间留白）
  let img: Buffer = shots[0].png
  if (shots.length === 2) {
    const [a, c] = await Promise.all(shots.map((x) => sharp(x.png).metadata()))
    const gap = 40
    img = await sharp({ create: { width: a.width! + c.width! + gap, height: Math.max(a.height!, c.height!), channels: 3, background: '#2b2b2b' } })
      .composite([
        { input: shots[0].png, left: 0, top: 0 },
        { input: shots[1].png, left: a.width! + gap, top: 0 },
      ])
      .png()
      .toBuffer()
  }
  return img
}

/** 元素列表 + 页面报错（给模型看的文字） */
export function shotReport(x: Shot): string {
  return `${report(x.list)}${x.errors.length ? `\n页面报错：\n${[...new Set(x.errors)].map((e) => `- ${e}`).join('\n')}` : ''}`
}

/** 编辑 Agent 的 preview_page：按请求推出一份状态，渲染、截图、量元素 */
export async function previewPage(doc: WorldDoc, req: PreviewRequest, deps: PreviewDeps, signal?: AbortSignal): Promise<{ text: string; media: Media[] }> {
  const page = doc.pages.find((p) => p.id === req.page)
  if (!page) throw new Error(`没有页面「${req.page}」`)
  const { state, notes } = previewState(doc, req)
  const shots = await renderPage(doc, page.id, state, page.kind === 'chat' || state.present?.length ? sampleChat(doc) : undefined, req, deps, signal)
  const img = await joinShots(shots)
  const stateLine = `状态：${state.time}，做过的动作 ${state.done.length ? state.done.join('、') : '无'}，变量 ${JSON.stringify(state.vars)}${state.present?.length ? `，在场 ${state.present.map((x) => x.name).join('、')}` : ''}`
  const blocks = shots.map((x) => `【${x.name}】\n${shotReport(x)}`)
  const head = `页面「${page.name}」的预览截图${shots.length === 2 ? `（左 ${shots[0].name}，右 ${shots[1].name}）` : `（${shots[0].name}）`}${req.annotate !== false ? '，青色框是 data-el 元素' : ''}。\n${stateLine}`
  const text = [head, ...notes.map((n) => `注意：${n}`), ...blocks].join('\n\n')
  return { text, media: [{ mediaType: 'image/png', data: new Uint8Array(img), name: `${page.id}-preview.png` }] }
}
