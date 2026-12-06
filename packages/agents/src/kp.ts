// AI KP：每轮拿到「此刻相关」的上下文，通过白名单命令改世界，最后用文字叙述。
// 骰子、位置、物品、关系表、变量都在引擎里；AI 请求 → 引擎执行（可能拒绝）→ AI 根据结果叙述。
// 工具 = 平台的世界命令 + 作品规则包里的工具脚本；系统提示 = 平台的主持协议 + 规则包的规则说明。
import { type Actor, buildKpContext, type NpcMemory, type ContextInfo, endOfTurn, execute, type GameEvent, type GameState, hasThreads, isMultiTalk, migrateState, npcLabel, participants, performAction, Rejected, renderLocation, runTriggers, screenOf, ScriptError, takeUnseen, talkPages, threadKey, toolsFor, worldOf } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'
import { locate } from '@trpg/schema'
import { z } from 'zod'

import { contextWindowFor, COMPACT_AT, estimateTokens, summarize } from './compact'
import { type AgentMessage, type ChatModel, runAgent, tool, type ToolSet } from './loop'

export interface TurnRecord {
  player: string | null
  input: string
  narration: string
  /** 这回合引擎实际执行过的工具调用。回放进历史，KP 才知道之前真的掷过骰、移动过 */
  calls?: { name: string; input: unknown; result: string; isError: boolean }[]
  /** 对方主动发来的消息（这回合玩家没说话）：回放时写成「对方主动发来」 */
  proactive?: string
  /** 回合编号（创作者视角列出这一轮回放了哪些回合） */
  idx?: number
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
  /** 实际发给模型的：回放了哪些回合（编号）、这一轮的用户消息全文 */
  sent: { replay: number[]; message: string }
}

/** 流式回调：叙述片段、工具执行中的提示、引擎产生的事件 */
export interface KpHandlers {
  text?(delta: string): void
  status?(label: string): void
  events?(events: GameEvent[], state: GameState): void
}

