// 右侧常驻 Agent 面板：会话消息（流式）、本轮读了哪些实体、提案卡（逐条/全部接受到草稿）。
// 交互参照成熟的 agent 编辑器：发送即清空并立刻显示自己的消息；回复逐字出现，读了什么、搜了什么实时列出；
// 可以随时停止；生成时照样能写下一条；草稿按会话存着；只在贴底时自动滚动。
import { KIND_LABEL } from '@trpg/schema'
import { useEffect, useRef, useState } from 'react'

import type { Changeset, SessionPayload } from './api'
import { CopyButton, isSendKey, Markdown, ScrollToBottom, useAutosize, useCoarse, useDraft, useElapsed, useStickToBottom } from './chat-ui'
import { FIELD_LABEL, TextDiff } from './TextDiff'

type Mode = 'ask' | 'plan' | 'edit'
const MODE_PREFIX: Record<Mode, string> = { ask: '（只回答问题，不要提出修改）', plan: '（先列出修改计划，等我确认后再提案）', edit: '' }
const MODE_LABEL: Record<Mode, string> = { ask: '问答', plan: '先出计划', edit: '直接改' }

/** 存的是带前缀的原文（mock 助手和会话标题靠它）；显示时拆成「引用 / 模式 / 正文」 */
function parseUser(raw: string): { context: string | null; mode: Mode | null; text: string } {
  let t = raw
  let context: string | null = null
  const m = /^【([\s\S]*?)】\n\n/.exec(t)
  if (m) {
    context = m[1]
    t = t.slice(m[0].length)
  }
  let mode: Mode | null = null
  for (const k of ['ask', 'plan'] as const)
    if (t.startsWith(MODE_PREFIX[k])) {
      mode = k
      t = t.slice(MODE_PREFIX[k].length)
    }
  return { context, mode, text: t }
}

type Item = { kind: 'text'; text: string } | { kind: 'tool'; id: string; name: string; input: unknown; done: boolean; isError?: boolean; result?: string }
interface Pending {
  user: string
  /** 发送前已有几条消息：服务端的用户消息到了以后，用它把乐观气泡和真实消息对上 */
  base: number
  items: Item[]
  startedAt: number
  ac: AbortController
  sid: string | null
}
type StreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'step' }
  | { type: 'tool'; phase: 'start' | 'end'; id: string; name: string; input: unknown; isError?: boolean; result?: string }
  | { type: 'done'; payload: SessionPayload }
  | { type: 'error'; message: string; payload?: SessionPayload }

