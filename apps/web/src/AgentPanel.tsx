// 右侧常驻 Agent 面板。交互参照 Claude Code / Codex / VS Code 的对话面板：
// - 顶部：当前对话标题（点开是历史对话：搜索、切换、改名、删除）和「新对话」。同一个剧本可以有多段对话，它们改的是同一份「编辑中」。
// - 输入框是一个整体：上面是引用（@ 实体、试玩里交过来的片段），下面一排是 ＋引用、/命令、模型、模式，右边是发送 / 停止。
// - 打 / 弹命令菜单，打 @ 弹实体菜单；Shift+Tab 切换模式；↑ 取回上一条；Esc 停止。
// - 发送即清空并立刻显示自己的消息；回复逐字出现，读了什么实时列出；生成时照样能写下一条；只在贴底时自动滚动。
import { KIND_LABEL } from '@trpg/schema'
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'

import { type AskQuestion, type AttachmentInfo, type Changeset, del, get, patch, post, put, type SessionPayload, type ThreadInfo, type ThreadRow } from './api'
import { CopyButton, isSendKey, Markdown, ScrollToBottom, useAutosize, useCoarse, useDraft, useElapsed, useStickToBottom } from './chat-ui'
import { modelsChanged, type Provider, shortModel } from './Settings'
import { openSettings, useMode } from './shell'
import { fieldLabel, TextDiff } from './TextDiff'

// 模式照 Claude Code：自动（≈ 自动接受编辑）/ 逐条确认 / 先出计划 / 问答，Shift+Tab 轮换
type Mode = 'auto' | 'ask' | 'plan' | 'edit'
const MODES: Mode[] = ['auto', 'edit', 'plan', 'ask']
const MODE_PREFIX: Record<Mode, string> = { ask: '（只回答问题，不要提出修改）', plan: '（先列出修改计划，等我确认后再提案）', edit: '', auto: '' }
const MODE_LABEL: Record<Mode, string> = { auto: '自动', ask: '问答', plan: '先出计划', edit: '逐条确认' }
const MODE_HINT: Record<Mode, string> = { auto: '修改直接写进草稿，可以撤回；点「保存」才进剧本', edit: '提出修改后等你逐条接受', plan: '先列计划，你确认后再提修改', ask: '只回答问题，不提修改' }
const MODE_ICON: Record<Mode, 'bolt' | 'check' | 'list' | 'chat'> = { auto: 'bolt', edit: 'check', plan: 'list', ask: 'chat' }
const MODE_KEY = 'agent.mode.v2'
const KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators', 'pages', 'actions', 'triggers', 'assets'] as const

/** 存的是带前缀的原文（系统提示靠模式前缀区分问答 / 计划 / 直接改）；显示时拆成「引用 / 模式 / 正文」 */
function parseUser(raw: string): { refs: string[]; mode: Mode | null; text: string } {
  let t = raw
  let refs: string[] = []
  const m = /^【([\s\S]*?)】\n\n/.exec(t)
  if (m) {
    refs = m[1].split('\n').filter(Boolean)
    t = t.slice(m[0].length)
  }
  let mode: Mode | null = null
  for (const k of ['ask', 'plan'] as const)
    if (t.startsWith(MODE_PREFIX[k])) {
      mode = k
      t = t.slice(MODE_PREFIX[k].length)
    }
  return { refs, mode, text: t }
}
/** 引用的显示名：实体引用显示「」里的名字，其余（试玩片段）原样 */
const refLabel = (r: string) => /^引用实体：.*?「(.+?)」/.exec(r)?.[1] ?? r

type Item = { kind: 'text'; text: string } | { kind: 'compact' } | { kind: 'tool'; id: string; name: string; input: unknown; done: boolean; isError?: boolean; result?: string }
interface Pending {
  user: string
  atts: AttachmentInfo[]
  /** 发送前已有几条消息：服务端的用户消息到了以后，用它把乐观气泡和真实消息对上 */
  base: number
  items: Item[]
  startedAt: number
  ac: AbortController
  /** 这轮落在哪段对话（新对话要等服务端的 thread 事件才知道） */
  tid: string | null
}
type StreamEvent =
  | { type: 'thread'; thread: ThreadInfo }
  | { type: 'text'; delta: string }
  | { type: 'step' }
  /** 上下文快满了，服务端先压缩之前的对话再开始这一轮 */
  | { type: 'compact' }
  | { type: 'tool'; phase: 'start' | 'end'; id: string; name: string; input: unknown; isError?: boolean; result?: string }
  | { type: 'done'; payload: SessionPayload }
  | { type: 'error'; message: string; payload?: SessionPayload }

