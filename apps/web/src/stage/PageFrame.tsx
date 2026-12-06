// 一个页面的沙箱 iframe。父页面这边只做三件事：把页面 HTML 包成 srcdoc、
// 把状态和对话推进去、接住页面发出的请求（执行动作、换页面、发消息、编辑预览里选中元素）。
import { useEffect, useMemo, useRef } from 'react'

import { buildSrcdoc, type ChatMsg, type FrameInit, type StageState } from './srcdoc'

export interface FrameHandlers {
  act?(action: string, el?: string, args?: Record<string, unknown>): Promise<{ ok: boolean; reason?: string }>
  /** 页面 id、地点 id，或 null（收起界面） */
  goto?(page: string | null): void
  send?(text: string): void
  /** part：这个元素来自哪个页面片段（没有 = 页面自己的） */
  select?(sel: { el: string | null; part: string | null; tag: string | null; text: string }): void
  error?(message: string): void
}

const mark = (c: { messages: ChatMsg[]; busy: boolean }, history: Set<string>) => ({ ...c, messages: c.messages.map((m) => ({ ...m, fresh: !history.has(m.id) })) })

export function PageFrame(props: {
  html: string
  init: FrameInit
  state: StageState
  chat?: { messages: ChatMsg[]; busy: boolean }
  /** 作品里的页面片段：id → HTML */
  parts?: Record<string, string>
  /** 编辑预览：高亮这个元素 */
  highlight?: string | null
  on: FrameHandlers
  title?: string
  className?: string
  /** iframe 加载完（图片也到了）、画出第一帧之后 */
  onLoaded?: () => void
}) {
  const ref = useRef<HTMLIFrameElement>(null)
  const ready = useRef(false)
  const on = useRef(props.on)
  on.current = props.on
  const latest = useRef({ state: props.state, chat: props.chat, highlight: props.highlight })
  latest.current = { state: props.state, chat: props.chat, highlight: props.highlight }
  // 只有页面 HTML、页面 id、素材、模式变了才重建 iframe；状态和对话用消息推。
  // 打开时已有的消息随 srcdoc 一起给（页面脚本一开始就能画出历史），之后到的标 fresh
  const { srcdoc, history } = useMemo(() => {
    const chat = latest.current.chat
    const history = new Set(chat?.messages.map((m) => m.id) ?? [])
    return { history, srcdoc: buildSrcdoc(props.html, { ...props.init, state: latest.current.state, ...(chat ? { chat: mark(chat, history) } : {}) }, window.location.origin, props.parts) }
  }, [props.html, JSON.stringify(props.parts ?? {}), props.init.page, props.init.mode, JSON.stringify(props.init.assets), props.init.npc?.id])
  const send = (m: Record<string, unknown>) => ref.current?.contentWindow?.postMessage({ __studio: 1, ...m }, '*')
  const pushChat = (c: NonNullable<typeof props.chat>) => send({ type: 'chat', ...mark(c, history) })
  const pushAll = () => {
    const l = latest.current
    send({ type: 'state', state: l.state })
    if (l.chat) pushChat(l.chat)
    if (l.highlight !== undefined) send({ type: 'highlight', el: l.highlight })
  }
  useEffect(() => {
    ready.current = false
    const f = async (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || !e.data?.__studio) return
      const m = e.data as { type: string; id?: number; action?: string; el?: string | null; args?: Record<string, unknown>; part?: string | null; page?: string | null; text?: string; tag?: string | null; message?: string }
      if (m.type === 'ready') {
        ready.current = true
        pushAll()
      } else if (m.type === 'act' && m.action) {
        const r = on.current.act ? await on.current.act(m.action, m.el ?? undefined, m.args).catch((err: unknown) => ({ ok: false, reason: err instanceof Error ? err.message : String(err) })) : { ok: false, reason: '这里不能执行动作' }
        send({ type: 'result', id: m.id, ...r })
      } else if (m.type === 'goto' && (m.page === null || typeof m.page === 'string')) on.current.goto?.(m.page)
      else if (m.type === 'send' && m.text) on.current.send?.(m.text)
      else if (m.type === 'select') on.current.select?.({ el: m.el ?? null, part: m.part ?? null, tag: m.tag ?? null, text: m.text ?? '' })
      else if (m.type === 'error' && m.message) on.current.error?.(m.message)
    }
    window.addEventListener('message', f)
    return () => window.removeEventListener('message', f)
  }, [srcdoc])
  useEffect(() => {
    if (ready.current) send({ type: 'state', state: props.state })
  }, [JSON.stringify(props.state)])
  useEffect(() => {
    if (ready.current && props.chat) pushChat(props.chat)
  }, [JSON.stringify(props.chat)])
  useEffect(() => {
    if (ready.current && props.highlight !== undefined) send({ type: 'highlight', el: props.highlight })
  }, [props.highlight])
  const loaded = useRef(props.onLoaded)
  loaded.current = props.onLoaded
  useEffect(() => {
    // 图片太慢也不要一直挂着旧页面
    const t = setTimeout(() => loaded.current?.(), 1200)
    return () => clearTimeout(t)
  }, [srcdoc])
  const onLoad = () => requestAnimationFrame(() => requestAnimationFrame(() => loaded.current?.()))
  return <iframe ref={ref} className={props.className ?? 'pageframe'} title={props.title ?? props.init.page} sandbox="allow-scripts allow-forms" srcDoc={srcdoc} onLoad={onLoad} data-testid={`page-${props.init.page}`} />
}