export function AgentPanel(props: {
  workId: string
  payload: SessionPayload | null
  mainLabel: string
  context: string | null
  onClearContext: () => void
  /** 没有会话时新开一个（会切换路由），返回会话 id */
  ensureSession: (title: string) => Promise<string>
  onPayload: (p: SessionPayload) => void
  onError: (e: unknown) => void
  onNewSession: () => void
  onDecide: (cs: Changeset, accept: number[]) => Promise<void>
  onSelect: (kind: string, id: string) => void
}) {
  const { payload } = props
  const [text, setText, carryDraft] = useDraft(`agent.draft.${props.workId}.${payload?.session.id ?? 'main'}`)
  const [mode, setMode] = useState<Mode>('edit')
  const [pending, setPending] = useState<Pending | null>(null)
  const pendingRef = useRef<Pending | null>(null)
  pendingRef.current = pending
  const textRef = useRef(text)
  textRef.current = text
  const coarse = useCoarse()
  const input = useAutosize(text, 2, 10)
  const scroll = useStickToBottom<HTMLDivElement>([payload?.messages.length, pending?.items, pending?.user])
  const elapsed = useElapsed(pending?.startedAt ?? null)
  const closed = !!payload && payload.session.status !== 'open'
  const busy = !!pending

  // 切到别的会话时，正在跑的那一轮留在后台跑完（服务端会入库），这里不再显示
  useEffect(() => {
    const p = pendingRef.current
    if (p?.sid && payload && payload.session.id !== p.sid) setPending(null)
  }, [payload?.session.id])

  // 新建作品对话框留下的起草请求：打开这个会话时自动发出一次
  useEffect(() => {
    const sid = payload?.session.id
    if (!sid || busy) return
    let job: { sid: string; text: string } | null = null
    try {
      job = JSON.parse(sessionStorage.getItem('agentAutoSend') ?? 'null')
    } catch {}
    if (job?.sid !== sid) return
    sessionStorage.removeItem('agentAutoSend')
    void send(job.text)
  }, [payload?.session.id])

  const patchItems = (f: (items: Item[]) => Item[]) => setPending((p) => (p ? { ...p, items: f(p.items) } : p))
  /** override：程序代发的整条消息（新建作品时「用一句话让 AI 起草」），不加模式前缀 */
  const send = async (override?: string) => {
    const body = (override ?? text).trim()
    if (!body || busy || closed) return
    const raw = override ? body : MODE_PREFIX[mode] ? `${MODE_PREFIX[mode]}${body}` : body
    const context = props.context
    const shown = context ? `【${context}】\n\n${raw}` : raw
    const ac = new AbortController()
    const base = payload?.messages.length ?? 0
    // 发送即清空：输入框和引用都立刻清掉，消息立刻出现在对话里
    setText('')
    props.onClearContext()
    setPending({ user: shown, base, items: [], startedAt: Date.now(), ac, sid: payload?.session.id ?? null })
    scroll.pin()
    let given = false
    const giveBack = () => {
      // 服务端没收下这条消息：把文字还回输入框（没在写新内容时）
      if (given || textRef.current.trim()) return
      given = true
      setText(body)
    }
    let sid: string
    try {
      if (!payload) carryDraft()
      sid = payload?.session.id ?? (await props.ensureSession(body.slice(0, 14)))
      setPending((p) => (p ? { ...p, sid } : p))
    } catch (e) {
      setPending(null)
      giveBack()
      props.onError(e)
      return
    }
    let finalPayload: SessionPayload | null = null
    try {
      const r = await fetch(`/api/sessions/${sid}/chat/stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: raw, context: context ?? undefined }), signal: ac.signal })
      if (!r.ok || !r.body) {
        const j = (await r.json().catch(() => ({}))) as { error?: string }
        throw new Error(j.error ?? `HTTP ${r.status}`)
      }
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let buf = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buf += value
        let nl: number
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim()
          buf = buf.slice(nl + 1)
          if (!line) continue
          const ev = JSON.parse(line) as StreamEvent
          if (ev.type === 'text')
            patchItems((items) => {
              const last = items.at(-1)
              return last?.kind === 'text' ? [...items.slice(0, -1), { ...last, text: last.text + ev.delta }] : [...items, { kind: 'text', text: ev.delta }]
            })
          else if (ev.type === 'tool' && ev.phase === 'start') patchItems((items) => [...items, { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, done: false }])
          else if (ev.type === 'tool' && ev.phase === 'end') patchItems((items) => items.map((x) => (x.kind === 'tool' && x.id === ev.id ? { ...x, done: true, isError: ev.isError, result: ev.result } : x)))
          else if (ev.type === 'done') finalPayload = ev.payload
          else if (ev.type === 'error') {
            if (ev.payload) finalPayload = ev.payload
            if (!ev.payload || ev.payload.messages.length <= base) giveBack()
            props.onError(new Error(ev.message))
          }
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) props.onError(e)
    }
    try {
      finalPayload ??= await (await fetch(`/api/sessions/${sid}`)).json()
    } catch {}
    if (finalPayload) {
      if (finalPayload.messages.length <= base) giveBack()
      props.onPayload(finalPayload)
    }
    setPending((p) => (p?.ac === ac ? null : p))
  }
  /** 停止：先让服务端中断（它会写一条「已停止」并发 done），继续读流直到结束；服务端没反应才断开连接 */
  const stop = () => {
    const p = pendingRef.current
    if (!p) return
    const cut = () => setTimeout(() => p.ac.abort(), 3000)
    if (p.sid) fetch(`/api/sessions/${p.sid}/stop`, { method: 'POST' }).then(cut, () => p.ac.abort())
    else p.ac.abort()
  }

  const lastUser = [...(payload?.messages ?? [])].reverse().find((m) => m.role === 'user')
  const msgs = payload ? (pending ? payload.messages.slice(0, pending.base) : payload.messages) : []

  return (
    <div
      className="agent"
      onKeyDown={(e) => {
        // Esc 停止：只在 Agent 面板里生效，输入法组字时的 Esc 不算
        if (e.key === 'Escape' && busy && !e.nativeEvent.isComposing && e.keyCode !== 229) {
          e.preventDefault()
          stop()
        }
      }}
    >
      <div className="agent-h">
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <span className="label" style={{ color: 'var(--teal)' }}>
            Agent
          </span>
          <span className="dim" style={{ fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={payload?.session.title}>
            {payload ? `会话「${payload.session.title}」· 改动先进草稿` : `${props.mainLabel} · 发消息会新开会话`}
          </span>
          {payload && (
            <button className="btn sm ghost" type="button" onClick={props.onNewSession} disabled={busy} title="回到主线，下一条消息开一个新会话">
              ＋ 新会话
            </button>
          )}
        </div>
      </div>
      <div className="msgs-wrap">
        <div className="msgs" ref={scroll.ref} aria-live="polite">
          {!payload && !pending && (
            <div className="empty">
              <span className="dim">改动先进一个会话的草稿，审阅后再合并到主线。试试：</span>
              {['让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影', '加一个 NPC：药铺的孙婆婆，在青石老街', '模组的结局有哪几种？'].map((x) => (
                <button key={x} className="sugg-chip" type="button" onClick={() => { setText(x); input.current?.focus() }}>
                  {x}
                </button>
              ))}
            </div>
          )}
          {msgs.map((m) => {
            const ids = m.changeset_id ? m.changeset_id.split(',') : []
            const css = payload!.changesets.filter((c) => ids.includes(c.id))
            return (
              <div key={m.id} className="turn">
                {m.role === 'user' ? (
                  <UserBubble raw={m.content} />
                ) : (
                  <>
                    {m.reads.length > 0 && (
                      <div className="reads">
                        读了
                        {m.reads.map((r) => (
                          <button key={r} className="chip" type="button" onClick={() => locateAndSelect(payload!, r, props.onSelect)}>
                            {nameOf(payload!, r)}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="msg assistant">
                      <Markdown text={m.content} />
                    </div>
                    {css.map((c) => (
                      <ChangesetCard key={c.id} cs={c} onDecide={props.onDecide} disabled={closed} />
                    ))}
                    <div className="msg-acts">
                      <CopyButton text={m.content} />
                    </div>
                  </>
                )}
              </div>
            )
          })}
          {pending && (
            <div className="turn" data-testid="agent-pending">
              <UserBubble raw={pending.user} />
              {pending.items.map((it, i) =>
                it.kind === 'text' ? (
                  it.text.trim() && (
                    <div key={i} className="msg assistant">
                      <Markdown text={it.text} />
                    </div>
                  )
                ) : (
                  <ToolLine key={it.id + i} it={it} p={payload} />
                ),
              )}
              <div className="working">
                <span className="spin" aria-hidden="true" />
                {pending.items.some((x) => x.kind === 'tool' && !x.done) ? '在读作品' : pending.items.length ? '在写' : '在想'}… <span className="mono mute">{elapsed}</span>
                <span className="mute" style={{ fontSize: 11 }}>
                  · Esc 停止
                </span>
              </div>
            </div>
          )}
        </div>
        <ScrollToBottom show={!scroll.atBottom} onClick={() => scroll.toBottom(true)} />
      </div>
      <div className="agent-composer">
        {props.context && (
          <div className="row" style={{ fontSize: 12, flexWrap: 'nowrap' }}>
            <span className="chip teal ctx" title={props.context}>
              @ {props.context}
            </span>
            <button className="btn sm ghost" type="button" onClick={props.onClearContext} aria-label="移除引用">
              ✕
            </button>
          </div>
        )}
        <textarea
          ref={input}
          rows={2}
          value={text}
          disabled={closed}
          placeholder={closed ? '会话已关闭' : busy ? 'Agent 在处理，可以先写下一条…' : coarse ? '告诉 Agent 要改什么…' : '告诉 Agent 要改什么…（Enter 发送 · Shift+Enter 换行 · ↑ 取回上一条）'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (isSendKey(e, coarse) || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
              e.preventDefault()
              send()
            } else if (e.key === 'ArrowUp' && !text && lastUser) {
              e.preventDefault()
              setText(parseUser(lastUser.content).text)
            }
          }}
          aria-label="给 Agent 的消息"
        />
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <div className="modes" role="group" aria-label="模式">
            {(['ask', 'plan', 'edit'] as const).map((k) => (
              <button key={k} className="btn sm ghost" type="button" aria-pressed={mode === k} onClick={() => setMode(k)}>
                {MODE_LABEL[k]}
              </button>
            ))}
          </div>
          <span className="spacer" />
          {busy ? (
            <button className="btn stopbtn" type="button" onClick={stop} aria-label="停止">
              ■ 停止
            </button>
          ) : (
            <button className="btn primary" type="button" disabled={!text.trim() || closed} onClick={() => send()}>
              发送
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

function UserBubble({ raw }: { raw: string }) {
  const u = parseUser(raw)
  return (
    <div className="msg user" data-testid="agent-user">
      {(u.context || u.mode) && (
        <div className="row" style={{ gap: 6, marginBottom: 4 }}>
          {u.mode && <span className="chip">{MODE_LABEL[u.mode]}</span>}
          {u.context && (
            <span className="chip teal ctx" title={u.context}>
              @ {u.context}
            </span>
          )}
        </div>
      )}
      {u.text}
    </div>
  )
}

const TOOL_LABEL: Record<string, string> = { read_entity: '读取', list_entities: '列出', search: '搜索', propose_changes: '提出修改' }
function ToolLine({ it, p }: { it: Extract<Item, { kind: 'tool' }>; p: SessionPayload | null }) {
  const inp = (it.input ?? {}) as Record<string, unknown>
  const what =
    it.name === 'read_entity'
      ? p
        ? nameOf(p, String(inp.id))
        : String(inp.id)
      : it.name === 'list_entities'
        ? inp.kind
          ? KIND_LABEL[inp.kind as keyof typeof KIND_LABEL]
          : '全部实体'
        : it.name === 'search'
          ? `「${String(inp.query)}」`
          : it.name === 'propose_changes'
            ? String(inp.summary ?? '')
            : ''
  return (
    <div className={`toolline${it.isError ? ' err' : ''}`} title={it.result}>
      <span aria-hidden="true">{!it.done ? <span className="spin" /> : it.isError ? '✕' : '✓'}</span>
      <span>{TOOL_LABEL[it.name] ?? it.name}</span>
      <span className="dim">{what}</span>
    </div>
  )
}

function nameOf(p: SessionPayload, id: string) {
  if (id === 'meta') return '模组总览'
  for (const k of ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators'] as const) {
    const e = (p.doc[k] as { id: string; name?: string; title?: string }[]).find((x) => x.id === id)
    if (e) return e.name ?? e.title ?? id
  }
  return id
}
function locateAndSelect(p: SessionPayload, id: string, onSelect: (k: string, id: string) => void) {
  if (id === 'meta') return onSelect('meta', 'meta')
  for (const k of ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators'] as const) if ((p.doc[k] as { id: string }[]).some((x) => x.id === id)) return onSelect(k, id)
}

function ChangesetCard({ cs, onDecide, disabled }: { cs: Changeset; onDecide: (cs: Changeset, accept: number[]) => Promise<void>; disabled: boolean }) {
  const [picked, setPicked] = useState<number[]>(() => cs.changes.map((_, i) => i))
  const [busy, setBusy] = useState(false)
  const pending = cs.status === 'pending'
  const decide = async (accept: number[]) => {
    setBusy(true)
    try {
      await onDecide(cs, accept)
    } finally {
      setBusy(false)
    }
  }
  // 每个 change 对应 diff 里的实体
  const diffFor = (i: number) => {
    const c = cs.changes[i]
    const id = c.op === 'meta' ? 'meta' : c.op === 'upsert' ? String(c.entity.id) : c.id
    return cs.diff.find((d) => d.id === id)
  }
  const opLabel = (i: number) => {
    const c = cs.changes[i]
    return c.op === 'delete' ? '删除' : c.op === 'upsert' ? (cs.diff.find((d) => d.id === String(c.entity.id))?.type === 'added' ? '新增' : '替换') : '修改'
  }
  return (
    <div className={`cs ${busy ? 'busy' : ''}`} data-testid="changeset">
      <div className="cs-h">
        <span className="label" style={{ color: 'var(--brass)' }}>
          提案
        </span>
        <span style={{ fontSize: 13, flex: 1 }}>{cs.summary}</span>
        <span className={`chip ${cs.status === 'accepted' ? 'teal' : cs.status === 'rejected' ? 'red' : cs.status === 'partial' ? 'gold' : ''}`}>
          {{ pending: '待审阅', accepted: '已接受到草稿', partial: '部分接受', rejected: '已拒绝' }[cs.status]}
        </span>
      </div>
      {cs.changes.map((c, i) => {
        const d = diffFor(i)
        const kind = c.op === 'meta' ? 'meta' : c.kind
        return (
          <div className="cs-item" key={i}>
            <label className="row" style={{ gap: 8 }}>
              {pending && (
                <input
                  type="checkbox"
                  style={{ width: 'auto' }}
                  checked={picked.includes(i)}
                  disabled={disabled}
                  onChange={(e) => setPicked(e.target.checked ? [...picked, i] : picked.filter((x) => x !== i))}
                  aria-label={`选择第 ${i + 1} 项`}
                />
              )}
              <span className="chip">{opLabel(i)}</span>
              <span className="dim">{KIND_LABEL[kind]}</span>
              <strong style={{ fontWeight: 500 }}>{d?.name ?? (c.op === 'meta' ? '模组总览' : c.op === 'upsert' ? String(c.entity.name ?? c.entity.title ?? c.entity.id) : c.id)}</strong>
              {cs.decisions && <span className="mute" style={{ fontSize: 12 }}>{cs.decisions[i] === 'accepted' ? '· 已接受' : '· 已拒绝'}</span>}
            </label>
            {d?.fields
              .filter((f) => f.field !== 'id')
              .map((f) => (
                <div className="cs-f" key={f.field}>
                  <span className="mute">{FIELD_LABEL[f.field] ?? f.field}</span>
                  <TextDiff before={f.before} after={f.after} />
                </div>
              ))}
          </div>
        )
      })}
      {pending && !disabled && (
        <div className="cs-item">
          <div className="row">
            <button className="btn primary sm" type="button" onClick={() => decide(cs.changes.map((_, i) => i))}>
              全部接受到草稿
            </button>
            {picked.length > 0 && picked.length < cs.changes.length && (
              <button className="btn sm" type="button" onClick={() => decide(picked)}>
                接受所选（{picked.length}）
              </button>
            )}
            <button className="btn sm ghost" type="button" onClick={() => decide([])}>
              全部拒绝
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
