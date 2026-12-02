import { useEffect, useMemo, useRef, useState } from 'react'

import { api, ApiError } from './api'
import type { ChatMsg, DiffEntry, Diagnostic, Proposal, SaveMeta, ScenarioDoc, VersionMeta, Work } from './api'

type Tab = 'nodes' | 'detail' | 'ai' | 'versions'
interface WorkData {
  work: Work
  version: number
  doc: ScenarioDoc
  diagnostics: Diagnostic[]
}

export function Editor({ workId, query }: { workId: string; query: URLSearchParams }) {
  const [data, setData] = useState<WorkData | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>(query.get('ask') ? 'ai' : 'nodes')
  const [versions, setVersions] = useState<VersionMeta[]>([])
  const [proposals, setProposals] = useState<Proposal[]>([])
  const [chat, setChat] = useState<ChatMsg[]>([])
  const [saves, setSaves] = useState<SaveMeta[]>([])
  const [toast, setToast] = useState<string | null>(null)

  const reload = async () => {
    const [d, v, p, c, s] = await Promise.all([
      api<WorkData>('GET', `/api/works/${workId}`),
      api<VersionMeta[]>('GET', `/api/works/${workId}/versions`),
      api<Proposal[]>('GET', `/api/works/${workId}/proposals`),
      api<ChatMsg[]>('GET', `/api/works/${workId}/chat`),
      api<SaveMeta[]>('GET', `/api/works/${workId}/saves`),
    ])
    setData(d)
    setVersions(v)
    setProposals(p)
    setChat(c)
    setSaves(s)
    setSel((cur) => cur ?? d.doc.nodes.find((n) => n.start)?.id ?? d.doc.nodes[0]?.id ?? null)
  }
  useEffect(() => void reload(), [workId])

  /** 手动编辑：与 AI 提案走同一套 ops + 校验 + 乐观锁 */
  const commit = async (ops: unknown[], message: string) => {
    if (!data) return false
    try {
      const r = await api('POST', `/api/works/${workId}/ops`, { baseVersion: data.version, ops, message })
      setToast(`已保存为 v${r.version}${r.introduced?.length ? `（新增提醒 ${r.introduced.length} 条）` : ''}`)
      await reload()
      return true
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) setToast(`版本已变化（当前 v${e.body.headVersion}），已刷新，请重新编辑`)
      else if (e instanceof ApiError && e.status === 422) setToast(`校验未通过：${e.body.error}`)
      else setToast(String(e))
      await reload()
      return false
    }
  }

  if (!data) return <main className="page">加载中…</main>
  const node = data.doc.nodes.find((n) => n.id === sel) ?? null
  const pending = proposals.filter((p) => p.status === 'pending').length

  return (
    <main className="editor">
      <div className="editor-head">
        <div>
          <h1>{data.doc.meta.title}</h1>
          <span className="muted small">
            v{data.version} · {data.doc.nodes.length} 节点 · {data.doc.clues.length} 线索 · <DiagSummary diags={data.diagnostics} />
          </span>
        </div>
        <StartPlay workId={workId} versions={versions} head={data.version} />
      </div>
      {toast && (
        <div className="toast" onClick={() => setToast(null)} role="status">
          {toast}
        </div>
      )}
      <nav className="tabs" role="tablist">
        {(
          [
            ['nodes', '节点'],
            ['detail', '详情'],
            ['ai', `AI 助手${pending ? ` (${pending})` : ''}`],
            ['versions', '版本'],
          ] as [Tab, string][]
        ).map(([t, label]) => (
          <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)} role="tab">
            {label}
          </button>
        ))}
      </nav>
      <div className="editor-grid" data-tab={tab}>
        <section className="pane pane-nodes">
          <NodeList doc={data.doc} sel={sel} onSel={(id) => (setSel(id), setTab('detail'))} />
          <AddNode doc={data.doc} commit={commit} onAdded={setSel} />
          <Diagnostics diags={data.diagnostics} />
        </section>
        <section className="pane pane-detail">{node ? <NodeDetail key={`${node.id}@${data.version}`} doc={data.doc} nodeId={node.id} commit={commit} onSel={setSel} /> : <p className="muted">选择一个节点</p>}</section>
        <section className="pane pane-ai">
          <Assistant workId={workId} chat={chat} proposals={proposals} head={data.version} reload={reload} setToast={setToast} initial={query.get('ask') ?? ''} />
        </section>
        <section className="pane pane-versions">
          <Versions workId={workId} versions={versions} saves={saves} />
        </section>
      </div>
    </main>
  )
}

