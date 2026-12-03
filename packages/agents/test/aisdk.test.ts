import { initialState } from '@trpg/runtime'
import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { simulateReadableStream } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { describe, expect, it } from 'vitest'

import { AiSdkModel, chatModelFor, runKpTurn } from '../src'

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } }

describe('AI SDK 适配', () => {
  it('KP 一轮：工具调用交给引擎，叙述拼接，历史正确回传', async () => {
    const prompts: unknown[] = []
    let n = 0
    const deltas: string[] = []
    const model = new MockLanguageModelV4({
      doStream: async (opts) => {
        prompts.push(opts.prompt)
        n++
        const chunks: Record<string, unknown>[] =
          n === 1
            ? [
                { type: 'stream-start' as const, warnings: [] },
                { type: 'text-start' as const, id: 'x' },
                { type: 'text-delta' as const, id: 'x', delta: '你推开' },
                { type: 'text-delta' as const, id: 'x', delta: '老韩的屋门。' },
                { type: 'text-end' as const, id: 'x' },
                { type: 'tool-call' as const, toolCallId: 't1', toolName: 'move_player', input: JSON.stringify({ to: 'han-room', reason: '进屋' }) },
                { type: 'tool-call' as const, toolCallId: 't2', toolName: 'give_item', input: JSON.stringify({ item: 'bronze-bell', to: 'p1', reason: '想要酒' }) },
                { type: 'finish' as const, finishReason: { unified: 'tool-calls' as const, raw: undefined }, usage },
              ]
            : [
                { type: 'stream-start' as const, warnings: [] },
                { type: 'text-start' as const, id: 'y' },
                { type: 'text-delta' as const, id: 'y', delta: '床板上落满了灰。' },
                { type: 'text-end' as const, id: 'y' },
                { type: 'finish' as const, finishReason: { unified: 'stop' as const, raw: undefined }, usage },
              ]
        return { stream: simulateReadableStream({ chunks: chunks as never[] }) }
      },
    })
    const r = await runKpTurn({ doc, state: initialState(doc, ['lin-zhiyuan'], 's'), player: 'p1', input: '去老韩的屋子', history: [], model: new AiSdkModel(model, 'mock'), on: { text: (d) => deltas.push(d) } })
    expect(deltas).toEqual(['你推开', '老韩的屋门。', '床板上落满了灰。'])
    expect(r.narration).toBe('你推开老韩的屋门。\n\n床板上落满了灰。')
    expect(r.state.players[0].location).toBe('han-room')
    expect(r.calls.find((c) => c.name === 'give_item')?.isError).toBe(true)
    // 第二次请求带上了 assistant 的工具调用和两条工具结果（其中一条是错误）
    const second = JSON.stringify(prompts[1])
    expect(second).toContain('"toolCallId":"t1"')
    expect(second).toContain('error-text')
  })

  it('输出被长度上限截断、工具调用没生成完时报错，而不是静默返回空回复', async () => {
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start' as const, warnings: [] },
            { type: 'tool-input-start' as const, id: 't1', toolName: 'propose_changes' },
            { type: 'tool-input-delta' as const, id: 't1', delta: '{"summary":"起草","changes":[{"op":"meta","fie' },
            { type: 'finish' as const, finishReason: { unified: 'length' as const, raw: undefined }, usage },
          ] as never[],
        }),
      }),
    })
    const m = new AiSdkModel(model, 'mock:x', { maxOutputTokens: 100 })
    await expect(m.stream('sys', [{ role: 'user', text: 'hi' }], {}, () => {})).rejects.toThrow(/长度上限（100 tokens）/)
  })

  it('未知服务商给出可读的错误', () => {
    expect(() => chatModelFor('nope:x', [])).toThrow(/找不到模型/)
  })
})

describe('缓存断点', () => {
  const capture = () => {
    const prompts: any[] = []
    const model = new MockLanguageModelV4({
      doGenerate: async (opts) => {
        prompts.push(opts.prompt)
        return { content: [{ type: 'text', text: '好' }], finishReason: { unified: 'stop', raw: undefined }, usage, warnings: [] }
      },
    })
    return { prompts, model }
  }
  it('cache 打开时最后一条消息带 Anthropic 的缓存断点；没打开就不带', async () => {
    const a = capture()
    await new AiSdkModel(a.model, 'x', { cache: true }).next('系统', [{ role: 'user', text: '一' }, { role: 'assistant', text: '二', toolCalls: [] }, { role: 'user', text: '三' }], {})
    const msgs = a.prompts[0].filter((m: any) => m.role !== 'system')
    expect(msgs.at(-1).providerOptions).toEqual({ anthropic: { cacheControl: { type: 'ephemeral' } } })
    expect(msgs[0].providerOptions).toBeUndefined()
    const b = capture()
    await new AiSdkModel(b.model, 'x').next('系统', [{ role: 'user', text: '一' }], {})
    expect(JSON.stringify(b.prompts[0])).not.toContain('cacheControl')
  })
  it('Anthropic 服务商默认打开；服务商设置里的上下文窗口传给模型', () => {
    const m = chatModelFor('a:claude-sonnet-5-5', [{ id: 'a', type: 'anthropic', name: 'A', apiKey: 'k', models: [], contextWindow: 150_000 }])
    expect(m.contextWindow).toBe(150_000)
    expect((m as any).opts.cache).toBe(true)
    expect((chatModelFor('o:gpt', [{ id: 'o', type: 'openai', name: 'O', apiKey: 'k', models: [] }]) as any).opts.cache).toBeUndefined()
  })
})
