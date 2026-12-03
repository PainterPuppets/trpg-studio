// KP 白名单命令：AI 想改变世界只能调这些。每条命令先校验，不合法就拒绝并说明原因（不会改状态）。
// 骰子由引擎掷，AI 只负责「请求检定」和「叙述结果」。
import type { WorldDoc } from '@trpg/schema'
import { z } from 'zod'

import { DIFFICULTY_LABEL, type Difficulty, LEVEL_LABEL, levelOf, needed, rollD100, skillValue, target } from './checks'
import { Dice, parseDice } from './dice'
import { clockLabel, exitKey, exitOpen, type GameState, type Place, type PlayerState } from './state'

const player = z.string().optional().describe('调查员 id（p1、p2…）。只有一名调查员时可省略')
const reason = z.string().describe('为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）')

export const COMMANDS = {
  roll_check: {
    description: '请求一次技能或属性检定（引擎掷骰并判定成功等级）。用于玩家行动结果不确定、且失败会有意义时。',
    input: z.object({
      player,
      skill: z.string().describe('技能或属性名，例如 侦查、说服、图书馆使用、外貌、信用评级、力量、幸运'),
      difficulty: z.enum(['regular', 'hard', 'extreme']).default('regular'),
      bonus: z.number().int().min(-2).max(2).default(0).describe('奖励骰（正）或惩罚骰（负）个数'),
      pushed: z.boolean().default(false).describe('是否为孤注一掷（重骰前必须已向玩家说明失败后果）'),
      reason,
    }),
  },
  opposed_check: {
    description: '对抗检定：调查员与 NPC 各掷一次，比较成功等级。同等级时防守方胜（调查员攻击时 NPC 是防守方；调查员闪避/反击时调查员是防守方）。',
    input: z.object({
      player,
      skill: z.string(),
      npc: z.string().describe('NPC id'),
      npcSkill: z.string().describe('NPC 使用的技能名，例如 闪避'),
      npcValue: z.number().int().min(1).max(100).describe('NPC 的技能值（从 NPC 的 KP 说明里读）'),
      defender: z.enum(['npc', 'player']).default('npc').describe('防守方，平局时获胜'),
      reason,
    }),
  },
  sanity_check: {
    description: '理智检定。成功损失 success，失败损失 fail（可为骰子表达式，如 1d4、1d6、0）。单次损失 ≥5 时引擎自动追加智力检定。',
    input: z.object({ player, success: z.string().default('0'), fail: z.string(), reason }),
  },
  damage: {
    description: '对调查员或 NPC 造成伤害（骰子表达式或数字）。',
    input: z.object({ target: z.string().describe('调查员 id 或 NPC id'), amount: z.string(), reason }),
  },
  adjust_player: {
    description: '调整调查员的数值：理智、生命、金钱、技能成长（增量，可为负）。用于奖励、扣钱、治疗等。',
    input: z.object({
      player,
      san: z.string().optional().describe('理智增量，可为骰子表达式，如 1d6 或 -1'),
      hp: z.number().int().optional(),
      money: z.number().optional(),
      skills: z.record(z.string(), z.number().int()).optional().describe('技能增量，例如 {"克苏鲁神话": 3}'),
      condition: z.string().optional().describe('添加一个文字状态，例如「临时性疯狂」'),
      clearCondition: z.string().optional(),
      reason,
    }),
  },
  move_player: {
    description: '把调查员移动到相邻地点（必须是当前地点的出口）。剧情需要瞬移时（昏迷后醒在别处）设 force=true。',
    input: z.object({ player, to: z.string().describe('地点 id'), force: z.boolean().default(false), reason }),
  },
  reveal_exit: {
    description: '揭示一个隐藏出口（例如调查员发现窗锁松动、找到暗门）。揭示之前玩家看不到它，也不能走。只在调查员确实发现了它时调用。',
    input: z.object({ to: z.string().describe('出口通往的地点 id'), from: z.string().optional().describe('出口所在地点 id，默认是调查员当前所在地点'), player, reason }),
  },
  set_npc: {
    description: '改变 NPC 的位置或状态。location=null 表示离场。',
    input: z.object({ npc: z.string(), location: z.string().nullable().optional(), status: z.string().optional().describe('玩家能看到的一句话状态，例如「昏迷」「正在除草」；不要写秘密。空串表示正常'), reason }),
  },
  give_item: {
    description: '转移物品。给调查员时物品必须在场（在同一地点、或在场 NPC 身上、或在调查员身上）。to 可以是调查员 id、NPC id、地点 id 或 nowhere。',
    input: z.object({ item: z.string(), to: z.string(), reason }),
  },
  update_quest: {
    description: '更新任务：激活、推进步骤（done = 已完成的步骤数）、完成或失败。',
    input: z.object({ quest: z.string(), status: z.enum(['active', 'done', 'failed']).optional(), done: z.number().int().min(0).optional(), reason }),
  },
  relation: {
    description: '关系表：记下某个 NPC 对某个调查员的态度或记忆（一句话），下次见面要体现。add 新增、update 改写（需 id）、remove 删除（需 id）。',
    input: z.object({ op: z.enum(['add', 'update', 'remove']), npc: z.string(), player, id: z.string().optional(), note: z.string().optional() }),
  },
  note: {
    description: 'KP 备忘：记下世界里发生的、之后需要记住的事（例如「老韩屋子的后窗已被钉死」）。add 或 remove（需 id）。',
    input: z.object({ op: z.enum(['add', 'remove']), id: z.string().optional(), text: z.string().optional() }),
  },
  advance_time: {
    description: '推进时间。minutes 为经过的分钟数；或 toHour 跳到下一个该钟点（例如 22 = 今晚十点，若已过则到明天）。',
    input: z.object({ minutes: z.number().int().min(1).max(60 * 24 * 7).optional(), toHour: z.number().min(0).max(23.99).optional(), reason }),
  },
  end_game: {
    description: '模组结束：给出结局标题和尾声。',
    input: z.object({ title: z.string(), epilogue: z.string() }),
  },
} as const

