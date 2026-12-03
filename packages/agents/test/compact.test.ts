import { initialState } from '@trpg/runtime'
import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { type AgentMessage, assistantHistory, trimTurn, type ChatModel, contextWindowFor, dispatch, estimateTokens, KP_KEEP_TURNS, kpNeedsCompact, type ModelTurn, offloader, type OutputStore, readOutput, recentUserTexts, runKpTurn, summarize, toReplay, type TurnRecord } from '../src'
import { assistantTools } from '../src/assistant'

const memStore = (): OutputStore & { map: Map<string, string> } => {
  const map = new Map<string, string>()
  return { map, save: (_n, c) => (map.set(`out_${map.size + 1}`, c), `out_${map.size}`), read: (id) => map.get(id) }
}

describe('大输出留指针', () => {
  it('本轮内：大的工具输出换成开头结尾 + id，read_output 按行读回；读资料的工具不挪', () => {
    const store = memStore()
    const off = offloader(store)
    const big = Array.from({ length: 2000 }, (_, i) => `第 ${i + 1} 行 ${'字'.repeat(5)}`).join('\n')
    const out = off({ id: 'a', name: 'run_script', input: {} }, { content: big, isError: false })
    expect(out.length).toBeLessThan(3000)
    expect(out).toContain('第 1 行')
    expect(out).toContain('第 2000 行')
    expect(out).toMatch(/完整内容已存为 out_1/)
    expect(store.read('out_1')).toBe(big)
    expect(readOutput(store, 'out_1', 1000, 2)).toContain(' 1000\t第 1000 行')
    expect(off({ id: 'b', name: 'web_fetch', input: {} }, { content: big, isError: false })).toBe(big)
    expect(off({ id: 'c', name: 'run_script', input: {} }, { content: big, isError: true })).toBe(big)
  })

  it('read_output 是编辑 Agent 的工具（给了存储才有）', async () => {
    const store = memStore()
    store.save('x', 'a\nb\nc')
    const tools = assistantTools(() => doc, () => 'cs', undefined, { outputs: store })
    const r = await dispatch(tools, { id: '1', name: 'read_output', input: { id: 'out_1', offset: 2 } })
    expect(r.content).toContain('    2\tb')
    expect(Object.keys(assistantTools(() => doc, () => 'cs'))).not.toContain('read_output')
  })

  it('存起来回放：去掉 raw 和原件，长结果（含读资料的）换成指针，已经是指针的不重复存', () => {
    const store = memStore()
    const msgs: AgentMessage[] = [
      { role: 'assistant', text: '', toolCalls: [{ id: '1', name: 'web_fetch', input: { url: 'https://x' } }, { id: '2', name: 'read_attachment', input: { id: 'att' } }], raw: { secret: 1 } },
      {
        role: 'tool',
        results: [
          { id: '1', name: 'web_fetch', content: '网页'.repeat(2000), isError: false },
          { id: '2', name: 'read_attachment', content: '图', isError: false, media: [{ mediaType: 'image/png', data: new Uint8Array([1]) }] },
        ],
      },
      { role: 'assistant', text: '读完了', toolCalls: [] },
    ]
    const r = toReplay(msgs, store)
    expect(JSON.stringify(r)).not.toContain('secret')
    expect(JSON.stringify(r)).not.toContain('media')
    const tool = r[1] as Extract<AgentMessage, { role: 'tool' }>
    expect(tool.results[0].content).toMatch(/完整内容已存为 out_1/)
    expect(tool.results[1].content).toContain('没有保留')
    expect(toReplay(r, store)).toEqual(r)
    expect(store.map.size).toBe(1)
  })
})

describe('回放和单轮整理', () => {
  it('读剧本的结果回放时保留内容，但标明是当时的版本（剧本可能已经改了）；不重复标', () => {
    const r = toReplay([{ role: 'tool', results: [{ id: '1', name: 'read_entity', content: '{"id":"han","kp":"旧内容"}', isError: false }] }], memStore())
    const c = (r[0] as any).results[0].content
    expect(c).toMatch(/^（以下是当时读到的内容[\s\S]*重新读[\s\S]*旧内容/)
    expect(toReplay(r, memStore())).toEqual(r)
  })
  it('一轮里读得太多：较早的工具结果换成指针，最新一条和之前回合不动', () => {
    const store = memStore()
    const page = (id: string): AgentMessage => ({ role: 'tool', results: [{ id, name: 'web_fetch', content: `${id}${'页'.repeat(12000)}`, isError: false }] })
    const call = (id: string): AgentMessage => ({ role: 'assistant', text: '', toolCalls: [{ id, name: 'web_fetch', input: {} }] })
    const old: AgentMessage[] = [{ role: 'user', text: '旧' }, call('o'), page('o'), { role: 'assistant', text: '好', toolCalls: [] }]
    const h = [...old, { role: 'user', text: '查资料' } as AgentMessage, call('a'), page('a'), call('b'), page('b')]
    expect(trimTurn(h, old.length, store, 1_000_000)).toBe(h)
    const t = trimTurn(h, old.length, store, 20_000)
    expect(t.slice(0, old.length)).toEqual(old)
    expect((t[6] as any).results[0].content).toContain('完整内容已存为')
    expect(t[8]).toBe(h[8])
  })
})

