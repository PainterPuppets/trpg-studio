// 编辑器里页面、动作、素材的表单，以及世界书和动作共用的「条件」编辑。
// 页面：左边是代码，右边是沙箱里的实时预览；在预览里点一个元素就选中它，可以直接交给 Agent。
import { pageRefs } from '@trpg/schema'
import { useEffect, useMemo, useRef, useState } from 'react'

import type { SessionPayload, WorldDoc } from '../api'
import { PageFrame } from './PageFrame'
import type { ChatMsg, StageState } from './srcdoc'

type Rec = Record<string, any>
type Cond = { var: string; op: string; value: unknown }

/** 素材 id → 图片地址 */
export const assetUrls = (doc: WorldDoc) => Object.fromEntries(doc.assets.map((a) => [a.id, `/api/blobs/${a.hash}`]))

/** 预览用的状态：变量取初始值，什么动作都没做过 */
const previewState = (doc: WorldDoc): StageState => ({
  vars: Object.fromEntries(doc.vars.filter((v) => v.scope === 'game').map((v) => [v.id, v.initial])),
  items: [],
  done: [],
  turn: 0,
  day: doc.meta.startDay,
  time: `${String(Math.floor(doc.meta.startHour)).padStart(2, '0')}:${String(Math.round((doc.meta.startHour % 1) * 60)).padStart(2, '0')}`,
  here: { id: doc.meta.startLocation, name: doc.locations.find((l) => l.id === doc.meta.startLocation)?.name ?? doc.meta.startLocation },
  present: doc.npcs.filter((n) => n.location === doc.meta.startLocation).map((n) => ({ id: n.id, name: n.name })),
  npcs: Object.fromEntries(doc.npcs.map((n) => [n.id, { name: n.name, location: n.location, vars: Object.fromEntries(doc.vars.filter((v) => v.scope === 'npc' && v.visibility === 'player').map((v) => [v.id, v.initial ?? 0])) }])),
  varNames: Object.fromEntries(doc.vars.filter((v) => v.visibility === 'player' && v.display !== 'hidden').map((v) => [v.id, v.name])),
})

