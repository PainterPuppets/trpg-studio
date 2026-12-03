// 作品的存盘形式：一个文件夹。沿用 quest-graph 的目录、frontmatter 和 id 约定（不用它的节点/线索模型）。
//
//   module.md                     type: module     元信息；## 前情 / ## 开场 / ## 仅 KP
//   world/places/<id>.md          type: place      出口在 frontmatter；## 玩家可见 / ## 仅 KP
//   world/characters/<id>.md      type: character  at = 开局地点；## 玩家可见 / ## 仅 KP
//   world/items/<id>.md           type: item       at = 地点或 NPC 的 id，或 player；## 玩家可见 / ## 仅 KP
//   quests/<id>.md                type: quest      ## 玩家可见 / ## 步骤 / ## 仅 KP
//   lore/<id>.md                  type: lore       正文就是内容
//   investigators/<id>.md         type: investigator 数值在 frontmatter，正文是背景
//   .studio/layout.json           编辑器地图坐标，只影响显示
//
// 解析器只看 frontmatter 的 type，目录名只是惯例。其他文件（reference/、以 _ 或 . 开头的、没有 frontmatter 的）原样保留。
// 纯函数，不碰文件系统，浏览器和服务端都能用。
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'

import { validate } from './changes'
import { ENTITY_SCHEMA, type Entity, type Kind, KINDS, Meta, WorldDoc } from './world'

/** 路径（相对模组根目录，用 /）→ 文本 */
export type FileTree = Record<string, string>

export interface FileIssue {
  level: 'error' | 'warn'
  path: string
  line?: number
  message: string
}

const TYPE_OF: Record<Kind, string> = { locations: 'place', npcs: 'character', items: 'item', quests: 'quest', lore: 'lore', investigators: 'investigator' }
const KIND_OF: Record<string, Kind> = Object.fromEntries(Object.entries(TYPE_OF).map(([k, t]) => [t, k as Kind]))
const DIR: Record<Kind, string> = { locations: 'world/places', npcs: 'world/characters', items: 'world/items', quests: 'quests', lore: 'lore', investigators: 'investigators' }
export const LAYOUT_PATH = '.studio/layout.json'
export const defaultPath = (kind: Kind | 'meta', id: string) => (kind === 'meta' ? 'module.md' : `${DIR[kind]}/${id}.md`)

/** 各类型正文里允许的二级标题 → 字段 */
const SECTIONS: Partial<Record<Kind | 'meta', Record<string, string>>> = {
  meta: { 前情: 'premise', 开场: 'opening', '仅 KP': 'kp' },
  locations: { 玩家可见: 'public', '仅 KP': 'kp' },
  npcs: { 玩家可见: 'public', '仅 KP': 'kp' },
  items: { 玩家可见: 'public', '仅 KP': 'kp' },
  quests: { 玩家可见: 'public', 步骤: 'steps', '仅 KP': 'kp' },
}

const skipped = (path: string) => path.split('/').some((seg) => seg.startsWith('_') || seg.startsWith('.'))

// ---------- 解析 ----------

interface Parsed {
  fm: Record<string, unknown>
  body: string
  /** 正文第一行在文件里的行号（从 1 开始） */
  bodyLine: number
}

function splitFrontmatter(text: string): Parsed | null | { error: string; line: number } {
  const src = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
  if (!src.startsWith('---\n')) return null
  const end = src.indexOf('\n---', 3)
  if (end < 0) return { error: 'frontmatter 没有结束的 ---', line: 1 }
  const after = src.indexOf('\n', end + 4)
  const yamlText = src.slice(4, end + 1)
  try {
    const fm = parseYaml(yamlText) ?? {}
    if (typeof fm !== 'object' || Array.isArray(fm)) return { error: 'frontmatter 必须是「键: 值」的形式', line: 2 }
    const body = after < 0 ? '' : src.slice(after + 1)
    return { fm: fm as Record<string, unknown>, body, bodyLine: src.slice(0, after + 1).split('\n').length }
  } catch (e) {
    const line = (e as { linePos?: { line: number }[] }).linePos?.[0]?.line
    return { error: `frontmatter 不是合法的 YAML：${(e as Error).message.split('\n')[0]}`, line: line ? line + 1 : 2 }
  }
}

