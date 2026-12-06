// 实体表单：每个实体两段文字（玩家可见 / 仅 KP），加上引擎必需的少量结构。
import { useEffect, useMemo, useState } from 'react'

import { kindLabel, references, sp, termsOf } from '@trpg/schema'

import type { Change, Issue, SessionPayload, WorldDoc } from './api'
import { ActionFields, AssetFields, LoreExtra, PageFields, TriggerFields } from './stage/PageForms'

type Kind = 'locations' | 'npcs' | 'items' | 'quests' | 'lore' | 'investigators' | 'vars' | 'scripts' | 'pages' | 'actions' | 'triggers' | 'assets'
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
  /** 素材重新生成 / 换图：直接改草稿，需要会话 id */
  sid?: string
  onPayload?: (p: SessionPayload) => void
  onError?: (e: unknown) => void
}) {
  const { doc, kind, id } = props
  const T = termsOf(doc.meta)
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
  const name = kind === 'meta' ? '剧本总览' : (d.name ?? d.title)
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
        <span className="label">{kindLabel(kind, doc.meta)}</span>
        <span className="mono mute">{kind === 'meta' ? '' : id}</span>
        <span className="spacer" />
        <button className="btn sm" type="button" onClick={() => props.onAsk(`${kindLabel(kind, doc.meta)}「${name}」(${kind === 'meta' ? 'meta' : id})`)}>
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
          <CoverField doc={doc} value={d.cover} onChange={(v) => set('cover', v)} readOnly={ro} />
          <label className="field">
            <span className="label">一局几名{T.character}</span>
            <select aria-label={`一局几名${T.character}`} value={d.party ?? 1} onChange={(e) => set('party', Number(e.target.value) > 1 ? Number(e.target.value) : null)} disabled={ro}>
              <option value={1}>1 名（开局时单选）</option>
              {[2, 3, 4].map((n) => (
                <option key={n} value={n}>
                  最多 {n} 名（一个玩家同时扮演，开局时多选）
                </option>
              ))}
            </select>
          </label>
          {text('premise', '前情 · 玩家可见', '开局前告诉玩家的委托与背景', 5)}
          {text('opening', '开场叙述', '试玩开始时的第一段文字', 4)}
          {text('guide', sp(`角色引导 · 玩家可见`), `开局时引导玩家自己创建${T.character}：可以扮演什么样的人、要想好什么（比如「你是来参加恋综的素人嘉宾：写下职业、性格和想找什么样的人」）。写了就默认让玩家自己建；不写就默认选剧本预设的${T.character}。`, 3)}
          {kpText('kp', sp(`剧本总览 · 仅${T.host}（每轮都给 AI）`), '真相、剧情流程、高潮与结局、主持要点。用自然语言写，AI 会自己理解。', 16)}
          {line('ruleset', '规则包')}
          <div className="grid2">
            {(['character', 'host'] as const).map((k) => (
              <label className="field" key={k}>
                <span className="label">叫法 · {k === 'character' ? '玩家扮演的' : '主持的 AI'}</span>
                <input
                  value={(d.terms as Record<string, string> | undefined)?.[k] ?? ''}
                  placeholder={k === 'character' ? '角色（CoC：调查员；综艺：嘉宾）' : '主持人（CoC：KP；综艺：导演）'}
                  maxLength={8}
                  readOnly={ro}
                  onChange={(e) => set('terms', { ...((d.terms as Record<string, string>) ?? {}), [k]: e.target.value || undefined })}
                />
              </label>
            ))}
          </div>
          {kpText('rules', sp(`规则说明 · 仅${T.host}（每轮都给 AI）`), '这套规则怎么用：什么时候检定、难度怎么定、孤注一掷的后果从哪来……接在平台的主持协议后面。', 10)}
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
          {kpText('kp', sp(`${T.host}说明 · 只给 AI 看`), '这里藏着什么、需要什么检定、会发生什么。直接写成句子。')}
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
              <option value="">{sp(`（未登场 · 由${T.host}安排出场）`)}</option>
              {locOptions}
            </select>
            <span className="hint">决定试玩时「在场的人」显示谁。之后的移动由 AI 通过引擎完成。</span>
          </label>
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" checked={!!d.known} onChange={(e) => set('known', e.target.checked)} disabled={ro} style={{ width: 'auto' }} />
            <span>{sp(`${T.character}一开始就能看到这个名字`)}</span>
            <span className="hint">{sp(`开局就认识他，或者名字本身就是外表称呼（「湿漉漉的人影」）时勾上。不勾的话，${T.character}只看到${T.host}按外表给的称呼，直到得知他的名字`)}</span>
          </label>
          {text('public', '玩家可见', '外貌、言行、第一印象——玩家一眼能知道的')}
          {kpText('kp', sp(`仅${T.host}与 AI 可见`), `秘密、动机、怎么扮演、什么情况下会松口、建议用什么检定。写成自然语言，不需要拆字段。对${T.character}的态度变化在游戏里由关系表记录。`, 12)}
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
                <option value="player">{T.character}随身</option>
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
          {kpText('kp', sp(`仅${T.host}`), '它意味着什么、怎样才能拿到')}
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
          {kpText('kp', sp(`仅${T.host}`), '真正的目标、什么时候算完成')}
        </>
      )}

      {kind === 'lore' && (
        <>
          {line('title', '标题')}
          <label className="field">
            <span className="label">触发词（逗号分隔）</span>
            <input value={(d.keys as string[]).join('，')} onChange={(e) => set('keys', e.target.value.split(/[,，]\s*/).filter(Boolean))} readOnly={ro} />
            <span className="hint">出现这些词（在哪里找见下面的「触发词在哪里找」）、并且满足使用条件时，才把这条注入给 AI。</span>
          </label>
          <div className="row">
            <label className="row" style={{ gap: 8 }}>
              <input type="checkbox" checked={d.always} onChange={(e) => set('always', e.target.checked)} disabled={ro} style={{ width: 'auto' }} />
              <span>常驻（每轮都注入）</span>
            </label>
            <select value={d.visibility} onChange={(e) => set('visibility', e.target.value)} disabled={ro} style={{ width: 'auto' }}>
              <option value="kp">{sp(`仅${T.host}`)}</option>
              <option value="public">玩家也可以知道</option>
            </select>
          </div>
          <LoreExtra doc={doc} d={d} set={set} readOnly={ro} />
          {text('content', '内容', '', 8)}
        </>
      )}

      {kind === 'pages' && <PageFields doc={doc} d={d} set={set} readOnly={ro} onAsk={props.onAsk} />}
      {kind === 'actions' && (
        <ActionFields doc={doc} d={d} set={set} readOnly={ro} json={(label, value, onChange, rows, hint) => (
          <>
            <JsonField label={label} value={value} onChange={onChange} readOnly={ro} rows={rows} />
            <span className="hint" style={{ marginTop: -6 }}>{hint}</span>
          </>
        )} />
      )}
      {kind === 'triggers' && (
        <TriggerFields doc={doc} d={d} set={set} readOnly={ro} json={(label, value, onChange, rows, hint) => (
          <>
            <JsonField label={label} value={value} onChange={onChange} readOnly={ro} rows={rows} />
            <span className="hint" style={{ marginTop: -6 }}>{hint}</span>
          </>
        )} />
      )}
      {kind === 'assets' && <AssetFields doc={doc} d={d} set={set} readOnly={ro} sid={props.sid} onPayload={props.onPayload} onError={props.onError} />}

      {kind === 'investigators' && (
        <>
          <div className="grid2">
            {line('name', '姓名')}
            {line('occupation', '职业')}
          </div>
          {text('public', '背景', '', 3)}
          <SheetFields defs={doc.vars.filter((v) => v.scope === 'character' && !v.copy)} values={d.values ?? {}} onChange={(v) => set('values', v)} readOnly={ro} />
          <span className="hint mute">角色卡上有哪些数值由规则包的「变量」决定（只列开局要填的；HP 上限这类按别的变量算出来的不用填）。</span>
        </>
      )}

      {kind === 'vars' && (
        <>
          <div className="grid2">
            {line('name', '名字')}
            <div className="grid2">
              <label className="field">
                <span className="label">属于</span>
                <select value={d.scope} onChange={(e) => set('scope', e.target.value)} disabled={ro} aria-label="属于">
                  <option value="character">每个{T.character}</option>
                  <option value="npc">每个 NPC</option>
                  <option value="game">整局</option>
                </select>
              </label>
              <label className="field">
                <span className="label">类型</span>
                <select value={d.type} onChange={(e) => set('type', e.target.value)} disabled={ro} aria-label="类型">
                  <option value="number">数字</option>
                  <option value="numbers">一组数字（技能表）</option>
                  <option value="tags">标签</option>
                  <option value="text">文字</option>
                  <option value="boolean">是 / 否</option>
                </select>
              </label>
            </div>
          </div>
          {text('description', sp(`更新规则 · 给${T.host}看`), sp(`什么时候变、怎么变。${T.host}每轮都能看到。`), 4)}
          <div className="grid2">
            <JsonField label="初值" value={d.initial} onChange={(v) => set('initial', v)} readOnly={ro} />
            <div className="grid2">
              <NumField label="下限" value={d.min} onChange={(v) => set('min', v)} readOnly={ro} />
              <NumField label="上限" value={d.max} onChange={(v) => set('max', v)} readOnly={ro} />
            </div>
          </div>
          <div className="grid2">
            <label className="field">
              <span className="label">谁能看到</span>
              <select value={d.visibility} onChange={(e) => set('visibility', e.target.value)} disabled={ro} aria-label="谁能看到">
                <option value="player">玩家（显示在角色卡上）</option>
                <option value="kp">{sp(`只有${T.host}`)}</option>
              </select>
            </label>
            <label className="field">
              <span className="label">显示成</span>
              <select value={d.display ?? ''} onChange={(e) => set('display', e.target.value || undefined)} disabled={ro} aria-label="显示成">
                <option value="">按类型</option>
                <option value="bar">进度条</option>
                <option value="value">数字</option>
                <option value="list">表</option>
                <option value="tags">标签</option>
                <option value="hidden">不显示</option>
              </select>
            </label>
          </div>
          <div className="grid2">
            {line('format', '上下文里的写法（{name} {value} {max}）')}
            <div className="row">
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={!!d.context} onChange={(e) => set('context', e.target.checked)} disabled={ro} />
                <span>{sp(`每轮给${T.host}看当前值`)}</span>
              </label>
              <label className="row" style={{ gap: 6 }}>
                <input type="checkbox" checked={!!d.kpEditable} onChange={(e) => set('kpEditable', e.target.checked)} disabled={ro} />
                <span>{sp(`${T.host}可以直接改`)}（set_var）</span>
              </label>
            </div>
          </div>
        </>
      )}

      {kind === 'scripts' && (
        <>
          <div className="grid2">
            {line('name', '名字')}
            <div className="grid2">
              <label className="field">
                <span className="label">种类</span>
                <select value={d.kind} onChange={(e) => set('kind', e.target.value)} disabled={ro} aria-label="种类">
                  <option value="tool">{sp(`工具（${T.host}调用）`)}</option>
                  <option value="hook">自动运行</option>
                  <option value="lib">共用函数</option>
                </select>
              </label>
              {d.kind === 'hook' ? (
                <label className="field">
                  <span className="label">什么时候</span>
                  <select value={d.on ?? ''} onChange={(e) => set('on', e.target.value || undefined)} disabled={ro} aria-label="什么时候">
                    <option value="">（未设置）</option>
                    <option value="turn_end">每回合结束</option>
                    <option value="time">时间推进后</option>
                    <option value="enter">{T.character}进入地点后</option>
                  </select>
                </label>
              ) : (
                line('label', '执行时的提示（{参数}）')
              )}
            </div>
          </div>
          {text('description', d.kind === 'tool' ? sp(`说明 · 给${T.host}看（什么时候用）`) : '说明', '', 3)}
          {d.kind === 'tool' && <JsonField label="参数（JSON：名字 → { type, description, optional, default, min, max, values }）" value={d.params} onChange={(v) => set('params', v ?? {})} readOnly={ro} rows={6} />}
          <label className="field">
            <span className="label">代码（JavaScript）</span>
            <textarea className="code" rows={18} spellCheck={false} value={d.code ?? ''} onChange={(e) => set('code', e.target.value)} readOnly={ro} aria-label="代码" />
            <span className="hint">
              在沙箱里运行。能用：input、player(id)、players()、npc(id)、get / set(主人, 变量, 值)、die(n)、roll('1d6')、emit(事件)、reject(原因)、console.log。{sp(`工具用 return 返回给${T.host}的结果文字。`)}
            </span>
          </label>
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

/** 角色卡数值：按规则包的角色变量逐项填 */
export function SheetFields({ defs, values, onChange, readOnly }: { defs: { id: string; name: string; type: string; initial?: unknown }[]; values: Record<string, any>; onChange: (v: Record<string, any>) => void; readOnly?: boolean }) {
  if (!defs.length) return <span className="hint mute">这套规则没有角色数值。</span>
  const put = (k: string, v: unknown) => onChange({ ...values, [k]: v })
  const lists = defs.filter((x) => x.type === 'numbers')
  const rest = defs.filter((x) => x.type !== 'numbers')
  return (
    <>
      {lists.length > 0 && (
        <div className="grid2">
          {lists.map((x) => (
            <StatsField key={x.id} label={x.name} value={values[x.id] ?? (x.initial as Record<string, number>) ?? {}} onChange={(v) => put(x.id, v)} readOnly={readOnly} />
          ))}
        </div>
      )}
      <div className="row">
        {rest.map((x) => {
          const v = values[x.id] ?? x.initial
          if (x.type === 'boolean')
            return (
              <label className="row" key={x.id} style={{ gap: 6 }}>
                <input type="checkbox" checked={!!v} onChange={(e) => put(x.id, e.target.checked)} disabled={readOnly} />
                <span>{x.name}</span>
              </label>
            )
          return (
            <label className="field" key={x.id} style={{ width: x.type === 'number' ? 110 : 220 }}>
              <span className="label">{x.name}</span>
              <input
                type={x.type === 'number' ? 'number' : 'text'}
                aria-label={x.name}
                value={x.type === 'tags' ? ((v as string[]) ?? []).join('，') : String(v ?? '')}
                readOnly={readOnly}
                onChange={(e) => put(x.id, x.type === 'number' ? Number(e.target.value) : x.type === 'tags' ? e.target.value.split(/[,，、]\s*/).filter(Boolean) : e.target.value)}
              />
            </label>
          )
        })}
      </div>
    </>
  )
}

function NumField({ label, value, onChange, readOnly }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; readOnly?: boolean }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <input type="number" aria-label={label} value={value ?? ''} readOnly={readOnly} onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))} />
    </label>
  )
}

