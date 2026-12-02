import { useEffect, useState } from 'react'

import { api } from './api'
import type { Work } from './api'
import { Editor } from './Editor'
import { Play } from './Play'

function useHash() {
  const [hash, setHash] = useState(location.hash)
  useEffect(() => {
    const on = () => setHash(location.hash)
    addEventListener('hashchange', on)
    return () => removeEventListener('hashchange', on)
  }, [])
  return hash.replace(/^#/, '') || '/'
}

export function App() {
  const route = useHash()
  const [mode, setMode] = useState<{ mode: string; model: string } | null>(null)
  useEffect(() => void api('GET', '/api/config').then(setMode), [])
  let page
  let m: RegExpMatchArray | null
  if ((m = route.match(/^\/works\/([^/?]+)(?:\?(.*))?$/))) page = <Editor key={m[1]} workId={m[1]} query={new URLSearchParams(m[2] ?? '')} />
  else if ((m = route.match(/^\/play\/([^/]+)$/))) page = <Play key={m[1]} saveId={m[1]} />
  else page = <WorkList />
  return (
    <div className="app">
      <header className="topbar">
        <a href="#/" className="brand">TRPG Studio</a>
        <span className="muted small">AI 模组编辑器 · 试玩</span>
        {mode && <span className={`badge ${mode.mode === 'mock' ? 'warn' : 'ok'}`} title="没有 API key 时使用 mock 模型">{mode.mode === 'mock' ? 'mock 模式' : mode.model}</span>}
      </header>
      {page}
    </div>
  )
}

function WorkList() {
  const [works, setWorks] = useState<Work[]>([])
  const [title, setTitle] = useState('')
  const [from, setFrom] = useState<'blank' | 'lighthouse'>('lighthouse')
  const load = () => api<Work[]>('GET', '/api/works').then(setWorks)
  useEffect(() => void load(), [])
  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    const { id } = await api('POST', '/api/works', { title: title || (from === 'lighthouse' ? '灯塔守望者（副本）' : '未命名模组'), from })
    location.hash = `#/works/${id}`
  }
  return (
    <main className="page narrow">
      <h1>作品</h1>
      <ul className="cards">
        {works.map((w) => (
          <li key={w.id} className="card">
            <a href={`#/works/${w.id}`}>
              <strong>{w.title}</strong>
            </a>
            <span className="muted small">
              当前版本 v{w.head} · {new Date(w.created_at).toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
      <h2>新建作品</h2>
      <form onSubmit={create} className="row wrap">
        <input placeholder="作品标题" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="作品标题" />
        <select value={from} onChange={(e) => setFrom(e.target.value as 'blank')} aria-label="起点">
          <option value="lighthouse">从 lighthouse 种子开始</option>
          <option value="blank">空白模组</option>
        </select>
        <button type="submit">新建</button>
      </form>
    </main>
  )
}
