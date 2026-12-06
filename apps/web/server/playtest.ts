// 编辑 Agent 的试玩：Agent 像玩家一样玩它此刻看到的作品，验证改动真的生效。
// 不另写一套逻辑：开局、换页、点动作、说话、触发器、主动消息都调用和 /api/play/* 路由同一组函数，
// 只多两样只给 Agent 的东西：peek（只拼这一轮会给主持人的上下文，不调模型、不记回合）和 set（直接改变量、时间）。
// act / goto 之前先把当前画面渲染出来，看这个入口玩家点不点得到（可见、没被挡住）；点不到就不执行，告诉 Agent 入口在哪个页面。
// 截图浏览器用不了、或入口由页面脚本触发时没法确认，照常执行并注明。
import type { Media, PlaytestRequest, PlaytestStep } from '@trpg/agents'
import { type ContextInfo, type GameState, migrateState, screenOf, threadKey, turnPage } from '@trpg/runtime'
import { expandParts, INVESTIGATOR_TEMPLATES, isTemplateId, pageRefs, speakerBlocks, type WorldDoc } from '@trpg/schema'
import { createHash } from 'node:crypto'

import { Conflict, type Db } from './db'
import type { Measured } from './preview'
import type { ChatMsg, StageState } from '../src/stage/srcdoc'

type Shot = { name: string; png: Buffer; list: Measured[]; errors: string[] }

export interface PlaytestDeps {
  db: Db
  startSave(workId: string, label: string, version: number, session: string | null, doc: WorldDoc, investigators: string[], seed?: string, byAgent?: boolean): string
  actOn(saveId: string, body: { action: string; element?: string; args?: Record<string, unknown> }): { ok: true; events: string[] } | { ok: false; reason: string }
  gotoOn(saveId: string, page: string | null): void
  fireTriggers(saveId: string): { id: string; name: string; reason: string; error?: string }[]
  pump(saveId: string): Promise<void>
  /** 真实的一回合（主持人模型）；没连接模型时抛 NoModel */
  say(saveId: string, input: string, signal: AbortSignal): Promise<void>
  /** 只拼上下文 */
  peek(saveId: string, input: string, signal: AbortSignal): Promise<ContextInfo>
  /** 页面看到的状态（和试玩前端拿到的 stage 一样） */
  stage(saveId: string): { state: unknown; people: { id: string; name: string }[]; pages: { id: string; notices: { seq: number; turn: number; text: string }[] }[]; pumpError: string | null }
  kpView(saveId: string): { triggers: { id: string; name: string; fired: boolean; due: boolean; reason: string }[]; outbox: { page: string; from?: string; prompt?: string; text: string }[]; actions: unknown[] }
  render(doc: WorldDoc, page: string, state: StageState, chat: ChatMsg[] | undefined, req: { viewport?: 'short' | 'tall'; annotate?: boolean; grid?: boolean }, signal?: AbortSignal): Promise<Shot[]>
  join(shots: Shot[]): Promise<Buffer>
  report(shot: Shot): string
}

const fingerprint = (doc: WorldDoc) => createHash('sha1').update(JSON.stringify(doc)).digest('hex')
const pad2 = (n: number) => String(n).padStart(2, '0')
const clock = (s: GameState) => `第 ${s.day} 天 ${pad2(Math.floor(s.minute / 60))}:${pad2(s.minute % 60)}`
const clip = (t: string, n = 600) => (t.length > n ? `${t.slice(0, n)}……（共 ${t.length} 字）` : t)
const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v))

