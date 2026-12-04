// 编辑器：左侧实体导航，中间地图 + 表单，右侧 Agent。
// 手改和接受的 AI 提案都先进这个剧本的工作区（后台草稿，刷新不丢）；点「保存」才生成新版本，「开始」玩的是最后保存的版本。
import { kindLabel, sp as spaced, termsOf } from '@trpg/schema'
import { useCallback, useEffect, useRef, useState } from 'react'

import { AgentPanel } from './AgentPanel'
import { FilesDialog } from './Files'
import { type Change, type Changeset, type Conflict, get, post, type Resolution, type SessionPayload, type WorkInfo, type WorldDoc } from './api'
import { EntityForm } from './EntityForm'
import { Header, navigate, StartPlay, useToast } from './shell'
import { NewAsset } from './stage/PageForms'

type Kind = 'locations' | 'npcs' | 'items' | 'quests' | 'lore' | 'investigators' | 'vars' | 'scripts' | 'pages' | 'actions' | 'triggers' | 'assets'
type Sel = { kind: Kind | 'meta'; id: string }
const GROUPS: { label: string; kinds: (Kind | 'meta')[] }[] = [
  { label: '剧本', kinds: ['meta'] },
  { label: '页面', kinds: ['pages', 'actions', 'triggers', 'assets'] },
  { label: '世界', kinds: ['locations', 'npcs', 'items'] },
  { label: '流程', kinds: ['quests', 'lore'] },
  { label: '角色', kinds: ['investigators'] },
  { label: '规则', kinds: ['vars', 'scripts'] },
]

