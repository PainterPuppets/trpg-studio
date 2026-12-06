// 首页：起草输入框 + 剧本列表。每张卡片「编辑」进编辑器，「开始」用最后保存的版本开一局。
// 起草输入框：写一句设想、拖进设定集（PDF、Word、图片……），发送就建一个空白剧本，把设想和附件交给编辑器里的 Agent。
// AI 起草不是另一条写入路径：Agent 的提案照常由作者接受，点「保存」才写进剧本。
// 「＋ 新建剧本」只剩两个不用 AI 的起点：示例模组、空白剧本。
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

import { FileIcon, fmtSize, Icon } from './AgentPanel'
import { type AttachmentInfo, get, post, type WorldDoc } from './api'
import { SettingsModal, shortModel } from './Settings'
import { navigate, openSettings, StartPlay, useMode, useToast } from './shell'

interface WorkRow {
  id: string
  title: string
  head: number
  created_at: string
  subtitle: string
  premise: string
  /** 封面图片地址；没有封面是 null */
  cover: string | null
  /** 最近一局没结束的游玩存档：有就显示「继续」 */
  resume: { id: string; label: string; version: number; updated_at: string } | null
}
type Starter = 'demo' | 'blank'

/** 和 packages/agents/src/assistant.ts 的 DRAFT_PREFIX 一致：系统提示据此进入「从零起草」 */
const DRAFT_PREFIX = '（从零起草）'

