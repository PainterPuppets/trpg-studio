// HTTP API。三方的边界在这里落地：
// - 编辑器：读版本、提交 ops（乐观锁）、审阅/接受/拒绝提案；
// - AI 助手：只拿到 createCapabilities() 给的读 + 提案能力；
// - 玩家运行时：只拿到 playerView（不含 GM 文本、未获得线索），状态只经 step() 改变。
import { AnthropicModel, assistantTools, ASSISTANT_SYSTEM, createCapabilities, hasAnthropicKey, MockAssistantModel, MockKpModel, runAgent, runKpTurn } from '@trpg/agents'
import type { AgentMessage, ChatModel } from '@trpg/agents'
import { compileSnapshot, playerEvents, playerView, playtestEvidence, startGame, step } from '@trpg/runtime'
import type { GameEvent, GameState, Snapshot } from '@trpg/runtime'
import { blankDoc, diffDocs, ProposalInput, validateDoc } from '@trpg/schema'
import { loadLighthouse } from '@trpg/schema/seed'
import { Hono } from 'hono'
import { z } from 'zod'

import { InvalidOps, StaleVersion } from './db'
import type { Db } from './db'

export interface AppOptions {
  db: Db
  /** 强制 mock（测试 / 演示）；否则有 key 就用真实模型 */
  mock?: boolean
}

