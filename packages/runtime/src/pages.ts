// 页面和动作：玩家在场景页上点一个元素 → 引擎执行对应的动作（不经过模型）→ 状态和时间线更新。
// 条件也在这里求值：动作的前置条件、世界书的使用条件用的是同一套。
import type { Condition, Lore, WorldDoc } from '@trpg/schema'

import { Rejected } from './errors'
import type { GameState, TimelineEvent, VarValue } from './state'
import { migrateState, writeVar } from './vars'

/** 条件里的 var：动作 id（做过 = true）、整局变量，或第一名玩家角色的变量 */
export function condValue(doc: WorldDoc, s: GameState, id: string): VarValue | undefined {
  if (doc.actions.some((a) => a.id === id)) return (s.done ?? []).includes(id)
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

/** 执行一个动作。不存在、做过了（once）、条件不满足都拒绝，状态不变 */
export function performAction(doc: WorldDoc, state: GameState, actionId: string, from?: string): ActionResult {
  const a = doc.actions.find((x) => x.id === actionId)
  if (!a) throw new Rejected(`没有动作「${actionId}」`)
  const s = migrateState(doc, state)
  s.done ??= []
  s.timeline ??= []
  if (s.ended) throw new Rejected('这局已经结束了')
  if (a.once && s.done.includes(a.id)) throw new Rejected(`「${a.name}」已经做过了`)
  const failed = failedConditions(doc, s, a.when)
  if (failed.length) throw new Rejected(`「${a.name}」现在做不了：${failed.map((f) => `${condLabel(f.cond)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}`)
  const p1 = s.players[0]
  const events: TimelineEvent[] = []
  const changes: string[] = []
  for (const e of a.effects) {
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
    } else {
      const ev: TimelineEvent = { seq: ++s.seq, turn: s.turn, page: from ?? s.page ?? null, action: a.id, text: e.text, pages: e.pages, seen: false }
      s.timeline.push(ev)
      events.push(ev)
    }
  }
  if (!s.done.includes(a.id)) s.done.push(a.id)
  return { state: s, events, changes }
}

export function gotoPage(doc: WorldDoc, state: GameState, pageId: string): GameState {
  if (!doc.pages.some((p) => p.id === pageId)) throw new Rejected(`没有页面「${pageId}」`)
  return { ...state, page: pageId }
}

/** 某个页面该显示的时间线提示 */
export const noticesFor = (doc: WorldDoc, s: GameState, pageId: string) => {
  const page = doc.pages.find((p) => p.id === pageId)
  return (s.timeline ?? []).filter((e) => (e.pages.length ? e.pages.includes(pageId) : page?.kind === 'chat'))
}

/** 主持人还没看到的事件（下一轮对话的上下文要带上），并标记为已看到 */
export function takeUnseen(s: GameState): TimelineEvent[] {
  const out = (s.timeline ?? []).filter((e) => !e.seen)
  for (const e of out) e.seen = true
  return out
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
    if (x.pages.length && !(s.page && x.pages.includes(s.page))) return { ...base, hit: false, reason: `只在 ${x.pages.join('、')} 页面生效，现在在 ${s.page ?? '（无页面）'}` }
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