export function createPlaytest(deps: PlaytestDeps) {
  const { db } = deps
  /** 开局时的作品指纹：接着玩时作品已经改过就提醒 */
  const started = new Map<string, string>()

  const pageName = (doc: WorldDoc, id: string | null) => (id ? `${doc.pages.find((p) => p.id === id)?.name ?? id}（${id}）` : '叙述界面（这里没有画面）')

  /** 状态里 Agent 关心的部分：前后一比就是这一步改了什么 */
  const snap = (saveId: string) => {
    const sv = db.save(saveId)
    const s = migrateState(sv.doc, sv.state)
    return {
      screen: screenOf(sv.doc, s),
      clock: clock(s),
      vars: { ...s.vars, ...Object.fromEntries(Object.entries(s.players[0]?.vars ?? {}).map(([k, v]) => [`player.${k}`, v])) } as Record<string, unknown>,
      done: [...(s.done ?? [])],
      fired: [...(s.fired ?? [])],
      outbox: (s.outbox ?? []).map((o) => `${o.page}${o.text?.trim() ? `：「${clip(o.text, 60)}」` : o.prompt ? `（提示：${clip(o.prompt, 60)}）` : ''}`),
      location: s.players[0]?.location ?? null,
      ended: s.ended ? (typeof s.ended === 'object' ? (s.ended as { title?: string }).title ?? '结局' : '结局') : null,
      turns: db.turns(saveId).length,
    }
  }
  type Snap = ReturnType<typeof snap>
  const diff = (doc: WorldDoc, a: Snap, b: Snap): string[] => {
    const out: string[] = []
    if (a.screen !== b.screen) out.push(`画面：${pageName(doc, a.screen)} → ${pageName(doc, b.screen)}`)
    if (a.location !== b.location) out.push(`玩家位置：${a.location} → ${b.location}`)
    if (a.clock !== b.clock) out.push(`时间：${a.clock} → ${b.clock}`)
    for (const k of new Set([...Object.keys(a.vars), ...Object.keys(b.vars)])) if (show(a.vars[k]) !== show(b.vars[k])) out.push(`变量 ${k}：${show(a.vars[k])} → ${show(b.vars[k])}`)
    const done = b.done.filter((x) => !a.done.includes(x))
    if (done.length) out.push(`做过的动作 + ${done.join('、')}`)
    const fired = b.fired.filter((x) => !a.fired.includes(x))
    if (fired.length) out.push(`触发器触发：${fired.map((id) => `${doc.triggers.find((t) => t.id === id)?.name ?? id}（${id}）`).join('、')}`)
    const queued = b.outbox.filter((x) => !a.outbox.includes(x))
    if (queued.length) out.push(`排进发件队列的主动消息（say 之前会由主持人发出）：${queued.join('；')}`)
    if (!a.ended && b.ended) out.push(`结局：${b.ended}`)
    return out
  }

  /** 对话页上的消息（截图用）：这条消息线上的回合 + 页面提示 */
  const chatOf = (saveId: string, doc: WorldDoc, pageId: string, stage: ReturnType<PlaytestDeps['stage']>): ChatMsg[] | undefined => {
    const page = doc.pages.find((p) => p.id === pageId)
    if (!page || !(page.kind === 'chat' || (page.kind === 'scene' && page.place))) return undefined
    const multi = page.kind === 'scene' || page.members.length > 0
    const single = multi ? null : page.npc ? { id: page.npc, name: doc.npcs.find((n) => n.id === page.npc)?.name ?? page.npc } : null
    const firstChat = doc.pages.find((x) => x.kind === 'chat')?.id ?? null
    const key = threadKey(doc, pageId)
    const notices = stage.pages.find((p) => p.id === pageId)?.notices ?? []
    const out: ChatMsg[] = []
    for (const t of db.turns(saveId)) {
      const on = turnPage(doc, t) ?? (t.idx === 0 ? firstChat : null)
      if (threadKey(doc, on) !== key) continue
      if (t.input) out.push({ id: `u-${t.idx}`, role: 'user', text: t.input })
      speakerBlocks(t.narration, stage.people, single).forEach((b, j) => out.push(b.who ? { id: `t-${t.idx}-${j}`, role: 'npc', text: b.text, from: b.who } : { id: `t-${t.idx}-${j}`, role: page.kind === 'scene' ? 'narration' : 'npc', text: b.text }))
      for (const n of notices.filter((x) => x.turn === t.idx)) out.push({ id: `n-${n.seq}`, role: 'notice', text: n.text })
    }
    for (const n of notices) if (!out.some((o) => o.id === `n-${n.seq}`)) out.push({ id: `n-${n.seq}`, role: 'notice', text: n.text })
    return out
  }

  /** 渲染这一局当前的画面；叙述界面返回 null */
  const renderNow = async (saveId: string, req: { viewport?: 'short' | 'tall'; annotate?: boolean; grid?: boolean }, signal?: AbortSignal) => {
    const sv = db.save(saveId)
    const screen = screenOf(sv.doc, migrateState(sv.doc, sv.state))
    if (!screen) return null
    const stage = deps.stage(saveId)
    const shots = await deps.render(sv.doc, screen, stage.state as StageState, chatOf(saveId, sv.doc, screen, stage), { viewport: req.viewport ?? 'tall', annotate: req.annotate, grid: req.grid }, signal)
    return { screen, shots }
  }

  /** 玩家能不能在当前画面上点到这个动作 / 跳转。返回一句说明；点不到时以「⚠」开头（这一步不执行） */
  const entryCheck = async (saveId: string, kind: 'action' | 'goto', target: string | null, signal?: AbortSignal): Promise<string> => {
    const sv = db.save(saveId)
    const screen = screenOf(sv.doc, migrateState(sv.doc, sv.state))
    if (!screen) return '（当前是叙述界面，没有可点的画面）'
    // 收起界面：玩家一般用页面脚本（studio.goto(null) 或回到 studio.state.scene）收起，画面上量不出来
    if (kind === 'goto' && target === null) return '（收起当前界面，回到人所在地点的画面）'
    let list: Measured[] | null = null
    let why = ''
    try {
      const r = await renderNow(saveId, { viewport: 'tall', annotate: false }, signal)
      list = r?.shots[0]?.list ?? null
    } catch (e) {
      why = e instanceof Error ? e.message.split('\n')[0] : String(e)
    }
    const page = sv.doc.pages.find((p) => p.id === screen)!
    const parts = Object.fromEntries(sv.doc.pages.filter((x) => x.kind === 'part').map((x) => [x.id, x.html]))
    const refs = pageRefs(expandParts(page.html, parts))
    const src = expandParts(page.html, parts)
    // 页面脚本里用变量调用（studio.goto(t.page)）：静态查不到目标，画面上也量不出来
    const dynamic = new RegExp(`studio\\.${kind === 'action' ? 'act' : 'goto'}\\(\\s*(?!["'\`])[^)\\s]`).test(src)
    const inScript = (kind === 'action' ? refs.actions : refs.pages).some((r) => r.id === target)
    // 这个入口写在哪些页面上（展开片段后）：点不到时告诉 Agent 该先走到哪
    const where = target === null ? [] : sv.doc.pages.filter((p) => p.kind !== 'part' && p.id !== screen && (kind === 'action' ? pageRefs(expandParts(p.html, parts)).actions : pageRefs(expandParts(p.html, parts)).pages).some((r) => r.id === target)).map((p) => `${p.name}（${p.id}）`)
    const cur = sv.doc.pages.find((p) => p.id === screen)
    const overlay = cur && !(cur.kind === 'scene' && cur.place) ? '当前是手机、私信这类拿在手里的界面：goto null 收起，回到人所在地点的画面。' : ''
    const go = (where.length ? `入口在页面：${where.join('、')}，先走过去再点。` : '作品里没有页面放这个入口。') + overlay
    const label = (m: Measured) => `${m.el ? `data-el="${m.el}"` : `<${m.tag}>`}${m.text ? `「${m.text}」` : ''}`
    if (list) {
      const hits = list.filter((m) => (kind === 'action' ? m.action === target : m.goto === target))
      const ok = hits.find((m) => m.status === 'ok' || m.status === 'partial')
      if (ok) return `画面上点得到：${label(ok)}，屏幕 x ${ok.x}%、y ${ok.y}%`
      if (hits.length) return `⚠ 入口在画面上但玩家点不到：${hits.map((m) => `${label(m)} ${m.detail || m.status}`).join('；')}`
      const avail = list.filter((m) => (m.action || m.goto) && (m.status === 'ok' || m.status === 'partial')).map((m) => `${m.action ? `动作 ${m.action}` : `跳到 ${m.goto}`}（${label(m)}）`)
      const near = `画面上能点的：${avail.join('、') || '无'}`
      if (!inScript && dynamic) return `（页面脚本里用变量调用 studio.${kind === 'action' ? 'act' : 'goto'}(…)，没法确认玩家能不能走到「${target}」，照常执行。${near}）`
      if (inScript) return `页面脚本里有 studio.${kind === 'action' ? 'act' : 'goto'}("${target}")，没有对应的可点元素，没法确认玩家点得到。${near}`
      if (kind === 'goto' && target === null) return `（收起界面：画面上没有找到 data-goto 的收起入口，页面可能用脚本收起。${near}）`
      return `⚠ 当前画面「${page.name}」上没有这个入口，玩家点不到。${go}${near}`
    }
    // 截图浏览器用不了：只能看页面源码里有没有引用
    return inScript ? `（没检查画面：${why}。页面源码里引用了它）` : `（没检查画面：${why}。注意页面「${page.name}」的源码里没有引用它，玩家可能点不到）`
  }

  const loreLines = (c: ContextInfo, full: boolean) => {
    const out: string[] = []
    if (c.lore?.length) out.push('世界书：\n' + c.lore.map((l) => `  ${l.hit ? '✓ 命中' : '✗ 未命中'} ${l.title}（${l.id}）：${l.reason}`).join('\n'))
    else out.push('世界书：没有条目')
    out.push(c.events?.length ? `带上的「上次对话之后发生的事」：${c.events.map((e) => `「${e.text}」`).join('、')}` : '带上的「上次对话之后发生的事」：无')
    if (full) out.push(`发给主持人的本轮上下文全文：\n${c.text}`)
    return out
  }

  const setStep = (saveId: string, step: PlaytestStep): string[] => {
    const sv = db.save(saveId)
    const s = migrateState(sv.doc, sv.state)
    const notes: string[] = []
    for (const [k, v] of Object.entries(step.vars ?? {})) {
      const id = k.replace(/^player\./, '')
      const def = sv.doc.vars.find((x) => x.id === id)
      if (!def) {
        notes.push(`没有变量「${k}」，没改`)
        continue
      }
      if (def.scope === 'character') for (const p of s.players) p.vars[id] = v as never
      else if (def.scope === 'npc') notes.push(`「${k}」是每个 NPC 一份的变量，set 不支持，没改`)
      else s.vars[id] = v as never
    }
    if (step.time) {
      const m = /^(\d{1,2}):(\d{2})$/.exec(step.time)
      if (!m) notes.push(`时间「${step.time}」看不懂，要写成「23:00」`)
      else {
        const target = Number(m[1]) * 60 + Number(m[2])
        if (target <= s.minute) s.day += 1
        s.minute = target
      }
    }
    db.setState(saveId, s)
    deps.fireTriggers(saveId)
    return notes
  }

  const step = async (saveId: string, st: PlaytestStep, full: boolean, signal: AbortSignal, media: Media[]): Promise<string> => {
    const doc = db.save(saveId).doc
    const before = snap(saveId)
    const lines: string[] = []
    const after = () => {
      const d = diff(doc, before, snap(saveId))
      return d.length ? d.map((x) => `  · ${x}`).join('\n') : '  · 状态没有变化'
    }
    switch (st.do) {
      case 'goto': {
        if (st.page === undefined) return 'goto 要写 page（页面 id、地点 id，或 null 收起）'
        const check = await entryCheck(saveId, 'goto', st.page, signal)
        if (check.startsWith('⚠')) return `goto ${st.page}：✗ 玩家点不到，没有执行。\n  ${check}`
        try {
          deps.gotoOn(saveId, st.page)
        } catch (e) {
          if (!(e instanceof Conflict)) throw e
          return `goto ${st.page}：✗ 做不到：${e.message}\n  ${check}`
        }
        deps.fireTriggers(saveId)
        return `goto ${st.page}：✓\n  ${check}\n${after()}`
      }
      case 'act': {
        if (!st.action) return 'act 要写 action'
        const check = await entryCheck(saveId, 'action', st.action, signal)
        if (check.startsWith('⚠')) return `act ${st.action}：✗ 玩家点不到，没有执行。\n  ${check}`
        const r = deps.actOn(saveId, { action: st.action, element: 'playtest', args: st.args })
        if (!r.ok) return `act ${st.action}：✗ 引擎拒绝：${r.reason}（状态不变）\n  ${check}`
        deps.fireTriggers(saveId)
        lines.push(`act ${st.action}：✓${r.events.length ? ` 事件：${r.events.map((e) => `「${e}」`).join('、')}` : ''}`, `  ${check}`, after())
        return lines.join('\n')
      }
      case 'peek': {
        if (!st.text?.trim()) return 'peek 要写 text'
        const c = await deps.peek(saveId, st.text, signal)
        return [`peek「${st.text}」（只拼上下文，没调模型，没记回合）：在 ${pageName(doc, c.page ?? null)} 上`, ...loreLines(c, full).map((x) => `  ${x}`)].join('\n')
      }
      case 'say': {
        if (!st.text?.trim()) return 'say 要写 text'
        // 先把排队的主动消息发完（和玩家在界面上等对方发完再说话一样）
        await deps.pump(saveId)
        const n0 = db.turns(saveId).length
        try {
          await deps.say(saveId, st.text, signal)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          return `say「${st.text}」：✗ ${msg}${/模型|model/i.test(msg) ? '。没有主持人模型时用 peek 看上下文' : ''}`
        }
        await deps.pump(saveId)
        const turns = db.turns(saveId).slice(n0)
        lines.push(`say「${st.text}」：✓`)
        for (const t of turns) {
          const ctx = t.context as (ContextInfo & { proactive?: { from?: string } }) | null
          const where = pageName(doc, turnPage(doc, t))
          if (t.input) {
            lines.push(`  主持人在 ${where} 回复：\n${clip(t.narration).replace(/^/gm, '    ')}`)
            if (ctx) lines.push(...loreLines(ctx, full).map((x) => `  ${x}`))
          } else lines.push(`  之后的主动消息（${where}${ctx?.proactive?.from ? `，来自触发器 ${ctx.proactive.from}` : ''}）：\n${clip(t.narration, 300).replace(/^/gm, '    ')}`)
        }
        const err = deps.stage(saveId).pumpError
        if (err) lines.push(`  主动消息没发出去：${err}`)
        lines.push(after())
        return lines.join('\n')
      }
      case 'set': {
        const notes = setStep(saveId, st)
        return [`set（测试捷径，玩家做不到）：`, ...notes.map((n) => `  · ${n}`), after()].join('\n')
      }
      case 'look': {
        const r = await renderNow(saveId, { viewport: st.viewport ?? 'tall', annotate: true, grid: st.grid }, signal)
        if (!r) return `look：当前是叙述界面（所在地点没有画面），没有截图`
        media.push({ mediaType: 'image/png', data: new Uint8Array(await deps.join(r.shots)), name: `${r.screen}-playtest.png` })
        return `look：${pageName(doc, r.screen)}，截图见附件 ${media.length}（青色框是 data-el 元素）\n${deps.report(r.shots[0])}`
      }
      case 'state': {
        const s = snap(saveId)
        const kv = deps.kpView(saveId)
        const vars = Object.entries(s.vars).map(([k, v]) => `${k}=${show(v)}`).join('，') || '无'
        return [
          `state：${s.clock}，画面 ${pageName(doc, s.screen)}，玩家在 ${s.location}${s.ended ? `，已结局：${s.ended}` : ''}`,
          `  变量：${vars}`,
          `  做过的动作：${s.done.join('、') || '无'}`,
          `  触发器：\n${kv.triggers.map((t) => `    ${t.fired ? '已触发' : t.due ? '到了（下次检查时触发）' : '未触发'} ${t.name}（${t.id}）${t.fired ? '' : `：${t.reason}`}`).join('\n') || '    无'}`,
          `  排队的主动消息：${s.outbox.join('；') || '无'}`,
        ].join('\n')
      }
    }
  }

  return async (sessionId: string, doc: WorldDoc, req: PlaytestRequest, signal?: AbortSignal): Promise<{ text: string; media: Media[] }> => {
    const sig = signal ?? new AbortController().signal
    const head: string[] = []
    let saveId = req.save
    const fp = fingerprint(doc)
    if (saveId) {
      const sv = db.save(saveId)
      if (!sv.by_agent || sv.session_id !== sessionId) throw new Error(`存档 ${saveId} 不是你用 playtest 开的局，只能接着玩自己开的局；不写 save 就新开一局`)
      const was = started.get(saveId)
      head.push(`接着玩存档 ${saveId}`)
      if (was && was !== fp) head.push('注意：这一局开局之后作品又改过，局里还是开局时的作品。要验证新改动，不写 save 重新开一局。')
    } else {
      const ses = db.session(sessionId)
      let d = doc
      const inv = req.investigator ?? d.investigators[0]?.id ?? INVESTIGATOR_TEMPLATES[0].id
      if (isTemplateId(inv) && !d.investigators.some((v) => v.id === inv)) d = { ...d, investigators: [...d.investigators, INVESTIGATOR_TEMPLATES.find((t) => t.id === inv)!.make()] }
      if (!d.investigators.some((v) => v.id === inv)) throw new Error(`没有玩家角色「${inv}」。有：${d.investigators.map((v) => v.id).join('、')}`)
      saveId = deps.startSave(ses.work_id, `Agent 试玩 · v${ses.base_version} + 草稿`, ses.base_version, sessionId, d, [inv], req.seed, true)
      started.set(saveId, fp)
      deps.fireTriggers(saveId)
      const s0 = snap(saveId)
      head.push(`新开一局：存档 ${saveId}（玩家角色 ${d.investigators.find((v) => v.id === inv)?.name ?? inv}），${s0.clock}，画面 ${pageName(d, s0.screen)}`)
    }
    const media: Media[] = []
    const out: string[] = []
    for (const [i, st] of req.steps.entries()) {
      if (sig.aborted) throw new Error('已停止')
      try {
        const r = await step(saveId, st, !!req.full, sig, media)
        out.push(`${i + 1}. ${r}`)
        // 玩家走不通的地方停下：后面的步骤在错的状态上跑，结果会误导
        if (/^(act|goto) .*：✗ 玩家点不到/.test(r) && i < req.steps.length - 1) {
          out.push(`后面 ${req.steps.length - 1 - i} 步没有执行（上一步玩家走不通）。按提示走到入口所在的画面，用 save 接着玩。`)
          break
        }
      } catch (e) {
        out.push(`${i + 1}. ${st.do}：✗ 出错：${e instanceof Error ? e.message : String(e)}（后面的步骤没有执行）`)
        break
      }
    }
    out.push(`存档 ${saveId}：之后可以用 save 接着玩；作者可以打开 #/play/${saveId} 看同一局（创作者视角里有每一轮的上下文）。`)
    return { text: [...head, '', ...out].join('\n'), media }
  }
}
