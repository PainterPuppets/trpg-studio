// 真实模型：通过 Vercel AI SDK 调用任意服务商。工具循环仍由 loop.ts 掌控（每次只走一步，工具由我们执行），
// 这里只负责「中立消息格式 ↔ AI SDK ModelMessage」的转换。
import { generateText, type LanguageModel, type ModelMessage, streamText, tool as aiTool } from 'ai'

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
    private opts: { providerOptions?: Record<string, Record<string, unknown>>; maxOutputTokens?: number; caps?: ModelCaps } = {},
  ) {}
  get caps() {
    return this.opts.caps ?? TEXT_ONLY
  }

  private toolDefs(tools: ToolSet) {
    // 不给 execute：模型的工具调用原样返回，由 loop.ts 校验并执行。
    // strict: false —— 命令里有可选字段和 record，OpenAI 严格模式不支持；输入由引擎的 zod 再校验一遍
    return Object.fromEntries(Object.entries(tools).map(([name, spec]) => [name, aiTool({ description: spec.description, inputSchema: spec.input, strict: false })]))
  }

  async next(system: string, history: AgentMessage[], tools: ToolSet, signal?: AbortSignal): Promise<ModelTurn> {
    const res = await generateText({
      model: this.model,
      instructions: system,
      messages: toMessages(history, this.caps),
      tools: this.toolDefs(tools),
      maxOutputTokens: this.opts.maxOutputTokens,
      maxRetries: 1,
      abortSignal: signal,
      providerOptions: this.opts.providerOptions as never,
    })
    if (res.finishReason === 'content-filter') return { text: '（模型拒绝了这个请求）', toolCalls: [] }
    const toolCalls = res.toolCalls.map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input }))
    truncated(res.finishReason, toolCalls.length, this.opts.maxOutputTokens)
    const raw = res.responseMessages.find((m) => m.role === 'assistant')
    return { text: res.text, toolCalls, raw }
  }

  /** 流式：文字片段边到边回调；工具调用等这一步结束后一起返回（由 loop.ts 执行） */
  async stream(system: string, history: AgentMessage[], tools: ToolSet, onText: (delta: string) => void, signal?: AbortSignal): Promise<ModelTurn> {
    let failure: unknown = null
    const res = streamText({
      model: this.model,
      instructions: system,
      messages: toMessages(history, this.caps),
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
    const toolCalls = (await res.toolCalls).map((c) => ({ id: c.toolCallId, name: c.toolName, input: c.input }))
    truncated(await res.finishReason, toolCalls.length, this.opts.maxOutputTokens)
    const raw = (await res.responseMessages).find((m) => m.role === 'assistant')
    return { text: await res.text, toolCalls, raw }
  }
}

/** 输出被长度上限截断、又没有完整的工具调用：半截的工具调用会被丢掉，不报错的话用户只会看到「没有回复」 */
function truncated(reason: string, calls: number, max?: number) {
  if (reason === 'length' && calls === 0) throw new Error(`输出超过长度上限${max ? `（${max} tokens）` : ''}被截断，工具调用没有生成完。可以把要求拆小一点再试`)
}