describe('编辑 Agent 的历史', () => {
  it('回放之前回合的工具调用；压缩之后：作者原话 + 摘要 + 压缩之后的消息', async () => {
    const trace: AgentMessage[] = [
      { role: 'assistant', text: '', toolCalls: [{ id: 't1', name: 'read_entity', input: { id: 'han' } }] },
      { role: 'tool', results: [{ id: 't1', name: 'read_entity', content: '老韩的设定', isError: false }] },
      { role: 'assistant', text: '老韩是船工。', toolCalls: [] },
    ]
    const user = async (r: { content: string }) => ({ text: r.content })
    const before = await assistantHistory([{ role: 'user', content: '老韩是谁' }, { role: 'assistant', content: '老韩是船工。', trace }], user)
    expect(before.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant'])

    const rows = [
      { role: 'user', content: '老韩是谁' },
      { role: 'assistant', content: '老韩是船工。', trace },
      { role: 'compact', content: '## 作者想要什么\n让老韩更神秘' },
      { role: 'user', content: '那就改吧' },
      { role: 'assistant', content: '（已停止）' },
      { role: 'user', content: '继续' },
    ]
    const h = await assistantHistory(rows, user)
    expect(h.map((m) => m.role)).toEqual(['user', 'assistant', 'user'])
    const first = (h[0] as { text: string }).text
    expect(first).toMatch(/^【上下文交接】/)
    expect(first).toContain('- 老韩是谁')
    expect(first).toContain('让老韩更神秘')
    expect(first).toMatch(/那就改吧$/)
    expect(JSON.stringify(h)).not.toContain('老韩的设定')
  })

  it('作者原话从新到旧保留，超出预算的截断', () => {
    expect(recentUserTexts(['旧'.repeat(50), '中'.repeat(50), '新'.repeat(50)], 80)).toEqual([`${'中'.repeat(30)}…（截断）`, '新'.repeat(50)])
  })
})

describe('交接摘要', () => {
  it('记录写成纯文字（不带工具定义）；放不下时从最旧的开始丢；之前的摘要一起给', async () => {
    let seen = ''
    let tools = -1
    const stub: ChatModel = {
      name: 'tiny-model',
      async next(_s, h, t): Promise<ModelTurn> {
        seen = (h[0] as { text: string }).text
        tools = Object.keys(t).length
        return { text: '摘要', toolCalls: [] }
      },
    }
    const messages: AgentMessage[] = []
    for (let i = 0; i < 40; i++) messages.push({ role: 'user', text: `第${i}条 ${'字'.repeat(3000)}` }, { role: 'assistant', text: '好', toolCalls: [] })
    expect(estimateTokens(messages)).toBeGreaterThan(contextWindowFor('tiny-model'))
    expect(await summarize(stub, { system: 's', prompt: '写摘要', messages, previous: '上回的摘要' })).toBe('摘要')
    expect(tools).toBe(0)
    expect(seen).toContain('上回的摘要')
    expect(seen).toContain('第39条')
    expect(seen).not.toContain('第0条')
    expect(estimateTokens(seen)).toBeLessThan(contextWindowFor('tiny-model'))
  })
})

describe('KP 的上下文', () => {
  const turns = (n: number): TurnRecord[] => Array.from({ length: n }, (_, i) => ({ player: 'p1', input: `行动${i}`, narration: `叙述${i}` }))
  const capture = () => {
    const seen: { system: string; history: AgentMessage[] }[] = []
    const stub: ChatModel = {
      name: 'stub',
      async next(system, history): Promise<ModelTurn> {
        seen.push({ system, history: [...history] })
        return { text: '好。', toolCalls: [] }
      },
    }
    return { seen, stub }
  }

  it('系统提示每轮相同；本轮上下文只在最新一条玩家消息里；前情提要接在最前面', async () => {
    const { seen, stub } = capture()
    const s1 = initialState(doc, ['lin-zhiyuan'], 's')
    const s2 = { ...s1, players: s1.players.map((p) => ({ ...p, location: 'han-room' })) }
    await runKpTurn({ doc, state: s1, player: 'p1', input: '看看四周', history: turns(2), model: stub })
    await runKpTurn({ doc, state: s2, player: 'p1', input: '翻翻床底', history: turns(3), recap: '他们见过了老韩的女儿。', model: stub })
    expect(seen[0].system).toBe(seen[1].system)
    expect(seen[0].system).not.toContain('本轮上下文\n')
    const h = seen[1].history
    const last = (h.at(-1) as { text: string }).text
    expect(last).toMatch(/^<本轮上下文>\n/)
    expect(last).toMatch(/翻翻床底$/)
    expect(last).toContain(doc.locations.find((l) => l.id === 'han-room')!.name)
    expect(h.slice(0, -1).filter((m) => m.role === 'user' && m.text.includes('<本轮上下文>'))).toHaveLength(0)
    expect((h[0] as { text: string }).text).toMatch(/^【前情提要】[\s\S]*老韩的女儿[\s\S]*行动0$/)
  })

  it('回合多了才压缩，至少保留最近几回合', () => {
    expect(kpNeedsCompact(doc, turns(KP_KEEP_TURNS), { name: 'tiny' })).toBe(false)
    expect(kpNeedsCompact(doc, turns(10), { name: 'claude-sonnet-5-5' })).toBe(false)
    expect(kpNeedsCompact(doc, turns(21), { name: 'claude-sonnet-5-5' })).toBe(true)
    const long = turns(10).map((t) => ({ ...t, narration: '长'.repeat(5000) }))
    expect(kpNeedsCompact(doc, long, { name: 'tiny' })).toBe(true)
  })
})