interface Ref {
  key: string
  label: string
  /** 发给 Agent 的那一行 */
  text: string
}
type Menu = { kind: 'slash' | 'mention'; q: string; i: number } | { kind: 'model' } | { kind: 'mode' } | { kind: 'plus' } | null
/** 输入框里的附件：选了就上传（服务端提取文字），发送时带上 id */
interface Att {
  key: string
  name: string
  size: number
  info?: AttachmentInfo
  error?: string
}
const ACCEPT = '.pdf,.docx,.md,.markdown,.txt,.csv,.tsv,.json,.yaml,.yml,.html,.htm,.png,.jpg,.jpeg,.gif,.webp'
/** 附件的一行说明：图片、PDF 页数、文字字数 */
const attDesc = (a: AttachmentInfo) => (a.kind === 'image' ? '图片' : a.kind === 'pdf' && a.pages ? `PDF · ${a.pages} 页` : `${a.kind.toUpperCase()} · ${fmtChars(a.chars)}`)
export const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`)
const fmtChars = (n: number) => (n < 10000 ? `${n} 字` : `${(n / 10000).toFixed(1)} 万字`)

export function AgentPanel(props: {
  workId: string
  sid: string
  payload: SessionPayload
  /** 当前对话；null = 新对话 */
  threadId: string | null
  onThread: (tid: string | null) => void
  /** 新对话发出第一条消息后，服务端建好了对话 */
  onThreadCreated: (t: ThreadInfo) => void
  /** 试玩里「把这里交给 Agent」带来的引用 */
  context: string | null
  onClearContext: () => void
  /** 编辑器里当前选中的实体：@ 菜单把它放第一个 */
  selected: { kind: string; id: string } | null
  onPayload: (p: SessionPayload) => void
  onError: (e: unknown) => void
  onDecide: (cs: Changeset, accept: number[]) => Promise<void>
  onUndo: (cs: Changeset) => Promise<void>
  onSelect: (kind: string, id: string) => void
}) {
  const { payload, threadId } = props
  const [text, setText, carryDraft] = useDraft(`agent.draft.${props.workId}.${threadId ?? 'new'}`)
  const [mode, setModeRaw] = useState<Mode>(() => {
    const m = localStorage.getItem(MODE_KEY) as Mode | null
    return m && MODES.includes(m) ? m : 'auto'
  })
  const setMode = (m: Mode) => {
    setModeRaw(m)
    localStorage.setItem(MODE_KEY, m)
  }
  const [refs, setRefs] = useState<Ref[]>([])
  const [atts, setAtts] = useState<Att[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const uploading = atts.some((a) => !a.info && !a.error)
  const readyAtts = atts.filter((a) => a.info).map((a) => a.info!)
  /** 选了文件就上传：提取失败（扫描件、不支持的格式）当场在 chip 上显示原因 */
  const addFiles = (files: FileList | File[]) => {
    for (const file of Array.from(files)) {
      const key = `${file.name}-${file.size}-${Math.random()}`
      setAtts((a) => [...a, { key, name: file.name, size: file.size }])
      const fd = new FormData()
      fd.append('file', file)
      fetch(`/api/sessions/${props.sid}/attachments`, { method: 'POST', body: fd })
        .then(async (r) => {
          const j = await r.json().catch(() => ({}))
          if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`)
          setAtts((a) => a.map((x) => (x.key === key ? { ...x, info: j as AttachmentInfo } : x)))
        })
        .catch((e: unknown) => setAtts((a) => a.map((x) => (x.key === key ? { ...x, error: e instanceof Error ? e.message : String(e) } : x))))
    }
    requestAnimationFrame(() => input.current?.focus())
  }
  const [menu, setMenu] = useState<Menu>(null)
  const [history, setHistory] = useState(false)
  const [compacting, setCompacting] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const pendingRef = useRef<Pending | null>(null)
  pendingRef.current = pending
  const textRef = useRef(text)
  textRef.current = text
  const coarse = useCoarse()
  const input = useAutosize(text, 1, 10)
  const scroll = useStickToBottom<HTMLDivElement>([payload.messages.length, pending?.items, pending?.user, threadId])
  const elapsed = useElapsed(pending?.startedAt ?? null)
  const meta = useMode()
  const noModel = !!meta && !meta.connected.assistant
  const busy = !!pending

  // 试玩交过来的片段变成一个引用
  useEffect(() => {
    if (props.context) setRefs((r) => [...r.filter((x) => x.key !== 'play'), { key: 'play', label: props.context!, text: props.context! }])
  }, [props.context])
  const removeRef = (key: string) => {
    setRefs((r) => r.filter((x) => x.key !== key))
    if (key === 'play') props.onClearContext()
  }

  // 切到别的对话时，正在跑的那一轮留在后台跑完（服务端会入库），这里不再显示
  useEffect(() => {
    const p = pendingRef.current
    if (p && p.tid !== threadId) setPending(null)
  }, [threadId])

  // 新建剧本对话框留下的起草请求：等 /meta 回来、且 Agent 已连接再发；没连接就先留着，连上后自动发出
  useEffect(() => {
    if (busy || !meta || noModel) return
    let job: { sid: string; text: string; attachments?: AttachmentInfo[] } | null = null
    try {
      job = JSON.parse(sessionStorage.getItem('agentAutoSend') ?? 'null')
    } catch {}
    if (job?.sid !== props.sid) return
    sessionStorage.removeItem('agentAutoSend')
    props.onThread(null)
    void send(job.text, true, job.attachments ?? [])
  }, [props.sid, meta])

  const patchItems = (f: (items: Item[]) => Item[]) => setPending((p) => (p ? { ...p, items: f(p.items) } : p))
  /** override：程序代发的整条消息（「用一句话让 AI 起草」），不加模式前缀；fresh：发到一段新对话 */
  const send = async (override?: string, fresh = false, overrideAtts?: AttachmentInfo[]) => {
    const sentAtts = overrideAtts ?? (override ? [] : readyAtts)
    // 只发附件不写字：给一句默认的话
    const body = (override ?? text).trim() || (sentAtts.length ? '请先读一下附件，告诉我它讲了什么、可以怎样用到这个剧本里。' : '')
    if (!body || busy || noModel || (!override && uploading)) return
    const keptAtts = atts
    const raw = override ? body : MODE_PREFIX[mode] ? `${MODE_PREFIX[mode]}${body}` : body
    const sentRefs = override ? [] : refs
    const context = sentRefs.length ? sentRefs.map((r) => r.text).join('\n') : undefined
    const shown = context ? `【${context}】\n\n${raw}` : raw
    const tid = fresh ? null : threadId
    const ac = new AbortController()
    // 显示用：乐观气泡之前保留几条旧消息（payload 还是上一段对话的话就一条不留）
    const base = fresh || (payload.thread?.id ?? null) !== tid ? 0 : payload.messages.length
    /** 服务端收下这条了吗：看对话里有没有这条用户消息（不靠条数，切对话时条数不可靠） */
    const received = (p: SessionPayload) => p.messages.some((m) => m.role === 'user' && m.content === shown)
    // 发送即清空：输入框和引用都立刻清掉，消息立刻出现在对话里
    if (!override) {
      setText('')
      setRefs([])
      setAtts([])
      props.onClearContext()
    }
    setMenu(null)
    setPending({ user: shown, atts: sentAtts, base, items: [], startedAt: Date.now(), ac, tid })
    scroll.pin()
    let given = false
    const giveBack = () => {
      // 服务端没收下这条消息：把文字还回输入框（没在写新内容时）
      if (given || override || textRef.current.trim()) return
      given = true
      setText(body)
      setRefs(sentRefs)
      setAtts(keptAtts)
    }
    let finalPayload: SessionPayload | null = null
    let myTid = tid
    try {
      const r = await fetch(`/api/sessions/${props.sid}/chat/stream`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: raw, context, thread: tid ?? undefined, attachments: sentAtts.map((a) => a.id), auto: mode === 'auto' }),
        signal: ac.signal,
      })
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
          if (ev.type === 'thread') {
            myTid = ev.thread.id
            if (!tid) {
              // 输入框草稿按对话存：生成中写的下一条要跟着搬到新对话
              carryDraft()
              setPending((p) => (p?.ac === ac ? { ...p, tid: ev.thread.id } : p))
              props.onThreadCreated(ev.thread)
            }
          } else if (ev.type === 'text')
            patchItems((items) => {
              const last = items.at(-1)
              return last?.kind === 'text' ? [...items.slice(0, -1), { ...last, text: last.text + ev.delta }] : [...items, { kind: 'text', text: ev.delta }]
            })
          else if (ev.type === 'compact') patchItems((items) => [...items, { kind: 'compact' }])
          else if (ev.type === 'tool' && ev.phase === 'start') patchItems((items) => [...items, { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, done: false }])
          else if (ev.type === 'tool' && ev.phase === 'end') patchItems((items) => items.map((x) => (x.kind === 'tool' && x.id === ev.id ? { ...x, done: true, isError: ev.isError, result: ev.result } : x)))
          else if (ev.type === 'done') finalPayload = ev.payload
          else if (ev.type === 'error') {
            if (ev.payload) finalPayload = ev.payload
            if (!ev.payload || !received(ev.payload)) giveBack()
            props.onError(new Error(ev.message))
          }
        }
      }
    } catch (e) {
      if (!ac.signal.aborted) props.onError(e)
    }
    try {
      if (myTid) finalPayload ??= await get<SessionPayload>(`/sessions/${props.sid}?thread=${myTid}`)
    } catch {}
    if (finalPayload) {
      if (!received(finalPayload)) giveBack()
      props.onPayload(finalPayload)
    } else giveBack()
    setPending((p) => (p?.ac === ac ? null : p))
  }
  /** 停止：先让服务端中断（它会写一条「已停止」并发 done），继续读流直到结束；服务端没反应才断开连接 */
  const stop = () => {
    const p = pendingRef.current
    if (!p) return
    const cut = () => setTimeout(() => p.ac.abort(), 3000)
    if (p.tid) fetch(`/api/threads/${p.tid}/stop`, { method: 'POST' }).then(cut, () => p.ac.abort())
    else p.ac.abort()
  }

  const newThread = () => {
    setHistory(false)
    setRenaming(false)
    props.onThread(null)
    requestAnimationFrame(() => input.current?.focus())
  }
  /** /compact：把这段对话之前的部分压成交接摘要（界面上照常显示全部消息） */
  const compact = async () => {
    if (!threadId || pending || compacting) return
    setCompacting(true)
    try {
      props.onPayload(await post<SessionPayload>(`/threads/${threadId}/compact`))
    } catch (e) {
      props.onError(e)
    } finally {
      setCompacting(false)
    }
  }
  const cycleMode = () => setMode(MODES[(MODES.indexOf(mode) + 1) % MODES.length])

  // ---------- 菜单：/ 命令、@ 实体 ----------
  const entities = useMemo(() => {
    const d = payload.doc
    const out: { kind: string; id: string; name: string }[] = [{ kind: 'meta', id: 'meta', name: '剧本总览' }]
    for (const k of KINDS) for (const e of d[k] as { id: string; name?: string; title?: string }[]) out.push({ kind: k, id: e.id, name: e.name ?? e.title ?? e.id })
    // 当前选中的放第一个
    const sel = props.selected
    if (sel) out.sort((a, b) => Number(b.id === sel.id && b.kind === sel.kind) - Number(a.id === sel.id && a.kind === sel.kind))
    return out
  }, [payload.doc, props.selected])
  const commands: { id: string; label: string; hint: string; run: () => void }[] = [
    { id: 'new', label: '/new', hint: '新对话', run: newThread },
    { id: 'history', label: '/history', hint: '历史对话', run: () => setHistory(true) },
    { id: 'compact', label: '/compact', hint: '压缩上下文：之前的对话换成一份交接摘要', run: () => void compact() },
    { id: 'rename', label: '/rename', hint: '重命名当前对话', run: () => threadId && setRenaming(true) },
    { id: 'auto', label: '/auto', hint: `模式：自动 · ${MODE_HINT.auto}`, run: () => setMode('auto') },
    { id: 'edit', label: '/edit', hint: `模式：逐条确认 · ${MODE_HINT.edit}`, run: () => setMode('edit') },
    { id: 'plan', label: '/plan', hint: `模式：先出计划 · ${MODE_HINT.plan}`, run: () => setMode('plan') },
    { id: 'ask', label: '/ask', hint: `模式：问答 · ${MODE_HINT.ask}`, run: () => setMode('ask') },
    { id: 'model', label: '/model', hint: '切换 Agent 的模型', run: () => setMenu({ kind: 'model' }) },
    { id: 'settings', label: '/settings', hint: '模型与服务商设置', run: openSettings },
  ]
  const slashItems = menu?.kind === 'slash' ? commands.filter((c) => c.id.startsWith(menu.q.toLowerCase()) || c.hint.includes(menu.q)) : []
  const mentionItems = menu?.kind === 'mention' ? entities.filter((e) => !menu.q || e.name.includes(menu.q) || e.id.includes(menu.q.toLowerCase())).slice(0, 8) : []
  const addEntityRef = (e: { kind: string; id: string; name: string }) => {
    const label = e.name
    const kindName = e.kind === 'meta' ? '剧本总览' : KIND_LABEL[e.kind as keyof typeof KIND_LABEL]
    setRefs((r) => (r.some((x) => x.key === `${e.kind}/${e.id}`) ? r : [...r, { key: `${e.kind}/${e.id}`, label, text: `引用实体：${kindName}「${label}」（id: ${e.id}）` }]))
  }
  /** 根据光标前的文字决定要不要弹 / 或 @ 菜单 */
  const sniff = (v: string, caret: number) => {
    const before = v.slice(0, caret)
    const slash = /^\/(\S*)$/.exec(before)
    if (slash) return setMenu({ kind: 'slash', q: slash[1], i: 0 })
    const at = /(^|\s)@(\S*)$/.exec(before)
    if (at) return setMenu({ kind: 'mention', q: at[2], i: 0 })
    if (menu?.kind === 'slash' || menu?.kind === 'mention') setMenu(null)
  }
  const pick = (i: number) => {
    if (menu?.kind === 'slash') {
      const c = slashItems[i]
      if (!c) return
      setText('')
      setMenu(null)
      c.run()
    } else if (menu?.kind === 'mention') {
      const e = mentionItems[i]
      if (!e) return
      const el = input.current
      const caret = el?.selectionStart ?? text.length
      const before = text.slice(0, caret).replace(/(^|\s)@\S*$/, '$1')
      setText(before + text.slice(caret))
      setMenu(null)
      addEntityRef(e)
      requestAnimationFrame(() => {
        el?.focus()
        el?.setSelectionRange(before.length, before.length)
      })
    }
  }
  const listLen = menu?.kind === 'slash' ? slashItems.length : menu?.kind === 'mention' ? mentionItems.length : 0

  const lastUser = [...payload.messages].reverse().find((m) => m.role === 'user')
  const msgs = pending ? payload.messages.slice(0, pending.base) : payload.messages
  const title = payload.thread?.title ?? '新对话'

  return (
    <div
      className={`agent${dragging ? ' dragging' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        setDragging(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        setDragging(false)
        addFiles(e.dataTransfer.files)
      }}
      onKeyDown={(e) => {
        // Esc：先关菜单，再停止。输入法组字时的 Esc 不算
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.keyCode === 229) return
        if (menu || history) {
          e.preventDefault()
          setMenu(null)
          setHistory(false)
        } else if (busy) {
          e.preventDefault()
          stop()
        }
      }}
    >
      <div className="agent-h">
        {renaming && payload.thread ? (
          <RenameBox
            initial={payload.thread.title}
            onDone={async (t) => {
              setRenaming(false)
              if (!t || t === payload.thread?.title) return
              try {
                await patch(`/threads/${payload.thread!.id}`, { title: t })
                props.onPayload({ ...payload, thread: { ...payload.thread!, title: t } })
              } catch (e) {
                props.onError(e)
              }
            }}
          />
        ) : (
          <button className="thread-btn" type="button" aria-label="历史对话" aria-expanded={history} onClick={() => setHistory(!history)} onDoubleClick={() => payload.thread && setRenaming(true)} title="历史对话（双击改名）">
            <span className="t">{title}</span>
            <Icon name="chevron" />
          </button>
        )}
        <span className="spacer" />
        <button className="ibtn" type="button" onClick={newThread} aria-label="新对话" title="新对话（/new）">
          <Icon name="plus" />
        </button>
        {history && (
          <ThreadList
            sid={props.sid}
            current={threadId}
            running={pending?.tid ?? null}
            onPick={(t) => {
              setHistory(false)
              props.onThread(t)
            }}
            onNew={newThread}
            onRenamed={(id, t) => id === threadId && payload.thread && props.onPayload({ ...payload, thread: { ...payload.thread, title: t } })}
            onDeleted={(id) => id === threadId && props.onThread(null)}
            onError={props.onError}
            onClose={() => setHistory(false)}
          />
        )}
      </div>

      <div className="msgs-wrap">
        <div className="msgs" ref={scroll.ref} aria-live="polite">
          {!msgs.length && !pending && (
            <div className="empty agent-empty">
              <div className="agent-empty-h">
                <h3>和 Agent 一起改剧本</h3>
                <span className="dim">{mode === 'auto' ? '它会先读剧本，再把修改直接写进草稿；每份修改都能撤回，点「保存」才写进剧本。' : '它会先读剧本，再提出修改；每一条你都可以接受或拒绝，点「保存」才写进剧本。'}</span>
              </div>
              {starterPrompts(payload.doc).map((x) => (
                <button key={x} className="sugg-chip" type="button" onClick={() => { setText(x); input.current?.focus() }}>
                  {x}
                </button>
              ))}
              <span className="mute" style={{ fontSize: 12 }}>
                输入 <kbd>/</kbd> 查看命令，<kbd>@</kbd> 引用实体，<kbd>Shift</kbd>+<kbd>Tab</kbd> 切换模式
              </span>
            </div>
          )}
          {msgs.map((m, mi) => {
            const ids = m.changeset_id ? m.changeset_id.split(',') : []
            const css = payload.changesets.filter((c) => ids.includes(c.id))
            return (
              <div key={m.id} className="turn">
                {m.role === 'compact' ? (
                  <CompactMark summary={m.content} />
                ) : m.role === 'user' ? (
                  <UserBubble raw={m.content} atts={m.attachments ?? []} />
                ) : (
                  <>
                    {m.reads.length > 0 && (
                      <div className="reads">
                        <span>读了</span>
                        {m.reads.map((r) => (
                          <button key={r} className="ref-chip" type="button" onClick={() => locateAndSelect(payload, r, props.onSelect)}>
                            {nameOf(payload, r)}
                          </button>
                        ))}
                      </div>
                    )}
                    {!(m.ask && m.content.trim() === m.ask.question.trim()) && (
                      <div className="msg assistant">
                        <Markdown text={m.content} />
                      </div>
                    )}
                    {m.ask && <AskCard ask={m.ask} open={mi === msgs.length - 1 && !pending && !busy && !noModel} answer={msgs[mi + 1]?.role === 'user' ? msgs[mi + 1].content : undefined} onAnswer={(t) => void send(t)} />}
                    {css.map((c) => (
                      <ChangesetCard key={c.id} cs={c} onDecide={props.onDecide} onUndo={props.onUndo} onRetry={(t) => void send(t)} />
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
              <UserBubble raw={pending.user} atts={pending.atts} />
              {pending.items.map((it, i) =>
                it.kind === 'compact' ? (
                  <div key={i} className="compact-mark">
                    <span>上下文快满了，正在把之前的对话压成交接摘要…</span>
                  </div>
                ) : it.kind === 'text' ? (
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
                {pending.items.some((x) => x.kind === 'tool' && !x.done) ? '在读剧本' : pending.items.length ? '在写' : '在想'}… <span className="mono mute">{elapsed}</span>
                <span className="mute" style={{ fontSize: 11 }}>
                  · Esc 停止
                </span>
              </div>
            </div>
          )}
          {compacting && (
            <div className="turn">
              <div className="working">
                <span className="spin" aria-hidden="true" />
                正在压缩上下文…
              </div>
            </div>
          )}
        </div>
        <ScrollToBottom show={!scroll.atBottom} onClick={() => scroll.toBottom(true)} />
      </div>

      {dragging && (
        <div className="drop-hint" aria-hidden="true">
          <FileIcon />
          松开上传：PDF、Word、图片、Markdown、TXT
        </div>
      )}
      <div className="agent-foot">
        <div className={`cbox${noModel ? ' off' : ''}`}>
          {noModel && (
            <div className="cbox-banner" role="status" data-testid="not-connected-assistant">
              <span>未连接模型 · Agent 需要一个模型</span>
              <button className="linkbtn" type="button" onClick={openSettings}>
                去设置
              </button>
            </div>
          )}
          {menu?.kind === 'slash' && slashItems.length > 0 && (
            <PopMenu label="命令">
              {slashItems.map((c, i) => (
                <MenuRow key={c.id} active={i === menu.i} onPick={() => pick(i)} onHover={() => setMenu({ ...menu, i })}>
                  <span className="mono" style={{ color: 'var(--gold)', minWidth: 72 }}>{c.label}</span>
                  <span className="dim">{c.hint}</span>
                </MenuRow>
              ))}
            </PopMenu>
          )}
          {menu?.kind === 'mention' && (
            <PopMenu label="引用实体">
              {mentionItems.length === 0 && <div className="menu-empty">没有匹配的实体</div>}
              {mentionItems.map((e, i) => (
                <MenuRow key={`${e.kind}/${e.id}`} active={i === menu.i} onPick={() => pick(i)} onHover={() => setMenu({ ...menu, i })}>
                  <span>{e.name}</span>
                  <span className="mute" style={{ fontSize: 12 }}>
                    {e.kind === 'meta' ? '' : KIND_LABEL[e.kind as keyof typeof KIND_LABEL]}
                    {props.selected?.id === e.id && props.selected.kind === e.kind ? ' · 当前选中' : ''}
                  </span>
                </MenuRow>
              ))}
            </PopMenu>
          )}
          {menu?.kind === 'plus' && (
            <PopMenu label="添加">
              <MenuRow active={false} onPick={() => { setMenu(null); fileInput.current?.click() }}>
                <span>上传文件…</span>
                <span className="dim" style={{ fontSize: 12 }}>PDF、Word、图片、Markdown、TXT · 也可以拖进来或粘贴</span>
              </MenuRow>
              <MenuRow active={false} onPick={() => setMenu({ kind: 'mention', q: '', i: 0 })}>
                <span>引用实体</span>
                <span className="dim" style={{ fontSize: 12 }}>@</span>
              </MenuRow>
            </PopMenu>
          )}
          {menu?.kind === 'model' && <ModelMenu current={meta?.roles.assistant ?? null} onClose={() => setMenu(null)} onError={props.onError} />}
          {menu?.kind === 'mode' && (
            <PopMenu label="模式" right>
              {MODES.map((k) => (
                <MenuRow key={k} active={k === mode} onPick={() => { setMode(k); setMenu(null) }}>
                  <span style={{ minWidth: 64 }}>{MODE_LABEL[k]}</span>
                  <span className="dim" style={{ fontSize: 12 }}>{MODE_HINT[k]}</span>
                </MenuRow>
              ))}
            </PopMenu>
          )}
          {(refs.length > 0 || atts.length > 0) && (
            <div className="cbox-refs">
              {atts.map((a) => (
                <span key={a.key} className={`att-chip${a.error ? ' bad' : ''}`} title={a.error ?? (a.info ? `${a.name} · ${attDesc(a.info)}` : '上传中…')} data-testid="att-chip">
                  {a.info?.kind === 'image' ? <img className="att-thumb" src={`/api/attachments/${a.info.id}/raw`} alt="" /> : a.info || a.error ? <FileIcon /> : <span className="spin" aria-label="上传中" />}
                  <span className="att-t">
                    <span className="att-n">{a.name}</span>
                    <span className="att-s">{a.error ? a.error : a.info ? `${attDesc(a.info)}${a.info.truncated ? ' · 已截断' : ''}` : `${fmtSize(a.size)} · 读取中…`}</span>
                  </span>
                  <button type="button" onClick={() => setAtts((x) => x.filter((y) => y.key !== a.key))} aria-label={`移除附件 ${a.name}`}>
                    ×
                  </button>
                </span>
              ))}
              {refs.map((r) => (
                <span key={r.key} className="ref-chip on" title={r.text}>
                  <span className="at">@</span>
                  <span className="ref-t">{r.label}</span>
                  <button type="button" onClick={() => removeRef(r.key)} aria-label={`移除引用 ${r.label}`}>
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            ref={input}
            rows={1}
            value={text}
            placeholder={noModel ? '未连接模型' : busy ? 'Agent 在处理，可以先写下一条…' : atts.length ? '说说要按文档怎么改（不写也行，先让它读）' : '告诉 Agent 要改什么，/ 命令，@ 引用'}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault()
                addFiles(e.clipboardData.files)
              }
            }}
            onChange={(e) => {
              setText(e.target.value)
              sniff(e.target.value, e.target.selectionStart)
            }}
            onKeyDown={(e) => {
              if ((menu?.kind === 'slash' || menu?.kind === 'mention') && listLen > 0) {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  const d = e.key === 'ArrowDown' ? 1 : -1
                  setMenu({ ...menu, i: (menu.i + d + listLen) % listLen })
                  return
                }
                if ((e.key === 'Enter' || e.key === 'Tab') && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault()
                  pick(menu.i)
                  return
                }
              }
              if (e.key === 'Tab' && e.shiftKey) {
                e.preventDefault()
                cycleMode()
              } else if (isSendKey(e, coarse) || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
                e.preventDefault()
                send()
              } else if (e.key === 'ArrowUp' && !text && lastUser) {
                e.preventDefault()
                setText(parseUser(lastUser.content).text)
              } else if (e.key === 'Backspace' && !text && refs.length && (e.currentTarget.selectionStart ?? 0) === 0) {
                removeRef(refs[refs.length - 1].key)
              }
            }}
            onBlur={() => setTimeout(() => setMenu((m) => (m?.kind === 'slash' || m?.kind === 'mention' ? null : m)), 150)}
            aria-label="给 Agent 的消息"
          />
          <div className="cbox-bar">
            <button className="ibtn" type="button" aria-label="添加附件或引用" title="上传文件、引用实体" onClick={() => setMenu(menu?.kind === 'plus' ? null : { kind: 'plus' })}>
              <Icon name="plus" />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              aria-label="上传文件"
              onChange={(e) => {
                if (e.target.files?.length) addFiles(e.target.files)
                e.target.value = ''
                setMenu(null)
              }}
            />
            <button className="ibtn" type="button" aria-label="命令" title="命令（/）" onClick={() => setMenu(menu?.kind === 'slash' ? null : { kind: 'slash', q: '', i: 0 })}>
              <Icon name="slash" />
            </button>
            <button className={`pill${noModel ? ' bad' : ''}`} type="button" aria-label="Agent 模型" title="切换 Agent 的模型" onClick={() => (noModel ? openSettings() : setMenu(menu?.kind === 'model' ? null : { kind: 'model' }))}>
              {noModel ? '未连接' : shortModel(meta?.roles.assistant ?? null)}
              <Icon name="chevron" />
            </button>
            <span className="bar-sep" />
            <button className="pill ghost" type="button" aria-label={`模式：${MODE_LABEL[mode]}`} title={`${MODE_HINT[mode]}（Shift+Tab 切换）`} onClick={() => setMenu(menu?.kind === 'mode' ? null : { kind: 'mode' })}>
              <Icon name={MODE_ICON[mode]} />
              {MODE_LABEL[mode]}
            </button>
            <span className="spacer" />
            {busy ? (
              <button className="sendbtn stop" type="button" onClick={stop} aria-label="停止" title="停止（Esc）">
                <Icon name="stop" />
              </button>
            ) : (
              <button className="sendbtn" type="button" disabled={(!text.trim() && !readyAtts.length) || noModel || uploading} onClick={() => send()} aria-label="发送" title={uploading ? '附件还在读取' : '发送（Enter）'}>
                <Icon name="up" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// ---------- 历史对话 ----------
function ThreadList(props: {
  sid: string
  current: string | null
  running: string | null
  onPick: (tid: string) => void
  onNew: () => void
  onRenamed: (id: string, title: string) => void
  onDeleted: (id: string) => void
  onError: (e: unknown) => void
  onClose: () => void
}) {
  const [list, setList] = useState<ThreadRow[] | null>(null)
  const [q, setQ] = useState('')
  const [editing, setEditing] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  const load = () => get<ThreadRow[]>(`/sessions/${props.sid}/threads`).then(setList, props.onError)
  useEffect(() => {
    load()
  }, [])
  // 点外面关掉
  useEffect(() => {
    const f = (e: MouseEvent) => {
      const el = ref.current
      if (el && !el.contains(e.target as Node) && !(e.target as HTMLElement).closest('.thread-btn')) props.onClose()
    }
    document.addEventListener('mousedown', f)
    return () => document.removeEventListener('mousedown', f)
  }, [])
  const shown = (list ?? []).filter((t) => !q || t.title.includes(q) || t.preview.includes(q))
  return (
    <div className="threads" ref={ref} role="dialog" aria-label="历史对话">
      <div className="threads-h">
        <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜索对话" aria-label="搜索对话" />
        <button className="btn sm" type="button" onClick={props.onNew}>
          新对话
        </button>
      </div>
      <div className="threads-list">
        {list && shown.length === 0 && <div className="menu-empty">{q ? '没有匹配的对话' : '还没有对话'}</div>}
        {shown.map((t) => (
          <div key={t.id} className={`thread-row${t.id === props.current ? ' on' : ''}`}>
            {editing === t.id ? (
              <RenameBox
                initial={t.title}
                onDone={async (title) => {
                  setEditing(null)
                  if (!title || title === t.title) return
                  try {
                    await patch(`/threads/${t.id}`, { title })
                    props.onRenamed(t.id, title)
                    load()
                  } catch (e) {
                    props.onError(e)
                  }
                }}
              />
            ) : (
              <button className="thread-main" type="button" onClick={() => props.onPick(t.id)}>
                <span className="thread-t">
                  {t.id === props.running && <span className="spin" aria-label="进行中" />}
                  {t.title}
                </span>
                <span className="thread-sub">
                  {ago(t.updated_at)} · {t.count} 条{t.preview ? ` · ${t.preview}` : ''}
                </span>
              </button>
            )}
            {editing !== t.id && (
              <span className="thread-acts">
                <button className="ibtn sm" type="button" aria-label={`重命名 ${t.title}`} title="重命名" onClick={() => setEditing(t.id)}>
                  <Icon name="pen" />
                </button>
                {confirm === t.id ? (
                  <button
                    className="btn sm danger"
                    type="button"
                    autoFocus
                    onBlur={() => setConfirm(null)}
                    onClick={async () => {
                      try {
                        await del(`/threads/${t.id}`)
                        props.onDeleted(t.id)
                        setConfirm(null)
                        load()
                      } catch (e) {
                        props.onError(e)
                      }
                    }}
                  >
                    删除
                  </button>
                ) : (
                  <button className="ibtn sm" type="button" aria-label={`删除 ${t.title}`} title="删除（已接受的修改不受影响）" onClick={() => setConfirm(t.id)}>
                    <Icon name="trash" />
                  </button>
                )}
              </span>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}

function RenameBox({ initial, onDone }: { initial: string; onDone: (t: string) => void }) {
  const [v, setV] = useState(initial)
  const done = useRef(false)
  const finish = (t: string) => {
    if (done.current) return
    done.current = true
    onDone(t.trim())
  }
  return (
    <input
      className="rename"
      autoFocus
      value={v}
      maxLength={60}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) finish(v)
        if (e.key === 'Escape') {
          e.stopPropagation()
          finish(initial)
        }
      }}
      onBlur={() => finish(v)}
      aria-label="对话标题"
    />
  )
}

const ago = (iso: string) => {
  const s = (Date.now() - new Date(iso).getTime()) / 1000
  if (s < 60) return '刚刚'
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} 天前`
  return iso.slice(0, 10)
}

// ---------- 输入框上方的弹出菜单 ----------
function PopMenu({ label, right, children }: { label: string; right?: boolean; children: ReactNode }) {
  return (
    <div className={`popmenu${right ? ' right' : ''}`} role="listbox" aria-label={label} onMouseDown={(e) => e.preventDefault()}>
      <div className="popmenu-h">{label}</div>
      {children}
    </div>
  )
}
function MenuRow({ active, onPick, onHover, children }: { active: boolean; onPick: () => void; onHover?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  return (
    <button ref={ref} className={`menu-row${active ? ' on' : ''}`} type="button" role="option" aria-selected={active} onClick={onPick} onMouseEnter={onHover}>
      {children}
    </button>
  )
}

/** 模型菜单：列出各服务商已知的模型，点一下就设成 Agent 的模型 */
function ModelMenu({ current, onClose, onError }: { current: string | null; onClose: () => void; onError: (e: unknown) => void }) {
  const [providers, setProviders] = useState<Provider[] | null>(null)
  useEffect(() => {
    get<{ providers: Provider[] }>('/settings').then((s) => setProviders(s.providers), onError)
  }, [])
  const choose = async (ref: string) => {
    try {
      await put('/settings/roles', { assistant: ref })
      modelsChanged()
      onClose()
    } catch (e) {
      onError(e)
    }
  }
  return (
    <PopMenu label="Agent 的模型">
      {!providers && <div className="menu-empty">加载中…</div>}
      {providers?.length === 0 && <div className="menu-empty">还没有服务商</div>}
      {providers?.map((p) => (
        <div key={p.id}>
          <div className="menu-group">{p.name}</div>
          {p.models.length === 0 && <div className="menu-empty">没有已知模型，在设置里填写</div>}
          {p.models.map((m) => {
            const ref = `${p.id}:${m}`
            return (
              <MenuRow key={ref} active={ref === current} onPick={() => choose(ref)}>
                <span>{m}</span>
                {ref === current && <span style={{ color: 'var(--teal)' }}>✓</span>}
              </MenuRow>
            )
          })}
        </div>
      ))}
      <button className="menu-row foot" type="button" onClick={() => { onClose(); openSettings() }}>
        模型与服务商设置…
      </button>
    </PopMenu>
  )
}

/** 一次上下文压缩：之后模型看到的是这份摘要，不再是上面的原文 */
function CompactMark({ summary }: { summary: string }) {
  return (
    <details className="compact-mark" data-testid="compact-mark">
      <summary>上下文已压缩 · 之后 Agent 看到的是这份交接摘要</summary>
      <div className="msg assistant">
        <Markdown text={summary} />
      </div>
    </details>
  )
}

export function Icon({ name }: { name: 'plus' | 'slash' | 'chevron' | 'up' | 'stop' | 'bolt' | 'check' | 'list' | 'chat' | 'pen' | 'trash' }) {
  const p = { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true }
  switch (name) {
    case 'plus':
      return <svg {...p}><path d="M12 5v14M5 12h14" /></svg>
    case 'slash':
      return <svg {...p}><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M15 7l-6 10" /></svg>
    case 'chevron':
      return <svg {...p} width={12} height={12}><path d="M6 9l6 6 6-6" /></svg>
    case 'up':
      return <svg {...p}><path d="M12 19V5M5 12l7-7 7 7" /></svg>
    case 'stop':
      return <svg {...p}><rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor" /></svg>
    case 'bolt':
      return <svg {...p} width={14} height={14}><path d="M13 2L4 14h7l-1 8 9-12h-7z" /></svg>
    case 'check':
      return <svg {...p} width={14} height={14}><path d="M5 12l5 5L20 7" /></svg>
    case 'list':
      return <svg {...p} width={14} height={14}><path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" /></svg>
    case 'chat':
      return <svg {...p} width={14} height={14}><path d="M21 12a8 8 0 01-11.6 7.1L4 20l1-4.6A8 8 0 1121 12z" /></svg>
    case 'pen':
      return <svg {...p} width={14} height={14}><path d="M12 20h9M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" /></svg>
    case 'trash':
      return <svg {...p} width={14} height={14}><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></svg>
  }
}

export function FileIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z" />
      <path d="M14 3v5h5M9 13h6M9 17h6" />
    </svg>
  )
}