function DiagSummary({ diags }: { diags: Diagnostic[] }) {
  const w = diags.filter((d) => d.severity === 'warning').length
  const e = diags.filter((d) => d.severity === 'error').length
  if (!w && !e) return <span className="ok-text">校验通过</span>
  return <span className="warn-text">{e ? `${e} 错误 ` : ''}{w ? `${w} 提醒` : ''}</span>
}

function Diagnostics({ diags }: { diags: Diagnostic[] }) {
  if (!diags.length) return null
  return (
    <details className="diags">
      <summary>校验提醒（{diags.length}）</summary>
      <ul>
        {diags.map((d, i) => (
          <li key={i} className={d.severity}>
            <code>{d.code}</code> {d.message}
          </li>
        ))}
      </ul>
    </details>
  )
}

const FLAG_LABEL: Record<string, string> = { start: '开场', finale: '终局', known: '已知', proactive: '主动', dead_end: '死胡同' }

function NodeList({ doc, sel, onSel }: { doc: ScenarioDoc; sel: string | null; onSel: (id: string) => void }) {
  const children = (p: string | null) => doc.nodes.filter((n) => n.parent === p)
  const item = (n: ScenarioDoc['nodes'][number], depth: number): React.ReactNode => (
    <li key={n.id}>
      <button className={`node-item ${sel === n.id ? 'sel' : ''}`} style={{ paddingLeft: 8 + depth * 16 }} onClick={() => onSel(n.id)}>
        <span>{n.title}</span>
        <span className="flags">
          {(['start', 'finale', 'proactive', 'known', 'dead_end'] as const).filter((f) => n[f]).map((f) => (
            <span key={f} className={`flag ${f}`}>{FLAG_LABEL[f]}</span>
          ))}
          <span className="muted small">{doc.clues.filter((c) => c.node === n.id).length}线索</span>
        </span>
      </button>
      <ul>{children(n.id).map((c) => item(c, depth + 1))}</ul>
    </li>
  )
  return (
    <>
      <h2>节点网</h2>
      <ul className="node-list">{children(null).map((n) => item(n, 0))}</ul>
    </>
  )
}

const name = (doc: ScenarioDoc, id: string) => [...doc.nodes, ...doc.revelations, ...doc.world].find((x) => x.id === id)?.title ?? id
const splitList = (s: string) => s.split(/[;；\n]/).map((x) => x.trim()).filter(Boolean)
const splitIds = (s: string) => s.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)

