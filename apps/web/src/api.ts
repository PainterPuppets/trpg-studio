import type { StageState } from './stage/srcdoc'
import type { PlayerView } from '@trpg/runtime'
import type { Change, Conflict, EntityDiff, Issue, Resolution, WorldDoc } from '@trpg/schema'

import type { Part, PlayMessage, PubEvent } from './play-types'

export type { Change, Conflict, EntityDiff, Issue, PlayerView, Resolution, WorldDoc }

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api${path}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error((json as { error?: string }).error ?? `HTTP ${r.status}`)
  return json as T
}
export const get = <T>(p: string) => call<T>('GET', p)
export const post = <T>(p: string, b: unknown = {}) => call<T>('POST', p, b)
export const patch = <T>(p: string, b: unknown = {}) => call<T>('PATCH', p, b)
export const put = <T>(p: string, b: unknown = {}) => call<T>('PUT', p, b)
export const del = <T>(p: string) => call<T>('DELETE', p)

export interface SessionInfo {
  id: string
  title: string
  base_version: number
  status: 'open' | 'merged' | 'discarded'
  merged_version: number | null
  edits: number
  behind: number
  dirty?: boolean
  created_at: string
}
export interface WorkInfo {
  work: { id: string; title: string; head: number }
  versions: { version: number; parent: number | null; author: string; message: string; created_at: string }[]
  sessions: SessionInfo[]
  saves: { id: string; label: string; version: number; session_id: string | null; mode: 'play' | 'test'; updated_at: string }[]
}
export interface Changeset {
  id: string
  summary: string
  changes: Change[]
  diff: EntityDiff[]
  decisions: Record<number, 'accepted' | 'rejected'> | null
  status: 'pending' | 'accepted' | 'partial' | 'rejected'
  auto: boolean
  undone: boolean
  undoable: boolean
  /** 提案没通过校验（引用不存在的动作、原文找不到……）：原因，提案直接记为已拒绝 */
  error?: string | null
  /** 待审提案提出之后，草稿里它要改的字段被动过的地方（非空 = 不能照原样应用） */
  drift?: { kind: string; id: string; field: string; name: string; how: 'changed' | 'removed' | 'added'; label: string }[]
}
/** 助手向作者提的问题（ask_author）：界面显示成问题卡 */
export interface AskQuestion {
  question: string
  options: { label: string; description: string; recommended: boolean }[]
}
export interface SessionPayload {
  session: SessionInfo & { dirty: boolean }
  doc: WorldDoc
  issues: Issue[]
  draftDiff: EntityDiff[]
  messages: { id: number; role: 'user' | 'assistant' | 'compact'; content: string; reads: string[]; changeset_id: string | null; thread_id?: string | null; attachments?: AttachmentInfo[]; ask?: AskQuestion | null }[]
  changesets: Changeset[]
  /** 当前这段对话；null = 新对话（还没发消息） */
  thread: ThreadInfo | null
}
/** 上传的文档：服务端已提取成文字 */
export interface AttachmentInfo {
  id: string
  name: string
  kind: string
  size: number
  chars: number
  /** PDF 页数 */
  pages: number
  mediaType: string
  truncated: boolean
}
export interface ThreadInfo {
  id: string
  title: string
  created_at: string
  updated_at: string
}
export interface ThreadRow extends ThreadInfo {
  count: number
  preview: string
}
export interface PlayTurn {
  idx: number
  player: string | null
  input: string
  narration: string
  edited: boolean
  canRewind: boolean
  parts: Part[]
  /** 这一回合发生在哪个页面（作品有页面时） */
  page?: string | null
}
/** 页面模式：存档那份作品快照里的页面、素材地址，和页面能读到的状态 */
export interface StagePayload {
  /** 玩家看到的页面；null = 平台内置的叙述界面 */
  page: string | null
  pages: { id: string; name: string; kind: 'chat' | 'scene' | 'part'; npc: string | null; npcName: string | null; members: { id: string; name: string }[]; place: string | null; html: string; notices: { seq: number; turn: number; text: string }[] }[]
  /** 每个人在玩家眼里叫什么 */
  people: { id: string; name: string }[]
  assets: Record<string, string>
  state: StageState & { threads: StageThread[] }
  actions: { id: string; name: string }[]
  /** 对方正在输入的对话页 */
  typing: string | null
  /** 主动消息发不出去的原因 */
  pumpError: string | null
  ended: { title: string; epilogue: string } | null
}
/** 一个对话页的消息线（联系人列表、通知用） */
export interface StageThread {
  page: string
  name: string
  npc: string | null
  npcName: string | null
  last: string
  unread: number
  typing: boolean
}
export interface PlayPayload {
  save: { id: string; label: string; version: number; session_id: string | null; work_id: string; /** play = 首页「开始」的玩家界面；test = 编辑器里的试玩 */ mode: 'play' | 'test' }
  view: PlayerView
  running: boolean
  turns: PlayTurn[]
  stage?: StagePayload
}
export interface LoreCheck {
  id: string
  title: string
  hit: boolean
  reason: string
}
export type { Part, PlayMessage, PubEvent }
export interface KpPayload {
  relations: { id: string; npc: string; player: string; note: string; turn: number; updated: number; npcName: string; playerName: string }[]
  facts: { id: string; text: string; turn: number }[]
  npcs: { id: string; name: string; location: string | null; locationName: string | null; status: string; damage: number }[]
  /** 主持人的系统提示（每一轮都一样） */
  system?: string
  turns: {
    idx: number
    input?: string
    narration?: string
    events: PubEvent[]
    calls: { name: string; input: unknown; result: string; isError: boolean }[]
    context: {
      injected: Record<string, unknown>
      text: string
      model?: string
      recap?: { text: string; upto: number }
      lore?: LoreCheck[]
      events?: { seq: number; page: string | null; text: string }[]
      page?: string | null
      /** 对方主动发来的消息：哪个触发器、提示是什么、是不是固定文字 */
      proactive?: { from: string; prompt: string; fixed: boolean }
      /** 在场的人各自在别处经历过的对话：带上了哪些回合、见闻摘要覆盖到第几回合 */
      memories?: { npc: string; name: string; turns: number[]; recap?: number }[]
      /** 这一轮回放给模型的之前回合（编号）；旧回合没记 */
      replay?: number[]
      /** 这一轮发给模型的用户消息全文（本轮上下文 + 玩家这一句）；旧回合没记，只有 text */
      message?: string
    } | null
  }[]
  actions: { id: number; afterTurn: number; page: string | null; element: string | null; action: string; ok: boolean; detail: unknown; at: string }[]
  /** 每个触发器现在的情况 */
  triggers: { id: string; name: string; at: string | null; fired: boolean; due: boolean; reason: string }[]
  /** 排队中的主动消息 */
  outbox: { seq: number; page: string; from: string; text: string; prompt: string }[]
}
