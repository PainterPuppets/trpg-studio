// 运行时状态：由引擎持有，AI 只能通过白名单命令改它。
// 作品文档（WorldDoc）是设定；这里是「玩到现在世界变成了什么样」。
import type { WorldDoc } from '@trpg/schema'

import { seedFrom } from './dice'

export type Place =
  | { kind: 'location'; id: string }
  | { kind: 'npc'; id: string }
  | { kind: 'player'; id: string }
  | { kind: 'nowhere' }

export interface PlayerState {
  id: string
  investigatorId: string
  name: string
  location: string
  hp: number
  hpMax: number
  san: number
  sanStart: number
  mp: number
  money: number
  stats: Record<string, number>
  skills: Record<string, number>
  /** 文字状态，例如「临时性疯狂」「昏迷」 */
  conditions: string[]
}

export interface NpcState {
  location: string | null
  /** 一句话状态，例如「昏迷」「已离开」；空串表示正常 */
  status: string
  /** 受到的伤害累计（NPC 的 HP 写在 KP 文字里，由 AI 判断后果） */
  damage: number
}

export interface QuestState {
  status: 'hidden' | 'active' | 'done' | 'failed'
  /** 已完成的步骤数 */
  done: number
}

/** 关系表：某个 NPC 对某个调查员的记忆/态度，一条一句话。按 (npc, player) 分开记，多人时互不串。 */
export interface Relation {
  id: string
  npc: string
  player: string
  note: string
  turn: number
  updated: number
}

/** KP 备忘：世界里发生的、需要记住的事（例如「老韩屋子的后窗被钉死了」） */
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
  rng: number
  seq: number
  ended: { title: string; epilogue: string } | null
}

export function initialState(doc: WorldDoc, investigatorIds: string[], seed: string | number): GameState {
  if (!investigatorIds.length) throw new Error('至少选择一名调查员')
  const players: PlayerState[] = investigatorIds.map((iid, i) => {
    const inv = doc.investigators.find((v) => v.id === iid)
    if (!inv) throw new Error(`调查员 ${iid} 不存在`)
    return {
      id: `p${i + 1}`,
      investigatorId: inv.id,
      name: inv.name,
      location: doc.meta.startLocation,
      hp: inv.hp,
      hpMax: inv.hp,
      san: inv.san,
      sanStart: inv.san,
      mp: inv.mp,
      money: inv.money,
      stats: { ...inv.stats },
      skills: { ...inv.skills },
      conditions: [],
    }
  })
  const items: Record<string, Place> = {}
  for (const it of doc.items) {
    if (it.at.kind === 'player') items[it.id] = { kind: 'player', id: players[0].id }
    else items[it.id] = it.at
  }
  // 调查员随身物品：每人一份时只给第一个持有者（物品是唯一实体）
  for (const p of players) {
    const inv = doc.investigators.find((v) => v.id === p.investigatorId)!
    for (const id of inv.items) if (!items[id] || items[id].kind !== 'player') items[id] = { kind: 'player', id: p.id }
  }
  return {
    turn: 0,
    day: doc.meta.startDay,
    minute: Math.round(doc.meta.startHour * 60),
    players,
    npcs: Object.fromEntries(doc.npcs.map((n) => [n.id, { location: n.location, status: '', damage: 0 }])),
    items,
    quests: Object.fromEntries(doc.quests.map((q) => [q.id, { status: q.startActive ? 'active' : 'hidden', done: 0 }])),
    relations: [],
    facts: [],
    revealed: [],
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
