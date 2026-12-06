// 试玩：左侧场景/出口/在场的人，中间叙事（useChat 流式），右侧调查员。两侧栏都能收起。
// 手机上是聊天应用的样子：叙事占满屏，输入框贴底，两侧栏变成抽屉，KP 视角是底部面板。
// KP 视角（关系表、工具调用、上下文）只给创作者看。
import { useChat } from '@ai-sdk/react'
import { sp } from '@trpg/schema'
import { DefaultChatTransport } from 'ai'
import { useEffect, useRef, useState } from 'react'

import { get, type KpPayload, patch, type PlayMessage, type PlayPayload, type PlayTurn, post, type PubEvent } from './api'
import { isSendKey, ScrollToBottom, useAutosize, useCoarse, useIsMobile, useStickToBottom } from './chat-ui'
import { Header, navigate, NotConnected, useMode, useToast } from './shell'
import { StagePlay } from './stage/StagePlay'

type View = PlayPayload['view']

/** 回合 → useChat 的消息：玩家输入一条、KP 一条（id = turn-序号，和服务端流的 messageId 一致） */
function toMessages(turns: PlayTurn[]): PlayMessage[] {
  return turns.flatMap((t): PlayMessage[] => [
    ...(t.input ? [{ id: `u-${t.idx}`, role: 'user' as const, parts: [{ type: 'text' as const, text: t.input }] }] : []),
    { id: `turn-${t.idx}`, role: 'assistant' as const, parts: t.parts as PlayMessage['parts'] },
  ])
}
const turnIdx = (m: PlayMessage) => (m.id.startsWith('turn-') ? Number(m.id.slice(5)) : null)
const userText = (m: PlayMessage | undefined) => (m?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('')

/** 两侧栏收起状态记在浏览器里；窄屏默认收起 */
function useCollapsed(key: string, minHeight?: number): [boolean, () => void] {
  const [v, setV] = useState(() => {
    try {
      const s = localStorage.getItem(key)
      if (s !== null) return s === '1'
    } catch {}
    if (typeof window === 'undefined') return false
    // minHeight：按窗口高度决定默认值（矮屏默认收起），否则按宽度
    return minHeight ? window.innerHeight < minHeight : window.innerWidth < 900
  })
  return [
    v,
    () =>
      setV((x) => {
        try {
          localStorage.setItem(key, x ? '0' : '1')
        } catch {}
        return !x
      }),
  ]
}

export function Play({ saveId }: { saveId: string }) {
  const [p, setP] = useState<PlayPayload | null>(null)
  const [kp, setKp] = useState<KpPayload | null>(null)
  const [kpOn, setKpOn] = useState(true)
  const [who, setWho] = useState<string>('p1')
  const [text, setText] = useState('')
  const [tab, setTab] = useState<'inv' | 'quest' | 'skill'>('inv')
  const [leftC, toggleLeft] = useCollapsed('play.left.collapsed')
  const [kpC, toggleKp] = useCollapsed('play.kp.collapsed', 860)
  const [rightC, toggleRight] = useCollapsed('play.right.collapsed')
  const [sugg, setSugg] = useState<{ open: boolean; loading: boolean; options: string[]; at: number }>({ open: false, loading: false, options: [], at: -1 })
  const [editing, setEditing] = useState<{ idx: number; text: string } | null>(null)
  const [rewindAsk, setRewindAsk] = useState<number | null>(null)
  const [status, setStatus] = useState<{ label: string; at: number } | null>(null)
  const toast = useToast()
  const mobile = useIsMobile()
  const coarse = useCoarse()
  /** 手机上的抽屉/面板 */
  const [sheet, setSheet] = useState<'left' | 'right' | 'kp' | 'menu' | null>(null)
  const input = useAutosize(text, mobile ? 1 : 2, mobile ? 6 : 10)
  const whoRef = useRef(who)
  whoRef.current = who
  const pendingKey = `play.pending.${saveId}`

  const { messages, setMessages, sendMessage, regenerate, stop, status: chatStatus, error, clearError } = useChat<PlayMessage>({
    id: saveId,
    transport: new DefaultChatTransport({
      api: `/api/play/${saveId}/chat`,
      // 只发这一回合的输入；历史由服务端从回合表里组装
      prepareSendMessagesRequest: ({ messages: ms, trigger }) => ({ body: { trigger, input: trigger === 'submit-message' ? userText(ms.at(-1)) : undefined, player: whoRef.current } }),
    }),
    onData: (d) => {
      if (d.type === 'data-status') setStatus({ label: (d.data as { label: string }).label, at: Date.now() })
    },
    onFinish: ({ isAbort, isError }) => {
      setStatus(null)
      const pending = sessionStorage.getItem(pendingKey)
      if (isAbort || isError) {
        // 这一回合作废：把输入还给玩家
        if (pending && !text.trim()) setText(pending)
      }
      sessionStorage.removeItem(pendingKey)
      reload().catch(toast.show)
    },
  })
  const busy = chatStatus === 'submitted' || chatStatus === 'streaming'
  // 没连接 KP 模型：能看开场和状态，但行动、出口、推荐、重新生成都置灰
  const mode = useMode()
  const noKp = !!mode && !mode.connected.kp

  const loadKp = async () => setKp(await get<KpPayload>(`/play/${saveId}/kp`))
  const apply = (np: PlayPayload) => {
    setP(np)
    setMessages(toMessages(np.turns))
  }
  const reload = async () => apply(await get<PlayPayload>(`/play/${saveId}`))
  useEffect(() => {
    get<PlayPayload>(`/play/${saveId}`)
      .then((np) => {
        apply(np)
        // 上次刷新时有一回合没跑完：它已经作废，把输入还回输入框
        const pending = sessionStorage.getItem(pendingKey)
        if (pending && !np.running) {
          setText(pending)
          sessionStorage.removeItem(pendingKey)
        }
      })
      .catch(toast.show)
  }, [saveId])
  useEffect(() => {
    // 首页开的局是玩家界面：不取主持人视角
    if (kpOn && p && p.save.mode !== 'play') loadKp().catch(toast.show)
  }, [kpOn, p])
  const scroll = useStickToBottom<HTMLElement>([messages, chatStatus, p?.view.ended])
  useEffect(() => {
    if (!sheet) return
    const f = (e: KeyboardEvent) => e.key === 'Escape' && setSheet(null)
    window.addEventListener('keydown', f)
    return () => window.removeEventListener('keydown', f)
  }, [sheet])
  useEffect(() => {
    if (error) toast.show(error.message.replace(/^\{"error":"(.*)"\}$/, '$1'))
  }, [error])

  if (!p) return <div style={{ padding: 40 }} className="dim">加载中…</div>
  // 作品有页面（私信、客厅……）：玩家看到的是页面本身
  if (p.stage) return <StagePlay saveId={saveId} initial={p} />
  const v: View = p.view
  /** 编辑器里开的试玩：带主持人视角，退出回编辑器；首页开的局（play）是玩家界面，退出回剧本列表 */
  const test = p.save.mode !== 'play'
  const showKp = test && kpOn
  /** 叫法随规则包：CoC 是调查员 / KP，不写就是角色 / 主持人 */
  const T = v.terms
  const me = v.players.find((x) => x.id === who) ?? v.players[0]
  // 角色卡由规则包的变量决定：进度条、数字、表（技能）、标签（状态）
  const card = me.sheet ?? []
  const bars = card.filter((e) => e.display === 'bar')
  const lists = card.filter((e) => e.display === 'list')
  const headline = bars
    .slice(0, 2)
    .map((e) => `${e.name} ${String(e.value)}`)
    .join(' · ')
  const scene = me.scene
  const turnsByIdx = new Map(p.turns.map((t) => [t.idx, t]))
  const lastIdx = p.turns.at(-1)?.idx ?? 0

  const act = (input: string) => {
    const t = input.trim()
    if (!t || busy || v.ended || noKp) return
    clearError()
    setText('')
    setSugg((s) => ({ ...s, open: false }))
    setEditing(null)
    setRewindAsk(null)
    setSheet(null)
    sessionStorage.setItem(pendingKey, t)
    scroll.pin()
    sendMessage({ text: t })
  }
  const doStop = () => {
    stop()
    post(`/play/${saveId}/stop`).catch(() => {})
  }
  const doRegenerate = () => {
    if (busy) return
    clearError()
    setEditing(null)
    scroll.pin()
    regenerate()
  }
  const saveEdit = async () => {
    if (!editing) return
    try {
      apply(await patch<PlayPayload>(`/play/${saveId}/turns/${editing.idx}`, { narration: editing.text }))
      setEditing(null)
    } catch (e) {
      toast.show(e)
    }
  }
  const doRewind = async (idx: number) => {
    try {
      apply(await post<PlayPayload>(`/play/${saveId}/rewind`, { idx }))
      setRewindAsk(null)
    } catch (e) {
      toast.show(e)
    }
  }
  const toggleSugg = async () => {
    if (sugg.open) return setSugg({ ...sugg, open: false })
    if (noKp) return
    if (sugg.at === lastIdx && sugg.options.length) return setSugg({ ...sugg, open: true })
    setSugg({ open: true, loading: true, options: [], at: lastIdx })
    try {
      const r = await post<{ options: string[] }>(`/play/${saveId}/suggest`, { player: me.id })
      setSugg({ open: true, loading: false, options: r.options, at: lastIdx })
    } catch (e) {
      setSugg({ open: false, loading: false, options: [], at: -1 })
      toast.show(e)
    }
  }
  const handToAgent = () => {
    const last = p.turns.at(-1)
    sessionStorage.setItem('agentContext', `试玩存档 ${p.save.label} 第 ${last?.idx ?? 0} 回合 · ${scene.name}：玩家「${last?.input ?? ''}」`)
    navigate(`/w/${p.save.work_id}`)
  }
  const lastKp = kp?.turns.at(-1)
  const lastMsg = messages.at(-1)
  const streamingNoText = busy && (lastMsg?.role !== 'assistant' || !lastMsg.parts.some((x) => x.type === 'text'))

  const exit = () => navigate(test ? `/w/${p.save.work_id}` : '/')
  const exitLabel = test ? '回到编辑器' : '退出'
  const toggleSheet = (k: 'left' | 'right' | 'kp' | 'menu') => setSheet((x) => (x === k ? null : k))

  const leftPanel = (
    <>
      <section className="panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <span className="label">场景</span>
          <span className="spacer" />
          {mobile ? (
            <button className="btn sm ghost" type="button" onClick={() => setSheet(null)} aria-label="关闭">
              ✕
            </button>
          ) : (
            <button className="btn sm ghost" type="button" onClick={toggleLeft} aria-label="收起左栏">
              « 收起
            </button>
          )}
        </div>
        <h2 data-testid="scene-name">{scene.name}</h2>
        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: '#a9bbb3' }}>{scene.public}</p>
      </section>
      <section className="panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 8 }}>
        <span className="label">出口</span>
        {scene.exits.length === 0 && <span className="mute">没有发现出口</span>}
        {scene.exits.map((x) => (
          <button key={x.to} className="btn" style={{ textAlign: 'left' }} type="button" disabled={busy || !!v.ended || noKp} onClick={() => act(`去${x.label || x.name}`)}>
            → {x.label || x.name}
          </button>
        ))}
      </section>
      <section className="panel" style={{ padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: 10 }}>
        <span className="label">在场的人</span>
        {scene.npcs.length === 0 && scene.others.length === 0 && <span className="mute">没有人</span>}
        {scene.others.map((o) => (
          <div key={o} className="row">
            <Avatar name={o} /> <span>{o}</span> <span className="chip teal">同伴</span>
          </div>
        ))}
        {scene.npcs.map((n) => (
          <div key={n.id} className="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }} data-testid="npc">
            <Avatar name={n.name} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1, minWidth: 0 }}>
              <span>{n.name}</span>
              <span className="dim" style={{ fontSize: 12 }}>
                {n.status || n.title}
              </span>
            </div>
            {showKp && kp && <RelBadge kp={kp} npc={n.id} players={v.players.filter((x) => x.scene.id === scene.id).map((x) => x.id)} />}
          </div>
        ))}
      </section>
    </>
  )

  const rightPanel = (
    <>
      {v.players.length > 1 && (
        <div className="tabs panel" role="tablist" aria-label={`行动的${T.character}`}>
          {v.players.map((x) => (
            <button key={x.id} role="tab" aria-selected={x.id === me.id} type="button" onClick={() => setWho(x.id)}>
              {x.name}
            </button>
          ))}
        </div>
      )}
      <section className="panel" style={{ padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          {mobile ? (
            <button className="btn sm ghost" type="button" onClick={() => setSheet(null)} aria-label="关闭">
              ✕
            </button>
          ) : (
            <button className="btn sm ghost" type="button" onClick={toggleRight} aria-label="收起右栏">
              收起 »
            </button>
          )}
        </div>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <div style={{ width: 46, height: 54, borderRadius: 6, background: '#c8b991', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#3a2f1c', fontFamily: 'var(--serif)', fontSize: 20 }}>{me.name[0]}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontFamily: 'var(--serif)', fontSize: 16, color: 'var(--cream)' }}>{me.name}</span>
            <span className="dim" style={{ fontSize: 12 }}>
              {me.occupation}
              {me.age ? ` · ${me.age} 岁` : ''}
            </span>
          </div>
        </div>
        {card.some((e) => e.display === 'bar' || e.display === 'value') && (
          <div className="grid2 keep" style={{ gap: '10px 14px', fontSize: 12 }} data-testid="sheet">
            {[...bars, ...card.filter((e) => e.display === 'value')]
              .map((e, i) => (
                <Stat key={e.id} label={e.name} v={e.value} max={e.max} color={BAR_COLORS[i % BAR_COLORS.length]} testId={`var-${e.id}`} />
              ))}
          </div>
        )}
        {card
          .filter((e) => e.display === 'tags' && Array.isArray(e.value) && e.value.length)
          .map((e) => (
            <div key={e.id} className="row" aria-label={e.name}>
              {(e.value as string[]).map((c) => (
                <span key={c} className="chip red">
                  {c}
                </span>
              ))}
            </div>
          ))}
      </section>
      <section className="panel">
        <div className="tabs" role="tablist">
          {(
            [
              ['inv', '背包'],
              ['quest', '任务'],
              ...(lists.length ? ([['skill', lists.length === 1 ? lists[0].name : lists.map((x) => x.name).join(' · ')]] as const) : []),
            ] as const
          ).map(([k, l]) => (
            <button key={k} role="tab" aria-selected={tab === k} type="button" onClick={() => setTab(k)}>
              {l}
            </button>
          ))}
        </div>
        {tab === 'inv' && (
          <ul className="list" data-testid="inventory">
            {me.inventory.length === 0 && <li className="mute">空</li>}
            {me.inventory.map((it) => (
              <li key={it.id} title={it.public}>
                <span>{it.name}</span>
                <span className="dim" style={{ fontSize: 12, textAlign: 'right' }}>
                  {mobile ? it.public : it.public.slice(0, 14)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {tab === 'quest' && (
          <div style={{ padding: '10px 14px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {v.quests.map((q) => (
              <div key={q.id} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <strong style={{ fontFamily: 'var(--serif)', fontWeight: 600, color: q.status === 'done' ? 'var(--dim)' : 'var(--cream)' }}>
                  {q.name} {q.status === 'done' && <span className="chip teal">完成</span>}
                </strong>
                <ol style={{ margin: 0, paddingLeft: 18, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13, color: '#a9bbb3' }}>
                  {q.steps.map((st, i) => (
                    <li key={i} style={i < q.done || q.status === 'done' ? { textDecoration: 'line-through', color: '#869b91' } : { color: 'var(--gold)' }}>
                      {st}
                    </li>
                  ))}
                  {q.hiddenSteps > 0 && <li className="mute">？？？</li>}
                </ol>
              </div>
            ))}
          </div>
        )}
        {tab === 'skill' && (
          <ul className="list">
            {Object.entries(Object.assign({}, ...lists.map((x) => x.value as Record<string, number>)) as Record<string, number>)
              .sort((a, b) => b[1] - a[1])
              .map(([k, val]) => (
                <li key={k}>
                  <span>{k}</span>
                  <span className="mono">{val}</span>
                </li>
              ))}
          </ul>
        )}
      </section>
    </>
  )

  const kpStrip = showKp && kp && (
    <section className={`kpstrip${kpC && !mobile ? ' collapsed' : ''}`} data-testid="kpstrip">
      <div className="row kp-h">
        <span className="label" style={{ color: 'var(--teal)' }}>
          {sp(`${T.host}视角`)}
        </span>
        <span className="dim" style={{ fontSize: 12 }}>
          {kpC && !mobile ? `本回合 ${lastKp?.calls.length ?? 0} 次引擎调用 · 关系 ${kp.relations.length} 条` : '仅创作者试玩可见 · 玩家看不到'}
        </span>
        <span className="spacer" />
        {!mobile && (
          <button className="btn sm ghost" type="button" onClick={toggleKp} aria-expanded={!kpC}>
            {kpC ? '展开 ▴' : '收起 ▾'}
          </button>
        )}
        <button className="btn sm ghost" type="button" onClick={handToAgent}>
          把这里交给 Agent →
        </button>
        {mobile && (
          <button className="btn sm ghost" type="button" onClick={() => setSheet(null)} aria-label="关闭">
            ✕
          </button>
        )}
      </div>
      {lastKp && lastKp.calls.length > 0 && (
        <div className="field">
          <span className="label">本回合 · AI 请求 → 引擎执行</span>
          <div className="calls mono">
            {lastKp.calls.map((c, i) => (
              <span key={i} className={c.isError ? 'err' : ''}>
                {c.name}({short(c.input)}) → {c.result.split('\n')[0]}
              </span>
            ))}
          </div>
        </div>
      )}
      {lastKp?.context && (
        <details>
          <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
            {lastKp.context.model ? `${lastKp.context.model} · ` : ''}本回合上下文：{injSummary(lastKp.context.injected)}
          </summary>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', color: '#a9bbb3', maxHeight: 320, overflow: 'auto' }}>
            {lastKp.context.text}
          </pre>
        </details>
      )}
      {lastKp?.context?.recap && (
        <details data-testid="kp-recap">
          <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
            前情提要 · 第 0–{lastKp.context.recap.upto} 回合已压缩，{sp(`${T.host}看到的是这份摘要`)}
          </summary>
          <pre className="mono" style={{ whiteSpace: 'pre-wrap', color: '#a9bbb3', maxHeight: 320, overflow: 'auto' }}>
            {lastKp.context.recap.text}
          </pre>
        </details>
      )}
      <div className="field" data-testid="relations">
        <span className="label">关系表 · NPC 对{T.character}的记忆（运行时）</span>
        {kp.relations.length === 0 && <span className="mute" style={{ fontSize: 13 }}>还没有记录。AI 会在 NPC 态度变化或认识{T.character}时写进来。</span>}
        {kp.relations.map((r) => (
          <div key={r.id} className="rel">
            <span className="mono mute">{r.id}</span>
            <span style={{ color: 'var(--gold)' }}>{r.npcName}</span>
            <span className="mute">→ {r.playerName}</span>
            <span>{r.note}</span>
            <span className="mute mono" style={{ marginLeft: 'auto' }}>
              回合 {r.updated}
            </span>
          </div>
        ))}
      </div>
      {kp.facts.length > 0 && (
        <div className="field">
          <span className="label">{sp(`${T.host}备忘`)}</span>
          {kp.facts.map((f) => (
            <span key={f.id} style={{ fontSize: 13 }}>
              <span className="mono mute">{f.id}</span> {f.text}
            </span>
          ))}
        </div>
      )}
    </section>
  )

  const story = (
    <section className="panel story" aria-live="polite" data-testid="story" ref={scroll.ref}>
      {messages.map((m) => {
        if (m.role === 'user') {
          const t = turnsByIdx.get(Number(m.id.slice(2)))
          const name = v.players.length > 1 ? v.players.find((x) => x.id === (t?.player ?? who))?.name : null
          return (
            <div key={m.id} className="you" data-testid="you">
              {name ? <span className="dim">{name}：</span> : null}
              {userText(m)}
            </div>
          )
        }
        const idx = turnIdx(m)
        const t = idx === null ? undefined : turnsByIdx.get(idx)
        const live = busy && m === lastMsg
        const isEditing = editing && idx !== null && editing.idx === idx
        return (
          <div key={m.id} className="ai">
            {isEditing ? (
              <div className="field">
                <textarea aria-label="编辑叙述" rows={Math.min(14, Math.max(4, editing.text.split('\n').length + 2))} value={editing.text} onChange={(e) => setEditing({ ...editing, text: e.target.value })} />
                <span className="hint">只改文字：检定结果、物品和位置不会变。之后的回合会以改过的文字为准。</span>
                <div className="row">
                  <button className="btn primary sm" type="button" onClick={saveEdit} disabled={!editing.text.trim()}>
                    保存
                  </button>
                  <button className="btn sm ghost" type="button" onClick={() => setEditing(null)}>
                    取消
                  </button>
                </div>
              </div>
            ) : (
              m.parts.map((part, i) => {
                if (part.type === 'text') return part.text.split(/\n{2,}/).map((para, j) => <p key={`${i}-${j}`}>{para}</p>)
                if (part.type === 'data-roll') return <RollCard key={i} e={part.data} players={v.players} />
                if (part.type === 'data-event') {
                  const e = part.data
                  if (e.type === 'move') return <div key={i} className="arrive">来到 · {String(e.to)}</div>
                  return (
                    <div key={i} className="evs">
                      <Chip e={e} />
                    </div>
                  )
                }
                return null
              })
            )}
            {live && status && <div className="typing">{status.label}…</div>}
            {!live && !isEditing && t && (
              <div className="acts">
                {t.edited && <span className="mute">已编辑</span>}
                {t.idx === lastIdx && t.idx > 0 && !v.ended && (
                  <button className="btn sm ghost" type="button" onClick={doRegenerate} disabled={busy || noKp} title="用同样的行动重新生成这一段（骰子结果不变）">
                    ↻ 重新生成
                  </button>
                )}
                <button className="btn sm ghost" type="button" onClick={() => setEditing({ idx: t.idx, text: t.narration })} disabled={busy}>
                  ✎ 编辑
                </button>
                {t.idx < lastIdx && t.canRewind && (rewindAsk === t.idx ? (
                  <span className="row" style={{ gap: 6 }}>
                    <span className="dim">之后的 {lastIdx - t.idx} 回合会被移走</span>
                    <button className="btn sm" type="button" onClick={() => doRewind(t.idx)}>
                      确认回到这里
                    </button>
                    <button className="btn sm ghost" type="button" onClick={() => setRewindAsk(null)}>
                      取消
                    </button>
                  </span>
                ) : (
                  <button className="btn sm ghost" type="button" onClick={() => setRewindAsk(t.idx)} disabled={busy}>
                    ⟲ 回到这里
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      })}
      {streamingNoText && <div className="typing">{status?.label ?? sp(`${T.host}正在叙述`)}…</div>}
      {v.ended && !busy && (
        <div className="ending" data-testid="ending">
          <span className="label" style={{ color: 'var(--brass)' }}>
            结局
          </span>
          <h2 style={{ margin: '6px 0' }}>{v.ended.title}</h2>
          <p>{v.ended.epilogue}</p>
        </div>
      )}
    </section>
  )

  const composer = !v.ended && (
    <section className="composer play-composer" aria-label="输入">
      {noKp && <NotConnected role="kp" />}
      {sugg.open && (
        <div className="sugg" aria-label="推荐行动">
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <span className="label">推荐行动 · 只依据你已经知道的</span>
            <span className="spacer" />
            <button className="btn sm ghost" type="button" onClick={() => setSugg({ ...sugg, open: false })}>
              收起
            </button>
          </div>
          {sugg.loading && <span className="dim">想一想…</span>}
          {sugg.options.map((o) => (
            <div key={o} className="sugg-item">
              <button className="btn" type="button" disabled={busy} onClick={() => act(o)}>
                {o}
              </button>
              <button
                className="btn sm ghost"
                type="button"
                aria-label={`先改：${o}`}
                title="填进输入框，改完再发"
                onClick={() => {
                  setText(o)
                  setSugg({ ...sugg, open: false })
                  input.current?.focus()
                }}
              >
                ✎
              </button>
            </div>
          ))}
        </div>
      )}
      {mobile ? (
        <div className="m-input">
          <button className={`iconbtn${sugg.open ? ' on' : ''}`} type="button" aria-pressed={sugg.open} onClick={toggleSugg} disabled={noKp} aria-label="推荐行动" title="推荐行动">
            ✦
          </button>
          <textarea
            ref={input}
            rows={1}
            value={text}
            placeholder={v.players.length > 1 ? `${me.name} 要做什么……` : '描述行动或对话……'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (isSendKey(e, coarse)) {
                e.preventDefault()
                act(text)
              }
            }}
            aria-label="行动"
          />
          {busy ? (
            <button className="iconbtn send stop" type="button" onClick={doStop} aria-label="■ 停止">
              ■
            </button>
          ) : (
            <button className="iconbtn send" type="button" disabled={!text.trim() || noKp} onClick={() => act(text)} aria-label="行动">
              ↑
            </button>
          )}
        </div>
      ) : (
        <>
          <textarea
            ref={input}
            rows={3}
            value={text}
            placeholder={v.players.length > 1 ? `${me.name} 要做什么……` : '描述行动或对话……'}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (isSendKey(e, coarse)) {
                e.preventDefault()
                act(text)
              }
            }}
            aria-label="行动"
          />
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <button className={`btn${sugg.open ? ' on' : ''}`} type="button" aria-pressed={sugg.open} onClick={toggleSugg} disabled={noKp}>
              推荐行动
            </button>
            <span className="spacer" />
            <span className="mute" style={{ fontSize: 12 }}>
              {busy ? '生成中，可以先写下一步' : coarse ? '' : 'Enter 发送 · Shift+Enter 换行'}
            </span>
            {busy ? (
              <button className="btn stopbtn" type="button" onClick={doStop}>
                ■ 停止
              </button>
            ) : (
              <button className="btn primary" type="button" disabled={!text.trim() || noKp} onClick={() => act(text)}>
                行动
              </button>
            )}
          </div>
        </>
      )}
    </section>
  )

  if (mobile)
    return (
      <div className="play-page m">
        <header className="mtop">
          <button className="iconbtn" type="button" onClick={() => toggleSheet('left')} aria-label="场景、出口、在场的人" aria-expanded={sheet === 'left'}>
            ☰
          </button>
          <div className="mtop-t">
            <strong>{scene.name}</strong>
            <span className="dim">
              {v.clock} · {v.title}
            </span>
          </div>
          <button className="mchar" type="button" onClick={() => toggleSheet('right')} aria-label={`${T.character}、背包、任务`} aria-expanded={sheet === 'right'}>
            <span className="mchar-a">{me.name[0]}</span>
            <span className="mono">{headline}</span>
          </button>
          <button className="iconbtn" type="button" onClick={() => toggleSheet('menu')} aria-label="更多" aria-expanded={sheet === 'menu'}>
            ⋯
          </button>
          {sheet === 'menu' && (
            <div className="mmenu panel" role="menu">
              {test && (
                <>
                  <span className="chip teal" style={{ alignSelf: 'flex-start' }}>
                    试玩 {p.save.label}
                  </span>
                  <button className="btn" type="button" role="menuitem" onClick={() => setSheet(kpOn ? 'kp' : null)} disabled={!kpOn}>
                    {sp(`查看${T.host}视角`)}
                  </button>
                  <button className="btn" type="button" role="menuitem" aria-pressed={kpOn} onClick={() => setKpOn(!kpOn)}>
                    {sp(`${T.host}视角`)}{kpOn ? ' · 开' : ' · 关'}
                  </button>
                </>
              )}
              <button className="btn" type="button" role="menuitem" onClick={exit}>
                {exitLabel}
              </button>
            </div>
          )}
        </header>
        <main className="m-main">
          <div className="story-wrap">
            {story}
            <ScrollToBottom show={!scroll.atBottom} onClick={() => scroll.toBottom(true)} />
          </div>
          {!v.ended && scene.exits.length > 0 && (
            <div className="exitrow" aria-label="出口">
              {scene.exits.map((x) => (
                <button key={x.to} className="chip exit" type="button" disabled={busy || noKp} onClick={() => act(`去${x.label || x.name}`)}>
                  → {x.label || x.name}
                </button>
              ))}
            </div>
          )}
          {composer}
        </main>
        <div className={`scrim${sheet ? ' open' : ''}${sheet === 'menu' ? ' clear' : ''}`} onClick={() => setSheet(null)} aria-hidden="true" />
        <aside className={`drawer l${sheet === 'left' ? ' open' : ''}`} inert={sheet !== 'left'} aria-label="场景">
          {leftPanel}
        </aside>
        <aside className={`drawer r${sheet === 'right' ? ' open' : ''}`} inert={sheet !== 'right'} aria-label={T.character}>
          {rightPanel}
        </aside>
        <div className={`bsheet${sheet === 'kp' ? ' open' : ''}`} inert={sheet !== 'kp'}>
          {kpStrip}
        </div>
        {toast.node}
      </div>
    )

  return (
    <div className="play-page">
      <Header
        title={v.subtitle ? `${v.title} · ${v.subtitle}` : v.title}
        center={
          <nav aria-label="当前位置" className="row dim" style={{ fontSize: 13 }}>
            <strong style={{ color: 'var(--gold)', fontWeight: 600 }}>{scene.name}</strong>
          </nav>
        }
        right={
          <>
            <span className="chip">{v.clock}</span>
            {test && (
              <>
                <span className="chip teal">试玩 {p.save.label}</span>
                <button className="btn" type="button" aria-pressed={kpOn} onClick={() => setKpOn(!kpOn)}>
                  {sp(`${T.host}视角`)}{kpOn ? ' · 开' : ''}
                </button>
              </>
            )}
            <button className="btn" type="button" onClick={exit}>
              {exitLabel}
            </button>
          </>
        }
      />
      <div className={`play${leftC ? ' lc' : ''}${rightC ? ' rc' : ''}`}>
        {leftC ? (
          <aside className="rail" aria-label="左栏（已收起）">
            <button className="railbtn" type="button" onClick={toggleLeft} aria-label="展开左栏" title="展开：场景、出口、在场的人">
              »
            </button>
            <span className="railtxt">{scene.name}</span>
          </aside>
        ) : (
          <aside>{leftPanel}</aside>
        )}

        <main>
          <div className="story-wrap">
            {story}
            <ScrollToBottom show={!scroll.atBottom} onClick={() => scroll.toBottom(true)} />
          </div>
          {composer}
          {kpStrip}
        </main>

        {rightC ? (
          <aside className="rail" aria-label="右栏（已收起）">
            <button className="railbtn" type="button" onClick={toggleRight} aria-label="展开右栏" title={`展开：${T.character}、背包、任务`}>
              «
            </button>
            <span className="railtxt">{me.name}</span>
            {bars.slice(0, 2).map((e) => (
              <span key={e.id} className="railtxt mono">
                {e.name} {String(e.value)}
              </span>
            ))}
          </aside>
        ) : (
          <aside>{rightPanel}</aside>
        )}
      </div>
      {toast.node}
    </div>
  )
}

function RollCard({ e, players }: { e: PubEvent; players: PlayPayload['view']['players'] }) {
  const name = players.length > 1 ? `${players.find((p) => p.id === e.player)?.name} · ` : ''
  if (e.type === 'check')
    return (
      <div className="roll" data-testid="roll">
        <Die />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
          <span>
            {name}
            {String(e.skill)} · {{ regular: '常规', hard: '困难', extreme: '极难' }[e.difficulty as string]}难度{e.pushed ? ' · 孤注一掷' : ''}
          </span>
          <span className="dim" style={{ fontSize: 12 }}>
            目标 ≤ {String(e.target)}
            {e.bonus ? ` · ${Number(e.bonus) > 0 ? '奖励骰' : '惩罚骰'} ${Math.abs(Number(e.bonus))}` : ''}
          </span>
        </div>
        <span className="n">{String(e.roll)}</span>
        <span className={`chip ${e.success ? 'teal' : 'red'}`}>{String(e.level)}</span>
      </div>
    )
  if (e.type === 'sanity')
    return (
      <div className="roll" data-testid="roll">
        <Die />
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
          <span>{name}理智检定</span>
          <span className="dim" style={{ fontSize: 12 }}>
            目标 ≤ {String(e.san)}
            {e.intRoll !== undefined ? ` · 智力检定 ${String(e.intRoll)}${e.insane ? ' → 临时性疯狂' : ''}` : ''}
          </span>
        </div>
        <span className="n">{String(e.roll)}</span>
        <span className={`chip ${e.success ? 'teal' : 'red'}`}>
          {e.success ? '成功' : '失败'} · −{String(e.loss)}
        </span>
      </div>
    )
  return (
    <div className="roll" data-testid="roll">
      <Die />
      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, flex: 1 }}>
        <span>
          {name}对抗 · {String(e.skill)} vs {String(e.npcSkill)}
        </span>
        <span className="dim" style={{ fontSize: 12 }}>
          你 {String(e.roll)} {String(e.level)} · 对方 {String(e.npcRoll)} {String(e.npcLevel)}
        </span>
      </div>
      <span className={`chip ${e.winner === 'player' ? 'teal' : 'red'}`}>{e.winner === 'player' ? '你赢了' : '对方赢了'}</span>
    </div>
  )
}

function Chip({ e }: { e: PubEvent }) {
  if (e.type === 'item') return <span className="chip gold">＋ 获得：{String(e.name)}</span>
  if (e.type === 'quest') return <span className="chip gold">任务更新 · {String(e.summary)}</span>
  if (e.type === 'time') return <span className="chip">时间 → {String(e.to)}</span>
  if (e.type === 'damage') return <span className="chip red">受到 {String(e.amount)} 点伤害</span>
  if (e.type === 'reveal') return <span className="chip gold">发现出口 · {String(e.label)}</span>
  if (e.type === 'adjust') return <span className="chip">{String(e.summary)}</span>
  if (e.type === 'var') return <span className="chip">{String(e.name)} → {Array.isArray(e.after) ? e.after.join('、') : typeof e.after === 'object' ? '已更新' : String(e.after)}</span>
  if (e.type === 'chip') return <span className={`chip ${['red', 'teal', 'gold'].includes(String(e.tone)) ? String(e.tone) : ''}`}>{String(e.text)}</span>
  return null
}

function RelBadge({ kp, npc, players }: { kp: KpPayload; npc: string; players: string[] }) {
  const n = kp.relations.filter((r) => r.npc === npc && players.includes(r.player)).length
  return n ? <span className="chip teal" title="关系表里有记录">认识 · {n}</span> : null
}

const BAR_COLORS = ['#b5483b', '#4fb6a0', '#6f86c9', '#c9a45c']
/** 角色卡上的一项：有满格的画进度条，其余只写数 */
function Stat({ label, v, max, color, testId }: { label: string; v: unknown; max?: number; color: string; testId?: string }) {
  const n = typeof v === 'number' ? v : null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }} data-testid={testId}>
      <span style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span>{label}</span>
        <span className="mono">
          {typeof v === 'boolean' ? (v ? '是' : '否') : String(v ?? '')}
          {max !== undefined ? `/${max}` : ''}
        </span>
      </span>
      {n !== null && max !== undefined && (
        <div className="bar">
          <div style={{ width: `${Math.max(0, Math.min(100, (n / Math.max(1, max)) * 100))}%`, background: color }} />
        </div>
      )}
    </div>
  )
}
function Avatar({ name }: { name: string }) {
  return <div style={{ width: 34, height: 34, flex: 'none', borderRadius: '50%', background: '#2a3b35', display: 'flex', alignItems: 'center', justifyContent: 'center', fontFamily: 'var(--serif)', color: 'var(--gold)' }}>{name[0]}</div>
}
function Die() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#c9a45c" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 2l9 5v10l-9 5-9-5V7z" />
      <path d="M12 2v20M3 7l9 5 9-5" />
    </svg>
  )
}
const short = (v: unknown) => {
  const o = { ...(v as Record<string, unknown>) }
  delete o.reason
  const s = Object.entries(o).map(([k, x]) => `${k}=${typeof x === 'string' ? x : JSON.stringify(x)}`).join(', ')
  return s.length > 90 ? `${s.slice(0, 90)}…` : s
}
const injSummary = (i: Record<string, unknown>) => {
  const n = (k: string) => (Array.isArray(i[k]) ? (i[k] as unknown[]).length : 0)
  return `地点 ${n('locations')} · 在场 NPC ${n('npcs')} · 物品 ${n('items')} · 任务 ${n('quests')} · 世界书 ${n('lore')} · 关系 ${String(i.relations ?? 0)} 条`
}
