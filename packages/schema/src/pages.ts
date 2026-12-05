// 页面文件（HTML）的静态检查：找出它引用的动作、页面、素材和元素 id，检查内联脚本的语法。
// 引用写成字面量的都能在提案阶段查出来；写成变量的由运行时兜底（引擎拒绝不存在的动作）。
import { parse as parseJs } from 'acorn'

export interface PageRef {
  id: string
  line: number
}
export interface PageRefs {
  actions: PageRef[]
  pages: PageRef[]
  assets: PageRef[]
  /** data-el 的元素 id */
  elements: PageRef[]
  /** 引用的页面片段（<studio-part name="…">） */
  parts: PageRef[]
  /** 内联脚本的语法错误 */
  syntax: { line: number; message: string }[]
}

const lineAt = (src: string, index: number) => src.slice(0, index).split('\n').length

function collect(src: string, re: RegExp): PageRef[] {
  const out: PageRef[] = []
  for (const m of src.matchAll(re)) out.push({ id: m[1], line: lineAt(src, m.index ?? 0) })
  return out
}

export function pageRefs(html: string): PageRefs {
  const q = `["'\`]`
  const actions = [...collect(html, /data-action\s*=\s*["']([^"']+)["']/g), ...collect(html, new RegExp(`studio\\.act\\(\\s*${q}([^"'\`]+)${q}`, 'g'))]
  const pages = [...collect(html, /data-goto\s*=\s*["']([^"']+)["']/g), ...collect(html, new RegExp(`studio\\.goto\\(\\s*${q}([^"'\`]+)${q}`, 'g'))]
  const assets = [...collect(html, /asset:([a-z0-9][a-z0-9_-]*)/g), ...collect(html, new RegExp(`studio\\.asset\\(\\s*${q}([^"'\`]+)${q}`, 'g'))]
  const elements = collect(html, /data-el\s*=\s*["']([^"']+)["']/g)
  const parts = collect(html, /<studio-part\s+name\s*=\s*["']([^"']+)["']/gi)
  const syntax: PageRefs['syntax'] = []
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1]
    if (/\bsrc\s*=/.test(attrs) || /type\s*=\s*["'](?!module|text\/javascript)/i.test(attrs)) continue
    const start = lineAt(html, (m.index ?? 0) + m[0].indexOf('>') + 1)
    try {
      parseJs(m[2], { ecmaVersion: 'latest', sourceType: /type\s*=\s*["']module/i.test(attrs) ? 'module' : 'script', allowAwaitOutsideFunction: true })
    } catch (e) {
      const loc = (e as { loc?: { line: number } }).loc
      syntax.push({ line: start + (loc ? loc.line - 1 : 0), message: (e as Error).message.replace(/\s*\(\d+:\d+\)$/, '') })
    }
  }
  return { actions, pages, assets, elements, parts, syntax }
}

/** 页面里某个 data-el 元素所在的那段 HTML（编辑器「交给 Agent」用） */
export function elementSnippet(html: string, el: string): string | null {
  const re = new RegExp(`<([a-zA-Z][\\w-]*)\\b[^>]*data-el\\s*=\\s*["']${el.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`)
  const m = html.match(re)
  if (!m || m.index === undefined) return null
  const tag = m[1].toLowerCase()
  const open = m.index
  if (/\/>$/.test(m[0]) || ['img', 'input', 'br', 'hr'].includes(tag)) return m[0]
  // 找配对的结束标签（同名标签计数）
  const tagRe = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  tagRe.lastIndex = open + m[0].length
  let depth = 1
  for (let t = tagRe.exec(html); t; t = tagRe.exec(html)) {
    depth += t[1] ? -1 : 1
    if (!depth) return html.slice(open, t.index + t[0].length)
  }
  return m[0]
}

// ---------- 页面片段：kind 为 part 的页面不能单独打开，只能被别的页面引用 ----------
// <studio-part name="phone-shell">本页内容</studio-part>：换成片段的 HTML，片段里 <studio-slot></studio-slot> 的位置放「本页内容」。
// 片段里可以再引用片段。拼页面时展开成一份完整的 HTML（页面在沙箱里不能联网，只能拼进去）。

/** 最里层的一个引用（内容里不再含 <studio-part） */
const PART_RE = /<studio-part\s+name\s*=\s*["']([^"']+)["'][^>]*?(?:\/>|>((?:(?!<studio-part[\s>/])[\s\S])*?)<\/studio-part\s*>)/i
const SLOT_RE = /<studio-slot\s*(?:\/>|>\s*<\/studio-slot\s*>)/i

/**
 * 把页面里的片段引用展开。片段里的 data-el 元素加上 data-part="片段 id"（编辑预览里点到它时，知道该改哪个文件）。
 * 找不到的片段、循环引用留一行注释，不抛错（校验会报出来）
 */
export function expandParts(html: string, parts: Record<string, string>): string {
  let out = html
  for (let n = 0; n < 64; n++) {
    const m = PART_RE.exec(out)
    if (!m || m.index === undefined) return out
    const [all, name, inner = ''] = m
    const body = parts[name]
    let rep: string
    if (body === undefined) rep = `<!-- 没有片段「${name}」 -->${inner}`
    else {
      const own = body.replace(/(<[a-zA-Z][\w-]*\b[^>]*?)(\sdata-el\s*=)/g, (x, head: string, attr: string) => (/\sdata-part\s*=/.test(head) ? x : `${head} data-part="${name}"${attr}`))
      rep = SLOT_RE.test(own) ? own.replace(SLOT_RE, () => inner) : own + inner
    }
    out = out.slice(0, m.index) + rep + out.slice(m.index + all.length)
  }
  return out.replace(/<studio-part\b[^>]*>/gi, '<!-- 片段引用太深（循环引用？） -->')
}

/** 片段之间的循环引用：返回成环的一条路径（没有返回 null） */
export function partCycle(parts: Record<string, string>): string[] | null {
  const refs = Object.fromEntries(Object.entries(parts).map(([id, h]) => [id, pageRefs(h).parts.map((r) => r.id)]))
  const state = new Map<string, 1 | 2>()
  const path: string[] = []
  const dfs = (id: string): string[] | null => {
    if (state.get(id) === 2) return null
    if (state.get(id) === 1) return [...path.slice(path.indexOf(id)), id]
    state.set(id, 1)
    path.push(id)
    for (const r of refs[id] ?? []) {
      if (!(r in refs)) continue
      const c = dfs(r)
      if (c) return c
    }
    path.pop()
    state.set(id, 2)
    return null
  }
  for (const id of Object.keys(refs)) {
    const c = dfs(id)
    if (c) return c
  }
  return null
}

/**
 * 多人对话的一段回复拆成「谁说的 + 说了什么」：按空行分段，段首是「名字：」的算这个人说的，
 * 没有名字的段落是旁白（动作、环境）。单人对话把所有段落都算给 single。
 * 回合里存的是原文，拆分只在显示的时候做，所以换成别的格式（比如说话工具）不用改存档
 */
export function speakerBlocks(text: string, people: { id: string; name: string }[], single?: { id: string; name: string } | null): { who: { id: string; name: string } | null; text: string }[] {
  const blocks = text.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean)
  if (single) return blocks.map((t) => ({ who: single, text: t }))
  const byName = [...people].sort((a, b) => b.name.length - a.name.length)
  return blocks.map((t) => {
    const m = t.match(/^[【\[]?([^：:\]】\n]{1,16})[】\]]?\s*[：:]\s*([\s\S]*)$/)
    const who = m ? byName.find((p) => p.name === m[1].trim() || p.id === m[1].trim()) : undefined
    return who && m ? { who, text: m[2].trim() } : { who: null, text: t }
  })
}
