// KP 能用的命令 = 平台的世界命令（移动、物品、任务、关系、时间……） + 规则包的工具脚本（检定、理智、伤害……）。
// 每条命令先校验，不合法就拒绝并说明原因（不改状态）。骰子由引擎掷，AI 只负责「请求」和「叙述结果」。
import { Effect, type ParamDef, type Script, type WorldDoc } from '@trpg/schema'
import { z } from 'zod'

import { Dice, parseDice } from './dice'
import { Rejected } from './errors'
import { applyEffects } from './pages'
import { compileError, runSandboxed, ScriptError } from './sandbox'
import { advanceClock, clockLabel, exitKey, exitOpen, type GameState, type Place, type PlayerState, worldOf } from './state'
import { coerce, defOf, initialVars, migrateState, ownerOf, writeVar } from './vars'

export { Rejected } from './errors'
export { ScriptError } from './sandbox'

const player = z.string().optional().describe('玩家角色 id（p1、p2…）。只有一名玩家角色时可省略')
const reason = z.string().describe('为什么要这样做（一句话，只显示在 主持人记录里，玩家看不到）')

export const COMMANDS = {
  move_player: {
    description: '把玩家角色移动到相邻地点（必须是当前地点已经发现的出口）。force=true 只用于角色身不由己的情况（被打晕拖走、被押送）；不能用来带玩家去他想去、但还没找到的地方。',
    input: z.object({ player, to: z.string().describe('地点 id'), force: z.boolean().default(false), reason }),
  },
  reveal_exit: {
    description: '揭示一个隐藏出口（例如玩家角色发现窗锁松动、找到暗门）。揭示之前玩家看不到它，也不能走。只在玩家角色确实发现了它时调用。',
    input: z.object({ to: z.string().describe('出口通往的地点 id'), from: z.string().optional().describe('出口所在地点 id，默认是玩家角色当前所在地点'), player, reason }),
  },
  set_npc: {
    description:
      '改变 NPC 的位置、状态，或玩家角色对他的认知。location=null 表示离场。玩家角色还不知道他是谁时，玩家只看到 seenAs 这个称呼；玩家角色得知他的名字和身份时设 known=true。',
    input: z.object({
      npc: z.string(),
      location: z.string().nullable().optional(),
      status: z.string().optional().describe('玩家能看到的一句话状态，例如「昏迷」「正在除草」；不要写秘密。空串表示正常'),
      seenAs: z.string().max(30).optional().describe('玩家还不知道他是谁时看到的称呼，按外表写，例如「红发骑车的年轻人」；不要写名字和秘密身份'),
      known: z.boolean().optional().describe('true：玩家角色得知了他的名字和身份（他自我介绍、别人叫出他的名字、查到了）'),
      player: z.string().optional().describe('known 针对哪名玩家角色；不写就是和他在同一地点的玩家角色'),
      reason,
    }),
  },
  give_item: {
    description: '转移物品。给玩家角色时物品必须在场（在同一地点、或在场 NPC 身上、或在玩家角色身上）。to 可以是玩家角色 id、NPC id、地点 id 或 nowhere。',
    input: z.object({ item: z.string(), to: z.string(), reason }),
  },
  update_quest: {
    description: '更新任务：激活、推进步骤（done = 已完成的步骤数）、完成或失败。只在玩家角色真的做到、查明时记，玩家自己宣布的不算。',
    input: z.object({ quest: z.string(), status: z.enum(['active', 'done', 'failed']).optional(), done: z.number().int().min(0).optional(), reason }),
  },
  relation: {
    description: '关系表：记下某个 NPC 对某个玩家角色的态度或记忆（一句话），下次见面要体现。add 新增、update 改写（需 id）、remove 删除（需 id）。',
    input: z.object({ op: z.enum(['add', 'update', 'remove']), npc: z.string(), player, id: z.string().optional(), note: z.string().optional() }),
  },
  note: {
    description: '主持人备忘：记下世界里发生的、之后需要记住的事（例如「老韩屋子的后窗已被钉死」）。add 或 remove（需 id）。',
    input: z.object({ op: z.enum(['add', 'remove']), id: z.string().optional(), text: z.string().optional() }),
  },
  advance_time: {
    description: '推进时间。minutes 为经过的分钟数；或 toHour 跳到下一个该钟点（例如 22 = 今晚十点，若已过则到明天）。',
    input: z.object({ minutes: z.number().int().min(1).max(60 * 24 * 7).optional(), toHour: z.number().min(0).max(23.99).optional(), reason }),
  },
  improvise: {
    description:
      '临场加一个剧本里没有的 NPC 或物品（路人、店员、一张报纸、NPC 口袋里的东西），只在这一局里存在。加完以后用返回的 id，和剧本里的一样移动、给出、检定、记关系。先看本轮上下文里有没有现成的可以用。不要用它兑现玩家宣布的事（玩家说「援兵到了」，不要因此加援兵），不要编造关键线索、捷径（能打开剧本里锁着的地方的钥匙），不要改变剧本的真相或结局。',
    input: z.object({
      kind: z.enum(['npc', 'item']),
      name: z.string().min(1).max(30).describe('名字（物品就是叫法，例如「撬棍」）'),
      title: z.string().max(30).optional().describe('NPC 的一句话身份，例如「值夜的巡警」'),
      public: z.string().max(400).describe('玩家能看到的样子：外貌、言行、第一印象'),
      kp: z.string().max(600).optional().describe('只有主持人知道的：动机、秘密、怎么扮演'),
      at: z
        .string()
        .optional()
        .describe('在哪里。NPC：地点 id；物品：地点 id 或 NPC id（不能直接放到玩家角色身上，拿到时再 give_item）。不写就是玩家角色所在的地点'),
      seenAs: z.string().max(30).optional().describe('NPC：玩家还不知道他是谁时看到的称呼，例如「穿制服的巡警」。不写就用 title'),
      known: z.boolean().default(false).describe('NPC：玩家角色是不是已经知道他的名字'),
      player,
      reason,
    }),
  },
  end_game: {
    description: '剧本结束：给出结局标题和尾声。',
    input: z.object({ title: z.string(), epilogue: z.string() }),
  },
  set_var: {
    description: '改一个变量（只能改规则里标明「主持人可以直接改」的变量）。',
    input: z.object({
      owner: z.string().optional().describe('玩家角色 id（p1…）、NPC id，或 game（整局变量）。只有一名玩家角色时改角色变量可省略'),
      var: z.string().describe('变量 id'),
      value: z.unknown().describe('新的值（数字、true/false、文字、{"名字": 数字} 或 ["标签"]），类型要和变量一致'),
      reason,
    }),
  },
} as const

