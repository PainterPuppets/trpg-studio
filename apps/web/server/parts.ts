// 把一回合的叙述和引擎事件变成玩家看到的消息分片。只有这里决定哪些事件给玩家看。
import type { TimelineItem } from '@trpg/agents'
import { type GameEvent, type GameState, npcLabel, worldOf } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'

import type { Part, PlayMessage, PubEvent } from '../src/play-types'

export type { Part, PlayMessage }

const ROLL = new Set(['check', 'opposed', 'sanity'])
const CHIP = new Set(['item', 'quest', 'time', 'damage', 'adjust', 'move', 'reveal', 'var', 'chip'])

/** 玩家能看到的事件（关系表、备忘、被拒绝的命令、NPC 的幕后动作都不给；reason 和 NPC 技能值去掉）。
 * 规则包脚本发的事件默认不给，除非是认得的格式（检定卡、伤害、调整）或 chip；变量变化只给玩家看得到的调查员变量 */
export function publicEvent(script: WorldDoc, e: GameEvent, s: GameState): PubEvent | null {
  if (!ROLL.has(e.type) && !CHIP.has(e.type)) return null
  const doc = worldOf(script, s)
  if (e.type === 'item') {
    const p = s.players.find((x) => x.name === e.to)
    if (!p) return null
    // 从 NPC 手里拿到：玩家还不认识他就只给称呼
    const n = doc.npcs.find((x) => x.name === e.from)
    const { reason: _r, ...rest } = e
    return (n ? { ...rest, from: npcLabel(p, n, s.npcs[n.id]) } : rest) as PubEvent
  }
  if (e.type === 'damage' && !s.players.some((p) => p.id === e.target)) return null
  if (e.type === 'move') {
    const p = s.players.find((x) => x.id === e.who)
    if (!p) return null
    return { type: 'move', who: p.name, to: doc.locations.find((l) => l.id === e.to)?.name ?? e.to }
  }
  if (e.type === 'reveal') return { type: 'reveal', label: e.label }
  if (e.type === 'var') {
    const def = doc.vars.find((v) => v.id === e.var && v.scope === 'character')
    if (!def || def.visibility !== 'player' || !s.players.some((p) => p.id === e.owner)) return null
    return { type: 'var', name: e.name, after: e.after }
  }
  if (e.type === 'chip') return { type: 'chip', text: String(e.text ?? ''), ...(e.tone ? { tone: e.tone } : {}) }
  const { reason: _r, ...rest } = e as GameEvent & { reason?: string }
  if (e.type === 'opposed') {
    const { npcValue: _v, ...r2 } = rest as Extract<GameEvent, { type: 'opposed' }>
    const p = s.players.find((x) => x.id === r2.player) ?? s.players[0]
    const n = doc.npcs.find((x) => x.id === r2.npc || x.name === r2.npc)
    return { ...r2, npc: n && p ? npcLabel(p, n, s.npcs[n.id]) : r2.npc } as PubEvent
  }
  return rest as PubEvent
}

export function eventParts(doc: WorldDoc, evs: GameEvent[], s: GameState, id: () => string): Part[] {
  return evs.flatMap((e): Part[] => {
    const pub = publicEvent(doc, e, s)
    if (!pub) return []
    return [{ type: ROLL.has(pub.type) ? 'data-roll' : 'data-event', id: id(), data: pub }]
  })
}

/** 回合结束时：按发生顺序的文字和事件 → 存库的分片 */
export function timelineParts(doc: WorldDoc, timeline: TimelineItem[], s: GameState): Part[] {
  let n = 0
  return timeline.flatMap((x): Part[] => (x.kind === 'text' ? [{ type: 'text', text: x.text }] : eventParts(doc, [x.event], s, () => `e${n++}`)))
}

/** 旧存档没有分片：检定卡在前，叙述按空行分段，状态变化在后 */
export function legacyParts(doc: WorldDoc, narration: string, events: GameEvent[], s: GameState): Part[] {
  let n = 0
  const evs = eventParts(doc, events, s, () => `e${n++}`)
  return [...evs.filter((p) => p.type === 'data-roll'), ...narration.split(/\n{2,}/).filter((t) => t.trim()).map((text): Part => ({ type: 'text', text })), ...evs.filter((p) => p.type === 'data-event')]
}

/** 编辑叙述：所有文字分片换成一段新文字，放在第一段文字原来的位置；检定卡和事件保持原样 */
export function replaceText(parts: Part[], narration: string): Part[] {
  const first = parts.findIndex((p) => p.type === 'text')
  const rest = parts.filter((p) => p.type !== 'text')
  const at = first < 0 ? rest.length : parts.slice(0, first).filter((p) => p.type !== 'text').length
  return [...rest.slice(0, at), { type: 'text', text: narration }, ...rest.slice(at)]
}
