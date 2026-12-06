// 运行时状态：由引擎持有，AI 只能通过白名单命令改它。
// 作品文档（WorldDoc）是设定；这里是「玩到现在世界变成了什么样」。
import type { Item, Npc, WorldDoc } from '@trpg/schema'

import { seedFrom } from './dice'
import { initialVars } from './vars'

export type Place =
  | { kind: 'location'; id: string }
  | { kind: 'npc'; id: string }
  | { kind: 'player'; id: string }
  | { kind: 'nowhere' }

/** 变量的值：由规则包的变量声明决定类型（数字、开关、文字、一组数字、一组标签） */
export type VarValue = number | boolean | string | Record<string, number> | string[]
export type Vars = Record<string, VarValue>

export interface PlayerState {
  id: string
  investigatorId: string
  name: string
  location: string
  /** 规则包声明的角色变量（CoC：hp、san、skills……） */
  vars: Vars
  /** 这名玩家角色知道名字和身份的 NPC（id）。不在里面的，玩家只看到称呼（NpcState.seenAs） */
  knows: string[]
}

export interface NpcState {
  location: string | null
  /** 一句话状态，例如「昏迷」「已离开」；空串表示正常 */
  status: string
  /** 规则包声明的 NPC 变量 */
  vars: Vars
  /** 玩家还不知道他是谁时看到的称呼，例如「红发骑车的年轻人」（由主持人给） */
  seenAs?: string
}

/** 主持人临场加的 NPC 和物品：只在这个存档里，不改剧本 */
export interface Improvised {
  npcs: Npc[]
  items: Item[]
}

export interface QuestState {
  status: 'hidden' | 'active' | 'done' | 'failed'
  /** 已完成的步骤数 */
  done: number
}

/** 关系表：某个 NPC 对某个玩家角色的记忆/态度，一条一句话。按 (npc, player) 分开记，多人时互不串。 */
export interface Relation {
  id: string
  npc: string
  player: string
  note: string
  turn: number
  updated: number
}

/** 主持人备忘：世界里发生的、需要记住的事（例如「老韩屋子的后窗被钉死了」） */
export interface Fact {
  id: string
  text: string
  turn: number
}

export interface GameState {
  turn: number
  /** 第几天 + 当天的分钟数 */
  day: number
  minute: number
  players: PlayerState[]
  npcs: Record<string, NpcState>
  items: Record<string, Place>
  quests: Record<string, QuestState>
  relations: Relation[]
  facts: Fact[]
  /** 已被发现的隐藏出口（`从>到`）。旧存档没有这个字段，按空处理 */
  revealed?: string[]
  /** 规则包声明的整局变量 */
  vars: Vars
  rng: number
  seq: number
  ended: { title: string; epilogue: string } | null
  /** 主持人临场加的 NPC 和物品（improvise）。旧存档没有这个字段 */
  improvised?: Improvised
  /** 玩家现在在哪个页面（作品有页面时） */
  page?: string
  /** 做过的动作（id） */
  done?: string[]
  /** 时间线：场景动作留下的事件。主持人还没「看到」的（seen=false）会在下一轮对话的上下文里给出 */
  timeline?: TimelineEvent[]
  /** 已经触发过的触发器（id）。回退时随状态快照一起回去，所以会重新触发 */
  fired?: string[]
  /** 每天重复的触发器上次是为哪一次触发的（那一次的游戏时间，绝对分钟数） */
  firedAt?: Record<string, number>
  /** 待发出的主动消息：引擎排队，服务端逐条发出（固定文字直接发；提示交给主持模型写） */
  outbox?: Outgoing[]
  /** 每个对话页玩家看到第几回合了（未读数 = 之后这个对话里新来的消息） */
  read?: Record<string, number>
}

export interface Outgoing {
  seq: number
  /** 发在哪个对话页 */
  page: string
  /** 哪个触发器或动作发的 */
  from: string
  text: string
  prompt: string
}

export interface TimelineEvent {
  seq: number
  /** 发生在第几回合之后（state.turn） */
  turn: number
  /** 在哪个页面上做的 */
  page: string | null
  action: string
  text: string
  /** 在哪些页面上显示提示；空 = 所有对话页 */
  pages: string[]
  /** 旧存档：主持人已经在某一轮对话里看到过（所有对话都算看到） */
  seen: boolean
  /** 已经在哪些对话页的回合里交代过（每个对话对象分别交代） */
  seenOn?: string[]
  /** 是触发器写的（不是玩家点的动作） */
  trigger?: string
  /** 谁做的：不写 = 玩家在画面上点的；host = 主持人按玩家的话替他执行；NPC id = 这个 NPC 做的 */
  by?: string
}

