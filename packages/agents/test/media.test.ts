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

describe('编辑 Agent 看画面的工具', async () => {
  const { assistantTools } = await import('../src/assistant')
  const { dispatch } = await import('../src/loop')
  const { blankDoc } = await import('@trpg/schema/seed')
  const caps = { images: true, pdf: true, mediaInToolResults: true }
  const doc = {
    ...blankDoc('t', 'none'),
    pages: [{ id: 'room', name: '房间', kind: 'scene', npc: null, members: [], place: 'start', start: false, description: '', minutes: 0, html: '<img src="asset:bg">' }],
    assets: [
      { id: 'bg', name: '底图', file: 'bg.png', mime: 'image/png', hash: 'a'.repeat(16), width: 9, height: 16 },
      { id: 'cup', name: '杯子', file: 'cup.png', mime: 'image/png', hash: 'b'.repeat(16), width: 3, height: 2, layer: { of: 'bg', left: 10, top: 20, width: 30 } },
    ],
  } as any
  const seen: any[] = []
  const images = {
    generate: async () => ({ hash: 'c'.repeat(16), mime: 'image/png' }),
    read: () => png,
    view: async (hash: string, o: any) => (seen.push(['view', hash, o]), { ...png, note: '整张图。网格刻度是原图上的百分比' }),
    compose: async (b: string, l: string, pos: any) => (seen.push(['compose', b, l, pos]), { full: png, zoom: png, box: { left: 10, top: 20, width: 30, height: 10 } }),
  }
  const run = (tools: any, name: string, input: unknown) => dispatch(tools, { id: 'x', name, input })

  it('preview_page：有预览、模型能看图时才有；用的是 Agent 此刻看到的剧本', async () => {
    expect(Object.keys(assistantTools(() => doc, () => 'cs', undefined, { caps, images }))).not.toContain('preview_page')
    const calls: any[] = []
    const preview = async (d: any, req: any) => (calls.push([d, req]), { text: '页面「房间」的预览截图', media: [png] })
    expect(Object.keys(assistantTools(() => doc, () => 'cs', undefined, { caps: { ...caps, images: false }, preview }))).not.toContain('preview_page')
    const tools = assistantTools(() => doc, () => 'cs', undefined, { caps, images, preview })
    const r = await run(tools, 'preview_page', { page: 'room', after: ['x'] })
    expect(r.media).toEqual([png])
    expect(calls[0][0]).toBe(doc)
    expect(calls[0][1]).toMatchObject({ page: 'room', after: ['x'], viewport: 'both', annotate: true })
    expect((await run(tools, 'preview_page', { page: 'nope' })).isError).toBe(true)
  })

  it('view_asset：默认叠网格，可以裁剪；图层素材叠回原图看', async () => {
    const tools = assistantTools(() => doc, () => 'cs', undefined, { caps, images })
    const a = await run(tools, 'view_asset', { id: 'bg' })
    expect(a.content).toContain('网格刻度')
    expect(seen.at(-1)).toEqual(['view', 'a'.repeat(16), { grid: true, crop: undefined }])
    await run(tools, 'view_asset', { id: 'bg', crop: { left: 50, top: 50, width: 20, height: 20 } })
    expect(seen.at(-1)[2].crop).toEqual({ left: 50, top: 50, width: 20, height: 20 })
    const c = await run(tools, 'view_asset', { id: 'cup' })
    expect(seen.at(-1)).toEqual(['compose', 'a'.repeat(16), 'b'.repeat(16), { of: 'bg', left: 10, top: 20, width: 30 }])
    expect(c.media).toHaveLength(2)
    expect(c.content).toContain('叠回原图')
  })
})
