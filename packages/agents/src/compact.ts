// 上下文压缩：参考 Claude Code 和 Codex 的做法，不让模型逐条决定留哪条，而是
// 1. 大的工具输出在写入时就挪出去（存起来，上下文里只留开头结尾和一个 ref，需要时按行读回）；
// 2. 快满时让模型写一份「交接摘要」，旧的过程（工具调用、助手的中间回复）整体换成摘要；
// 3. 用户说过的话保留原文（从新到旧，有预算），最新的状态由程序每轮重新附上。
// 完整记录始终留在数据库里，压缩只改变模型看到的视图。
import type { AgentMessage, ChatModel, ToolCall, ToolResultMsg } from './loop'

/** 粗略估算 token：中日韩字符约 1 字 1 token，其余约 3.5 字符 1 token；图片 / PDF 按 1500 算 */
export function estimateTokens(x: string | AgentMessage[]): number {
  if (typeof x === 'string') {
    const cjk = x.match(/[　-鿿가-힯＀-￯]/g)?.length ?? 0
    return Math.ceil(cjk + (x.length - cjk) / 3.5)
  }
  let n = 0
  for (const m of x) {
    if (m.role === 'user') n += estimateTokens(m.text) + (m.media?.length ?? 0) * 1500
    else if (m.role === 'assistant') n += estimateTokens(m.text) + m.toolCalls.reduce((a, c) => a + estimateTokens(JSON.stringify(c.input ?? {})) + 10, 0)
    else n += m.results.reduce((a, r) => a + estimateTokens(r.content) + (r.media?.length ?? 0) * 1500 + 10, 0)
  }
  return n
}

/**
 * 模型的上下文窗口（token）。服务商不告诉我们，按模型名保守估计；认不出的按 64k。
 * 只用来决定什么时候压缩，估小了只是压得早一点。
 */
export function contextWindowFor(modelId: string): number {
  const id = modelId.toLowerCase()
  if (/gemini/.test(id)) return 1_000_000
  if (/claude/.test(id)) return 200_000
  if (/gpt-4\.1|gpt-5|\bo[34]\b|o3-|o4-/.test(id)) return 200_000
  if (/gpt-4o|deepseek|qwen|kimi|moonshot|glm/.test(id)) return 128_000
  return 64_000
}
/** 超过窗口的这个比例就在下一轮开始前压缩（留出这一轮读资料、写提案的空间） */
export const COMPACT_AT = 0.6

// ---------- 大输出留指针 ----------

/** 存放挪出去的工具输出；read_output 工具从这里按行读回 */
export interface OutputStore {
  save(name: string, content: string): string
  read(id: string): string | undefined
}
/** 本轮内：超过这么多字的工具输出存起来（read_attachment、web_fetch 自己分页，不在此列） */
export const OFFLOAD_CHARS = 8000
/** 回放之前回合的工具结果时：超过这么多字的都换成指针 */
export const REPLAY_CHARS = 1500
/** 这些工具本身就是「读」：结果大是因为模型要读，本轮不挪；回放时照样换成指针 */
const READERS = new Set(['read_output', 'read_attachment', 'web_fetch'])
/**
 * 读剧本的工具：两轮之间作者可能接受、拒绝了提案或手动改过，旧结果可能过时。
 * 回放时保留内容（整条丢掉的话，模型会以为自己当时没读到、回答是编的），但标明是当时的版本
 */
const DOC_READERS = new Set(['read_entity', 'list_entities', 'search'])
const STALE = '（以下是当时读到的内容。剧本之后可能被作者改过，提修改前请重新读一遍）'

/** 把一段长输出换成「开头 + 结尾 + ref」 */
export function pointer(content: string, id: string, head = 1200, tail = 400): string {
  const lines = content.split('\n').length
  return `${content.slice(0, head)}\n…\n${content.slice(-tail)}\n\n【这段输出共 ${content.length} 字、${lines} 行，完整内容已存为 ${id}。需要细节时用 read_output({ id: "${id}", offset, limit }) 按行读。】`
}

/**
 * 一轮里读的东西太多（一步一个网页、几十页 PDF）：调用模型前，如果估算超过 budget，
 * 把这一轮较早的工具结果换成指针，只保留最新一条原文。之前回合的消息已经是回放形式，不动
 */
export function trimTurn(history: AgentMessage[], start: number, store: OutputStore, budget: number): AgentMessage[] {
  if (estimateTokens(history) <= budget) return history
  const lastTool = history.findLastIndex((m) => m.role === 'tool')
  return history.map((m, i) => (i >= start && i < lastTool && m.role === 'tool' ? toReplay([m], store)[0] : m))
}

/** runAgent 的 offload：本轮内的大输出（读资料的工具除外） */
export function offloader(store: OutputStore, limit = OFFLOAD_CHARS) {
  return (call: ToolCall, r: { content: string; isError: boolean }) => {
    if (r.isError || READERS.has(call.name) || r.content.length <= limit) return r.content
    return pointer(r.content, store.save(call.name, r.content))
  }
}

