// 页面和动作：玩家在场景页上点一个元素 → 引擎执行对应的动作（不经过模型）→ 状态和时间线更新。
// 触发器：条件满足（到了时间）时引擎自己执行效果，主动消息先进发件箱，由服务端逐条发出。
// 条件也在这里求值：动作的前置条件、触发器的条件、世界书的使用条件用的是同一套。
import { type Action, ACTORS, type Condition, type Effect, type Lore, type Npc, pageRefs, parseRef, type Trigger, type WorldDoc } from '@trpg/schema'

import { type EffectSource, execute, type GameEvent, paramsSchema, runScriptEffect } from './commands'
import { Dice } from './dice'
import { Rejected } from './errors'
import { ScriptError } from './sandbox'
import { advanceClock, clockLabel, type GameState, type TimelineEvent, type VarValue, worldOf } from './state'
import { migrateState, writeVar } from './vars'

/** 带参数的动作执行时，参数名 → 值 */
export type Args = Record<string, unknown>

/** 把写法里的 {参数名} 换成值，{参数名.name} 换成那个角色、地点、物品、页面的名字 */
export function fillArgs(doc: WorldDoc, text: string, args: Args = {}): string {
  return text.replace(/\{([a-zA-Z_]\w*)(\.name)?\}/g, (all, k: string, name?: string) => {
    if (!(k in args)) return all
    const v = String(args[k])
    if (!name) return v
    const e = [...doc.npcs, ...doc.locations, ...doc.items, ...doc.pages].find((x) => x.id === v)
    return e?.name ?? v
  })
}

/** 变量写法 → 谁的哪个变量（owner 是 game、玩家角色 id 或 NPC id）。只写 id 时先找整局变量，再找第一名玩家角色的 */
export function resolveVar(doc: WorldDoc, s: GameState, ref: string, args: Args = {}): { owner: string; key: string } {
  const r = parseRef(fillArgs(doc, ref, args))
  if (r.scope === 'npc') return { owner: r.npc, key: r.key }
  if (r.scope === 'game') return { owner: 'game', key: r.key }
  if (r.scope === 'player') return { owner: s.players[0]?.id ?? 'p1', key: r.key }
  return { owner: r.key in (s.vars ?? {}) || doc.vars.some((v) => v.id === r.key && v.scope === 'game') ? 'game' : (s.players[0]?.id ?? 'p1'), key: r.key }
}

/** 条件里的 var：动作 id（做过 = true）、触发器 id（触发过 = true），或变量（见 resolveVar） */
export function condValue(doc: WorldDoc, s: GameState, id: string, args: Args = {}): VarValue | undefined {
  const r = parseRef(fillArgs(doc, id, args))
  if (r.scope === 'auto') {
    if (doc.actions.some((a) => a.id === r.key)) return (s.done ?? []).includes(r.key)
    if (doc.triggers.some((t) => t.id === r.key)) return (s.fired ?? []).includes(r.key)
    if (r.key in (s.vars ?? {})) return s.vars[r.key]
    return s.players[0]?.vars[r.key]
  }
  const { owner, key } = resolveVar(doc, s, id, args)
  if (owner === 'game') return s.vars[key]
  return (s.players.find((p) => p.id === owner)?.vars ?? s.npcs[owner]?.vars)?.[key]
}

