// 附件交给 Agent 的两条路（照 Claude Code 的 Read）：
// 1. 随消息附上：短的文字全文；图片、短 PDF 给原件（模型能看的话）；长的只给开头和读法
// 2. 工具按需读：文字按行号、PDF 按页（能看 PDF 给那几页的原件，否则给文字）、图片给原图
import type { AttachmentFile, AttachmentSource, Media, ModelCaps } from '@trpg/agents'

import type { AttachmentInfo, Db } from './db'
import { PAGE_SEP, pdfPages } from './extract'

/** 文字附件不超过这么多字就全文放进消息 */
export const INLINE_CHARS = 8000
/** PDF 不超过这么多页、模型又能看 PDF，就把原件整个附上（和 Claude Code 一样，更长的要按页读） */
export const INLINE_PAGES = 10

/** 旧版本存的 PDF 没有原件（pages = 0），当文字处理 */
export const fileKind = (a: AttachmentInfo): AttachmentFile['kind'] => (a.kind === 'image' ? 'image' : a.kind === 'pdf' && a.pages > 0 ? 'pdf' : 'text')

const lineCount = (t: string) => t.split('\n').length

function describe(a: AttachmentInfo, text: string) {
  const k = fileKind(a)
  if (k === 'image') return '图片'
  if (k === 'pdf') return `PDF，共 ${a.pages} 页${text.replaceAll(PAGE_SEP, '').trim() ? '' : '，扫描件（没有文字层）'}`
  return `${a.kind}，共 ${lineCount(text)} 行 ${a.chars} 字${a.truncated ? '（原文过长，只保留了前 200 万字）' : ''}`
}

const withPageMarks = (text: string) =>
  text
    .split(PAGE_SEP)
    .map((t, i) => `【第 ${i + 1} 页】\n${t}`)
    .join('\n\n')

/** 用户消息 + 它带的附件 → 给模型的文字和原件。full = 最新一条消息（只有它带内容，更早的只留名字和 id） */
export async function inlineAttachments(db: Db, text: string, atts: AttachmentInfo[], full: boolean, caps: ModelCaps): Promise<{ text: string; media?: Media[] }> {
  if (!atts.length) return { text }
  const media: Media[] = []
  const parts = atts.map((a) => {
    const body = db.attachmentText(a.id).text
    const head = `【附件《${a.name}》id: ${a.id}，${describe(a, body)}】`
    if (!full) return `${head}\n（之前上传的，需要时用 read_attachment 读）`
    const k = fileKind(a)
    if (k === 'image') {
      if (!caps.images) return `${head}\n（当前模型看不了图片）`
      media.push(original(db, a))
      return `${head}\n（图片附在这条消息里）`
    }
    if (k === 'pdf') {
      const hasText = !!body.replaceAll(PAGE_SEP, '').trim()
      if (caps.pdf && a.pages <= INLINE_PAGES) {
        media.push(original(db, a))
        return `${head}\n（PDF 原件附在这条消息里）`
      }
      if (caps.pdf) return `${head}\n${hasText ? `开头的文字：\n${withPageMarks(body).slice(0, 2000)}\n……\n` : ''}（页数较多：用 read_attachment 的 pages 按页看原件，一次最多 20 页；search_attachment 按关键词找页码）`
      if (!hasText) return `${head}\n（扫描件没有文字，当前模型看不了 PDF 原件。可以在设置里换一个能看 PDF 的模型）`
      const t = withPageMarks(body)
      return t.length <= INLINE_CHARS ? `${head}\n${t}` : `${head}\n开头部分：\n${t.slice(0, 2000)}\n……\n（全文较长：用 search_attachment 找关键词，read_attachment 的 pages 按页读）`
    }
    return body.length <= INLINE_CHARS ? `${head}\n${body}` : `${head}\n开头部分：\n${body.slice(0, 2000)}\n……\n（全文较长：用 search_attachment 找关键词，read_attachment 按行读）`
  })
  return { text: `${text}\n\n${parts.join('\n\n')}`, media: media.length ? media : undefined }
}

function original(db: Db, a: AttachmentInfo): Media {
  const r = db.attachmentData(a.id)
  if (!r.data) throw new Error(`附件《${a.name}》没有原件`)
  return { mediaType: r.media_type, data: new Uint8Array(r.data), name: a.name }
}

/** 给 Agent 工具用：只能读这个工作区的附件 */
export function attachmentSource(db: Db, files: AttachmentInfo[], caps: ModelCaps): AttachmentSource {
  const text = (id: string) => db.attachmentText(id).text
  const info = (id: string) => {
    const a = files.find((f) => f.id === id)
    if (!a) throw new Error(`没有 id 为「${id}」的附件`)
    return a
  }
  return {
    caps,
    list: () =>
      files.map((a) => {
        const t = text(a.id)
        const kind = fileKind(a)
        return { id: a.id, name: a.name, kind, lines: kind === 'text' ? lineCount(t) : 0, pages: kind === 'pdf' ? a.pages : 0 }
      }),
    lines: (id) => text(id).split('\n'),
    pageTexts: (id) => text(id).split(PAGE_SEP),
    pdfPages: async (id, from, to) => {
      const a = info(id)
      const m = original(db, a)
      return from === 1 && to === a.pages ? m.data : pdfPages(m.data, from, to)
    },
    image: (id) => original(db, info(id)),
  }
}
