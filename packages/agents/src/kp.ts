// AI KP（守秘人）。它只能读：快照投影出的 kpView（当前场景 + 当前存档）；只能改：白名单命令。
// 命令在这里逐条交给 runtime.applyCommand 得到结果（模型据此叙述），最终由 step() 权威地重算一遍。
import { applyCommand, Command, kpView } from '@trpg/runtime'
import type { GameEvent, GameState, Snapshot, TurnInput } from '@trpg/runtime'
import { z } from 'zod'

import { runAgent, tool } from './loop'
import type { AgentMessage, AgentTrace, ChatModel, ModelTurn, ToolSet } from './loop'

export const KP_SYSTEM = `你是克苏鲁的呼唤（CoC 7版）的守秘人（KP），用中文主持。
你只能看到当前场景与存档（kp_view），不知道的内容不要编造成「线索」或「地点」。
改变游戏状态只能通过工具：
- move_to_node：调查员前往 kp_view.can_move_to 里的节点（主动节点按其触发条件由你引入）。
- roll_check：技能检定。为了拿某条线索而检定时，带上 clue（难度以模组为准）。
- grant_clue：调查员通过扮演/行动（交谈、贿赂、搜查……）拿到当前场景里的线索；只能靠检定的线索不能直接发。
- san_loss：目睹恐怖事物时的理智检定，例如 success "0"、failure "1d4"。
- end_game：在终局场景，按写好的结局之一结束。
工具被拒绝时，按规则在叙述里自然地处理（例如告诉玩家还不知道怎么去那里）。
最后用 2–5 句第二人称叙述回应玩家，不要透露 gm_text 里玩家还不该知道的真相。`

/** 一轮 KP 的结果：可以原样交给 step() 的输入，以及中间产生的事件（用于核对）。 */
export interface KpTurn {
  input: TurnInput
  previewEvents: GameEvent[]
  trace: AgentTrace
}

export function kpTools(snap: Snapshot, work: { state: GameState }, commands: unknown[], events: GameEvent[]): ToolSet {
  const tools: ToolSet = {}
  for (const opt of Command.options) {
    const { tool: lit, ...shape } = opt.shape as z.ZodRawShape & { tool: z.ZodLiteral<string> }
    const name = lit.value
    const input = z.object(shape)
    tools[name] = tool({
      description: KP_TOOL_DOCS[name],
      input,
      run: (args: z.infer<typeof input>) => {
        const cmd = { tool: name, ...args }
        commands.push(cmd)
        const r = applyCommand(snap, work.state, cmd)
        work.state = r.state
        events.push(...r.events)
        return { events: r.events.map(publicEvent), kp_view_after: kpView(snap, r.state) }
      },
    })
  }
  return tools
}

const KP_TOOL_DOCS: Record<string, string> = {
  move_to_node: '让调查员前往一个节点（必须在 can_move_to 里，或是满足触发条件的主动节点）。',
  roll_check: '进行一次技能检定（d100）。带 clue 时，成功即获得该线索。',
  grant_clue: '发放当前场景里一条不需要检定的线索。',
  san_loss: '理智检定：成功损失 success，失败损失 failure（骰子表达式）。',
  end_game: '在终局场景按某个写好的结局结束游戏（传结局名，例如「阻止仪式」）。',
}

function publicEvent(e: GameEvent) {
  return e.type === 'rejected' ? { type: 'rejected', reason: e.reason } : e
}

export async function runKpTurn(opts: { model: ChatModel; snap: Snapshot; state: GameState; player: string; recent?: string[] }): Promise<KpTurn> {
  const { snap, state, player } = opts
  // 与 step() 相同：命令在「回合数 +1」之后执行
  const work = { state: { ...structuredClone(state), turn: state.turn + 1 } }
  const commands: unknown[] = []
  const events: GameEvent[] = []
  const view = kpView(snap, state)
  const history: AgentMessage[] = [
    {
      role: 'user',
      text: `kp_view:\n${JSON.stringify(view)}\n\n最近的对话：\n${(opts.recent ?? []).join('\n') || '（无）'}\n\n玩家：${player}`,
    },
  ]
  const trace = await runAgent({ model: opts.model, system: KP_SYSTEM, tools: kpTools(snap, work, commands, events), history, maxSteps: 6 })
  return { input: { player, commands, narration: trace.finalText }, previewEvents: events, trace }
}

// ---------------- mock KP：关键词匹配 → 白名单命令 → 模板叙述 ----------------

type View = ReturnType<typeof kpView>
let n = 0
const calls = (...cs: [string, unknown][]): ModelTurn => ({ text: '', toolCalls: cs.map(([name, input]) => ({ id: `kp-${++n}`, name, input })) })

function commonLen(a: string, b: string): number {
  let best = 0
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j <= a.length; j++) if (j - i > best && b.includes(a.slice(i, j))) best = j - i
  return best
}