function UserBubble({ raw, atts }: { raw: string; atts: AttachmentInfo[] }) {
  const u = parseUser(raw)
  return (
    <div className="msg user" data-testid="agent-user">
      {atts.length > 0 && (
        <div className="bubble-atts">
          {atts.map((a) => (
            a.kind === 'image' ? (
              <a key={a.id} className="att-img" href={`/api/attachments/${a.id}/raw`} target="_blank" rel="noreferrer" title={a.name}>
                <img src={`/api/attachments/${a.id}/raw`} alt={a.name} />
              </a>
            ) : (
              <a key={a.id} className="att-chip" title={`${a.name} · ${attDesc(a)}`} {...(a.kind === 'pdf' && a.pages ? { href: `/api/attachments/${a.id}/raw`, target: '_blank', rel: 'noreferrer' } : {})}>
                <FileIcon />
                <span className="att-t">
                  <span className="att-n">{a.name}</span>
                  <span className="att-s">{attDesc(a)}</span>
                </span>
              </a>
            )
          ))}
        </div>
      )}
      {(u.refs.length > 0 || u.mode) && (
        <div className="row" style={{ gap: 6, marginBottom: 6 }}>
          {u.mode && <span className="ref-chip">{MODE_LABEL[u.mode]}</span>}
          {u.refs.map((r) => (
            <span key={r} className="ref-chip on" title={r}>
              <span className="at">@</span>
              <span className="ref-t">{refLabel(r)}</span>
            </span>
          ))}
        </div>
      )}
      {u.text}
    </div>
  )
}