export type CommandName = keyof typeof COMMANDS
export type CommandInput<N extends CommandName> = z.infer<(typeof COMMANDS)[N]['input']>

/** 事件：引擎命令产生的，和规则包脚本 emit 的（check、opposed、sanity、damage、adjust 是 CoC 规则包沿用的旧格式，界面认得） */
export type GameEvent =
  | { type: 'check'; player: string; skill: string; value: number; difficulty: 'regular' | 'hard' | 'extreme'; target: number; roll: number; bonus: number; pushed: boolean; level: string; success: boolean; reason: string }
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
  /** 主持人临场加了 NPC 或物品 */
  | { type: 'improvise'; kind: 'npc' | 'item'; id: string; name: string; reason: string }
  /** set_var 改了变量 */
  | { type: 'var'; owner: string; var: string; name: string; before: unknown; after: unknown; reason: string }
  /** 规则包脚本给玩家看的一条提示（例如「获得 1 点灵感」） */
  | { type: 'chip'; text: string; tone?: 'red' | 'teal' | 'gold' }

export interface ExecResult {
  state: GameState
  events: GameEvent[]
  /** 给 AI 看的结果文字 */
  result: string
}

/** 规则包脚本不能冒充这些引擎自己的事件 */
const ENGINE_EVENTS = new Set(['move', 'npc', 'item', 'quest', 'relation', 'note', 'time', 'reveal', 'end', 'rejected', 'var', 'improvise'])