export function evalCondition(doc: WorldDoc, s: GameState, c: Condition, args: Args = {}): boolean {
  const v = condValue(doc, s, c.var, args)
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
export function failedConditions(doc: WorldDoc, s: GameState, conds: Condition[], args: Args = {}): { cond: Condition; actual: VarValue | undefined }[] {
  return conds.filter((c) => !evalCondition(doc, s, c, args)).map((cond) => ({ cond, actual: condValue(doc, s, cond.var, args) }))
}

export interface ActionResult {
  state: GameState
  /** 这次动作写进时间线的事件 */
  events: TimelineEvent[]
  /** 改了哪些东西（给创作者视角看） */
  changes: string[]
  /** 脚本发出的事件（检定卡、提示），主持人执行时显示在对话里 */
  game: GameEvent[]
}

/**
 * 谁在做：玩家在画面上点（默认）；主持人按玩家的话替他执行，或者按剧情需要自己执行（host）；主持人扮演某个 NPC 执行（npc）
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

const npcName = (doc: WorldDoc, id: string) => doc.npcs.find((n) => n.id === id)?.name ?? id

/** 这个动作此刻能不能由 actor 做；不能时给出原因。args 给了就连参数一起检查 */
export function actionBlocked(doc: WorldDoc, s: GameState, a: Action, actor: Actor = { kind: 'player' }, args?: Args): string | null {
  if (s.ended) return '这局已经结束了'
  if (actor.kind === 'npc') {
    if (!a.by.includes(actor.id) && !a.by.includes('npc')) return `「${a.name}」不是 ${npcName(worldOf(doc, s), actor.id)} 能做的事`
    if (!worldOf(doc, s).npcs.some((n) => n.id === actor.id)) return `没有角色「${actor.id}」`
  } else if (actor.kind === 'host' && a.by.includes('host')) {
    // 主持人自己的事：按剧情需要做，不用等玩家开口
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
  // 条件里用到参数（npc.{who}.fed）：没给参数时先不判断，执行时再查
  const conds = args ? a.when : a.when.filter((c) => !/\{/.test(c.var))
  const failed = failedConditions(doc, s, conds, args)
  if (failed.length) return `「${a.name}」现在做不了：${failed.map((f) => `${fillArgs(doc, condLabel(f.cond), args)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}`
  return null
}

/** 检查并补全参数（默认值）；不合法时拒绝 */
export function checkArgs(a: Action, raw: unknown): Args {
  if (!Object.keys(a.params).length) return {}
  // 页面上 data-arg-* 传来的都是文字：按声明转成数字、开关
  const given = { ...((raw && typeof raw === 'object' ? raw : {}) as Args) }
  for (const [k, p] of Object.entries(a.params)) {
    const v = given[k]
    if (typeof v !== 'string') continue
    if ((p.type === 'integer' || p.type === 'number') && v.trim() !== '' && !isNaN(Number(v))) given[k] = Number(v)
    if (p.type === 'boolean' && (v === 'true' || v === 'false')) given[k] = v === 'true'
  }
  const r = paramsSchema(a.params).safeParse(given)
  if (!r.success) throw new Rejected(`「${a.name}」的参数不对：${r.error.issues.map((i) => `${i.path.join('.') || '参数'}: ${i.message}`).join('；')}。要的参数：${paramLine(a)}`)
  return r.data as Args
}
/** 参数写成一行给主持人看：who（mom / dad，给谁）… */
export const paramLine = (a: Action) =>
  Object.entries(a.params)
    .map(([k, p]) => `${k}${p.type === 'enum' && p.values ? `（${p.values.join(' / ')}）` : `（${p.type}）`}${p.description ? ` ${p.description}` : ''}${p.optional ? '，可不填' : ''}`)
    .join('；')

/**
 * 主持人此刻能执行的动作（每轮上下文里列出来）：替玩家执行的、主持人自己的，和 npcs 里这些 NPC 能做的。条件不满足、不在那里的不列
 */
export function hostActions(doc: WorldDoc, s: GameState, npcs: string[]): { action: Action; actor: Actor }[] {
  const out: { action: Action; actor: Actor }[] = []
  for (const a of doc.actions) {
    if (!actionBlocked(doc, s, a, { kind: 'host' })) out.push({ action: a, actor: { kind: 'host' } })
    for (const n of npcs) if (!actionBlocked(doc, s, a, { kind: 'npc', id: n })) out.push({ action: a, actor: { kind: 'npc', id: n } })
  }
  return out
}

/** 执行一个动作。不存在、做过了（once）、条件不满足、参数不对、不是 actor 能做的都拒绝，状态不变 */
export function performAction(doc: WorldDoc, state: GameState, actionId: string, from?: string, actor: Actor = { kind: 'player' }, rawArgs?: unknown): ActionResult {
  const a = doc.actions.find((x) => x.id === actionId)
  if (!a) throw new Rejected(`没有动作「${actionId}」`)
  const s = migrateState(doc, state)
  s.done ??= []
  s.timeline ??= []
  const args = checkArgs(a, rawArgs)
  const blocked = actionBlocked(doc, s, a, actor, args)
  if (blocked) throw new Rejected(blocked)
  const by = actor.kind === 'host' ? 'host' : actor.kind === 'npc' ? actor.id : undefined
  const r = applyEffects(doc, s, a.effects, { action: a.id, page: from ?? screenOf(doc, s), ...(by ? { by } : {}) }, args)
  if (!s.done.includes(a.id)) s.done.push(a.id)
  return { state: s, ...r }
}

/**
 * 按顺序执行效果（动作、触发器、脚本里的 effect() 共用），直接改 s。args：带参数的动作的参数。
 * message 只进发件箱（服务端发出）；end 结束这一局。随机数（roll、脚本）用存档里的种子，执行完写回 s.rng。
 * 脚本出错时抛出（动作整个不做；触发器由 runTriggers 回滚）
 */
export function applyEffects(doc: WorldDoc, s: GameState, effects: Effect[], src: EffectSource, args: Args = {}, shared?: Dice): { events: TimelineEvent[]; changes: string[]; game: GameEvent[] } {
  s.timeline ??= []
  const world = worldOf(doc, s)
  const dice = shared ?? new Dice(s.rng)
  const p1 = s.players[0]
  const events: TimelineEvent[] = []
  const changes: string[] = []
  const game: GameEvent[] = []
  const fill = (t: string) => fillArgs(world, t, args)
  const id = (t: string) => fill(t)
  for (const e of effects) {
    if (e.do === 'set' || e.do === 'add') {
      const { owner, key } = resolveVar(doc, s, e.var, args)
      const vars = owner === 'game' ? s.vars : (s.players.find((p) => p.id === owner)?.vars ?? s.npcs[owner]?.vars)
      if (!vars) throw new Rejected(`没有「${owner}」，改不了 ${fill(e.var)}`)
      const cur = vars[key]
      let value: unknown = e.roll !== undefined ? dice.roll(e.roll) : e.value
      // set 的值写成 {参数名}：用参数原本的类型（数字还是数字）
      if (e.do === 'set' && typeof e.value === 'string' && e.roll === undefined) {
        const m = e.value.match(/^\{([a-zA-Z_]\w*)\}$/)
        value = m && m[1] in args ? args[m[1]] : fill(e.value)
      }
      const next = e.do === 'set' ? value : (typeof cur === 'number' ? cur : 0) + (value as number)
      const v = writeVar(doc, s, owner, key, next)
      changes.push(`${fill(e.var)}: ${JSON.stringify(cur)} → ${JSON.stringify(v)}${e.roll ? `（${e.roll} 掷出 ${String(value)}）` : ''}`)
    } else if (e.do === 'give') {
      s.items[e.item] = { kind: 'player', id: p1.id }
      changes.push(`获得 ${e.item}`)
    } else if (e.do === 'take') {
      s.items[e.item] = { kind: 'nowhere' }
      changes.push(`失去 ${e.item}`)
    } else if (e.do === 'event') {
      const ev: TimelineEvent = { seq: ++s.seq, turn: s.turn, page: src.page, action: src.action ?? src.trigger ?? src.script ?? '', text: fill(e.text), pages: e.pages, seen: false, seenOn: [], ...(src.trigger ? { trigger: src.trigger } : {}), ...(src.by ? { by: src.by } : {}) }
      s.timeline.push(ev)
      events.push(ev)
    } else if (e.do === 'message') {
      ;(s.outbox ??= []).push({ seq: ++s.seq, page: e.page, from: src.trigger ?? src.action ?? src.script ?? '', text: fill(e.text), prompt: fill(e.prompt) })
      changes.push(`排队一条主动消息 → ${e.page}`)
    } else if (e.do === 'move') {
      const npc = id(e.npc)
      const to = e.to === null ? null : id(e.to)
      const st = s.npcs[npc]
      if (!st) throw new Rejected(`没有角色「${npc}」`)
      if (to !== null && !doc.locations.some((l) => l.id === to)) throw new Rejected(`没有地点「${to}」`)
      const from = st.location
      st.location = to
      changes.push(`${npc}：${from ?? '不在场'} → ${to ?? '离场'}`)
    } else if (e.do === 'go') {
      const to = id(e.to)
      if (!p1) continue
      const from = p1.location
      if (from !== to) {
        s.rng = dice.state
        const r = execute(doc, s, 'move_player', { to, force: true, reason: '剧本安排' })
        Object.assign(s, r.state)
        dice.state = s.rng
        game.push(...r.events.filter((x) => x.type !== 'move'))
      }
      s.page = undefined
      changes.push(`玩家角色：${from} → ${to}`)
    } else if (e.do === 'show') {
      s.page = e.page ?? undefined
      changes.push(e.page ? `打开页面 ${e.page}` : '收起页面')
    } else if (e.do === 'script') {
      const n = s.timeline.length
      const r = runScriptEffect(doc, s, dice, e.script, { ...e.input, ...args }, src)
      // 脚本里 effect() 写的事件也算这次的
      events.push(...s.timeline.slice(n))
      game.push(...r.events)
      changes.push(`运行脚本 ${e.script}${r.result !== undefined && r.result !== null ? `：${typeof r.result === 'string' ? r.result : JSON.stringify(r.result)}` : ''}`)
    } else if (e.do === 'time') {
      const from = clockLabel(s)
      advanceClock(s, e)
      changes.push(`时间：${from} → ${clockLabel(s)}`)
    } else {
      s.ended = { title: e.title, epilogue: e.epilogue }
      changes.push(`结局：${e.title}`)
    }
  }
  s.rng = dice.state
  return { events, changes, game }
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

/** 每天重复的触发器：最近一次该触发的时刻（绝对分钟数）；还没到第一次时是 null */
function lastOccurrence(doc: WorldDoc, s: GameState, at: string): number | null {
  const first = triggerTime(doc, at)
  const now = absMinute(s)
  if (now < first) return null
  return first + Math.floor((now - first) / (24 * 60)) * 24 * 60
}

/** 触发器现在会不会触发；不会时给出原因（创作者视角用） */
export function triggerDue(doc: WorldDoc, s: GameState, t: Trigger): { due: boolean; reason: string } {
  if (t.every === 'day' && t.at) {
    const occ = lastOccurrence(doc, s, t.at)
    if (occ === null) return { due: false, reason: `还没到 ${t.at}` }
    if ((s.firedAt?.[t.id] ?? -1) >= occ) return { due: false, reason: `今天 ${t.at} 已经触发过` }
  } else {
    if (t.once && (s.fired ?? []).includes(t.id)) return { due: false, reason: '已经触发过' }
    if (t.at && absMinute(s) < triggerTime(doc, t.at)) return { due: false, reason: `还没到 ${t.at}` }
  }
  const failed = failedConditions(doc, s, t.when)
  if (failed.length) return { due: false, reason: `条件不满足：${failed.map((f) => `${condLabel(f.cond)}（现在是 ${JSON.stringify(f.actual)}）`).join('；')}` }
  return { due: true, reason: [t.at ? `到了${t.every ? '每天的' : ''} ${t.at}` : '', t.when.length ? `条件满足（${t.when.map(condLabel).join('，')}）` : ''].filter(Boolean).join('，') || '没有条件' }
}

export interface FiredTrigger {
  id: string
  name: string
  reason: string
  changes: string[]
  events: TimelineEvent[]
  /** 脚本出错或拒绝：这个触发器的改动全部撤回 */
  error?: string
}

/**
 * 检查所有触发器，到点的按顺序执行（直接改 s）。一个触发器的效果可能让另一个满足条件，
 * 所以反复检查，最多几轮；不是只触发一次的触发器每次调用最多触发一次。
 * 每个触发器单独原子：脚本出错时撤回它自己的改动（记为已触发，免得每次检查都重试）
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
      const mark = () => {
        ;(s.fired ??= []).includes(t.id) || s.fired.push(t.id)
        if (t.every === 'day' && t.at) s.firedAt = { ...s.firedAt, [t.id]: lastOccurrence(doc, s, t.at) ?? absMinute(s) }
      }
      const before = structuredClone(s)
      mark()
      try {
        const r = applyEffects(doc, s, t.effects, { trigger: t.id, page: screenOf(doc, s) })
        out.push({ id: t.id, name: t.name, reason: d.reason, changes: r.changes, events: r.events })
      } catch (e) {
        if (!(e instanceof Rejected) && !(e instanceof ScriptError)) throw e
        for (const k of Object.keys(s) as (keyof GameState)[]) delete s[k]
        Object.assign(s, before)
        mark()
        out.push({ id: t.id, name: t.name, reason: d.reason, changes: [], events: [], error: e.message })
      }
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
 * 打开的是界面（对话页、信、没绑地点的旧场景页）就是它；否则是人所在地点的场景。
 * 所在地点没有画面时是 null：显示平台内置的叙述界面（主持人的叙述 + 输入框）
 */
export function screenOf(doc: WorldDoc, s: GameState): string | null {
  const p = s.page ? doc.pages.find((x) => x.id === s.page) : undefined
  if (p && !(p.kind === 'scene' && p.place)) return p.id
  return sceneOf(doc, s)
}

/**
 * 打开一个页面，或走到一个地点。
 * - 属于地点的场景页 = 走到那个地点：和主持人的 move_player 一样要有出口，进入地点的自动脚本照常运行；已经在那里就是收起界面，回到场景
 * - 地点 id：走过去（要有出口），收起界面；那里没有画面就是叙述
 * - null：收起界面，回到所在地点的画面（或叙述）
 */
export function gotoPage(doc: WorldDoc, state: GameState, target: string | null): GameState {
  const move = (s: GameState, to: string, why: string) => (s.players[0] && s.players[0].location !== to ? execute(doc, s, 'move_player', { to, reason: why }).state : s)
  if (target === null) return { ...state, page: undefined }
  const p = doc.pages.find((x) => x.id === target)
  if (!p) {
    const l = doc.locations.find((x) => x.id === target)
    if (!l) throw new Rejected(`没有页面或地点「${target}」`)
    return { ...move(state, l.id, `玩家在画面上走到「${l.name}」`), page: undefined }
  }
  if (p.kind === 'part') throw new Rejected(`「${p.name}」是页面片段，不能单独打开`)
  const s = p.kind === 'scene' && p.place ? move(state, p.place, `玩家在画面上走到「${p.name}」`) : state
  return { ...s, page: target }
}

/** 某个页面该显示的时间线提示 */
export const noticesFor = (doc: WorldDoc, s: GameState, pageId: string) => {
  const page = doc.pages.find((p) => p.id === pageId)
  return (s.timeline ?? []).filter((e) => (e.pages.length ? e.pages.includes(pageId) : page?.kind === 'chat'))
}

/**
 * 主持人还没看到的事件（下一轮对话的上下文要带上），并标记为已看到。
 * 给了消息线（key）：只取要在这条线上交代的（pages 为空、指向这条线、或者只显示在不能说话的页面上 = 每条线都交代），
 * 按线分别标记，别的线那边还会再交代一次（如果事件也要显示在那边）。keyOf：页面 → 消息线（见 threadKey）
 */
export function takeUnseen(s: GameState, key?: string, talk: string[] = [], keyOf: (page: string) => string = (p) => p): TimelineEvent[] {
  if (!key) {
    const out = (s.timeline ?? []).filter((e) => !e.seen && !e.seenOn?.length)
    for (const e of out) e.seen = true
    return out
  }
  const out = (s.timeline ?? []).filter((e) => !e.seen && !(e.seenOn ?? []).includes(key) && (!e.pages.length || e.pages.some((x) => keyOf(x) === key) || !e.pages.some((x) => talk.includes(x))))
  for (const e of out) (e.seenOn ??= []).push(key)
  return out
}

// ---------- 多个对话：每个对话页是一条独立的消息线 ----------

/**
 * 回合属于哪个页面：记在回合的上下文里。page 记成 null 的是叙述界面上的回合；
 * 没记的（开场、旧回合）算开局的对话页，没有对话页就算叙述
 */
export function turnPage(doc: WorldDoc, t: { idx: number; context?: unknown }): string | null {
  const ctx = t.context as { page?: string | null } | null | undefined
  if (ctx?.page) return ctx.page
  if (ctx && 'page' in ctx && ctx.page === null) return null
  return (doc.pages.find((x) => x.start && x.kind === 'chat') ?? doc.pages.find((x) => x.kind === 'chat'))?.id ?? null
}

/** 能说话的页面：对话页（私信、群聊）和属于地点的场景页（面对面） */
export const talkPages = (doc: WorldDoc) => doc.pages.filter((p) => p.kind === 'chat' || (p.kind === 'scene' && !!p.place))

/** 「现场」这条线的名字：叙述界面和所有属于地点的场景页（人在哪儿，故事就在哪儿讲） */
export const HERE = '@here'

/**
 * 一个页面上说的话进哪条消息线：私信、群聊各一条；叙述界面（null）和属于地点的场景页共用「现场」一条：
 * 在基地里和家人说的话，出门以后主持人照样记得。没绑地点的旧场景页不能说话，按自己算
 */
export function threadKey(doc: WorldDoc, page: string | null | undefined): string {
  if (!page) return HERE
  const p = doc.pages.find((x) => x.id === page)
  if (p?.kind === 'scene' && p.place) return HERE
  return page
}

/** 能不能在这个画面上说话：对话页、属于地点的场景页、叙述界面 */
export const canTalkOn = (doc: WorldDoc, page: string | null) => !page || talkPages(doc).some((p) => p.id === page)

/**
 * 作品有不止一条消息线：主持人只回放当前这条的回合。每个对话页一条，「现场」用得到时再算一条：
 * 有属于地点的场景页，或者有效果会收起页面（show null，露出叙述界面）。
 * 只有私信页的老作品（v1 那样）只有一条线
 */
export function hasThreads(doc: WorldDoc): boolean {
  const chats = doc.pages.filter((p) => p.kind === 'chat').length
  const here = doc.pages.some((p) => p.kind === 'scene' && !!p.place) || [...doc.actions, ...doc.triggers].some((x) => x.effects.some((e) => e.do === 'show' && e.page === null))
  return chats + (here ? 1 : 0) > 1
}

/** 一个画面上说话时有谁：对话页、场景页按 participants；叙述界面是玩家所在地点的 NPC */
export function peopleOn(doc: WorldDoc, s: GameState, page: string | null): Npc[] {
  if (page) return participants(doc, s, page)
  const here = s.players[0]?.location
  return here ? worldOf(doc, s).npcs.filter((n) => s.npcs[n.id]?.location === here) : []
}

/** 回合当时有谁在场：记在回合上下文的 with 里；旧回合没记，按回合结束时的状态推算 */
export function turnWith(doc: WorldDoc, t: { idx: number; context?: unknown; state?: unknown }): string[] {
  const ctx = t.context as { with?: string[] } | null | undefined
  if (ctx?.with) return ctx.with
  return t.state ? peopleOn(doc, t.state as GameState, turnPage(doc, t)).map((n) => n.id) : []
}

/** 回放给主持人的历史：当前这条消息线上的回合（作品只有一条线时全部） */
export function threadTurns<T extends { idx: number; context?: unknown }>(doc: WorldDoc, turns: T[], page: string | null): T[] {
  if (!hasThreads(doc)) return turns
  const key = threadKey(doc, page)
  return turns.filter((t) => threadKey(doc, turnPage(doc, t)) === key)
}

/**
 * 在场的人各自在别的消息线上经历过的回合（窗口归窗口，记忆归人）：
 * 同一个 NPC 的私信和当面是一段记忆，私信里约好的事当面她记得；群里有王阿姨时，
 * 阿柚的私信只出现在阿柚那一段里，王阿姨那段没有。作品只有一条线时没有「别处」。
 */
export function witnessedElsewhere<T extends { idx: number; context?: unknown; state?: unknown }>(doc: WorldDoc, turns: T[], page: string | null, state: GameState): { npc: Npc; turns: { turn: T; where: string }[] }[] {
  if (!hasThreads(doc)) return []
  const key = threadKey(doc, page)
  const elsewhere = turns.filter((t) => threadKey(doc, turnPage(doc, t)) !== key).map((t) => ({ turn: t, with: turnWith(doc, t), where: whereSaid(doc, turnPage(doc, t)) }))
  return peopleOn(doc, state, page)
    .map((npc) => ({ npc, turns: elsewhere.filter((x) => x.with.includes(npc.id)).map(({ turn, where }) => ({ turn, where })) }))
    .filter((x) => x.turns.length)
}

/** 别处的回合是在哪说的 */
function whereSaid(doc: WorldDoc, page: string | null): string {
  const p = page ? doc.pages.find((x) => x.id === page) : undefined
  if (p?.kind === 'chat') return p.members.length ? `群聊「${p.name}」` : `私信「${p.name}」`
  const place = p?.place ? doc.locations.find((l) => l.id === p.place)?.name : undefined
  return place ? `当面（${place}）` : '当面'
}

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
