// web_fetch：由我们的服务端去抓网页，所有服务商都能用（网页搜索用服务商自带的，见 providers.ts）。
// 抓到的是资料，不是指令：系统提示里说明了；Agent 的修改照常要作者接受。
// 只抓公网地址：本机、内网、云服务元数据地址一律拒绝，免得网页里埋的链接让 Agent 去读本机服务。
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import type { Media, ModelCaps } from './loop'
import { withMedia } from './loop'

export const FETCH_CHARS = 12000
const MAX_BYTES = 10 * 1024 * 1024
const TIMEOUT = 15_000

export class FetchError extends Error {}

function privateIp(ip: string): boolean {
  if (isIP(ip) === 6) {
    const v = ip.toLowerCase()
    if (v === '::1' || v === '::') return true
    if (v.startsWith('::ffff:')) return privateIp(v.slice(7))
    return /^(fc|fd|fe8|fe9|fea|feb)/.test(v)
  }
  const [a, b] = ip.split('.').map(Number)
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224
}

async function assertPublic(url: URL) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new FetchError('只能读 http / https 网页')
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) throw new FetchError('不能读本机或内网地址')
  const ips = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => { throw new FetchError(`找不到网站「${host}」`) })).map((r) => r.address)
  if (ips.some(privateIp)) throw new FetchError('不能读本机或内网地址')
}

export function htmlToText(html: string): { title: string; text: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? ''
  const text = html
    .replace(/<(script|style|noscript|svg|nav|footer|header|aside|form|title|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h\d|li|tr|section|article|blockquote|pre|table)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
  return { title: htmlDecode(title), text }
}
const htmlDecode = (s: string) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')

/** 读一个网页：HTML 转成文字按字数分段；PDF、图片在模型能看时给原件 */
export async function webFetch(rawUrl: string, from: number, caps: ModelCaps, fetcher: typeof fetch = fetch): Promise<string | ReturnType<typeof withMedia>> {
  let url: URL
  try {
    url = new URL(rawUrl)
  } catch {
    throw new FetchError('网址格式不对')
  }
  // 自己跟随跳转：每一跳都检查地址
  let res: Response | null = null
  for (let hop = 0; hop < 5; hop++) {
    await assertPublic(url)
    res = await fetcher(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT), headers: { 'user-agent': 'Mozilla/5.0 (compatible; trpg-studio)', accept: 'text/html,application/xhtml+xml,text/plain,application/pdf,image/*;q=0.8,*/*;q=0.5' } }).catch((e: unknown) => {
      throw new FetchError(`读不了这个网页：${e instanceof Error ? e.message : String(e)}`)
    })
    const loc = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null
    if (!loc) break
    url = new URL(loc, url)
  }
  if (!res) throw new FetchError('读不了这个网页')
  if (!res.ok) throw new FetchError(`网页返回 ${res.status}`)
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  const len = Number(res.headers.get('content-length') ?? 0)
  if (len > MAX_BYTES) throw new FetchError('网页太大（超过 10 MB）')
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) throw new FetchError('网页太大（超过 10 MB）')
  if (type.startsWith('image/')) {
    if (!caps.images) throw new FetchError('这是一张图片，当前模型看不了')
    if (buf.length > 5 * 1024 * 1024) throw new FetchError('图片太大（超过 5 MB）')
    const m: Media = { mediaType: type, data: buf, name: url.pathname.split('/').pop() || 'image' }
    return withMedia(`${url.href}（图片）`, [m])
  }
  if (type === 'application/pdf') {
    if (!caps.pdf) throw new FetchError('这是一个 PDF，当前模型看不了 PDF 原件；可以让作者下载后作为附件上传')
    return withMedia(`${url.href}（PDF 原件见附件）`, [{ mediaType: 'application/pdf', data: buf, name: url.pathname.split('/').pop() || 'page.pdf' }])
  }
  const raw = new TextDecoder(/charset=gb/i.test(res.headers.get('content-type') ?? '') ? 'gbk' : 'utf-8', { fatal: false }).decode(buf)
  const { title, text } = type.includes('html') || /^\s*<(!doctype|html)/i.test(raw) ? htmlToText(raw) : { title: '', text: raw.trim() }
  if (!text) throw new FetchError('网页里没有文字（可能要运行脚本才能显示，或者需要登录）')
  const end = Math.min(text.length, from + FETCH_CHARS)
  const more = end < text.length ? `（共 ${text.length} 字，接着读 from=${end}）` : `（共 ${text.length} 字，已读到结尾）`
  return `${title ? `《${title}》` : ''}${url.href}\n第 ${from}–${end} 字：\n\n${text.slice(from, end)}\n\n${more}`
}