function NodeDetail({ doc, nodeId, commit, onSel }: { doc: ScenarioDoc; nodeId: string; commit: (ops: unknown[], m: string) => Promise<boolean>; onSel: (id: string) => void }) {
  const node = doc.nodes.find((n) => n.id === nodeId)!
  const clues = doc.clues.filter((c) => c.node === nodeId)
  const inbound = doc.clues.filter((c) => c.leads.includes(nodeId))
  const [f, setF] = useState({ title: node.title, player_text: node.player_text, gm_text: node.gm_text, endings: node.endings.join('\n') })
  const dirty = f.title !== node.title || f.player_text !== node.player_text || f.gm_text !== node.gm_text || f.endings !== node.endings.join('\n')
  const save = () => commit([{ op: 'editNode', id: nodeId, patch: { title: f.title, player_text: f.player_text, gm_text: f.gm_text, endings: splitList(f.endings) } }], `编辑节点「${f.title}」`)
  return (
    <div className="detail">
      <div className="row">
        <h2 className="grow">{node.title}</h2>
        <code className="muted">{node.type} · {node.id}</code>
      </div>
      <label>
        标题
        <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      </label>
      <label>
        读给玩家（player_text）
        <textarea rows={3} value={f.player_text} onChange={(e) => setF({ ...f, player_text: e.target.value })} />
      </label>
      <label>
        给 KP（gm_text）
        <textarea rows={3} value={f.gm_text} onChange={(e) => setF({ ...f, gm_text: e.target.value })} />
      </label>
      {(node.finale || node.endings.length > 0) && (
        <label>
          结局（每行一个）
          <textarea rows={2} value={f.endings} onChange={(e) => setF({ ...f, endings: e.target.value })} />
        </label>
      )}
      {dirty && <button onClick={save}>保存为新版本</button>}
      {node.triggers.length > 0 && <p className="small">触发：{node.triggers.join('；')}</p>}
      <h3>线索（{clues.length}）</h3>
      {clues.map((c) => (
        <ClueEditor key={c.id} doc={doc} clue={c} commit={commit} onSel={onSel} />
      ))}
      <AddClue doc={doc} nodeId={nodeId} commit={commit} />
      <h3>指向这里的线索（{inbound.length}）</h3>
      <ul className="plain">
        {inbound.map((c) => (
          <li key={c.id}>
            <button className="link" onClick={() => onSel(c.node)}>{name(doc, c.node)}</button> 里的「{c.title}」
          </li>
        ))}
        {!inbound.length && <li className="muted">无（开场 / 主动 / 嵌套节点可以没有）</li>}
      </ul>
    </div>
  )
}

function ClueEditor({ doc, clue, commit, onSel }: { doc: ScenarioDoc; clue: ScenarioDoc['clues'][number]; commit: (ops: unknown[], m: string) => Promise<boolean>; onSel: (id: string) => void }) {
  const [edit, setEdit] = useState(false)
  const [f, setF] = useState({ title: clue.title, reveal: clue.reveal.join('；'), leads: clue.leads.join(', '), player_text: clue.player_text })
  return (
    <div className="clue">
      <div className="row">
        <strong className="grow">{clue.title}</strong>
        <button className="small" onClick={() => setEdit(!edit)}>{edit ? '收起' : '编辑'}</button>
      </div>
      {!edit ? (
        <div className="small">
          {clue.leads.length > 0 && (
            <div>
              指向：{clue.leads.map((t) => (
                <button key={t} className="link" onClick={() => onSel(t)}>{name(doc, t)}</button>
              ))}
            </div>
          )}
          {clue.supports.length > 0 && <div>支持：{clue.supports.map((t) => name(doc, t)).join('、')}</div>}
          {clue.refutes.length > 0 && <div>否定：{clue.refutes.map((t) => name(doc, t)).join('、')}</div>}
          <div className="muted">获取：{clue.reveal.join('；') || '（未写）'}</div>
          {clue.player_text && <blockquote>{clue.player_text}</blockquote>}
        </div>
      ) : (
        <div className="form">
          <input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} aria-label="线索标题" />
          <input value={f.reveal} onChange={(e) => setF({ ...f, reveal: e.target.value })} placeholder="获取方式，用；分隔" aria-label="获取方式" />
          <input value={f.leads} onChange={(e) => setF({ ...f, leads: e.target.value })} placeholder="指向的节点 id，逗号分隔" aria-label="指向" />
          <textarea rows={2} value={f.player_text} onChange={(e) => setF({ ...f, player_text: e.target.value })} aria-label="玩家文本" />
          <div className="row">
            <button onClick={async () => (await commit([{ op: 'editClue', id: clue.id, patch: { title: f.title, reveal: splitList(f.reveal), leads: splitIds(f.leads), player_text: f.player_text } }], `编辑线索「${f.title}」`)) && setEdit(false)}>保存</button>
            <button className="danger" onClick={() => commit([{ op: 'removeClue', id: clue.id }], `删除线索「${clue.title}」`)}>删除</button>
          </div>
        </div>
      )}
    </div>
  )
}