export function initialState(doc: WorldDoc, investigatorIds: string[], seed: string | number): GameState {
  if (!investigatorIds.length) throw new Error('至少选择一名玩家角色')
  const players: PlayerState[] = investigatorIds.map((iid, i) => {
    const inv = doc.investigators.find((v) => v.id === iid)
    if (!inv) throw new Error(`玩家角色 ${iid} 不存在`)
    return { id: `p${i + 1}`, investigatorId: inv.id, name: inv.name, location: doc.meta.startLocation, vars: initialVars(doc.vars, 'character', inv.values), knows: doc.npcs.filter((n) => n.known).map((n) => n.id) }
  })
  const items: Record<string, Place> = {}
  for (const it of doc.items) {
    if (it.at.kind === 'player') items[it.id] = { kind: 'player', id: players[0].id }
    else items[it.id] = it.at
  }
  // 玩家角色随身物品：每人一份时只给第一个持有者（物品是唯一实体）
  for (const p of players) {
    const inv = doc.investigators.find((v) => v.id === p.investigatorId)!
    for (const id of inv.items) if (!items[id] || items[id].kind !== 'player') items[id] = { kind: 'player', id: p.id }
  }
  return {
    turn: 0,
    day: doc.meta.startDay,
    minute: Math.round(doc.meta.startHour * 60),
    players,
    npcs: Object.fromEntries(doc.npcs.map((n) => [n.id, { location: n.location, status: '', vars: initialVars(doc.vars, 'npc') }])),
    items,
    quests: Object.fromEntries(doc.quests.map((q) => [q.id, { status: q.startActive ? 'active' : 'hidden', done: 0 }])),
    relations: [],
    facts: [],
    revealed: [],
    vars: initialVars(doc.vars, 'game'),
    rng: seedFrom(seed),
    seq: 0,
    ended: null,
    ...(doc.pages.length ? { page: (doc.pages.find((p) => p.start && p.kind !== 'part') ?? doc.pages.find((p) => p.kind !== 'part') ?? doc.pages[0]).id, done: [], timeline: [] } : {}),
  }
}

export const clockLabel = (s: Pick<GameState, 'day' | 'minute'>) => {
  const h = Math.floor(s.minute / 60)
  const m = s.minute % 60
  const part = h < 5 ? '深夜' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : h < 22 ? '晚上' : '深夜'
  return `第${s.day}天 · ${part} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

/** 推进游戏时间：minutes 分钟，或到下一个 toHour 点（已过就是明天） */
export function advanceClock(s: Pick<GameState, 'day' | 'minute'>, by: { minutes?: number; toHour?: number }): void {
  let add = 0
  if (by.minutes) add = by.minutes
  else if (by.toHour !== undefined) {
    const t = Math.round(by.toHour * 60)
    add = t > s.minute ? t - s.minute : 24 * 60 - s.minute + t
  }
  const total = s.minute + add
  s.day += Math.floor(total / (24 * 60))
  s.minute = total % (24 * 60)
}

export const isNight = (s: Pick<GameState, 'minute'>) => s.minute >= 20 * 60 || s.minute < 5 * 60

export const exitKey = (from: string, to: string) => `${from}>${to}`
/** 这个出口玩家现在能不能看到、能不能走 */
export const exitOpen = (s: Pick<GameState, 'revealed'>, from: string, x: { to: string; hidden?: boolean }) => !x.hidden || (s.revealed ?? []).includes(exitKey(from, x.to))

/**
 * 这一局的世界：剧本 + 主持人临场加的 NPC 和物品。引擎、上下文、玩家视图都按它查实体。
 * 没有临场实体时原样返回剧本
 */
export function worldOf(doc: WorldDoc, s: Pick<GameState, 'improvised'>): WorldDoc {
  const x = s.improvised
  if (!x || (!x.npcs.length && !x.items.length)) return doc
  return { ...doc, npcs: [...doc.npcs, ...x.npcs], items: [...doc.items, ...x.items] }
}
/** 是不是主持人临场加的 */
export const isImprovised = (s: Pick<GameState, 'improvised'>, id: string) => !!s.improvised && (s.improvised.npcs.some((n) => n.id === id) || s.improvised.items.some((i) => i.id === id))

/** 这名玩家角色认不认识这个 NPC */
export const knowsNpc = (p: Pick<PlayerState, 'knows'>, npc: string) => (p.knows ?? []).includes(npc)
/** 玩家看到的 NPC 叫法：认识就是名字，不认识就是称呼 */
export const npcLabel = (p: Pick<PlayerState, 'knows'>, n: { id: string; name: string }, st: Pick<NpcState, 'seenAs'> | undefined) => (knowsNpc(p, n.id) ? n.name : st?.seenAs?.trim() || '陌生人')