/** 空对话里的示例：按作品给（演示模组有自己的，其他作品给通用的） */
function starterPrompts(doc: SessionPayload['doc']): string[] {
  if (doc.npcs.some((n) => n.id === 'ge-laosi')) return ['让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影', '加一个 NPC：药铺的孙婆婆，在青石老街', '剧本的结局有哪几种？']
  if (doc.pages.length) {
    const scene = doc.pages.find((p) => p.kind === 'scene')
    return [scene ? `给「${scene.name}」再加一个可以点的地方` : '加一个可以互动的场景页面，私信里有入口', '加一条世界书：只在满足条件时才告诉 AI', '现在玩家能做哪些事？']
  }
  const npc = doc.npcs[0]
  return [npc ? `给${npc.name}加一个只有 KP 知道的秘密` : '加一个 NPC', '加一个地点，和现有地点连起来', '剧本的结局有哪几种？']
}

const TOOL_LABEL: Record<string, string> = { read_entity: '读取', list_entities: '列出', search: '搜索', propose_changes: '提出修改', read_attachment: '读附件', search_attachment: '在附件里搜索', list_attachments: '列出附件', web_search: '搜索网页', web_fetch: '读网页', run_script: '运行脚本', generate_image: '生成图片', view_asset: '看图', read_element: '读元素', preview_page: '预览页面', make_layer: '生成图层', playtest: '试玩', ask_author: '提问' }
function ToolLine({ it, p }: { it: Extract<Item, { kind: 'tool' }>; p: SessionPayload }) {
  const inp = (it.input ?? {}) as Record<string, unknown>
  const what =
    it.name === 'read_entity'
      ? nameOf(p, String(inp.id))
      : it.name === 'list_entities'
        ? inp.kind
          ? KIND_LABEL[inp.kind as keyof typeof KIND_LABEL]
          : '全部实体'
        : it.name === 'search' || it.name === 'search_attachment' || it.name === 'web_search'
          ? `「${String(inp.query)}」`
          : it.name === 'read_attachment'
            ? inp.pages
              ? `第 ${String(inp.pages)} 页`
              : inp.offset
                ? `第 ${Number(inp.offset)} 行起`
                : ''
          : it.name === 'web_fetch'
            ? String(inp.url ?? '').replace(/^https?:\/\//, '').slice(0, 60)
          : it.name === 'generate_image'
            ? `「${String(inp.name ?? '')}」`
          : it.name === 'view_asset'
            ? nameOf(p, String(inp.id))
          : it.name === 'read_element'
            ? `${nameOf(p, String(inp.page))} · ${String(inp.el ?? '')}`
          : it.name === 'run_script'
            ? String(inp.summary ?? String(inp.code ?? '').split('\n').find((l) => l.trim() && !l.trim().startsWith('//')) ?? '').slice(0, 60)
          : it.name === 'propose_changes'
            ? String(inp.summary ?? '')
          : it.name === 'preview_page'
            ? nameOf(p, String(inp.page))
          : it.name === 'playtest'
            ? playtestSummary(p, inp)
            : ''
  const line = (
    <>
      <span aria-hidden="true">{!it.done ? <span className="spin" /> : it.isError ? '✕' : '✓'}</span>
      <span>{TOOL_LABEL[it.name] ?? it.name}</span>
      <span className="dim">{what}</span>
    </>
  )
  // 脚本、网页：点开看代码和输出（和 Claude Code 里展开工具调用一样）
  if (it.name === 'run_script' || it.name === 'web_fetch' || it.name === 'web_search' || it.name === 'playtest')
    return (
      <details className={`toolline tooldetail${it.isError ? ' err' : ''}`} data-testid="tool-detail">
        <summary>{line}</summary>
        {it.name === 'run_script' && <pre className="toolpre">{String(inp.code ?? '')}</pre>}
        {it.result && <pre className="toolpre out">{it.result}</pre>}
      </details>
    )
  return (
    <div className={`toolline${it.isError ? ' err' : ''}`} title={it.result}>
      {line}
    </div>
  )
}

/** 试玩走了哪几步：「客厅 → 放下夜宵 → 私信 → 只看上下文「香菜？」」 */
function playtestSummary(p: SessionPayload, inp: Record<string, unknown>) {
  const steps = (Array.isArray(inp.steps) ? inp.steps : []) as { do?: string; page?: string | null; action?: string; text?: string }[]
  const one = (x: (typeof steps)[number]) =>
    x.do === 'goto' ? (x.page ? nameOf(p, x.page) : '收起') : x.do === 'act' ? nameOf(p, String(x.action)) : x.do === 'say' ? `说「${String(x.text ?? '').slice(0, 12)}」` : x.do === 'peek' ? `看上下文「${String(x.text ?? '').slice(0, 12)}」` : x.do === 'look' ? '截图' : x.do === 'set' ? '改状态' : '看状态'
  return steps.map(one).join(' → ').slice(0, 80)
}

function nameOf(p: SessionPayload, id: string) {
  if (id === 'meta') return '剧本总览'
  for (const k of KINDS) {
    const e = (p.doc[k] as { id: string; name?: string; title?: string }[]).find((x) => x.id === id)
    if (e) return e.name ?? e.title ?? id
  }
  return id
}
function locateAndSelect(p: SessionPayload, id: string, onSelect: (k: string, id: string) => void) {
  if (id === 'meta') return onSelect('meta', 'meta')
  for (const k of KINDS) if ((p.doc[k] as { id: string }[]).some((x) => x.id === id)) return onSelect(k, id)
}

/** 回答问题时发出去的消息：带上问题，模型和以后回看对话的人都看得懂 */
const askAnswer = (q: AskQuestion, label: string) => `关于「${q.question}」：${label}`

/** 助手向作者提的问题：点选项就把它作为下一条消息发出；也可以直接在输入框里写自己的回答 */
function AskCard({ ask, open, answer, onAnswer }: { ask: AskQuestion; open: boolean; answer?: string; onAnswer: (text: string) => void }) {
  return (
    <div className="cs ask" data-testid="ask-card">
      <div className="cs-h">
        <strong>{ask.question}</strong>
      </div>
      <div className="ask-opts">
        {ask.options.map((o) => {
          const chosen = answer === askAnswer(ask, o.label)
          return (
            <button key={o.label} type="button" className={`sugg-chip ask-opt${chosen ? ' chosen' : ''}`} disabled={!open} onClick={() => onAnswer(askAnswer(ask, o.label))}>
              <span>
                {chosen && '✓ '}
                {o.label}
                {o.recommended && <span className="ask-rec">推荐</span>}
              </span>
              {o.description && <span className="dim">{o.description}</span>}
            </button>
          )
        })}
      </div>
      {open && <div className="ask-foot mute">都不合适？直接在下面输入你的想法</div>}
    </div>
  )
}

function ChangesetCard({ cs, onDecide, onUndo, onRetry }: { cs: Changeset; onDecide: (cs: Changeset, accept: number[]) => Promise<void>; onUndo: (cs: Changeset) => Promise<void>; onRetry: (text: string) => void }) {
  const [picked, setPicked] = useState<number[]>(() => cs.changes.map((_, i) => i))
  const [busy, setBusy] = useState(false)
  const pending = cs.status === 'pending'
  /** 草稿在提案之后被改过：不能照原样应用，只能拒绝或让 Agent 基于当前草稿重做 */
  const stale = pending && !!cs.drift?.length
  const retry = async () => {
    const why = cs.error ? `上一份提案「${cs.summary}」没能应用：${cs.error}` : `上一份提案「${cs.summary}」提出之后草稿变了：${cs.drift!.map((d) => d.label).join('；')}`
    // 过期的那份先拒掉，免得和新提案混在一起
    if (stale) await decide([])
    onRetry(`${why}。请重新读一下现在的草稿，基于当前内容重新提出。`)
  }
  const decide = async (accept: number[]) => {
    setBusy(true)
    try {
      await onDecide(cs, accept)
    } finally {
      setBusy(false)
    }
  }
  const undo = async () => {
    setBusy(true)
    try {
      await onUndo(cs)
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
        {cs.undoable && (
          <button className="btn sm ghost" type="button" onClick={undo} disabled={busy} title="把这份提案改到的内容恢复成接受前的样子">
            撤回
          </button>
        )}
        <span className={`chip ${cs.undone ? '' : cs.status === 'accepted' ? 'teal' : cs.status === 'rejected' || stale ? 'red' : cs.status === 'partial' ? 'gold' : ''}`}>
          {cs.undone ? '已撤回' : cs.error ? '未通过校验' : stale ? '草稿已变' : cs.auto ? '已自动接受' : { pending: '待审阅', accepted: '已接受', partial: '部分接受', rejected: '已拒绝' }[cs.status]}
        </span>
      </div>
      {(cs.error || stale) && (
        <div className="cs-item cs-bad" data-testid="changeset-problem">
          <span>{cs.error ? `没能应用：${cs.error}。草稿没有改动。` : `提案之后草稿变了：${cs.drift!.map((d) => d.label).join('；')}。照原样应用会覆盖这些修改。`}</span>
          <div className="row">
            <button className="btn sm primary" type="button" onClick={() => void retry()} disabled={busy}>
              基于当前草稿重新生成
            </button>
          </div>
        </div>
      )}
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
                  onChange={(e) => setPicked(e.target.checked ? [...picked, i] : picked.filter((x) => x !== i))}
                  aria-label={`选择第 ${i + 1} 项`}
                />
              )}
              <span className="chip">{opLabel(i)}</span>
              <span className="dim">{KIND_LABEL[kind]}</span>
              <strong style={{ fontWeight: 500 }}>{d?.name ?? (c.op === 'meta' ? '剧本总览' : c.op === 'upsert' ? String(c.entity.name ?? c.entity.title ?? c.entity.id) : c.id)}</strong>
              {cs.decisions && <span className="mute" style={{ fontSize: 12 }}>{cs.decisions[i] === 'accepted' ? '· 已接受' : '· 已拒绝'}</span>}
            </label>
            {c.op === 'edit' ? (
              <div className="cs-f">
                <span className="mute">{fieldLabel(c.field, kind)} · 局部替换</span>
                <TextDiff before={c.old_text} after={c.new_text} />
              </div>
            ) : d?.fields
              .filter((f) => f.field !== 'id')
              .map((f) => (
                <div className="cs-f" key={f.field}>
                  <span className="mute">{fieldLabel(f.field, kind)}</span>
                  <TextDiff before={f.before} after={f.after} />
                </div>
              ))}
          </div>
        )
      })}
      {pending && (
        <div className="cs-item">
          <div className="row">
            <button className="btn primary sm" type="button" disabled={stale} title={stale ? '草稿已变，先重新生成' : undefined} onClick={() => decide(cs.changes.map((_, i) => i))}>
              全部接受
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