export type CommandName = keyof typeof COMMANDS
export type CommandInput<N extends CommandName> = z.infer<(typeof COMMANDS)[N]['input']>

export type GameEvent =
  | { type: 'check'; player: string; skill: string; value: number; difficulty: Difficulty; target: number; roll: number; bonus: number; pushed: boolean; level: string; success: boolean; reason: string }
  | { type: 'opposed'; player: string; skill: string; value: number; roll: number; level: string; npc: string; npcSkill: string; npcValue: number; npcRoll: number; npcLevel: string; winner: 'player' | 'npc'; reason: string }
  | { type: 'sanity'; player: string; roll: number; san: number; success: boolean; loss: number; after: number; intRoll?: number; insane?: boolean; reason: string }
  | { type: 'damage'; target: string; amount: number; after: string; reason: string }
  | { type: 'adjust'; player: string; summary: string; reason: string }
  | { type: 'move'; who: string; from: string | null; to: string | null; reason: string }
  | { type: 'npc'; npc: string; summary: string; reason: string }
  | { type: 'item'; item: string; name: string; from: string; to: string; reason: string }
  | { type: 'quest'; quest: string; summary: string; reason: string }
  | { type: 'relation'; op: 'add' | 'update' | 'remove'; npc: string; player: string; id: string; note: string }
  | { type: 'note'; op: 'add' | 'remove'; id: string; text: string }
  | { type: 'time'; from: string; to: string; reason: string }
  | { type: 'reveal'; from: string; to: string; label: string; reason: string }
  | { type: 'end'; title: string; epilogue: string }
  | { type: 'rejected'; command: string; message: string }

export class Rejected extends Error {}

export interface ExecResult {
  state: GameState
  events: GameEvent[]
  /** 给 AI 看的结果文字 */
  result: string
}

