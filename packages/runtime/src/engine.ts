// 玩家运行时核心：step(快照, 状态, 输入) → 事件 + 新状态。纯函数：不读时钟、不用 Math.random、不生成随机 id。
import { z } from 'zod'

import { Dice, maxDice, parseDice, seedFrom } from './dice'
import { DEFAULT_SKILLS } from './snapshot'
import type { Difficulty, Snapshot } from './snapshot'

// ---- KP 白名单命令：AI KP 改变游戏状态的唯一途径 ----
export const Command = z.discriminatedUnion('tool', [
  z.object({ tool: z.literal('move_to_node'), node: z.string(), reason: z.string().optional() }),
  z.object({
    tool: z.literal('roll_check'),
    skill: z.string(),
    /** 检定是为了拿哪条线索；给了线索时，难度以作品里写的为准 */
    clue: z.string().optional(),
    difficulty: z.enum(['regular', 'hard', 'extreme']).optional(),
    reason: z.string().optional(),
  }),
  z.object({ tool: z.literal('grant_clue'), clue: z.string(), reason: z.string().optional() }),
  z.object({ tool: z.literal('san_loss'), success: z.string(), failure: z.string(), reason: z.string() }),
  z.object({ tool: z.literal('end_game'), ending: z.string() }),
])
export type Command = z.infer<typeof Command>
export const KP_TOOLS = Command.options.map((o) => o.shape.tool.value)

export const TurnInput = z.object({
  /** 玩家说的话 / 做的事 */
  player: z.string(),
  /** 这一轮 KP 发出的白名单命令（由 AI KP 或 mock KP 产生，运行时逐条校验） */
  commands: z.array(z.unknown()).default([]),
  /** KP 的叙述（纯文本，不改变状态） */
  narration: z.string().default(''),
})
export type TurnInput = z.input<typeof TurnInput>

export interface Investigator {
  name: string
  hp: number
  maxHp: number
  san: number
  maxSan: number
  skills: Record<string, number>
}

export type Outcome = 'critical' | 'extreme' | 'hard' | 'regular' | 'fail' | 'fumble'
export type GameEvent =
  | { type: 'player'; turn: number; text: string }
  | { type: 'narration'; turn: number; text: string }
  | { type: 'move'; turn: number; from: string | null; to: string; title: string; text: string }
  | { type: 'clue'; turn: number; clue: string; title: string; text: string; leads: string[] }
  | { type: 'roll'; turn: number; skill: string; target: number; roll: number; difficulty: Difficulty; outcome: Outcome; success: boolean; clue: string | null }
  | { type: 'san'; turn: number; roll: number; before: number; loss: number; after: number; reason: string }
  | { type: 'rejected'; turn: number; command: unknown; reason: string }
  | { type: 'ended'; turn: number; ending: string }

export interface GameState {
  workId: string
  version: number
  snapshotHash: string
  seed: string
  rng: number
  turn: number
  status: 'playing' | 'ended'
  ending: string | null
  current: string
  visited: string[]
  clues: string[]
  /** 失败过的（线索, 技能）组合：不能重复检定同一件事 */
  failed: string[]
  investigator: Investigator
  /** 每个节点上花掉的回合数（试玩证据） */
  turnsAt: Record<string, number>
  /** 最近一次有进展（新线索 / 移动）的回合 */
  lastProgress: number
}

export interface StepResult {
  state: GameState
  events: GameEvent[]
}

export class RuntimeMismatch extends Error {}

export function newInvestigator(name = '调查员'): Investigator {
  return { name, hp: 11, maxHp: 11, san: 60, maxSan: 60, skills: { ...DEFAULT_SKILLS } }
}

export function startGame(snap: Snapshot, seed: string | number, investigator: Investigator = newInvestigator()): StepResult {
  const state: GameState = {
    workId: snap.workId,
    version: snap.version,
    snapshotHash: snap.hash,
    seed: String(seed),
    rng: seedFrom(seed),
    turn: 0,
    status: 'playing',
    ending: null,
    current: snap.start,
    visited: [],
    clues: [],
    failed: [],
    investigator: structuredClone(investigator),
    turnsAt: {},
    lastProgress: 0,
  }
  const events: GameEvent[] = []
  enter(snap, state, snap.start, null, events)
  return { state, events }
}

