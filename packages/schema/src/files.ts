// 作品的存盘形式：一个文件夹。沿用 quest-graph 的目录、frontmatter 和 id 约定（不用它的节点/线索模型）。
//
//   module.md                     type: module     元信息；## 前情 / ## 开场 / ## 仅 KP
//   world/places/<id>.md          type: place      出口在 frontmatter；## 玩家可见 / ## 仅 KP
//   world/characters/<id>.md      type: character  at = 开局地点；## 玩家可见 / ## 仅 KP
//   world/items/<id>.md           type: item       at = 地点或 NPC 的 id，或 player；## 玩家可见 / ## 仅 KP
//   quests/<id>.md                type: quest      ## 玩家可见 / ## 步骤 / ## 仅 KP
//   lore/<id>.md                  type: lore       正文就是内容
//   investigators/<id>.md         type: investigator 数值在 frontmatter（键是规则包的角色变量），正文是背景
//   rules/rules.md                type: rules      规则包名在 frontmatter（name），正文是给 KP 的规则说明
//   rules/vars/<id>.md            type: var        变量声明在 frontmatter，正文是更新规则（给 KP 看）
//   rules/tools/<id>.js           /*--- type: tool ---*/   KP 能调用的工具：开头的注释块是 YAML（说明、参数），其余是代码
//   rules/hooks/<id>.js           /*--- type: hook ---*/   自动运行的脚本（on: turn_end / time / enter）
//   rules/lib/<id>.js             /*--- type: lib ---*/    所有脚本共用的函数
//   pages/<id>.html               <!--- type: page ---> 页面：开头的注释块是 YAML（名字、类型、说明），其余是 HTML
//   actions/<id>.md               type: action     条件、效果在 frontmatter；正文是说明
//   triggers/<id>.md              type: trigger    条件、到点时间、效果在 frontmatter；正文是说明
//   assets/<id>.md                type: asset      素材的元信息（文件名、hash、提示词）；图片本体是旁边的 assets/<file>
//   .studio/layout.json           编辑器地图坐标，只影响显示
//
// 解析器只看 frontmatter 的 type，目录名只是惯例。其他文件（reference/、以 _ 或 . 开头的、没有 frontmatter 的）原样保留。
// 纯函数，不碰文件系统，浏览器和服务端都能用。
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { z } from 'zod'

import { validate } from './changes'
import { type Action, type Asset, type Trigger, ENTITY_SCHEMA, type Entity, type Kind, KINDS, Meta, type Page, type Script, VarDef, WorldDoc } from './world'

/** 参数声明写进文件时去掉默认值（空说明、optional: false） */
const compactParams = (params: Script['params']) =>
  Object.fromEntries(Object.entries(params).map(([k, p]) => [k, Object.fromEntries(Object.entries(p).filter(([f, v]) => v !== undefined && !(f === 'description' && v === '') && !(f === 'optional' && v === false)))]))

/** 路径（相对模组根目录，用 /）→ 文本 */
export type FileTree = Record<string, string>

export interface FileIssue {
  level: 'error' | 'warn'
  path: string
  line?: number
  message: string
}

const TYPE_OF: Record<Kind, string> = { locations: 'place', npcs: 'character', items: 'item', quests: 'quest', lore: 'lore', investigators: 'investigator', vars: 'var', scripts: 'script', pages: 'page', actions: 'action', triggers: 'trigger', assets: 'asset' }
const KIND_OF: Record<string, Kind> = { ...Object.fromEntries(Object.entries(TYPE_OF).map(([k, t]) => [t, k as Kind])), tool: 'scripts', hook: 'scripts', lib: 'scripts' }
const DIR: Record<Kind, string> = { locations: 'world/places', npcs: 'world/characters', items: 'world/items', quests: 'quests', lore: 'lore', investigators: 'investigators', vars: 'rules/vars', scripts: 'rules/tools', pages: 'pages', actions: 'actions', triggers: 'triggers', assets: 'assets' }
const SCRIPT_DIR = { tool: 'rules/tools', hook: 'rules/hooks', lib: 'rules/lib' } as const
export const LAYOUT_PATH = '.studio/layout.json'
export const RULES_PATH = 'rules/rules.md'
export const defaultPath = (kind: Kind | 'meta', id: string, scriptKind?: keyof typeof SCRIPT_DIR) =>
  kind === 'meta' ? 'module.md' : kind === 'scripts' ? `${SCRIPT_DIR[scriptKind ?? 'tool']}/${id}.js` : kind === 'pages' ? `pages/${id}.html` : `${DIR[kind]}/${id}.md`