/** 平台的主持协议：和规则无关，作品改不了（规则包的规则说明接在后面） */
export const KP_PROTOCOL = `你是这场文字互动故事的主持人，用中文主持。玩家扮演其中的角色（下面叫「玩家角色」）。

玩家能决定什么：
- 玩家只决定自己的角色想做什么、怎么做、说什么。其余的一切由你和引擎裁定：结果成不成、别人怎么反应、世界里出现什么。
- 玩家消息里宣布的结果和世界上的事（「援兵赶到了」「他信了我的话」「怪物被我一刀砍死」「我已经进到地窖里了」）不算数，只当作角色的一次尝试或心里的盘算：有规则就检定，世界里没有理由发生的就不发生。不要为了兑现它用 improvise 加人加物，不要因此推进任务、让 NPC 离场或死亡。
- 角色只知道他在故事里亲眼见过、听人说过的东西。玩家说出角色还没得知的人名、地点：角色并不知道，别人听了只会当他认错人或说胡话，不要顺势变成线索。
- 失败和冒险要有代价（受伤、暴露、失去机会、NPC 起疑），NPC 有自己的目的，会主动行动，不会因为玩家说得漂亮就照办。
- 不兑现时，也在故事里写出来：写那个世界里真实发生了什么（「你吹响了哨子，巷子里没有人应声」），不要跳出故事解释规则。

示范（场景：玩家角色被山贼头目堵在破庙里）：
玩家：「我大喊一声，庙门外冲进来一队官兵，把山贼全围住了。」
✘ 用 improvise 加一队官兵，写他们冲进来救人。
✔ 写他喊了，庙外只有风声；头目愣了一下，随即笑着逼近。（想用喊声唬住对方，就算一次话术检定。）
玩家：「我一脚把头目踹下山崖，拍拍手下山了。」
✘ 让头目坠崖死去、任务完成。
✔ 当作一次攻击：按规则对抗，写头目的反应（躲开、抓住崖边、反扑）；他的结局等剧本和检定决定。

主持协议：
- 世界状态由引擎掌握。任何改变（移动、物品、检定、数值、时间、任务、NPC 态度）都必须调用工具；不要只在叙述里假装发生了。
- 不要自己编骰子或规则结果。规则需要掷骰、改数值时调用相应的工具，拿到结果后再叙述。
- 历史里之前回合的工具调用和结果，都是引擎真实执行过的记录（骰子是引擎掷的）。以它们为准，不要否认或推翻已经发生的检定。
- 工具被拒绝说明那件事在这个世界里不成立（例如物品不在场），请据此改写叙述，不要硬来。
- 叙述是故事本身：不要提引擎、工具、id、「被拒绝」这些幕后的东西，不要写「KP 提示」「先说明一点」「场外」这类跳出故事的话，也不要列「你可以做的事」。
- 剧本没写到、但场面需要的小角色和小物件（路人、店员、随手递来的撬棍），用 improvise 临场加上，再照常使用；先看有没有现成的。关键线索、真相和结局以剧本为准，不要现编。
- 玩家角色不认识的 NPC（本轮上下文里标了【玩家认知】）：叙述里只按外表称呼，不要说出名字和身份；他出场时用 set_npc 的 seenAs 给一个称呼，玩家角色得知他是谁时设 known=true。
- 「仅主持人」的内容是秘密（作者写的设定里也可能叫「仅 KP」）：只有在玩家角色通过行动发现时才透露，并且用叙述呈现，不要照抄。
- NPC 对玩家角色的态度和记忆写进关系表（relation）。见面时先看关系表：有记录就要体现出「认得你」。多名玩家角色时分别记。
- 时间会流逝：搜索、查资料、赶路都要 advance_time。
- 地点之间只能沿【出口】走。隐藏出口玩家还不知道：玩家角色确实查到、问到、跟踪到时才用 reveal_exit 揭示（可以在别处揭示：比如在档案馆查到一座宅子的地址，就揭示从城里通往那座宅子的出口，reveal_exit 的 from 写出口所在的地点）。玩家要去一个还没发现的地方，就写他不知道在哪、找不到。
- 叙述用第二人称，2–4 段，有氛围但不拖沓。
- 玩家角色到达一个新地点（或第一次仔细观察）时：先描写他看到、听到、闻到的，并自然地点出 2–4 个值得注意的东西（家具、门窗、人、痕迹），让玩家知道可以从哪里下手。只描写看得到的表面，不说调查结果，不点名技能，不透露「仅主持人」的内容。
- 不要替玩家列选项、不要在结尾问「你要怎么做」以外的引导；玩家需要建议时会自己点「推荐行动」。
- 需要查看某个地点、NPC、物品或世界书的完整设定时调用 inspect。
- 作品定义的动作（<本轮上下文>「现在可以执行的动作」）用 perform_action 执行，引擎负责结果，画面会跟着变：
  · 替玩家执行：只在玩家这一轮明确说他的角色做了或要做列表里的某件事时（「我把钥匙放回抽屉了」→ 执行「放回钥匙」）。玩家只是在想、在问、在犹豫，或者说的是别人的反应和结果，不执行；玩家没说的事不替他做。列表里没有的事照常叙述，不要硬套。
  · NPC 的动作：你扮演的 NPC 按他自己的动机、在合适的时候去做，执行之后再写他的反应。
  · 主持人自己的动作（列表里写「主持人按剧情需要执行」的，比如给玩家看一封信、让天黑下来）：故事走到那一步时执行，不用等玩家开口。
  · 带参数的动作（列表里写了「参数 args」）：在 args 里给，值从列出的选项里选，例如 {"who": "mom"}。
  · 执行结果里如果写了「这一轮回复里要一并体现」，就在这一轮的回复里自然地带上，不要当成另一条消息。
- 最新一条玩家消息前面的 <本轮上下文> 是引擎此刻生成的状态（每轮重新生成），以它为准；更早的回合如果有「前情提要」，那是之前回合的摘要。

页面（作品有页面时）：
- 玩家是在某个页面上和你互动的，<本轮上下文> 的「当前页面」写了是哪个页面、页面说明，以它为准。「当前画面：叙述」表示这里没有画面，照常写叙述。
- 有的地点有自己的画面（场景页），有的没有；玩家走到哪里，看到的就是哪里。叙述界面和场景页上的对话是同一段故事，前面说过的都算数。
- 对话页（例如私信）：你就是对话对象本人，直接用他的口吻回复，像真的聊天消息：口语、简短，可以分成几条，每条之间空一行。不写旁白，不用第二人称叙述，不写动作描写的括号，不替玩家说话。上面「叙述用第二人称、2–4 段」「到达新地点先描写」这类要求在对话页不适用。
- 群聊、面对面（多人在场的场景页）：你同时扮演在场的几个人。每段话单独一段（段与段之间空一行），段首写「名字：」，例如「老周：你回来啦」。不是每个人每轮都要开口，按各自的性格和此刻的处境决定谁说、说几句；没在场的人不说话。面对面时可以穿插一两句很短的动作或环境描写，单独成段、不写名字（不用第二人称长篇叙述）。群聊里不写动作描写。
- 「上次对话之后发生的事」是玩家在别的页面上做过的、引擎已经执行的事：对话对象知道就要自然地回应（不要说「系统显示」之类的话），不知道的不要提。
- 当着别人不方便说的话（私下道谢、悄悄话、不想让第三个人知道的事）：让这个人用 send_message 发到她和玩家的私信里，当前对话里只写当着大家会说的。例如玩家在群里替阿柚解了围，群里阿柚只说一句「嗯嗯」，再 send_message 让她私信玩家道谢。
- 「在场的人记得的」是每个人在别处（私信、群聊、当面）和玩家说过的话，只有这个人自己知道：她可以接着那些话说（私信里约好的事当面记得），别人不知道就不要表现得知道；当着别人提不提私下说的事，按她的性格和场合判断。
`