export function createApp({ db, mock }: AppOptions) {
  const useMock = mock ?? (process.env.TRPG_MOCK === '1' || !hasAnthropicKey())
  const assistantModel = (): ChatModel => (useMock ? new MockAssistantModel() : new AnthropicModel())
  const kpModel = (): ChatModel => (useMock ? new MockKpModel() : new AnthropicModel())

  const snapshots = new Map<string, Snapshot>()
  const snapshot = (workId: string, version: number): Snapshot => {
    const key = `${workId}@${version}`
    let s = snapshots.get(key)
    if (!s) {
      const v = db.getVersion(workId, version)
      if (!v) throw new HttpError(404, `版本 ${version} 不存在`)
      s = compileSnapshot(v.doc, workId, version)
      snapshots.set(key, s)
    }
    return s
  }
  const saveEvents = (saveId: string) => db.listTurns(saveId).flatMap((t) => t.events as GameEvent[])

  if (!db.listWorks().length) db.createWork(loadLighthouse(), '从 quest-graph 示例 lighthouse 导入')

  const app = new Hono()
  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status as 400)
    if (err instanceof StaleVersion) return c.json({ error: err.message, code: 'stale', headVersion: err.head }, 409)
    if (err instanceof InvalidOps) return c.json({ error: err.message, code: 'invalid', evaluation: { ...err.evaluation, doc: undefined } }, 422)
    if (err instanceof z.ZodError) return c.json({ error: '请求格式不对', issues: err.issues }, 400)
    console.error(err)
    return c.json({ error: String(err) }, 500)
  })
  const body = async <S extends z.ZodType>(c: { req: { json(): Promise<unknown> } }, s: S): Promise<z.infer<S>> => s.parse(await c.req.json().catch(() => ({})))
  const work = (id: string) => {
    const w = db.getWork(id)
    if (!w) throw new HttpError(404, `作品 ${id} 不存在`)
    return w
  }

  app.get('/api/config', (c) => c.json({ mode: useMock ? 'mock' : 'anthropic', model: useMock ? 'mock' : new AnthropicModel().name }))

  // ---------------- 作品与版本（编辑器） ----------------
  app.get('/api/works', (c) => c.json(db.listWorks()))
  app.post('/api/works', async (c) => {
    const { title, from } = await body(c, z.object({ title: z.string().min(1).max(80), from: z.enum(['blank', 'lighthouse']).default('blank') }))
    const doc = from === 'lighthouse' ? loadLighthouse() : blankDoc(`work-${Date.now().toString(36)}`, title)
    doc.meta.title = title
    const id = db.createWork(doc, from === 'lighthouse' ? '从 lighthouse 种子创建' : '新建空白作品')
    return c.json({ id }, 201)
  })
  app.get('/api/works/:id', (c) => {
    const w = work(c.req.param('id'))
    const v = db.getVersion(w.id, w.head)!
    return c.json({ work: w, version: w.head, doc: v.doc, diagnostics: validateDoc(v.doc).diagnostics })
  })
  app.get('/api/works/:id/versions', (c) => c.json(db.listVersions(work(c.req.param('id')).id)))
  app.get('/api/works/:id/versions/:v', (c) => {
    const w = work(c.req.param('id'))
    const v = db.getVersion(w.id, Number(c.req.param('v')))
    if (!v) throw new HttpError(404, '版本不存在')
    const parent = v.parent ? db.getVersion(w.id, v.parent)!.doc : null
    return c.json({ ...v, diff: parent ? diffDocs(parent, v.doc) : [], diagnostics: validateDoc(v.doc).diagnostics })
  })
  /** 创作者手动编辑：和 AI 提案用同一套 ops 与校验，但直接提交（创作者本人就是审阅者）。 */
  app.post('/api/works/:id/ops', async (c) => {
    const w = work(c.req.param('id'))
    const input = await body(c, ProposalInput.extend({ message: z.string().default('手动编辑') }))
    const r = db.commit(w.id, input.baseVersion, input.ops, 'user', input.message)
    return c.json({ version: r.version, introduced: r.evaluation.introduced })
  })

  // ---------------- 提案（AI 助手提交，创作者审阅） ----------------
  app.get('/api/works/:id/proposals', (c) => c.json(db.listProposals(work(c.req.param('id')).id)))
  app.post('/api/proposals/:pid/accept', (c) => {
    const p = db.getProposal(c.req.param('pid'))
    if (!p) throw new HttpError(404, '提案不存在')
    if (p.status !== 'pending') throw new HttpError(409, `提案已经是 ${p.status}`)
    try {
      const r = db.commit(p.work_id, p.base_version, p.ops, p.author, `接受提案：${p.rationale.slice(0, 60)}`)
      db.setProposal(p.id, 'accepted', r.version)
      return c.json({ version: r.version })
    } catch (e) {
      if (e instanceof StaleVersion) db.setProposal(p.id, 'stale')
      throw e
    }
  })
  app.post('/api/proposals/:pid/reject', (c) => {
    const p = db.getProposal(c.req.param('pid'))
    if (!p || p.status !== 'pending') throw new HttpError(409, '提案不是待审状态')
    db.setProposal(p.id, 'rejected')
    return c.json({ ok: true })
  })

  // ---------------- AI 助手 ----------------
  const evidenceFor = (workId: string) => ({
    sessions: db
      .listSaves(workId)
      .slice(0, 5)
      .map((s) => {
        const save = db.getSave(s.id)!
        return playtestEvidence(snapshot(workId, save.version), save.state as GameState, saveEvents(s.id))
      }),
  })
  app.get('/api/works/:id/chat', (c) => c.json(db.listChat(work(c.req.param('id')).id)))
  app.get('/api/works/:id/evidence', (c) => c.json(evidenceFor(work(c.req.param('id')).id)))
  app.post('/api/works/:id/chat', async (c) => {
    const w = work(c.req.param('id'))
    const { message } = await body(c, z.object({ message: z.string().min(1).max(4000) }))
    const created: string[] = []
    const cap = createCapabilities({
      head: () => db.head(w.id),
      evidence: () => evidenceFor(w.id),
      savePending: (base, ops, rationale, ev) => {
        const id = db.saveProposal(w.id, base, ops, rationale, 'ai', ev)
        created.push(id)
        return id
      },
    })
    // 只把之前的纯文本对话带给模型（工具调用细节不跨轮保留）
    const history: AgentMessage[] = []
    for (const m of db.listChat(w.id).slice(-10)) history.push(m.role === 'user' ? { role: 'user', text: m.content } : { role: 'assistant', text: m.content, toolCalls: [] })
    history.push({ role: 'user', text: message })
    db.addChat(w.id, 'user', message)
    const trace = await runAgent({ model: assistantModel(), system: ASSISTANT_SYSTEM, tools: assistantTools(cap), history })
    const steps = trace.history.slice(history.length).flatMap((m): unknown[] =>
      m.role === 'assistant' ? m.toolCalls.map((t) => ({ tool: t.name, input: t.input })) : m.role === 'tool' ? m.results.map((r) => ({ result: r.name, isError: r.isError, content: r.content.slice(0, 400) })) : [],
    )
    db.addChat(w.id, 'assistant', trace.finalText || '（没有回复）', created.at(-1) ?? null, steps)
    return c.json({ reply: trace.finalText, proposals: created, steps })
  })

  // ---------------- 试玩（玩家运行时） ----------------
  app.post('/api/works/:id/saves', async (c) => {
    const w = work(c.req.param('id'))
    const { version, seed } = await body(c, z.object({ version: z.number().int().positive().optional(), seed: z.string().max(64).optional() }))
    const v = version ?? w.head
    const snap = snapshot(w.id, v)
    const s = seed ?? crypto.randomUUID().slice(0, 8)
    const { state, events } = startGame(snap, s)
    const id = db.createSave(w.id, v, snap.hash, s, state, events)
    return c.json({ id, view: playerView(snap, state), events: playerEvents(events) }, 201)
  })
  app.get('/api/works/:id/saves', (c) => c.json(db.listSaves(work(c.req.param('id')).id)))
  app.get('/api/saves/:sid', (c) => {
    const save = db.getSave(c.req.param('sid'))
    if (!save) throw new HttpError(404, '存档不存在')
    const snap = snapshot(save.work_id, save.version)
    return c.json({ id: save.id, workId: save.work_id, version: save.version, seed: save.seed, view: playerView(snap, save.state), events: playerEvents(saveEvents(save.id)) })
  })
  app.post('/api/saves/:sid/turn', async (c) => {
    const save = db.getSave(c.req.param('sid'))
    if (!save) throw new HttpError(404, '存档不存在')
    const { text } = await body(c, z.object({ text: z.string().min(1).max(2000) }))
    const snap = snapshot(save.work_id, save.version)
    const state = save.state as GameState
    if (state.status !== 'playing') throw new HttpError(409, '游戏已经结束')
    const recent = saveEvents(save.id)
      .slice(-8)
      .flatMap((e) => (e.type === 'player' ? [`玩家：${e.text}`] : e.type === 'narration' ? [`KP：${e.text}`] : []))
    const kp = await runKpTurn({ model: kpModel(), snap, state, player: text, recent })
    const r = step(snap, state, kp.input)
    db.appendTurn(save.id, kp.input, r.events, r.state)
    return c.json({ events: playerEvents(r.events), view: playerView(snap, r.state) })
  })
  /** 从种子 + 回合输入重放，验证与存档一致（可复现性）。 */
  app.get('/api/saves/:sid/replay', (c) => {
    const save = db.getSave(c.req.param('sid'))
    if (!save) throw new HttpError(404, '存档不存在')
    const snap = snapshot(save.work_id, save.version)
    let { state } = startGame(snap, save.seed)
    for (const t of db.listTurns(save.id).slice(1)) state = step(snap, state, t.input).state
    return c.json({ identical: JSON.stringify(state) === JSON.stringify(save.state), turns: state.turn })
  })

  return app
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public extra: Record<string, unknown> = {},
  ) {
    super(message)
  }
}