/** 一轮：记录玩家输入 → 逐条执行 KP 命令（不合法的变成 rejected 事件）→ 记录叙述。 */
export function step(snap: Snapshot, prev: GameState, rawInput: TurnInput): StepResult {
  if (prev.snapshotHash !== snap.hash) throw new RuntimeMismatch(`存档属于版本 ${prev.version}（${prev.snapshotHash}），与快照 ${snap.version}（${snap.hash}）不符`)
  const input = TurnInput.parse(rawInput)
  const state = structuredClone(prev)
  const events: GameEvent[] = []
  state.turn += 1
  state.turnsAt[state.current] = (state.turnsAt[state.current] ?? 0) + 1
  events.push({ type: 'player', turn: state.turn, text: input.player })
  for (const raw of input.commands) applyCommandMut(snap, state, raw, events)
  if (input.narration) events.push({ type: 'narration', turn: state.turn, text: input.narration })
  return { state, events }
}

/** 单条命令（供 AI KP 在一轮内逐条拿到结果，例如先看骰子再叙述）。与 step 用的是同一段逻辑。 */
export function applyCommand(snap: Snapshot, prev: GameState, raw: unknown): StepResult {
  const state = structuredClone(prev)
  const events: GameEvent[] = []
  applyCommandMut(snap, state, raw, events)
  return { state, events }
}

function applyCommandMut(snap: Snapshot, s: GameState, raw: unknown, events: GameEvent[]) {
  const reject = (reason: string) => events.push({ type: 'rejected', turn: s.turn, command: raw, reason })
  const parsed = Command.safeParse(raw)
  if (!parsed.success) return reject(`不是白名单命令：${parsed.error.issues.map((i) => i.message).join('; ')}`)
  const cmd = parsed.data
  if (s.status !== 'playing') return reject('游戏已经结束')
  const here = snap.nodes[s.current]

  switch (cmd.tool) {
    case 'move_to_node': {
      const target = snap.nodes[cmd.node]
      if (!target) return reject(`快照里没有节点 '${cmd.node}'`)
      if (cmd.node === s.current) return reject('已经在这里了')
      const why = accessible(snap, s).get(cmd.node)
      if (!why) return reject(`调查员还不知道怎么去「${target.title}」：没有获得指向它的线索，也不相邻`)
      enter(snap, s, cmd.node, s.current, events)
      return
    }
    case 'grant_clue': {
      const c = snap.clues[cmd.clue]
      if (!c) return reject(`快照里没有线索 '${cmd.clue}'`)
      if (s.clues.includes(c.id)) return reject(`线索「${c.title}」已经获得`)
      if (c.node !== s.current) return reject(`线索「${c.title}」不在当前场景「${here.title}」`)
      if (c.gated) return reject(`线索「${c.title}」只能通过技能检定获得（${c.reveal.join('；')}），请用 roll_check`)
      gain(snap, s, c.id, events)
      return
    }
    case 'roll_check': {
      const base = s.investigator.skills[cmd.skill]
      if (base === undefined) return reject(`调查员没有技能「${cmd.skill}」`)
      let difficulty: Difficulty = cmd.difficulty ?? 'regular'
      if (cmd.clue) {
        const c = snap.clues[cmd.clue]
        if (!c) return reject(`快照里没有线索 '${cmd.clue}'`)
        if (c.node !== s.current) return reject(`线索「${c.title}」不在当前场景`)
        if (s.clues.includes(c.id)) return reject(`线索「${c.title}」已经获得`)
        const m = c.methods.find((x) => x.kind === 'skill' && x.skill === cmd.skill)
        if (!m && c.gated) return reject(`线索「${c.title}」不能用「${cmd.skill}」获得（${c.reveal.join('；')}）`)
        if (m) difficulty = m.difficulty // 难度以作品为准，KP 不能私自降低
        if (s.failed.includes(`${c.id}:${cmd.skill}`)) return reject(`「${cmd.skill}」已经在「${c.title}」上失败过，不能重复检定`)
      }
      const dice = new Dice(s.rng)
      const roll = dice.d100()
      s.rng = dice.state
      const outcome = judge(roll, base)
      const need = difficulty === 'regular' ? base : difficulty === 'hard' ? Math.floor(base / 2) : Math.floor(base / 5)
      const success = outcome !== 'fumble' && (outcome === 'critical' || roll <= need)
      events.push({ type: 'roll', turn: s.turn, skill: cmd.skill, target: need, roll, difficulty, outcome, success, clue: cmd.clue ?? null })
      if (cmd.clue) {
        if (success) gain(snap, s, cmd.clue, events)
        else s.failed.push(`${cmd.clue}:${cmd.skill}`)
      }
      return
    }
    case 'san_loss': {
      if (!parseDice(cmd.success) || !parseDice(cmd.failure)) return reject('理智损失必须是骰子表达式，例如 0/1d4')
      if (maxDice(cmd.failure) > 20 || maxDice(cmd.success) > 20) return reject('单次理智损失上限 20')
      const dice = new Dice(s.rng)
      const roll = dice.d100()
      const before = s.investigator.san
      const loss = Math.max(0, dice.roll(roll <= before ? cmd.success : cmd.failure))
      s.rng = dice.state
      s.investigator.san = Math.max(0, before - loss)
      events.push({ type: 'san', turn: s.turn, roll, before, loss, after: s.investigator.san, reason: cmd.reason })
      if (s.investigator.san === 0) finish(s, '调查员陷入永久疯狂', events)
      return
    }
    case 'end_game': {
      if (!here.finale && !here.endings.length) return reject(`「${here.title}」不是终局，不能结束游戏`)
      const label = (e: string) => e.split(/[：:]/)[0].trim()
      const match = here.endings.find((e) => e === cmd.ending || label(e) === cmd.ending.trim() || cmd.ending.includes(label(e)))
      if (here.endings.length && !match) return reject(`「${cmd.ending}」不是这个终局写好的结局之一`)
      finish(s, match ?? cmd.ending, events)
      return
    }
  }
}