/** 各类型正文里允许的二级标题 → 字段 */
const SECTIONS: Partial<Record<Kind | 'meta', Record<string, string>>> = {
  meta: { 前情: 'premise', 开场: 'opening', 角色引导: 'guide', '仅 KP': 'kp' },
  locations: { 玩家可见: 'public', '仅 KP': 'kp' },
  npcs: { 玩家可见: 'public', '仅 KP': 'kp' },
  items: { 玩家可见: 'public', '仅 KP': 'kp' },
  quests: { 玩家可见: 'public', 步骤: 'steps', '仅 KP': 'kp' },
  assets: { 提示词: 'prompt', 画面: 'alt' },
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

// 脚本文件：开头一个 /*--- … ---*\/ 注释块是 YAML，其余是代码
function splitJsHeader(text: string): Parsed | null | { error: string; line: number } {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!src.startsWith('/*---\n')) return null
  const end = src.indexOf('\n---*/')
  if (end < 0) return { error: '开头的 /*--- 注释块没有结束的 ---*/', line: 1 }
  const yamlText = src.slice(6, end + 1)
  try {
    const fm = parseYaml(yamlText) ?? {}
    if (typeof fm !== 'object' || Array.isArray(fm)) return { error: '开头的注释块必须是「键: 值」的形式', line: 2 }
    const after = src.indexOf('\n', end + 6)
    const body = after < 0 ? '' : src.slice(after + 1).replace(/^\n/, '')
    return { fm: fm as Record<string, unknown>, body, bodyLine: src.slice(0, after + 1).split('\n').length }
  } catch (e) {
    const line = (e as { linePos?: { line: number }[] }).linePos?.[0]?.line
    return { error: `开头的注释块不是合法的 YAML：${(e as Error).message.split('\n')[0]}`, line: line ? line + 1 : 2 }
  }
}

