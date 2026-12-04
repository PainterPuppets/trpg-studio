// 模型服务商：用 AI SDK 的各家 provider 统一创建模型。配置来自两处：
// 环境变量（只读，key 不落库）和作者在设置里添加的服务商（key 存在本地数据库，接口永不回传明文）。
import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogle } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { createGateway, type LanguageModel } from 'ai'
import { z } from 'zod'

import { AiSdkModel } from './aisdk'
import type { ChatModel, ModelCaps } from './loop'

export const PROVIDER_TYPES = ['anthropic', 'openai', 'google', 'openai-compatible', 'gateway'] as const
export type ProviderType = (typeof PROVIDER_TYPES)[number]

export const ProviderConfig = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/, 'id 只能用小写字母、数字和连字符'),
  type: z.enum(PROVIDER_TYPES),
  name: z.string().min(1),
  baseURL: z.string().url().optional().or(z.literal('').transform(() => undefined)),
  apiKey: z.string().optional(),
  /** 手动补充的模型 id（服务商不支持列出模型时用） */
  models: z.array(z.string()).default([]),
  /** 上下文窗口（token）。不填按模型名估计；本地小模型（Ollama 等）建议填，决定什么时候压缩对话 */
  contextWindow: z.number().int().min(4000).max(10_000_000).optional(),
})
export type ProviderConfig = z.infer<typeof ProviderConfig>

