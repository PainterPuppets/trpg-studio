// 真实模型：通过 Vercel AI SDK 调用任意服务商。工具循环仍由 loop.ts 掌控（每次只走一步，工具由我们执行），
// 这里只负责「中立消息格式 ↔ AI SDK ModelMessage」的转换。
import { generateText, type LanguageModel, type ModelMessage, streamText, type Tool, tool as aiTool } from 'ai'

import { type AgentMessage, type ChatModel, type Media, type ModelCaps, type ModelTurn, TEXT_ONLY, type ToolSet } from './loop'

/** 图片用 image 片段，其余（PDF）用 file 片段 */
const mediaPart = (m: Media) =>
  m.mediaType.startsWith('image/') ? { type: 'image' as const, image: m.data, mediaType: m.mediaType } : { type: 'file' as const, data: m.data, mediaType: m.mediaType, filename: m.name }

export function toMessages(history: AgentMessage[], caps: ModelCaps = TEXT_ONLY): ModelMessage[] {
  const out: ModelMessage[] = []
  for (const m of history) {
    if (m.role === 'user') out.push(m.media?.length ? { role: 'user', content: [{ type: 'text', text: m.text }, ...m.media.map(mediaPart)] } : { role: 'user', content: m.text })
    else if (m.role === 'assistant') {
      // raw：模型原样返回的 assistant 消息（含 reasoning 等），回传时不改写
      if (m.raw) out.push(m.raw as ModelMessage)
      else
        out.push({
          role: 'assistant',
          content: [
            ...(m.text ? [{ type: 'text' as const, text: m.text }] : []),
            ...m.toolCalls.map((c) => ({ type: 'tool-call' as const, toolCallId: c.id, toolName: c.name, input: c.input })),
          ],
        })
    } else {
      // 工具读出来的图片 / PDF：能放进工具结果就放（Anthropic），不能就放进紧跟着的一条用户消息（各家都认）
      const inline = caps.mediaInToolResults
      out.push({
        role: 'tool',
        content: m.results.map((r) => ({
          type: 'tool-result' as const,
          toolCallId: r.id,
          toolName: r.name,
          output: r.isError
            ? { type: 'error-text' as const, value: r.content }
            : inline && r.media?.length
              ? { type: 'content' as const, value: [{ type: 'text' as const, text: r.content }, ...r.media.map((x) => ({ type: 'file' as const, data: { type: 'data' as const, data: x.data }, mediaType: x.mediaType, filename: x.name }))] }
              : { type: 'text' as const, value: r.media?.length ? `${r.content}\n（内容见下一条消息）` : r.content },
        })),
      })
      const carried = inline ? [] : m.results.flatMap((r) => (r.isError ? [] : (r.media ?? [])))
      if (carried.length) out.push({ role: 'user', content: [{ type: 'text', text: '（上面工具读取的内容）' }, ...carried.map(mediaPart)] })
    }
  }
  return out
}

export class AiSdkModel implements ChatModel {
  constructor(
    private model: LanguageModel,
    readonly name: string,
    private opts: { providerOptions?: Record<string, Record<string, unknown>>; maxOutputTokens?: number; caps?: ModelCaps; native?: { web_search?: () => Tool }; contextWindow?: number; cache?: boolean } = {},
  ) {}
  get caps() {
    return this.opts.caps ?? TEXT_ONLY
  }
  get contextWindow() {
    return this.opts.contextWindow
  }
  /** Anthropic 要显式打缓存断点：打在最后一条消息上，下一步 / 下一轮请求的前缀就能命中 */
  private messages(history: AgentMessage[]): ModelMessage[] {
    const out = toMessages(history, this.caps)
    const last = out.at(-1)
    if (this.opts.cache && last) out[out.length - 1] = { ...last, providerOptions: { ...last.providerOptions, anthropic: { cacheControl: { type: 'ephemeral' } } } } as ModelMessage
    return out
  }

  private toolDefs(tools: ToolSet) {
    // 不给 execute：模型的工具调用原样返回，由 loop.ts 校验并执行。
    // strict: false —— 命令里有可选字段和 record，OpenAI 严格模式不支持；输入由引擎的 zod 再校验一遍
    // native：服务商自带的工具（例如网页搜索），由服务商执行，不经过我们的 loop
    return Object.fromEntries(
      Object.entries(tools).flatMap(([name, spec]) => {
        if (spec.native) {
          const make = this.opts.native?.[spec.native]
          return make ? [[name, make()]] : []
        }
        return [[name, aiTool({ description: spec.description, inputSchema: spec.input, strict: false })]]
      }),
    )
  }