// 页面文件：开头一个 <!--- … ---> 注释块是 YAML，其余是 HTML
function splitHtmlHeader(text: string): Parsed | null | { error: string; line: number } {
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  if (!src.startsWith('<!---\n')) return null
  const end = src.indexOf('\n--->')
  if (end < 0) return { error: '开头的 <!--- 注释块没有结束的 --->', line: 1 }
  const yamlText = src.slice(6, end + 1)
  try {
    const fm = parseYaml(yamlText) ?? {}
    if (typeof fm !== 'object' || Array.isArray(fm)) return { error: '开头的注释块必须是「键: 值」的形式', line: 2 }
    const after = src.indexOf('\n', end + 5)
    const body = after < 0 ? '' : src.slice(after + 1).replace(/^\n/, '')
    return { fm: fm as Record<string, unknown>, body, bodyLine: src.slice(0, after + 1).split('\n').length }
  } catch (e) {
    const line = (e as { linePos?: { line: number }[] }).linePos?.[0]?.line
    return { error: `开头的注释块不是合法的 YAML：${(e as Error).message.split('\n')[0]}`, line: line ? line + 1 : 2 }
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
  const raw: Record<Kind, Record<string, unknown>[]> = { locations: [], npcs: [], items: [], quests: [], lore: [], investigators: [], vars: [], scripts: [], pages: [], actions: [], triggers: [], assets: [] }
  let meta: Record<string, unknown> | null = null
  let rules: { ruleset: string; rules: string; terms?: Record<string, unknown> } | null = null
  const itemAt: { path: string; rec: Record<string, unknown>; at: string }[] = []
  const seen = new Map<string, string>()
  const paths = Object.keys(files).filter((p) => /\.(md|js|html)$/.test(p) && !skipped(p)).sort((a, b) => a.localeCompare(b))

  for (const path of paths) {
    const isJs = path.endsWith('.js')
    const isHtml = path.endsWith('.html')
    const sp = isJs ? splitJsHeader(files[path]) : isHtml ? splitHtmlHeader(files[path]) : splitFrontmatter(files[path])
    if (sp === null) {
      if (isJs) issues.push({ level: 'warn', path, line: 1, message: '脚本文件开头没有 /*--- … ---*/ 说明块，这个文件会被忽略' })
      continue
    }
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
    if (type === 'rules') {
      if (rules) {
        issues.push({ level: 'error', path, line: 1, message: `模组只能有一个 type: rules 的文件（已经有 ${sources['rules/rules']}）` })
        continue
      }
      sources['rules/rules'] = path
      rules = { ruleset: str(fm.name) ?? '', rules: body.trim(), ...(fm.terms && typeof fm.terms === 'object' ? { terms: fm.terms as Record<string, unknown> } : {}) }
      continue
    }
    const kind: Kind | 'meta' | undefined = type === 'module' ? 'meta' : KIND_OF[type]
    if (kind === 'scripts' && !isJs) {
      issues.push({ level: 'error', path, line: 1, message: '脚本要写成 .js 文件（开头用 /*--- … ---*/ 写说明）' })
      continue
    }
    if (!kind) {
      issues.push({ level: 'warn', path, line: 1, message: `不认识的 type「${type}」，这个文件会被忽略` })
      continue
    }
    if ((kind === 'pages') !== isHtml) {
      issues.push({ level: 'error', path, line: 1, message: kind === 'pages' ? '页面要写成 .html 文件（开头用 <!--- … ---> 写说明）' : '.html 文件只能是页面（type: page）' })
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
      const base = path.split('/').pop()!.replace(/\.(md|js|html)$/, '')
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
        ...(str(fm.cover) ? { cover: str(fm.cover) } : {}),
        ...(fm.party !== undefined ? { party: fm.party } : {}),
        premise: sec.premise ?? '',
        opening: sec.opening ?? '',
        guide: sec.guide ?? '',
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
    } else if (kind === 'npcs') rec = { id, name: title, title: str(fm.role) ?? '', location: str(fm.at) ?? null, known: fm.known === true, public: sec.public ?? '', kp: sec.kp ?? '' }
    else if (kind === 'items') {
      rec = { id, name: title, public: sec.public ?? '', kp: sec.kp ?? '', at: { kind: 'nowhere' } }
      const at = str(fm.at)
      if (at === 'player') rec.at = { kind: 'player' }
      else if (at) itemAt.push({ path, rec, at })
    } else if (kind === 'quests') rec = { id, name: title, public: sec.public ?? '', kp: sec.kp ?? '', steps: listItems(sec.steps ?? ''), startActive: fm.start_active ?? false }
    else if (kind === 'lore') rec = { id, title, keys: fm.keys ?? [], always: fm.always ?? false, visibility: fm.visibility === 'kp' ? 'gm' : (fm.visibility ?? 'gm'), when: fm.when ?? [], scan: fm.scan, content: body.trim() }
    else if (kind === 'pages') rec = { id, name: title, kind: fm.kind, npc: str(fm.npc) ?? null, members: fm.members ?? [], place: str(fm.place) ?? null, start: fm.start === true, description: str(fm.description)?.trim() ?? '', minutes: fm.minutes ?? 0, html: body.replace(/\s+$/, '') }
    else if (kind === 'actions') rec = { id, name: title, once: fm.once === true, by: fm.by ?? ['player'], manual: fm.manual === true, params: fm.params ?? {}, when: fm.when ?? [], effects: fm.effects ?? [], description: body.trim() }
    else if (kind === 'triggers') rec = { id, name: title, once: fm.once !== false, every: fm.every ?? null, when: fm.when ?? [], at: fm.at === undefined || fm.at === null ? null : String(fm.at), effects: fm.effects ?? [], description: body.trim() }
    else if (kind === 'assets') rec = { id, name: title, file: str(fm.file), mime: fm.mime, hash: str(fm.hash), width: fm.width, height: fm.height, ...(fm.layer ? { layer: fm.layer } : {}), prompt: sec.prompt ?? '', alt: sec.alt ?? '' }
    else if (kind === 'vars')
      rec = {
        id,
        name: title,
        scope: fm.scope,
        type: fm.value_type,
        initial: fm.initial,
        copy: fm.copy,
        min: fm.min,
        max: fm.max,
        maxVar: fm.max_var,
        visibility: fm.visibility,
        display: fm.display,
        barMax: fm.bar_max,
        context: fm.context,
        format: fm.format,
        kpEditable: fm.kp_editable,
        description: body.trim(),
      }
    else if (kind === 'scripts')
      rec = { id, name: title, kind: type === 'script' ? fm.kind : type, description: str(fm.description)?.trim() ?? '', params: fm.params ?? {}, ...(fm.host === false ? { host: false } : {}), label: fm.label, on: fm.on, code: body.replace(/\s+$/, '') }
    else {
      const RESERVED = new Set(['id', 'type', 'title', 'occupation', 'age', 'items'])
      rec = {
        id,
        name: title,
        occupation: str(fm.occupation) ?? '',
        age: fm.age,
        public: body.trim(),
        values: Object.fromEntries(Object.entries(fm).filter(([k]) => !RESERVED.has(k))),
        items: fm.items ?? [],
      }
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
    if (rules) Object.assign(meta, rules)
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

const META_FIELD: Record<string, string> = { title: 'title', startLocation: 'start', startDay: 'start_day', startHour: 'start_hour', cover: 'cover', party: 'party' }
function fieldName(kind: Kind, path: PropertyKey[]): string {
  const f = String(path[0] ?? '')
  const map: Record<string, string> = { name: 'title', title: kind === 'npcs' ? 'role' : 'title', location: 'at', startActive: 'start_active', type: kind === 'vars' ? 'value_type' : 'type', maxVar: 'max_var', kpEditable: 'kp_editable', barMax: 'bar_max' }
  return [map[f] ?? f, ...path.slice(1).map(String)].join('.')
}

// ---------- 序列化 ----------

const yaml = (o: Record<string, unknown>) => stringifyYaml(o, { lineWidth: 0 }).trimEnd()
const section = (name: string, text: string) => (text.trim() ? `## ${name}\n\n${text.trim()}\n` : '')
const file = (fm: Record<string, unknown>, body: string) => `---\n${yaml(fm)}\n---\n${body.trim() ? `\n${body.trim()}\n` : ''}`

export function renderRules(m: Meta): string {
  const terms = Object.fromEntries(Object.entries(m.terms ?? {}).filter(([, v]) => v))
  return file({ type: 'rules', name: m.ruleset ?? '', ...(Object.keys(terms).length ? { terms } : {}) }, m.rules)
}
const jsFile = (fm: Record<string, unknown>, code: string) => `/*---\n${yaml(fm)}\n---*/\n${code.trim() ? `\n${code.replace(/\s+$/, '')}\n` : ''}`

export function renderMeta(m: Meta): string {
  return file(
    { id: 'module', type: 'module', title: m.title, ...(m.subtitle ? { subtitle: m.subtitle } : {}), start: m.startLocation, start_day: m.startDay, start_hour: m.startHour, ...(m.cover ? { cover: m.cover } : {}), ...(m.party && m.party > 1 ? { party: m.party } : {}) },
    [section('前情', m.premise), section('开场', m.opening), section('角色引导', m.guide), section('仅 KP', m.kp)].filter(Boolean).join('\n'),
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
    return file({ id: n.id, type, title: n.name, ...(n.title ? { role: n.title } : {}), ...(n.location ? { at: n.location } : {}), ...(n.known ? { known: true } : {}) }, pk(n))
  }
  if (kind === 'items') {
    const i = e as Extract<Entity, { at: { kind: string } }>
    const at = i.at.kind === 'player' ? 'player' : i.at.kind === 'nowhere' ? undefined : i.at.id
    return file({ id: i.id, type, title: i.name, ...(at ? { at } : {}) }, pk(i))
  }
  if (kind === 'quests') {
    const q = e as Extract<Entity, { steps: unknown }>
    return file({ id: q.id, type, title: q.name, ...(q.startActive ? { start_active: true } : {}) }, pk(q, [section('步骤', q.steps.map((s) => `- ${s}`).join('\n'))]))
  }
  if (kind === 'lore') {
    const x = e as Extract<Entity, { keys: unknown }>
    return file(
      {
        id: x.id,
        type,
        title: x.title,
        ...(x.keys.length ? { keys: x.keys } : {}),
        ...(x.always ? { always: true } : {}),
        ...(x.visibility !== 'gm' ? { visibility: x.visibility } : {}),
        ...(x.when.length ? { when: x.when } : {}),
        ...(x.scan !== 'recent' ? { scan: x.scan } : {}),
      },
      x.content,
    )
  }
  if (kind === 'pages') {
    const p = e as Page
    const fm = { id: p.id, type, title: p.name, kind: p.kind, ...(p.npc ? { npc: p.npc } : {}), ...(p.members.length ? { members: p.members } : {}), ...(p.place ? { place: p.place } : {}), ...(p.start ? { start: true } : {}), ...(p.minutes ? { minutes: p.minutes } : {}), ...(p.description ? { description: p.description } : {}) }
    return `<!---\n${yaml(fm)}\n--->\n${p.html.trim() ? `\n${p.html.replace(/\s+$/, '')}\n` : ''}`
  }
  if (kind === 'actions') {
    const a = e as Action
    return file({ id: a.id, type, title: a.name, ...(a.once ? { once: true } : {}), ...(a.by.length === 1 && a.by[0] === 'player' ? {} : { by: a.by }), ...(a.manual ? { manual: true } : {}), ...(Object.keys(a.params).length ? { params: compactParams(a.params) } : {}), ...(a.when.length ? { when: a.when } : {}), ...(a.effects.length ? { effects: a.effects } : {}) }, a.description)
  }
  if (kind === 'triggers') {
    const t = e as Trigger
    return file({ id: t.id, type, title: t.name, ...(t.once ? {} : { once: false }), ...(t.at ? { at: t.at } : {}), ...(t.every ? { every: t.every } : {}), ...(t.when.length ? { when: t.when } : {}), ...(t.effects.length ? { effects: t.effects } : {}) }, t.description)
  }
  if (kind === 'assets') {
    const a = e as Asset
    return file(
      { id: a.id, type, title: a.name, file: a.file, mime: a.mime, hash: a.hash, ...(a.width ? { width: a.width } : {}), ...(a.height ? { height: a.height } : {}), ...(a.layer ? { layer: a.layer } : {}) },
      [section('提示词', a.prompt), section('画面', a.alt)].filter(Boolean).join('\n'),
    )
  }
  if (kind === 'vars') {
    const v = e as VarDef
    const def = VarDef.parse({ id: v.id, name: v.name })
    const opt = (k: keyof VarDef, key: string) => (v[k] !== undefined && JSON.stringify(v[k]) !== JSON.stringify(def[k]) ? { [key]: v[k] } : {})
    return file(
      {
        id: v.id,
        type,
        title: v.name,
        scope: v.scope,
        value_type: v.type,
        ...opt('initial', 'initial'),
        ...opt('copy', 'copy'),
        ...opt('min', 'min'),
        ...opt('max', 'max'),
        ...opt('maxVar', 'max_var'),
        ...opt('visibility', 'visibility'),
        ...opt('display', 'display'),
        ...opt('barMax', 'bar_max'),
        ...opt('context', 'context'),
        ...opt('format', 'format'),
        ...opt('kpEditable', 'kp_editable'),
      },
      v.description,
    )
  }
  if (kind === 'scripts') {
    const x = e as Script
    return jsFile(
      {
        id: x.id,
        type: x.kind,
        title: x.name,
        ...(x.on ? { on: x.on } : {}),
        ...(x.label ? { label: x.label } : {}),
        ...(x.kind === 'tool' && x.host === false ? { host: false } : {}),
        ...(x.description ? { description: x.description } : {}),
        ...(Object.keys(x.params).length ? { params: compactParams(x.params) } : {}),
      },
      x.code,
    )
  }
  const v = e as Extract<Entity, { occupation: unknown }>
  // 角色卡数值直接写在 frontmatter（hp、san、skills……），和旧格式一致
  return file(
    {
      id: v.id,
      type,
      title: v.name,
      ...(v.occupation ? { occupation: v.occupation } : {}),
      ...(v.age !== undefined ? { age: v.age } : {}),
      ...(v.items.length ? { items: v.items } : {}),
      ...v.values,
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
    const sk = kind === 'scripts' ? (doc.scripts.find((x) => x.id === id)?.kind ?? 'tool') : undefined
    let path = oldPath ?? defaultPath(kind, id, sk)
    for (let n = 2; !oldPath && path in out; n++) path = defaultPath(kind, `${id}-${n}`, sk)
    out[path] = render()
  }
  const metaOnly = (m: Meta) => ({ ...m, ruleset: undefined, rules: undefined, terms: undefined })
  place('meta/meta', 'meta', 'meta', !!old?.doc && same(metaOnly(old.doc.meta), metaOnly(doc.meta)), () => renderMeta(doc.meta))
  if (doc.meta.ruleset !== undefined) {
    const oldPath = old?.sources['rules/rules']
    const unchanged = !!old?.doc && old.doc.meta.ruleset === doc.meta.ruleset && old.doc.meta.rules === doc.meta.rules && same(old.doc.meta.terms ?? {}, doc.meta.terms ?? {})
    out[oldPath ?? RULES_PATH] = oldPath && unchanged ? prev![oldPath] : renderRules(doc.meta)
  }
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
  return {
    ...doc,
    locations: by(doc.locations),
    npcs: by(doc.npcs),
    items: by(doc.items),
    quests: by(doc.quests),
    lore: by(doc.lore),
    investigators: by(doc.investigators),
    vars: by(doc.vars),
    scripts: by(doc.scripts),
    pages: by(doc.pages),
    actions: by(doc.actions),
    triggers: by(doc.triggers),
    assets: by(doc.assets),
  }
}
