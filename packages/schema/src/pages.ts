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
  return { actions, pages, assets, elements, syntax }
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
