// 附件的文字提取：上传时就做，存下纯文本。Agent 只读文字（短的直接放进消息，长的用工具分段读 / 搜索），
// 所以不依赖某家模型是否支持 PDF / 文件输入。
import mammoth from 'mammoth'
import { extractText, getDocumentProxy } from 'unpdf'

export const MAX_UPLOAD = 20 * 1024 * 1024
/** 提取后最多保留的字数：再长的文档也只是分段读，但别把数据库撑爆 */
export const MAX_CHARS = 2_000_000

export class ExtractError extends Error {}

const TEXT_EXT = ['md', 'markdown', 'txt', 'csv', 'tsv', 'json', 'yaml', 'yml', 'html', 'htm', 'xml', 'org', 'rst']

export async function extract(name: string, mime: string, bytes: Uint8Array): Promise<{ text: string; kind: string; truncated: boolean }> {
  const ext = name.toLowerCase().split('.').pop() ?? ''
  let text: string
  let kind: string
  if (ext === 'pdf' || mime === 'application/pdf') {
    kind = 'pdf'
    try {
      const pdf = await getDocumentProxy(bytes)
      const r = await extractText(pdf, { mergePages: false })
      text = (r.text as string[]).map((p, i) => `【第 ${i + 1} 页】\n${p.trim()}`).join('\n\n')
    } catch (e) {
      throw new ExtractError(`读不了这个 PDF：${e instanceof Error ? e.message : String(e)}`)
    }
    if (!text.replace(/【第 \d+ 页】/g, '').trim()) throw new ExtractError('这个 PDF 里没有可提取的文字（可能是扫描件），暂时不支持图片识别')
  } else if (ext === 'docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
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
  } else if (mime.startsWith('image/')) {
    throw new ExtractError('暂时不支持图片，请上传文字文档（PDF、Word、Markdown、TXT）')
  } else {
    throw new ExtractError(`不支持这种文件（.${ext}）。支持 PDF、Word（.docx）、Markdown、TXT、CSV、JSON、HTML`)
  }
  text = normalizeCjk(text).replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) throw new ExtractError('文件是空的')
  const truncated = text.length > MAX_CHARS
  return { text: truncated ? text.slice(0, MAX_CHARS) : text, kind, truncated }
}

/**
 * 不少中文 PDF 的字体把常用字映射到「康熙部首」（⼝ U+2F1D）或「部首补充」（⻅ U+2EC5）这些长得一样的字符上，
 * 提取出来肉眼看不出，但搜索、模型理解都会出错。康熙部首用 NFKC 就能还原；部首补充 NFKC 不管，常见的手动映射。
 */
const RADICAL_SUPPLEMENT: Record<string, string> = {
  '⺁': '厂', '⺇': '几', '⺌': '小', '⺍': '小', '⺕': '彐', '⺟': '母', '⺠': '民', '⺡': '氵', '⺢': '水', '⺣': '灬', '⺤': '爫', '⺨': '犭', '⺩': '王',
  '⺮': '竹', '⺶': '羊', '⺷': '羊', '⺻': '聿', '⻀': '虫', '⻅': '见', '⻆': '角', '⻈': '讠', '⻉': '贝', '⻋': '车', '⻒': '镸', '⻓': '长', '⻔': '门',
  '⻗': '雨', '⻘': '青', '⻙': '韦', '⻚': '页', '⻛': '风', '⻜': '飞', '⻝': '食', '⻢': '马', '⻣': '骨', '⻤': '鬼', '⻥': '鱼', '⻦': '鸟', '⻧': '卤',
  '⻨': '麦', '⻩': '黄', '⻪': '黾', '⻫': '齐', '⻬': '齐', '⻮': '齿', '⻯': '龙', '⻰': '龙', '⻳': '龟',
}
export function normalizeCjk(t: string) {
  return t.replace(/[\u2F00-\u2FDF]/g, (c) => c.normalize('NFKC')).replace(/[\u2E80-\u2EFF]/g, (c) => RADICAL_SUPPLEMENT[c] ?? c)
}
