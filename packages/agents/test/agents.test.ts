import { initialState, type GameState, playerView } from '@trpg/runtime'
import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { FALLBACK, ScriptedAssistant, ScriptedKp, scriptedSuggest } from '../testing'
import { type AgentMessage, type ChatModel, type ModelTurn, type Proposal, runAssistant, runKpTurn, suggestActions, type TurnRecord } from '../src'

async function play(state: GameState, inputs: string[]) {
  const history: TurnRecord[] = [{ player: null, input: '', narration: doc.meta.opening }]
  const turns = []
  for (const input of inputs) {
    const r = await runKpTurn({ doc, state, player: 'p1', input, history, model: (get, pl) => new ScriptedKp(doc, get, pl) })
    state = r.state
    history.push({ player: 'p1', input, narration: r.narration })
    turns.push(r)
  }
  return { state, turns }
}

describe('脚本 KP（通过引擎工具）', () => {
  it('不在场的物品被引擎拒绝', async () => {
    const { turns } = await play(initialState(doc, ['lin-zhiyuan'], 's'), ['我想把那只铜铃拿过来'])
    expect(turns[0].events.some((e) => e.type === 'rejected' && e.command === 'give_item')).toBe(true)
    expect(turns[0].narration).toContain('不在你身上')
  })

  it('船工第二次见面会认出调查员（关系表）', async () => {
    const { state, turns } = await play(initialState(doc, ['lin-zhiyuan'], 'seed-1'), ['出门去青石老街', '去渡口', '和船工聊聊', '回青石老街', '去渡口'])
    expect(state.relations.some((r) => r.npc === 'ge-laosi' && r.player === 'p1')).toBe(true)
    expect(turns[4].calls.find((c) => c.name === 'move_player')?.result).toMatch(/【关系表】r\d+ 对 林之远/)
    expect(turns[4].narration).toContain('认出了你')
  })

  it('守夜→喊名字→交谈→结局', async () => {
    let state = initialState(doc, ['lin-zhiyuan'], 'x')
    // 找一个幸运检定会成功的种子
    for (let i = 0; i < 40; i++) {
      const s = initialState(doc, ['lin-zhiyuan'], `night-${i}`)
      const r = await runKpTurn({ doc, state: s, player: 'p1', input: '今晚守着渡口', history: [], model: (g, p) => new ScriptedKp(doc, g, p) })
      if (r.state.npcs['wet-figure'].location) {
        state = s
        break
      }
    }
    const { state: end, turns } = await play(state, ['今晚守着渡口', '喊出「阿水」', '问他老韩去了哪里', '答应熄掉渡口的灯'])
    // 认出之前玩家看到的是「人影」，不是阿水
    const names = playerView(doc, turns[0].state).players[0].scene.npcs.map((n) => n.name)
    expect(names).toContain('湿漉漉的人影')
    expect(names).not.toContain('阿水')
    expect(end.ended?.title).toBe('熄灯')
    expect(end.quests['find-han'].status).toBe('done')
    expect(end.relations.some((r) => r.npc === 'a-shui')).toBe(true)
  })
})

describe('脚本创作助手', () => {
  it('提案只进入回调，不改文档', async () => {
    const proposals: Proposal[] = []
    const trace = await runAssistant({
      model: new ScriptedAssistant(() => doc),
      doc: () => doc,
      history: [{ role: 'user', text: '让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影' }],
      onPropose: (p) => (proposals.push(p), 'cs1'),
    })
    expect(proposals).toHaveLength(1)
    expect(proposals[0].diff[0]).toMatchObject({ id: 'ge-laosi', fields: [{ field: 'kp' }] })
    expect(trace.finalText).toContain('cs1')
  })
})