function AddClue({ doc, nodeId, commit }: { doc: ScenarioDoc; nodeId: string; commit: (ops: unknown[], m: string) => Promise<boolean> }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ id: '', title: '', lead: '', reveal: '自动' })
  if (!open) return <button className="small" onClick={() => setOpen(true)}>+ 添加线索</button>
  return (
    <div className="form clue">
      <input placeholder="id（小写字母、数字、-）" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value })} />
      <input placeholder="标题" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <select value={f.lead} onChange={(e) => setF({ ...f, lead: e.target.value })} aria-label="指向">
        <option value="">指向哪个节点…</option>
        {doc.nodes.filter((n) => n.id !== nodeId).map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
      </select>
      <input placeholder="获取方式，例如 侦查 / 困难；询问管理员" value={f.reveal} onChange={(e) => setF({ ...f, reveal: e.target.value })} />
      <div className="row">
        <button onClick={async () => (await commit([{ op: 'addClue', clue: { id: f.id, node: nodeId, title: f.title, leads: f.lead ? [f.lead] : [], reveal: splitList(f.reveal) } }], `添加线索「${f.title}」`)) && setOpen(false)}>添加</button>
        <button className="ghost" onClick={() => setOpen(false)}>取消</button>
      </div>
    </div>
  )
}

function AddNode({ doc, commit, onAdded }: { doc: ScenarioDoc; commit: (ops: unknown[], m: string) => Promise<boolean>; onAdded: (id: string) => void }) {
  const [open, setOpen] = useState(false)
  const [f, setF] = useState({ id: '', title: '', type: 'location', from: '' })
  if (!open) return <button className="small" onClick={() => setOpen(true)}>+ 添加节点</button>
  const submit = async () => {
    const ops: unknown[] = [{ op: 'addNode', node: { id: f.id, title: f.title, type: f.type } }]
    // 新节点必须有路可达：顺手在来源节点里加一条指向它的线索
    if (f.from) ops.push({ op: 'addClue', clue: { id: `${f.id}-lead`, node: f.from, title: `通往${f.title}`, leads: [f.id], reveal: ['自动'] } })
    if (await commit(ops, `添加节点「${f.title}」`)) {
      setOpen(false)
      onAdded(f.id)
    }
  }
  return (
    <div className="form clue">
      <input placeholder="id" value={f.id} onChange={(e) => setF({ ...f, id: e.target.value })} />
      <input placeholder="标题" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <select value={f.type} onChange={(e) => setF({ ...f, type: e.target.value })} aria-label="类型">
        {['location', 'person', 'organization', 'event', 'activity'].map((t) => <option key={t}>{t}</option>)}
      </select>
      <select value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} aria-label="从哪里来">
        <option value="">从哪个节点得到指向它的线索…</option>
        {doc.nodes.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
      </select>
      <div className="row">
        <button onClick={submit}>添加</button>
        <button className="ghost" onClick={() => setOpen(false)}>取消</button>
      </div>
    </div>
  )
}

