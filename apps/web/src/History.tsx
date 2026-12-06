// 历史版本：每次「保存」生成一个不可变版本。可以查看每版改了什么，或把旧版本还原为一个新版本。
import { KIND_LABEL } from '@trpg/schema'
import { useCallback, useEffect, useState } from 'react'

import { type EntityDiff, get, post, type WorkInfo, type WorldDoc } from './api'
import { Header, navigate, StartPlay, useToast } from './shell'
import { fieldLabel, TextDiff } from './TextDiff'

export function History({ workId }: { workId: string }) {
  const [info, setInfo] = useState<WorkInfo | null>(null)
  const [view, setView] = useState<{ v: number; diff: EntityDiff[] } | null>(null)
  const [title, setTitle] = useState('')
  /** 从某个历史版本开一局：旧版本一直能玩 */
  const [playing, setPlaying] = useState<{ v: number; doc: WorldDoc } | null>(null)
  const toast = useToast()

  const load = useCallback(async () => {
    const w = await get<WorkInfo>(`/works/${workId}`)
    setInfo(w)
    setTitle((await get<{ doc: WorldDoc }>(`/works/${workId}/versions/${w.work.head}`)).doc.meta.title)
  }, [workId])
  useEffect(() => {
    load().catch(toast.show)
  }, [load])
  if (!info) return <div style={{ padding: 40 }} className="dim">加载中…</div>

  const showVersion = async (v: number) => {
    const diff = v > 1 ? await get<EntityDiff[]>(`/works/${workId}/diff?from=${v - 1}&to=${v}`) : []
    setView({ v, diff })
  }
  const restore = async (v: number) => {
    try {
      const r = await post<{ version: number }>(`/works/${workId}/restore`, { version: v })
      await load()
      toast.show(`已把 v${v} 还原为 v${r.version}`)
    } catch (e) {
      toast.show(e)
    }
  }
  return (
    <>
      <Header title={title} info={info} right={<button className="btn" type="button" onClick={() => navigate(`/w/${workId}`)}>回到编辑器</button>} />
      <div className="history">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          <section className="panel" style={{ padding: 14 }}>
            <span className="label">历史版本</span>
            <div className="timeline">
              {info.versions.map((v) => (
                <div key={v.version} className="tl">
                  <span className="v">v{v.version}</span>
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span>{v.message}</span>
                    <span className="mute" style={{ fontSize: 12 }}>
                      {v.author} · {new Date(v.created_at).toLocaleString()}
                    </span>
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      <button className="btn sm ghost" type="button" onClick={() => showVersion(v.version)}>
                        查看
                      </button>
                      <button
                        className="btn sm"
                        type="button"
                        onClick={async () => {
                          try {
                            setPlaying({ v: v.version, doc: (await get<{ doc: WorldDoc }>(`/works/${workId}/versions/${v.version}`)).doc })
                          } catch (e) {
                            toast.show(e)
                          }
                        }}
                      >
                        ▶ 玩这一版
                      </button>
                      {v.version !== info.work.head && (
                        <button className="btn sm ghost" type="button" onClick={() => restore(v.version)}>
                          还原为新版本
                        </button>
                      )}
                    </div>
                  </div>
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
                  {s.mode === 'play' && <span className="chip">首页开的局</span>}
                  <span className="mute" style={{ fontSize: 12 }}>
                    {new Date(s.updated_at).toLocaleString()}
                  </span>
                </div>
              ))}
            </section>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {view && (
            <section className="panel" style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
              <h2>v{view.v} 相对 v{view.v - 1} 的改动</h2>
              {view.v === 1 ? <span className="dim">初始版本</span> : <DiffList diff={view.diff} />}
            </section>
          )}
          {!view && <div className="dim" style={{ padding: 20 }}>选择左侧的版本查看这一版改了什么。还原会生成一个新版本，不会删掉之后的历史。</div>}
        </div>
      </div>
      {playing && <StartPlay doc={playing.doc} workId={workId} source={{ version: playing.v }} onClose={() => setPlaying(null)} />}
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
                  {fieldLabel(f.field, d.kind)}
                </span>
                <TextDiff before={f.before} after={f.after} />
              </div>
            ))}
        </div>
      ))}
    </div>
  )
}
