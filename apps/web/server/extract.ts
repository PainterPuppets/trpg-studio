// 附件入库前的处理。读法照 Claude Code 的 Read：
// - 图片、PDF 保留原件，模型能看就直接给它看（扫描件、表格、插图都不丢）；PDF 另外按页提取文字，给只认文字的模型、给搜索用
// - Word、Markdown、TXT 等提取成纯文本，Agent 按行号分段读
import mammoth from 'mammoth'
import { extractText, getDocumentProxy } from 'unpdf'

export const MAX_UPLOAD = 20 * 1024 * 1024
/** 各家对单张图片的上限大致是 5 MB（Anthropic），超过就让作者先压一下 */
export const MAX_IMAGE = 5 * 1024 * 1024
/** 提取后最多保留的字数：再长的文档也只是分段读，但别把数据库撑爆 */
export const MAX_CHARS = 2_000_000
/** PDF 各页文字之间的分隔符 */
export const PAGE_SEP = '\f'

export class ExtractError extends Error {}

const TEXT_EXT = ['md', 'markdown', 'txt', 'csv', 'tsv', 'json', 'yaml', 'yml', 'html', 'htm', 'xml', 'org', 'rst']
const IMAGE_EXT: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

export interface Extracted {
  /** 格式：md、docx、pdf、image…… */
  kind: string
  mediaType: string
  /** 文字；PDF 是按页用 PAGE_SEP 隔开的文字（扫描件可能是空的）；图片是空串 */
  text: string
  pages: number
  /** 图片、PDF 的原件 */
  data: Uint8Array | null
  truncated: boolean
}

/** 看文件头确认真的是图片：改了扩展名的文件、损坏的文件发给模型只会得到一个看不懂的报错 */
function sniffImage(b: Uint8Array): string | null {
  const s = (i: number, str: string) => [...str].every((c, k) => b[i + k] === c.charCodeAt(0))
  if (b.length >= 8 && b[0] === 0x89 && s(1, 'PNG\r\n\x1a\n')) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (s(0, 'GIF8')) return 'image/gif'
  if (s(0, 'RIFF') && s(8, 'WEBP')) return 'image/webp'
  return null
}

export async function extract(name: string, mime: string, bytes: Uint8Array): Promise<Extracted> {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  if (IMAGE_EXT[ext] || mime.startsWith('image/')) {
    const mediaType = sniffImage(bytes)
    if (!mediaType) throw new ExtractError(IMAGE_EXT[ext] || ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime) ? '图片文件已损坏，读不出来' : '只支持 PNG、JPEG、GIF、WebP 图片')
    if (bytes.length > MAX_IMAGE) throw new ExtractError(`图片太大（${(bytes.length / 1048576).toFixed(1)} MB），上限 5 MB，可以先压缩一下`)
    return { kind: 'image', mediaType, text: '', pages: 0, data: bytes, truncated: false }
  }
  if (ext === 'pdf' || mime === 'application/pdf') {
    let pages: string[]
    try {
      // unpdf 会占用传进去的 buffer，给它一份拷贝，原件留着存库
      const pdf = await getDocumentProxy(bytes.slice())
      pages = ((await extractText(pdf, { mergePages: false })).text as string[]).map((p) => clean(p))
    } catch (e) {
      throw new ExtractError(`读不了这个 PDF：${e instanceof Error ? e.message : String(e)}`)
    }
    let text = pages.join(PAGE_SEP)
    const truncated = text.length > MAX_CHARS
    if (truncated) text = text.slice(0, MAX_CHARS)
    // 扫描件没有文字也收：能看 PDF 的模型直接看原件
    return { kind: 'pdf', mediaType: 'application/pdf', text, pages: pages.length, data: bytes, truncated }
  }
  let text: string
  let kind: string
  if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    kind = 'docx'
    try {
      text = (await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value
    } catch (e) {
      throw new ExtractError(`读不了这个 Word 文档：${e instanceof Error ? e.message : String(e)}`)
    }
  } else if (TEXT_EXT.includes(ext) || mime.startsWith('text/') || mime === 'application/json') {
    kind = ext || 'text'
    text = new TextDecoder('utf-8', { fatal: false }).decode(bytes)
    if (ext === 'html' || ext === 'htm')
      text = text
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
        .replace(/<br\s*\/?>|<\/(p|div|h\d|li|tr)>/gi, '\n')
        .replace(/<[^>]+>/g, '')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&')
  } else if (ext === 'doc') {
    throw new ExtractError('不支持旧版 .doc，请另存为 .docx 或 PDF')
  } else {
    throw new ExtractError(`不支持这种文件（.${ext}）。支持 PDF、Word（.docx）、图片、Markdown、TXT、CSV、JSON、HTML`)
  }
  text = clean(text)
  if (!text) throw new ExtractError('文件是空的')
  const truncated = text.length > MAX_CHARS
  return { kind, mediaType: 'text/plain', text: truncated ? text.slice(0, MAX_CHARS) : text, pages: 0, data: null, truncated }
}

const clean = (t: string) =>
  normalizeCjk(t)
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

/**
 * 不少中文 PDF 的字体把常用字映射到「康熙部首」（⼝ U+2F1D）或「部首补充」（⻅ U+2EC5）这些长得一样的字符上，
 * 提取出来肉眼看不出，但搜索、只认文字的模型都会出错。康熙部首用 NFKC 就能还原；部首补充 NFKC 不管，常见的手动映射。
 */
const RADICAL_SUPPLEMENT: Record<string, string> = {
  '⺁': '厂', '⺇': '几', '⺌': '小', '⺍': '小', '⺕': '彐', '⺟': '母', '⺠': '民', '⺡': '氵', '⺢': '水', '⺣': '灬', '⺤': '爫', '⺨': '犭', '⺩': '王',
  '⺮': '竹', '⺶': '羊', '⺷': '羊', '⺻': '聿', '⻀': '虫', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车', '⻒': '镸', '⻓': '长', '⻔': '门',
  '⻗': '雨', '⻘': '青', '⻙': '韦', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻧': '卤',
  '⻨': '麦', '⻩': '黄', '⻪': '黾', '⻫': '齐', '⻬': '齐', '⻮': '齿', '⻯': '龙', '⻰': '龙', '⻳': '龟',
}
export function normalizeCjk(t: string) {
  return t.replace(/[⼀-⿟]/g, (c) => c.normalize('NFKC')).replace(/[⺀-⻿]/g, (c) => RADICAL_SUPPLEMENT[c] ?? c)
}

/** PDF 的第 from–to 页（从 1 开始）另存成一个小 PDF：只把要读的几页交给模型 */
export async function pdfPages(bytes: Uint8Array, from: number, to: number): Promise<Uint8Array> {
  const { PDFDocument } = await import('pdf-lib')
  const src = await PDFDocument.load(bytes, { ignoreEncryption: true })
  const out = await PDFDocument.create()
  const pages = await out.copyPages(
    src,
    Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i),
  )
  for (const p of pages) out.addPage(p)
  return out.save()
}
