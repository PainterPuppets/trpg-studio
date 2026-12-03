// 实体表单：每个实体两段文字（玩家可见 / 仅 KP），加上引擎必需的少量结构。
import { useEffect, useMemo, useState } from 'react'

import { KIND_LABEL as KIND_NAME, references } from '@trpg/schema'

import type { Change, Issue, WorldDoc } from './api'

type Kind = 'locations' | 'npcs' | 'items' | 'quests' | 'lore' | 'investigators'
type Rec = Record<string, any>

export function EntityForm(props: {
  doc: WorldDoc
  kind: Kind | 'meta'
  id: string
  issues: Issue[]
  readOnly?: boolean
  onSave: (changes: Change[], message: string) => Promise<boolean>
  onAsk: (label: string) => void
  onSelect: (kind: Kind, id: string) => void
  /** 编辑器顶栏「保存」前先把表单里还没应用的改动应用掉 */
  flushRef?: { current: (() => Promise<boolean>) | null }
  onDirty?: (n: number) => void
}) {
  const { doc, kind, id } = props
  const original: Rec | undefined = useMemo(() => (kind === 'meta' ? doc.meta : (doc[kind] as Rec[]).find((e) => e.id === id)), [doc, kind, id])
  const [d, setD] = useState<Rec | undefined>(original)
  const [busy, setBusy] = useState(false)
  useEffect(() => { setD(original ? structuredClone(original) : undefined) }, [original])
  const dirtyCount = original && d ? Object.keys({ ...original, ...d }).filter((k) => JSON.stringify(original[k]) !== JSON.stringify(d[k])).length : 0
  useEffect(() => props.onDirty?.(dirtyCount), [dirtyCount])
  useEffect(() => () => props.onDirty?.(0), [])
  if (!original || !d) return <p className="dim">这个实体已经不存在了。</p>

  const set = (k: string, v: unknown) => setD({ ...d, [k]: v })
  const changed = Object.keys({ ...original, ...d }).filter((k) => JSON.stringify(original[k]) !== JSON.stringify(d[k]))
  const name = kind === 'meta' ? '模组总览' : (d.name ?? d.title)
  /** 应用到编辑中；返回是否成功（顶栏保存 / 试玩前会先调它，失败就停下） */
  const save = async (): Promise<boolean> => {
    if (!changed.length) return true
    setBusy(true)
    try {
      const fields = Object.fromEntries(changed.map((k) => [k, d[k]]))
      return await props.onSave([kind === 'meta' ? { op: 'meta', fields } : { op: 'patch', kind, id, fields }], `编辑 ${name}`)
    } finally {
      setBusy(false)
    }
  }
  const del = async () => {
    if (kind === 'meta') return
    setBusy(true)
    try {
      await props.onSave([{ op: 'delete', kind, id }], `删除 ${name}`)
    } finally {
      setBusy(false)
    }
  }
  if (props.flushRef) props.flushRef.current = changed.length ? save : null
  const locOptions = doc.locations.map((l) => (
    <option key={l.id} value={l.id}>
      {l.name}
    </option>
  ))
  const refs = kind === 'meta' ? [] : references(doc, id)
  const myIssues = props.issues.filter((i) => i.ref?.id === id)
  const ro = props.readOnly

  const text = (k: string, label: string, hint: string, rows = 4) => (
    <label className="field">
      <span className="label">{label}</span>
      <textarea rows={rows} value={d[k] ?? ''} onChange={(e) => set(k, e.target.value)} readOnly={ro} aria-label={label} />
      {hint && <span className="hint">{hint}</span>}
    </label>
  )
  const kpText = (k: string, label: string, hint: string, rows = 7) => <div className="kpbox">{text(k, label, hint, rows)}</div>
  const line = (k: string, label: string) => (
    <label className="field">
      <span className="label">{label}</span>
      <input value={d[k] ?? ''} onChange={(e) => set(k, e.target.value)} readOnly={ro} aria-label={label} />
    </label>
  )

  return (
    <div className={`form ${busy ? 'busy' : ''}`}>
      <div className="row">
        <span className="label">{KIND_NAME[kind]}</span>
        <span className="mono mute">{kind === 'meta' ? '' : id}</span>
        <span className="spacer" />
        <button className="btn sm" type="button" onClick={() => props.onAsk(`${KIND_NAME[kind]}「${name}」(${kind === 'meta' ? 'meta' : id})`)}>
          @ 问 Agent
        </button>
      </div>
      {myIssues.length > 0 && (
        <div className="issues">
          {myIssues.map((i, n) => (
            <span key={n} className={i.level}>
              {i.level === 'error' ? '✕' : '!'} {i.message}
            </span>
          ))}
        </div>
      )}

      {kind === 'meta' && (
        <>
          <div className="grid2">
            {line('title', '标题')}
            {line('subtitle', '副标题')}
          </div>
          {text('premise', '前情 · 玩家可见', '开局前告诉玩家的委托与背景', 5)}
          {text('opening', '开场叙述', '试玩开始时的第一段文字', 4)}
          {kpText('kp', '模组总览 · 仅 KP（每轮都给 AI）', '真相、模组流程、高潮与结局、主持要点。用自然语言写，AI 会自己理解。', 16)}
          <div className="grid2">
            <label className="field">
              <span className="label">开局地点</span>
              <select value={d.startLocation} onChange={(e) => set('startLocation', e.target.value)} disabled={ro}>
                {locOptions}
              </select>
            </label>
            <div className="grid2">
              <label className="field">
                <span className="label">第几天</span>
                <input type="number" value={d.startDay} onChange={(e) => set('startDay', Number(e.target.value))} readOnly={ro} />
              </label>
              <label className="field">
                <span className="label">几点</span>
                <input type="number" value={d.startHour} onChange={(e) => set('startHour', Number(e.target.value))} readOnly={ro} />
              </label>
            </div>
          </div>
        </>
      )}

      {kind === 'locations' && (
        <>
          {line('name', '名称')}
          {text('public', '玩家可见描述', '玩家走进来时看到、听到、闻到的')}
          {kpText('kp', 'KP 说明 · 只给 AI 看', '这里藏着什么、需要什么检定、会发生什么。直接写成句子。')}
          <div className="field">
            <span className="label">出口</span>
            {(d.exits as Rec[]).map((x, i) => (
              <div className="row" key={i}>
                <select value={x.to} onChange={(e) => set('exits', d.exits.map((y: Rec, j: number) => (j === i ? { ...y, to: e.target.value } : y)))} disabled={ro} style={{ flex: 1 }} aria-label="出口通往">
                  {locOptions}
                </select>
                <input value={x.label} placeholder="出口说明（玩家可见）" onChange={(e) => set('exits', d.exits.map((y: Rec, j: number) => (j === i ? { ...y, label: e.target.value } : y)))} readOnly={ro} style={{ flex: 1.4 }} aria-label="出口说明" />
                {!ro && (
                  <button className="btn sm ghost" type="button" onClick={() => set('exits', d.exits.filter((_: Rec, j: number) => j !== i))} aria-label="删除出口">
                    ✕
                  </button>
                )}
              </div>
            ))}
            {!ro && (
              <button className="btn sm ghost" type="button" style={{ alignSelf: 'flex-start' }} onClick={() => set('exits', [...d.exits, { to: doc.locations.find((l) => l.id !== id)?.id ?? id, label: '' }])}>
                ＋ 添加出口
              </button>
            )}
          </div>
          <div className="field">
            <span className="label">开局时在这里的</span>
            <div className="row">
              {doc.npcs.filter((n) => n.location === id).map((n) => (
                <button key={n.id} className="chip" type="button" onClick={() => props.onSelect('npcs', n.id)}>
                  {n.name}
                </button>
              ))}
              {doc.items.filter((it) => it.at.kind === 'location' && it.at.id === id).map((it) => (
                <button key={it.id} className="chip gold" type="button" onClick={() => props.onSelect('items', it.id)}>
                  {it.name}
                </button>
              ))}
              {!doc.npcs.some((n) => n.location === id) && !doc.items.some((it) => it.at.kind === 'location' && it.at.id === id) && <span className="mute">无</span>}
            </div>
          </div>
        </>
      )}

      {kind === 'npcs' && (
        <>
          <div className="grid2">
            {line('name', '名字')}
            {line('title', '一句话身份')}
          </div>
          <label className="field">
            <span className="label">开局所在地点</span>
            <select value={d.location ?? ''} onChange={(e) => set('location', e.target.value || null)} disabled={ro}>
              <option value="">（未登场 · 由 KP 安排出场）</option>
              {locOptions}
            </select>
            <span className="hint">决定试玩时「在场的人」显示谁。之后的移动由 AI 通过引擎完成。</span>
          </label>
          {text('public', '玩家可见', '外貌、言行、第一印象——玩家一眼能知道的')}
          {kpText('kp', '仅 KP 与 AI 可见', '秘密、动机、怎么扮演、什么情况下会松口、建议用什么检定。写成自然语言，不需要拆字段。对调查员的态度变化在游戏里由关系表记录。', 12)}
        </>
      )}

      {kind === 'items' && (
        <>
          {line('name', '名称')}
          <div className="grid2">
            <label className="field">
              <span className="label">开局位置</span>
              <select
                value={d.at.kind}
                onChange={(e) => {
                  const k = e.target.value
                  set('at', k === 'location' ? { kind: k, id: doc.locations[0]?.id } : k === 'npc' ? { kind: k, id: doc.npcs[0]?.id } : { kind: k })
                }}
                disabled={ro}
              >
                <option value="location">在某个地点</option>
                <option value="npc">在某个 NPC 身上</option>
                <option value="player">调查员随身</option>
                <option value="nowhere">不在场</option>
              </select>
            </label>
            {(d.at.kind === 'location' || d.at.kind === 'npc') && (
              <label className="field">
                <span className="label">{d.at.kind === 'location' ? '地点' : 'NPC'}</span>
                <select value={d.at.id} onChange={(e) => set('at', { ...d.at, id: e.target.value })} disabled={ro}>
                  {d.at.kind === 'location'
                    ? locOptions
                    : doc.npcs.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.name}
                        </option>
                      ))}
                </select>
              </label>
            )}
          </div>
          {text('public', '玩家可见', '拿到手时看到的样子')}
          {kpText('kp', '仅 KP', '它意味着什么、怎样才能拿到')}
        </>
      )}

      {kind === 'quests' && (
        <>
          {line('name', '任务名')}
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={d.startActive} onChange={(e) => set('startActive', e.target.checked)} disabled={ro} style={{ width: 'auto' }} />
            <span>开局就出现在任务栏</span>
          </label>
          <label className="field">
            <span className="label">步骤（一行一个，只是任务栏标题）</span>
            <textarea rows={4} value={(d.steps as string[]).join('\n')} onChange={(e) => set('steps', e.target.value.split('\n'))} onBlur={() => set('steps', (d.steps as string[]).map((s) => s.trim()).filter(Boolean))} readOnly={ro} />
            <span className="hint">完成与否由 AI 根据剧情判断，并通过引擎记账；不需要写条件。</span>
          </label>
          {text('public', '玩家可见', '任务栏里的说明')}
          {kpText('kp', '仅 KP', '真正的目标、什么时候算完成')}
        </>
      )}

      {kind === 'lore' && (
        <>
          {line('title', '标题')}
          <label className="field">
            <span className="label">触发词（逗号分隔）</span>
            <input value={(d.keys as string[]).join('，')} onChange={(e) => set('keys', e.target.value.split(/[,，]\s*/).filter(Boolean))} readOnly={ro} />
            <span className="hint">玩家输入、上一段叙述或当前场景里出现这些词时，才把这条注入给 AI。</span>
          </label>
          <div className="row">
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={d.always} onChange={(e) => set('always', e.target.checked)} disabled={ro} style={{ width: 'auto' }} />
              <span>常驻（每轮都注入）</span>
            </label>
            <select value={d.visibility} onChange={(e) => set('visibility', e.target.value)} disabled={ro} style={{ width: 'auto' }}>
              <option value="kp">仅 KP</option>
              <option value="public">玩家也可以知道</option>
            </select>
          </div>
          {text('content', '内容', '', 8)}
        </>
      )}

      {kind === 'investigators' && (
        <>
          <div className="grid2">
            {line('name', '姓名')}
            {line('occupation', '职业')}
          </div>
          {text('public', '背景', '', 3)}
          <div className="grid2">
            <StatsField label="属性" value={d.stats} onChange={(v) => set('stats', v)} readOnly={ro} />
            <StatsField label="技能" value={d.skills} onChange={(v) => set('skills', v)} readOnly={ro} />
          </div>
          <div className="row">
            {(['hp', 'san', 'mp', 'money'] as const).map((k) => (
              <label className="field" key={k} style={{ width: 110 }}>
                <span className="label">{{ hp: 'HP', san: '理智', mp: 'MP', money: '金钱 $' }[k]}</span>
                <input type="number" value={d[k]} onChange={(e) => set(k, Number(e.target.value))} readOnly={ro} />
              </label>
            ))}
          </div>
          <span className="hint mute">预设调查员的数值为演示用，可以按需要改。</span>
        </>
      )}

      {!ro && (
        <div className="row" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
          <button className="btn primary" type="button" disabled={!changed.length || busy} onClick={() => void save()}>
            应用{changed.length ? `（${changed.length} 处）` : ''}
          </button>
          {changed.length > 0 && (
            <button className="btn ghost" type="button" onClick={() => setD(structuredClone(original))}>
              撤销
            </button>
          )}
          <span className="spacer" />
          {kind !== 'meta' && (
            <DeleteButton refs={refs} onDelete={del} />
          )}
        </div>
      )}
    </div>
  )
}