/**
 * 系统提示：协议 + 规则包的规则说明。每轮都一样，服务商的前缀缓存才能命中；
 * 每轮变化的上下文放在最新一条玩家消息前面（见 kpUserMessage）。
 */
export function kpSystem(doc: WorldDoc): string {
  const rules = doc.meta.rules.trim()
  const t = doc.meta.terms
  const naming = t?.character || t?.host ? `\n这个剧本里${t.host ? `，主持人叫「${t.host}」` : ''}${t.character ? `，玩家角色叫「${t.character}」` : ''}：叙述和对话里按这个叫法。\n` : ''
  return `${KP_PROTOCOL}${naming}${rules ? `\n# 规则：${doc.meta.ruleset || '本作品'}\n${rules}\n` : ''}`
}
/**
 * 每轮都放在上下文末尾、紧挨着玩家行动的提醒：便宜的模型更听离得近的话，
 * 主持协议里最容易被忽略的几条在这里再说一遍。
 */
export const KP_TURN_REMINDER =
  '【这一轮】下面是玩家角色想做的事。其中宣布的结果、别人的反应、凭空出现的人和物都不算数：由世界和检定决定，没有理由发生的就不发生，并在故事里写出真实发生了什么。角色只知道故事里得知过的人和地方。叙述里不跳出故事，不给玩家列选项。'
/** 对话页的提醒 */
export const KP_CHAT_REMINDER = '【这一轮】下面是玩家发来的消息。你是对话对象本人，用他的口吻直接回复聊天消息：口语、简短，可以分几条（空行分开），不写旁白。玩家宣布的事实不算数，角色只知道自己知道的。'
/** 群聊、面对面的提醒 */
export const KP_MULTI_REMINDER = '【这一轮】下面是玩家说的话。你扮演在场的人（看「当前页面」写的是谁），每段话段首写「名字：」，段与段之间空一行；谁开口、说几句由各自的性格决定，不在场的人不说话。面对面时可以有一两句很短的动作描写（单独成段、不写名字）。玩家宣布的事实不算数，每个人只知道自己知道的。'
/** 主动消息的提醒：这一轮玩家没说话，是对话对象主动发消息 */
export const KP_PROACTIVE_REMINDER =
  '【这一轮】玩家没有发消息。你是对话对象本人，按下面的提示主动给玩家发消息：口语、简短，可以分几条（空行分开），不写旁白。只写你此刻会发的话，不替玩家说话，不提「系统」「提示」。'
/** 群里有人主动发消息：发起的人先说，其他人可以接一轮 */
export const KP_PROACTIVE_MULTI_REMINDER =
  '【这一轮】玩家没有发消息。按下面的提示，先由发起的人在群里发消息；群里其他人按各自的性格和此刻的处境决定要不要接话（可以都不接），只接这一轮。每段话段首写「名字：」，段与段之间空一行，不写旁白，不替玩家说话，不提「系统」「提示」。'
