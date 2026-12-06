// 公共外壳：顶栏、路由、错误提示、开始试玩对话框。
import { type ReactNode, useEffect, useState } from 'react'

import { SettingsModal, shortModel } from './Settings'
import { INVESTIGATOR_TEMPLATES, termsOf } from '@trpg/schema'

import { get, post, type WorkInfo, type WorldDoc } from './api'
import { SheetFields } from './EntityForm'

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
  connected: { kp: boolean; assistant: boolean; image?: boolean }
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

type Draft = { name: string; occupation: string; public: string; values: Record<string, unknown> }
const emptyDraft = (): Draft => ({ name: '', occupation: '', public: '', values: {} })

/**
 * 开局：选剧本预设的角色（和 CoC 的默认车卡），或者自己创建一个（参考酒馆的 Persona）。
 * 自建角色的数值表按规则包的角色变量生成，带默认值；剧本写了「角色引导」时默认就是自己创建。
 * 上次在这个剧本里建的角色记在本机，下次直接填好。
 */
/** mode：play = 首页开的局（玩家界面，退出回列表，首页能继续）；test = 编辑器里的试玩（带创作者视角） */
export function StartPlay({ doc, workId, source, mode = 'test', onClose }: { doc: WorldDoc; workId: string; source: { version: number } | { session: string }; mode?: 'play' | 'test'; onClose: () => void }) {
  const T = termsOf(doc.meta)
  const guide = doc.meta.guide?.trim() ?? ''
  const lastKey = `character.${workId}`
  const last = (() => {
    try {
      return JSON.parse(localStorage.getItem(lastKey) ?? 'null') as Draft | null
    } catch {
      return null
    }
  })()
  const [picked, setPicked] = useState<string[]>(guide || !doc.investigators[0] ? ['custom'] : [doc.investigators[0].id])
  /** 自建角色要填的：玩家看得到的角色变量，跟着别的变量走的（HP 上限这类）不用填 */
  const sheet = doc.vars.filter((v) => v.scope === 'character' && v.visibility === 'player' && !v.copy)
  /** 只留现在的规则还认的数值（上次之后剧本的变量可能改过） */
  const onSheet = (values: Record<string, unknown>) => Object.fromEntries(Object.entries(values ?? {}).filter(([k]) => sheet.some((d) => d.id === k)))
  const [draft, setDraft] = useState<Draft>(() => (last ? { ...emptyDraft(), ...last, values: onSheet(last.values) } : emptyDraft()))
  // 默认车卡是 CoC 的角色卡：规则包有这些变量时才提供
  const templatesFit = ['hp', 'san', 'skills'].every((id) => doc.vars.some((x) => x.id === id && x.scope === 'character'))
  const templates = templatesFit ? INVESTIGATOR_TEMPLATES : []
  const [seed, setSeed] = useState('')
  const [names, setNames] = useState<Record<string, string>>({})
  /** 一局最多几名角色：剧本里写的 party，不写 = 1（单选） */
  const party = doc.meta.party ?? 1
  const single = party === 1
  const toggle = (id: string, on: boolean) => setPicked(single ? (on ? [id] : picked) : on ? (picked.length < party ? [...picked, id] : picked) : picked.filter((x) => x !== id))
  /** 多选时选满了，其余的变灰（不悄悄换掉先选的） */
  const full = (id: string) => !single && picked.length >= party && !picked.includes(id)
  const kind = single ? 'radio' : 'checkbox'
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  /** 从一个预设开始改：换成它的数值；身份、设定只在还没写时拷过来，不覆盖玩家写的 */
  const startFrom = (id: string) => {
    const v = doc.investigators.find((x) => x.id === id) ?? templates.find((t) => t.id === id)?.make()
    if (!v) return setDraft(emptyDraft())
    const keep = onSheet(v.values)
    setDraft({ name: draft.name, occupation: draft.occupation.trim() || v.occupation, public: draft.public.trim() || v.public, values: structuredClone(keep) })
  }
  const customOn = picked.includes('custom')
  const ready = picked.length > 0 && (!customOn || draft.name.trim())
  const start = async () => {
    setBusy(true)
    try {
      const custom = customOn ? [{ ...draft, name: draft.name.trim(), values: onSheet(draft.values) }] : []
      const { id } = await post<{ id: string }>(`/works/${workId}/saves`, { ...source, mode, investigators: picked.map((x) => (x === 'custom' ? 'custom-1' : x)), seed: seed || undefined, names, custom })
      if (customOn) localStorage.setItem(lastKey, JSON.stringify(custom[0]))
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
        <span className="label">{single ? `选择${T.character}` : `选择${T.character}（1–${party} 名）`}</span>
        <div className={`pick ${customOn ? 'on' : ''}`} data-testid="custom-character">
          <input type={kind} name="pick-character" aria-label={`自己创建${T.character}`} checked={customOn} disabled={full('custom')} onChange={(e) => toggle('custom', e.target.checked)} />
          <span style={{ display: 'flex', flexDirection: 'column', gap: 8, flex: 1, minWidth: 0 }}>
            <strong style={{ fontWeight: 500 }} onClick={() => !full('custom') && toggle('custom', single || !customOn)}>
              自己创建 <span className="dim">· 名字、设定{sheet.length ? '、数值' : ''}由你来定</span>
            </strong>
            {customOn && (
              <>
                {guide && <p className="hint" style={{ margin: 0, whiteSpace: 'pre-wrap', lineHeight: 1.7 }}>{guide}</p>}
                {last && <span className="hint mute">已填入你上次在这个剧本里建的{T.character}。</span>}
                <div className="grid2">
                  <label className="field">
                    <span className="label">名字</span>
                    <input aria-label={`${T.character}的名字`} value={draft.name} maxLength={40} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                  </label>
                  <label className="field">
                    <span className="label">身份（可选）</span>
                    <input aria-label="身份" value={draft.occupation} maxLength={40} placeholder="职业、头衔、一句话身份" onChange={(e) => setDraft({ ...draft, occupation: e.target.value })} />
                  </label>
                </div>
                <label className="field">
                  <span className="label">设定</span>
                  <textarea aria-label={`${T.character}的设定`} rows={4} value={draft.public} placeholder={guide ? '按上面的引导写：背景、性格、目标……' : '背景、性格、目标、和这个故事有什么关系……主持人会照这段来对待你'} onChange={(e) => setDraft({ ...draft, public: e.target.value })} />
                </label>
                {sheet.length > 0 && (
                  <>
                    {(doc.investigators.length > 0 || templates.length > 0) && (
                      <label className="field">
                        <span className="label">数值从哪里开始</span>
                        <select aria-label="数值从哪里开始" defaultValue="" onChange={(e) => startFrom(e.target.value)}>
                          <option value="">默认值</option>
                          {doc.investigators.map((v) => (
                            <option key={v.id} value={v.id}>
                              照着 {v.name}（剧本预设）
                            </option>
                          ))}
                          {templates.map((t) => (
                            <option key={t.id} value={t.id}>
                              照着默认车卡 · {t.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <SheetFields defs={sheet} values={draft.values as Record<string, any>} onChange={(v) => setDraft({ ...draft, values: v })} />
                  </>
                )}
              </>
            )}
          </span>
        </div>
        {doc.investigators.length > 0 && <span className="label">剧本预设</span>}
        {doc.investigators.map((v) => (
          <label key={v.id} className={`pick ${picked.includes(v.id) ? 'on' : ''}`}>
            <input type={kind} name="pick-character" aria-label={v.name} checked={picked.includes(v.id)} disabled={full(v.id)} onChange={(e) => toggle(v.id, e.target.checked)} />
            <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <strong style={{ fontWeight: 500 }}>
                {v.name} <span className="dim">{v.occupation ? `· ${v.occupation}` : ''}{v.age ? ` · ${v.age} 岁` : ''}</span>
              </strong>
              <span className="dim" style={{ fontSize: 12 }}>
                {v.public}
              </span>
            </span>
          </label>
        ))}
        {templates.length > 0 && <span className="label">默认车卡</span>}
        {templates.map((t) => {
          const v = t.make(names[t.id])
          const vals = v.values as { hp: number; san: number; mp: number; skills: Record<string, number> }
          const on = picked.includes(t.id)
          const top = Object.entries(vals.skills).sort((a, b) => b[1] - a[1]).slice(0, 4)
          return (
            <div key={t.id} className={`pick ${on ? 'on' : ''}`} data-testid={`tpl-${t.label}`}>
              <input type={kind} name="pick-character" aria-label={t.label} checked={on} disabled={full(t.id)} onChange={(e) => toggle(t.id, e.target.checked)} />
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
          <button className="btn primary" type="button" disabled={!ready || busy} onClick={start} title={customOn && !draft.name.trim() ? `给${T.character}起个名字` : undefined}>
            开始
          </button>
        </div>
      </div>
    </div>
  )
}
