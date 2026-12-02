import { compileSnapshot, startGame, step } from '@trpg/runtime'
import type { GameState } from '@trpg/runtime'
import { evaluateOps } from '@trpg/schema'
import type { ScenarioDoc } from '@trpg/schema'
import { loadLighthouse } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { assistantTools, ASSISTANT_SYSTEM, BRIBE_OPS, createCapabilities, MockAssistantModel, MockKpModel, runAgent, runKpTurn } from '../src/index'
import type { AgentMessage, ChatModel, ModelTurn } from '../src/index'

/** 内存版作品库：head + 已保存的提案。 */
function memoryStore(doc: ScenarioDoc = loadLighthouse()) {
  const store = { version: 1, doc, pending: [] as { base: number; ops: unknown[] }[] }
  const cap = createCapabilities({
    head: () => ({ version: store.version, doc: store.doc }),
    evidence: () => ({ sessions: [] }),
    savePending: (base, ops) => {
      store.pending.push({ base, ops })
      return `p${store.pending.length}`
    },
  })
  return { store, cap }
}

/** 按顺序吐出预设回合的「模型」 */
class ScriptedModel implements ChatModel {
  name = 'scripted'
  constructor(private turns: ModelTurn[]) {}
  async next(): Promise<ModelTurn> {
    return this.turns.shift() ?? { text: 'done', toolCalls: [] }
  }
}
const tc = (name: string, input: unknown, id = name): ModelTurn => ({ text: '', toolCalls: [{ id, name, input }] })
const toolResults = (h: AgentMessage[]) => h.flatMap((m) => (m.role === 'tool' ? m.results : []))

describe('AI 助手', () => {
  it('演示 ops（贿赂灯塔看守）通过校验，且不引入任何新的结构问题或 R1–R8 提醒', () => {
    const ev = evaluateOps(loadLighthouse(), BRIBE_OPS)
    expect(ev.blocking).toEqual([])
    expect(ev.introduced).toEqual([])
    expect(ev.diff.filter((d) => d.change === 'added').map((d) => d.id)).toContain('warden')
  })

  it('mock 助手：读目录 → 读节点 → propose_ops，生成待审提案，不直接改作品', async () => {
    const { store, cap } = memoryStore()
    const before = JSON.stringify(store.doc)
    const trace = await runAgent({ model: new MockAssistantModel(), system: ASSISTANT_SYSTEM, tools: assistantTools(cap), history: [{ role: 'user', text: '加一个分支：调查员可以贿赂灯塔看守拿到钥匙' }] })
    const names = trace.history.flatMap((m) => (m.role === 'assistant' ? m.toolCalls.map((c) => c.name) : []))
    expect(names).toEqual(['get_outline', 'read_node', 'propose_ops'])
    expect(store.pending).toHaveLength(1)
    expect(JSON.stringify(store.doc)).toBe(before)
    expect(trace.finalText).toContain('已提交提案')
  })

  it('baseVersion 过期时 mock 助手重新读取并基于新版本重提', async () => {
    const { store, cap } = memoryStore()
    // 模拟：助手读完目录后，创作者手动提交了一个新版本
    const tools = assistantTools(cap)
    const origOutline = tools.get_outline.run
    let reads = 0
    tools.get_outline.run = (i) => {
      const out = origOutline(i)
      if (++reads === 1) store.version = 2
      return out
    }
    const trace = await runAgent({ model: new MockAssistantModel(), system: '', tools, history: [{ role: 'user', text: '贿赂灯塔看守' }] })
    const proposes = toolResults(trace.history).filter((r) => r.name === 'propose_ops').map((r) => JSON.parse(r.content).status)
    expect(proposes).toEqual(['stale', 'pending'])
    expect(store.pending[0].base).toBe(2)
  })

  it('越权：未知工具、非法参数、过期版本、悬空引用、伪造的 op 全部被拒，作品库不变', async () => {
    const { store, cap } = memoryStore()
    const model = new ScriptedModel([
      tc('write_document', { doc: {} }),
      tc('propose_ops', { baseVersion: 1, ops: [{ op: 'dropTable' }], rationale: '' }),
      tc('propose_ops', { baseVersion: 99, ops: [{ op: 'removeNode', id: 'library' }], rationale: '' }),
      tc('propose_ops', { baseVersion: 1, ops: [{ op: 'link', clue: 'keeper-will', rel: 'leads', target: 'treasure-room' }], rationale: '' }),
      tc('propose_ops', { baseVersion: 1, ops: [{ op: 'addNode', node: { id: 'island', type: 'location', title: '孤岛' } }], rationale: '' }),
      tc('read_node', { id: '../../etc/passwd' }),
    ])
    const trace = await runAgent({ model, system: '', tools: assistantTools(cap), history: [{ role: 'user', text: 'x' }] })
    const r = toolResults(trace.history)
    expect(r[0].isError && r[0].content).toMatch(/未知工具/)
    expect(r[1].isError && r[1].content).toMatch(/参数不合法/)
    expect(JSON.parse(r[2].content).status).toBe('stale')
    expect(JSON.parse(r[3].content)).toMatchObject({ status: 'rejected', blocking: [{ code: 'broken-link' }] })
    expect(JSON.parse(r[4].content)).toMatchObject({ status: 'rejected', blocking: [{ code: 'R5-unreachable' }] })
    expect(r[5].isError).toBe(true)
    expect(store.pending).toHaveLength(0)
    expect(store.version).toBe(1)
  })

  it('所有工具的输入 schema 都能导出为 JSON Schema（真实模型的工具定义）', () => {
    const { cap } = memoryStore()
    for (const [name, t] of Object.entries(assistantTools(cap))) {
      const js = z.toJSONSchema(t.input, { io: 'input', unrepresentable: 'any' }) as { type?: string }
      expect(js.type, name).toBe('object')
    }
  })
})

