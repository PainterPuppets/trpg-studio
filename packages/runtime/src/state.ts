// 运行时状态：由引擎持有，AI 只能通过白名单命令改它。
// 作品文档（WorldDoc）是设定；这里是「玩到现在世界变成了什么样」。
import type { WorldDoc } from '@trpg/schema'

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
}

export interface NpcState {
  location: string | null
  /** 一句话状态，例如「昏迷」「已离开」；空串表示正常 */
  status: string
  /** 规则包声明的 NPC 变量 */
  vars: Vars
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
}

export function initialState(doc: WorldDoc, investigatorIds: string[], seed: string | number): GameState {
  if (!investigatorIds.length) throw new Error('至少选择一名玩家角色')
  const players: PlayerState[] = investigatorIds.map((iid, i) => {
    const inv = doc.investigators.find((v) => v.id === iid)
    if (!inv) throw new Error(`玩家角色 ${iid} 不存在`)
    return { id: `p${i + 1}`, investigatorId: inv.id, name: inv.name, location: doc.meta.startLocation, vars: initialVars(doc.vars, 'character', inv.values) }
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
  }
}

export const clockLabel = (s: Pick<GameState, 'day' | 'minute'>) => {
  const h = Math.floor(s.minute / 60)
  const m = s.minute % 60
  const part = h < 5 ? '深夜' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : h < 22 ? '晚上' : '深夜'
  return `第${s.day}天 · ${part} ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
}

export const isNight = (s: Pick<GameState, 'minute'>) => s.minute >= 20 * 60 || s.minute < 5 * 60

export const exitKey = (from: string, to: string) => `${from}>${to}`
/** 这个出口玩家现在能不能看到、能不能走 */
export const exitOpen = (s: Pick<GameState, 'revealed'>, from: string, x: { to: string; hidden?: boolean }) => !x.hidden || (s.revealed ?? []).includes(exitKey(from, x.to))
