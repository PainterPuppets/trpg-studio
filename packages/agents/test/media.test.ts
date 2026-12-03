// 图片 / PDF 怎么交给各家模型：消息里直接附；工具读出来的，能放进工具结果就放（Anthropic），不能就跟一条用户消息
import { describe, expect, it } from 'vitest'

import { toMessages } from '../src/aisdk'
import type { AgentMessage } from '../src/loop'

const png = { mediaType: 'image/png', data: new Uint8Array([1]), name: 'a.png' }
const pdf = { mediaType: 'application/pdf', data: new Uint8Array([2]), name: 'b.pdf' }
const history: AgentMessage[] = [
  { role: 'user', text: '看看', media: [png] },
  { role: 'assistant', text: '', toolCalls: [{ id: 't1', name: 'read_attachment', input: {} }] },
  { role: 'tool', results: [{ id: 't1', name: 'read_attachment', content: '第 1–2 页', isError: false, media: [pdf] }] },
]

describe('多模态消息', () => {
  it('用户消息：文字 + 图片片段', () => {
    const [u] = toMessages(history)
    expect(u).toEqual({ role: 'user', content: [{ type: 'text', text: '看看' }, { type: 'image', image: png.data, mediaType: 'image/png' }] })
  })
  it('工具结果里能放原件的服务商：content 输出带文件', () => {
    const out = toMessages(history, { images: true, pdf: true, mediaInToolResults: true })
    expect(out).toHaveLength(3)
    const r = (out[2] as any).content[0].output
    expect(r.type).toBe('content')
    expect(r.value[1]).toMatchObject({ type: 'file', mediaType: 'application/pdf', filename: 'b.pdf' })
  })
  it('不能放的：工具结果只留文字，原件跟在下一条用户消息里', () => {
    const out = toMessages(history, { images: true, pdf: true, mediaInToolResults: false })
    expect(out).toHaveLength(4)
    expect((out[2] as any).content[0].output).toEqual({ type: 'text', value: '第 1–2 页\n（内容见下一条消息）' })
    expect(out[3]).toMatchObject({ role: 'user', content: [{ type: 'text' }, { type: 'file', mediaType: 'application/pdf' }] })
  })
})