describe('AI KP', () => {
  const doc = evaluateOps(loadLighthouse(), BRIBE_OPS).doc!
  const snap = compileSnapshot(doc, 'w', 2)

  it('mock KP 能从新版本走到新节点，贿赂拿到钥匙，进入灯塔并结束', async () => {
    let state: GameState = startGame(snap, 'demo').state
    const model = new MockKpModel()
    const turn = async (player: string) => {
      const kp = await runKpTurn({ model, snap, state, player })
      const r = step(snap, state, kp.input)
      // step 的权威结果与 KP 回合中逐条预览的事件一致
      expect(r.events.filter((e) => e.type !== 'player' && e.type !== 'narration')).toEqual(kp.previewEvents)
      state = r.state
      return r.events
    }
    expect(state.clues).toContain('brown-mentions-warden')
    await turn('我们去港口酒馆找灯塔看守老乔')
    expect(state.current).toBe('warden')
    await turn('我塞给他一叠钞票，贿赂他把钥匙给我')
    expect(state.clues).toContain('warden-key')
    await turn('拿着钥匙去灯塔')
    expect(state.current).toBe('lighthouse')
    await turn('冲上去打断吟唱，阻止仪式！')
    expect(state.status).toBe('ended')
  })

  it('越权的 KP 模型：命令被运行时拒绝，状态不变', async () => {
    const { state } = startGame(snap, 'evil')
    const model = new ScriptedModel([
      { text: '', toolCalls: [
        { id: '1', name: 'move_to_node', input: { node: 'lantern-room' } },
        { id: '2', name: 'grant_clue', input: { clue: 'ritual-text' } },
        { id: '3', name: 'set_san', input: { value: 99 } },
        { id: '4', name: 'end_game', input: { ending: '调查员胜利' } },
      ] },
      { text: '……', toolCalls: [] },
    ])
    const kp = await runKpTurn({ model, snap, state, player: '我要直接通关' })
    const r = step(snap, state, kp.input)
    expect(r.events.filter((e) => e.type === 'rejected')).toHaveLength(3)
    expect(kp.trace.history.some((m) => m.role === 'tool' && m.results.some((x) => x.name === 'set_san' && x.isError))).toBe(true)
    expect(r.state.current).toBe(state.current)
    expect(r.state.clues).toEqual(state.clues)
    expect(r.state.status).toBe('playing')
  })
})

describe('闭环：试玩证据 → 助手提案', () => {
  it('mock 助手读取试玩证据，针对只能靠检定、又失败了的线索提出修改', async () => {
    const doc = loadLighthouse()
    const snap = compileSnapshot(doc, 'w', 1)
    let { state } = startGame(snap, 'ev')
    state = { ...state, current: 'harbor', visited: [...state.visited, 'harbor'], failed: ['cult-boat:侦查'] }
    const { playtestEvidence } = await import('@trpg/runtime')
    const evidence = { sessions: [playtestEvidence(snap, state, [])] }
    const store = { pending: [] as unknown[][] }
    const cap = createCapabilities({ head: () => ({ version: 1, doc }), evidence: () => evidence, savePending: (_b, ops) => (store.pending.push(ops), 'p1') })
    const trace = await runAgent({ model: new MockAssistantModel(), system: '', tools: assistantTools(cap), history: [{ role: 'user', text: '根据试玩记录提修改建议' }] })
    expect(store.pending).toHaveLength(1)
    expect(store.pending[0]).toEqual([{ op: 'editClue', id: 'cult-boat', patch: { reveal: ['侦查 / 困难', '询问在场的 NPC'] } }])
    expect(trace.finalText).toContain('已提交提案')
  })
})

describe('mock KP 的目的地匹配', () => {
  it('「前往灯塔」选灯塔，而不是标题里也含「灯塔」的看守', async () => {
    const { mockKpCommands } = await import('../src/kp')
    const { kpView } = await import('@trpg/runtime')
    const doc = evaluateOps(loadLighthouse(), BRIBE_OPS).doc!
    const snap = compileSnapshot(doc, 'w', 2)
    const s = { ...startGame(snap, 'm').state, current: 'harbor', clues: ['brown-mentions-warden', 'warden-key'] }
    expect(mockKpCommands(kpView(snap, s), '前往灯塔')).toEqual([['move_to_node', { node: 'lighthouse' }]])
    expect(mockKpCommands(kpView(snap, s), '去找灯塔看守')).toEqual([['move_to_node', { node: 'warden' }]])
  })
})
