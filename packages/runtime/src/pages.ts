// 页面和动作：玩家在场景页上点一个元素 → 引擎执行对应的动作（不经过模型）→ 状态和时间线更新。
// 触发器：条件满足（到了时间）时引擎自己执行效果，主动消息先进发件箱，由服务端逐条发出。
// 条件也在这里求值：动作的前置条件、触发器的条件、世界书的使用条件用的是同一套。
import { type Action, type Condition, type Effect, type Lore, type Npc, pageRefs, type Trigger, type WorldDoc } from '@trpg/schema'

import { execute } from './commands'
import { Rejected } from './errors'
import { advanceClock, clockLabel, type GameState, type TimelineEvent, type VarValue, worldOf } from './state'
import { migrateState, writeVar } from './vars'

/** 条件里的 var：动作 id（做过 = true）、触发器 id（触发过 = true）、整局变量，或第一名玩家角色的变量 */
export function condValue(doc: WorldDoc, s: GameState, id: string): VarValue | undefined {
  if (doc.actions.some((a) => a.id === id)) return (s.done ?? []).includes(id)
  if (doc.triggers.some((t) => t.id === id)) return (s.fired ?? []).includes(id)
  if (id in (s.vars ?? {})) return s.vars[id]
  return s.players[0]?.vars[id]
}

export function evalCondition(doc: WorldDoc, s: GameState, c: Condition): boolean {
  const v = condValue(doc, s, c.var)
  switch (c.op) {
    case '=':
      return v === c.value
    case '!=':
      return v !== c.value
    default: {
      if (typeof v !== 'number' || typeof c.value !== 'number') return false
      return c.op === '>' ? v > c.value : c.op === '>=' ? v >= c.value : c.op === '<' ? v < c.value : v <= c.value
    }
  }
}

export const condLabel = (c: Condition) => `${c.var} ${c.op} ${JSON.stringify(c.value)}`

/** 不满足的条件（空 = 都满足） */
export function failedConditions(doc: WorldDoc, s: GameState, conds: Condition[]): { cond: Condition; actual: VarValue | undefined }[] {
  return conds.filter((c) => !evalCondition(doc, s, c)).map((cond) => ({ cond, actual: condValue(doc, s, cond.var) }))
}

export interface ActionResult {
  state: GameState
  /** 这次动作写进时间线的事件 */
  events: TimelineEvent[]
  /** 改了哪些东西（给创作者视角看） */
  changes: string[]
}

/**
 * 谁在做：玩家在画面上点（默认）；主持人按玩家的话替他执行（host）；主持人扮演某个 NPC 执行（npc）
 */
export type Actor = { kind: 'player' } | { kind: 'host' } | { kind: 'npc'; id: string }

/**
 * 动作在哪能做：引用它的、属于地点的场景页所在的地点。null = 哪里都行（没有页面引用它，或者引用它的页面不属于地点，比如手机）
 */
export function actionPlaces(doc: WorldDoc, id: string): string[] | null {
  const pages = doc.pages.filter((p) => p.kind !== 'part' && pageRefs(p.html).actions.some((x) => x.id === id))
  if (!pages.length || pages.some((p) => !(p.kind === 'scene' && p.place))) return null
  return [...new Set(pages.map((p) => p.place as string))]
}