/** 按二级标题切分正文；代码块里的标题不算 */
function sections(body: string, bodyLine: number, allowed: Record<string, string>, path: string, issues: FileIssue[]): Record<string, string> {
  const out: Record<string, string[]> = {}
  let cur: string | null = null
  const pre: string[] = []
  let fence: string | null = null
  body.split('\n').forEach((line, i) => {
    const f = line.match(/^\s*(```|~~~)/)
    if (f) fence = fence === f[1] ? null : (fence ?? f[1])
    const h = !fence && line.match(/^##\s+(.+?)\s*#*\s*$/)
    if (h && !line.startsWith('###')) {
      const name = h[1].trim()
      if (!(name in allowed)) {
        issues.push({ level: 'error', path, line: bodyLine + i, message: `不认识的二级标题「## ${name}」。这里只能用：${Object.keys(allowed).map((x) => `## ${x}`).join('、')}；正文里自己的小标题请用 ### 或更深` })
        cur = null
        return
      }
      cur = allowed[name]
      out[cur] = []
      return
    }
    if (cur) out[cur].push(line)
    else pre.push(line)
  })
  const text = Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n').trim()]))
  if (pre.join('').trim()) {
    const first = Object.keys(allowed)[0]
    if (!(allowed[first] in text)) text[allowed[first]] = pre.join('\n').trim()
    else issues.push({ level: 'warn', path, line: bodyLine, message: `第一个二级标题前面的文字会被忽略，请放到「## ${first}」下面` })
  }
  return text
}

const listItems = (text: string) =>
  text
    .split('\n')
    .map((l) => l.match(/^\s*(?:[-*+]|\d+[.、)])\s+(.*)$/)?.[1]?.trim())
    .filter((x): x is string => !!x)

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v))

export interface ParseResult {
  doc: WorldDoc | null
  issues: FileIssue[]
  /** 每个实体来自哪个文件：`kind/id` → path（meta 是 `meta/meta`） */
  sources: Record<string, string>
}

