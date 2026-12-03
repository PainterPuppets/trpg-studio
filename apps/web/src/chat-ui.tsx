// 对话界面的通用小件：贴底滚动、自适应高度输入框、媒体查询、Markdown、复制按钮。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkBreaks from 'remark-breaks'
import remarkGfm from 'remark-gfm'

/** 媒体查询（窄屏、触屏） */
export function useMedia(query: string): boolean {
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const f = () => setM(mq.matches)
    f()
    mq.addEventListener('change', f)
    return () => mq.removeEventListener('change', f)
  }, [query])
  return m
}
/** 手机：窄屏，或横过来的触屏手机（矮） */
export const useIsMobile = () => useMedia('(max-width: 768px), (max-height: 500px) and (pointer: coarse)')
/** 触屏：没有 Shift+Enter，Enter 只换行，靠发送按钮发 */
export const useCoarse = () => useMedia('(pointer: coarse)')

/**
 * 贴底滚动：用户停在底部附近时，内容变化自动滚到底；往上翻了就不打扰，显示「回到最新」。
 * deps 变化（新消息、流式片段）时触发检查。ref 是回调 ref：容器晚挂载、换了节点都能接上。
 */
export function useStickToBottom<T extends HTMLElement>(deps: unknown[]): { ref: (el: T | null) => void; atBottom: boolean; toBottom: (smooth?: boolean) => void; pin: () => void } {
  const [el, setEl] = useState<T | null>(null)
  const elRef = useRef<T | null>(null)
  elRef.current = el
  const stick = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const toBottom = useCallback((smooth = false) => {
    const e = elRef.current
    if (!e) return
    stick.current = true
    setAtBottom(true)
    e.scrollTo({ top: e.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
  }, [])
  useEffect(() => {
    if (!el) return
    el.scrollTop = el.scrollHeight
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      stick.current = near
      setAtBottom(near)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    // 容器尺寸变化（键盘弹出、输入框变高）时保持贴底
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight
    })
    ro.observe(el)
    return () => {
      el.removeEventListener('scroll', onScroll)
      ro.disconnect()
    }
  }, [el])
  useLayoutEffect(() => {
    const e = elRef.current
    if (e && stick.current) e.scrollTop = e.scrollHeight
  }, deps)
  /** 自己发消息时：无论在哪都回到底部并继续跟随 */
  const pin = useCallback(() => {
    stick.current = true
    setAtBottom(true)
    requestAnimationFrame(() => {
      const e = elRef.current
      if (e) e.scrollTop = e.scrollHeight
    })
  }, [])
  return { ref: setEl, atBottom, toBottom, pin }
}

/** 输入框随内容长高：min~max 行之间 */
export function useAutosize(value: string, minRows: number, maxRows: number) {
  const ref = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const cs = getComputedStyle(el)
    const line = parseFloat(cs.lineHeight) || 24
    const pad = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)
    el.style.height = 'auto'
    const h = Math.min(Math.max(el.scrollHeight, line * minRows + pad), line * maxRows + pad)
    el.style.height = `${h}px`
    el.style.overflowY = el.scrollHeight > h + 1 ? 'auto' : 'hidden'
  })
  return ref
}

/**
 * 草稿存在浏览器里（按会话区分），刷新、切页不丢。
 * carry()：下一次换 key 时把当前内容带过去（第一条消息新开会话时用，不然生成中写的下一条会丢）。
 */
export function useDraft(key: string): [string, (v: string) => void, () => void] {
  const read = (k: string) => {
    try {
      return localStorage.getItem(k) ?? ''
    } catch {
      return ''
    }
  }
  const write = (k: string, x: string) => {
    try {
      if (x) localStorage.setItem(k, x)
      else localStorage.removeItem(k)
    } catch {}
  }
  const [v, setV] = useState(() => read(key))
  const vRef = useRef(v)
  vRef.current = v
  const keyRef = useRef(key)
  const carryRef = useRef(false)
  useEffect(() => {
    if (keyRef.current === key) return
    const prev = keyRef.current
    keyRef.current = key
    if (carryRef.current) {
      carryRef.current = false
      write(prev, '')
      write(key, vRef.current)
    } else setV(read(key))
  }, [key])
  const set = useCallback((x: string) => {
    setV(x)
    write(keyRef.current, x)
  }, [])
  const carry = useCallback(() => {
    carryRef.current = true
  }, [])
  return [v, set, carry]
}

/** 回车发送：输入法组字时不算；触屏上 Enter 只换行 */
export function isSendKey(e: React.KeyboardEvent, coarse: boolean) {
  return e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229 && !coarse
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={{ a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noreferrer" /> }}>
        {text}
      </ReactMarkdown>
    </div>
  )
}

export function CopyButton({ text, label = '复制' }: { text: string; label?: string }) {
  const [ok, setOk] = useState(false)
  return (
    <button
      className="btn sm ghost"
      type="button"
      aria-label={label}
      title={label}
      onClick={() => {
        navigator.clipboard?.writeText(text).then(
          () => {
            setOk(true)
            setTimeout(() => setOk(false), 1400)
          },
          () => {},
        )
      }}
    >
      {ok ? '✓ 已复制' : '⧉ 复制'}
    </button>
  )
}

export function ScrollToBottom({ show, onClick }: { show: boolean; onClick: () => void }) {
  if (!show) return null
  return (
    <button className="tobottom" type="button" onClick={onClick} aria-label="回到最新">
      ↓ 回到最新
    </button>
  )
}

/** 进行中计时：「已用 12s」 */
export function useElapsed(since: number | null) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (since === null) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [since])
  if (since === null) return ''
  const s = Math.max(0, Math.floor((now - since) / 1000))
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`
}