/** 这个动作此刻能不能由 actor 做；不能时给出原因 */
export function actionBlocked(doc: WorldDoc, s: GameState, a: Action, actor: Actor = { kind: 'player' }): string | null {
  if (s.ended) return '这局已经结束了'
  if (actor.kind === 'npc') {
    if (!a.by.includes(actor.id)) return `「${a.name}」不是 ${doc.npcs.find((n) => n.id === actor.id)?.name ?? actor.id} 能做的事`
  } else {
    if (!a.by.includes('player')) return `「${a.name}」不是玩家角色能做的事`
    if (actor.kind === 'host') {
      if (a.manual) return `「${a.name}」只能玩家自己在画面上点`
      const at = actionPlaces(doc, a.id)
      const here = s.players[0]?.location
      if (at && !at.includes(here)) return `「${a.name}」要在${at.map((x) => doc.locations.find((l) => l.id === x)?.name ?? x).join('或')}才能做，玩家角色现在在${doc.locations.find((l) => l.id === here)?.name ?? here}`
    }
  }
  if (a.once && (s.done ?? []).includes(a.id)) return `「${a.name}」已经做过了`
  const failed = failedConditions(doc, s, a.when)
  if (failed.length) return `「${a.name}」现在做不了：${failed.map((f) => `${condLabel(f.cond)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}`
  return null
}

/**
 * 主持人此刻能执行的动作（每轮上下文里列出来）：替玩家执行的，和 npcs 里这些 NPC 能做的。条件不满足、不在那里的不列
 */
export function hostActions(doc: WorldDoc, s: GameState, npcs: string[]): { action: Action; actor: Actor }[] {
  const out: { action: Action; actor: Actor }[] = []
  for (const a of doc.actions) {
    if (!actionBlocked(doc, s, a, { kind: 'host' })) out.push({ action: a, actor: { kind: 'host' } })
    for (const n of npcs) if (!actionBlocked(doc, s, a, { kind: 'npc', id: n })) out.push({ action: a, actor: { kind: 'npc', id: n } })
  }
  return out
}

/** 执行一个动作。不存在、做过了（once）、条件不满足、不是 actor 能做的都拒绝，状态不变 */
export function performAction(doc: WorldDoc, state: GameState, actionId: string, from?: string, actor: Actor = { kind: 'player' }): ActionResult {
  const a = doc.actions.find((x) => x.id === actionId)
  if (!a) throw new Rejected(`没有动作「${actionId}」`)
  const s = migrateState(doc, state)
  s.done ??= []
  s.timeline ??= []
  const blocked = actionBlocked(doc, s, a, actor)
  if (blocked) throw new Rejected(blocked)
  const by = actor.kind === 'host' ? 'host' : actor.kind === 'npc' ? actor.id : undefined
  const { events, changes } = applyEffects(doc, s, a.effects, { action: a.id, page: from ?? screenOf(doc, s), ...(by ? { by } : {}) })
  if (!s.done.includes(a.id)) s.done.push(a.id)
  return { state: s, events, changes }
}

/**
 * 按顺序执行效果（动作和触发器共用），直接改 s。
 * message 只进发件箱（服务端发出）；end 结束这一局
 */
export function applyEffects(doc: WorldDoc, s: GameState, effects: Effect[], src: { action?: string; trigger?: string; page: string | null; by?: string }): { events: TimelineEvent[]; changes: string[] } {
  s.timeline ??= []
  const p1 = s.players[0]
  const events: TimelineEvent[] = []
  const changes: string[] = []
  for (const e of effects) {
    if (e.do === 'set' || e.do === 'add') {
      const owner = e.var in s.vars ? 'game' : p1.id
      const cur = owner === 'game' ? s.vars[e.var] : p1.vars[e.var]
      const next = e.do === 'set' ? e.value : (typeof cur === 'number' ? cur : 0) + e.value
      const v = writeVar(doc, s, owner, e.var, next)
      changes.push(`${e.var}: ${JSON.stringify(cur)} → ${JSON.stringify(v)}`)
    } else if (e.do === 'give') {
      s.items[e.item] = { kind: 'player', id: p1.id }
      changes.push(`获得 ${e.item}`)
    } else if (e.do === 'take') {
      s.items[e.item] = { kind: 'nowhere' }
      changes.push(`失去 ${e.item}`)
    } else if (e.do === 'event') {
      const ev: TimelineEvent = { seq: ++s.seq, turn: s.turn, page: src.page, action: src.action ?? src.trigger ?? '', text: e.text, pages: e.pages, seen: false, seenOn: [], ...(src.trigger ? { trigger: src.trigger } : {}), ...(src.by ? { by: src.by } : {}) }
      s.timeline.push(ev)
      events.push(ev)
    } else if (e.do === 'message') {
      ;(s.outbox ??= []).push({ seq: ++s.seq, page: e.page, from: src.trigger ?? src.action ?? '', text: e.text, prompt: e.prompt })
      changes.push(`排队一条主动消息 → ${e.page}`)
    } else if (e.do === 'move') {
      const st = s.npcs[e.npc]
      if (!st) continue
      const from = st.location
      st.location = e.to
      changes.push(`${e.npc}：${from ?? '不在场'} → ${e.to ?? '离场'}`)
    } else if (e.do === 'time') {
      const from = clockLabel(s)
      advanceClock(s, e)
      changes.push(`时间：${from} → ${clockLabel(s)}`)
    } else {
      s.ended = { title: e.title, epilogue: e.epilogue }
      changes.push(`结局：${e.title}`)
    }
  }
  return { events, changes }
}

// ---------- 触发器 ----------

/** 游戏时间的绝对分钟数 */
const absMinute = (s: Pick<GameState, 'day' | 'minute'>) => s.day * 24 * 60 + s.minute
/** 触发器的 at（"01:00"）：从开局起第一次到这个钟点的绝对分钟数 */
export function triggerTime(doc: WorldDoc, at: string): number {
  const [h, m] = at.split(':').map(Number)
  const start = doc.meta.startDay * 24 * 60 + Math.round(doc.meta.startHour * 60)
  const t = h * 60 + m
  const day = Math.floor(start / (24 * 60))
  const sameDay = day * 24 * 60 + t
  return sameDay >= start ? sameDay : sameDay + 24 * 60
}

/** 触发器现在会不会触发；不会时给出原因（创作者视角用） */
export function triggerDue(doc: WorldDoc, s: GameState, t: Trigger): { due: boolean; reason: string } {
  if (t.once && (s.fired ?? []).includes(t.id)) return { due: false, reason: '已经触发过' }
  if (t.at && absMinute(s) < triggerTime(doc, t.at)) return { due: false, reason: `还没到 ${t.at}` }
  const failed = failedConditions(doc, s, t.when)
  if (failed.length) return { due: false, reason: `条件不满足：${failed.map((f) => `${condLabel(f.cond)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}` }
  return { due: true, reason: [t.at ? `到了 ${t.at}` : '', t.when.length ? `条件满足（${t.when.map(condLabel).join('，')}）` : ''].filter(Boolean).join('，') || '没有条件' }
}

export interface FiredTrigger {
  id: string
  name: string
  reason: string
  changes: string[]
  events: TimelineEvent[]
}

/**
 * 检查所有触发器，到点的按顺序执行（直接改 s）。一个触发器的效果可能让另一个满足条件，
 * 所以反复检查，最多几轮；不是只触发一次的触发器每次调用最多触发一次
 */
export function runTriggers(doc: WorldDoc, s: GameState): FiredTrigger[] {
  if (!doc.triggers.length || s.ended) return []
  const out: FiredTrigger[] = []
  const thisCall = new Set<string>()
  for (let pass = 0; pass < 5; pass++) {
    let any = false
    for (const t of doc.triggers) {
      if (s.ended || thisCall.has(t.id)) continue
      const d = triggerDue(doc, s, t)
      if (!d.due) continue
      thisCall.add(t.id)
      ;(s.fired ??= []).includes(t.id) || s.fired.push(t.id)
      const r = applyEffects(doc, s, t.effects, { trigger: t.id, page: screenOf(doc, s) })
      out.push({ id: t.id, name: t.name, reason: d.reason, ...r })
      any = true
    }
    if (!any) break
  }
  return out
}

// ---------- 画面：人在哪 + 打开了什么 ----------

/** 玩家（第一名玩家角色）所在地点的画面：属于这个地点的场景页 */
export function sceneOf(doc: WorldDoc, s: GameState): string | null {
  const here = s.players[0]?.location
  return doc.pages.find((p) => p.kind === 'scene' && p.place && p.place === here)?.id ?? null
}

/**
 * 玩家现在看到的画面。唯一的推导：所有「当前页面」都从这里取。
 * 打开的是界面（对话页、没绑地点的旧场景页）就是它；打开的是属于地点的场景页（或什么都没开），看到的是人所在地点的场景
 */
export function screenOf(doc: WorldDoc, s: GameState): string | null {
  const p = s.page ? doc.pages.find((x) => x.id === s.page) : undefined
  if (p && !(p.kind === 'scene' && p.place)) return p.id
  return sceneOf(doc, s) ?? p?.id ?? null
}

/**
 * 打开一个页面。属于地点的场景页 = 走到那个地点：和主持人的 move_player 一样要有出口，进入地点的自动脚本照常运行；
 * 已经在那里就是收起手机之类的界面，回到场景
 */
export function gotoPage(doc: WorldDoc, state: GameState, pageId: string): GameState {
  const p = doc.pages.find((x) => x.id === pageId)
  if (!p) throw new Rejected(`没有页面「${pageId}」`)
  if (p.kind === 'part') throw new Rejected(`「${p.name}」是页面片段，不能单独打开`)
  let s = state
  if (p.kind === 'scene' && p.place && s.players[0] && s.players[0].location !== p.place) {
    s = execute(doc, s, 'move_player', { to: p.place, reason: `玩家在画面上走到「${p.name}」` }).state
  }
  return { ...s, page: pageId }
}

/** 某个页面该显示的时间线提示 */
export const noticesFor = (doc: WorldDoc, s: GameState, pageId: string) => {
  const page = doc.pages.find((p) => p.id === pageId)
  return (s.timeline ?? []).filter((e) => (e.pages.length ? e.pages.includes(pageId) : page?.kind === 'chat'))
}

/**
 * 主持人还没看到的事件（下一轮对话的上下文要带上），并标记为已看到。
 * 给了对话页：只取要在这个页面上交代的（pages 为空、或者只显示在场景页上 = 每个对话都交代），按页面分别标记，
 * 别的联系人那边还会再交代一次（如果事件也要显示在那边）
 */
export function takeUnseen(s: GameState, page?: string, chatPages: string[] = []): TimelineEvent[] {
  if (!page) {
    const out = (s.timeline ?? []).filter((e) => !e.seen && !e.seenOn?.length)
    for (const e of out) e.seen = true
    return out
  }
  const out = (s.timeline ?? []).filter((e) => !e.seen && !(e.seenOn ?? []).includes(page) && (!e.pages.length || e.pages.includes(page) || !e.pages.some((x) => chatPages.includes(x))))
  for (const e of out) (e.seenOn ??= []).push(page)
  return out
}

// ---------- 多个对话：每个对话页是一条独立的消息线 ----------

/** 回合属于哪个对话页：记在回合的上下文里；开场（和没记的旧回合）算开局的对话页 */
export function turnPage(doc: WorldDoc, t: { idx: number; context?: unknown }): string | null {
  const p = (t.context as { page?: string } | null | undefined)?.page
  if (p) return p
  return (doc.pages.find((x) => x.start && x.kind === 'chat') ?? doc.pages.find((x) => x.kind === 'chat'))?.id ?? null
}

/** 能说话的页面：对话页（私信、群聊）和属于地点的场景页（面对面） */
export const talkPages = (doc: WorldDoc) => doc.pages.filter((p) => p.kind === 'chat' || (p.kind === 'scene' && !!p.place))

/** 作品有不止一个能说话的页面：每个是一条消息线，主持人只回放当前这条的回合 */
export const hasThreads = (doc: WorldDoc) => talkPages(doc).length > 1

/**
 * 一段对话里有谁（不算玩家）：私信是那个 NPC；群聊是群成员；面对面是此刻和玩家在同一个地点的 NPC
 */
export function participants(script: WorldDoc, s: GameState, pageId: string): Npc[] {
  const doc = worldOf(script, s)
  const p = doc.pages.find((x) => x.id === pageId)
  if (!p) return []
  if (p.kind === 'chat') return (p.members.length ? p.members : p.npc ? [p.npc] : []).flatMap((id) => doc.npcs.filter((n) => n.id === id))
  if (p.kind === 'scene' && p.place) return doc.npcs.filter((n) => s.npcs[n.id]?.location === p.place)
  return []
}

/** 多人说话（群聊、面对面）：回复里每段要写明是谁说的 */
export const isMultiTalk = (doc: WorldDoc, pageId: string | null | undefined) => {
  const p = pageId ? doc.pages.find((x) => x.id === pageId) : undefined
  return !!p && ((p.kind === 'chat' && p.members.length > 0) || (p.kind === 'scene' && !!p.place))
}

// ---------- 世界书：命中与否、原因 ----------

export interface LoreCheck {
  id: string
  title: string
  hit: boolean
  /** 命中或没命中的原因（一句话） */
  reason: string
}

/**
 * 逐条判断世界书本轮是否进入上下文：常驻 → 页面限定 → 使用条件 → 关键词（在扫描范围里找）。
 * input = 本轮玩家输入；recent = 本轮输入 + 最近两轮 + 在场的名字
 */
export function checkLore(doc: WorldDoc, s: GameState, scan: { input: string; recent: string }): LoreCheck[] {
  return doc.lore.map((x: Lore): LoreCheck => {
    const base = { id: x.id, title: x.title }
    // 使用条件是门槛：常驻条目也要先满足条件
    const failed = failedConditions(doc, s, x.when)
    if (failed.length) return { ...base, hit: false, reason: `条件不满足：${failed.map((f) => `${condLabel(f.cond)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}` }
    const cond = x.when.length ? `条件满足（${x.when.map(condLabel).join('，')}）` : ''
    if (x.always) return { ...base, hit: true, reason: cond ? `常驻，${cond}` : '常驻' }
    if (!x.keys.length) return x.when.length ? { ...base, hit: true, reason: cond } : { ...base, hit: false, reason: '没有触发词' }
    const text = x.scan === 'input' ? scan.input : scan.recent
    const where = x.scan === 'input' ? '本轮输入' : '本轮输入和最近两轮'
    const k = x.keys.find((key) => key && text.includes(key))
    if (!k) return { ...base, hit: false, reason: `${where}里没有触发词（${x.keys.join('、')}）` }
    return { ...base, hit: true, reason: `${cond ? `${cond}，` : ''}${where}里出现了「${k}」` }
  })
}
