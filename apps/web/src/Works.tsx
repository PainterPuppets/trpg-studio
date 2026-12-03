// 作品列表 + 新建作品。三种起点：示例模组、空白作品、用一句话让 AI 起草。
// AI 起草不是另一条写入路径：先建空白作品，再开一个会话，把设想发给创作助手；
// 助手的提案照常进会话草稿，作者审阅、试玩草稿、合并到主线。
import { useEffect, useState } from 'react'

import { get, post } from './api'
import { Header, navigate, useToast } from './shell'

interface WorkRow {
  id: string
  title: string
  head: number
  created_at: string
}
type Starter = 'demo' | 'blank' | 'ai'

/** 和 packages/agents 里 mock 助手、系统提示约定的前缀 */
const DRAFT_PREFIX = '（从零起草）'

export function Works() {
  const [works, setWorks] = useState<WorkRow[] | null>(null)
  const [creating, setCreating] = useState(false)
  const toast = useToast()
  useEffect(() => {
    get<WorkRow[]>('/works').then(setWorks, toast.show)
  }, [])

  return (
    <>
      <Header title="作品" right={<button className="btn primary sm" type="button" onClick={() => setCreating(true)}>＋ 新建作品</button>} />
      <main className="works">
        {!works && <p className="dim">加载中…</p>}
        {works?.length === 0 && <p className="dim">还没有作品。</p>}
        <ul className="work-list" aria-label="作品列表">
          {works?.map((w) => (
            <li key={w.id}>
              <a className="work-card" href={`#/w/${w.id}`}>
                <strong>{w.title}</strong>
                <span className="dim">
                  v{w.head} · 创建于 {w.created_at.slice(0, 10)}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </main>
      {creating && <NewWork onClose={() => setCreating(false)} />}
      {toast.node}
    </>
  )
}

function NewWork({ onClose }: { onClose: () => void }) {
  const [starter, setStarter] = useState<Starter>('demo')
  const [title, setTitle] = useState('')
  const [idea, setIdea] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const ok = starter !== 'ai' || idea.trim().length >= 4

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
      const sid = (await post<{ id: string }>(`/works/${id}/sessions`, { title: 'AI 起草' })).id
      sessionStorage.setItem('agentAutoSend', JSON.stringify({ sid, text: `${DRAFT_PREFIX}${idea.trim()}` }))
      navigate(`/w/${id}/s/${sid}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const options: { id: Starter; label: string; hint: string }[] = [
    { id: 'demo', label: '示例模组「渡口夜灯」', hint: '原创的入门模组：7 个地点、6 个 NPC、两条任务，mock 模式下有完整的演示路径。' },
    { id: 'blank', label: '空白作品', hint: '只有一个起始地点和一名默认调查员，从头自己写。' },
    { id: 'ai', label: '用一句话让 AI 起草', hint: '新建空白作品，把你的设想交给创作助手。它的提案进入会话草稿，你审阅、试玩草稿，满意了再合并到主线。' },
  ]
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" style={{ width: 'min(620px, 94vw)' }} role="dialog" aria-label="新建作品" onClick={(e) => e.stopPropagation()}>
        <h2>新建作品</h2>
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
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder={starter === 'ai' ? '留空则由 AI 起名' : '未命名作品'} maxLength={40} />
          </label>
        )}
        {starter === 'ai' && (
          <label className="field">
            <span className="label">一句话设想</span>
            <textarea aria-label="一句话设想" rows={3} value={idea} onChange={(e) => setIdea(e.target.value)} placeholder="例如：1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人。" />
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