function Assistant({ workId, chat, proposals, head, reload, setToast, initial }: { workId: string; chat: ChatMsg[]; proposals: Proposal[]; head: number; reload: () => Promise<void>; setToast: (s: string) => void; initial: string }) {
  const [msg, setMsg] = useState(initial)
  const [busy, setBusy] = useState(false)
  const chatRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    chatRef.current?.scrollTo(0, chatRef.current.scrollHeight)
  }, [chat.length, proposals])
  const byId = useMemo(() => new Map(proposals.map((p) => [p.id, p])), [proposals])
  const send = async (text: string) => {
    if (!text.trim()) return
    setBusy(true)
    try {
      await api('POST', `/api/works/${workId}/chat`, { message: text })
      setMsg('')
    } catch (e) {
      setToast(String(e))
    } finally {
      setBusy(false)
      await reload()
    }
  }
  const act = async (p: Proposal, action: 'accept' | 'reject') => {
    try {
      const r = await api('POST', `/api/proposals/${p.id}/${action}`)
      setToast(action === 'accept' ? `已接受，生成 v${r.version}` : '已拒绝')
    } catch (e) {
      setToast(e instanceof ApiError && e.status === 409 ? `作品已更新到 v${e.body.headVersion}，这个提案基于旧版本，已标记为过期` : String(e))
    }
    await reload()
  }
  /** 过期提案：把当初的请求重新发给 AI，让它基于最新版本重提 */
  const retry = (p: Proposal) => {
    const idx = chat.findIndex((m) => m.proposal_id === p.id)
    const ask = [...chat.slice(0, idx)].reverse().find((m) => m.role === 'user')?.content ?? p.rationale
    void send(`（基于最新版本 v${head} 重新提交）${ask}`)
  }
  return (
    <div className="assistant">
      <h2>AI 助手</h2>
      <p className="muted small">助手只能读作品、读试玩记录、提交修改提案；接受后才会生成新版本。</p>
      <div className="chat" ref={chatRef}>
        {chat.map((m) => (
          <div key={m.id} className={`msg ${m.role}`}>
            <div className="bubble">{m.content}</div>
            {m.proposal_id && byId.get(m.proposal_id) && <ProposalCard p={byId.get(m.proposal_id)!} onAct={act} onRetry={retry} />}
          </div>
        ))}
        {busy && <div className="msg assistant"><div className="bubble muted">思考中…</div></div>}
      </div>
      <form className="row" onSubmit={(e) => (e.preventDefault(), send(msg))}>
        <textarea className="grow" rows={2} value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="例如：加一个分支：调查员可以贿赂灯塔看守拿到钥匙" aria-label="给 AI 助手的消息" />
        <button type="submit" disabled={busy}>发送</button>
      </form>
      <div className="row wrap small">
        <button className="ghost small" onClick={() => setMsg('加一个分支：调查员可以贿赂灯塔看守拿到钥匙')}>示例：贿赂看守</button>
        <button className="ghost small" onClick={() => setMsg('根据最近的试玩记录，看看玩家卡在哪里，提修改建议')}>示例：根据试玩记录</button>
      </div>
    </div>
  )
}

const STATUS: Record<Proposal['status'], string> = { pending: '待审', accepted: '已接受', rejected: '已拒绝', stale: '已过期' }
const COL: Record<string, string> = { meta: '作品', nodes: '节点', clues: '线索', revelations: '揭示', world: '世界', timeline: '时间线' }

function ProposalCard({ p, onAct, onRetry }: { p: Proposal; onAct: (p: Proposal, a: 'accept' | 'reject') => void; onRetry: (p: Proposal) => void }) {
  const ev = p.evaluation
  return (
    <div className={`proposal ${p.status}`} data-testid="proposal">
      <div className="row">
        <strong className="grow">修改提案 · 基于 v{p.base_version}</strong>
        <span className={`badge ${p.status}`}>{STATUS[p.status]}{p.result_version ? ` → v${p.result_version}` : ''}</span>
      </div>
      <p className="small">{p.rationale}</p>
      <DiffView diff={ev.diff} />
      <div className="small">
        {ev.introduced.length ? (
          <div className="warn-text">新增提醒：{ev.introduced.map((d) => d.message).join('；')}</div>
        ) : (
          <div className="ok-text">✓ 校验通过：没有引入结构问题或 R1–R8 提醒</div>
        )}
        {ev.resolved.length > 0 && <div className="ok-text">消除提醒：{ev.resolved.map((d) => d.message).join('；')}</div>}
      </div>
      <details className="small">
        <summary>{p.ops.length} 个操作（JSON）</summary>
        <pre>{JSON.stringify(p.ops, null, 1)}</pre>
      </details>
      {p.status === 'pending' && (
        <div className="row">
          <button onClick={() => onAct(p, 'accept')}>接受，生成新版本</button>
          <button className="ghost" onClick={() => onAct(p, 'reject')}>拒绝</button>
        </div>
      )}
      {p.status === 'stale' && <button onClick={() => onRetry(p)}>让 AI 基于最新版本重提</button>}
    </div>
  )
}