/** 执行一条命令。不修改传入的 state；被拒绝时抛 Rejected（调用方记一条 rejected 事件）。 */
export function execute(doc: WorldDoc, state: GameState, name: CommandName, rawInput: unknown): ExecResult {
  const spec = COMMANDS[name]
  if (!spec) throw new Rejected(`未知命令 ${name}`)
  const parsed = spec.input.safeParse(rawInput)
  if (!parsed.success) throw new Rejected(`参数不合法：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const s: GameState = structuredClone(state)
  if (s.ended) throw new Rejected('游戏已经结束')
  const dice = new Dice(s.rng)
  const events: GameEvent[] = []
  const result = RUN[name](doc, s, parsed.data as never, dice, events)
  s.rng = dice.state
  return { state: s, events, result }
}

type Runner<N extends CommandName> = (doc: WorldDoc, s: GameState, input: CommandInput<N>, dice: Dice, events: GameEvent[]) => string

const nextId = (s: GameState, prefix: string) => `${prefix}${++s.seq}`

function getPlayer(s: GameState, id: string | undefined): PlayerState {
  if (!id) {
    if (s.players.length > 1) throw new Rejected(`有 ${s.players.length} 名调查员，请指定 player（${s.players.map((p) => `${p.id}=${p.name}`).join('，')}）`)
    return s.players[0]
  }
  const p = s.players.find((x) => x.id === id || x.investigatorId === id || x.name === id)
  if (!p) throw new Rejected(`没有调查员「${id}」。现有：${s.players.map((p) => `${p.id}=${p.name}`).join('，')}`)
  return p
}
const npcOf = (doc: WorldDoc, id: string) => {
  const n = doc.npcs.find((x) => x.id === id)
  if (!n) throw new Rejected(`没有 NPC「${id}」。现有：${doc.npcs.map((n) => `${n.id}=${n.name}`).join('，')}`)
  return n
}
const locOf = (doc: WorldDoc, id: string) => {
  const l = doc.locations.find((x) => x.id === id)
  if (!l) throw new Rejected(`没有地点「${id}」`)
  return l
}
function rollExpr(dice: Dice, expr: string): number {
  const e = expr.trim()
  if (/^-?\d+$/.test(e)) return Number(e)
  const neg = e.startsWith('-')
  if (!parseDice(neg ? e.slice(1) : e)) throw new Rejected(`无法解析的骰子表达式「${expr}」`)
  const v = dice.roll(neg ? e.slice(1) : e)
  return neg ? -v : v
}
export function placeLabel(doc: WorldDoc, s: GameState, p: Place): string {
  if (p.kind === 'nowhere') return '无处'
  if (p.kind === 'location') return doc.locations.find((l) => l.id === p.id)?.name ?? p.id
  if (p.kind === 'npc') return doc.npcs.find((n) => n.id === p.id)?.name ?? p.id
  return s.players.find((x) => x.id === p.id)?.name ?? p.id
}

const RUN: { [N in CommandName]: Runner<N> } = {
  roll_check(_doc, s, i, dice, events) {
    const p = getPlayer(s, i.player)
    const sk = skillValue(p, i.skill)
    if (!sk) throw new Rejected(`${p.name} 没有「${i.skill}」这项技能或属性。可用：${[...Object.keys(p.stats), ...Object.keys(p.skills)].join('、')}`)
    const { roll } = rollD100(dice, i.bonus)
    const lv = levelOf(roll, sk.value)
    const success = lv >= needed[i.difficulty]
    const t = target(sk.value, i.difficulty)
    events.push({ type: 'check', player: p.id, skill: sk.name, value: sk.value, difficulty: i.difficulty, target: t, roll, bonus: i.bonus, pushed: i.pushed, level: LEVEL_LABEL[lv], success, reason: i.reason })
    return `${p.name} ${sk.name}（${sk.value}）${DIFFICULTY_LABEL[i.difficulty]}难度${i.pushed ? '·孤注一掷' : ''}：掷出 ${roll}，目标 ≤${t}，${LEVEL_LABEL[lv]} → ${success ? '检定成功' : '检定失败'}`
  },
  opposed_check(doc, s, i, dice, events) {
    const p = getPlayer(s, i.player)
    const n = npcOf(doc, i.npc)
    const sk = skillValue(p, i.skill)
    if (!sk) throw new Rejected(`${p.name} 没有「${i.skill}」`)
    const a = rollD100(dice).roll
    const b = rollD100(dice).roll
    const la = levelOf(a, sk.value)
    const lb = levelOf(b, i.npcValue)
    // 双方都失败：防守方守住；同等级成功：防守方胜
    const winner = la > lb ? 'player' : la < lb ? 'npc' : i.defender
    events.push({ type: 'opposed', player: p.id, skill: sk.name, value: sk.value, roll: a, level: LEVEL_LABEL[la], npc: n.id, npcSkill: i.npcSkill, npcValue: i.npcValue, npcRoll: b, npcLevel: LEVEL_LABEL[lb], winner, reason: i.reason })
    return `对抗：${p.name} ${sk.name}（${sk.value}）掷 ${a} ${LEVEL_LABEL[la]}；${n.name} ${i.npcSkill}（${i.npcValue}）掷 ${b} ${LEVEL_LABEL[lb]} → ${winner === 'player' ? p.name : n.name} 胜`
  },
  sanity_check(_doc, s, i, dice, events) {
    const p = getPlayer(s, i.player)
    const roll = rollD100(dice).roll
    const success = roll <= p.san && roll !== 100
    const loss = Math.max(0, rollExpr(dice, success ? i.success : i.fail))
    p.san = Math.max(0, p.san - loss)
    const ev: Extract<GameEvent, { type: 'sanity' }> = { type: 'sanity', player: p.id, roll, san: p.san + loss, success, loss, after: p.san, reason: i.reason }
    let extra = ''
    if (loss >= 5) {
      const int = p.stats['智力'] ?? 50
      ev.intRoll = rollD100(dice).roll
      ev.insane = ev.intRoll <= int
      if (ev.insane && !p.conditions.includes('临时性疯狂')) p.conditions.push('临时性疯狂')
      extra = `；单次损失 ≥5，智力检定掷 ${ev.intRoll}/${int} → ${ev.insane ? '理解了所见之物，陷入临时性疯狂' : '震惊但保持理智'}`
    }
    if (p.san === 0 && !p.conditions.includes('永久疯狂')) p.conditions.push('永久疯狂')
    events.push(ev)
    return `${p.name} 理智检定：掷 ${roll}/${ev.san} ${success ? '成功' : '失败'}，损失 ${loss}，剩余 ${p.san}${extra}`
  },
  damage(doc, s, i, dice, events) {
    const amount = Math.max(0, rollExpr(dice, i.amount))
    const p = s.players.find((x) => x.id === i.target)
    if (p) {
      p.hp = Math.max(0, p.hp - amount)
      if (p.hp === 0 && !p.conditions.includes('濒死')) p.conditions.push('濒死')
      events.push({ type: 'damage', target: p.id, amount, after: `${p.hp}/${p.hpMax}`, reason: i.reason })
      return `${p.name} 受到 ${amount} 点伤害，HP ${p.hp}/${p.hpMax}${p.hp === 0 ? '，倒地濒死' : ''}`
    }
    const n = npcOf(doc, i.target)
    const st = s.npcs[n.id]
    st.damage += amount
    events.push({ type: 'damage', target: n.id, amount, after: `累计 ${st.damage}`, reason: i.reason })
    return `${n.name} 受到 ${amount} 点伤害（累计 ${st.damage}）。请对照 KP 说明里的 HP 判断后果，必要时用 set_npc 改状态。`
  },
  adjust_player(_doc, s, i, dice, events) {
    const p = getPlayer(s, i.player)
    const parts: string[] = []
    if (i.san) {
      const d = rollExpr(dice, i.san)
      p.san = Math.max(0, Math.min(99, p.san + d))
      parts.push(`理智 ${d >= 0 ? '+' : ''}${d} → ${p.san}`)
    }
    if (i.hp) {
      p.hp = Math.max(0, Math.min(p.hpMax, p.hp + i.hp))
      parts.push(`HP ${i.hp >= 0 ? '+' : ''}${i.hp} → ${p.hp}`)
    }
    if (i.money) {
      p.money = Math.round((p.money + i.money) * 100) / 100
      parts.push(`金钱 ${i.money >= 0 ? '+' : ''}${i.money} → $${p.money}`)
    }
    for (const [k, d] of Object.entries(i.skills ?? {})) {
      const cur = skillValue(p, k)?.value ?? 0
      p.skills[k] = Math.max(0, Math.min(99, cur + d))
      parts.push(`${k} ${d >= 0 ? '+' : ''}${d} → ${p.skills[k]}`)
    }
    if (i.condition && !p.conditions.includes(i.condition)) {
      p.conditions.push(i.condition)
      parts.push(`状态：${i.condition}`)
    }
    if (i.clearCondition) {
      p.conditions = p.conditions.filter((c) => c !== i.clearCondition)
      parts.push(`解除：${i.clearCondition}`)
    }
    if (!parts.length) throw new Rejected('没有要调整的内容')
    events.push({ type: 'adjust', player: p.id, summary: parts.join('，'), reason: i.reason })
    return `${p.name}：${parts.join('，')}`
  },
  move_player(doc, s, i, _dice, events) {
    const p = getPlayer(s, i.player)
    const to = locOf(doc, i.to)
    const here = locOf(doc, p.location)
    if (to.id === here.id) throw new Rejected(`${p.name} 已经在${to.name}`)
    const open = here.exits.filter((x) => exitOpen(s, here.id, x))
    if (!i.force && here.exits.some((x) => x.to === to.id && !exitOpen(s, here.id, x)))
      throw new Rejected(`通往 ${to.name} 的出口还没被发现。调查员确实发现它时先调用 reveal_exit`)
    if (!i.force && !open.some((x) => x.to === to.id))
      throw new Rejected(`${here.name} 没有通往 ${to.name} 的出口。可去：${open.map((x) => `${x.to}（${x.label || locOf(doc, x.to).name}）`).join('、') || '无'}`)
    events.push({ type: 'move', who: p.id, from: here.id, to: to.id, reason: i.reason })
    p.location = to.id
    return `${p.name} 来到 ${to.name}`
  },
  reveal_exit(doc, s, i, _dice, events) {
    const fromId = i.from ?? getPlayer(s, i.player).location
    const from = locOf(doc, fromId)
    const x = from.exits.find((e) => e.to === i.to)
    if (!x) throw new Rejected(`${from.name} 没有通往「${i.to}」的出口`)
    if (!x.hidden) throw new Rejected('这个出口本来就看得见，不需要揭示')
    if (exitOpen(s, from.id, x)) throw new Rejected('这个出口已经被发现了')
    s.revealed = [...(s.revealed ?? []), exitKey(from.id, x.to)]
    const label = x.label || locOf(doc, x.to).name
    events.push({ type: 'reveal', from: from.id, to: x.to, label, reason: i.reason })
    return `发现了新出口：${from.name} → ${label}`
  },
  set_npc(doc, s, i, _dice, events) {
    const n = npcOf(doc, i.npc)
    const st = s.npcs[n.id]
    const parts: string[] = []
    if (i.location !== undefined) {
      if (i.location !== null) locOf(doc, i.location)
      events.push({ type: 'move', who: n.id, from: st.location, to: i.location, reason: i.reason })
      st.location = i.location
      parts.push(i.location ? `移动到 ${locOf(doc, i.location).name}` : '离场')
    }
    if (i.status !== undefined) {
      st.status = i.status
      parts.push(i.status ? `状态：${i.status}` : '状态恢复正常')
      events.push({ type: 'npc', npc: n.id, summary: i.status || '恢复正常', reason: i.reason })
    }
    if (!parts.length) throw new Rejected('没有要修改的内容')
    return `${n.name}：${parts.join('，')}`
  },
  give_item(doc, s, i, _dice, events) {
    const it = doc.items.find((x) => x.id === i.item)
    if (!it) throw new Rejected(`没有物品「${i.item}」。现有：${doc.items.map((x) => x.id).join('、')}`)
    const cur = s.items[it.id] ?? { kind: 'nowhere' }
    let dest: Place
    if (i.to === 'nowhere') dest = { kind: 'nowhere' }
    else if (s.players.some((p) => p.id === i.to)) dest = { kind: 'player', id: i.to }
    else if (doc.npcs.some((n) => n.id === i.to)) dest = { kind: 'npc', id: i.to }
    else if (doc.locations.some((l) => l.id === i.to)) dest = { kind: 'location', id: i.to }
    else throw new Rejected(`不知道「${i.to}」是谁或哪里`)
    if (dest.kind === 'player') {
      const p = s.players.find((x) => x.id === dest.id)!
      const here = p.location
      const reachable =
        (cur.kind === 'location' && cur.id === here) ||
        (cur.kind === 'npc' && s.npcs[cur.id]?.location === here) ||
        cur.kind === 'player'
      if (!reachable) throw new Rejected(`${it.name} 不在 ${p.name} 身边：它现在在「${placeLabel(doc, s, cur)}」`)
      if (cur.kind === 'player' && cur.id === p.id) throw new Rejected(`${p.name} 已经拿着 ${it.name}`)
    }
    events.push({ type: 'item', item: it.id, name: it.name, from: placeLabel(doc, s, cur), to: placeLabel(doc, s, dest), reason: i.reason })
    s.items[it.id] = dest
    return `${it.name}：${placeLabel(doc, s, cur)} → ${placeLabel(doc, s, dest)}`
  },
  update_quest(doc, s, i, _dice, events) {
    const q = doc.quests.find((x) => x.id === i.quest)
    if (!q) throw new Rejected(`没有任务「${i.quest}」`)
    const st = s.quests[q.id]
    if (i.done !== undefined) {
      if (q.steps.length && i.done > q.steps.length) throw new Rejected(`${q.name} 只有 ${q.steps.length} 个步骤`)
      st.done = i.done
      if (st.status === 'hidden') st.status = 'active'
    }
    if (i.status) st.status = i.status
    const summary = `${st.status === 'done' ? '完成' : st.status === 'failed' ? '失败' : '进行中'}${q.steps.length ? ` · ${st.done}/${q.steps.length}` : ''}`
    events.push({ type: 'quest', quest: q.id, summary, reason: i.reason })
    return `任务「${q.name}」${summary}`
  },
  relation(doc, s, i, _dice, events) {
    const n = npcOf(doc, i.npc)
    const p = getPlayer(s, i.player)
    if (i.op === 'add') {
      if (!i.note?.trim()) throw new Rejected('add 需要 note')
      const r = { id: nextId(s, 'r'), npc: n.id, player: p.id, note: i.note.trim(), turn: s.turn, updated: s.turn }
      s.relations.push(r)
      events.push({ type: 'relation', op: 'add', npc: n.id, player: p.id, id: r.id, note: r.note })
      return `关系表 +${r.id}：${n.name} → ${p.name}「${r.note}」`
    }
    const r = s.relations.find((x) => x.id === i.id)
    if (!r) throw new Rejected(`关系表里没有 ${i.id ?? '(未给 id)'}。${n.name} 对 ${p.name} 现有：${s.relations.filter((x) => x.npc === n.id && x.player === p.id).map((x) => `${x.id}「${x.note}」`).join('；') || '无'}`)
    if (i.op === 'remove') {
      s.relations = s.relations.filter((x) => x.id !== r.id)
      events.push({ type: 'relation', op: 'remove', npc: r.npc, player: r.player, id: r.id, note: r.note })
      return `关系表 -${r.id}`
    }
    if (!i.note?.trim()) throw new Rejected('update 需要 note')
    r.note = i.note.trim()
    r.updated = s.turn
    events.push({ type: 'relation', op: 'update', npc: r.npc, player: r.player, id: r.id, note: r.note })
    return `关系表 ${r.id} 改为「${r.note}」`
  },
  note(_doc, s, i, _dice, events) {
    if (i.op === 'add') {
      if (!i.text?.trim()) throw new Rejected('add 需要 text')
      const f = { id: nextId(s, 'f'), text: i.text.trim(), turn: s.turn }
      s.facts.push(f)
      events.push({ type: 'note', op: 'add', id: f.id, text: f.text })
      return `备忘 +${f.id}`
    }
    const f = s.facts.find((x) => x.id === i.id)
    if (!f) throw new Rejected(`没有备忘 ${i.id}`)
    s.facts = s.facts.filter((x) => x.id !== f.id)
    events.push({ type: 'note', op: 'remove', id: f.id, text: f.text })
    return `备忘 -${f.id}`
  },
  advance_time(_doc, s, i, _dice, events) {
    const from = clockLabel(s)
    let add: number
    if (i.minutes) add = i.minutes
    else if (i.toHour !== undefined) {
      const t = Math.round(i.toHour * 60)
      add = t > s.minute ? t - s.minute : 24 * 60 - s.minute + t
    } else throw new Rejected('需要 minutes 或 toHour')
    const total = s.minute + add
    s.day += Math.floor(total / (24 * 60))
    s.minute = total % (24 * 60)
    events.push({ type: 'time', from, to: clockLabel(s), reason: i.reason })
    return `时间：${from} → ${clockLabel(s)}`
  },
  end_game(_doc, s, i, _dice, events) {
    s.ended = { title: i.title, epilogue: i.epilogue }
    events.push({ type: 'end', title: i.title, epilogue: i.epilogue })
    return '游戏结束'
  },
}
