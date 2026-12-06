// 通用 agent 循环：模型只会「说话」和「调用工具」，工具由这里统一分发。
// 每个工具的输入都先过 zod 校验；未知工具、非法输入都作为错误结果返回给模型，不会执行。
import { z } from 'zod'

export interface ToolCall {
  id: string
  name: string
  input: unknown
}
/**
 * 原样交给模型看的内容：图片、PDF。和 Claude Code 的 Read 一样，不在中间转成文字——
 * 扫描件、表格、插图都由模型自己看。
 */
export interface Media {
  /** image/png、application/pdf…… */
  mediaType: string
  data: Uint8Array
  name?: string
}
export type AgentMessage =
  | { role: 'user'; text: string; media?: Media[] }
  /** raw：模型原始内容（例如 Anthropic 的 thinking 块），回传时原样带上 */
  | { role: 'assistant'; text: string; toolCalls: ToolCall[]; raw?: unknown }
  | { role: 'tool'; results: ToolResultMsg[] }
export interface ToolResultMsg {
  id: string
  name: string
  content: string
  isError: boolean
  /** 工具读出来的图片 / PDF 页 */
  media?: Media[]
}

/** 模型能直接看什么。决定附件工具给原件还是退回文字 */
export interface ModelCaps {
  images: boolean
  pdf: boolean
  /** 工具结果里能不能直接放图片 / PDF；不能的话，适配层把它们放进紧跟着的一条用户消息 */
  mediaInToolResults: boolean
  /** 服务商自带网页搜索（Anthropic、OpenAI） */
  webSearch?: boolean
}
export const TEXT_ONLY: ModelCaps = { images: false, pdf: false, mediaInToolResults: false }

const MEDIA = Symbol('media')
/** 工具返回「文字 + 原件」时用它包一下 */
export const withMedia = (text: string, media: Media[]) => ({ [MEDIA]: true, text, media })
const isMedia = (x: unknown): x is { text: string; media: Media[] } => typeof x === 'object' && x !== null && MEDIA in x

export interface ModelTurn {
  text: string
  toolCalls: ToolCall[]
  raw?: unknown
  /** 服务商那边已经执行完的工具（例如自带的网页搜索）：只用来在界面上显示，结果已经在 raw 里 */
  serverCalls?: (ToolCall & { content: string; isError: boolean })[]
}

export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  description: string
  input: S
  run: (input: z.infer<S>) => unknown | Promise<unknown>
  /** 交给服务商自带的同名工具执行（例如 web_search）。模型不支持时这个工具不会出现 */
  native?: 'web_search'
  /** 调用成功后这一轮到此结束（例如向作者提问：等作者回答再继续） */
  stop?: boolean
}
export type ToolSet = Record<string, ToolSpec>
export const tool = <S extends z.ZodType>(t: ToolSpec<S>): ToolSpec => t as unknown as ToolSpec

export interface ChatModel {
  readonly name: string
  /** 不写 = 只能看文字 */
  readonly caps?: ModelCaps
  /** 上下文窗口（token）。不写就按模型名估计（compact.ts 的 contextWindowFor） */
  readonly contextWindow?: number
  next(system: string, history: AgentMessage[], tools: ToolSet, signal?: AbortSignal): Promise<ModelTurn>
  /** 可选：边生成边回调文字片段。没有实现时，循环会在一步结束后把整段文字一次性交给 onText */
  stream?(system: string, history: AgentMessage[], tools: ToolSet, onText: (delta: string) => void, signal?: AbortSignal): Promise<ModelTurn>
}

/** 一轮里的流式回调（都可选） */
export interface AgentHandlers {
  /** 每一步开始（文字片段按步分段） */
  step?(): void
  text?(delta: string): void
  /** 某个工具即将执行 */
  toolStart?(call: ToolCall): void
  toolEnd?(call: ToolCall, result: { content: string; isError: boolean; media?: Media[] }): void
}

export interface AgentTrace {
  history: AgentMessage[]
  finalText: string
  /** 这一轮因为调用了 stop 工具而结束：是哪次调用 */
  stoppedBy?: ToolCall
}