describe('脚本 KP 不会被推荐行动卡住', () => {
  it('沿着每个建议和出口走 6 步都不落到兜底', async () => {
    const misses: string[] = []
    let frontier: { state: GameState; history: TurnRecord[]; path: string[] }[] = [{ state: initialState(doc, ['lin-zhiyuan'], 'cover'), history: [], path: [] }]
    const seen = new Set<string>()
    for (let depth = 0; depth < 6; depth++) {
      const next: typeof frontier = []
      for (const node of frontier) {
        const p = node.state.players[0]
        const here = doc.locations.find((l) => l.id === p.location)!
        const options = [...scriptedSuggest({ view: playerView(doc, node.state), player: 'p1', recent: node.history.slice(-2) }), ...here.exits.map((x) => `去${x.label || doc.locations.find((l) => l.id === x.to)!.name}`)]
        if (depth === 0) options.push('今晚守着渡口', '和周晚晴搭话', '我想把那只铜铃拿过来')
        for (const input of options) {
          const r = await runKpTurn({ doc, state: node.state, player: 'p1', input, history: node.history, model: (g, pl) => new ScriptedKp(doc, g, pl) })
          if (r.narration.includes(FALLBACK)) misses.push([...node.path, input].join(' → '))
          const key = JSON.stringify([r.state.players[0].location, r.state.relations.map((x) => x.note), r.state.quests, Object.entries(r.state.npcs).filter(([, v]) => v.location)])
          if (r.state.ended || seen.has(key)) continue
          seen.add(key)
          next.push({ state: r.state, history: [...node.history, { player: 'p1', input, narration: r.narration }], path: [...node.path, input] })
        }
      }
      frontier = next
    }
    expect(misses).toEqual([])
    // 确认真的走到了深处：船工、日记、人影、结局相关的状态都探索到了
    expect(seen.size).toBeGreaterThan(40)
  }, 60_000)
})

describe('真实模型形态', () => {
  it('边叙述边调工具、最后一条为空时，叙述不丢；被拒绝的调用记成事件', async () => {
    let n = 0
    const stub: ChatModel = {
      name: 'stub',
      async next(): Promise<ModelTurn> {
        n++
        if (n === 1) return { text: '你推开老韩的屋门。', toolCalls: [{ id: 'a', name: 'move_player', input: { to: 'han-room', reason: '进屋' } }, { id: 'b', name: 'give_item', input: { item: 'bronze-bell', to: 'p1', reason: '想要酒' } }] }
        if (n === 2) return { text: '床板上落满了灰。', toolCalls: [{ id: 'c', name: 'advance_time', input: { minutes: 10, reason: '看书架' } }] }
        return { text: '', toolCalls: [] }
      },
    }
    const r = await runKpTurn({ doc, state: initialState(doc, ['lin-zhiyuan'], 's'), player: 'p1', input: '去老韩的屋子', history: [], model: stub })
    expect(r.narration).toBe('你推开老韩的屋门。\n\n床板上落满了灰。')
    expect(r.state.players[0].location).toBe('han-room')
    expect(r.events.some((e) => e.type === 'rejected' && e.command === 'give_item')).toBe(true)
    expect(r.calls.find((c) => c.name === 'give_item')?.isError).toBe(true)
  })
})

describe('历史回放', () => {
  it('之前回合的工具调用（掷骰等）连同结果回放给 KP；只读的 inspect 不回放', async () => {
    let seen: AgentMessage[] = []
    const stub: ChatModel = {
      name: 'stub',
      async next(_s, h): Promise<ModelTurn> {
        seen = h
        return { text: '好。', toolCalls: [] }
      },
    }
    const history: TurnRecord[] = [
      { player: null, input: '', narration: doc.meta.opening },
      {
        player: 'p1',
        input: '看看窗边的痕迹',
        narration: '你没看出什么。（检定失败）',
        calls: [
          { name: 'inspect', input: { id: 'han-room' }, result: '{…}', isError: false },
          { name: 'roll_check', input: { skill: '侦查' }, result: '林知远 侦查（60）常规难度：掷出 93，目标 ≤60，失败', isError: false },
        ],
      },
    ]
    await runKpTurn({ doc, state: initialState(doc, ['lin-zhiyuan'], 's'), player: 'p1', input: '刚才那次算不算？', history, model: stub })
    const i = seen.findIndex((m) => m.role === 'user' && m.text === '看看窗边的痕迹')
    expect(seen[i + 1]).toMatchObject({ role: 'assistant', toolCalls: [{ name: 'roll_check' }] })
    expect(seen[i + 2]).toMatchObject({ role: 'tool', results: [{ name: 'roll_check', content: expect.stringContaining('掷出 93') }] })
    expect(seen[i + 3]).toMatchObject({ role: 'assistant', text: '你没看出什么。（检定失败）' })
    expect(JSON.stringify(seen)).not.toContain('"inspect"')
  })
})