/** 新建服务商时的预设：大多数国内外服务都兼容 OpenAI 接口 */
export const PROVIDER_PRESETS: { label: string; type: ProviderType; baseURL?: string; models: string[]; keyHint?: string }[] = [
  { label: 'Anthropic', type: 'anthropic', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
  { label: 'OpenAI', type: 'openai', models: [] },
  { label: 'Google Gemini', type: 'google', models: [] },
  { label: 'Vercel AI Gateway', type: 'gateway', models: [], keyHint: '一个 key 用多家模型' },
  { label: 'OpenRouter', type: 'openai-compatible', baseURL: 'https://openrouter.ai/api/v1', models: [] },
  { label: 'DeepSeek', type: 'openai-compatible', baseURL: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'] },
  { label: '硅基流动', type: 'openai-compatible', baseURL: 'https://api.siliconflow.cn/v1', models: [] },
  { label: '月之暗面 Kimi', type: 'openai-compatible', baseURL: 'https://api.moonshot.cn/v1', models: [] },
  { label: '阿里云百炼', type: 'openai-compatible', baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: [] },
  { label: 'Ollama（本地）', type: 'openai-compatible', baseURL: 'http://localhost:11434/v1', models: [], keyHint: '本地服务不需要 key' },
]

const ENV: { id: string; type: ProviderType; name: string; env: string; models: string[] }[] = [
  { id: 'env-anthropic', type: 'anthropic', name: 'Anthropic（环境变量）', env: 'ANTHROPIC_API_KEY', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'] },
  { id: 'env-openai', type: 'openai', name: 'OpenAI（环境变量）', env: 'OPENAI_API_KEY', models: [] },
  { id: 'env-google', type: 'google', name: 'Google（环境变量）', env: 'GOOGLE_GENERATIVE_AI_API_KEY', models: [] },
  { id: 'env-gateway', type: 'gateway', name: 'AI Gateway（环境变量）', env: 'AI_GATEWAY_API_KEY', models: [] },
]

/** 环境变量里配置了 key 的服务商（key 不出现在返回值里，用时再读） */
export function envProviders(): (ProviderConfig & { source: 'env' })[] {
  return ENV.filter((e) => process.env[e.env]).map((e) => ({ id: e.id, type: e.type, name: e.name, models: e.models, source: 'env' as const }))
}
export const envKeyOf = (p: ProviderConfig) => envKey(p)
const envKey = (p: ProviderConfig) => {
  const e = ENV.find((x) => x.id === p.id)
  return e ? process.env[e.env] : undefined
}

function languageModel(p: ProviderConfig, modelId: string): LanguageModel {
  const apiKey = p.apiKey || envKey(p)
  switch (p.type) {
    case 'anthropic':
      return createAnthropic({ apiKey, baseURL: p.baseURL })(modelId)
    case 'openai':
      return createOpenAI({ apiKey, baseURL: p.baseURL })(modelId)
    case 'google':
      return createGoogle({ apiKey, baseURL: p.baseURL })(modelId)
    case 'gateway':
      return createGateway({ apiKey, baseURL: p.baseURL })(modelId)
    case 'openai-compatible':
      if (!p.baseURL) throw new Error(`${p.name} 缺少 baseURL`)
      return createOpenAICompatible({ name: p.id, apiKey: apiKey || undefined, baseURL: p.baseURL })(modelId)
  }
}

/** 「服务商 id:模型 id」→ 可用于 agent 循环的模型 */
export function chatModelFor(ref: string, providers: ProviderConfig[]): ChatModel {
  const i = ref.indexOf(':')
  const p = providers.find((x) => x.id === ref.slice(0, i))
  if (i < 0 || !p) throw new Error(`找不到模型「${ref}」对应的服务商，请在设置里重新选择`)
  const modelId = ref.slice(i + 1)
  return new AiSdkModel(languageModel(p, modelId), ref, { ...modelOptions(p, modelId), native: nativeTools(p), contextWindow: p.contextWindow })
}

/** 服务商自带、由服务商执行的工具：目前只用网页搜索（不用另配搜索 key） */
function nativeTools(p: ProviderConfig): ConstructorParameters<typeof AiSdkModel>[2] extends infer O ? (O extends { native?: infer N } ? N : never) : never {
  const apiKey = p.apiKey || envKey(p)
  if (p.type === 'anthropic') return { web_search: () => createAnthropic({ apiKey, baseURL: p.baseURL }).tools.webSearch_20250305({ maxUses: 5 }) }
  if (p.type === 'openai') return { web_search: () => createOpenAI({ apiKey, baseURL: p.baseURL }).tools.webSearch({}) }
  return {}
}

/** 各家的默认参数：只在确定支持的地方开 thinking，其余用服务商默认值，避免被拒 */
function modelOptions(p: ProviderConfig, modelId: string): ConstructorParameters<typeof AiSdkModel>[2] {
  const caps = capsFor(p)
  const o = modelOptionsRaw(p, modelId)
  return { ...o, caps }
}
/**
 * 模型能直接看什么。Anthropic、Google、OpenAI 的主力模型都能看图片和 PDF；
 * OpenAI 兼容接口五花八门（DeepSeek 只认文字），保守起见：图片照发（不支持会报错，界面上能看到原因），PDF 退回文字。
 */
export function capsFor(p: ProviderConfig): ModelCaps {
  if (p.type === 'anthropic') return { images: true, pdf: true, mediaInToolResults: true, webSearch: true }
  if (p.type === 'openai') return { images: true, pdf: true, mediaInToolResults: false, webSearch: true }
  if (p.type === 'google' || p.type === 'gateway') return { images: true, pdf: true, mediaInToolResults: false }
  return { images: true, pdf: false, mediaInToolResults: false }
}
function modelOptionsRaw(p: ProviderConfig, modelId: string): ConstructorParameters<typeof AiSdkModel>[2] {
  if (p.type === 'anthropic') {
    // Anthropic 必须给 max_tokens；新模型开自适应思考
    const adaptive = /claude-(opus|sonnet|fable)-([5-9]|4-[6-9])/.test(modelId)
    // 上限给足：从零起草时一次提案就是整个模组（几千字的 JSON），加上思考很容易超过 16k
    // cache：最后一条消息打缓存断点，系统提示、工具定义和之前的历史都能命中缓存
    return { maxOutputTokens: 32000, cache: true, providerOptions: adaptive ? { anthropic: { thinking: { type: 'adaptive' }, effort: 'medium' } } : undefined }
  }
  if (p.type === 'openai') return { providerOptions: { openai: { strictJsonSchema: false } } }
  return {}
}

/** 向服务商查询可用模型；失败时返回错误信息，调用方可以退回手动输入 */
export async function listModels(p: ProviderConfig): Promise<{ models: string[]; error?: string }> {
  const apiKey = p.apiKey || envKey(p)
  const manual = p.models
  try {
    let ids: string[] = []
    if (p.type === 'gateway') {
      const r = await createGateway({ apiKey, baseURL: p.baseURL }).getAvailableModels()
      ids = r.models.map((m) => m.id)
    } else if (p.type === 'anthropic') {
      const r = await fetchJson(`${p.baseURL ?? 'https://api.anthropic.com/v1'}/models?limit=100`, { 'x-api-key': apiKey ?? '', 'anthropic-version': '2023-06-01' })
      ids = (r.data as { id: string }[]).map((m) => m.id)
    } else if (p.type === 'google') {
      const r = await fetchJson(`${p.baseURL ?? 'https://generativelanguage.googleapis.com/v1beta'}/models`, { 'x-goog-api-key': apiKey ?? '' })
      ids = (r.models as { name: string; supportedGenerationMethods?: string[] }[]).filter((m) => m.supportedGenerationMethods?.includes('generateContent') ?? true).map((m) => m.name.replace(/^models\//, ''))
    } else {
      const base = p.baseURL ?? 'https://api.openai.com/v1'
      const r = await fetchJson(`${base}/models`, apiKey ? { authorization: `Bearer ${apiKey}` } : {})
      ids = (r.data as { id: string }[]).map((m) => m.id)
    }
    return { models: [...new Set([...manual, ...ids.sort()])] }
  } catch (e) {
    return { models: manual, error: e instanceof Error ? e.message : String(e) }
  }
}

async function fetchJson(url: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) })
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 200)}`)
  return (await r.json()) as Record<string, unknown>
}

/** 用一个极短的请求确认 key、地址、模型都可用 */
export async function testModel(ref: string, providers: ProviderConfig[]): Promise<{ ok: boolean; message: string; ms: number }> {
  const t = Date.now()
  try {
    const m = chatModelFor(ref, providers)
    const r = await m.next('只回复「好」。', [{ role: 'user', text: '在吗？' }], {})
    return { ok: true, message: r.text.slice(0, 60) || '（空回复）', ms: Date.now() - t }
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e), ms: Date.now() - t }
  }
}