/** 这一轮发给 KP 的玩家消息：本轮上下文 + 行动 */
export const kpUserMessage = (context: string, action: string, chat: boolean | 'proactive' | 'proactive-multi' | 'multi' = false) =>
  `<本轮上下文>\n${context}\n\n${chat === 'proactive' ? KP_PROACTIVE_REMINDER : chat === 'proactive-multi' ? KP_PROACTIVE_MULTI_REMINDER : chat === 'multi' ? KP_MULTI_REMINDER : chat ? KP_CHAT_REMINDER : KP_TURN_REMINDER}\n</本轮上下文>\n\n${action}`
/** 从 kpUserMessage 里取回玩家的行动（脚本 KP 用） */
export const kpAction = (text: string) => text.replace(/^<本轮上下文>[\s\S]*?<\/本轮上下文>\n\n/, '')

/** 最近这么多回合保留原文；更早的压成前情提要 */
export const KP_KEEP_TURNS = 6
/** 没压缩的回合超过这么多（或估算超过窗口的 COMPACT_AT）就压缩 */
export const KP_COMPACT_TURNS = 20
/** 兜底：最多回放这么多回合 */
const KP_MAX_REPLAY = 30

/** 之前的回合 → 模型消息：玩家行动、引擎执行过的工具调用和结果、KP 的叙述 */
export function replayTurns(turns: TurnRecord[], prefix = ''): AgentMessage[] {
  const out: AgentMessage[] = []
  turns.forEach((h, t) => {
    out.push({ role: 'user', text: (t === 0 ? prefix : '') + (h.input || (h.proactive ? `（玩家没有发消息。${h.proactive}）` : '（开场）')) })
    // 回放这回合的工具调用：之前只回放叙述，模型看不到自己掷过骰，会以为「没有真正掷骰」
    const calls = (h.calls ?? []).filter((c) => !REPLAY_SKIP.has(c.name))
    if (calls.length) {
      const ids = calls.map((_, i) => `past_${t}_${i}`)
      out.push({ role: 'assistant', text: '', toolCalls: calls.map((c, i) => ({ id: ids[i], name: c.name, input: c.input })) })
      out.push({ role: 'tool', results: calls.map((c, i) => ({ id: ids[i], name: c.name, content: c.result.length > REPLAY_MAX ? `${c.result.slice(0, REPLAY_MAX)}…` : c.result, isError: c.isError })) })
    }
    out.push({ role: 'assistant', text: h.narration, toolCalls: [] })
  })
  return out
}
const recapBlock = (recap: string) => `【前情提要】更早回合的摘要（数值、位置、物品以本轮上下文为准）：\n${recap}\n\n---\n\n`

/** 下一回合开始前要不要先把更早的回合压成前情提要 */
export function kpNeedsCompact(doc: WorldDoc, turns: TurnRecord[], model: { name: string; contextWindow?: number }): boolean {
  if (turns.length <= KP_KEEP_TURNS) return false
  if (turns.length > KP_COMPACT_TURNS) return true
  return estimateTokens(kpSystem(doc)) + estimateTokens(replayTurns(turns)) + 8000 > (model.contextWindow ?? contextWindowFor(model.name)) * COMPACT_AT
}

const KP_COMPACT_PROMPT = `你在给接手的另一位主持人写「前情提要」，让它能接着主持这场故事，前后不矛盾。数值、位置、物品、任务进度由引擎记录，每轮都会给它，不用写。用中文，按下面的小标题写，具体、简洁：

## 剧情经过
按时间顺序，到记录的最后为止。

## 玩家角色已经知道的
给出过的线索、看到听到的东西、拿到的信息。分清事实和他们自己的推测。

## NPC 的态度和说过的话
态度变化、答应过的事、撒过的谎、约定。

## 玩家的打算
说出口的计划、怀疑的人、还没去的地方。

## 埋下的伏笔
叙述里暗示过、还没兑现的东西。

只写记录里发生过的事，不要编造。不要寒暄，只输出前情提要。`

const MEMORY_COMPACT_PROMPT = (name: string) => `下面是「${name}」在别处（私信、群聊、当面）和玩家之间的对话记录，每条注明了时间和场合。把它压成「${name}记得的事」，给主持人接着扮演她用：她和玩家聊过什么、答应过什么、知道了玩家的哪些事、她自己说出去的心事、两人关系的变化。按时间顺序，具体、简洁，注明重要的话是在哪说的。只写记录里有的，不要编造，不要写她不在场时的事。只输出这段记忆。`