describe('流式回合', () => {
  it('文字片段、工具提示、事件按发生顺序回调，并整理成时间线', async () => {
    let n = 0
    const stub: ChatModel = {
      name: 'stream-stub',
      async next() {
        throw new Error('应该走 stream')
      },
      async stream(_sys, _h, _t, onText): Promise<ModelTurn> {
        n++
        if (n === 1) {
          for (const d of ['你推开', '老韩的屋门。']) onText(d)
          return { text: '你推开老韩的屋门。', toolCalls: [{ id: 'a', name: 'roll_check', input: { skill: '侦查', reason: '看窗' } }] }
        }
        onText('窗锁松了。')
        return { text: '窗锁松了。', toolCalls: [] }
      },
    }
    const log: string[] = []
    const r = await runKpTurn({
      doc,
      state: initialState(doc, ['lin-zhiyuan'], 's'),
      player: 'p1',
      input: '看看窗',
      history: [],
      model: stub,
      on: { text: (d) => log.push(`t:${d}`), status: (l) => log.push(`s:${l}`), events: (evs) => log.push(...evs.map((e) => `e:${e.type}`)) },
    })
    expect(log).toEqual(['t:你推开', 't:老韩的屋门。', 's:检定 · 侦查', 'e:check', 't:窗锁松了。'])
    expect(r.timeline.map((x) => (x.kind === 'text' ? x.text : x.event.type))).toEqual(['你推开老韩的屋门。', 'check', '窗锁松了。'])
  })

  it('中止信号会让这一回合抛错，不返回半截结果', async () => {
    const ac = new AbortController()
    const stub: ChatModel = {
      name: 'abort-stub',
      async next(): Promise<ModelTurn> {
        ac.abort()
        return { text: '半句', toolCalls: [{ id: 'a', name: 'advance_time', input: { minutes: 5, reason: 'x' } }] }
      },
    }
    await expect(runKpTurn({ doc, state: initialState(doc, ['lin-zhiyuan'], 's'), player: 'p1', input: 'x', history: [], model: stub, signal: ac.signal })).rejects.toThrow()
  })
})

describe('推荐行动', () => {
  it('推荐器只拿到玩家视图，看不到「仅 KP」文字', async () => {
    const seen: string[] = []
    const stub: ChatModel = {
      name: 'suggest-stub',
      async next(system: string, history: AgentMessage[]): Promise<ModelTurn> {
        seen.push(system, ...history.map((m) => (m.role === 'user' ? m.text : '')))
        if (history.some((m) => m.role === 'tool')) return { text: '', toolCalls: [] }
        return { text: '', toolCalls: [{ id: 's', name: 'suggest', input: { options: ['翻翻床底（侦查）', '回前堂找周晚晴'] } }] }
      },
    }
    const state = initialState(doc, ['lin-zhiyuan'], 's')
    state.players[0].location = 'han-room'
    const out = await suggestActions({ view: playerView(doc, state), player: 'p1', recent: [{ input: '去老韩的屋子', narration: '你走进老韩的屋子。' }] }, stub)
    expect(out).toEqual(['翻翻床底', '回前堂找周晚晴'])
    const all = seen.join('\n')
    const study = doc.locations.find((l) => l.id === 'han-room')!
    expect(all).toContain(study.public.slice(0, 10))
    expect(all).not.toContain(study.kp.slice(0, 10))
    for (const npc of doc.npcs) if (npc.kp) expect(all).not.toContain(npc.kp.slice(0, 12))
  })

  it('脚本推荐器在老韩屋里给出就地行动和出口', () => {
    const state = initialState(doc, ['lin-zhiyuan'], 's')
    state.players[0].location = 'han-room'
    const out = scriptedSuggest({ view: playerView(doc, state), player: 'p1', recent: [] })
    expect(out[0]).toBe('搜查屋子')
    expect(out.length).toBeLessThanOrEqual(4)
  })
})

describe('主持人没写叙述', () => {
  it('掷完骰就停的模型：补问一次叙述，补问时调用的工具不执行', async () => {
    const seen: AgentMessage[][] = []
    const replies: ModelTurn[] = [
      { text: '', toolCalls: [{ id: 'a', name: 'roll_check', input: { skill: '侦查', reason: 't' } }] },
      { text: '', toolCalls: [] },
      { text: '你仔细看了一圈。', toolCalls: [{ id: 'b', name: 'advance_time', input: { minutes: 30, reason: 't' } }] },
    ]
    const model: ChatModel = {
      name: 'fake',
      next: async (_s, h) => {
        seen.push(h)
        return replies.shift()!
      },
    }
    const s = initialState(doc, ['lin-zhiyuan'], 't')
    const r = await runKpTurn({ doc, state: s, player: 'p1', input: '看看四周', history: [], model })
    expect(r.narration).toBe('你仔细看了一圈。')
    expect(seen.at(-1)!.at(-1)).toMatchObject({ role: 'user', text: expect.stringContaining('还没有写叙述') })
    expect(r.calls.map((c) => c.name)).toEqual(['roll_check'])
    expect(r.state.minute).toBe(s.minute)
  })
})