/** 条件：变量或动作 id + 比较 + 值。动作 id 的值是「做过没有」。params：带参数的动作的参数名（可以写 npc.{who}.hunger） */
export function CondField({ doc, label, hint, value, onChange, readOnly, params = [] }: { doc: WorldDoc; label: string; hint: string; value: Cond[]; onChange: (v: Cond[]) => void; readOnly?: boolean; params?: string[] }) {
  const charVars = doc.vars.filter((v) => v.scope === 'character')
  const npcVars = doc.vars.filter((v) => v.scope === 'npc')
  const npcOpts = [...params.map((p) => ({ id: `{${p}}`, name: `参数 ${p} 选的人` })), ...doc.npcs].flatMap((n) => npcVars.map((v) => ({ id: `npc.${n.id}.${v.id}`, name: `${n.name}的${v.name}` })))
  const known = new Set([...doc.vars.filter((v) => v.scope === 'game').map((v) => v.id), ...charVars.flatMap((v) => [v.id, `player.${v.id}`]), ...npcOpts.map((o) => o.id), ...doc.actions.map((a) => a.id), ...doc.triggers.map((t) => t.id)])
  const parse = (s: string): unknown => (s === 'true' ? true : s === 'false' ? false : s.trim() !== '' && !Number.isNaN(Number(s)) ? Number(s) : s)
  const put = (i: number, c: Partial<Cond>) => onChange(value.map((x, j) => (j === i ? { ...x, ...c } : x)))
  return (
    <div className="field">
      <span className="label">{label}</span>
      {value.map((c, i) => (
        <div className="row" key={i} style={{ gap: 6 }}>
          <select value={c.var} onChange={(e) => put(i, { var: e.target.value })} disabled={readOnly} aria-label="条件变量" style={{ flex: 2 }}>
            {!known.has(c.var) && <option value={c.var}>{c.var}（不存在）</option>}
            <optgroup label="变量">
              {doc.vars.filter((v) => v.scope === 'game').map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </optgroup>
            {charVars.length > 0 && (
              <optgroup label="玩家角色的变量">
                {charVars.map((v) => (
                  <option key={v.id} value={`player.${v.id}`}>
                    {v.name}
                  </option>
                ))}
              </optgroup>
            )}
            {npcOpts.length > 0 && (
              <optgroup label="每个角色的变量">
                {npcOpts.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="做过的动作">
              {doc.actions.map((a) => (
                <option key={a.id} value={a.id}>
                  已{a.name}
                </option>
              ))}
            </optgroup>
            {doc.triggers.length > 0 && (
              <optgroup label="触发过的触发器">
                {doc.triggers.map((t) => (
                  <option key={t.id} value={t.id}>
                    已触发：{t.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
          <select value={c.op} onChange={(e) => put(i, { op: e.target.value })} disabled={readOnly} aria-label="比较" style={{ width: 70 }}>
            {['=', '!=', '>', '>=', '<', '<='].map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          <input value={String(c.value)} onChange={(e) => put(i, { value: parse(e.target.value) })} readOnly={readOnly} aria-label="值" style={{ flex: 1 }} />
          {!readOnly && (
            <button className="btn sm ghost" type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="删除条件">
              ✕
            </button>
          )}
        </div>
      ))}
      {!readOnly && (
        <div className="row">
          <button className="btn sm" type="button" onClick={() => onChange([...value, { var: doc.vars.find((v) => v.scope === 'game')?.id ?? doc.actions[0]?.id ?? '', op: '=', value: true }])}>
            ＋ 条件
          </button>
        </div>
      )}
      <span className="hint">{hint}</span>
    </div>
  )
}

export function LoreExtra({ doc, d, set, readOnly }: { doc: WorldDoc; d: Rec; set: (k: string, v: unknown) => void; readOnly?: boolean }) {
  return (
    <>
      <CondField doc={doc} label="使用条件（全部满足才注入）" hint="比如「已放下夜宵」= true：玩家在客厅放下夜宵之后，这条才可能进入阿柚的上下文。常驻条目也要满足条件。" value={d.when ?? []} onChange={(v) => set('when', v)} readOnly={readOnly} />
      <div className="row">
        <label className="field" style={{ flex: 1 }}>
          <span className="label">触发词在哪里找</span>
          <select value={d.scan ?? 'recent'} onChange={(e) => set('scan', e.target.value)} disabled={readOnly}>
            <option value="recent">玩家这句话，加最近两轮对话和在场的名字</option>
            <option value="input">只看玩家这一句</option>
          </select>
        </label>
      </div>
    </>
  )
}

export function PageFields({ doc, d, set, readOnly, onAsk }: { doc: WorldDoc; d: Rec; set: (k: string, v: unknown) => void; readOnly?: boolean; onAsk: (label: string) => void }) {
  // 预览跟着代码走，但停手 300ms 再刷新，免得每个字都重建 iframe
  const [shown, setShown] = useState<string>(d.html ?? '')
  useEffect(() => {
    const t = setTimeout(() => setShown(d.html ?? ''), 300)
    return () => clearTimeout(t)
  }, [d.html])
  const [picked, setPicked] = useState<{ el: string | null; part: string | null; tag: string | null; text: string } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => setErr(null), [shown])
  const npc = doc.npcs.find((n) => n.id === d.npc)
  const refs = useMemo(() => {
    const r = pageRefs(shown)
    const ids = (xs: { id: string }[]) => [...new Set(xs.map((x) => x.id))]
    return { actions: ids(r.actions), pages: ids(r.pages), assets: ids(r.assets) }
  }, [shown])
  const sample: ChatMsg[] = useMemo(
    () =>
      d.kind === 'chat'
        ? [
            ...(doc.meta.opening ? doc.meta.opening.split(/\n{2,}/).map((t, i) => ({ id: `o${i}`, role: 'npc' as const, text: t.trim() })) : []),
            { id: 'u', role: 'user', text: '（玩家的消息）' },
            { id: 'n', role: 'notice', text: '你把夜宵放在了客厅桌上' },
          ]
        : [],
    [d.kind, doc.meta.opening],
  )
  const ask = () => {
    if (!picked?.el) return
    const part = picked.part ? doc.pages.find((x) => x.id === picked.part) : undefined
    onAsk(part ? `页面片段「${part.name}」(${part.id}) 的元素 data-el="${picked.el}"（<${picked.tag}>${picked.text ? `「${picked.text}」` : ''}；在页面「${d.name}」的预览里选中，改片段会影响所有引用它的页面）` : `页面「${d.name}」(${d.id}) 的元素 data-el="${picked.el}"（<${picked.tag}>${picked.text ? `「${picked.text}」` : ''}）`)
  }
  return (
    <>
      <div className="grid2">
        <label className="field">
          <span className="label">名称</span>
          <input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} readOnly={readOnly} aria-label="名称" />
        </label>
        <label className="field">
          <span className="label">类型</span>
          <select value={d.kind} onChange={(e) => set('kind', e.target.value)} disabled={readOnly} aria-label="页面类型">
            <option value="chat">对话页（私信）：玩家在这里和角色聊天</option>
            <option value="scene">场景页：可以点的地方，触发动作</option>
            <option value="part">页面片段：多个页面共用的部分，用 &lt;studio-part&gt; 引用</option>
          </select>
        </label>
      </div>
      <div className="row">
        {d.kind === 'chat' && (
          <label className="field" style={{ flex: 1 }}>
            <span className="label">和谁对话</span>
            <select value={d.npc ?? ''} onChange={(e) => set('npc', e.target.value || null)} disabled={readOnly} aria-label="对话对象">
              <option value="">（选择角色）</option>
              {doc.npcs.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {d.kind === 'scene' && (
          <label className="field" style={{ flex: 1 }}>
            <span className="label">是哪个地点的画面</span>
            <select value={d.place ?? ''} onChange={(e) => set('place', e.target.value || null)} disabled={readOnly} aria-label="所属地点">
              <option value="">（不属于地点：手机、菜单这类拿在手里的界面）</option>
              {doc.locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {d.kind === 'chat' && (
          <label className="field" style={{ width: 150 }}>
            <span className="label">每条消息过去</span>
            <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
              <input type="number" min={0} max={240} value={d.minutes ?? 0} onChange={(e) => set('minutes', Math.max(0, Number(e.target.value) || 0))} readOnly={readOnly} aria-label="每条消息过去几分钟" />
              <span className="dim">分钟</span>
            </div>
          </label>
        )}
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={!!d.start} onChange={(e) => set('start', e.target.checked)} disabled={readOnly} />
          开局停在这一页
        </label>
      </div>
      <label className="field">
        <span className="label">说明 · 给 AI 看</span>
        <textarea rows={2} value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} readOnly={readOnly} aria-label="页面说明" />
        <span className="hint">玩家在这一页时，这段话会写进主持模型的上下文（比如对话页的回复风格）。</span>
      </label>

      <div className="pageedit">
        <div className="pageedit-preview">
          <div className="pageedit-phone">
            <PageFrame
              html={shown}
              init={{ page: d.id, kind: d.kind, state: previewState(doc), assets: assetUrls(doc), npc: npc ? { id: npc.id, name: npc.name } : null, mode: 'edit' }}
              state={previewState(doc)}
              chat={d.kind === 'chat' ? { messages: sample, busy: false } : undefined}
              parts={Object.fromEntries(doc.pages.filter((x) => x.kind === 'part').map((x) => [x.id, x.html]))}
              highlight={picked?.el ?? null}
              on={{ select: setPicked, error: setErr }}
              title={`${d.name} 预览`}
            />
          </div>
          <div className="pageedit-pick" data-testid="picked-element">
            {picked?.el ? (
              <>
                <span>
                  选中 <code>{picked.el}</code> <span className="mute">&lt;{picked.tag}&gt; {picked.text}</span>
                  {picked.part && <span className="chip">来自片段 {doc.pages.find((x) => x.id === picked.part)?.name ?? picked.part}</span>}
                </span>
                <button className="btn sm" type="button" onClick={ask}>
                  @ 交给 Agent
                </button>
              </>
            ) : (
              <span className="mute">在预览里点一个带虚线框的元素，选中它交给 Agent 修改。</span>
            )}
          </div>
          {err && <span className="hint" style={{ color: '#e2a59a' }}>页面脚本出错：{err}</span>}
        </div>
        <label className="field pageedit-code">
          <span className="label">页面 HTML</span>
          <textarea className="code" spellCheck={false} value={d.html ?? ''} onChange={(e) => set('html', e.target.value)} readOnly={readOnly} aria-label="页面 HTML" />
          <span className="hint">
            data-el 给元素起名（方便选中和引用）；data-action="动作id" 点了执行动作；data-goto="页面id" 跳页；data-show-if / data-hide-if 按状态显示；图片写 asset:素材id。脚本里可用 studio.act / goto / state / chat。
            {d.kind === 'chat' && ' 留空就用默认的聊天外壳。'}
          </span>
        </label>
      </div>
      {(refs.actions.length > 0 || refs.pages.length > 0 || refs.assets.length > 0) && (
        <div className="field">
          <span className="label">这一页用到</span>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
            {refs.actions.map((a) => (
              <span key={a} className={`chip ${doc.actions.some((x) => x.id === a) ? '' : 'red'}`}>动作 {doc.actions.find((x) => x.id === a)?.name ?? `${a}（不存在）`}</span>
            ))}
            {refs.pages.map((p) => (
              <span key={p} className={`chip ${doc.pages.some((x) => x.id === p) ? '' : 'red'}`}>跳到 {doc.pages.find((x) => x.id === p)?.name ?? `${p}（不存在）`}</span>
            ))}
            {refs.assets.map((a) => (
              <span key={a} className={`chip ${doc.assets.some((x) => x.id === a) ? '' : 'red'}`}>素材 {doc.assets.find((x) => x.id === a)?.name ?? `${a}（不存在）`}</span>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

const EFFECT_HINT =
  '每一项是一个效果：{"do":"set","var":"变量","value":true}、{"do":"add","var":"favor","value":5}、{"do":"give","item":"物品"}、{"do":"take","item":"物品"}、{"do":"event","text":"你把夜宵放在了客厅桌上","pages":["dm"]}、{"do":"message","page":"dm","prompt":"阿柚下播了，想约玩家吃夜宵但不好意思直说"}（对方主动发消息；写 text 就原样发）、{"do":"move","npc":"ayou","to":"flat"}（角色走到某个地点）、{"do":"go","to":"wilds"}（玩家角色走过去）、{"do":"show","page":"letter"}（给玩家看一个页面，"page":null 收起）、{"do":"script","script":"脚本 id"}（随机、算式、遍历所有人写成脚本）、{"do":"time","minutes":30}、{"do":"end","title":"结局名","epilogue":"尾声"}。变量可以写 player.hp、npc.mom.hunger，带参数时 npc.{who}.hunger；set / add 加 "roll":"1d6" 就用掷出来的数；文字里 {who} 换成参数的值，{who.name} 换成名字。event 的文字会出现在 pages 指定的页面上（比如私信里的一行提示），并在下一轮对话时告诉 AI。'
const PARAM_HINT = '做的时候要选的东西，例如 {"who":{"type":"enum","values":["mom","kid"],"description":"给谁"}}。页面上写 data-arg-who="mom"，或 studio.act(id, { who: "mom" })；效果和条件里写 {who}。不需要就留 {}。'

export function ActionFields({ doc, d, set, readOnly, json }: { doc: WorldDoc; d: Rec; set: (k: string, v: unknown) => void; readOnly?: boolean; json: (label: string, value: unknown, onChange: (v: unknown) => void, rows: number, hint: string) => React.ReactNode }) {
  const usedBy = doc.pages.filter((p) => pageRefs(p.html).actions.some((r) => r.id === d.id))
  return (
    <>
      <label className="field">
        <span className="label">名称</span>
        <input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} readOnly={readOnly} aria-label="名称" />
      </label>
      <label className="field">
        <span className="label">说明 · 给 AI 看</span>
        <textarea rows={2} value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} readOnly={readOnly} aria-label="动作说明" />
      </label>
      <label className="row" style={{ gap: 8 }}>
        <input type="checkbox" style={{ width: 'auto' }} checked={!!d.once} onChange={(e) => set('once', e.target.checked)} disabled={readOnly} />
        只能做一次
      </label>
      <div className="field">
        <span className="label">谁能做</span>
        <div className="row" style={{ gap: 12 }}>
          {[{ id: 'player', name: '玩家' }, { id: 'host', name: '主持人自己' }, { id: 'npc', name: '任何角色' }, ...doc.npcs].map((n) => {
            const by: string[] = d.by ?? ['player']
            return (
              <label key={n.id} className="row" style={{ gap: 6 }}>
                <input type="checkbox" style={{ width: 'auto' }} checked={by.includes(n.id)} disabled={readOnly} onChange={(e) => set('by', e.target.checked ? [...by, n.id] : by.filter((x) => x !== n.id))} />
                {n.name}
              </label>
            )
          })}
        </div>
        <span className="hint">玩家：在画面上点，或者玩家在对话里说了要做、主持人替他执行。主持人自己：按剧情需要执行，不用等玩家开口（给玩家看一封信）。任何角色：包括主持人临场加的路人。具体的角色：主持人扮演他时，他自己去做。</span>
      </div>
      {(d.by ?? ['player']).includes('player') && (
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={!!d.manual} onChange={(e) => set('manual', e.target.checked)} disabled={readOnly} />
          只能玩家亲手点（主持人不能替玩家执行，比如结局选择、花钱）
        </label>
      )}
      {json('参数（JSON，可以不写）', d.params ?? {}, (v) => set('params', v ?? {}), 3, PARAM_HINT)}
      <CondField doc={doc} label="什么时候能做（全部满足）" hint="不满足时页面上点了会提示「现在做不了」，状态不变。" value={d.when ?? []} onChange={(v) => set('when', v)} readOnly={readOnly} params={Object.keys(d.params ?? {})} />
      {json('效果（JSON 数组，由引擎执行，不经过 AI）', d.effects, (v) => set('effects', v ?? []), 8, EFFECT_HINT)}
      <div className="field">
        <span className="label">哪些页面触发它</span>
        <div className="row" style={{ gap: 6 }}>{usedBy.length ? usedBy.map((p) => <span key={p.id} className="chip">{p.name}</span>) : <span className="mute">还没有页面用到它</span>}</div>
      </div>
    </>
  )
}

/** 触发器：什么时候（条件 + 到点时间）、做什么（效果，主动消息也在这里） */
export function TriggerFields({ doc, d, set, readOnly, json }: { doc: WorldDoc; d: Rec; set: (k: string, v: unknown) => void; readOnly?: boolean; json: (label: string, value: unknown, onChange: (v: unknown) => void, rows: number, hint: string) => React.ReactNode }) {
  const usedIn = doc.triggers.filter((t) => t.id !== d.id && t.when.some((c) => c.var === d.id))
  return (
    <>
      <label className="field">
        <span className="label">名称</span>
        <input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} readOnly={readOnly} aria-label="名称" />
      </label>
      <label className="field">
        <span className="label">说明 · 给 AI 看</span>
        <textarea rows={2} value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} readOnly={readOnly} aria-label="触发器说明" />
      </label>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ width: 170 }}>
          <span className="label">到点（游戏时间）</span>
          <input type="time" value={d.at ?? ''} onChange={(e) => set('at', e.target.value || null)} readOnly={readOnly} aria-label="到点时间" />
        </label>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={d.every === 'day'} onChange={(e) => set('every', e.target.checked ? 'day' : null)} disabled={readOnly || !d.at} />
          每天到点都触发
        </label>
        {d.every !== 'day' && (
          <label className="row" style={{ gap: 8 }}>
            <input type="checkbox" style={{ width: 'auto' }} checked={d.once !== false} onChange={(e) => set('once', e.target.checked)} disabled={readOnly} />
            只触发一次
          </label>
        )}
      </div>
      <span className="hint" style={{ marginTop: -6 }}>
        开局是 {String(Math.floor(doc.meta.startHour)).padStart(2, '0')}:{String(Math.round((doc.meta.startHour % 1) * 60)).padStart(2, '0')}，填的钟点按开局之后第一次到算（填 01:00 就是当晚的凌晨一点）。不填 = 不看时间。游戏时间靠对话页的「每条消息过去几分钟」、动作的 time 效果和主持人推进。
      </span>
      <CondField doc={doc} label="条件（全部满足）" hint="变量、做过的动作、触发过的触发器都可以作条件。引擎在玩家点了动作、换了页面、每一回合之后检查。" value={d.when ?? []} onChange={(v) => set('when', v)} readOnly={readOnly} />
      {json('效果（JSON 数组，由引擎执行）', d.effects, (v) => set('effects', v ?? []), 8, EFFECT_HINT)}
      {usedIn.length > 0 && (
        <div className="field">
          <span className="label">以它为条件的触发器</span>
          <div className="row" style={{ gap: 6 }}>
            {usedIn.map((t) => (
              <span key={t.id} className="chip">
                {t.name}
              </span>
            ))}
          </div>
        </div>
      )}
    </>
  )
}

/** 素材：预览、名字、画面描述；可以重新生成或换一张图（都直接改草稿） */
export function AssetFields({ doc, d, set, readOnly, sid, onPayload, onError }: { doc: WorldDoc; d: Rec; set: (k: string, v: unknown) => void; readOnly?: boolean; sid?: string; onPayload?: (p: SessionPayload) => void; onError?: (e: unknown) => void }) {
  const [busy, setBusy] = useState<string | null>(null)
  const [aspect, setAspect] = useState(d.width && d.height && d.width > d.height ? '16:9' : '9:16')
  const file = useRef<HTMLInputElement>(null)
  const usedBy = doc.pages.filter((p) => pageRefs(p.html).assets.some((r) => r.id === d.id))
  const layer = d.layer as { of: string; left: number; top: number; width: number } | undefined
  const base = layer ? doc.assets.find((x) => x.id === layer.of) : undefined
  const [what, setWhat] = useState('')
  const [layerName, setLayerName] = useState('')
  const makeLayer = () =>
    run('layer', () => fetch(`/api/sessions/${sid}/assets/layer`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: d.id, name: layerName.trim() || `${d.name} · 图层`, what }) })).then((ok) => {
      if (!ok) return
      setWhat('')
      setLayerName('')
    })
  const run = async (what: string, f: () => Promise<Response>) => {
    setBusy(what)
    try {
      const r = await f()
      const j = await r.json()
      if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
      onPayload?.(j)
      return true
    } catch (e) {
      onError?.(e)
      return false
    } finally {
      setBusy(null)
    }
  }
  const regenerate = () =>
    run('generate', () => fetch(`/api/sessions/${sid}/assets/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: d.id, name: d.name, prompt: d.prompt, alt: d.alt, aspect }) }))
  const upload = (f: File) => {
    const fd = new FormData()
    fd.append('file', f)
    fd.append('id', d.id)
    fd.append('name', d.name)
    return run('upload', () => fetch(`/api/sessions/${sid}/assets/upload`, { method: 'POST', body: fd }))
  }
  return (
    <>
      <div className="assetview">
        {layer && base ? (
          <div className="layerview" data-testid="layer-preview">
            <img src={`/api/blobs/${base.hash}`} alt={base.name} />
            <img src={`/api/blobs/${d.hash}`} alt={d.name} style={{ position: 'absolute', left: `${layer.left}%`, top: `${layer.top}%`, width: `${layer.width}%` }} />
          </div>
        ) : (
          <img src={`/api/blobs/${d.hash}`} alt={d.alt ?? d.name} />
        )}
        <span className="mute mono" style={{ fontSize: 12 }}>
          {d.file} · {d.width && d.height ? `${d.width}×${d.height}` : d.mime}
        </span>
        {layer && (
          <span className="hint">
            图层：叠在「{base?.name ?? layer.of}」上，left {layer.left}% · top {layer.top}% · width {layer.width}%。页面里放在原图的同一个容器里：
            <code className="mono">{`<img src="asset:${d.id}" style="position:absolute;left:${layer.left}%;top:${layer.top}%;width:${layer.width}%" data-show-if="…">`}</code>
          </span>
        )}
      </div>
      <div className="grid2">
        <label className="field">
          <span className="label">名称</span>
          <input value={d.name ?? ''} onChange={(e) => set('name', e.target.value)} readOnly={readOnly} aria-label="名称" />
        </label>
        <label className="field">
          <span className="label">在页面里引用</span>
          <input value={`asset:${d.id}`} readOnly className="mono" aria-label="引用写法" />
        </label>
      </div>
      <label className="field">
        <span className="label">画面描述 · 给 AI 看</span>
        <textarea rows={3} value={d.alt ?? ''} onChange={(e) => set('alt', e.target.value)} readOnly={readOnly} aria-label="画面描述" />
        <span className="hint">图里有什么、东西大概在哪（比如「茶几在画面中下方」）。Agent 放按钮时靠这段话和看图来定位置。</span>
      </label>
      <label className="field">
        <span className="label">生图提示词</span>
        <textarea rows={4} value={d.prompt ?? ''} onChange={(e) => set('prompt', e.target.value)} readOnly={readOnly} aria-label="生图提示词" />
      </label>
      {!readOnly && sid && (
        <div className="row">
          <select value={aspect} onChange={(e) => setAspect(e.target.value)} style={{ width: 'auto' }} aria-label="画幅">
            <option value="9:16">竖屏 9:16</option>
            <option value="16:9">横屏 16:9</option>
            <option value="1:1">方形 1:1</option>
          </select>
          <button className="btn" type="button" disabled={!!busy || !(d.prompt ?? '').trim()} onClick={() => void regenerate()}>
            {busy === 'generate' ? '生成中…（几十秒）' : '按提示词重新生成'}
          </button>
          <button className="btn" type="button" disabled={!!busy} onClick={() => file.current?.click()}>
            {busy === 'upload' ? '上传中…' : '换一张图'}
          </button>
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])} />
        </div>
      )}
      {!readOnly && sid && !layer && (
        <div className="field">
          <span className="label">从这张图生成图层</span>
          <span className="hint">让图像模型在这张图上只改一处（放上一样东西、打开电视、灯亮起来），抠出改动的那块做成透明图层。页面里叠在原图上，配合 data-show-if 按状态显示。</span>
          <textarea rows={2} value={what} onChange={(e) => setWhat(e.target.value)} placeholder="改哪一处、改成什么样，例如：在画面中下方的矮茶几上放一盒打开的炒粉和一罐没有商标的冰饮料" aria-label="图层要改什么" />
          <div className="row">
            <input value={layerName} onChange={(e) => setLayerName(e.target.value)} placeholder={`图层名字（默认「${d.name} · 图层」）`} aria-label="图层名字" style={{ flex: 1 }} />
            <button className="btn" type="button" disabled={!!busy || what.trim().length < 4} onClick={() => void makeLayer()}>
              {busy === 'layer' ? '生成中…（几十秒）' : '生成图层'}
            </button>
          </div>
        </div>
      )}
      <div className="field">
        <span className="label">哪些页面用到它</span>
        <div className="row" style={{ gap: 6 }}>{usedBy.length ? usedBy.map((p) => <span key={p.id} className="chip">{p.name}</span>) : <span className="mute">还没有页面用到它</span>}</div>
      </div>
    </>
  )
}

/** 新素材：上传一张图，或写提示词让图像模型生成 */
export function NewAsset({ sid, onPayload, onError, onCreated }: { sid: string; onPayload: (p: SessionPayload) => void; onError: (e: unknown) => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [aspect, setAspect] = useState('9:16')
  const [busy, setBusy] = useState(false)
  const file = useRef<HTMLInputElement>(null)
  const done = async (r: Response) => {
    const j = await r.json()
    if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`)
    onPayload(j)
    onCreated(j.id)
  }
  const go = async (f: () => Promise<Response>) => {
    setBusy(true)
    try {
      await done(await f())
    } catch (e) {
      onError(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className={`form ${busy ? 'busy' : ''}`}>
      <span className="label">新素材</span>
      <label className="field">
        <span className="label">名称</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="客厅背景" aria-label="素材名称" />
      </label>
      <label className="field">
        <span className="label">生图提示词</span>
        <textarea rows={5} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="深夜的合租客厅，暖色落地灯，矮茶几在画面中下方……" aria-label="生图提示词" />
        <span className="hint">会自动加上「原创、不出现已有作品角色、不要文字水印」的要求。</span>
      </label>
      <div className="row">
        <select value={aspect} onChange={(e) => setAspect(e.target.value)} style={{ width: 'auto' }} aria-label="画幅">
          <option value="9:16">竖屏 9:16</option>
          <option value="16:9">横屏 16:9</option>
          <option value="1:1">方形 1:1</option>
        </select>
        <button className="btn primary" type="button" disabled={busy || !name.trim() || prompt.trim().length < 4} onClick={() => go(() => fetch(`/api/sessions/${sid}/assets/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.trim(), prompt, aspect }) }))}>
          {busy ? '处理中…' : '生成'}
        </button>
        <span className="mute">或</span>
        <button className="btn" type="button" disabled={busy} onClick={() => file.current?.click()}>
          上传图片
        </button>
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (!f) return
            const fd = new FormData()
            fd.append('file', f)
            if (name.trim()) fd.append('name', name.trim())
            void go(() => fetch(`/api/sessions/${sid}/assets/upload`, { method: 'POST', body: fd }))
          }}
        />
      </div>
    </div>
  )
}
