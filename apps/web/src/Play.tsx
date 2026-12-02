import { useEffect, useRef, useState } from 'react'

import { api } from './api'
import type { GameEvent, PlayerView } from './api'

interface SaveData {
  id: string
  workId: string
  version: number
  seed: string
  view: PlayerView
  events: GameEvent[]
}

export function Play({ saveId }: { saveId: string }) {
  const [save, setSave] = useState<SaveData | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [replay, setReplay] = useState<string | null>(null)
  const logRef = useRef<HTMLDivElement>(null)
  useEffect(() => void api<SaveData>('GET', `/api/saves/${saveId}`).then(setSave), [saveId])
  useEffect(() => {
    logRef.current?.scrollTo(0, logRef.current.scrollHeight)
  }, [save?.events.length])

  const send = async (input: string) => {
    if (!input.trim() || !save) return
    setBusy(true)
    try {
      const r = await api<{ events: GameEvent[]; view: PlayerView }>('POST', `/api/saves/${saveId}/turn`, { text: input })
      setSave({ ...save, view: r.view, events: [...save.events, ...r.events] })
      setText('')
    } finally {
      setBusy(false)
    }
  }
  if (!save) return <main className="page">加载中…</main>
  const v = save.view
  const rolls = save.events.filter((e): e is Extract<GameEvent, { type: 'roll' }> => e.type === 'roll')
  return (
    <main className="play">
      <div className="play-head">
        <div>
          <h1>{v.title}</h1>
          <span className="muted small">
            试玩 v{save.version} · 种子 <code>{save.seed}</code> · 第 {v.turn} 回合
          </span>
        </div>
        <div className="row wrap">
          <a className="button ghost" href={`#/works/${save.workId}`}>回到编辑器</a>
          <a className="button ghost" href={`#/works/${save.workId}?ask=${encodeURIComponent('根据最近的试玩记录，看看玩家卡在哪里，提修改建议')}`}>交给 AI 助手分析</a>
          <button className="ghost" onClick={async () => setReplay((await api('GET', `/api/saves/${saveId}/replay`)).identical ? '✓ 重放结果与存档一致' : '✗ 重放不一致')}>验证重放</button>
          {replay && <span className="small">{replay}</span>}
        </div>
      </div>
      <div className="play-grid">
        <section className="pane log" ref={logRef} aria-live="polite">
          {save.events.map((e, i) => (
            <EventLine key={i} e={e} />
          ))}
          {busy && <div className="ev narration muted">KP 正在思考…</div>}
        </section>
        <aside className="pane side">
          <h2>当前场景</h2>
          <p><strong>{v.scene.title}</strong></p>
          <h2>{v.investigator.name}</h2>
          <div className="stats">
            <span>HP {v.investigator.hp}/{v.investigator.maxHp}</span>
            <span className={v.investigator.san < v.investigator.maxSan ? 'warn-text' : ''}>SAN {v.investigator.san}/{v.investigator.maxSan}</span>
          </div>
          <h2>线索（{v.clues.length}）</h2>
          <ul className="plain small">
            {v.clues.map((c) => (
              <li key={c.id}>
                <strong>{c.title}</strong>
                {c.leads.length > 0 && <span className="muted"> → {c.leads.join('、')}</span>}
              </li>
            ))}
          </ul>
          <h2>骰子</h2>
          <ul className="plain small">
            {rolls.slice(-6).map((r, i) => (
              <li key={i} className={r.success ? 'ok-text' : 'warn-text'}>
                {r.skill} {r.roll}/{r.target} {r.success ? '成功' : '失败'}
              </li>
            ))}
            {!rolls.length && <li className="muted">还没有检定</li>}
          </ul>
        </aside>
      </div>
      {v.status === 'playing' ? (
        <div className="composer">
          <div className="row wrap quick">
            {v.destinations.map((d) => (
              <button key={d.id} className="ghost small" disabled={busy} onClick={() => send(`前往${d.title}`)} title={d.why}>
                → {d.title}
              </button>
            ))}
            {v.skillHints.map((s) => (
              <button key={s} className="ghost small" disabled={busy} onClick={() => send(`我用${s}调查这里`)}>
                🎲 {s}
              </button>
            ))}
            {v.endings.map((e) => (
              <button key={e} className="small" disabled={busy} onClick={() => send(e)}>
                ★ {e}
              </button>
            ))}
          </div>
          <form className="row" onSubmit={(e) => (e.preventDefault(), send(text))}>
            <input className="grow" value={text} onChange={(e) => setText(e.target.value)} placeholder="你要做什么？例如：我贿赂看守，把钱塞给他" aria-label="玩家行动" />
            <button type="submit" disabled={busy}>行动</button>
          </form>
        </div>
      ) : (
        <div className="composer ended">游戏结束：{v.ending}</div>
      )}
    </main>
  )
}

function EventLine({ e }: { e: GameEvent }) {
  switch (e.type) {
    case 'player':
      return <div className="ev player">{e.text}</div>
    case 'narration':
      return <div className="ev narration">{e.text}</div>
    case 'move':
      return (
        <div className="ev system">
          📍 来到「{e.title}」{e.text && <blockquote>{e.text}</blockquote>}
        </div>
      )
    case 'clue':
      return (
        <div className="ev system clue-ev">
          🔎 获得线索「{e.title}」{e.text && <blockquote>{e.text}</blockquote>}
        </div>
      )
    case 'roll':
      return (
        <div className={`ev system ${e.success ? 'ok-text' : 'warn-text'}`}>
          🎲 {e.skill}（{{ regular: '普通', hard: '困难', extreme: '极难' }[e.difficulty]}）{e.roll} / {e.target} → {e.success ? '成功' : '失败'}
        </div>
      )
    case 'san':
      return <div className="ev system warn-text">🧠 理智检定 {e.roll}：-{e.loss}（{e.before} → {e.after}）{e.reason}</div>
    case 'rejected':
      return <div className="ev system muted">⛔ 规则拒绝了 KP 的操作：{e.reason}</div>
    case 'ended':
      return <div className="ev system ok-text">★ 结局：{e.ending}</div>
  }
}
