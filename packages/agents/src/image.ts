// 生图：设置里的「图像模型」。各家接口不一样：
// - Google 原生 / Gateway：AI SDK generateText，图片在 result.files 里；
// - OpenAI：AI SDK generateImage（gpt-image）；
// - OpenAI 兼容接口（例如转发 Gemini 的网关）：/chat/completions，图片以 data:image/…;base64 出现在回复正文里，
//   宽高比通过 extra_body.google.image_config 传（实测 Gemini 图像模型认这个）。
import { createGoogle } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createGateway, generateImage, generateText } from 'ai'

import type { ProviderConfig } from './providers'

export const ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4'] as const
export type Aspect = (typeof ASPECTS)[number]

export interface GeneratedImage {
  data: Uint8Array
  mime: string
}
export interface ImageModel {
  name: string
  generate(prompt: string, opts?: { aspect?: Aspect; signal?: AbortSignal }): Promise<GeneratedImage>
  /** 在一张图上改：给原图和要改什么，返回改过的整张图（模型不支持看图改图时没有这个方法） */
  edit?(image: GeneratedImage, prompt: string, opts?: { aspect?: string; signal?: AbortSignal; refs?: GeneratedImage[] }): Promise<GeneratedImage>
}

/** 改图的提示词：只改一处，其余保持原样（生成图层靠的就是「别的地方没变」） */
export const editPrompt = (what: string) => `只修改这张图里的一处：${what}。除此之外，画面的构图、视角、光线、所有其他物件和画风必须和原图完全一样，不要移动或重画任何别的东西。输出和原图同样尺寸、同样比例的图。`

/**
 * 「裁一块改」的提示词：第一张是从大图裁出来的一块，第二张是同一块、红框标出要改的范围。
 * 改动只能在红框里，红框外（缝回大图时会被原图盖掉）要和原样一致，输出不画红框
 */
export const cropEditPrompt = (what: string) =>
  `第一张图是一张大插画里裁出来的一块。第二张图和第一张一样，只是用红色方框标出了要修改的范围。请修改第一张图：${what}。改动只能在红框标出的范围里；红框以外的画面保持原样（构图、透视、光线、画风都不变）。输出修改后的第一张图，和它同样比例，不要画出红框，不要加文字。`

/** 提示词前面统一加上：原创，不出现已有作品的角色、商标和文字（生成的图会进公开的作品） */
export const IMAGE_GUARD = '原创插画。不要出现任何已有动画、游戏、电影里的角色或吉祥物，不要商标，不要可读的文字和水印。'