function DeleteButton({ refs, onDelete }: { refs: { name: string; how: string }[]; onDelete: () => void }) {
  const [ask, setAsk] = useState(false)
  if (!ask)
    return (
      <button className="btn danger" type="button" onClick={() => setAsk(true)}>
        删除…
      </button>
    )
  return (
    <div className="row">
      <span className="dim" style={{ fontSize: 12 }}>
        {refs.length ? `会同时清理 ${refs.length} 处引用：${refs.map((r) => `${r.name}（${r.how}）`).join('、')}` : '没有其他实体引用它'}
      </span>
      <button className="btn danger" type="button" onClick={onDelete}>
        确认删除
      </button>
      <button className="btn ghost" type="button" onClick={() => setAsk(false)}>
        取消
      </button>
    </div>
  )
}

function StatsField({ label, value, onChange, readOnly }: { label: string; value: Record<string, number>; onChange: (v: Record<string, number>) => void; readOnly?: boolean }) {
  const [text, setText] = useState(() => Object.entries(value).map(([k, v]) => `${k} ${v}`).join('，'))
  useEffect(() => { setText(Object.entries(value).map(([k, v]) => `${k} ${v}`).join('，')) }, [value])
  return (
    <label className="field">
      <span className="label">{label}</span>
      <textarea
        rows={4}
        value={text}
        readOnly={readOnly}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => {
          const out: Record<string, number> = {}
          for (const m of text.matchAll(/([^\s,，0-9]+)\s*(\d+)/g)) out[m[1]] = Number(m[2])
          onChange(out)
        }}
      />
    </label>
  )
}