/** JSON 值：失焦时解析，不合法就标红、不提交 */
function JsonField({ label, value, onChange, readOnly, rows = 2 }: { label: string; value: unknown; onChange: (v: unknown) => void; readOnly?: boolean; rows?: number }) {
  const show = (v: unknown) => (v === undefined ? '' : JSON.stringify(v, null, rows > 2 ? 2 : undefined))
  const [t, setT] = useState(() => show(value))
  const [bad, setBad] = useState(false)
  useEffect(() => {
    setT(show(value))
    setBad(false)
  }, [JSON.stringify(value)])
  return (
    <label className="field">
      <span className="label">{label}</span>
      <textarea
        className="code"
        rows={rows}
        aria-label={label}
        value={t}
        readOnly={readOnly}
        style={bad ? { borderColor: '#b5483b' } : undefined}
        onChange={(e) => setT(e.target.value)}
        onBlur={() => {
          if (!t.trim()) return onChange(undefined)
          try {
            onChange(JSON.parse(t))
            setBad(false)
          } catch {
            setBad(true)
          }
        }}
      />
      {bad && <span className="hint">不是合法的 JSON</span>}
    </label>
  )
}

/** 封面：从素材里挑一张（剧本列表的卡片上显示）。素材在「素材」一栏上传或生成，也可以让 Agent 画一张 */
function CoverField({ doc, value, onChange, readOnly }: { doc: WorldDoc; value?: string | null; onChange: (v: string | null) => void; readOnly?: boolean }) {
  const pics = doc.assets.filter((a) => !a.layer)
  const cur = value ? doc.assets.find((a) => a.id === value) : undefined
  return (
    <div className="field cover-field">
      <span className="label">封面 · 剧本列表的卡片上显示（竖图 3:4 最合适）</span>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="cover-thumb">{cur ? <img src={`/api/blobs/${cur.hash}`} alt={cur.name} /> : <span className="mute">无</span>}</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minWidth: 0 }}>
          <select aria-label="封面" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} disabled={readOnly}>
            <option value="">不用封面</option>
            {pics.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}（{a.id}）
              </option>
            ))}
          </select>
          <span className="hint mute">{pics.length ? '从素材里选一张。' : '还没有素材。'}想要新的封面：在「素材」里上传或生成一张，或者让 Agent 画一张。</span>
        </div>
      </div>
    </div>
  )
}
