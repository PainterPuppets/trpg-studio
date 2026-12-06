// 页面模式的试玩：作品有页面（私信、客厅……）时用它。
// 玩家看到的就是当前页面（沙箱 iframe，竖屏 390 宽；平台不画手机外壳，作品自己决定画什么）；桌面上右边是创作者视角：本轮上下文、世界书命中与否、场景动作记录。
// 对话页的消息走和叙述界面同一条对话引擎（/play/:id/chat）；场景动作走 /play/:id/act，由引擎执行。
import { useChat } from '@ai-sdk/react'
import { speakerBlocks } from '@trpg/schema'
import { DefaultChatTransport } from 'ai'
import { useEffect, useMemo, useRef, useState } from 'react'

import { get, type KpPayload, type PlayMessage, type PlayPayload, post } from '../api'
import { useIsMobile } from '../chat-ui'
import { Header, navigate, NotConnected, useMode, useToast } from '../shell'
import { PageFrame } from './PageFrame'
import { type ChatMsg, DEFAULT_NARRATIVE_HTML, NARRATIVE_PAGE } from './srcdoc'

type Stage = NonNullable<PlayPayload['stage']>
type ActResult = PlayPayload & { ok: boolean; reason?: string }

const textOf = (m: PlayMessage) => m.parts.map((x) => (x.type === 'text' ? x.text : '')).join('')
const toMsgs = (np: PlayPayload): PlayMessage[] =>
  np.turns.flatMap((t): PlayMessage[] => [
    ...(t.input ? [{ id: `u-${t.idx}`, role: 'user' as const, parts: [{ type: 'text' as const, text: t.input }] }] : []),
    { id: `turn-${t.idx}`, role: 'assistant' as const, parts: t.parts as PlayMessage['parts'] },
  ])