export function parseModule(files: FileTree): ParseResult {
  const issues: FileIssue[] = []
  const sources: Record<string, string> = {}
  const raw: Record<Kind, Record<string, unknown>[]> = { locations: [], npcs: [], items: [], quests: [], lore: [], investigators: [] }
  let meta: Record<string, unknown> | null = null
  const itemAt: { path: string; rec: Record<string, unknown>; at: string }[] = []
  const seen = new Map<string, string>()
  const paths = Object.keys(files).filter((p) => p.endsWith('.md') && !skipped(p)).sort((a, b) => a.localeCompare(b))

  for (const path of paths) {
    const sp = splitFrontmatter(files[path])
    if (sp === null) continue
    if ('error' in sp) {
      issues.push({ level: 'error', path, line: sp.line, message: sp.error })
      continue
    }
    const { fm, body, bodyLine } = sp
    const type = str(fm.type)
    if (!type) {
      issues.push({ level: 'warn', path, line: 1, message: 'frontmatter 里没有 type，这个文件会被忽略' })
      continue
    }
    if (type === 'reference') continue
    const kind: Kind | 'meta' | undefined = type === 'module' ? 'meta' : KIND_OF[type]
    if (!kind) {
      issues.push({ level: 'warn', path, line: 1, message: `不认识的 type「${type}」，这个文件会被忽略` })
      continue
    }
    const id = str(fm.id)
    if (kind !== 'meta') {
      if (!id) {
        issues.push({ level: 'error', path, line: 1, message: 'frontmatter 里缺少 id' })
        continue
      }
      if (seen.has(id)) {
        issues.push({ level: 'error', path, line: 1, message: `id「${id}」和 ${seen.get(id)} 重复` })
        continue
      }
      seen.set(id, path)
      const base = path.split('/').pop()!.replace(/\.md$/, '')
      if (base !== id && base !== 'index') issues.push({ level: 'warn', path, line: 1, message: `文件名「${base}」和 id「${id}」不一致（不影响使用）` })
    }
    const sec = SECTIONS[kind] ? sections(body, bodyLine, SECTIONS[kind]!, path, issues) : {}
    const title = str(fm.title)

    if (kind === 'meta') {
      if (meta) {
        issues.push({ level: 'error', path, line: 1, message: `模组只能有一个 type: module 的文件（已经有 ${sources['meta/meta']}）` })
        continue
      }
      sources['meta/meta'] = path
      meta = {
        title,
        subtitle: str(fm.subtitle) ?? '',
        startLocation: str(fm.start),
        startDay: fm.start_day ?? 1,
        startHour: fm.start_hour ?? 9,
        premise: sec.premise ?? '',
        opening: sec.opening ?? '',
        kp: sec.kp ?? '',
      }
      continue
    }
    sources[`${kind}/${id}`] = path
    let rec: Record<string, unknown>
    if (kind === 'locations') {
      const exits = Array.isArray(fm.exits) ? fm.exits : fm.exits === undefined ? [] : null
      if (exits === null) issues.push({ level: 'error', path, line: 1, message: 'exits 要写成列表，每项有 to（可选 label、hidden）' })
      rec = { id, name: title, exits: exits ?? [], public: sec.public ?? '', kp: sec.kp ?? '' }
    } else if (kind === 'npcs') rec = { id, name: title, title: str(fm.role) ?? '', location: str(fm.at) ?? null, public: sec.public ?? '', kp: sec.kp ?? '' }
    else if (kind === 'items') {
      rec = { id, name: title, public: sec.public ?? '', kp: sec.kp ?? '', at: { kind: 'nowhere' } }
      const at = str(fm.at)
      if (at === 'player') rec.at = { kind: 'player' }
      else if (at) itemAt.push({ path, rec, at })
    } else if (kind === 'quests') rec = { id, name: title, public: sec.public ?? '', kp: sec.kp ?? '', steps: listItems(sec.steps ?? ''), startActive: fm.start_active ?? false }
    else if (kind === 'lore') rec = { id, title, keys: fm.keys ?? [], always: fm.always ?? false, visibility: fm.visibility ?? 'kp', content: body.trim() }
    else
      rec = {
        id,
        name: title,
        occupation: str(fm.occupation) ?? '',
        age: fm.age,
        public: body.trim(),
        stats: fm.stats ?? {},
        skills: fm.skills ?? {},
        hp: fm.hp ?? 10,
        san: fm.san ?? 50,
        mp: fm.mp ?? 10,
        money: fm.money ?? 0,
        items: fm.items ?? [],
      }
    const parsed = (ENTITY_SCHEMA[kind] as z.ZodType).safeParse(rec)
    if (!parsed.success) {
      for (const i of parsed.error.issues) issues.push({ level: 'error', path, line: 1, message: `${fieldName(kind, i.path)}：${i.message}` })
      continue
    }
    raw[kind].push(parsed.data as Record<string, unknown>)
  }

  // 物品的 at 要等所有地点和 NPC 都读完才能判断是哪一种
  const kindOfId = (id: string) => Object.entries(sources).find(([k]) => k.endsWith(`/${id}`) && (k.startsWith('locations/') || k.startsWith('npcs/')))?.[0].split('/')[0]
  for (const x of itemAt) {
    const k = kindOfId(x.at)
    const item = raw.items.find((i) => i.id === x.rec.id)
    if (!item) continue
    if (k === 'locations') item.at = { kind: 'location', id: x.at }
    else if (k === 'npcs') item.at = { kind: 'npc', id: x.at }
    else issues.push({ level: 'error', path: x.path, line: 1, message: `at「${x.at}」既不是地点也不是 NPC（调查员身上请写 at: player）` })
  }

  // 地图坐标
  if (files[LAYOUT_PATH]) {
    try {
      const layout = JSON.parse(files[LAYOUT_PATH]) as { places?: Record<string, { x: number; y: number }> }
      for (const l of raw.locations) {
        const m = layout.places?.[String(l.id)]
        if (m && typeof m.x === 'number' && typeof m.y === 'number') l.map = { x: m.x, y: m.y }
      }
    } catch {
      issues.push({ level: 'warn', path: LAYOUT_PATH, message: '地图坐标文件不是合法的 JSON，已忽略' })
    }
  }

  if (!meta) issues.push({ level: 'error', path: 'module.md', message: '缺少 type: module 的文件（通常是 module.md）' })
  else {
    const m = Meta.safeParse(meta)
    if (!m.success) for (const i of m.error.issues) issues.push({ level: 'error', path: sources['meta/meta'], line: 1, message: `${META_FIELD[String(i.path[0])] ?? i.path.join('.')}：${i.message}` })
  }
  if (issues.some((i) => i.level === 'error')) return { doc: null, issues, sources }

  const doc = WorldDoc.parse({ meta, ...raw })
  for (const v of validate(doc)) {
    const path = v.ref ? sources[v.ref.kind === 'meta' ? 'meta/meta' : `${v.ref.kind}/${v.ref.id}`] : undefined
    issues.push({ level: v.level, path: path ?? 'module.md', message: v.message })
  }
  return { doc: issues.some((i) => i.level === 'error') ? null : doc, issues, sources }
}

