// 模型设置：给 KP 和 Agent 各选一个模型；管理服务商（AI SDK 支持的各家 + OpenAI 兼容接口）。
import { useEffect, useState } from 'react'

import { get, post } from './api'

export interface Provider {
  id: string
  type: 'anthropic' | 'openai' | 'google' | 'openai-compatible' | 'gateway'
  name: string
  baseURL?: string
  models: string[]
  /** 上下文窗口（token），不填按模型名估计 */
  contextWindow?: number
  source: 'env' | 'stored'
  hasKey: boolean
  keyPreview: string | null
}
interface Preset {
  label: string
  type: Provider['type']
  baseURL?: string
  models: string[]
  keyHint?: string
}
export interface SettingsPayload {
  /** null = 未选择（未连接） */
  roles: { kp: string | null; assistant: string | null; image?: string | null }
  providers: Provider[]
  presets: Preset[]
}
const TYPE_LABEL: Record<Provider['type'], string> = { anthropic: 'Anthropic', openai: 'OpenAI', google: 'Google', 'openai-compatible': 'OpenAI 兼容', gateway: 'AI Gateway' }

export const modelsChanged = () => window.dispatchEvent(new Event('models-changed'))
/** 「服务商:模型」→ 简短显示名 */
export const shortModel = (ref: string | null) => (ref ? ref.slice(ref.indexOf(':') + 1).split('/').pop()! : '未连接')

