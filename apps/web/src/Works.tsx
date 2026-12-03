// 首页：剧本列表。每张卡片「编辑」进编辑器，「开始」用最后保存的版本开一局。
// 新建有三种起点：示例模组、空白剧本、用一句话让 AI 起草。AI 起草不是另一条写入路径：
// 先建空白剧本，再把设想发给编辑器里的 Agent；它的提案照常由作者接受，点「保存」才写进剧本。
import { useEffect, useState } from 'react'

import { type AttachmentInfo, get, post, type WorldDoc } from './api'
import { Header, navigate, NotConnected, StartPlay, useMode, useToast } from './shell'

interface WorkRow {
  id: string
  title: string
  head: number
  created_at: string
}
type Starter = 'demo' | 'blank' | 'ai'

/** 和 packages/agents/src/assistant.ts 的 DRAFT_PREFIX 一致：系统提示据此进入「从零起草」 */
const DRAFT_PREFIX = '（从零起草）'

export function Works() {
  const [works, setWorks] = useState<WorkRow[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [starting, setStarting] = useState<{ id: string; head: number; doc: WorldDoc } | null>(null)
  const toast = useToast()
  useEffect(() => {
    get<WorkRow[]>('/works').then(setWorks, toast.show)
  }, [])
  const start = async (w: WorkRow) => {
    try {
      const { doc } = await get<{ doc: WorldDoc }>(`/works/${w.id}/versions/${w.head}`)
      setStarting({ id: w.id, head: w.head, doc })
    } catch (e) {
      toast.show(e)
    }
  }

  return (
    <>
      <Header title="剧本" right={<button className="btn primary sm" type="button" onClick={() => setCreating(true)}>＋ 新建剧本</button>} />
      <main className="works">
        {!works && <p className="dim">加载中…</p>}
        {works?.length === 0 && <p className="dim">还没有剧本。</p>}
        <ul className="work-list" aria-label="剧本列表">
          {works?.map((w) => (
            <li key={w.id} className="work-card" aria-label={w.title}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: 1 }}>
                <strong>{w.title}</strong>
                <span className="dim">
                  v{w.head} · 创建于 {w.created_at.slice(0, 10)}
                </span>
              </div>
              <button className="btn" type="button" onClick={() => navigate(`/w/${w.id}`)}>
                编辑
              </button>
              <button className="btn primary" type="button" onClick={() => start(w)}>
                ▶ 开始
              </button>
            </li>
          ))}
        </ul>
      </main>
      {creating && <NewWork onClose={() => setCreating(false)} />}
      {starting && <StartPlay doc={starting.doc} workId={starting.id} source={{ version: starting.head }} onClose={() => setStarting(null)} />}
      {toast.node}
    </>
  )
}

function NewWork({ onClose }: { onClose: () => void }) {
  const [starter, setStarter] = useState<Starter>('demo')
  const [title, setTitle] = useState('')
  const [idea, setIdea] = useState('')
  /** 可选：附一份文档（设定、大纲、旧模组），AI 照着它起草 */
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const meta = useMode()
  const noAgent = !meta || !meta.connected.assistant
  const ok = starter !== 'ai' || ((idea.trim().length >= 4 || !!file) && !noAgent)

  const create = async () => {
    setBusy(true)
    setErr(null)
    try {
      if (starter !== 'ai') {
        const { id } = await post<{ id: string }>('/works', { starter, title: title.trim() || undefined })
        navigate(`/w/${id}`)
        return
      }
      const { id } = await post<{ id: string }>('/works', { starter: 'blank', title: title.trim() || 'AI 起草中' })
      const sid = (await get<{ id: string }>(`/works/${id}/workspace`)).id
      let attachments: AttachmentInfo[] = []
      if (file) {
        const fd = new FormData()
        fd.append('file', file)
        const r = await fetch(`/api/sessions/${sid}/attachments`, { method: 'POST', body: fd })
        const j = await r.json()
        if (!r.ok) throw new Error(`附件读取失败：${j.error ?? r.status}`)
        attachments = [j]
      }
      const text = idea.trim() || '按附件里的文档起草这个模组。'
      sessionStorage.setItem('agentAutoSend', JSON.stringify({ sid, text: `${DRAFT_PREFIX}${text}`, attachments }))
      navigate(`/w/${id}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const options: { id: Starter; label: string; hint: string }[] = [
    { id: 'demo', label: '示例模组「渡口夜灯」', hint: '原创的入门模组：7 个地点、5 个 NPC、两条任务。' },
    { id: 'blank', label: '空白剧本', hint: '只有一个起始地点和一名默认调查员，从头自己写。' },
    { id: 'ai', label: '用一句话让 AI 起草', hint: '新建空白剧本，把你的设想交给编辑器里的 Agent。它提出整份草稿，你审阅、试玩，满意了点「保存」。需要先连接模型。' },
  ]
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" style={{ width: 'min(620px, 94vw)' }} role="dialog" aria-label="新建剧本" onClick={(e) => e.stopPropagation()}>
        <h2>新建剧本</h2>
        <div role="radiogroup" aria-label="从哪里开始" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {options.map((o) => (
            <label key={o.id} className={`pick ${starter === o.id ? 'on' : ''}`}>
              <input type="radio" name="starter" checked={starter === o.id} onChange={() => setStarter(o.id)} aria-label={o.label} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <strong style={{ fontWeight: 500 }}>{o.label}</strong>
                <span className="dim" style={{ fontSize: 12 }}>
                  {o.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
        {starter !== 'demo' && (
          <label className="field">
            <span className="label">标题（可选）</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={starter === 'ai' ? '留空则由 AI 起名' : '未命名剧本'} maxLength={40} />
          </label>
        )}
        {starter === 'ai' && meta && noAgent && <NotConnected role="assistant" />}
        {starter === 'ai' && (
          <label className="field">
            <span className="label">一句话设想</span>
            <textarea aria-label="一句话设想" rows={3} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder={file ? '可以不写：AI 会按文档起草。也可以补一句要求，比如「改成 1–2 人、半小时的短团」' : '例如：1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人。'} />
          </label>
        )}
        {starter === 'ai' && (
          <label className="field">
            <span className="label">附上文档（可选）</span>
            <input type="file" accept=".pdf,.docx,.md,.markdown,.txt,.html,.htm,.png,.jpg,.jpeg,.webp" aria-label="附上文档" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            <span className="hint">设定集、故事大纲、旧模组、地图都行：PDF、Word、图片、Markdown、TXT。AI 会读文档再起草，长文档按需分段读。</span>
          </label>
        )}
        {err && (
          <div className="issues">
            <span className="error">{err}</span>
          </div>
        )}
        <div className="row">
          <span className="spacer" />
          <button className="btn ghost" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" type="button" disabled={!ok || busy} onClick={create}>
            {starter === 'ai' ? '新建并起草' : '新建'}
          </button>
        </div>
      </div>
    </div>
  )
}