export async function runAgent(opts: {
  model: ChatModel
  system: string
  tools: ToolSet
  history: AgentMessage[]
  maxSteps?: number
  on?: AgentHandlers
  signal?: AbortSignal
  /** 工具结果进历史之前可以换成别的文字（大输出留指针，见 compact.ts）；界面上看到的仍是原文 */
  offload?: (call: ToolCall, result: { content: string; isError: boolean }) => string
  /** 每步调用模型前可以整理本轮的历史（太长时把较早的工具结果换成指针，见 compact.ts 的 trimTurn） */
  trim?: (history: AgentMessage[]) => AgentMessage[]
}): Promise<AgentTrace> {
  let history = [...opts.history]
  const max = opts.maxSteps ?? 12
  const on = opts.on ?? {}
  for (let i = 0; i < max; i++) {
    opts.signal?.throwIfAborted()
    on.step?.()
    if (opts.trim) history = opts.trim(history)
    let turn: ModelTurn
    if (opts.model.stream) turn = await opts.model.stream(opts.system, history, opts.tools, (d) => on.text?.(d), opts.signal)
    else {
      turn = await opts.model.next(opts.system, history, opts.tools, opts.signal)
      if (turn.text) on.text?.(turn.text)
    }
    opts.signal?.throwIfAborted()
    for (const c of turn.serverCalls ?? []) {
      on.toolStart?.(c)
      on.toolEnd?.(c, { content: c.content, isError: c.isError })
    }
    history.push({ role: 'assistant', text: turn.text, toolCalls: turn.toolCalls, raw: turn.raw })
    if (!turn.toolCalls.length) return { history, finalText: turn.text }
    const results = []
    let stoppedBy: ToolCall | undefined
    for (const call of turn.toolCalls) {
      opts.signal?.throwIfAborted()
      on.toolStart?.(call)
      const r = await dispatch(opts.tools, call)
      on.toolEnd?.(call, r)
      results.push({ id: call.id, name: call.name, ...r, content: opts.offload ? opts.offload(call, r) : r.content })
      if (!r.isError && Object.hasOwn(opts.tools, call.name) && opts.tools[call.name].stop) stoppedBy ??= call
    }
    history.push({ role: 'tool', results })
    // 同一步里的其他工具照常执行完，再结束这一轮
    if (stoppedBy) return { history, finalText: turn.text, stoppedBy }
  }
  return { history, finalText: '（已达到单轮工具调用上限）' }
}

export async function dispatch(tools: ToolSet, call: ToolCall): Promise<{ content: string; isError: boolean; media?: Media[] }> {
  const spec = Object.hasOwn(tools, call.name) ? tools[call.name] : undefined
  if (!spec) return { content: `未知工具 '${call.name}'。可用工具：${Object.keys(tools).join(', ')}`, isError: true }
  const parsed = spec.input.safeParse(call.input)
  if (!parsed.success) return { content: `参数不合法：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true }
  try {
    const out = await spec.run(parsed.data)
    if (isMedia(out)) return { content: out.text, isError: false, media: out.media }
    return { content: typeof out === 'string' ? out : JSON.stringify(out), isError: false }
  } catch (e) {
    return { content: `工具执行失败：${e instanceof Error ? e.message : String(e)}`, isError: true }
  }
}

/** 最近一次某工具的结果（脚本模型用来「读」工具输出）。 */
export function lastResult(history: AgentMessage[], name: string): { content: string; isError: boolean } | null {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]
    if (m.role === 'tool') {
      const r = m.results.find((x) => x.name === name)
      if (r) return r
    }
  }
  return null
}
export const lastUserText = (h: AgentMessage[]) => [...h].reverse().find((m) => m.role === 'user')?.text ?? ''
/** 最后一条用户消息之后的消息（本轮） */
export function sinceLastUser(h: AgentMessage[]): AgentMessage[] {
  const idx = h.map((m) => m.role).lastIndexOf('user')
  return h.slice(idx + 1)
}