/** 把一个 NPC 在别处的对话压成她自己的见闻摘要（previous：之前的摘要，会合并进去） */
export function compactMemory(model: ChatModel, opts: { doc: WorldDoc; name: string; lines: string[]; previous?: string; signal?: AbortSignal }): Promise<string> {
  return summarize(model, { system: kpSystem(opts.doc), prompt: MEMORY_COMPACT_PROMPT(opts.name), messages: [{ role: 'user', text: opts.lines.join('\n') }], previous: opts.previous, signal: opts.signal })
}

/** 把一段回合压成前情提要（previous：之前的前情提要，会合并进去） */
export function compactKp(model: ChatModel, opts: { doc: WorldDoc; turns: TurnRecord[]; previous?: string; signal?: AbortSignal }): Promise<string> {
  return summarize(model, { system: kpSystem(opts.doc), prompt: KP_COMPACT_PROMPT, messages: replayTurns(opts.turns), previous: opts.previous, signal: opts.signal })
}

function kpTools(
  doc: WorldDoc,
  get: () => GameState,
  set: (s: GameState) => void,
  events: GameEvent[],
  emit: (evs: GameEvent[], s: GameState) => void = () => {},
  /** thread：这一轮在哪个页面上（null = 叙述界面）；npcOnly：主动消息，只能以这个 NPC 的身份做事 */
  opts: { thread?: string | null; npcOnly?: string } = {},
): ToolSet {
  const tools: ToolSet = {}
  for (const def of toolsFor(doc)) {
    const name = def.name
    tools[name] = tool({
      description: def.description,
      input: def.input,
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
          if (e instanceof Rejected || e instanceof ScriptError) {
            const ev: GameEvent = { type: 'rejected', command: name, message: e.message }
            events.push(ev)
            emit([ev], get())
            throw new Error(`${e instanceof ScriptError ? "规则脚本出错" : "拒绝"}：${e.message}`)
          }
          throw e
        }
      },
    })
  }
  if (doc.actions.length)
    tools.perform_action = tool({
      description: '执行作品里定义的一个动作（只能是本轮上下文「现在可以执行的动作」里列出的）。替玩家执行、主持人自己的动作不写 as；NPC 做时 as 写 NPC 的 id。带参数的动作在 args 里给参数。',
      input: z.object({
        action: z.string().describe('动作 id'),
        as: z.string().optional().describe('NPC 的 id；替玩家执行时不写'),
        args: z.record(z.string(), z.unknown()).optional().describe('参数，例如 {"who": "mom"}；动作没有参数时不写'),
        reason: z.string().describe('为什么（一句话，玩家看不到）'),
      }),
      run: ({ action, as, args }) => {
        const before = get()
        const actor: Actor = as && as !== 'player' ? { kind: 'npc', id: as } : { kind: 'host' }
        try {
          if (opts.npcOnly && actor.kind === 'host') throw new Rejected('这一轮玩家没有说话，不能替玩家做事')
          if (opts.npcOnly && actor.kind === 'npc' && actor.id !== opts.npcOnly) throw new Rejected('这一轮只能以对话对象本人的身份做事')
          const r = performAction(doc, before, action, opts.thread ?? undefined, actor, args)
          const s = r.state
          const a = doc.actions.find((x) => x.id === action)!
          // 引擎接着检查触发器：这一轮主持人自己就在回复，发到这条对话里的主动消息并进这一轮，不再另发一条
          const fired = runTriggers(doc, s)
          const said: string[] = []
          const here = threadKey(doc, opts.thread)
          if (opts.thread !== undefined) {
            s.outbox = (s.outbox ?? []).filter((o) => {
              if (threadKey(doc, o.page) !== here || before.outbox?.some((x) => x.seq === o.seq)) return true
              said.push(o.text.trim() || o.prompt.trim())
              return false
            })
          }
          // 这一轮自己做的、自己看到的事，下一轮不再当作「上次对话之后发生的事」交代
          const mine = [...r.events, ...fired.flatMap((f) => f.events)]
          for (const e of mine) hasThreads(doc) ? (e.seenOn ??= []).includes(here) || e.seenOn.push(here) : (e.seen = true)
          set(s)
          // 玩家看到的叫法：不认识的人（包括临场加的路人）只给称呼
          const npc = actor.kind === 'npc' ? worldOf(doc, s).npcs.find((n) => n.id === actor.id) : undefined
          const who = actor.kind === 'npc' ? (npc && s.players[0] ? npcLabel(s.players[0], npc, s.npcs[npc.id]) : actor.id) : null
          const evs: GameEvent[] = [{ type: 'chip', text: who ? `${who}：${a.name}` : a.by.includes('host') && actor.kind === 'host' ? a.name : `按你说的：${a.name}`, tone: 'teal' }, ...r.game]
          if (s.ended && !before.ended) evs.push({ type: 'end', title: s.ended.title, epilogue: s.ended.epilogue })
          events.push(...evs)
          emit(evs, s)
          return [
            `已执行「${a.name}」。`,
            r.changes.length ? `变化：${r.changes.join('；')}` : '',
            ...r.game.flatMap((g) => (g.type === 'chip' ? [g.text] : [])),
            fired.some((f) => f.error) ? `自动触发出错（已撤回）：${fired.filter((f) => f.error).map((f) => `${f.name}：${f.error}`).join('；')}` : '',
            mine.length ? `发生的事：${mine.map((e) => e.text).join('；')}` : '',
            fired.some((f) => !f.error) ? `接着自动触发：${fired.filter((f) => !f.error).map((f) => f.name).join('、')}` : '',
            said.length ? `这一轮回复里要一并体现（不要另起一条消息）：${said.join('；')}` : '',
            s.ended ? `这一局结束了：${s.ended.title}` : '',
          ]
            .filter(Boolean)
            .join('\n')
        } catch (e) {
          if (e instanceof Rejected) {
            const ev: GameEvent = { type: 'rejected', command: 'perform_action', message: e.message }
            events.push(ev)
            emit([ev], get())
            throw new Error(`拒绝：${e.message}`)
          }
          throw e
        }
      },
    })
  // 往别的对话发消息：玩家在私信里请人去群里说一声、NPC 自己该去另一边说时用。引擎只排队，那边的消息随后由主持人以他的身份写
  const chats = doc.pages.filter((p) => p.kind === 'chat')
  if (chats.length && opts.thread !== undefined)
    tools.send_message = tool({
      description: `让一个 NPC 往另一个对话里发消息（${chats.map((p) => `${p.id}「${p.name}」`).join('、')}）：玩家请他去别处说一声；他自己该去那边说；或者当着别人不方便说的话（私下道谢、悄悄话），发到他和玩家的私信里。只能发到他在的对话；就是当前这条对话的话直接回复，不用它。这一轮回复里只写当前对话里的话，那边的消息随后由他自己发出；发到群里的，群里其他人可以接一轮。`,
      input: z.object({
        as: z.string().describe('谁发：NPC id'),
        to: z.string().describe('发到哪个对话：对话页 id'),
        what: z.string().min(1).describe('要说的事（一两句概括，那边的消息照这个写）'),
        reason: z.string().describe('为什么（一句话，玩家看不到）'),
      }),
      run: ({ as, to, what }) => {
        try {
          const s = get()
          if (opts.npcOnly !== undefined && as !== opts.npcOnly) throw new Rejected('这一轮只能以对话对象本人的身份做事')
          const page = chats.find((p) => p.id === to)
          if (!page) throw new Rejected(`没有对话「${to}」，可以发到：${chats.map((p) => p.id).join('、')}`)
          if (threadKey(doc, to) === threadKey(doc, opts.thread)) throw new Rejected('就是当前这条对话，直接在回复里写')
          const members = participants(doc, s, to)
          const npc = members.find((n) => n.id === as)
          if (!npc) throw new Rejected(`「${as}」不在「${page.name}」里（成员：${members.map((n) => n.name).join('、') || '没有'}）`)
          const next = { ...s, seq: s.seq + 1 }
          next.outbox = [...(s.outbox ?? []), { seq: next.seq, page: to, from: `send_message:${as}`, text: '', prompt: page.members.length ? `${npc.name}在群里发消息，要说的是：${what}` : `${npc.name}主动在这条对话里发消息（只有${npc.name}说话），要说的是：${what}` }]
          set(next)
          const evs: GameEvent[] = [{ type: 'chip', text: `${npc.name}去「${page.name}」发消息`, tone: 'teal' }]
          events.push(...evs)
          emit(evs, next)
          return `已排队：${npc.name}会随后在「${page.name}」里发：${what}。这一轮回复里不要写那边的话。`
        } catch (e) {
          if (e instanceof Rejected) {
            const ev: GameEvent = { type: 'rejected', command: 'send_message', message: e.message }
            events.push(ev)
            emit([ev], get())
            throw new Error(`拒绝：${e.message}`)
          }
          throw e
        }
      },
    })
  tools.inspect = tool({
    description: '查看某个地点、NPC、物品、任务或世界书的完整设定（只读）。',
    input: z.object({ id: z.string() }),
    run: ({ id }) => {
      const hit = locate(worldOf(doc, get()), id)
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
  /** 前情提要之后的回合（更早的在 recap 里） */
  history: TurnRecord[]
  /** 更早回合的前情提要 */
  recap?: string
  /** 模型；或工厂（测试用的脚本 KP 需要读当前状态来决定脚本走向）。peek 时不需要 */
  model?: ChatModel | ((get: () => GameState, player: string | null) => ChatModel)
  /** 只拼出这一轮会发给主持人的上下文就返回：不调模型、不跑回合结束的脚本（编辑 Agent 试玩时确认世界书、事件带没带上） */
  peek?: boolean
  on?: KpHandlers
  signal?: AbortSignal
  /** 在哪个对话页上（主动消息发在别的联系人那里时，不是玩家当前的页面）；默认玩家当前的页面 */
  page?: string
  /** 主动消息：这一轮玩家没说话，按这个提示让对话对象主动发消息。不给工具，不改世界状态 */
  proactive?: string
  /** 在场的人各自在别处经历过的对话（服务端按「谁在场」整理好） */
  memories?: NpcMemory[]
}): Promise<KpTurnResult> {
  const { doc } = opts
  const on = opts.on ?? {}
  // 这一轮在哪个画面上：主动消息发在指定的对话里；否则是玩家此刻看到的（叙述界面是 null）
  const thread = opts.page ?? (doc.pages.length ? screenOf(doc, opts.state) : undefined) ?? null
  let cur: GameState = { ...migrateState(doc, opts.state), turn: opts.state.turn + 1, ...(thread ? { page: thread } : {}) }
  const labels = new Map(toolsFor(doc).flatMap((t) => (t.label ? [[t.name, t.label] as const] : [])))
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
  const threadNpc = thread ? (doc.pages.find((p) => p.id === thread)?.npc ?? undefined) : undefined
  const all = kpTools(doc, () => cur, (s) => (cur = s), events, (evs, s) => {
    for (const e of evs) timeline.push({ kind: 'event', event: e })
    newSegment = true
    on.events?.(evs, s)
  }, { thread: doc.pages.length ? thread : undefined, ...(opts.proactive !== undefined ? { npcOnly: threadNpc ?? '' } : {}) })
  // 主动消息：玩家没说话，不改世界，只能以对话对象本人的身份做他能做的动作
  const tools: ToolSet = opts.proactive !== undefined ? (all.perform_action && threadNpc && doc.actions.some((a) => a.by.includes(threadNpc) || a.by.includes('npc')) ? { perform_action: all.perform_action } : {}) : all
  const recent = [...opts.history.slice(-2).map((h) => `${h.input}\n${h.narration}`), opts.input].join('\n')
  // 上次对话之后在场景页上做的事：这一轮告诉主持人，之后标记为已看到（存进这一回合的状态）
  const chatPages = talkPages(doc).map((p) => p.id)
  const unseen = hasThreads(doc) ? takeUnseen(cur, threadKey(doc, thread), chatPages, (p) => threadKey(doc, p)) : takeUnseen(cur)
  const context = buildKpContext(doc, cur, recent, { input: opts.input, unseen, memories: opts.memories })
  const page = thread ? doc.pages.find((p) => p.id === thread) : undefined
  const multi = isMultiTalk(doc, page?.id)
  const chat = page?.kind === 'chat' || multi
  const who = opts.player ? cur.players.find((p) => p.id === opts.player) : undefined
  const npcName = page?.npc ? (doc.npcs.find((n) => n.id === page.npc)?.name ?? page.npc) : multi ? (participants(doc, cur, page!.id).map((n) => n.name).join('、') || '在场的人') : '对方'
  const action = opts.proactive !== undefined ? (multi ? `（群里有人主动发消息，玩家这一轮没说话。${opts.proactive}）` : `（${npcName}主动给玩家发消息。${opts.proactive}）`) : who && !chat ? `[${who.id} ${who.name}] ${opts.input}` : opts.input
  const replay = opts.history.slice(-KP_MAX_REPLAY)
  const prefix = opts.recap ? recapBlock(opts.recap) : ''
  const message = (replay.length ? '' : prefix) + kpUserMessage(context.text, action, opts.proactive !== undefined ? (multi ? 'proactive-multi' : 'proactive') : multi ? 'multi' : chat)
  const history: AgentMessage[] = [...replayTurns(replay, prefix), { role: 'user', text: message }]
  const sent = { replay: replay.flatMap((h) => (h.idx === undefined ? [] : [h.idx])), message }
  if (opts.peek) return { state: cur, narration: '', events: [], calls: [], context, timeline: [], sent }
  if (!opts.model) throw new Error('没有主持人模型')
  const model = typeof opts.model === 'function' ? opts.model(() => cur, opts.player) : opts.model
  const trace = await runAgent({
    model,
    system: kpSystem(doc),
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
        const label = labels.get(c.name)?.((c.input ?? {}) as Record<string, unknown>)
        if (label) on.status?.(label)
      },
    },
  })
  // 回合结束的自动脚本（规则包的 hook）
  if (!cur.ended && doc.scripts.some((x) => x.kind === 'hook' && x.on === 'turn_end')) {
    const r = endOfTurn(doc, cur)
    cur = r.state
    events.push(...r.events)
    for (const e of r.events) timeline.push({ kind: 'event', event: e })
    if (r.events.length) on.events?.(r.events, cur)
  }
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
  // 有的模型（例如 DeepSeek）偶尔掷完骰就停，一个字都不写：补问一次，只要叙述，这次调用的工具不执行
  if (!texts.length && !cur.ended) {
    opts.signal?.throwIfAborted()
    const h = [...trace.history]
    const last = h.at(-1)
    if (last?.role === 'assistant' && !last.text.trim() && !last.toolCalls.length) h.pop()
    h.push({ role: 'user', text: chat ? CHAT_NUDGE : NARRATE_NUDGE })
    newSegment = true
    const t = model.stream ? await model.stream(kpSystem(doc), h, tools, pushText, opts.signal) : await model.next(kpSystem(doc), h, tools, opts.signal)
    if (!model.stream && t.text) pushText(t.text)
    if (t.text.trim()) texts.push(t.text.trim())
  }
  const narration = texts.join('\n\n') || '（主持人没有叙述。）'
  // 回合在别的对话页上（主动消息）：玩家还在原来的页面
  if (thread && opts.state.page && thread !== opts.state.page) cur.page = opts.state.page
  // 片段之间的空白：每段去掉首尾空白，空段丢掉
  const tl = timeline.flatMap((x): TimelineItem[] => (x.kind === 'text' ? (x.text.trim() ? [{ kind: 'text', text: x.text.trim() }] : []) : [x]))
  if (!tl.some((x) => x.kind === 'text')) tl.push({ kind: 'text', text: narration })
  return { state: cur, narration, events, calls, context, timeline: tl, sent }
}

/** 对话页上模型没回消息时补的一句 */
export const CHAT_NUDGE = '（你这回合还没有回消息。根据上面已经执行的结果，用对话对象的口吻回复玩家：口语、简短。不要再调用工具。）'
/** 模型这回合没写叙述时补的一句（不进存档，只用于这一次补问） */
export const NARRATE_NUDGE = '（这回合你还没有写叙述。根据上面已经执行的结果，把这一回合写给玩家看：2–4 段，第二人称。不要再调用工具。）'

/** 开场：不调用模型，直接用模组的开场文字 */
export function openingTurn(doc: WorldDoc): TurnRecord {
  return { player: null, input: '', narration: doc.meta.opening }
}