/** KP 能调用的一个工具 */
export interface ToolDef {
  name: string
  description: string
  input: z.ZodType
  /** 执行中给玩家看的提示，例如「检定 · 侦查」 */
  label?: (input: Record<string, unknown>) => string
  source: 'engine' | 'rules'
}

const LABEL: Partial<Record<CommandName, (i: Record<string, unknown>) => string>> = {
  reveal_exit: () => '发现了什么',
  move_player: () => '移动中',
  advance_time: () => '时间流逝',
}
/** 保留给引擎的名字：规则包的工具不能用 */
export const RESERVED_TOOLS = new Set<string>([...Object.keys(COMMANDS), 'inspect', 'suggest_actions'])

export function paramsSchema(params: Record<string, ParamDef>): z.ZodObject {
  const shape: Record<string, z.ZodType> = {}
  for (const [k, p] of Object.entries(params)) {
    let t: z.ZodType
    if (p.type === 'string') t = z.string()
    else if (p.type === 'boolean') t = z.boolean()
    else if (p.type === 'enum') t = z.enum((p.values?.length ? p.values : ['']) as [string, ...string[]])
    else if (p.type === 'numbers') t = z.record(z.string(), z.number().int())
    else {
      let n = p.type === 'integer' ? z.number().int() : z.number()
      if (p.min !== undefined) n = n.min(p.min)
      if (p.max !== undefined) n = n.max(p.max)
      t = n
    }
    if (p.description) t = t.describe(p.description)
    if (p.default !== undefined) t = t.default(p.default as never)
    else if (p.optional) t = t.optional()
    shape[k] = t
  }
  return z.object(shape)
}

const fill = (tpl: string, i: Record<string, unknown>) => tpl.replace(/\{(\w+)\}/g, (_, k: string) => (i[k] === undefined ? '' : String(i[k])))

/** 这个作品里 KP 能用的工具：引擎命令 + 规则包的工具脚本 */
export function toolsFor(doc: WorldDoc): ToolDef[] {
  const editable = doc.vars.filter((v) => v.kpEditable)
  const engine = (Object.keys(COMMANDS) as CommandName[])
    .filter((n) => n !== 'set_var' || editable.length)
    .map((n): ToolDef => ({
      name: n,
      description: n === 'set_var' ? `${COMMANDS[n].description}可以改的：${editable.map((v) => `${v.id}（${v.name}，${v.scope === 'game' ? '整局' : v.scope === 'npc' ? '每个 NPC' : '每个玩家角色'}）`).join('、')}` : COMMANDS[n].description,
      input: COMMANDS[n].input as z.ZodType,
      label: LABEL[n],
      source: 'engine',
    }))
  const rules = ruleTools(doc).map((t): ToolDef => ({ name: t.id, description: t.description || t.name, input: paramsSchema(t.params), label: t.label ? (i) => fill(t.label, i) : undefined, source: 'rules' }))
  return [...engine, ...rules]
}

/** 主持人能调用的规则工具（host: false 的只给动作、触发器用） */
const ruleTools = (doc: WorldDoc) => doc.scripts.filter((x) => x.kind === 'tool' && x.host !== false && !RESERVED_TOOLS.has(x.id))

/** 规则包脚本的问题（语法错误、和引擎命令重名）。保存作品时给作者看 */
export function scriptIssues(doc: WorldDoc): { id: string; level: 'error' | 'warn'; message: string }[] {
  const out: { id: string; level: 'error' | 'warn'; message: string }[] = []
  for (const x of doc.scripts) {
    if (x.kind === 'tool' && RESERVED_TOOLS.has(x.id)) out.push({ id: x.id, level: 'error', message: `工具「${x.id}」和引擎自带的命令重名，不会生效；换一个 id` })
    if (x.kind === 'hook' && !x.on) out.push({ id: x.id, level: 'warn', message: `自动脚本「${x.name}」没有写 on（turn_end / time / enter），不会运行` })
    const err = compileError(x.code, x.id, x.kind !== 'lib')
    if (err) out.push({ id: x.id, level: 'error', message: `脚本「${x.name}」有语法错误：${err}` })
  }
  return out
}