export function mockKpCommands(view: View, text: string): [string, unknown][] {
  const out: [string, unknown][] = []
  if (view.status !== 'playing') return out
  // 结局
  for (const e of view.scene.endings) {
    const label = e.split(/[：:]/)[0].trim()
    if (label && (text.includes(label) || commonLen(label, text) >= 4)) return [['end_game', { ending: label }]]
  }
  // 移动：选与玩家输入重合最长的目的地
  const move = (): [string, unknown] | null => {
    // 先比重合长度；一样长时比标题被匹配的比例（「前往灯塔」：灯塔 2/2 胜过 灯塔看守老乔 2/6）
    let best: string | null = null
    let score = 0
    for (const d of view.can_move_to) {
      const l = commonLen(d.title, text)
      if (l < 2) continue
      const sc = l + l / d.title.length
      if (sc > score) {
        score = sc
        best = d.id
      }
    }
    return best ? ['move_to_node', { node: best }] : null
  }
  if (/去|前往|找|离开|进|走|到|赶|上|回/.test(text)) {
    const m = move()
    if (m) return [m]
  }
  // 技能检定
  const unobtained = view.clues_here.filter((c) => !c.obtained)
  for (const skill of Object.keys(view.investigator.skills)) {
    if (!text.includes(skill)) continue
    const clue = unobtained.find((c) => c.methods.some((m) => m.startsWith(skill)) && !view.failed_checks.includes(`${c.id}:${skill}`))
    out.push(['roll_check', clue ? { skill, clue: clue.id } : { skill }])
    return out
  }
  // 扮演方式：贿赂 / 询问 / 交谈 / 搜身……
  const talky = /问|聊|谈|打听|说/.test(text)
  for (const c of unobtained) {
    if (c.gated) continue
    const hit = c.methods.some((m) => text.includes(m) || commonLen(m, text) >= 2 || (talky && /交谈|询问|说服|话术/.test(m)))
    const look = c.methods.length === 0 && /看|观察|调查|搜|四处/.test(text)
    if (hit || look) out.push(['grant_clue', { clue: c.id }])
  }
  if (!out.length) {
    const m = move()
    if (m) out.push(m)
  }
  return out
}

function narrate(events: GameEvent[], view: View): string {
  const lines: string[] = []
  for (const e of events) {
    if (e.type === 'move') lines.push(`你们来到「${e.title}」。四下打量，空气里有一股咸腥的潮气。`)
    else if (e.type === 'clue') lines.push(`「${e.title}」——这条线索也许会把你们带往别处。`)
    else if (e.type === 'roll') lines.push(`${e.skill}检定：${e.roll} / ${e.target}，${e.success ? '成功' : '失败'}。${e.success ? '' : '这条路暂时走不通，也许可以换个办法。'}`)
    else if (e.type === 'san') lines.push(`理智检定 ${e.roll}：失去 ${e.loss} 点理智（${e.before} → ${e.after}）。`)
    else if (e.type === 'ended') lines.push(`故事结束：${e.ending}`)
    else if (e.type === 'rejected') lines.push(`（KP 的操作被规则拒绝：${e.reason}）`)
  }
  if (!lines.length) {
    const dests = view.can_move_to.filter((d) => !view.proactive.some((p) => p.id === d.id)).map((d) => d.title)
    lines.push(`雾气在窗外翻涌，你们还在「${view.scene.title}」。${dests.length ? `你们可以前往：${dests.join('、')}。` : ''}`)
  }
  return lines.join('\n\n')
}

export class MockKpModel implements ChatModel {
  readonly name = 'mock-kp'
  async next(_system: string, history: AgentMessage[]): Promise<ModelTurn> {
    const first = history[0]
    const text = first.role === 'user' ? first.text : ''
    const view = JSON.parse(text.slice(text.indexOf('\n') + 1, text.indexOf('\n\n最近的对话'))) as View
    const player = text.slice(text.lastIndexOf('玩家：') + 3)
    const toolMsgs = history.filter((m) => m.role === 'tool')
    if (!toolMsgs.length) {
      const cmds = mockKpCommands(view, player)
      // 走进终局：目睹仪式要过理智检定
      const mv = cmds.find(([t]) => t === 'move_to_node')
      if (mv) {
        const target = (mv[1] as { node: string }).node
        if (/灯塔|仪式|lighthouse|ritual/.test(target) || view.proactive.some((p) => p.id === target)) cmds.push(['san_loss', { success: '0', failure: '1d4', reason: '目睹不可名状之物的痕迹' }])
      }
      if (cmds.length) return calls(...cmds)
      return { text: narrate([], view), toolCalls: [] }
    }
    const events: GameEvent[] = []
    let after = view
    for (const m of toolMsgs)
      if (m.role === 'tool')
        for (const r of m.results) {
          try {
            const body = JSON.parse(r.content) as { events: GameEvent[]; kp_view_after: View }
            events.push(...body.events)
            after = body.kp_view_after
          } catch {
            events.push({ type: 'rejected', turn: 0, command: null, reason: r.content })
          }
        }
    const tail = after.scene.finale && after.status === 'playing' ? `\n\n结局可以是：${after.scene.endings.map((e) => e.split(/[：:]/)[0]).join(' / ')}。` : ''
    return { text: narrate(events, after) + tail, toolCalls: [] }
  }
}
