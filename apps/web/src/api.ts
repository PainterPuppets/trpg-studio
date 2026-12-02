// 前端只通过 HTTP 与服务端交互；作品类型直接来自共享的 schema 包。
import type { DiffEntry, Diagnostic, ScenarioDoc } from '@trpg/schema'
import type { GameEvent, PlayerView } from '@trpg/runtime'

export type { DiffEntry, Diagnostic, ScenarioDoc, GameEvent, PlayerView }

export class ApiError extends Error {
  constructor(public status: number, public body: any) {
    super(body?.error ?? `HTTP ${status}`)
  }
}

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
  const json = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(res.status, json)
  return json as T
}

export interface Work { id: string; title: string; head: number; created_at: string }
export interface VersionMeta { version: number; parent: number | null; author: string; message: string; created_at: string }
export interface Proposal {
  id: string; work_id: string; base_version: number; ops: any[]; rationale: string; author: string
  status: 'pending' | 'accepted' | 'rejected' | 'stale'; result_version: number | null; created_at: string
  evaluation: { ok: boolean; blocking: Diagnostic[]; introduced: Diagnostic[]; resolved: Diagnostic[]; diff: DiffEntry[] }
}
export interface ChatMsg { id: number; role: 'user' | 'assistant'; content: string; proposal_id: string | null }
export interface SaveMeta { id: string; version: number; status: string; turns: number; updated_at: string }