export function StagePlay({ saveId, initial }: { saveId: string; initial: PlayPayload }) {
  const [p, setP] = useState<PlayPayload>(initial)
  const [kp, setKp] = useState<KpPayload | null>(null)
  const [sheet, setSheet] = useState(false)
  const [panel, setPanel] = useState<'context' | 'actions' | 'state'>('context')
  /** 本轮上下文看哪一回合；null = 跟着最新 */
  const [pickedTurn, setPickedTurn] = useState<number | null>(null)
  const toast = useToast()
  const mobile = useIsMobile()
  const mode = useMode()
  const noKp = !!mode && !mode.connected.kp
  const stage = p.stage as Stage
  // 所在地点没有画面、也没打开什么：平台内置的叙述界面（当成一个页面放进同一套 iframe 里）
  const narrative: Stage['pages'][number] = { id: NARRATIVE_PAGE, name: stage.state.here?.name ? `叙述 · ${stage.state.here.name}` : '叙述', kind: 'scene', npc: null, npcName: null, members: [], place: stage.state.here?.id ?? null, html: DEFAULT_NARRATIVE_HTML, notices: [] }
  const page = stage.page ? (stage.pages.find((x) => x.id === stage.page) ?? narrative) : narrative
  /** 页面上说的话进哪条消息线：私信、群聊各一条；叙述和属于地点的场景页共用「现场」 */
  const keyOf = (id: string | null) => {
    const x = id ? stage.pages.find((q) => q.id === id) : undefined
    return !x || id === NARRATIVE_PAGE || (x.kind === 'scene' && x.place) ? '@here' : x.id
  }

  const { messages, setMessages, sendMessage, status, error, clearError } = useChat<PlayMessage>({
    id: `stage-${saveId}`,
    // 历史在第一次渲染就在：页面 iframe 建起来时把这些当作已有的历史（不标 fresh）
    messages: toMsgs(initial),
    transport: new DefaultChatTransport({
      api: `/api/play/${saveId}/chat`,
      prepareSendMessagesRequest: ({ messages: ms, trigger }) => ({ body: { trigger, input: trigger === 'submit-message' ? textOf(ms.at(-1)!) : undefined } }),
    }),
    onFinish: () => reload().catch(toast.show),
  })
  const busy = status === 'submitted' || status === 'streaming'
  const apply = (np: PlayPayload) => {
    setP(np)
    setMessages(toMsgs(np))
  }
  const reload = async () => apply(await get<PlayPayload>(`/play/${saveId}`))
  const loadKp = async () => setKp(await get<KpPayload>(`/play/${saveId}/kp`))
  /** 编辑器里开的试玩：带创作者视角，退出回编辑器；首页开的局（play）只有页面本身，退出回剧本列表 */
  const test = initial.save.mode !== 'play'
  useEffect(() => {
    if (test) loadKp().catch(() => {})
  }, [p])
  // 对方正在输入（主动消息生成中）：隔一会儿再取一次，直到发完
  useEffect(() => {
    if (!p.running || busy) return
    const t = setTimeout(() => reload().catch(() => {}), 900)
    return () => clearTimeout(t)
  }, [p, busy])
  // 别的联系人发来新消息（玩家不在那个对话里）：像手机通知一样弹一条，点了过去
  const [notice, setNotice] = useState<{ page: string; name: string; text: string } | null>(null)
  /** 结局画面收起来（先看看最后几条消息），底部留一条 */
  const [endingHidden, setEndingHidden] = useState(false)
  const seenIdx = useRef(Math.max(...initial.turns.map((t) => t.idx)))
  useEffect(() => {
    const fresh = p.turns.filter((t) => t.idx > seenIdx.current)
    if (!fresh.length) return
    seenIdx.current = Math.max(...fresh.map((t) => t.idx))
    const other = [...fresh].reverse().find((t) => !t.input && t.page && keyOf(t.page) !== keyOf(stage.page))
    const th = other && stage.state.threads.find((x) => x.page === other.page)
    if (other && th) setNotice({ page: th.page, name: th.npcName ?? th.name, text: th.last })
  }, [p])
  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(null), 6000)
    return () => clearTimeout(t)
  }, [notice])
  useEffect(() => {
    if (error) {
      toast.show(error.message.replace(/^\{"error":"(.*)"\}$/, '$1'))
      clearError()
    }
  }, [error])

  /** 当前对话页的消息：这一页上的回合（开场算第一页的）+ 时间线提示，按回合插在对应位置 */
  const chat = useMemo(() => {
    // 能说话的页面：私信、群聊，属于地点的场景页（面对面），和叙述界面
    if (page.kind !== 'chat' && !(page.kind === 'scene' && page.place) && page.id !== NARRATIVE_PAGE) return undefined
    const multi = page.kind === 'scene' || page.members.length > 0
    const single = multi ? null : page.npc ? { id: page.npc, name: page.npcName ?? page.npc } : null
    const onPage = new Map(p.turns.map((t) => [t.idx, t.page ?? (t.idx === 0 ? (stage.pages.find((x) => x.kind === 'chat')?.id ?? null) : null)]))
    const notices = page.notices
    const out: ChatMsg[] = []
    const pushNotices = (idx: number) => {
      for (const n of notices.filter((x) => x.turn === idx)) out.push({ id: `n-${n.seq}`, role: 'notice', text: n.text })
    }
    let lastIdx = -1
    messages.forEach((m, i) => {
      const idx = m.id.startsWith('turn-') ? Number(m.id.slice(5)) : m.id.startsWith('u-') ? Number(m.id.slice(2)) : null
      const mine = idx === null || keyOf(onPage.get(idx) ?? null) === keyOf(page.id)
      if (!mine) return
      const live = busy && i === messages.length - 1 && m.role === 'assistant'
      if (m.role === 'user') out.push({ id: m.id, role: 'user', text: textOf(m) })
      else speakerBlocks(textOf(m), stage.people, single).forEach((b, j) => out.push(b.who ? { id: `${m.id}-${j}`, role: 'npc', text: b.text, from: b.who, streaming: live } : { id: `${m.id}-${j}`, role: page.kind === 'scene' ? 'narration' : 'npc', text: b.text, streaming: live }))
      if (m.role === 'assistant' && idx !== null) {
        pushNotices(idx)
        lastIdx = idx
      }
    })
    // 最后一回合之后（还没聊）的提示
    for (const n of notices.filter((x) => x.turn > lastIdx)) if (!out.some((o) => o.id === `n-${n.seq}`)) out.push({ id: `n-${n.seq}`, role: 'notice', text: n.text })
    return { messages: out, busy: busy || stage.typing === page.id }
  }, [messages, busy, p, page.id])

  const act = async (action: string, el?: string, args?: Record<string, unknown>) => {
    const r = await post<ActResult>(`/play/${saveId}/act`, { action, element: el, ...(page.id !== NARRATIVE_PAGE ? { page: page.id } : {}), ...(args ? { args } : {}) })
    apply(r)
    return { ok: r.ok, reason: r.reason }
  }
  const goto = async (to: string | null) => {
    try {
      apply(await post<PlayPayload>(`/play/${saveId}/goto`, { page: to }))
      setNotice(null)
    } catch (e) {
      toast.show(e)
    }
  }
  const send = (text: string) => {
    if (busy || noKp) return
    if (p.running) return toast.show(`${stage.state.threads.find((x) => x.typing)?.npcName ?? '对方'}正在输入，等这条消息发完`)
    sendMessage({ text })
  }

  /** 有上下文记录的回合；默认看最新一轮，也能翻回旧回合 */
  const withCtx = kp?.turns.filter((t) => t.context) ?? []
  const lastCtx = withCtx.find((t) => t.idx === pickedTurn) ?? withCtx.at(-1)
  const ctx = lastCtx?.context
  const creator = kp && (
    <div className="stage-panel" data-testid="creator-panel">
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <span className="label" style={{ color: 'var(--teal)' }}>
          创作者视角
        </span>
        <span className="dim" style={{ fontSize: 12 }}>
          玩家看不到
        </span>
        <span className="spacer" />
        {mobile && (
          <button className="btn sm ghost" type="button" onClick={() => setSheet(false)} aria-label="关闭">
            ✕
          </button>
        )}
      </div>
      <div className="tabs" role="tablist">
        {(
          [
            ['context', '本轮上下文'],
            ['actions', `场景动作 ${kp.actions.length}`],
            ['state', '状态'],
          ] as const
        ).map(([k, l]) => (
          <button key={k} role="tab" type="button" aria-selected={panel === k} onClick={() => setPanel(k)}>
            {l}
          </button>
        ))}
      </div>
      {panel === 'context' &&
        (ctx ? (
          <div className="field" data-testid="turn-context">
            <div className="row dim" style={{ fontSize: 12, gap: 6 }}>
              <select value={lastCtx!.idx} onChange={(e) => setPickedTurn(Number(e.target.value) === withCtx.at(-1)!.idx ? null : Number(e.target.value))} aria-label="看哪一回合" style={{ width: 'auto', padding: '2px 6px', fontSize: 12 }}>
                {withCtx.map((t) => (
                  <option key={t.idx} value={t.idx}>
                    第 {t.idx} 回合{t === withCtx.at(-1) ? '（最新）' : ''}
                  </option>
                ))}
              </select>
              <span>
                {ctx.model ?? ''} · 页面 {ctx.page === null ? '叙述' : (stage.pages.find((x) => x.id === ctx.page)?.name ?? ctx.page ?? '—')}
              </span>
            </div>
            {ctx.proactive && (
              <div className="ctx-note">
                这一轮玩家没说话：触发器「{kp.triggers.find((t) => t.id === ctx.proactive!.from)?.name ?? ctx.proactive.from}」让对方主动发消息
                {ctx.proactive.fixed ? '（固定文字，没调用模型）' : `，给主持人的提示：${ctx.proactive.prompt}`}
              </div>
            )}
            <span className="label">世界书 · 这一轮进没进上下文</span>
            <ul className="lorechecks" data-testid="lore-checks">
              {(ctx.lore ?? []).map((l) => (
                <li key={l.id} className={l.hit ? 'hit' : 'miss'} data-testid={`lore-${l.id}`}>
                  <span className="chip">{l.hit ? '命中' : '未命中'}</span>
                  <strong>{l.title}</strong>
                  <span className="dim">{l.reason}</span>
                </li>
              ))}
              {!(ctx.lore ?? []).length && <li className="mute">这个作品没有世界书</li>}
            </ul>
            {!!ctx.events?.length && (
              <>
                <span className="label">上次对话之后发生的事（这一轮带上了）</span>
                <ul className="lorechecks">
                  {ctx.events.map((e) => (
                    <li key={e.seq} className="hit">
                      <span className="chip">{stage.pages.find((x) => x.id === e.page)?.name ?? e.page}</span>
                      {e.text}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <span className="label">这一轮发给模型的（按顺序）</span>
            {kp.system && (
              <details>
                <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
                  ① 系统提示（每一轮都一样）
                </summary>
                <pre className="mono ctxtext">{kp.system}</pre>
              </details>
            )}
            {ctx.recap && (
              <details>
                <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
                  前情提要（第 {ctx.recap.upto} 回合以前压缩成的摘要）
                </summary>
                <pre className="mono ctxtext">{ctx.recap.text}</pre>
              </details>
            )}
            {ctx.replay ? (
              <details>
                <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
                  ② 回放之前的 {ctx.replay.length} 个回合
                </summary>
                <ul className="lorechecks" data-testid="replayed-turns">
                  {ctx.replay.length === 0 && <li className="mute">这是第一轮对话，没有之前的回合</li>}
                  {ctx.replay.map((i) => {
                    const t = kp.turns.find((x) => x.idx === i)
                    const pg = t?.context?.page ?? null
                    return (
                      <li key={i} className="hit">
                        <span className="chip">第 {i} 回合 · {pg === null ? (t?.context ? '叙述' : '开场') : (stage.pages.find((x) => x.id === pg)?.name ?? pg)}</span>
                        <span>{t?.input || '（对方先开口）'}</span>
                        <span className="dim">{(t?.narration ?? '').slice(0, 160)}{(t?.narration ?? '').length > 160 ? '…' : ''}</span>
                      </li>
                    )
                  })}
                </ul>
              </details>
            ) : (
              <span className="mute" style={{ fontSize: 12 }}>
                ② 这一回合是旧版本录下的，没有记下回放了哪些回合
              </span>
            )}
            {ctx.memories?.length ? (
              <>
                <span className="label">在场的人记得的（别处说过的话，写进了本轮消息）</span>
                <ul className="lorechecks" data-testid="memories">
                  {ctx.memories.map((m) => (
                    <li key={m.npc} className="hit">
                      <span className="chip">{m.name}</span>
                      <span>
                        {m.recap !== undefined ? `第 ${m.recap} 回合以前的见闻摘要 + ` : ''}
                        {m.turns.length ? `第 ${m.turns.join('、')} 回合的原文` : '没有新的原文'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
            <details open={!mobile}>
              <summary className="dim" style={{ cursor: 'pointer', fontSize: 12 }}>
                ③ 本轮消息（本轮上下文 + 玩家这一句，全文）
              </summary>
              <pre className="mono ctxtext">{ctx.message ?? ctx.text}</pre>
            </details>
          </div>
        ) : (
          <span className="mute">还没有对话回合。在私信里发一条消息，这里会显示这一轮实际用到的上下文。</span>
        ))}
      {panel === 'actions' && (
        <ul className="lorechecks" data-testid="action-log">
          {kp.actions.length === 0 && <li className="mute">还没有在页面上做过动作</li>}
          {[...kp.actions].reverse().map((a) => (
            <li key={a.id} className={a.ok ? 'hit' : 'miss'}>
              <span className="chip">{a.ok ? '执行' : '拒绝'}</span>
              <strong>{a.action}</strong>
              <span className="dim">
                {stage.pages.find((x) => x.id === a.page)?.name ?? a.page}
                {a.element ? ` · ${a.element}` : ''} · 第 {a.afterTurn} 回合后
              </span>
              <span className="dim">{a.ok ? [...((a.detail as { changes?: string[] }).changes ?? []), ...((a.detail as { events?: string[] }).events ?? [])].join('；') : (a.detail as { reason?: string }).reason}</span>
            </li>
          ))}
        </ul>
      )}
      {panel === 'state' && (
        <div className="field">
          <span className="label">触发器 · 现在会不会触发</span>
          <ul className="lorechecks" data-testid="trigger-checks">
            {kp.triggers.length === 0 && <li className="mute">这部作品没有触发器</li>}
            {kp.triggers.map((t) => (
              <li key={t.id} className={t.fired ? 'hit' : 'miss'}>
                <span className="chip">{t.fired ? '触发过' : '未触发'}</span>
                <strong>{t.name}</strong>
                {t.at && <span className="dim"> · {t.at}</span>}
                <span className="dim">{t.reason}</span>
              </li>
            ))}
          </ul>
          {(kp.outbox.length > 0 || stage.pumpError) && (
            <>
              <span className="label">排队中的主动消息</span>
              {stage.pumpError && <div className="cs-bad">{stage.pumpError}</div>}
              <ul className="lorechecks">
                {kp.outbox.map((o) => (
                  <li key={o.seq} className="miss">
                    <span className="chip">{stage.pages.find((x) => x.id === o.page)?.name ?? o.page}</span>
                    {o.text || `（提示）${o.prompt}`}
                  </li>
                ))}
              </ul>
            </>
          )}
          <span className="label">页面能读到的状态（studio.state）</span>
          <pre className="mono ctxtext">{JSON.stringify(stage.state, null, 2)}</pre>
          <span className="label">跳到页面</span>
          <div className="row">
            <button className={`btn sm${page.id === NARRATIVE_PAGE ? ' on' : ''}`} type="button" onClick={() => goto(null)} title="收起打开的界面，回到所在地点的画面（没有画面就是叙述）">
              收起
            </button>
            {stage.pages.filter((x) => x.kind !== 'part').map((x) => (
              <button key={x.id} className={`btn sm${x.id === page.id ? ' on' : ''}`} type="button" onClick={() => goto(x.id)}>
                {x.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )

  // 换页面时旧页面先留着，新页面（连同图片）加载完再盖上去，换页不闪白
  const [shown, setShown] = useState(page.id)
  const parts = useMemo(() => Object.fromEntries(stage.pages.filter((x) => x.kind === 'part').map((x) => [x.id, x.html])), [stage.pages])
  const leaving = shown !== page.id ? stage.pages.find((x) => x.id === shown) : undefined
  // 两个页面放在同一个带 key 的数组里：旧的 iframe 原样留着，不会被重新挂载
  const frame = (
    <div className="stage-frames">
      {[...(leaving ? [leaving] : []), page].map((x) =>
        x === page ? (
          <PageFrame
            key={x.id}
            html={x.html}
            parts={parts}
            init={{ page: x.id, kind: x.kind, state: stage.state, assets: stage.assets, npc: x.npc ? { id: x.npc, name: x.npcName ?? x.npc } : null, title: x.name, members: x.members, mode: 'play' }}
            state={stage.state}
            chat={chat}
            on={{ act, goto, send, error: (m) => console.warn(`[页面 ${x.id}]`, m) }}
            onLoaded={() => setShown(x.id)}
            className={leaving ? 'pageframe entering' : 'pageframe'}
            title={x.name}
          />
        ) : (
          <PageFrame
            key={x.id}
            html={x.html}
            parts={parts}
            init={{ page: x.id, kind: x.kind, state: stage.state, assets: stage.assets, npc: x.npc ? { id: x.npc, name: x.npcName ?? x.npc } : null, mode: 'play' }}
            state={stage.state}
            on={{}}
            className="pageframe-leaving"
            title={x.name}
          />
        ),
      )}
    </div>
  )
  const exit = () => navigate(test ? `/w/${p.save.work_id}` : '/')
  /** 盖在页面上的：别的联系人发来的通知、结局 */
  const overlay = (
    <>
      {notice && (
        <button type="button" className="stage-notice" onClick={() => goto(notice.page)} data-testid="stage-notice">
          <strong>{notice.name}</strong>
          <span>{notice.text}</span>
        </button>
      )}
      {stage.ended && !endingHidden && (
        <div className="stage-ending" data-testid="stage-ending">
          <span className="label">结局</span>
          <h2>{stage.ended.title}</h2>
          {stage.ended.epilogue && <p>{stage.ended.epilogue}</p>}
          <div className="row" style={{ justifyContent: 'center' }}>
            <button className="btn ghost" type="button" onClick={() => setEndingHidden(true)}>
              先看看消息
            </button>
            <button className="btn" type="button" onClick={exit}>
              {test ? '回到编辑器' : '回到剧本列表'}
            </button>
          </div>
        </div>
      )}
      {stage.ended && endingHidden && (
        <button type="button" className="stage-endbar" onClick={() => setEndingHidden(false)}>
          结局：{stage.ended.title} · 查看
        </button>
      )}
    </>
  )

  if (mobile)
    return (
      <div className="stage-m">
        {noKp && !!chat && <NotConnected role="kp" />}
        {frame}
        {overlay}
        {test ? (
          <>
            <button className="stage-fab" type="button" onClick={() => setSheet(true)} aria-label="创作者视角">
              视角
            </button>
            <div className={`scrim${sheet ? ' open' : ''}`} onClick={() => setSheet(false)} aria-hidden="true" />
            <div className={`bsheet${sheet ? ' open' : ''}`} inert={!sheet}>
              <div className="row" style={{ padding: '10px 14px 0' }}>
                <span className="chip teal">试玩 {p.save.label}</span>
                <span className="spacer" />
                <button className="btn sm" type="button" onClick={exit}>
                  回到编辑器
                </button>
              </div>
              {creator}
            </div>
          </>
        ) : (
          // 玩家界面：进度一直存在存档里，退出后首页卡片上能「继续」
          <button className="stage-fab" type="button" onClick={exit} aria-label="退出，回到剧本列表">
            退出
          </button>
        )}
        {toast.node}
      </div>
    )

  return (
    <div className="play-page">
      <Header
        title={p.view.subtitle ? `${p.view.title} · ${p.view.subtitle}` : p.view.title}
        center={
          test && (
            <nav aria-label="页面" className="row dim" style={{ fontSize: 13 }}>
            {stage.pages.map((x) => (
              <span key={x.id} className={x.id === page.id ? 'chip gold' : 'chip'}>
                {x.name}
              </span>
            ))}
            </nav>
          )
        }
        right={
          <>
            {test && <span className="chip teal">试玩 {p.save.label}</span>}
            <button className="btn" type="button" onClick={exit}>
              {test ? '回到编辑器' : '退出'}
            </button>
          </>
        }
      />
      <div className={`stage${test ? '' : ' solo'}`}>
        <div className="stage-screen-wrap">
          {noKp && !!chat && <NotConnected role="kp" />}
          <div className="stage-screen">
            {frame}
            {overlay}
          </div>
          {test && (
          <span className="mute" style={{ fontSize: 12 }}>
            竖屏 390 宽 · 当前页面：{page.name}（{page.id === NARRATIVE_PAGE ? '叙述界面：这个地点没有画面' : page.kind === 'chat' ? '对话页' : '场景页'}）
          </span>
          )}
        </div>
        {test && <aside className="stage-side">{creator}</aside>}
      </div>
      {toast.node}
    </div>
  )
}