const META_FIELD: Record<string, string> = { title: 'title', startLocation: 'start', startDay: 'start_day', startHour: 'start_hour' }
function fieldName(kind: Kind, path: PropertyKey[]): string {
  const f = String(path[0] ?? '')
  const map: Record<string, string> = { name: 'title', title: kind === 'npcs' ? 'role' : 'title', location: 'at', startActive: 'start_active' }
  return [map[f] ?? f, ...path.slice(1).map(String)].join('.')
}

// ---------- 序列化 ----------

const yaml = (o: Record<string, unknown>) => stringifyYaml(o, { lineWidth: 0 }).trimEnd()
const section = (name: string, text: string) => (text.trim() ? `## ${name}\n\n${text.trim()}\n` : '')
const file = (fm: Record<string, unknown>, body: string) => `---\n${yaml(fm)}\n---\n${body.trim() ? `\n${body.trim()}\n` : ''}`

export function renderMeta(m: Meta): string {
  return file(
    { id: 'module', type: 'module', title: m.title, ...(m.subtitle ? { subtitle: m.subtitle } : {}), start: m.startLocation, start_day: m.startDay, start_hour: m.startHour },
    [section('前情', m.premise), section('开场', m.opening), section('仅 KP', m.kp)].filter(Boolean).join('\n'),
  )
}

