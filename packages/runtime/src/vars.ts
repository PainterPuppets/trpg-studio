// 变量：规则包声明（WorldDoc.vars），引擎保管值、检查类型、按上下限截断。
// 角色变量的初值来自角色卡（Investigator.values），没写的用声明里的 initial；copy 表示「开局时等于另一个变量」（例如 HP 上限）。
import type { VarDef, WorldDoc } from '@trpg/schema'

import { Rejected } from './errors'
import type { GameState, VarValue, Vars } from './state'

const EMPTY: Record<VarDef['type'], VarValue> = { number: 0, boolean: false, text: '', numbers: {}, tags: [] }
export const defaultValue = (d: VarDef): VarValue => structuredClone(d.initial ?? EMPTY[d.type])

export function initialVars(defs: VarDef[], scope: VarDef['scope'], sheet: Record<string, VarValue> = {}): Vars {
  const mine = defs.filter((d) => d.scope === scope)
  const start = (d: VarDef): VarValue => (d.id in sheet ? sheet[d.id] : defaultValue(d))
  const out: Vars = {}
  for (const d of mine) {
    const src = d.copy && !(d.id in sheet) ? mine.find((x) => x.id === d.copy) : undefined
    out[d.id] = structuredClone(src ? start(src) : start(d))
  }
  return out
}

/** 检查类型并按声明截断；不合法时拒绝 */
export function coerce(d: VarDef, value: unknown, owner: Vars): VarValue {
  const clamp = (n: number) => {
    let v = n
    if (d.min !== undefined) v = Math.max(d.min, v)
    if (d.max !== undefined) v = Math.min(d.max, v)
    const mv = d.maxVar ? owner[d.maxVar] : undefined
    if (typeof mv === 'number') v = Math.min(mv, v)
    return v
  }
  const num = (x: unknown) => typeof x === 'number' && Number.isFinite(x)
  switch (d.type) {
    case 'number':
      // 模型常把数字写成字符串（"40"）：能读成数字就收下
      if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) value = Number(value)
      if (!num(value)) throw new Rejected(`${d.name}（${d.id}）要是数字，收到 ${JSON.stringify(value)}`)
      return clamp(value as number)
    case 'boolean':
      // 模型常把 true 写成字符串 "true"（线上 v20 试玩里连拒三次，圆场没记上）
      if (value === 'true' || value === 'false') value = value === 'true'
      if (typeof value !== 'boolean') throw new Rejected(`${d.name}（${d.id}）要是 true 或 false`)
      return value
    case 'text':
      if (typeof value !== 'string') throw new Rejected(`${d.name}（${d.id}）要是文字`)
      return value
    case 'numbers': {
      if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.values(value).every(num)) throw new Rejected(`${d.name}（${d.id}）要是「名字: 数字」的表`)
      return Object.fromEntries(Object.entries(value as Record<string, number>).map(([k, v]) => [k, clamp(v)]))
    }
    case 'tags':
      if (!Array.isArray(value) || !value.every((x) => typeof x === 'string')) throw new Rejected(`${d.name}（${d.id}）要是文字列表`)
      return [...new Set(value as string[])]
  }
}

/** 开局时玩家自建角色要填的变量：玩家看得到的角色变量，跟着别的变量走的（copy，例如 HP 上限）不用填 */
export const sheetDefs = (defs: VarDef[]) => defs.filter((d) => d.scope === 'character' && d.visibility === 'player' && !d.copy)

/** 校验玩家填的角色卡：只能填 sheetDefs 里的变量，类型不对就拒绝，数值按上下限截断 */
export function checkSheet(defs: VarDef[], values: Record<string, unknown>): Record<string, VarValue> {
  const allowed = sheetDefs(defs)
  const out: Record<string, VarValue> = {}
  for (const [k, v] of Object.entries(values)) {
    const d = allowed.find((x) => x.id === k)
    if (!d) throw new Rejected(`角色卡里没有可以填的「${k}」。可以填：${allowed.map((x) => x.name).join('、') || '无'}`)
    out[k] = coerce(d, v, {})
  }
  return out
}

export type Owner = { kind: 'player'; id: string; vars: Vars } | { kind: 'npc'; id: string; vars: Vars } | { kind: 'game'; id: 'game'; vars: Vars }

