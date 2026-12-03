// AI KP：每轮拿到「此刻相关」的上下文，通过白名单命令改世界，最后用文字叙述。
// 骰子、位置、物品、关系表都在引擎里；AI 请求 → 引擎执行（可能拒绝）→ AI 根据结果叙述。
import { buildKpContext, COMMANDS, renderLocation, type CommandName, type ContextInfo, execute, type GameEvent, type GameState, Rejected } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'
import { locate } from '@trpg/schema'
import { z } from 'zod'

import { type AgentMessage, type ChatModel, runAgent, tool, type ToolSet } from './loop'

export interface TurnRecord {
  player: string | null
  input: string
  narration: string
  /** 这回合引擎实际执行过的工具调用。回放进历史，KP 才知道之前真的掷过骰、移动过 */
  calls?: { name: string; input: unknown; result: string; isError: boolean }[]
}
/** 只读的查看不回放（结果可能已经过时，也占地方） */
const REPLAY_SKIP = new Set(['inspect'])
const REPLAY_MAX = 300

/** 一回合里按发生顺序排列的叙述片段和事件（服务端据此生成玩家看到的消息分片） */
export type TimelineItem = { kind: 'text'; text: string } | { kind: 'event'; event: GameEvent }

export interface KpTurnResult {
  state: GameState
  narration: string
  events: GameEvent[]
  calls: { name: string; input: unknown; result: string; isError: boolean }[]
  context: ContextInfo
  timeline: TimelineItem[]
}

/** 流式回调：叙述片段、工具执行中的提示、引擎产生的事件 */
export interface KpHandlers {
  text?(delta: string): void
  status?(label: string): void
  events?(events: GameEvent[], state: GameState): void
}

const STATUS: Partial<Record<string, (i: Record<string, unknown>) => string>> = {
  reveal_exit: () => '发现了什么',
  roll_check: (i) => `检定 · ${String(i.skill ?? '')}`,
  opposed_check: (i) => `对抗 · ${String(i.skill ?? '')}`,
  sanity_check: () => '理智检定',
  damage: () => '结算伤害',
  move_player: () => '移动中',
  advance_time: () => '时间流逝',
}

const SYSTEM = `你是《克苏鲁的呼唤》的守秘人（KP），用中文主持一场文字跑团。

规则：
- 世界状态由引擎掌握。任何改变（移动、物品、检定、理智、伤害、时间、任务、NPC 态度）都必须调用工具；不要只在叙述里假装发生了。
- 不要自己编骰子结果。需要检定时调用 roll_check / opposed_check / sanity_check，拿到结果后再叙述。
- 历史里之前回合的工具调用和结果，都是引擎真实执行过的记录（骰子是引擎掷的）。以它们为准，不要否认或推翻已经发生的检定。
- 工具被拒绝说明那件事在这个世界里不成立（例如物品不在场），请据此改写叙述，不要硬来。
- 「仅 KP」的内容是秘密：只有在调查员通过行动发现时才透露，并且用叙述呈现，不要照抄。
- NPC 对调查员的态度和记忆写进关系表（relation）。见面时先看关系表：有记录就要体现出「认得你」。多名调查员时分别记。
- 时间会流逝：搜索、查资料、赶路都要 advance_time。
- 叙述用第二人称，2–4 段，有氛围但不拖沓。
- 调查员到达一个新地点（或第一次仔细观察）时：先描写他看到、听到、闻到的，并自然地点出 2–4 个值得注意的东西（家具、门窗、人、痕迹），让玩家知道可以从哪里下手。只描写看得到的表面，不说调查结果，不点名技能，不透露「仅 KP」的内容。
- 不要替玩家列选项、不要在结尾问「你要怎么做」以外的引导；玩家需要建议时会自己点「推荐行动」。
- 需要查看某个地点、NPC、物品或世界书的完整设定时调用 inspect。

以下是本轮的上下文（每轮重新生成）：
`

function kpTools(doc: WorldDoc, get: () => GameState, set: (s: GameState) => void, events: GameEvent[], emit: (evs: GameEvent[], s: GameState) => void = () => {}): ToolSet {
  const tools: ToolSet = {}
  for (const name of Object.keys(COMMANDS) as CommandName[]) {
    tools[name] = tool({
      description: COMMANDS[name].description,
      input: COMMANDS[name].input as z.ZodType,
      run: (input) => {
        try {
          const r = execute(doc, get(), name, input)
          set(r.state)
          events.push(...r.events)
          emit(r.events, r.state)
          // 移动后把新场景（含在场 NPC 与关系表）交给 AI，不然它看不到刚到的地方
          if (name === 'move_player') {
            const mv = r.events.find((e) => e.type === 'move')
            if (mv && mv.type === 'move' && mv.to) return `${r.result}\n${renderLocation(doc, r.state, mv.to).join('\n')}`
          }
          return r.result
        } catch (e) {
          if (e instanceof Rejected) {
            const ev: GameEvent = { type: 'rejected', command: name, message: e.message }
            events.push(ev)
            emit([ev], get())
            throw new Error(`拒绝：${e.message}`)
          }
          throw e
        }
      },
    })
  }
  tools.inspect = tool({
    description: '查看某个地点、NPC、物品、任务或世界书的完整设定（只读）。',
    input: z.object({ id: z.string() }),
    run: ({ id }) => {
      const hit = locate(doc, id)
      if (!hit) throw new Error(`没有 id 为「${id}」的设定`)
      const st = get()
      const extra = hit.kind === 'npcs' ? { 当前: st.npcs[id], 关系表: st.relations.filter((r) => r.npc === id) } : hit.kind === 'items' ? { 当前位置: st.items[id] } : {}
      return { ...hit.entity, ...extra }
    },
  })
  return tools
}

