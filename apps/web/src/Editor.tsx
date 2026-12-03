// 编辑器：左侧实体导航，中间地图 + 表单，右侧 Agent。编辑目标可以是主线（每次保存生成版本）或某个会话的草稿。
import { KIND_LABEL } from '@trpg/schema'
import { useCallback, useEffect, useRef, useState } from 'react'

import { AgentPanel } from './AgentPanel'
import { FilesDialog } from './Files'
import { type Change, type Changeset, get, type Issue, post, type SessionPayload, type WorkInfo, type WorldDoc } from './api'
import { EntityForm } from './EntityForm'
import { Header, navigate, StartPlay, useToast } from './shell'

type Kind = 'locations' | 'npcs' | 'items' | 'quests' | 'lore' | 'investigators'
type Sel = { kind: Kind | 'meta'; id: string }
const GROUPS: { label: string; kinds: (Kind | 'meta')[] }[] = [
  { label: '模组', kinds: ['meta'] },
  { label: '世界', kinds: ['locations', 'npcs', 'items'] },
  { label: '流程', kinds: ['quests', 'lore'] },
  { label: '调查员', kinds: ['investigators'] },
]

export function Editor({ workId, sessionId }: { workId: string; sessionId: string | null }) {
  const [info, setInfo] = useState<WorkInfo | null>(null)
  const [mainDoc, setMainDoc] = useState<{ doc: WorldDoc; issues: Issue[] } | null>(null)
  const [sp, setSp] = useState<SessionPayload | null>(null)
  const [sel, setSel] = useState<Sel>({ kind: 'meta', id: 'meta' })
  const [open, setOpen] = useState<Record<string, boolean>>({ locations: true, npcs: true })
  const [ctx, setCtx] = useState<string | null>(null)
  const [playOpen, setPlayOpen] = useState(false)
  const [mapOn, setMapOn] = useState(true)
  const [filesOpen, setFilesOpen] = useState(false)
  const toast = useToast()
  /** Agent 流式回来的会话数据比并发中的 load() 新：用序号丢掉过时的 load 结果 */
  const seq = useRef(0)
  const sidRef = useRef(sessionId)
  sidRef.current = sessionId

  const load = useCallback(async () => {
    const my = ++seq.current
    const w = await get<WorkInfo>(`/works/${workId}`)
    setInfo(w)
    if (sessionId) {
      const p = await get<SessionPayload>(`/sessions/${sessionId}`)
      if (my === seq.current) setSp(p)
    }
    else {
      setSp(null)
      setMainDoc(await get<{ doc: WorldDoc; issues: Issue[] }>(`/works/${workId}/versions/${w.work.head}`))
    }
  }, [workId, sessionId])
  useEffect(() => {
    load().catch(toast.show)
  }, [load])
  // 从试玩「把这里交给 Agent」带过来的上下文
  useEffect(() => {
    const c = sessionStorage.getItem('agentContext')
    if (c) {
      setCtx(c)
      sessionStorage.removeItem('agentContext')
    }
  }, [])

  if (!info || (!sp && !mainDoc)) return <div style={{ padding: 40 }} className="dim">加载中…</div>
  const doc = sp ? sp.doc : mainDoc!.doc
  const issues = sp ? sp.issues : mainDoc!.issues
  const head = info.work.head
  const closed = sp && sp.session.status !== 'open'

  const save = async (changes: Change[], message: string) => {
    try {
      if (sp) setSp(await post<SessionPayload>(`/sessions/${sp.session.id}/edit`, { changes }))
      else {
        await post(`/works/${workId}/edit`, { base: head, changes, message })
        await load()
      }
      if (changes[0].op === 'delete') setSel({ kind: 'meta', id: 'meta' })
    } catch (e) {
      toast.show(e)
    }
  }
  const create = async (kind: Kind) => {
    const list = doc[kind] as { id: string }[]
    let n = list.length + 1
    const prefix = { locations: 'place', npcs: 'npc', items: 'item', quests: 'quest', lore: 'lore', investigators: 'inv' }[kind]
    while (JSON.stringify(doc).includes(`"${prefix}-${n}"`)) n++
    const id = `${prefix}-${n}`
    const entity: Record<string, unknown> =
      kind === 'lore' ? { id, title: '新条目' } : kind === 'locations' ? { id, name: '新地点', map: { x: 120, y: 80 } } : kind === 'investigators' ? { id, name: '新调查员', stats: { 幸运: 50 }, skills: {} } : { id, name: `新${KIND_LABEL[kind]}` }
    await save([{ op: 'upsert', kind, entity }], `新建${KIND_LABEL[kind]}`)
    setSel({ kind, id })
  }
  const ensureSession = async (title: string) => {
    const sid = (await post<{ id: string }>(`/works/${workId}/sessions`, { title })).id
    navigate(`/w/${workId}/s/${sid}`)
    return sid
  }
  const onPayload = (p: SessionPayload) => {
    // 跑的时候切到了别的会话或主线：结果已经入库，这里不再覆盖当前视图
    if (p.session.id !== sidRef.current) return
    seq.current++
    setSp(p)
    // 会话标题、落后版本数等在 info 里
    get<WorkInfo>(`/works/${workId}`).then(setInfo, () => {})
  }
  const decide = async (cs: Changeset, accept: number[]) => {
    try {
      setSp(await post<SessionPayload>(`/changesets/${cs.id}/decide`, { accept, session: sp!.session.id }))
    } catch (e) {
      toast.show(e)
    }
  }
  const select = (kind: string, id: string) => setSel({ kind: kind as Kind, id })
  const errCount = issues.filter((i) => i.level === 'error').length
  const warnFor = (id: string) => issues.some((i) => i.ref?.id === id)
  const changedIds = new Set(sp?.draftDiff.map((d) => d.id) ?? [])

  return (
    <>
      <Header
        title={doc.meta.title}
        info={info}
        sessionId={sessionId}
        onTarget={(sid) => navigate(sid ? `/w/${workId}/s/${sid}` : `/w/${workId}`)}
        right={
          <>
            <button className="btn" type="button" onClick={() => navigate(`/w/${workId}/history${sessionId ? `?merge=${sessionId}` : ''}`)}>
              版本与会话
            </button>
            <button className="btn" type="button" onClick={() => setFilesOpen(true)}>
              导入导出
            </button>
            <button className="btn primary" type="button" onClick={() => setPlayOpen(true)}>
              ▶ 试玩{sp ? '草稿' : ` v${head}`}
            </button>
          </>
        }
      />
      <div className="editor">
        <nav className="nav" aria-label="实体">
          {GROUPS.map((g) => (
            <div className="group" key={g.label}>
              <span className="label" style={{ padding: '0 6px 4px' }}>
                {g.label}
              </span>
              {g.kinds.map((k) =>
                k === 'meta' ? (
                  <button key={k} className={`item ${sel.kind === 'meta' ? 'on' : ''}`} type="button" onClick={() => setSel({ kind: 'meta', id: 'meta' })}>
                    {changedIds.has('meta') && <span className="dot" title="草稿里改过" />}模组总览
                  </button>
                ) : (
                  <div key={k} className="group">
                    <div className="group-h">
                      <button className="item" type="button" style={{ padding: '4px 0', color: 'var(--dim)' }} onClick={() => setOpen({ ...open, [k]: !open[k] })} aria-expanded={!!open[k]}>
                        {open[k] ? '▾' : '▸'} {KIND_LABEL[k]} <span className="mute">{(doc[k] as unknown[]).length}</span>
                      </button>
                      {!closed && (
                        <button className="btn sm ghost" type="button" onClick={() => create(k)} aria-label={`新建${KIND_LABEL[k]}`}>
                          ＋
                        </button>
                      )}
                    </div>
                    {open[k] &&
                      (doc[k] as { id: string; name?: string; title?: string }[]).map((e) => (
                        <button key={e.id} className={`item ${sel.id === e.id ? 'on' : ''}`} type="button" onClick={() => setSel({ kind: k, id: e.id })} style={{ paddingLeft: 18 }}>
                          {changedIds.has(e.id) && <span className="dot" title="草稿里改过" />}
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
          {sp && (
            <div className="draftbar" data-testid="draftbar">
              <span className="chip teal">会话「{sp.session.title}」</span>
              <span className="dim">
                {sp.session.status === 'merged' ? `已合并为 v${sp.session.merged_version}` : sp.session.status === 'discarded' ? '已放弃' : `草稿 · 基于 v${sp.session.base_version} · ${sp.draftDiff.length} 个实体有改动`}
              </span>
              {sp.session.behind > 0 && sp.session.status === 'open' && <span className="chip gold">落后主线 {sp.session.behind} 版</span>}
              <span className="spacer" />
              {sp.session.status === 'open' && sp.session.behind > 0 && (
                <button className="btn sm" type="button" onClick={() => navigate(`/w/${workId}/history?merge=${sp.session.id}&mode=rebase`)}>
                  更新草稿
                </button>
              )}
              {sp.session.status === 'open' && sp.draftDiff.length > 0 && (
                <button className="btn sm primary" type="button" onClick={() => navigate(`/w/${workId}/history?merge=${sp.session.id}`)}>
                  合并到主线…
                </button>
              )}
              <button className="btn sm ghost" type="button" onClick={() => navigate(`/w/${workId}`)}>
                回到主线
              </button>
            </div>
          )}
          {!sp && (
            <div className="row dim" style={{ fontSize: 13 }}>
              正在直接编辑主线 v{head}：每次保存都会生成一个新版本。想先试改再决定，可以在右侧和 Agent 开一个会话。
            </div>
          )}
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

          <EntityForm key={`${sel.kind}/${sel.id}/${sp?.session.id ?? 'main'}`} doc={doc} kind={sel.kind} id={sel.id} issues={issues} readOnly={!!closed} onSave={save} onAsk={setCtx} onSelect={(k, id) => setSel({ kind: k, id })} />
        </section>

        <aside className="side">
          <AgentPanel
            workId={workId}
            payload={sp && sp.session.id === sessionId ? sp : null}
            mainLabel={`主线 v${head}`}
            context={ctx}
            onClearContext={() => setCtx(null)}
            ensureSession={ensureSession}
            onPayload={onPayload}
            onError={toast.show}
            onNewSession={() => navigate(`/w/${workId}`)}
            onDecide={decide}
            onSelect={select}
          />
        </aside>
      </div>
      {filesOpen && <FilesDialog workId={workId} head={head} onClose={() => setFilesOpen(false)} onImported={() => load().catch(toast.show)} />}
      {playOpen && <StartPlay doc={doc} workId={workId} source={sp ? { session: sp.session.id } : { version: head }} onClose={() => setPlayOpen(false)} />}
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