  async next(system: string, history: AgentMessage[], tools: ToolSet, signal?: AbortSignal): Promise<ModelTurn> {
    const res = await generateText({
      model: this.model,
      instructions: system,
      messages: this.messages(history),
      tools: this.toolDefs(tools),
      maxOutputTokens: this.opts.maxOutputTokens,
      maxRetries: 1,
      abortSignal: signal,
      providerOptions: this.opts.providerOptions as never,
    })
    if (res.finishReason === 'content-filter') return { text: '（模型拒绝了这个请求）', toolCalls: [] }
    const toolCalls = res.toolCalls.filter((c) => !c.providerExecuted).map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input }))
    truncated(res.finishReason, toolCalls.length, this.opts.maxOutputTokens)
    const raw = res.responseMessages.find((m) => m.role === 'assistant')
    return { text: res.text, toolCalls, raw, serverCalls: serverCalls(res.content) }
  }

  /** 流式：文字片段边到边回调；工具调用等这一步结束后一起返回（由 loop.ts 执行） */
  async stream(system: string, history: AgentMessage[], tools: ToolSet, onText: (delta: string) => void, signal?: AbortSignal): Promise<ModelTurn> {
    let failure: unknown = null
    const res = streamText({
      model: this.model,
      instructions: system,
      messages: this.messages(history),
      tools: this.toolDefs(tools),
      maxOutputTokens: this.opts.maxOutputTokens,
      maxRetries: 1,
      abortSignal: signal,
      providerOptions: this.opts.providerOptions as never,
      onError: ({ error }) => {
        failure = error
      },
    })
    for await (const part of res.stream) {
      if (part.type === 'text-delta' && part.text) onText(part.text)
      else if (part.type === 'error') failure = part.error
    }
    if (failure) throw failure instanceof Error ? failure : new Error(String(failure))
    signal?.throwIfAborted()
    if ((await res.finishReason) === 'content-filter') return { text: '（模型拒绝了这个请求）', toolCalls: [] }
    const toolCalls = (await res.toolCalls).filter((c) => !c.providerExecuted).map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input }))
    truncated(await res.finishReason, toolCalls.length, this.opts.maxOutputTokens)
    const raw = (await res.responseMessages).find((m) => m.role === 'assistant')
    return { text: await res.text, toolCalls, raw, serverCalls: serverCalls(await res.content) }
  }
}

/** 服务商执行的工具（网页搜索）：调用和结果配对，结果压成一行摘要给界面显示 */
function serverCalls(content: readonly { type: string }[]): ModelTurn['serverCalls'] {
  const parts = content as unknown as { type: string; providerExecuted?: boolean; toolCallId: string; toolName: string; input?: unknown; output?: unknown; error?: unknown }[]
  const calls = parts.filter((p) => p.type === 'tool-call' && p.providerExecuted)
  if (!calls.length) return undefined
  return calls.map((c) => {
    const r = parts.find((p) => (p.type === 'tool-result' || p.type === 'tool-error') && p.toolCallId === c.toolCallId)
    const isError = !r || r.type === 'tool-error'
    return { id: c.toolCallId, name: c.toolName, input: c.input, isError, content: isError ? (r ? String(r.error) : '服务商没有返回这次调用的结果') : summarizeServerResult(r.output) }
  })
}
function summarizeServerResult(out: unknown): string {
  // 搜索结果通常是 [{ url, title, … }]
  const list = Array.isArray(out) ? out : Array.isArray((out as { sources?: unknown })?.sources) ? (out as { sources: unknown[] }).sources : null
  if (list) {
    const rows = list.slice(0, 8).map((x) => {
      const o = x as { title?: string; url?: string }
      return `${o.title ?? ''} ${o.url ?? ''}`.trim()
    })
    return `${list.length} 条结果\n${rows.join('\n')}`
  }
  const s = typeof out === 'string' ? out : JSON.stringify(out)
  return s.length > 500 ? `${s.slice(0, 500)}…` : s
}

/** 输出被长度上限截断、又没有完整的工具调用：半截的工具调用会被丢掉，不报错的话用户只会看到「没有回复」 */
function truncated(reason: string, calls: number, max?: number) {
  if (reason === 'length' && calls === 0) throw new Error(`输出超过长度上限${max ? `（${max} tokens）` : ''}被截断，工具调用没有生成完。可以把要求拆小一点再试`)
}