export function imageModelFor(ref: string, providers: ProviderConfig[], envKey: (p: ProviderConfig) => string | undefined = () => undefined): ImageModel {
  const i = ref.indexOf(':')
  const p = providers.find((x) => x.id === ref.slice(0, i))
  if (i < 0 || !p) throw new Error(`找不到图像模型「${ref}」对应的服务商，请在设置里重新选择`)
  const modelId = ref.slice(i + 1)
  const apiKey = p.apiKey || envKey(p)
  const full = (prompt: string) => `${IMAGE_GUARD}\n${prompt}`
  if (p.type === 'openai')
    return {
      name: ref,
      async generate(prompt, o) {
        const size = o?.aspect === '9:16' || o?.aspect === '3:4' ? '1024x1536' : o?.aspect === '1:1' ? '1024x1024' : '1536x1024'
        const r = await generateImage({ model: createOpenAI({ apiKey, baseURL: p.baseURL }).image(modelId), prompt: full(prompt), size: size as `${number}x${number}`, abortSignal: o?.signal })
        return { data: r.image.uint8Array, mime: r.image.mediaType ?? 'image/png' }
      },
    }
  if (p.type === 'google' || p.type === 'gateway')
    return {
      name: ref,
      async generate(prompt, o) {
        const model = p.type === 'google' ? createGoogle({ apiKey, baseURL: p.baseURL })(modelId) : createGateway({ apiKey, baseURL: p.baseURL })(modelId)
        const r = await generateText({
          model,
          prompt: full(prompt),
          abortSignal: o?.signal,
          providerOptions: { google: { responseModalities: ['IMAGE', 'TEXT'], ...(o?.aspect ? { imageConfig: { aspectRatio: o.aspect } } : {}) } },
        })
        const f = r.files.find((x) => x.mediaType.startsWith('image/'))
        if (!f) throw new Error(`模型没有返回图片${r.text ? `（它说：${r.text.slice(0, 120)}）` : ''}`)
        return { data: f.uint8Array, mime: f.mediaType }
      },
      async edit(image, prompt, o) {
        const model = p.type === 'google' ? createGoogle({ apiKey, baseURL: p.baseURL })(modelId) : createGateway({ apiKey, baseURL: p.baseURL })(modelId)
        const r = await generateText({
          model,
          messages: [{ role: 'user', content: [{ type: 'file', data: image.data, mediaType: image.mime }, ...(o?.refs ?? []).map((x) => ({ type: 'file' as const, data: x.data, mediaType: x.mime })), { type: 'text', text: full(prompt) }] }],
          abortSignal: o?.signal,
          providerOptions: { google: { responseModalities: ['IMAGE', 'TEXT'], ...(o?.aspect ? { imageConfig: { aspectRatio: o.aspect } } : {}) } },
        })
        const f = r.files.find((x) => x.mediaType.startsWith('image/'))
        if (!f) throw new Error(`模型没有返回图片${r.text ? `（它说：${r.text.slice(0, 120)}）` : ''}`)
        return { data: f.uint8Array, mime: f.mediaType }
      },
    }
  if (p.type === 'openai-compatible')
    return {
      name: ref,
      async generate(prompt, o) {
        if (!p.baseURL) throw new Error(`${p.name} 缺少 baseURL`)
        const res = await fetch(`${p.baseURL.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: 'user', content: `生成一张图片：${full(prompt)}` }],
            ...(o?.aspect ? { extra_body: { google: { image_config: { aspect_ratio: o.aspect } } } } : {}),
          }),
          signal: o?.signal ?? AbortSignal.timeout(180_000),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`)
        const img = parseImageReply(text)
        if (!img) throw new Error(`模型没有返回图片：${text.slice(0, 200)}`)
        return img
      },
      async edit(image, prompt, o) {
        if (!p.baseURL) throw new Error(`${p.name} 缺少 baseURL`)
        const url = `data:${image.mime};base64,${Buffer.from(image.data).toString('base64')}`
        const res = await fetch(`${p.baseURL.replace(/\/$/, '')}/chat/completions`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url } }, ...(o?.refs ?? []).map((x) => ({ type: 'image_url', image_url: { url: `data:${x.mime};base64,${Buffer.from(x.data).toString('base64')}` } })), { type: 'text', text: full(prompt) }] }],
            ...(o?.aspect ? { extra_body: { google: { image_config: { aspect_ratio: o.aspect } } } } : {}),
          }),
          signal: o?.signal ?? AbortSignal.timeout(180_000),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 300)}`)
        const img = parseImageReply(text)
        if (!img) throw new Error(`模型没有返回图片：${text.slice(0, 200)}`)
        return img
      },
    }
  throw new Error(`${p.name}（${p.type}）不支持生图`)
}

/** 从 chat/completions 的回复里找图片：正文里的 data URI，或 message.images[].image_url.url */
export function parseImageReply(raw: string): GeneratedImage | null {
  let body: { choices?: { message?: { content?: unknown; images?: { image_url?: { url?: string } }[] } }[] }
  try {
    body = JSON.parse(raw)
  } catch {
    return null
  }
  const msg = body.choices?.[0]?.message
  const candidates = [...(msg?.images ?? []).map((x) => x.image_url?.url ?? ''), typeof msg?.content === 'string' ? msg.content : JSON.stringify(msg?.content ?? '')]
  for (const c of candidates) {
    const m = /data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)/.exec(c)
    if (m) return { mime: m[1], data: new Uint8Array(Buffer.from(m[2], 'base64')) }
  }
  return null
}

/** 图片尺寸：PNG / JPEG / WebP 的头里读宽高（不引图像库） */
export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength)
  if (b[0] === 0x89 && b[1] === 0x50) return { width: dv.getUint32(16), height: dv.getUint32(20) }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let o = 2
    while (o < b.length - 9) {
      if (b[o] !== 0xff) return null
      const marker = b[o + 1]
      const len = dv.getUint16(o + 2)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: dv.getUint16(o + 5), width: dv.getUint16(o + 7) }
      o += 2 + len
    }
    return null
  }
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') {
    const chunk = String.fromCharCode(...b.slice(12, 16))
    if (chunk === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) }
    if (chunk === 'VP8 ') return { width: dv.getUint16(26, true) & 0x3fff, height: dv.getUint16(28, true) & 0x3fff }
  }
  return null
}