/**
 * 一轮结束后要存起来、以后回放的消息：
 * - 去掉 raw（服务商原始内容；换了模型回放会出错，之前回合的 thinking 也不需要）
 * - 图片 / PDF 不存（要再看就重新读附件）
 * - 长的工具结果换成指针（已经是指针的不会再超长）
 */
export function toReplay(msgs: AgentMessage[], store: OutputStore, limit = REPLAY_CHARS): AgentMessage[] {
  return msgs.map((m): AgentMessage => {
    if (m.role === 'assistant') return { role: 'assistant', text: m.text, toolCalls: m.toolCalls }
    if (m.role === 'user') return { role: 'user', text: m.media?.length ? `${m.text}\n（附带的 ${m.media.length} 个文件当时给你看过，需要再看就重新读附件）` : m.text }
    return {
      role: 'tool',
      results: m.results.map((r): ToolResultMsg => {
        const stale = DOC_READERS.has(r.name) && !r.isError && !r.content.startsWith(STALE)
        let content = r.media?.length ? `${r.content}\n（当时读到的 ${r.media.length} 个图片 / PDF 页没有保留；需要再看就重新读）` : r.content
        if (!r.isError && content.length > limit && !content.includes('完整内容已存为 ')) content = pointer(content, store.save(r.name, content), 600, 200)
        return { id: r.id, name: r.name, content: stale ? `${STALE}\n${content}` : content, isError: r.isError }
      }),
    }
  })
}

/** read_output 的实现：按行号读（和 read_attachment 一个读法） */
export function readOutput(store: OutputStore, id: string, offset = 1, limit = 300): string {
  const text = store.read(id)
  if (text === undefined) throw new Error(`没有 ${id} 这段输出`)
  const all = text.split('\n')
  const start = offset - 1
  if (start >= all.length) throw new Error(`只有 ${all.length} 行`)
  const end = Math.min(all.length, start + limit)
  const body = all.slice(start, end).map((l, i) => `${String(start + i + 1).padStart(5)}\t${l.length > 2000 ? `${l.slice(0, 2000)}…` : l}`).join('\n')
  return `${id} 第 ${start + 1}–${end} 行：\n${body}\n\n${end < all.length ? `（共 ${all.length} 行，接着读 offset=${end + 1}）` : `（共 ${all.length} 行，已读到结尾）`}`
}

// ---------- 交接摘要 ----------

/** 把对话写成一份纯文字记录交给模型总结：不带工具定义，各家服务商都能接受 */
export function transcript(msgs: AgentMessage[], maxResult = 1500): string {
  const out: string[] = []
  for (const m of msgs) {
    if (m.role === 'user') out.push(`【用户】${m.text}`)
    else if (m.role === 'assistant') {
      if (m.text.trim()) out.push(`【助手】${m.text}`)
      for (const c of m.toolCalls) out.push(`【调用 ${c.name}】${JSON.stringify(c.input ?? {})}`)
    } else for (const r of m.results) out.push(`【${r.name} ${r.isError ? '出错' : '结果'}】${r.content.length > maxResult ? `${r.content.slice(0, maxResult)}…（省略 ${r.content.length - maxResult} 字）` : r.content}`)
  }
  return out.join('\n\n')
}

/**
 * 让模型写交接摘要。记录太长放不进窗口时，从最旧的开始丢（Codex 也是这么做的）。
 * system：被总结的那个 Agent 的系统提示（让模型知道它在做什么工作）；prompt：要写什么。
 */
export async function summarize(model: ChatModel, opts: { system: string; prompt: string; messages: AgentMessage[]; previous?: string; signal?: AbortSignal }): Promise<string> {
  const budget = Math.floor((model.contextWindow ?? contextWindowFor(model.name)) * 0.8) - estimateTokens(opts.system) - estimateTokens(opts.prompt) - 4000
  let msgs = opts.messages
  let text = transcript(msgs)
  while (msgs.length > 1 && estimateTokens(text) > budget) {
    msgs = msgs.slice(Math.max(1, Math.floor(msgs.length / 8)))
    text = transcript(msgs)
  }
  const prev = opts.previous ? `更早的部分之前已经总结过：\n<之前的摘要>\n${opts.previous}\n</之前的摘要>\n\n` : ''
  const r = await model.next(opts.system, [{ role: 'user', text: `${prev}以下是之后的对话记录：\n<对话记录>\n${text}\n</对话记录>\n\n${opts.prompt}` }], {}, opts.signal)
  const summary = r.text.trim()
  if (!summary) throw new Error('模型没有写出摘要')
  return summary
}

/** 用户的原话：从新到旧取，总共不超过 budget token，超出的那条截断（Codex：2 万 token） */
export function recentUserTexts(texts: string[], budget = 20_000): string[] {
  const out: string[] = []
  let left = budget
  for (const t of [...texts].reverse()) {
    if (left <= 0) break
    const n = estimateTokens(t)
    out.unshift(n <= left ? t : `${t.slice(0, Math.max(0, Math.floor(left)))}…（截断）`)
    left -= n
  }
  return out
}
