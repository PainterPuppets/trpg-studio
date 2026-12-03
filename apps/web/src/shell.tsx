// 公共外壳：顶栏、路由、错误提示、开始试玩对话框。
import { type ReactNode, useEffect, useState } from 'react'

import { SettingsModal, shortModel } from './Settings'
import { INVESTIGATOR_TEMPLATES, termsOf } from '@trpg/schema'

import { get, post, type WorkInfo, type WorldDoc } from './api'

export const navigate = (path: string) => {
  window.location.hash = path
}

export function useRoute(): string {
  const [h, setH] = useState(() => window.location.hash.slice(1) || '/')
  useEffect(() => {
    const f = () => setH(window.location.hash.slice(1) || '/')
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])
  return h
}

export interface Meta {
  /** null = 未连接 */
  roles: { kp: string | null; assistant: string | null }
  connected: { kp: boolean; assistant: boolean }
}
/** 任何地方都能打开模型设置（顶栏监听这个事件） */
export const openSettings = () => window.dispatchEvent(new Event('open-settings'))

/** 没连接模型时的提示：像酒馆一样，按钮置灰，旁边一句话 + 去设置 */
export function NotConnected({ role }: { role: 'kp' | 'assistant' }) {
  return (
    <div className="not-connected" role="status" data-testid={`not-connected-${role}`}>
      <span>未连接模型 · {role === 'kp' ? '试玩需要一个主持人模型' : 'Agent 需要一个模型'}</span>
      <button className="btn sm" type="button" onClick={openSettings}>
        去设置
      </button>
    </div>
  )
}
/** 当前 KP / Agent 用的模型；设置里改了之后自动刷新 */
export function useMode() {
  const [m, setM] = useState<Meta | null>(null)
  useEffect(() => {
    const load = () => get<Meta>('/meta').then(setM)
    load()
    window.addEventListener('models-changed', load)
    return () => window.removeEventListener('models-changed', load)
  }, [])
  return m
}

export function useToast() {
  const [msg, setMsg] = useState<string | null>(null)
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 6000)
    return () => clearTimeout(t)
  }, [msg])
  return {
    show: (e: unknown) => setMsg(e instanceof Error ? e.message : String(e)),
    node: msg ? (
      <div className="toast" role="alert">
        {msg}
      </div>
    ) : null,
  }
}

export function Header(props: { title: string; info?: WorkInfo; right?: ReactNode; center?: ReactNode }) {
  const mode = useMode()
  const [settings, setSettings] = useState(false)
  useEffect(() => {
    const f = () => setSettings(true)
    window.addEventListener('open-settings', f)
    return () => window.removeEventListener('open-settings', f)
  }, [])
  return (
    <header className="topbar">
      <a className="brand" href="#/" title="剧本列表" style={{ textDecoration: 'none' }}>
        <span className="en">TRPG Studio</span>
        <span className="zh">{props.title}</span>
      </a>
      {props.center}
      <span className="spacer" />
      {mode && (
        <button className="btn sm ghost" type="button" onClick={() => setSettings(true)} title={`主持人：${mode.roles.kp ?? '未连接'}\nAgent：${mode.roles.assistant ?? '未连接'}\n点击设置模型`} aria-label="模型设置">
          {(['kp', 'assistant'] as const).map((r) => (
            <span key={r} className={`chip ${mode.connected[r] ? 'teal' : 'red'}`}>
              {r === 'kp' ? '主持人' : 'Agent'} · {shortModel(mode.roles[r])}
            </span>
          ))}
        </button>
      )}
      {settings && <SettingsModal onClose={() => setSettings(false)} />}
      {props.right}
    </header>
  )
}

export function StartPlay({ doc, workId, source, onClose }: { doc: WorldDoc; workId: string; source: { version: number } | { session: string }; onClose: () => void }) {
  const [picked, setPicked] = useState<string[]>(doc.investigators[0] ? [doc.investigators[0].id] : [])
  // 默认车卡是 CoC 的角色卡：规则包有这些变量时才提供
  const templatesFit = ['hp', 'san', 'skills'].every((id) => doc.vars.some((x) => x.id === id && x.scope === 'character'))
  const [seed, setSeed] = useState('')
  const [names, setNames] = useState<Record<string, string>>({})
  const toggle = (id: string, on: boolean) => setPicked(on ? [...picked, id].slice(-2) : picked.filter((x) => x !== id))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const start = async () => {
    setBusy(true)
    try {
      const { id } = await post<{ id: string }>(`/works/${workId}/saves`, { ...source, investigators: picked, seed: seed || undefined, names })
      navigate(`/play/${id}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" role="dialog" aria-label="开始试玩" onClick={(e) => e.stopPropagation()}>
        <h2>开始 · {'version' in source ? `v${source.version}` : '含未保存的修改'}</h2>
        <p className="dim" style={{ margin: 0, lineHeight: 1.7, fontSize: 13 }}>
          {doc.meta.premise}
        </p>
        <span className="label">选择{termsOf(doc.meta).character}（1–2 名）{doc.investigators.length ? ' · 剧本提供' : ''}</span>
        {doc.investigators.map((v) => (
          <label key={v.id} className={`pick ${picked.includes(v.id) ? 'on' : ''}`}>
            <input type="checkbox" checked={picked.includes(v.id)} onChange={(e) => toggle(v.id, e.target.checked)} />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <strong style={{ fontWeight: 500 }}>
                {v.name} <span className="dim">· {v.occupation}{v.age ? ` · ${v.age} 岁` : ''}</span>
              </strong>
              <span className="dim" style={{ fontSize: 12 }}>
                {v.public}
              </span>
            </span>
          </label>
        ))}
        {templatesFit && <span className="label">默认车卡</span>}
        {(templatesFit ? INVESTIGATOR_TEMPLATES : []).map((t) => {
          const v = t.make(names[t.id])
          const vals = v.values as { hp: number; san: number; mp: number; skills: Record<string, number> }
          const on = picked.includes(t.id)
          const top = Object.entries(vals.skills).sort((a, b) => b[1] - a[1]).slice(0, 4)
          return (
            <div key={t.id} className={`pick ${on ? 'on' : ''}`} data-testid={`tpl-${t.label}`}>
              <input type="checkbox" aria-label={t.label} checked={on} onChange={(e) => toggle(t.id, e.target.checked)} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 4, flex: 1 }}>
                <strong style={{ fontWeight: 500 }}>
                  {t.label} <span className="dim">· {v.occupation} · HP {vals.hp} · SAN {vals.san} · MP {vals.mp}</span>
                </strong>
                <span className="dim" style={{ fontSize: 12 }}>
                  {t.blurb} 擅长：{top.map(([k, n]) => `${k} ${n}`).join('、')}
                </span>
                {on && <input aria-label={`${t.label}的名字`} value={names[t.id] ?? ''} placeholder={`名字（默认：${t.make().name}）`} onChange={(e) => setNames({ ...names, [t.id]: e.target.value })} style={{ maxWidth: 260 }} />}
              </span>
            </div>
          )
        })}
        <label className="field">
          <span className="label">骰子种子（可选，填了就能复现）</span>
          <input value={seed} onChange={(e) => setSeed(e.target.value)} placeholder="留空 = 随机" />
        </label>
        {err && <div className="issues"><span className="error">{err}</span></div>}
        <div className="row">
          <span className="spacer" />
          <button className="btn ghost" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" type="button" disabled={!picked.length || busy} onClick={start}>
            开始
          </button>
        </div>
      </div>
    </div>
  )
}
