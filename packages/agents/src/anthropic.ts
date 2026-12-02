// 真实模型：Anthropic Messages API（手写工具循环在 loop.ts，这里只负责一次请求 ↔ 中立消息格式的转换）。
import Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'

import type { AgentMessage, ChatModel, ModelTurn, ToolSet } from './loop'

export const DEFAULT_MODEL = 'claude-opus-5-5'

function toolDefs(tools: ToolSet): Anthropic.Beta.BetaTool[] {
  return Object.entries(tools).map(([name, spec]) => {
    const { $schema: _drop, ...schema } = z.toJSONSchema(spec.input, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>
    return { name, description: spec.description, input_schema: { type: 'object', ...schema } as Anthropic.Beta.BetaTool.InputSchema }
  })
}

function toMessages(history: AgentMessage[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = []
  for (const m of history) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text })
    else if (m.role === 'assistant') {
      // 原样回传模型内容（含 thinking 块），不重写历史
      if (m.raw) out.push({ role: 'assistant', content: m.raw as Anthropic.Beta.BetaContentBlockParam[] })
      else {
        const content: Anthropic.Beta.BetaContentBlockParam[] = []
        if (m.text) content.push({ type: 'text', text: m.text })
        for (const c of m.toolCalls) content.push({ type: 'tool_use', id: c.id, name: c.name, input: c.input })
        out.push({ role: 'assistant', content })
      }
    } else {
      out.push({ role: 'user', content: m.results.map((r) => ({ type: 'tool_result' as const, tool_use_id: r.id, content: r.content, is_error: r.isError })) })
    }
  }
  return out
}

export class AnthropicModel implements ChatModel {
  readonly name: string
  private client: Anthropic
  constructor(model = process.env.TRPG_MODEL || DEFAULT_MODEL) {
    this.name = model
    this.client = new Anthropic()
  }
  async next(system: string, history: AgentMessage[], tools: ToolSet): Promise<ModelTurn> {
    const res = await this.client.beta.messages.create({
      model: this.name,
      max_tokens: 16000,
      system,
      tools: toolDefs(tools),
      messages: toMessages(history),
      output_config: { effort: 'medium' },
      // 安全分类器拒绝时，由服务端自动换模型重试
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
    } as Anthropic.Beta.MessageCreateParamsNonStreaming)
    if (res.stop_reason === 'refusal') return { text: '（模型拒绝了这个请求）', toolCalls: [] }
    const text = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n')
    const toolCalls = res.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, input: b.input }] : []))
    return { text, toolCalls, raw: res.content }
  }
}

export function hasAnthropicKey(): boolean {
  return Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN)
}