export async function runKpTurn(opts: {
  doc: WorldDoc
  state: GameState
  player: string | null
  input: string
  history: TurnRecord[]
  /** 模型；或工厂（测试用的脚本 KP 需要读当前状态来决定脚本走向） */
  model: ChatModel | ((get: () => GameState, player: string | null) => ChatModel)
  on?: KpHandlers
  signal?: AbortSignal
}): Promise<KpTurnResult> {
  const { doc } = opts
  const on = opts.on ?? {}
  let cur: GameState = { ...structuredClone(opts.state), turn: opts.state.turn + 1 }
  const events: GameEvent[] = []
  const timeline: TimelineItem[] = []
  let newSegment = true
  const pushText = (d: string) => {
    const last = timeline.at(-1)
    if (!newSegment && last?.kind === 'text') last.text += d
    else timeline.push({ kind: 'text', text: d })
    newSegment = false
    on.text?.(d)
  }
  const tools = kpTools(doc, () => cur, (s) => (cur = s), events, (evs, s) => {
    for (const e of evs) timeline.push({ kind: 'event', event: e })
    newSegment = true
    on.events?.(evs, s)
  })
  const recent = [...opts.history.slice(-2).map((h) => `${h.input}\n${h.narration}`), opts.input].join('\n')
  const context = buildKpContext(doc, cur, recent)
  const who = opts.player ? cur.players.find((p) => p.id === opts.player) : undefined
  const history: AgentMessage[] = []
  opts.history.slice(-8).forEach((h, t) => {
    history.push({ role: 'user', text: h.input || '（开场）' })
    // 回放这回合的工具调用：之前只回放叙述，模型看不到自己掷过骰，会以为「没有真正掷骰」
    const calls = (h.calls ?? []).filter((c) => !REPLAY_SKIP.has(c.name))
    if (calls.length) {
      const ids = calls.map((_, i) => `past_${t}_${i}`)
      history.push({ role: 'assistant', text: '', toolCalls: calls.map((c, i) => ({ id: ids[i], name: c.name, input: c.input })) })
      history.push({ role: 'tool', results: calls.map((c, i) => ({ id: ids[i], name: c.name, content: c.result.length > REPLAY_MAX ? `${c.result.slice(0, REPLAY_MAX)}…` : c.result, isError: c.isError })) })
    }
    history.push({ role: 'assistant', text: h.narration, toolCalls: [] })
  })
  history.push({ role: 'user', text: who ? `[${who.id} ${who.name}] ${opts.input}` : opts.input })
  const model = typeof opts.model === 'function' ? opts.model(() => cur, opts.player) : opts.model
  const trace = await runAgent({
    model,
    system: SYSTEM + context.text,
    tools,
    history,
    maxSteps: 10,
    signal: opts.signal,
    on: {
      step: () => {
        newSegment = true
      },
      text: pushText,
      toolStart: (c) => {
        const label = STATUS[c.name]?.((c.input ?? {}) as Record<string, unknown>)
        if (label) on.status?.(label)
      },
    },
  })
  const calls: KpTurnResult['calls'] = []
  for (const m of trace.history.slice(history.length)) {
    if (m.role === 'assistant') for (const c of m.toolCalls) calls.push({ name: c.name, input: c.input, result: '', isError: false })
    if (m.role === 'tool')
      for (const r of m.results) {
        const c = calls.find((x) => x.result === '' && x.name === r.name)
        if (c) Object.assign(c, { result: r.content, isError: r.isError })
      }
  }
  // 真实模型常常一边叙述一边调用工具，最后一条消息可能是空的：把本轮所有叙述拼起来
  const texts = trace.history
    .slice(history.length)
    .flatMap((m) => (m.role === 'assistant' && m.text.trim() ? [m.text.trim()] : []))
  const narration = texts.join('\n\n') || '（KP 没有叙述。）'
  // 片段之间的空白：每段去掉首尾空白，空段丢掉
  const tl = timeline.flatMap((x): TimelineItem[] => (x.kind === 'text' ? (x.text.trim() ? [{ kind: 'text', text: x.text.trim() }] : []) : [x]))
  if (!tl.some((x) => x.kind === 'text')) tl.push({ kind: 'text', text: narration })
  return { state: cur, narration, events, calls, context, timeline: tl }
}

/** 开场：不调用模型，直接用模组的开场文字 */
export function openingTurn(doc: WorldDoc): TurnRecord {
  return { player: null, input: '', narration: doc.meta.opening }
}