const put = async (path: string, body: unknown) => {
  const r = await fetch(`/api${path}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const j = await r.json()
  if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
  return j
}

export function SettingsModal({ onClose }: { onClose: () => void }) {
  const [s, setS] = useState<SettingsPayload | null>(null)
  const [editing, setEditing] = useState<Partial<Provider> & { apiKey?: string; isNew?: boolean } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const load = () => get<SettingsPayload>('/settings').then(setS).catch((e) => setErr(String(e.message ?? e)))
  useEffect(() => {
    load()
  }, [])
  if (!s) return null

  const setRole = async (role: 'kp' | 'assistant' | 'image', ref: string | null) => {
    setErr(null)
    try {
      await put('/settings/roles', { [role]: ref })
      await load()
      modelsChanged()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const saveProvider = async () => {
    if (!editing) return
    setErr(null)
    try {
      const { isNew: _n, source: _s, hasKey: _h, keyPreview: _k, ...body } = editing
      if (!body.id) throw new Error('请填写 id')
      await put(`/settings/providers/${body.id}`, { ...body, apiKey: editing.apiKey === '' && !editing.isNew ? undefined : editing.apiKey })
      setEditing(null)
      await load()
      modelsChanged()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }
  const remove = async (id: string) => {
    await fetch(`/api/settings/providers/${id}`, { method: 'DELETE' })
    await load()
    modelsChanged()
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" style={{ width: 'min(760px, 94vw)' }} role="dialog" aria-label="模型设置" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2>模型</h2>
          <span className="spacer" />
          <button className="btn ghost sm" type="button" onClick={onClose} aria-label="关闭">
            ✕
          </button>
        </div>
        {(!s.roles.kp || !s.roles.assistant) && (
          <div className="issues">
            <span className="warn">! {!s.roles.kp && !s.roles.assistant ? '主持人和 Agent 都' : !s.roles.kp ? '主持人' : 'Agent '}还没有连接模型：先在下面添加服务商，再选一个模型。没连接时试玩的「行动」和 Agent 的「发送」会置灰。</span>
          </div>
        )}
        <RolePicker label="主持人（主持试玩）" hint="每回合调用多次工具，建议用强一些的模型" value={s.roles.kp} providers={s.providers} onChange={(r) => setRole('kp', r)} />
        <RolePicker label="Agent（编辑作品）" hint="读作品、提出修改" value={s.roles.assistant} providers={s.providers} onChange={(r) => setRole('assistant', r)} />
        <RolePicker label="图像（页面背景、素材）" hint="可选。Agent 和素材面板用它生图；OpenAI 兼容网关上的 Gemini 图像模型、OpenAI gpt-image 都可以" value={s.roles.image ?? null} providers={s.providers} onChange={(r) => setRole('image', r)} />

        <div className="row" style={{ marginTop: 8 }}>
          <h2>服务商</h2>
          <span className="spacer" />
          <select
            value=""
            onChange={(e) => {
              const p = s.presets[Number(e.target.value)]
              if (!p) return
              const base = p.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || p.type
              let id = base
              for (let i = 2; s.providers.some((x) => x.id === id); i++) id = `${base}-${i}`
              setEditing({ isNew: true, id, type: p.type, name: p.label, baseURL: p.baseURL, models: p.models, apiKey: '' })
            }}
            style={{ width: 'auto' }}
            aria-label="添加服务商"
          >
            <option value="">＋ 添加服务商…</option>
            {s.presets.map((p, i) => (
              <option key={p.label} value={i}>
                {p.label}
                {p.keyHint ? ` · ${p.keyHint}` : ''}
              </option>
            ))}
          </select>
        </div>
        {s.providers.length === 0 && !editing && <span className="dim" style={{ fontSize: 13 }}>还没有服务商。可以在上面添加，或者在启动前设置 ANTHROPIC_API_KEY / OPENAI_API_KEY / GOOGLE_GENERATIVE_AI_API_KEY / AI_GATEWAY_API_KEY 环境变量。</span>}
        {s.providers.map((p) => (
          <div key={p.id} className="row" style={{ padding: '8px 0', borderBottom: '1px solid #1c2925' }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span>
                {p.name} <span className="mute mono">{p.id}</span>
              </span>
              <span className="dim" style={{ fontSize: 12 }}>
                {TYPE_LABEL[p.type]}
                {p.baseURL ? ` · ${p.baseURL}` : ''} · {p.source === 'env' ? 'key 来自环境变量' : p.hasKey ? `key ${p.keyPreview}` : '没有 key'}
              </span>
            </div>
            {p.source === 'stored' && (
              <>
                <button className="btn sm" type="button" onClick={() => setEditing({ ...p, apiKey: '' })}>
                  编辑
                </button>
                <button className="btn sm danger" type="button" onClick={() => remove(p.id)}>
                  删除
                </button>
              </>
            )}
          </div>
        ))}
        {editing && (
          <div className="kpbox" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div className="grid2">
              <label className="field">
                <span className="label">名称</span>
                <input value={editing.name ?? ''} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
              </label>
              <label className="field">
                <span className="label">id</span>
                <input value={editing.id ?? ''} readOnly={!editing.isNew} onChange={(e) => setEditing({ ...editing, id: e.target.value })} />
              </label>
            </div>
            <label className="field">
              <span className="label">接口地址（{TYPE_LABEL[editing.type!]}）</span>
              <input value={editing.baseURL ?? ''} placeholder="留空使用官方地址" onChange={(e) => setEditing({ ...editing, baseURL: e.target.value })} />
            </label>
            <label className="field">
              <span className="label">API key</span>
              <input type="password" autoComplete="off" value={editing.apiKey ?? ''} placeholder={editing.isNew ? '' : editing.hasKey ? `已保存 ${editing.keyPreview}，留空表示不修改` : ''} onChange={(e) => setEditing({ ...editing, apiKey: e.target.value })} />
              <span className="hint">只保存在本机的数据库里，接口不会再返回明文。</span>
            </label>
            <label className="field">
              <span className="label">手动补充的模型 id（逗号分隔，可选）</span>
              <input value={(editing.models ?? []).join(', ')} onChange={(e) => setEditing({ ...editing, models: e.target.value.split(/[,，]\s*/).filter(Boolean) })} />
              <span className="hint">保存后会自动向服务商查询可用模型；查不到时用这里的列表。</span>
            </label>
            <label className="field">
              <span className="label">上下文窗口（token，可选）</span>
              <input inputMode="numeric" value={editing.contextWindow ?? ''} placeholder="留空按模型名估计（认不出的按 64000）" onChange={(e) => setEditing({ ...editing, contextWindow: /^\d+$/.test(e.target.value) ? Number(e.target.value) : undefined })} />
              <span className="hint">对话快占满窗口时，Agent 会把之前的对话压成一份交接摘要。本地小模型建议按实际窗口填。</span>
            </label>
            <div className="row">
              <button className="btn primary" type="button" onClick={saveProvider}>
                保存
              </button>
              <button className="btn ghost" type="button" onClick={() => setEditing(null)}>
                取消
              </button>
            </div>
          </div>
        )}
        {err && <div className="issues"><span className="error">{err}</span></div>}
      </div>
    </div>
  )
}

function RolePicker({ label, hint, value, providers, onChange }: { label: string; hint: string; value: string | null; providers: Provider[]; onChange: (ref: string | null) => void }) {
  // '' = 未选择（未连接）
  const cur = value ? value.slice(0, value.indexOf(':')) : ''
  const [prov, setProv] = useState(cur)
  const [model, setModel] = useState(value ? value.slice(value.indexOf(':') + 1) : '')
  const [list, setList] = useState<{ models: string[]; error?: string } | null>(null)
  const [test, setTest] = useState<{ ok: boolean; message: string; ms: number } | 'busy' | null>(null)
  // 外部状态变了（保存、删除服务商）就同步回来
  useEffect(() => {
    setProv(cur)
    setModel(value ? value.slice(value.indexOf(':') + 1) : '')
  }, [value, cur])
  useEffect(() => {
    setList(null)
    if (prov) get<{ models: string[]; error?: string }>(`/settings/providers/${prov}/models`).then(setList).catch(() => setList({ models: [] }))
  }, [prov])
  const ref = prov ? `${prov}:${model}` : null
  const dirty = ref !== (value ?? null)
  return (
    <div className="field" style={{ gap: 8 }}>
      <span className="label">{label}</span>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <select value={prov} onChange={(e) => {
            // 换服务商时清空模型，免得把 A 家的模型 id 配到 B 家
            setProv(e.target.value)
            setModel(e.target.value === cur ? model : '')
            setTest(null)
          }} style={{ width: 200, flex: 'none' }} aria-label={`${label} 服务商`}>
          <option value="">未选择（未连接）</option>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          {cur && !providers.some((p) => p.id === cur) && <option value={cur}>（已删除的服务商）</option>}
        </select>
        {prov && (
          <>
            <input list={`models-${label}`} value={model} placeholder={list ? (list.models.length ? '选择或输入模型 id' : '输入模型 id') : '正在查询模型…'} onChange={(e) => setModel(e.target.value)} aria-label={`${label} 模型`} />
            <datalist id={`models-${label}`}>
              {list?.models.map((m) => <option key={m} value={m} />)}
            </datalist>
          </>
        )}
        <button className="btn primary sm" type="button" disabled={!dirty || (!!prov && !model)} onClick={() => onChange(ref)}>
          使用
        </button>
        {prov && (
          <button
            className="btn sm"
            type="button"
            disabled={!model || test === 'busy'}
            onClick={async () => {
              setTest('busy')
              setTest(await post<{ ok: boolean; message: string; ms: number }>('/settings/test', { ref }).catch((e) => ({ ok: false, message: String(e.message ?? e), ms: 0 })))
            }}
          >
            测试
          </button>
        )}
      </div>
      <span className="hint dim" style={{ fontSize: 12 }}>
        {hint}
        {list?.error ? ` · 查询模型列表失败：${list.error.slice(0, 80)}` : list ? ` · 可选 ${list.models.length} 个模型` : ''}
        {!dirty && (value ? ' · 正在使用' : ' · 未连接')}
      </span>
      {test && test !== 'busy' && <span className={`chip ${test.ok ? 'teal' : 'red'}`} style={{ alignSelf: 'flex-start', whiteSpace: 'normal' }}>{test.ok ? `✓ ${test.ms}ms · ${test.message}` : `✕ ${test.message.slice(0, 160)}`}</span>}
      {test === 'busy' && <span className="dim" style={{ fontSize: 12 }}>测试中…</span>}
    </div>
  )
}