export function renderEntity(kind: Kind, e: Entity): string {
  const type = TYPE_OF[kind]
  const pk = (x: { public: string; kp: string }, extra: string[] = []) => [section('玩家可见', x.public), ...extra, section('仅 KP', x.kp)].filter(Boolean).join('\n')
  if (kind === 'locations') {
    const l = e as Extract<Entity, { exits: unknown }>
    const exits = l.exits.map((x) => ({ to: x.to, ...(x.label ? { label: x.label } : {}), ...(x.hidden ? { hidden: true } : {}) }))
    return file({ id: l.id, type, title: l.name, ...(exits.length ? { exits } : {}) }, pk(l))
  }
  if (kind === 'npcs') {
    const n = e as Extract<Entity, { location: unknown }>
    return file({ id: n.id, type, title: n.name, ...(n.title ? { role: n.title } : {}), ...(n.location ? { at: n.location } : {}) }, pk(n))
  }
  if (kind === 'items') {
    const i = e as Extract<Entity, { at: unknown }>
    const at = i.at.kind === 'player' ? 'player' : i.at.kind === 'nowhere' ? undefined : i.at.id
    return file({ id: i.id, type, title: i.name, ...(at ? { at } : {}) }, pk(i))
  }
  if (kind === 'quests') {
    const q = e as Extract<Entity, { steps: unknown }>
    return file({ id: q.id, type, title: q.name, ...(q.startActive ? { start_active: true } : {}) }, pk(q, [section('步骤', q.steps.map((s) => `- ${s}`).join('\n'))]))
  }
  if (kind === 'lore') {
    const x = e as Extract<Entity, { keys: unknown }>
    return file({ id: x.id, type, title: x.title, ...(x.keys.length ? { keys: x.keys } : {}), ...(x.always ? { always: true } : {}), ...(x.visibility !== 'kp' ? { visibility: x.visibility } : {}) }, x.content)
  }
  const v = e as Extract<Entity, { occupation: unknown }>
  return file(
    {
      id: v.id,
      type,
      title: v.name,
      ...(v.occupation ? { occupation: v.occupation } : {}),
      ...(v.age !== undefined ? { age: v.age } : {}),
      hp: v.hp,
      san: v.san,
      mp: v.mp,
      money: v.money,
      ...(v.items.length ? { items: v.items } : {}),
      stats: v.stats,
      skills: v.skills,
    },
    v.public,
  )
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function renderLayout(doc: WorldDoc): string | null {
  const places = Object.fromEntries(doc.locations.filter((l) => l.map).map((l) => [l.id, l.map!]))
  return Object.keys(places).length ? `${JSON.stringify({ places }, null, 2)}\n` : null
}

/**
 * 内部结构 → 文件夹。给了 prev（上一个版本的文件）时：内容没变的实体原样保留它的文件（逐字节不变），
 * 改了的实体在原路径重写，新实体放到约定目录，删掉的实体删掉文件；不认识的文件全部保留。
 */
export function serializeModule(doc: WorldDoc, prev?: FileTree): FileTree {
  const out: FileTree = {}
  const old = prev ? parseModule(prev) : null
  const owned = new Set(old ? Object.values(old.sources) : [])
  if (prev) for (const [p, t] of Object.entries(prev)) if (!owned.has(p) && p !== LAYOUT_PATH) out[p] = t
  const place = (key: string, kind: Kind | 'meta', id: string, unchanged: boolean, render: () => string) => {
    const oldPath = old?.sources[key]
    if (oldPath && unchanged) {
      out[oldPath] = prev![oldPath]
      return
    }
    let path = oldPath ?? defaultPath(kind, id)
    for (let n = 2; !oldPath && path in out; n++) path = defaultPath(kind, `${id}-${n}`)
    out[path] = render()
  }
  place('meta/meta', 'meta', 'meta', !!old?.doc && same(old.doc.meta, doc.meta), () => renderMeta(doc.meta))
  for (const kind of KINDS) {
    for (const e of doc[kind] as Entity[]) {
      const before = old?.doc ? (old.doc[kind] as Entity[]).find((x) => x.id === e.id) : undefined
      // 地图坐标不在实体文件里，比较时去掉
      const strip = (x: Entity | undefined) => (x && kind === 'locations' ? { ...x, map: undefined } : x)
      place(`${kind}/${e.id}`, kind, e.id, !!before && same(strip(before), strip(e)), () => renderEntity(kind, e))
    }
  }
  const layout = renderLayout(doc)
  if (layout) {
    const keepOld = prev?.[LAYOUT_PATH] && old?.doc && same(renderLayout(old.doc), layout)
    out[LAYOUT_PATH] = keepOld ? prev![LAYOUT_PATH] : layout
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

/** 只比较实体集合（不看数组顺序）：文件夹里的顺序由路径决定 */
export function normalizeDoc(doc: WorldDoc): WorldDoc {
  const by = <T extends { id: string }>(xs: T[]) => [...xs].sort((a, b) => a.id.localeCompare(b.id))
  return { ...doc, locations: by(doc.locations), npcs: by(doc.npcs), items: by(doc.items), quests: by(doc.quests), lore: by(doc.lore), investigators: by(doc.investigators) }
}