const show = (v: unknown) => (v === null || v === undefined || v === '' ? '∅' : typeof v === 'string' ? v : JSON.stringify(v))
const EMPTY = (v: unknown) => v === null || v === false || v === '' || (Array.isArray(v) && !v.length)

export function DiffView({ diff }: { diff: DiffEntry[] }) {
  if (!diff.length) return <p className="muted small">无变化</p>
  return (
    <ul className="diff">
      {diff.map((d) => (
        <li key={`${d.collection}/${d.id}`} className={d.change}>
          <div>
            <span className="sign">{d.change === 'added' ? '+' : d.change === 'removed' ? '−' : '~'}</span> {COL[d.collection]}「{d.title}」 <code className="muted">{d.id}</code>
          </div>
          <ul>
            {d.fields
              .filter((f) => !(d.change === 'added' && (EMPTY(f.after) || ['id', 'title'].includes(f.field))))
              .map((f) => (
                <li key={f.field}>
                  <code>{f.field}</code>: {d.change === 'modified' && <del>{show(f.before)}</del>} <ins>{show(f.after)}</ins>
                </li>
              ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}

function Versions({ workId, versions, saves }: { workId: string; versions: VersionMeta[]; saves: SaveMeta[] }) {
  const [open, setOpen] = useState<number | null>(null)
  const [detail, setDetail] = useState<{ diff: DiffEntry[]; ops: unknown[] | null } | null>(null)
  useEffect(() => {
    if (open !== null) void api('GET', `/api/works/${workId}/versions/${open}`).then(setDetail)
  }, [open, workId])
  return (
    <div>
      <h2>版本历史</h2>
      <p className="muted small">每次修改生成新版本，旧版本不可变；试玩存档绑定到具体版本。</p>
      <ul className="plain versions">
        {versions.map((v) => (
          <li key={v.version}>
            <button className="link" onClick={() => setOpen(open === v.version ? null : v.version)}>
              v{v.version}
            </button>{' '}
            <span className={`badge ${v.author}`}>{v.author === 'ai' ? 'AI' : v.author === 'user' ? '手动' : '初始'}</span> {v.message}
            <div className="muted small">{new Date(v.created_at).toLocaleString()} · 试玩 {saves.filter((s) => s.version === v.version).length} 次</div>
            {open === v.version && detail && <DiffView diff={detail.diff} />}
          </li>
        ))}
      </ul>
      <h2>试玩记录</h2>
      <ul className="plain">
        {saves.map((s) => (
          <li key={s.id}>
            <a href={`#/play/${s.id}`}>v{s.version} · {s.turns} 回合 · {s.status === 'ended' ? '已结束' : '进行中'}</a>
          </li>
        ))}
        {!saves.length && <li className="muted">还没有试玩</li>}
      </ul>
    </div>
  )
}

function StartPlay({ workId, versions, head }: { workId: string; versions: VersionMeta[]; head: number }) {
  const [v, setV] = useState(head)
  const [seed, setSeed] = useState('')
  useEffect(() => {
    setV(head)
  }, [head])
  const start = async () => {
    const r = await api('POST', `/api/works/${workId}/saves`, { version: v, seed: seed || undefined })
    location.hash = `#/play/${r.id}`
  }
  return (
    <div className="row wrap start-play">
      <select value={v} onChange={(e) => setV(Number(e.target.value))} aria-label="试玩版本">
        {versions.map((x) => <option key={x.version} value={x.version}>v{x.version}{x.version === head ? '（最新）' : ''}</option>)}
      </select>
      <input className="seed" placeholder="骰子种子（可选）" value={seed} onChange={(e) => setSeed(e.target.value)} aria-label="骰子种子" />
      <button onClick={start}>▶ 开始试玩</button>
    </div>
  )
}
