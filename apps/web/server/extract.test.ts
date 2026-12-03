// 附件文字提取：真实的 PDF / Word 文件（fixtures 用 macOS 的 textutil、cupsfilter 生成）
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { describe, expect, it } from 'vitest'

import { extract } from './extract'

const fx = (f: string) => new Uint8Array(readFileSync(path.join(import.meta.dirname, 'fixtures', f)))

describe('附件文字提取', () => {
  it('Word（.docx）', async () => {
    const r = await extract('sample.docx', '', fx('sample.docx'))
    expect(r.kind).toBe('docx')
    expect(r.text).toContain('河神每年七月十五收灯')
  })
  it('PDF：按页标出', async () => {
    const r = await extract('sample.pdf', 'application/pdf', fx('sample.pdf'))
    expect(r.kind).toBe('pdf')
    expect(r.pages).toBe(1)
    // 原件留着（给能看 PDF 的模型），文字另存
    expect(r.data?.length).toBe(fx('sample.pdf').length)
    // 字体里的康熙部首 / 部首补充字符被还原成正常汉字（⼝→口、⻅→见）
    expect(r.text.replace(/\s/g, '')).toContain('葛老四年轻时见过河神')
    expect(r.text).toContain('渡口夜灯')
  })
  it('HTML 去掉标签', async () => {
    const r = await extract('a.html', 'text/html', new TextEncoder().encode('<p>第一段</p><script>x()</script><p>第二&amp;段</p>'))
    expect(r.text).toBe('第一段\n第二&段')
  })
})