/** 执行一条命令。不修改传入的 state；被拒绝时抛 Rejected（调用方记一条 rejected 事件）。 */
export function execute(script: WorldDoc, state: GameState, name: string, rawInput: unknown): ExecResult {
  const s = migrateState(script, state)
  const doc = worldOf(script, s)
  if (s.ended) throw new Rejected('游戏已经结束')
  const dice = new Dice(s.rng)
  const events: GameEvent[] = []
  let result: string
  if (name in COMMANDS) {
    const spec = COMMANDS[name as CommandName]
    const parsed = spec.input.safeParse(rawInput)
    if (!parsed.success) throw new Rejected(`参数不合法：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    result = RUN[name as CommandName](doc, s, parsed.data as never, dice, events)
  } else {
    const t = ruleTools(doc).find((x) => x.id === name)
    if (!t) throw new Rejected(`未知命令 ${name}`)
    const parsed = paramsSchema(t.params).safeParse(rawInput ?? {})
    if (!parsed.success) throw new Rejected(`参数不合法：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    const out = runScript(doc, s, dice, events, t, parsed.data)
    result = typeof out === 'string' ? out : JSON.stringify(out ?? '完成')
  }
  // 自动脚本：玩家角色进入地点、时间推进之后
  for (const e of [...events]) {
    if (e.type === 'move' && s.players.some((p) => p.id === e.who)) runHooks(doc, s, dice, events, 'enter', { player: e.who, from: e.from, to: e.to })
    if (e.type === 'time') runHooks(doc, s, dice, events, 'time', { from: e.from, to: e.to })
  }
  s.rng = dice.state
  return { state: s, events, result }
}

/** 回合结束时的自动脚本 */
export function endOfTurn(script: WorldDoc, state: GameState): { state: GameState; events: GameEvent[] } {
  const s = migrateState(script, state)
  const doc = worldOf(script, s)
  const dice = new Dice(s.rng)
  const events: GameEvent[] = []
  runHooks(doc, s, dice, events, 'turn_end', { turn: s.turn })
  s.rng = dice.state
  return { state: s, events }
}

function runHooks(doc: WorldDoc, s: GameState, dice: Dice, events: GameEvent[], on: NonNullable<Script['on']>, input: Record<string, unknown>) {
  for (const h of doc.scripts.filter((x) => x.kind === 'hook' && x.on === on)) {
    // 每个自动脚本单独原子：出错只丢掉它自己的改动
    const before = structuredClone({ players: s.players, npcs: s.npcs, vars: s.vars, rng: dice.state })
    const n = events.length
    try {
      runScript(doc, s, dice, events, h, input)
    } catch (e) {
      if (!(e instanceof Rejected) && !(e instanceof ScriptError)) throw e
      Object.assign(s, { players: before.players, npcs: before.npcs, vars: before.vars })
      dice.state = before.rng
      events.splice(n)
      events.push({ type: 'rejected', command: `自动脚本 ${h.id}`, message: e.message })
    }
  }
}

/** 在沙箱里跑一个规则包脚本：直接改 s（execute 已经复制过），事件追加到 events。src：effect() 执行的效果记在谁名下 */
function runScript(doc: WorldDoc, s: GameState, dice: Dice, events: GameEvent[], script: Script, input: unknown, log?: string[], src: EffectSource = { page: null, by: undefined }): unknown {
  const playerSnap = (p: PlayerState) => structuredClone({ id: p.id, investigatorId: p.investigatorId, name: p.name, location: p.location, vars: p.vars })
  return runSandboxed({
    libs: doc.scripts.filter((x) => x.kind === 'lib'),
    body: script.code,
    name: script.id,
    globals: { input, game: { turn: s.turn, day: s.day, minute: s.minute } },
    host: {
      call(op, a) {
        switch (op) {
          case 'die': {
            const n = Number(a[0])
            if (!Number.isInteger(n) || n < 1 || n > 1000) throw new Rejected(`die(${String(a[0])})：骰子面数要是 1–1000 的整数`)
            return dice.die(n)
          }
          case 'roll':
            return rollExpr(dice, String(a[0]))
          case 'random':
            return dice.random()
          case 'player':
            return playerSnap(getPlayer(s, (a[0] as string | null) ?? undefined))
          case 'players':
            return s.players.map(playerSnap)
          case 'npc': {
            const n = npcOf(doc, String(a[0]))
            const st = s.npcs[n.id]
            return structuredClone({ id: n.id, name: n.name, location: st.location, status: st.status, vars: st.vars })
          }
          case 'get': {
            const o = ownerOf(doc, s, String(a[0]))
            defOf(doc, o, String(a[1]))
            return o.vars[String(a[1])]
          }
          case 'set':
            return writeVar(doc, s, String(a[0]), String(a[1]), a[2])
          case 'emit': {
            const ev = a[0] as { type?: unknown } | null
            if (!ev || typeof ev !== 'object' || typeof ev.type !== 'string' || !ev.type) throw new ScriptError('emit 的事件要是对象，并且有 type')
            if (ENGINE_EVENTS.has(ev.type)) throw new ScriptError(`事件类型「${ev.type}」是引擎自己的，脚本不能发`)
            events.push(ev as GameEvent)
            return undefined
          }
          case 'effect': {
            const parsed = Effect.safeParse(a[0])
            if (!parsed.success) throw new ScriptError(`effect() 的参数不是合法的效果：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
            s.rng = dice.state
            const r = applyEffects(doc, s, [parsed.data], { ...src, script: script.id }, {}, dice)
            events.push(...r.game)
            return { changes: r.changes, events: r.events.map((e) => e.text) }
          }
          case 'reject':
            throw new Rejected(String(a[0]))
          case 'log':
            log?.push(String(a[0]).slice(0, 1000))
            return undefined
          default:
            throw new ScriptError(`未知的引擎函数 ${op}`)
        }
      },
    },
  })
}

/** 试运行：在当前状态的副本上跑一段代码（编辑器里的「试一下」、测试用），不影响存档 */
export function trialRun(script: WorldDoc, state: GameState, code: string, input: unknown = {}): { ok: boolean; result: unknown; events: GameEvent[]; logs: string[]; state: GameState; error?: string } {
  const s = migrateState(script, state)
  const doc = worldOf(script, s)
  const dice = new Dice(s.rng)
  const events: GameEvent[] = []
  const logs: string[] = []
  try {
    const result = runScript(doc, s, dice, events, { id: 'trial', name: '试运行', kind: 'tool', description: '', params: {}, label: '', code }, input, logs)
    s.rng = dice.state
    return { ok: true, result, events, logs, state: s }
  } catch (e) {
    if (!(e instanceof Rejected) && !(e instanceof ScriptError)) throw e
    return { ok: false, result: null, events, logs, state, error: `${e instanceof Rejected ? '拒绝' : '出错'}：${e.message}` }
  }
}

type Runner<N extends CommandName> = (doc: WorldDoc, s: GameState, input: CommandInput<N>, dice: Dice, events: GameEvent[]) => string

const nextId = (s: GameState, prefix: string) => `${prefix}${++s.seq}`

/** 效果记在谁名下（动作、触发器、脚本），在哪个页面上 */
export interface EffectSource {
  action?: string
  trigger?: string
  script?: string
  page: string | null
  by?: string
}

/**
 * 效果里的 do: script：在 s 上直接运行一个工具脚本（动作、触发器调用；s 已经是副本）。随机数用同一个 dice。
 * 出错或拒绝时抛出，由调用方决定回滚
 */
export function runScriptEffect(doc: WorldDoc, s: GameState, dice: Dice, scriptId: string, input: Record<string, unknown>, src: EffectSource): { result: unknown; events: GameEvent[] } {
  const sc = doc.scripts.find((x) => x.id === scriptId && x.kind === 'tool')
  if (!sc) throw new Rejected(`没有工具脚本「${scriptId}」`)
  const parsed = paramsSchema(sc.params).safeParse(input)
  if (!parsed.success) throw new Rejected(`脚本「${sc.name}」的参数不合法：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const events: GameEvent[] = []
  const result = runScript(doc, s, dice, events, sc, parsed.data, undefined, src)
  return { result, events }
}
/** 一局里临场加的 NPC 和物品最多这么多（防止主持人什么都现编） */
export const MAX_IMPROVISED = 30

function getPlayer(s: GameState, id: string | undefined): PlayerState {
  if (!id) {
    if (s.players.length > 1) throw new Rejected(`有 ${s.players.length} 名玩家角色，请指定 player（${s.players.map((p) => `${p.id}=${p.name}`).join('，')}）`)
    return s.players[0]
  }
  const p = s.players.find((x) => x.id === id || x.investigatorId === id || x.name === id)
  if (!p) throw new Rejected(`没有玩家角色「${id}」。现有：${s.players.map((p) => `${p.id}=${p.name}`).join('，')}`)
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
  if (!parseDice(e)) throw new Rejected(`无法解析的骰子表达式「${expr}」`)
  return dice.roll(e)
}
export function placeLabel(doc: WorldDoc, s: GameState, p: Place): string {
  if (p.kind === 'nowhere') return '无处'
  if (p.kind === 'location') return doc.locations.find((l) => l.id === p.id)?.name ?? p.id
  if (p.kind === 'npc') return doc.npcs.find((n) => n.id === p.id)?.name ?? p.id
  return s.players.find((x) => x.id === p.id)?.name ?? p.id
}

const RUN: { [N in CommandName]: Runner<N> } = {
  move_player(doc, s, i, _dice, events) {
    const p = getPlayer(s, i.player)
    const to = locOf(doc, i.to)
    const here = locOf(doc, p.location)
    if (to.id === here.id) throw new Rejected(`${p.name} 已经在${to.name}`)
    const open = here.exits.filter((x) => exitOpen(s, here.id, x))
    if (!i.force && here.exits.some((x) => x.to === to.id && !exitOpen(s, here.id, x)))
      throw new Rejected(`玩家角色还不知道怎么去 ${to.name}：这个出口还没被发现。玩家说要去不算发现，在叙述里写他找不到、不知道在哪；只有他在故事里查到、问到、跟踪到时，才用 reveal_exit 揭示`)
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
    if (i.seenAs !== undefined) {
      st.seenAs = i.seenAs.trim()
      parts.push(`玩家看到的称呼：「${st.seenAs || '陌生人'}」`)
    }
    if (i.known !== undefined) {
      const who = i.player ? [getPlayer(s, i.player)] : s.players.length === 1 ? s.players : s.players.filter((p) => p.location === st.location)
      if (!who.length) throw new Rejected(`没有玩家角色和 ${n.name} 在一起，请指定 player`)
      for (const p of who) p.knows = i.known ? [...new Set([...p.knows, n.id])] : p.knows.filter((x) => x !== n.id)
      const names = who.map((p) => p.name).join('、')
      parts.push(i.known ? `${names} 知道了他是谁` : `${names} 不再认得他`)
      events.push({ type: 'npc', npc: n.id, summary: i.known ? `${names} 知道了他是谁` : `${names} 不再认得他`, reason: i.reason })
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
    if (!i.minutes && i.toHour === undefined) throw new Rejected('需要 minutes 或 toHour')
    advanceClock(s, i)
    events.push({ type: 'time', from, to: clockLabel(s), reason: i.reason })
    return `时间：${from} → ${clockLabel(s)}`
  },
  improvise(doc, s, i, _dice, events) {
    const x = (s.improvised ??= { npcs: [], items: [] })
    if (x.npcs.length + x.items.length >= MAX_IMPROVISED) throw new Rejected(`这一局临场加的 NPC 和物品已经有 ${MAX_IMPROVISED} 个了，用现有的`)
    const name = i.name.trim()
    const same = (i.kind === 'npc' ? doc.npcs : doc.items).find((e) => e.name === name)
    if (same) throw new Rejected(`已经有${i.kind === 'npc' ? ' NPC' : '物品'}「${same.name}」（${same.id}），直接用它`)
    const here = () => {
      if (s.players.length > 1 && !i.player) throw new Rejected('有多名玩家角色，请给 at 或 player')
      return getPlayer(s, i.player).location
    }
    const id = nextId(s, i.kind === 'npc' ? 'xnpc' : 'xitem')
    if (i.kind === 'npc') {
      const at = i.at === undefined ? here() : i.at === 'nowhere' ? null : locOf(doc, i.at).id
      const title = i.title?.trim() ?? ''
      x.npcs.push({ id, name, title, public: i.public, kp: i.kp ?? '', location: at, known: false })
      s.npcs[id] = { location: at, status: '', vars: initialVars(doc.vars, 'npc'), seenAs: (i.seenAs ?? title).trim() || undefined }
      if (i.known) for (const p of s.players.filter((p) => (i.player ? p.id === getPlayer(s, i.player).id : p.location === at))) p.knows = [...p.knows, id]
      events.push({ type: 'improvise', kind: 'npc', id, name, reason: i.reason })
      const where = at ? locOf(doc, at).name : '不在场'
      return `临场加了 NPC「${name}」（${id}），在 ${where}。之后用 ${id} 指代他`
    }
    let dest: Place
    if (i.at === undefined) dest = { kind: 'location', id: here() }
    else if (i.at === 'nowhere') dest = { kind: 'nowhere' }
    else if (s.players.some((p) => p.id === i.at))
      // 现编的东西不能凭空落进玩家角色手里：从别人身上弄来的，要先在那个人身上，再 give_item（引擎会检查他在不在场）
      throw new Rejected('临场加的物品不能直接放到玩家角色身上。从 NPC 身上拿到的，at 写那个 NPC，再用 give_item 给玩家角色；角色自己随身的小道具不用建物品，直接在叙述里用')
    else if (doc.npcs.some((n) => n.id === i.at)) dest = { kind: 'npc', id: i.at }
    else dest = { kind: 'location', id: locOf(doc, i.at).id }
    x.items.push({ id, name, public: i.public, kp: i.kp ?? '', at: { kind: 'nowhere' } })
    s.items[id] = dest
    events.push({ type: 'improvise', kind: 'item', id, name, reason: i.reason })
    const label = placeLabel(doc, s, dest)
    return `临场加了物品「${name}」（${id}），在 ${label}。之后用 ${id} 指代它`
  },
  end_game(_doc, s, i, _dice, events) {
    s.ended = { title: i.title, epilogue: i.epilogue }
    events.push({ type: 'end', title: i.title, epilogue: i.epilogue })
    return '游戏结束'
  },
  set_var(doc, s, i, _dice, events) {
    const ownerId = i.owner ?? (doc.vars.some((v) => v.id === i.var && v.scope === 'character') ? getPlayer(s, undefined).id : 'game')
    const o = ownerOf(doc, s, ownerId === 'game' ? 'game' : (s.players.find((p) => p.id === ownerId || p.investigatorId === ownerId || p.name === ownerId)?.id ?? ownerId))
    const d = defOf(doc, o, i.var)
    if (!d.kpEditable) throw new Rejected(`「${d.name}」不能直接改，要通过规则工具（${doc.scripts.filter((x) => x.kind === 'tool').map((x) => x.id).join('、') || '无'}）`)
    const before = o.vars[d.id]
    const after = coerce(d, i.value, o.vars)
    o.vars[d.id] = after
    events.push({ type: 'var', owner: o.id, var: d.id, name: d.name, before, after, reason: i.reason })
    return `${d.name}：${JSON.stringify(before)} → ${JSON.stringify(after)}`
  },
}