export function Works() {
  const [works, setWorks] = useState<WorkRow[] | null>(null)
  const [creating, setCreating] = useState(false)
  const [starting, setStarting] = useState<{ id: string; head: number; doc: WorldDoc } | null>(null)
  const toast = useToast()
  useEffect(() => {
    get<WorkRow[]>('/works').then(setWorks, toast.show)
  }, [])
  const start = async (w: WorkRow) => {
    try {
      const { doc } = await get<{ doc: WorldDoc }>(`/works/${w.id}/versions/${w.head}`)
      setStarting({ id: w.id, head: w.head, doc })
    } catch (e) {
      toast.show(e)
    }
  }

  const [q, setQ] = useState('')
  const shown = works?.filter((w) => !q.trim() || `${w.title} ${w.subtitle} ${w.premise}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <div className="home">
      <Sidebar count={works?.length} onNew={() => setCreating(true)} />
      <main className="home-main">
        <DraftBox />
        <div className="lib-h">
          <h3 className="works-h">我的剧本</h3>
          {!!works?.length && <span className="mute" style={{ fontSize: 12 }}>{works.length} 个</span>}
          <span className="spacer" />
          {(works?.length ?? 0) > 4 && <input className="lib-search" type="search" aria-label="搜索剧本" placeholder="搜索标题、前情…" value={q} onChange={(e) => setQ(e.target.value)} />}
          <button className="btn primary sm" type="button" onClick={() => setCreating(true)}>
            ＋ 新建剧本
          </button>
        </div>
        {!works && <p className="dim">加载中…</p>}
        {works?.length === 0 && <p className="dim">还没有剧本。</p>}
        {shown && works && shown.length === 0 && works.length > 0 && <p className="dim">没有找到「{q}」。</p>}
        <ul className="work-grid" aria-label="剧本列表">
          {shown?.map((w) => (
            <li key={w.id} className="work-card" aria-label={w.title}>
              <div className={`cover${w.cover ? '' : ' none'}`} style={w.cover ? undefined : fallbackCover(w)} data-glyph={[...w.title][0] ?? ''} onClick={() => (w.resume ? navigate(`/play/${w.resume.id}`) : start(w))} aria-hidden="true">
                {w.cover && <img src={w.cover} alt="" loading="lazy" />}
              </div>
              <div className="wc-body">
                <strong className="wc-title">{w.title}</strong>
                {w.subtitle && <span className="wc-sub">{w.subtitle}</span>}
                {w.premise && <p className="wc-premise">{w.premise}</p>}
                <span className="wc-meta mono">
                  v{w.head} · {w.resume ? `上次玩到 ${fmtWhen(w.resume.updated_at)}${w.resume.version !== w.head ? `（v${w.resume.version}）` : ''}` : `创建于 ${w.created_at.slice(0, 10)}`}
                </span>
                <div className="wc-actions">
                  <button className="btn sm" type="button" onClick={() => navigate(`/w/${w.id}`)}>
                    编辑
                  </button>
                  {w.resume ? (
                    <>
                      <button className="btn sm" type="button" onClick={() => start(w)}>
                        重新开始
                      </button>
                      <button className="btn primary sm" type="button" onClick={() => navigate(`/play/${w.resume!.id}`)}>
                        ▶ 继续
                      </button>
                    </>
                  ) : (
                    <button className="btn primary sm" type="button" onClick={() => start(w)}>
                      ▶ 开始
                    </button>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </main>
      {creating && <NewWork onClose={() => setCreating(false)} />}
      {starting && <StartPlay doc={starting.doc} workId={starting.id} source={{ version: starting.head }} mode="play" onClose={() => setStarting(null)} />}
      {toast.node}
    </div>
  )
}

/** 上次玩的时间：今天只写几点，否则写日期 */
function fmtWhen(iso: string) {
  const d = new Date(iso)
  return new Date().toDateString() === d.toDateString() ? `今天 ${d.toTimeString().slice(0, 5)}` : `${d.getMonth() + 1}月${d.getDate()}日`
}

/** 没有封面的剧本：按 id 取一个色相，画一块暗色渐变，中间是标题的第一个字（用 CSS 伪元素画，不进文字内容） */
function fallbackCover(w: WorkRow) {
  let h = 0
  for (const ch of w.id) h = (h * 31 + ch.charCodeAt(0)) % 360
  return { background: `radial-gradient(120% 80% at 30% 20%, hsl(${h} 32% 26%), transparent 60%), linear-gradient(160deg, hsl(${h} 26% 16%), hsl(${(h + 40) % 360} 22% 8%))` }
}

/** 首页左侧栏：品牌、导航、模型状态（点开模型设置） */
function Sidebar({ count, onNew }: { count?: number; onNew: () => void }) {
  const mode = useMode()
  const [settings, setSettings] = useState(false)
  useEffect(() => {
    const f = () => setSettings(true)
    window.addEventListener('open-settings', f)
    return () => window.removeEventListener('open-settings', f)
  }, [])
  const focusDraft = () => {
    const t = document.querySelector<HTMLTextAreaElement>('textarea[aria-label="剧本设想"]')
    t?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    t?.focus()
  }
  return (
    <aside className="home-side" aria-label="导航">
      <a className="brand" href="#/" style={{ textDecoration: 'none' }}>
        <span className="en">TRPG Studio</span>
        <span className="zh">剧本创作与试玩</span>
      </a>
      <nav className="side-nav">
        <button type="button" className="item on" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
          <Glyph d="M4 19.5V5a2 2 0 0 1 2-2h14v15H6a2 2 0 0 0-2 2zm0 0A2 2 0 0 0 6 22h14M8 7h8" />
          剧本库{count !== undefined && <span className="badge">{count}</span>}
        </button>
        <button type="button" className="item" onClick={focusDraft}>
          <Glyph d="M12 3l1.8 4.7L18.5 9l-4.7 1.8L12 15.5l-1.8-4.7L5.5 9l4.7-1.3zM18 15l.9 2.1L21 18l-2.1.9L18 21l-.9-2.1L15 18l2.1-.9z" />
          AI 起草
        </button>
        <button type="button" className="item" onClick={onNew}>
          <Glyph d="M12 5v14M5 12h14" />
          新建剧本
        </button>
      </nav>
      <span className="spacer" />
      {mode && (
        <button className="side-models" type="button" onClick={() => setSettings(true)} aria-label="模型设置" title="点击设置模型">
          <span className="label">模型</span>
          {(['kp', 'assistant'] as const).map((r) => (
            <span key={r} className={`chip ${mode.connected[r] ? 'teal' : 'red'}`}>
              {r === 'kp' ? '主持人' : 'Agent'} · {shortModel(mode.roles[r])}
            </span>
          ))}
        </button>
      )}
      <a className="side-link" href="https://github.com/PainterPuppets/trpg-studio" target="_blank" rel="noreferrer">
        源码与文档 ↗
      </a>
      {/* 侧栏是 sticky（自成层叠上下文），弹窗挂到 body 上，才不会被卡片盖住 */}
      {settings && createPortal(<SettingsModal onClose={() => setSettings(false)} />, document.body)}
    </aside>
  )
}
const Glyph = ({ d }: { d: string }) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
)

const ACCEPT = '.pdf,.docx,.md,.markdown,.txt,.html,.htm,.csv,.json,.yaml,.yml,.png,.jpg,.jpeg,.gif,.webp'
const OK_EXT = new Set(ACCEPT.split(',').map((x) => x.slice(1)))

/**
 * 起草输入框：和编辑器里 Agent 的输入框一个样子。设想、设定集至少有一样；
 * 发送时服务端先读完所有文件（有读不了的就整个拒绝，标出是哪个），再建剧本、挂附件，然后进编辑器让 Agent 起草。
 */
function DraftBox() {
  const meta = useMode()
  const noAgent = !!meta && !meta.connected.assistant
  const [idea, setIdea] = useState('')
  const [files, setFiles] = useState<{ key: string; file: File; error?: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const add = (list: FileList | File[]) => {
    setErr(null)
    // 先拷出来：FileList 是活的，选择框清空后就没了
    const picked = Array.from(list).map((file) => {
      const ext = file.name.toLowerCase().split('.').pop() ?? ''
      return { key: `${file.name}-${file.size}-${Math.random()}`, file, error: OK_EXT.has(ext) ? undefined : ext === 'doc' ? '不支持旧版 .doc，请另存为 .docx 或 PDF' : '不支持这种文件' }
    })
    setFiles((f) => [...f, ...picked])
  }
  const bad = files.some((f) => f.error)
  const ok = (idea.trim().length >= 4 || files.length > 0) && !bad && !noAgent && !!meta && !busy
  const send = async () => {
    if (!ok) return
    setBusy(true)
    setErr(null)
    try {
      const fd = new FormData()
      fd.append('idea', idea.trim())
      for (const f of files) fd.append('file', f.file)
      const r = await fetch('/api/works/draft', { method: 'POST', body: fd })
      const j = (await r.json()) as { id: string; sid: string; attachments: AttachmentInfo[]; error?: string; file?: string }
      if (!r.ok) {
        if (j.file) setFiles((fs) => fs.map((f) => (f.file.name === j.file ? { ...f, error: j.error?.replace(`《${j.file}》`, '') } : f)))
        else setErr(j.error ?? `HTTP ${r.status}`)
        setBusy(false)
        return
      }
      const text = idea.trim() || (files.length > 1 ? '按附件里的设定集起草这个剧本。' : '按附件里的文档起草这个剧本。')
      sessionStorage.setItem('agentAutoSend', JSON.stringify({ sid: j.sid, text: `${DRAFT_PREFIX}${text}`, attachments: j.attachments }))
      navigate(`/w/${j.id}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }
  return (
    <section
      className={`draftbox${dragging ? ' dragging' : ''}`}
      aria-label="AI 起草新剧本"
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
        add(e.dataTransfer.files)
      }}
    >
      <h2>想做一个什么样的剧本？</h2>
      <p className="dim">写一句设想，或者把设定集、故事大纲、旧剧本、地图拖进来。AI 会读完再起草一份能玩的剧本，你审阅、试玩，满意了再保存。</p>
      <div className={`cbox${noAgent ? ' off' : ''}`}>
        {noAgent && (
          <div className="cbox-banner" role="status" data-testid="not-connected-assistant">
            <span>未连接模型 · AI 起草需要一个 Agent 模型</span>
            <button className="btn sm" type="button" onClick={openSettings}>
              去设置
            </button>
          </div>
        )}
        {files.length > 0 && (
          <div className="cbox-refs">
            {files.map((f) => (
              <span key={f.key} className={`att-chip${f.error ? ' bad' : ''}`} data-testid="draft-file" title={f.error ?? f.file.name}>
                <FileIcon />
                <span className="att-t">
                  <span className="att-n">{f.file.name}</span>
                  <span className="att-s">{f.error ?? (busy ? `${fmtSize(f.file.size)} · 读取中…` : fmtSize(f.file.size))}</span>
                </span>
                <button type="button" disabled={busy} onClick={() => setFiles((x) => x.filter((y) => y.key !== f.key))} aria-label={`移除附件 ${f.file.name}`}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          aria-label="剧本设想"
          rows={3}
          value={idea}
          disabled={busy}
          onChange={(e) => setIdea(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault()
              add(e.clipboardData.files)
            }
          }}
          placeholder={files.length ? '可以不写，AI 按设定集起草。也可以补一句要求，比如「改成 1–2 人、半小时的短团」' : '例如：1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人。'}
        />
        <div className="cbox-bar">
          <button className="ibtn" type="button" aria-label="上传设定集" title="上传设定集：PDF、Word、图片、Markdown、TXT（也可以拖进来或粘贴）" onClick={() => input.current?.click()} disabled={busy}>
            <Icon name="plus" />
          </button>
          <input
            ref={input}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            aria-label="选择设定集文件"
            onChange={(e) => {
              if (e.target.files?.length) add(e.target.files)
              e.target.value = ''
            }}
          />
          <span className="dim" style={{ fontSize: 12, marginLeft: 4 }}>
            {busy ? (files.length ? '正在读取设定集…' : '正在新建…') : 'PDF、Word、图片、Markdown、TXT'}
          </span>
          <span className="spacer" />
          <button className="sendbtn" type="button" disabled={!ok} onClick={send} aria-label="起草" title="起草（Enter）">
            {busy ? <span className="spin" /> : <Icon name="up" />}
          </button>
        </div>
      </div>
      {dragging && (
        <div className="drop-hint" aria-hidden="true" style={{ inset: 0 }}>
          <FileIcon />
          松开添加设定集
        </div>
      )}
      {err && (
        <div className="issues" style={{ marginTop: 8 }}>
          <span className="error">{err}</span>
        </div>
      )}
    </section>
  )
}

function NewWork({ onClose }: { onClose: () => void }) {
  const [starter, setStarter] = useState<Starter>('demo')
  const [title, setTitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [rulesets, setRulesets] = useState<{ id: string; label: string; blurb: string }[]>([])
  const [ruleset, setRuleset] = useState('coc7')
  useEffect(() => {
    get<{ id: string; label: string; blurb: string }[]>('/rulesets').then(setRulesets, () => {})
  }, [])

  const create = async () => {
    setBusy(true)
    setErr(null)
    try {
      const { id } = await post<{ id: string }>('/works', { starter, title: title.trim() || undefined, ...(starter === 'blank' ? { ruleset } : {}) })
      navigate(`/w/${id}`)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }

  const options: { id: Starter; label: string; hint: string }[] = [
    { id: 'demo', label: '示例剧本「渡口夜灯」', hint: '原创的 CoC 入门模组：7 个地点、5 个 NPC、两条任务。' },
    { id: 'blank', label: '空白剧本', hint: '只有一个起始地点和一名默认角色，从头自己写。' },
  ]
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" style={{ width: 'min(620px, 94vw)' }} role="dialog" aria-label="新建剧本" onClick={(e) => e.stopPropagation()}>
        <h2>新建剧本</h2>
        <div role="radiogroup" aria-label="从哪里开始" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {options.map((o) => (
            <label key={o.id} className={`pick ${starter === o.id ? 'on' : ''}`}>
              <input type="radio" name="starter" checked={starter === o.id} onChange={() => setStarter(o.id)} aria-label={o.label} />
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <strong style={{ fontWeight: 500 }}>{o.label}</strong>
                <span className="dim" style={{ fontSize: 12 }}>
                  {o.hint}
                </span>
              </span>
            </label>
          ))}
        </div>
        {starter === 'blank' && (
          <>
            <label className="field">
              <span className="label">标题（可选）</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="未命名剧本" maxLength={40} />
            </label>
            {rulesets.length > 0 && (
              <label className="field">
                <span className="label">规则</span>
                <select value={ruleset} onChange={(e) => setRuleset(e.target.value)} aria-label="规则">
                  {rulesets.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label} —— {r.blurb}
                    </option>
                  ))}
                  <option value="none">不带规则 —— 之后自己加变量和规则，或让 Agent 套一个规则包</option>
                </select>
                <span className="hint">规则包整份复制进剧本（「规则」一栏），之后可以随意改。</span>
              </label>
            )}
          </>
        )}
        <p className="hint">想让 AI 起草？用剧本列表上方的输入框：写一句设想，或者直接拖进设定集。</p>
        {err && (
          <div className="issues">
            <span className="error">{err}</span>
          </div>
        )}
        <div className="row">
          <span className="spacer" />
          <button className="btn ghost" type="button" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" type="button" disabled={busy} onClick={create}>
            新建
          </button>
        </div>
      </div>
    </div>
  )
}