export function Editor({ workId }: { workId: string }) {
  const [info, setInfo] = useState<WorkInfo | null>(null)
  /** 这个剧本的工作区（后台常开的草稿会话）：手改和接受的提案都先进它，点「保存」才生成新版本 */
  const [sid, setSid] = useState<string | null>(null)
  const [sp, setSp] = useState<SessionPayload | null>(null)
  const [sel, setSel] = useState<Sel>({ kind: 'meta', id: 'meta' })
  const [open, setOpen] = useState<Record<string, boolean>>({ locations: true, npcs: true, pages: true, actions: true, assets: true })
  const [ctx, setCtx] = useState<string | null>(null)
  const [playOpen, setPlayOpen] = useState(false)
  const [mapOn, setMapOn] = useState(true)
  const [filesOpen, setFilesOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [askRevert, setAskRevert] = useState(false)
  const [conflicts, setConflicts] = useState<Conflict[] | null>(null)
  /** 当前表单里还没「应用」的改动：顶栏「保存」会先应用它们 */
  const flushForm = useRef<(() => Promise<boolean>) | null>(null)
  const [formDirty, setFormDirty] = useState(0)
  const toast = useToast()
  /** Agent 流式回来的数据比并发中的 load() 新：用序号丢掉过时的 load 结果 */
  const seq = useRef(0)
  /**
   * 右侧正在看的那段 Agent 对话；null = 新对话。记在浏览器里，下次打开接着看。
   * 所有返回 payload 的请求都带 ?thread=，免得别的对话的消息混进来。
   */
  const threadKey = `agent.thread.${workId}`
  const [tid, setTidRaw] = useState<string | null>(null)
  const tidRef = useRef<string | null>(null)
  const setTid = (t: string | null) => {
    tidRef.current = t
    setTidRaw(t)
    if (t) localStorage.setItem(threadKey, t)
    else localStorage.removeItem(threadKey)
  }
  const tq = () => `?thread=${tidRef.current ?? 'new'}`

  const load = useCallback(async () => {
    const my = ++seq.current
    const w = await get<WorkInfo>(`/works/${workId}`)
    setInfo(w)
    // 每次都问一遍：没有未保存修改时，工作区会跟上别处（还原、导入）生成的新版本
    const id = (await get<{ id: string }>(`/works/${workId}/workspace`)).id
    if (id !== sid) setSid(id)
    // 第一次打开：接着上次那段对话；没有记录就用最近的一段
    if (my === 1) {
      const last = localStorage.getItem(threadKey) ?? (await get<{ id: string }[]>(`/sessions/${id}/threads`))[0]?.id ?? null
      tidRef.current = last
      setTidRaw(last)
    }
    let p: SessionPayload
    try {
      p = await get<SessionPayload>(`/sessions/${id}${tq()}`)
    } catch {
      // 记着的对话被删了：回到新对话
      setTid(null)
      p = await get<SessionPayload>(`/sessions/${id}${tq()}`)
    }
    if (my === seq.current) setSp(p)
  }, [workId, sid])
  /** 切换对话：只换消息，草稿和表单不动 */
  const switchThread = async (t: string | null) => {
    if (!sid) return
    setTid(t)
    // 新对话立刻清空，不等请求
    if (t === null) setSp((p) => (p ? { ...p, messages: [], thread: null } : p))
    const my = ++seq.current
    try {
      const p = await get<SessionPayload>(`/sessions/${sid}${tq()}`)
      if (my === seq.current) setSp(p)
    } catch (e) {
      toast.show(e)
    }
  }
  useEffect(() => {
    load().catch(toast.show)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workId])
  // 从试玩「把这里交给 Agent」带过来的上下文
  useEffect(() => {
    const c = sessionStorage.getItem('agentContext')
    if (c) {
      setCtx(c)
      sessionStorage.removeItem('agentContext')
    }
  }, [])

  if (!info || !sp || !sid) return <div style={{ padding: 40 }} className="dim">加载中…</div>
  const doc = sp.doc
  const issues = sp.issues
  const head = info.work.head
  const unsaved = sp.draftDiff.length + (formDirty ? 1 : 0)

  const save = async (changes: Change[], _message: string) => {
    try {
      setSp(await post<SessionPayload>(`/sessions/${sid}/edit${tq()}`, { changes }))
      if (changes[0].op === 'delete') setSel({ kind: 'meta', id: 'meta' })
      return true
    } catch (e) {
      toast.show(e)
      return false
    }
  }
  /** 表单里还没「应用」的改动先应用；失败（校验不过）就返回 false，调用方停下 */
  const flush = async () => (flushForm.current ? flushForm.current() : true)
  /** 保存：草稿 → 新版本。剧本在别处被改过且同一字段冲突时，先让作者选 */
  const commit = async (resolutions: Record<string, Resolution> = {}) => {
    setSaving(true)
    try {
      if (!(await flush())) return
      const r = await fetch(`/api/sessions/${sid}/save${tq()}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resolutions }) })
      const j = await r.json()
      if (r.status === 409 && j.detail?.conflicts) return setConflicts(j.detail.conflicts)
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
      setConflicts(null)
      seq.current++
      setSp(j.payload)
      setInfo(await get<WorkInfo>(`/works/${workId}`))
      toast.show(`已保存为 v${j.version}`)
    } catch (e) {
      toast.show(e)
    } finally {
      setSaving(false)
    }
  }
  const revert = async () => {
    setAskRevert(false)
    try {
      setSp(await post<SessionPayload>(`/sessions/${sid}/revert${tq()}`))
    } catch (e) {
      toast.show(e)
    }
  }
  const create = async (kind: Kind) => {
    // 素材要先有图：打开「新素材」（上传或生成）
    if (kind === 'assets') return setSel({ kind, id: '__new' })
    const list = doc[kind] as { id: string }[]
    let n = list.length + 1
    const prefix = { locations: 'place', npcs: 'npc', items: 'item', quests: 'quest', lore: 'lore', investigators: 'inv', vars: 'var', scripts: 'tool', pages: 'page', actions: 'action', triggers: 'trigger', assets: 'asset' }[kind]
    while (JSON.stringify(doc).includes(`"${prefix}-${n}"`)) n++
    const id = `${prefix}-${n}`
    const entity: Record<string, unknown> =
      kind === 'lore' ? { id, title: '新条目' } : kind === 'locations' ? { id, name: '新地点', map: { x: 120, y: 80 } } : kind === 'investigators' ? { id, name: `新${termsOf(doc.meta).character}`, values: {} } : kind === 'scripts' ? { id: id.replace(/-/g, '_'), name: '新工具', kind: 'tool', description: '什么时候用这个工具', params: { reason: { type: 'string', description: spaced(`为什么（只给${termsOf(doc.meta).host}记录）`) } }, code: "const p = player()\nreturn `${p.name}：……`" } : kind === 'vars' ? { id: id.replace(/-/g, '_'), name: '新变量', scope: 'character', type: 'number', initial: 0 } : kind === 'pages' ? { id, name: '新页面', kind: 'scene', html: '<div style="padding:24px">\n  <button data-el="btn">一个按钮</button>\n</div>' } : kind === 'actions' ? { id, name: '新动作', effects: [] } : kind === 'triggers' ? { id, name: '新触发器', effects: [] } : { id, name: `新${kindLabel(kind, doc.meta)}` }
    await save([{ op: 'upsert', kind, entity }], `新建${kindLabel(kind, doc.meta)}`)
    setSel({ kind, id: String(entity.id) })
  }
  const onPayload = (p: SessionPayload) => {
    // 后台跑完的另一段对话的结果：不覆盖正在看的这段
    if (p.session.id !== sid || (p.thread?.id ?? null) !== tidRef.current) return
    seq.current++
    setSp(p)
  }
  const decide = async (cs: Changeset, accept: number[]) => {
    try {
      setSp(await post<SessionPayload>(`/changesets/${cs.id}/decide${tq()}`, { accept, session: sid }))
    } catch (e) {
      toast.show(e)
    }
  }
  const undo = async (cs: Changeset) => {
    try {
      setSp(await post<SessionPayload>(`/changesets/${cs.id}/undo${tq()}`, { session: sid }))
    } catch (e) {
      toast.show(e)
    }
  }
  const select = (kind: string, id: string) => setSel({ kind: kind as Kind, id })
  const errCount = issues.filter((i) => i.level === 'error').length
  const warnFor = (id: string) => issues.some((i) => i.ref?.id === id)
  const changedIds = new Set(sp.draftDiff.map((d) => d.id))

  return (
    <>
      <Header
        title={doc.meta.title}
        info={info}
        center={
          <span className={`chip ${unsaved ? 'gold' : ''}`} data-testid="save-state">
            {unsaved ? `● ${unsaved} 处修改未保存` : `已保存 · v${head}`}
          </span>
        }
        right={
          <>
            <button className="btn ghost" type="button" onClick={() => navigate('/')}>
              ← 剧本列表
            </button>
            <button className="btn" type="button" onClick={() => navigate(`/w/${workId}/history`)}>
              历史版本
            </button>
            <button className="btn" type="button" onClick={() => setFilesOpen(true)}>
              导入导出
            </button>
            {unsaved > 0 &&
              (askRevert ? (
                <button className="btn danger" type="button" onClick={revert} onBlur={() => setAskRevert(false)} autoFocus>
                  确认放弃 {unsaved} 处修改
                </button>
              ) : (
                <button className="btn" type="button" onClick={() => setAskRevert(true)}>
                  放弃修改
                </button>
              ))}
            <button className="btn" type="button" onClick={async () => (await flush()) && setPlayOpen(true)} title={unsaved ? '试玩当前编辑中的内容（包括还没保存的修改）' : undefined}>
              ▶ 试玩{unsaved ? '（含未保存）' : ''}
            </button>
            <button className="btn primary" type="button" disabled={!unsaved || saving || errCount > 0} onClick={() => commit()} title={errCount ? '先修正错误再保存' : undefined}>
              {saving ? '保存中…' : '保存'}
            </button>
          </>
        }
      />
      <div className="editor">
        <nav className="nav" aria-label="实体">
          {GROUPS.map((g) => (
            <div className="group" key={g.label}>
              <span className="label" style={{ padding: '0 6px 4px' }}>
                {g.label === '角色' ? termsOf(doc.meta).character : g.label}
              </span>
              {g.kinds.map((k) =>
                k === 'meta' ? (
                  <button key={k} className={`item ${sel.kind === 'meta' ? 'on' : ''}`} type="button" onClick={() => setSel({ kind: 'meta', id: 'meta' })}>
                    {changedIds.has('meta') && <span className="dot" title="有未保存的修改" />}剧本总览
                  </button>
                ) : (
                  <div key={k} className="group">
                    <div className="group-h">
                      <button className="item" type="button" style={{ padding: '4px 0', color: 'var(--dim)' }} onClick={() => setOpen({ ...open, [k]: !open[k] })} aria-expanded={!!open[k]}>
                        {open[k] ? '▾' : '▸'} {kindLabel(k, doc.meta)} <span className="mute">{(doc[k] as unknown[]).length}</span>
                      </button>
                      <button className="btn sm ghost" type="button" onClick={() => create(k)} aria-label={`新建${kindLabel(k, doc.meta)}`}>
                        ＋
                      </button>
                    </div>
                    {open[k] &&
                      (doc[k] as { id: string; name?: string; title?: string }[]).map((e) => (
                        <button key={e.id} className={`item ${sel.id === e.id ? 'on' : ''}`} type="button" onClick={() => setSel({ kind: k, id: e.id })} style={{ paddingLeft: 18 }}>
                          {changedIds.has(e.id) && <span className="dot" title="有未保存的修改" />}
                          {e.name ?? e.title}
                          {warnFor(e.id) && <span className="badge">!</span>}
                        </button>
                      ))}
                  </div>
                ),
              )}
            </div>
          ))}
        </nav>

        <section className="center">
          {errCount > 0 && <div className="issues"><span className="error">✕ 有 {errCount} 个错误需要修正</span></div>}

          {sel.kind === 'locations' || (sel.kind === 'meta' && mapOn) ? (
            <div className="field">
              <div className="row">
                <span className="label">地图</span>
                <span className="spacer" />
                <button className="btn sm ghost" type="button" onClick={() => setMapOn(!mapOn)}>
                  {mapOn ? '收起' : '展开'}
                </button>
              </div>
              {mapOn && <MapView doc={doc} selected={sel.kind === 'locations' ? sel.id : null} onSelect={(id) => setSel({ kind: 'locations', id })} />}
            </div>
          ) : null}

          {sel.kind === 'assets' && sel.id === '__new' ? (
            <NewAsset sid={sid} onPayload={() => void load().catch(toast.show)} onError={toast.show} onCreated={(id) => setSel({ kind: 'assets', id })} />
          ) : (
            <EntityForm key={`${sel.kind}/${sel.id}`} doc={doc} kind={sel.kind} id={sel.id} issues={issues} readOnly={false} flushRef={flushForm} onDirty={setFormDirty} onSave={save} onAsk={setCtx} onSelect={(k, id) => setSel({ kind: k, id })} sid={sid} onPayload={() => void load().catch(toast.show)} onError={toast.show} />
          )}
        </section>

        <aside className="side">
          <AgentPanel
            workId={workId}
            sid={sid}
            payload={sp}
            threadId={tid}
            onThread={switchThread}
            onThreadCreated={(t) => {
              setTid(t.id)
              setSp((p) => (p ? { ...p, thread: t } : p))
            }}
            selected={sel.kind === 'meta' ? { kind: 'meta', id: 'meta' } : sel}
            context={ctx}
            onClearContext={() => setCtx(null)}
            onPayload={onPayload}
            onError={toast.show}
            onDecide={decide}
            onUndo={undo}
            onSelect={select}
          />
        </aside>
      </div>
      {filesOpen && <FilesDialog workId={workId} head={head} onClose={() => setFilesOpen(false)} onImported={() => load().catch(toast.show)} />}
      {conflicts && <ConflictDialog conflicts={conflicts} busy={saving} onCancel={() => setConflicts(null)} onResolve={(r) => commit(r)} />}
      {playOpen && <StartPlay doc={doc} workId={workId} source={unsaved ? { session: sid } : { version: head }} onClose={() => setPlayOpen(false)} />}
      {toast.node}
    </>
  )
}

function MapView({ doc, selected, onSelect }: { doc: WorldDoc; selected: string | null; onSelect: (id: string) => void }) {
  const S = 0.82
  const pos = (id: string) => {
    const l = doc.locations.find((x) => x.id === id)
    const i = doc.locations.findIndex((x) => x.id === id)
    return l?.map ? { x: l.map.x * S + 40, y: l.map.y * S + 10 } : { x: 80 + (i % 5) * 140, y: 60 + Math.floor(i / 5) * 90 }
  }
  const edges = new Map<string, [string, string]>()
  for (const l of doc.locations) for (const x of l.exits) edges.set([l.id, x.to].sort().join('|'), [l.id, x.to])
  return (
    <div className="map" style={{ height: 500 }} role="group" aria-label="地点地图">
      <svg width="100%" height="100%" aria-hidden="true">
        {[...edges.values()].map(([a, b]) => {
          const p = pos(a)
          const q = pos(b)
          const on = selected === a || selected === b
          return <line key={`${a}-${b}`} x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={on ? '#c9a45c' : '#2f4740'} strokeWidth={on ? 1.6 : 1.2} />
        })}
      </svg>
      {doc.locations.map((l) => {
        const p = pos(l.id)
        const npcs = doc.npcs.filter((n) => n.location === l.id)
        return (
          <button key={l.id} type="button" className={`node ${selected === l.id ? 'on' : ''} ${doc.meta.startLocation === l.id ? 'start' : ''}`} style={{ left: p.x, top: p.y }} onClick={() => onSelect(l.id)}>
            <span>{l.name}</span>
            {npcs.length > 0 && <span className="npcs">{npcs.map((n) => n.name.split('·')[0]).join('、')}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** 保存时发现剧本在别处（另一个标签页、导入）被改过，且同一字段两边都改了：逐条选留哪边 */
function ConflictDialog({ conflicts, busy, onCancel, onResolve }: { conflicts: Conflict[]; busy: boolean; onCancel: () => void; onResolve: (r: Record<string, Resolution>) => void }) {
  const key = (c: Conflict) => `${c.kind}/${c.id}/${c.field}`
  const [pick, setPick] = useState<Record<string, Resolution>>(Object.fromEntries(conflicts.map((c) => [key(c), 'theirs' as Resolution])))
  const show = (v: unknown) => (v === undefined ? '（删除）' : typeof v === 'string' ? v : JSON.stringify(v))
  return (
    <div className="modal-bg" onClick={onCancel}>
      <div className="modal panel" style={{ width: 'min(720px, 94vw)' }} role="dialog" aria-label="保存冲突" onClick={(e) => e.stopPropagation()}>
        <h2>剧本在别处被改过</h2>
        <p className="dim" style={{ margin: 0, fontSize: 13 }}>
          下面这些字段两边都改了，选一个保留。其他改动会自动合在一起。
        </p>
        {conflicts.map((c) => (
          <div key={key(c)} className="field" style={{ gap: 6 }}>
            <span className="label">
              {c.name} · {c.field === '*' ? '整个实体' : c.field}
            </span>
            {(['theirs', 'ours'] as const).map((side) => (
              <label key={side} className={`pick ${pick[key(c)] === side ? 'on' : ''}`}>
                <input type="radio" checked={pick[key(c)] === side} onChange={() => setPick({ ...pick, [key(c)]: side })} aria-label={`${c.name} ${side === 'theirs' ? '用我的修改' : '保留别处的版本'}`} />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong style={{ fontWeight: 500 }}>{side === 'theirs' ? '用我的修改' : '保留别处的版本'}</strong>
                  <span className="dim" style={{ fontSize: 12, whiteSpace: 'pre-wrap' }}>
                    {show(side === 'theirs' ? c.theirs : c.ours).slice(0, 300)}
                  </span>
                </span>
              </label>
            ))}
          </div>
        ))}
        <div className="row">
          <span className="spacer" />
          <button className="btn ghost" type="button" onClick={onCancel}>
            取消
          </button>
          <button className="btn primary" type="button" disabled={busy} onClick={() => onResolve(pick)}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}