/** 变量的主人：玩家角色 id（p1）、NPC id，或 game */
export function ownerOf(doc: WorldDoc, s: GameState, id: string): Owner {
  if (id === 'game') return { kind: 'game', id: 'game', vars: s.vars }
  const p = s.players.find((x) => x.id === id)
  if (p) return { kind: 'player', id: p.id, vars: p.vars }
  if (s.npcs[id]) return { kind: 'npc', id, vars: s.npcs[id].vars }
  throw new Rejected(`「${id}」既不是玩家角色（${s.players.map((p) => p.id).join('、')}）也不是 NPC，也不是 game`)
}

const SCOPE = { player: 'character', npc: 'npc', game: 'game' } as const
export function defOf(doc: WorldDoc, o: Owner, key: string): VarDef {
  const d = doc.vars.find((v) => v.id === key && v.scope === SCOPE[o.kind])
  if (!d) {
    const have = doc.vars.filter((v) => v.scope === SCOPE[o.kind]).map((v) => v.id)
    throw new Rejected(`${o.kind === 'game' ? '整局' : o.kind === 'npc' ? 'NPC' : '玩家角色'}没有变量「${key}」。有：${have.join('、') || '无'}`)
  }
  return d
}

/** 写入变量，返回截断后的值 */
export function writeVar(doc: WorldDoc, s: GameState, ownerId: string, key: string, value: unknown): VarValue {
  const o = ownerOf(doc, s, ownerId)
  const d = defOf(doc, o, key)
  const v = coerce(d, value, o.vars)
  o.vars[key] = v
  return v
}

/** 规则包后来新增的变量、旧存档：补上缺的值（不改已有的） */
export function fillVars(doc: WorldDoc, s: GameState): void {
  s.vars ??= {}
  for (const p of s.players) {
    const inv = doc.investigators.find((v) => v.id === p.investigatorId)
    const init = initialVars(doc.vars, 'character', inv?.values)
    for (const [k, v] of Object.entries(init)) if (!(k in p.vars)) p.vars[k] = v
  }
  const npcInit = initialVars(doc.vars, 'npc')
  for (const n of Object.values(s.npcs)) for (const [k, v] of Object.entries(npcInit)) if (!(k in n.vars)) n.vars[k] = structuredClone(v)
  for (const [k, v] of Object.entries(initialVars(doc.vars, 'game'))) if (!(k in s.vars)) s.vars[k] = v
}

/**
 * 旧存档（规则写死在引擎里的时候）：玩家角色的 hp/san/… 是固定字段，NPC 有 damage。
 * 换成 CoC 规则包的变量，再补上缺的。纯函数，返回新状态。
 */
export function migrateState(doc: WorldDoc, raw: unknown): GameState {
  const s = structuredClone(raw) as GameState & { players: (Record<string, unknown> & { vars?: Vars })[] }
  s.players = s.players.map((p) => {
    if (p.vars) return p
    const { id, investigatorId, name, location, hp, hpMax, san, sanStart, mp, money, stats, skills, conditions } = p as unknown as Record<string, never>
    return { id, investigatorId, name, location, vars: { hp, hp_max: hpMax, san, san_start: sanStart, mp, money, stats, skills, conditions } }
  }) as never
  for (const [id, n] of Object.entries(s.npcs) as [string, GameState['npcs'][string] & { damage?: number }][]) {
    if (!n.vars) s.npcs[id] = { location: n.location, status: n.status, vars: { wounds: n.damage ?? 0 } }
  }
  // 旧存档没有「认识谁」：开局就认识的，加上关系表里打过交道的
  for (const p of s.players as unknown as { id: string; knows?: string[] }[]) {
    p.knows ??= [...new Set([...doc.npcs.filter((n) => n.known).map((n) => n.id), ...(s.relations ?? []).filter((r) => r.player === p.id).map((r) => r.npc)])]
  }
  fillVars(doc, s)
  return s
}

/** 给 KP 和界面看的写法：format 里的 {name} {value} {max} 被替换 */
export function formatVar(d: VarDef, v: VarValue | undefined, owner: Vars): string {
  const value = Array.isArray(v) ? v.join('、') : v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k} ${x}`).join('、') : String(v ?? '')
  const max = d.maxVar ? owner[d.maxVar] : d.max
  if (!d.format) return `${d.name} ${value}`
  return d.format.replaceAll('{name}', d.name).replaceAll('{value}', value).replaceAll('{max}', String(max ?? ''))
}

/** 空值（0 以外的数字都算有值；空表、空列表、空串不算） */
export const isEmptyVar = (v: VarValue | undefined) => v === undefined || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)