function judge(roll: number, skill: number): Outcome {
  if (roll === 1) return 'critical'
  if (roll === 100 || (skill < 50 && roll >= 96)) return 'fumble'
  if (roll <= Math.floor(skill / 5)) return 'extreme'
  if (roll <= Math.floor(skill / 2)) return 'hard'
  if (roll <= skill) return 'regular'
  return 'fail'
}

function finish(s: GameState, ending: string, events: GameEvent[]) {
  s.status = 'ended'
  s.ending = ending
  events.push({ type: 'ended', turn: s.turn, ending })
}

function enter(snap: Snapshot, s: GameState, id: string, from: string | null, events: GameEvent[]) {
  const n = snap.nodes[id]
  s.current = id
  if (!s.visited.includes(id)) s.visited.push(id)
  s.lastProgress = s.turn
  events.push({ type: 'move', turn: s.turn, from, to: id, title: n.title, text: n.player_text })
  // 「自动」获取或「即知」的线索：一进来就拿到
  for (const cid of n.clues) {
    const c = snap.clues[cid]
    if (!s.clues.includes(cid) && (c.tier === 'immediate' || c.methods.some((m) => m.kind === 'auto'))) gain(snap, s, cid, events)
  }
}

function gain(snap: Snapshot, s: GameState, cid: string, events: GameEvent[]) {
  const c = snap.clues[cid]
  s.clues.push(cid)
  s.lastProgress = s.turn
  events.push({ type: 'clue', turn: s.turn, clue: cid, title: c.title, text: c.player_text, leads: c.leads.filter((t) => snap.nodes[t]) })
}

/** 调查员此刻能去的节点，以及理由。 */
export function accessible(snap: Snapshot, s: GameState): Map<string, string> {
  const out = new Map<string, string>()
  const here = snap.nodes[s.current]
  const add = (id: string, why: string) => {
    if (id !== s.current && snap.nodes[id] && !out.has(id)) out.set(id, why)
  }
  for (const cid of s.clues) for (const t of snap.clues[cid].leads) add(t, `线索「${snap.clues[cid].title}」`)
  for (const t of here.adjacent) add(t, '相邻')
  for (const n of Object.values(snap.nodes)) if (n.adjacent.includes(here.id)) add(n.id, '相邻')
  for (const t of here.next) add(t, '剧本安排')
  for (const c of here.children) add(c, '在这里面')
  if (here.parent) add(here.parent, '离开')
  for (const v of s.visited) add(v, '去过')
  for (const n of Object.values(snap.nodes)) {
    if (n.known) add(n.id, '众所周知')
    if (n.start && !n.parent) add(n.id, '开场')
    if (n.proactive) add(n.id, '主动节点（由 KP 依触发条件引入）')
  }
  return out
}
