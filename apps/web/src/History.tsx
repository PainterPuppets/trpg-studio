// 版本与会话：主线时间线（查看 / 还原为新版本）、会话列表、合并草稿到主线（字段级三路合并，冲突三选一）。
import { KIND_LABEL } from '@trpg/schema'
import { useCallback, useEffect, useState } from 'react'

import { type Conflict, type EntityDiff, get, post, type Resolution, type WorkInfo, type WorldDoc } from './api'
import { Header, navigate, useToast } from './shell'
import { FIELD_LABEL, TextDiff } from './TextDiff'

interface Preview {
  head: number
  base: number
  conflicts: Conflict[]
  diff: EntityDiff[]
}
const ck = (c: { kind: string; id: string; field: string }) => `${c.kind}/${c.id}/${c.field}`
const show = (v: unknown) => (v === null || v === undefined ? '（不存在）' : typeof v === 'string' ? v : JSON.stringify(v, null, 1))

export function History({ workId, mergeId, mode }: { workId: string; mergeId: string | null; mode: 'merge' | 'rebase' }) {
  const [info, setInfo] = useState<WorkInfo | null>(null)
  const [view, setView] = useState<{ v: number; diff: EntityDiff[] } | null>(null)
  const [pv, setPv] = useState<Preview | null>(null)
  const [res, setRes] = useState<Record<string, Resolution>>({})
  const [title, setTitle] = useState('')
  const toast = useToast()

  const load = useCallback(async () => {
    const w = await get<WorkInfo>(`/works/${workId}`)
    setInfo(w)
    setTitle((await get<{ doc: WorldDoc }>(`/works/${workId}/versions/${w.work.head}`)).doc.meta.title)
  }, [workId])
  useEffect(() => {
    load().catch(toast.show)
  }, [load])
  useEffect(() => {
    setRes({})
    if (mergeId) post<Preview>(`/sessions/${mergeId}/merge-preview`, { mode }).then(setPv).catch(toast.show)
    else setPv(null)
  }, [mergeId, mode])

  if (!info) return <div style={{ padding: 40 }} className="dim">加载中…</div>
  const session = info.sessions.find((s) => s.id === mergeId)

  const showVersion = async (v: number) => {
    const diff = v > 1 ? await get<EntityDiff[]>(`/works/${workId}/diff?from=${v - 1}&to=${v}`) : []
    setView({ v, diff })
  }
  const restore = async (v: number) => {
    try {
      await post(`/works/${workId}/restore`, { version: v })
      await load()
    } catch (e) {
      toast.show(e)
    }
  }
  const doMerge = async () => {
    try {
      if (mode === 'rebase') {
        await post(`/sessions/${mergeId}/rebase`, { resolutions: res })
        navigate(`/w/${workId}/s/${mergeId}`)
      } else {
        const { version } = await post<{ version: number }>(`/sessions/${mergeId}/merge`, { resolutions: res })
        await load()
        setPv(null)
        navigate(`/w/${workId}/history`)
        await showVersion(version)
      }
    } catch (e) {
      toast.show(e)
    }
  }
  const discard = async (sid: string) => {
    await post(`/sessions/${sid}/discard`)
    await load()
    if (sid === mergeId) navigate(`/w/${workId}/history`)
  }
  // rebase 时方向相反：「我们」= 草稿，「他们」= 主线
  const oursLabel = mode === 'rebase' ? '草稿' : `主线 v${pv?.head}`
  const theirsLabel = mode === 'rebase' ? `主线 v${pv?.head}` : `草稿「${session?.title}」`

  return (
    <>
      <Header title={title} info={info} right={<button className="btn" type="button" onClick={() => navigate(`/w/${workId}`)}>回到编辑器</button>} />
      <div className="history">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <section className="panel" style={{ padding: 14 }}>
            <div className="row" style={{ marginBottom: 6 }}>
              <span className="label">会话</span>
            </div>
            {info.sessions.length === 0 && <span className="mute" style={{ fontSize: 13 }}>还没有会话。在编辑器右侧给 Agent 发消息会自动开一个。</span>}
            {info.sessions.map((s) => (
              <div key={s.id} className="tl" style={{ alignItems: 'center' }}>
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <a href={`#/w/${workId}/s/${s.id}`}>{s.title}</a>
                  <span className="mute" style={{ fontSize: 12 }}>
                    {s.status === 'open' ? `草稿 · 基于 v${s.base_version}${s.behind ? ` · 落后 ${s.behind} 版` : ''}` : s.status === 'merged' ? `已合并为 v${s.merged_version}` : '已放弃'}
                  </span>
                </div>
                {s.status === 'open' && (
                  <>
                    <button className="btn sm" type="button" onClick={() => navigate(`/w/${workId}/history?merge=${s.id}`)}>
                      合并…
                    </button>
                    <button className="btn sm ghost" type="button" onClick={() => discard(s.id)}>
                      放弃
                    </button>
                  </>
                )}
              </div>
            ))}
          </section>
          <section className="panel" style={{ padding: 14 }}>
            <span className="label">主线版本</span>
            <div className="timeline">
              {info.versions.map((v) => (
                <div key={v.version} className="tl">
                  <span className="v">v{v.version}</span>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>{v.message}</span>
                    <span className="mute" style={{ fontSize: 12 }}>
                      {v.author} · {new Date(v.created_at).toLocaleString()}
                    </span>
                  </div>
                  <button className="btn sm ghost" type="button" onClick={() => showVersion(v.version)}>
                    查看
                  </button>
                  {v.version !== info.work.head && (
                    <button className="btn sm ghost" type="button" onClick={() => restore(v.version)}>
                      还原为新版本
                    </button>
                  )}
                </div>
              ))}
            </div>
          </section>
          {info.saves.length > 0 && (
            <section className="panel" style={{ padding: 14 }}>
              <span className="label">试玩存档</span>
              {info.saves.map((s) => (
                <div key={s.id} className="tl">
                  <a href={`#/play/${s.id}`} style={{ flex: 1 }}>
                    {s.label}
                  </a>
                  <span className="mute" style={{ fontSize: 12 }}>
                    {new Date(s.updated_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {pv && session && (
            <section className="panel" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="merge">
              <h2>{mode === 'rebase' ? `把主线 v${pv.head} 的改动合进草稿「${session.title}」` : `合并「${session.title}」到主线`}</h2>
              <span className="dim" style={{ fontSize: 13 }}>
                草稿基于 v{pv.base}，主线现在是 v{pv.head}。不同字段的改动会自动合并；同一字段两边都改了的，请选一边。
              </span>
              {pv.conflicts.map((c) => {
                const k = ck(c)
                const pick = res[k] ?? 'ours'
                return (
                  <div key={k} className="field">
                    <span className="label">
                      冲突 · {KIND_LABEL[c.kind]}「{c.name}」· {FIELD_LABEL[c.field] ?? c.field}
                    </span>
                    <div className="conflict" role="radiogroup">
                      <button className="opt" type="button" disabled aria-checked="false">
                        <span className="label">共同起点 v{pv.base}</span>
                        {'\n'}
                        {show(c.base)}
                      </button>
                      <button className="opt" type="button" role="radio" aria-checked={pick === 'ours'} onClick={() => setRes({ ...res, [k]: 'ours' })}>
                        <span className="label">{oursLabel}</span>
                        {'\n'}
                        {show(c.ours)}
                      </button>
                      <button className="opt" type="button" role="radio" aria-checked={pick === 'theirs'} onClick={() => setRes({ ...res, [k]: 'theirs' })}>
                        <span className="label">{theirsLabel}</span>
                        {'\n'}
                        {show(c.theirs)}
                      </button>
                    </div>
                  </div>
                )
              })}
              {mode === 'merge' && (
                <div className="field">
                  <span className="label">合并后相对主线的改动 · {pv.diff.length} 个实体</span>
                  <DiffList diff={pv.diff} />
                </div>
              )}
              <div className="row">
                <button className="btn primary" type="button" onClick={doMerge} disabled={mode === 'merge' && !pv.diff.length}>
                  {mode === 'rebase' ? '更新草稿' : `合并为 v${pv.head + 1}`}
                </button>
                <button className="btn ghost" type="button" onClick={() => navigate(`/w/${workId}/s/${session.id}`)}>
                  回到草稿
                </button>
              </div>
            </section>
          )}
          {view && (
            <section className="panel" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2>v{view.v} 相对 v{view.v - 1} 的改动</h2>
              {view.v === 1 ? <span className="dim">初始版本</span> : <DiffList diff={view.diff} />}
            </section>
          )}
          {!pv && !view && <div className="dim" style={{ padding: 20 }}>选择左侧的版本查看改动，或选一个会话合并到主线。</div>}
        </div>
      </div>
      {toast.node}
    </>
  )
}

function DiffList({ diff }: { diff: EntityDiff[] }) {
  if (!diff.length) return <span className="mute">没有改动</span>
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {diff.map((d) => (
        <div key={`${d.kind}/${d.id}`} className="cs">
          <div className="cs-h">
            <span className="chip">{{ added: '新增', removed: '删除', changed: '修改' }[d.type]}</span>
            <span className="dim">{KIND_LABEL[d.kind]}</span>
            <strong style={{ fontWeight: 500 }}>{d.name}</strong>
          </div>
          {d.type === 'changed' &&
            d.fields.map((f) => (
              <div className="cs-item" key={f.field}>
                <span className="mute" style={{ fontSize: 12 }}>
                  {FIELD_LABEL[f.field] ?? f.field}
                </span>
                <TextDiff before={f.before} after={f.after} />
              </div>
            ))}
        </div>
      ))}
    </div>
  )
}
