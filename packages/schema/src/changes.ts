// 修改作品的唯一入口：Change（实体 + 字段级）。手改和 Agent 的修改都走这里，
// 所以校验、级联删除、diff、三路合并都只有一份实现。
import { z } from 'zod'

import { pageRefs, partCycle } from './pages'
import { ACTORS, type Condition, type Effect, ENTITY_SCHEMA, type Entity, entityName, findEntity, Id, KINDS, type Kind, locate, Meta, parseRef, refParams, WorldDoc } from './world'

const KindEnum = z.enum(KINDS)

export const Change = z.discriminatedUnion('op', [
  /** 新建或整体替换一个实体 */
  z.object({ op: z.literal('upsert'), kind: KindEnum, entity: z.record(z.string(), z.unknown()) }),
  /** 只改部分字段 */
  z.object({ op: z.literal('patch'), kind: KindEnum, id: Id, fields: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal('delete'), kind: KindEnum, id: Id }),
  z.object({ op: z.literal('meta'), fields: z.record(z.string(), z.unknown()) }),
  /**
   * 局部改一个文字字段（页面的 html、长说明）：old_text 在字段里必须正好出现一次。
   * 找不到（草稿已经被改过）或出现多次都拒绝，所以不会改错地方。
   */
  z.object({ op: z.literal('edit'), kind: KindEnum, id: Id, field: z.string().min(1), old_text: z.string().min(1), new_text: z.string() }),
])
export type Change = z.infer<typeof Change>

export interface Issue {
  level: 'error' | 'warn'
  ref?: { kind: Kind | 'meta'; id: string }
  message: string
}

export class ChangeError extends Error {}

/** 应用一组修改，返回新文档（不修改原文档）。任何一步不合法都抛 ChangeError。 */
export function applyChanges(doc: WorldDoc, changes: Change[]): WorldDoc {
  let next: WorldDoc = structuredClone(doc)
  for (const c of changes) next = applyOne(next, c)
  const parsed = WorldDoc.safeParse(next)
  if (!parsed.success) throw new ChangeError(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '))
  const errors = validate(parsed.data).filter((i) => i.level === 'error')
  if (errors.length) throw new ChangeError(errors.map((e) => e.message).join('；'))
  return parsed.data
}

function applyOne(doc: WorldDoc, c: Change): WorldDoc {
  if (c.op === 'meta') {
    // null = 去掉这个字段（撤回时恢复「原来没有」，例如没有叫法、没有规则包名）
    const merged: Record<string, unknown> = { ...doc.meta, ...c.fields }
    for (const [k, v] of Object.entries(c.fields)) if (v === null) delete merged[k]
    const parsed = Meta.safeParse(merged)
    if (!parsed.success) throw new ChangeError(`模组总览：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    return { ...doc, meta: parsed.data }
  }
  const list = doc[c.kind] as Entity[]
  if (c.op === 'edit') {
    const cur = list.find((e) => e.id === c.id) as Record<string, unknown> | undefined
    if (!cur) throw new ChangeError(`找不到要修改的 ${c.kind}/${c.id}`)
    const text = cur[c.field]
    if (typeof text !== 'string') throw new ChangeError(`${c.kind}/${c.id} 没有文字字段「${c.field}」`)
    const n = text.split(c.old_text).length - 1
    if (n === 0) throw new ChangeError(`${c.kind}/${c.id}.${c.field} 里找不到要替换的原文（草稿可能已经被改过，请重新读取后再改）`)
    if (n > 1) throw new ChangeError(`${c.kind}/${c.id}.${c.field} 里要替换的原文出现了 ${n} 次，请多带一些上下文让它唯一`)
    const i = text.indexOf(c.old_text)
    const next = text.slice(0, i) + c.new_text + text.slice(i + c.old_text.length)
    return { ...doc, [c.kind]: list.map((e) => (e.id === c.id ? { ...e, [c.field]: next } : e)) } as WorldDoc
  }
  if (c.op === 'delete') {
    if (!list.some((e) => e.id === c.id)) throw new ChangeError(`找不到要删除的 ${c.kind}/${c.id}`)
    return cascadeDelete({ ...doc, [c.kind]: list.filter((e) => e.id !== c.id) } as WorldDoc, c.id)
  }
  const schema = ENTITY_SCHEMA[c.kind] as z.ZodType<Entity>
  if (c.op === 'patch') {
    const cur = list.find((e) => e.id === c.id)
    if (!cur) throw new ChangeError(`找不到要修改的 ${c.kind}/${c.id}`)
    if ('id' in c.fields && c.fields.id !== c.id) throw new ChangeError('不能用 patch 修改 id')
    const parsed = schema.safeParse({ ...cur, ...c.fields })
    if (!parsed.success) throw new ChangeError(`${c.kind}/${c.id}：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    return { ...doc, [c.kind]: list.map((e) => (e.id === c.id ? parsed.data : e)) } as WorldDoc
  }
  const parsed = schema.safeParse(c.entity)
  if (!parsed.success) throw new ChangeError(`${c.kind}：${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const ent = parsed.data
  const other = locate(doc, ent.id)
  if (other && other.kind !== c.kind) throw new ChangeError(`id「${ent.id}」已被 ${other.kind} 使用`)
  const exists = list.some((e) => e.id === ent.id)
  return { ...doc, [c.kind]: exists ? list.map((e) => (e.id === ent.id ? ent : e)) : [...list, ent] } as WorldDoc
}

/** 删除实体后清理指向它的引用 */
function cascadeDelete(doc: WorldDoc, id: string): WorldDoc {
  return {
    ...doc,
    locations: doc.locations.map((l) => ({ ...l, exits: l.exits.filter((x) => x.to !== id) })),
    npcs: doc.npcs.map((n) => (n.location === id ? { ...n, location: null } : n)),
    items: doc.items.map((i) => ('id' in i.at && i.at.id === id ? { ...i, at: { kind: 'nowhere' as const } } : i)),
    investigators: doc.investigators.map((v) => ({ ...v, items: v.items.filter((x) => x !== id) })),
    pages: doc.pages.map((p) => ({ ...p, npc: p.npc === id ? null : p.npc, place: p.place === id ? null : p.place, members: p.members.filter((m) => m !== id) })),
    actions: doc.actions.map((a) => ({ ...a, by: a.by.filter((x) => x !== id), effects: dropPageRefs(a.effects, id) })),
    triggers: doc.triggers.map((t) => ({ ...t, effects: dropPageRefs(t.effects, id) })),
  }
}
/** 删掉一个页面后：提示不再显示在它上面；发到它上面的主动消息一并删掉 */
const dropPageRefs = (effects: Effect[], id: string): Effect[] =>
  effects.flatMap((e): Effect[] => (e.do === 'event' && e.pages.includes(id) ? [{ ...e, pages: e.pages.filter((p) => p !== id) }] : e.do === 'message' && e.page === id ? [] : e.do === 'move' && e.npc === id ? [] : e.do === 'move' && e.to === id ? [{ ...e, to: null }] : (e.do === 'show' && e.page === id) || (e.do === 'go' && e.to === id) || (e.do === 'script' && e.script === id) ? [] : [e]))
/** 效果里用到 id 没有（变量、物品、页面） */
/** 变量写法里有没有用到这个 id（变量本身，或 npc.<id>.x 里的角色） */
const refUses = (ref: string, id: string) => ref.split('.').includes(id)
const effectUses = (e: Effect, id: string) =>
  (e.do === 'move' && (e.npc === id || e.to === id)) ||
  ('var' in e && refUses(e.var, id)) ||
  ('item' in e && e.item === id) ||
  (e.do === 'event' && e.pages.includes(id)) ||
  (e.do === 'message' && e.page === id) ||
  (e.do === 'show' && e.page === id) ||
  (e.do === 'go' && e.to === id) ||
  (e.do === 'script' && e.script === id)

/** 条件里用到的 id 能不能解析：变量、动作（做过）、触发器（触发过） */
const condTargets = (doc: WorldDoc) => new Set([...doc.vars.map((v) => v.id), ...doc.actions.map((a) => a.id), ...doc.triggers.map((t) => t.id)])

/** 谁引用了这个 id（删除前给作者看） */
export function references(doc: WorldDoc, id: string): { kind: Kind; id: string; name: string; how: string }[] {
  const out: { kind: Kind; id: string; name: string; how: string }[] = []
  for (const l of doc.locations) if (l.exits.some((x) => x.to === id)) out.push({ kind: 'locations', id: l.id, name: l.name, how: '出口' })
  for (const n of doc.npcs) if (n.location === id) out.push({ kind: 'npcs', id: n.id, name: n.name, how: '所在地点' })
  for (const i of doc.items) if ('id' in i.at && i.at.id === id) out.push({ kind: 'items', id: i.id, name: i.name, how: '物品位置' })
  for (const v of doc.investigators) if (v.items.includes(id)) out.push({ kind: 'investigators', id: v.id, name: v.name, how: '随身物品' })
  for (const p of doc.pages) {
    const r = pageRefs(p.html)
    if (r.actions.some((x) => x.id === id)) out.push({ kind: 'pages', id: p.id, name: p.name, how: '页面里的动作' })
    if (r.pages.some((x) => x.id === id)) out.push({ kind: 'pages', id: p.id, name: p.name, how: '页面跳转' })
    if (r.assets.some((x) => x.id === id)) out.push({ kind: 'pages', id: p.id, name: p.name, how: '页面用的素材' })
    if (p.npc === id) out.push({ kind: 'pages', id: p.id, name: p.name, how: '对话对象' })
    if (p.members.includes(id)) out.push({ kind: 'pages', id: p.id, name: p.name, how: '群聊成员' })
    if (p.place === id) out.push({ kind: 'pages', id: p.id, name: p.name, how: '画面所属的地点' })
    if (r.parts.some((x) => x.id === id)) out.push({ kind: 'pages', id: p.id, name: p.name, how: '引用的片段' })
  }
  for (const x of doc.assets) if (x.layer?.of === id) out.push({ kind: 'assets', id: x.id, name: x.name, how: '图层的原图' })
  for (const a of doc.actions) {
    if (a.when.some((c) => refUses(c.var, id))) out.push({ kind: 'actions', id: a.id, name: a.name, how: '前置条件' })
    if (a.effects.some((e) => effectUses(e, id))) out.push({ kind: 'actions', id: a.id, name: a.name, how: '效果' })
    if (a.by.includes(id)) out.push({ kind: 'actions', id: a.id, name: a.name, how: '谁能做' })
  }
  for (const t of doc.triggers) {
    if (t.when.some((c) => refUses(c.var, id))) out.push({ kind: 'triggers', id: t.id, name: t.name, how: '条件' })
    if (t.effects.some((e) => effectUses(e, id))) out.push({ kind: 'triggers', id: t.id, name: t.name, how: '效果' })
  }
  for (const x of doc.lore) {
    if (x.when.some((c) => refUses(c.var, id))) out.push({ kind: 'lore', id: x.id, name: x.title, how: '使用条件' })
  }
  return out
}

export function validate(doc: WorldDoc): Issue[] {
  const issues: Issue[] = []
  const seen = new Map<string, Kind>()
  for (const kind of KINDS) {
    for (const e of doc[kind] as Entity[]) {
      if (seen.has(e.id)) issues.push({ level: 'error', ref: { kind, id: e.id }, message: `id「${e.id}」重复` })
      seen.set(e.id, kind)
    }
  }
  const isLoc = (id: string) => seen.get(id) === 'locations'
  if (!isLoc(doc.meta.startLocation)) issues.push({ level: 'error', ref: { kind: 'meta', id: 'meta' }, message: `开局地点「${doc.meta.startLocation}」不存在` })
  for (const l of doc.locations) {
    for (const x of l.exits) if (!isLoc(x.to)) issues.push({ level: 'error', ref: { kind: 'locations', id: l.id }, message: `${l.name} 的出口指向不存在的地点「${x.to}」` })
    if (!l.public.trim()) issues.push({ level: 'warn', ref: { kind: 'locations', id: l.id }, message: `${l.name} 还没有玩家可见描述` })
  }
  for (const n of doc.npcs) {
    if ((ACTORS as readonly string[]).includes(n.id)) issues.push({ level: 'error', ref: { kind: 'npcs', id: n.id }, message: `角色 id 不能是「${n.id}」：动作的「谁能做」里它有别的意思` })
    if (n.location && !isLoc(n.location)) issues.push({ level: 'error', ref: { kind: 'npcs', id: n.id }, message: `${n.name} 所在地点「${n.location}」不存在` })
    if (!n.kp.trim()) issues.push({ level: 'warn', ref: { kind: 'npcs', id: n.id }, message: `${n.name} 还没有 KP 说明，AI 只能凭玩家可见描述扮演` })
  }
  for (const i of doc.items) {
    if (i.at.kind === 'location' && !isLoc(i.at.id)) issues.push({ level: 'error', ref: { kind: 'items', id: i.id }, message: `${i.name} 放在不存在的地点「${i.at.id}」` })
    if (i.at.kind === 'npc' && seen.get(i.at.id) !== 'npcs') issues.push({ level: 'error', ref: { kind: 'items', id: i.id }, message: `${i.name} 在不存在的 NPC「${i.at.id}」身上` })
  }
  for (const v of doc.investigators)
    for (const it of v.items) if (seen.get(it) !== 'items') issues.push({ level: 'error', ref: { kind: 'investigators', id: v.id }, message: `${v.name} 的随身物品「${it}」不存在` })
  const targets = condTargets(doc)
  const varOf = (scope: 'character' | 'npc' | 'game', key: string) => doc.vars.some((v) => v.id === key && v.scope === scope)
  /** 变量写法的问题（null = 没问题）。params：这里能用的参数名；cond：条件里还能写动作、触发器 id */
  const refIssue = (r: string, params: string[], cond: boolean): string | null => {
    for (const p of refParams(r)) if (!params.includes(p)) return `「${r}」里的 {${p}} 不是这里的参数${params.length ? `（有：${params.join('、')}）` : '（这里没有参数）'}`
    const x = parseRef(r)
    if (refParams(x.key).length) return `「${r}」：变量名不能是参数`
    if (x.scope === 'npc') {
      if (!refParams(x.npc).length && seen.get(x.npc) !== 'npcs') return `「${r}」里的角色「${x.npc}」不存在`
      return varOf('npc', x.key) ? null : `「${r}」：规则里没有每个 NPC 一份（scope: npc）的变量「${x.key}」`
    }
    if (x.scope === 'player') return varOf('character', x.key) ? null : `「${r}」：规则里没有玩家角色的变量「${x.key}」`
    if (x.scope === 'game') return varOf('game', x.key) ? null : `「${r}」：规则里没有整局变量「${x.key}」`
    if (cond ? targets.has(x.key) : doc.vars.some((v) => v.id === x.key && v.scope !== 'npc')) return null
    return cond ? `引用了不存在的变量、动作或触发器「${r}」` : `要改的变量「${r}」不存在`
  }
  const condIssues = (conds: Condition[], ref: { kind: Kind; id: string }, what: string, params: string[] = []) => {
    for (const c of conds) {
      const m = refIssue(c.var, params, true)
      if (m) issues.push({ level: 'error', ref, message: `${what}的条件${m}` })
    }
  }
  const isPage = (id: string) => seen.get(id) === 'pages'
  for (const lo of doc.lore) {
    if (!lo.always && !lo.keys.length && !lo.when.length) issues.push({ level: 'warn', ref: { kind: 'lore', id: lo.id }, message: `世界书「${lo.title}」既不常驻、没有触发词，也没有使用条件，永远不会被注入` })
    condIssues(lo.when, { kind: 'lore', id: lo.id }, `世界书「${lo.title}」`)
  }
  // 页面：引用的动作、页面、素材都要存在；内联脚本语法正确
  for (const p of doc.pages) {
    const ref = { kind: 'pages' as const, id: p.id }
    if (p.kind === 'chat' && !p.members.length && (!p.npc || seen.get(p.npc) !== 'npcs')) issues.push({ level: 'error', ref, message: `对话页「${p.name}」要绑定一个存在的 NPC（群聊写 members）${p.npc ? `（「${p.npc}」不存在）` : ''}` })
    for (const m of p.members) if (seen.get(m) !== 'npcs') issues.push({ level: 'error', ref, message: `群聊「${p.name}」的成员「${m}」不存在` })
    if (p.place && p.kind !== 'scene') issues.push({ level: 'error', ref, message: `只有场景页能属于一个地点；「${p.name}」是${p.kind === 'chat' ? '对话页' : '片段'}` })
    if (p.place && seen.get(p.place) !== 'locations') issues.push({ level: 'error', ref, message: `场景页「${p.name}」所属的地点「${p.place}」不存在` })
    const twin = p.place ? doc.pages.find((q) => q.id !== p.id && q.place === p.place) : undefined
    if (twin && doc.pages.indexOf(twin) < doc.pages.indexOf(p)) issues.push({ level: 'error', ref, message: `地点「${p.place}」已经有场景页「${twin.name}」了：一个地点只有一个画面` })
    const r = pageRefs(p.html)
    for (const a of r.actions) if (seen.get(a.id) !== 'actions') issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${a.line} 行引用了不存在的动作「${a.id}」` })
    for (const g of r.pages) if (!isPage(g.id) && !isLoc(g.id)) issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${g.line} 行跳转到不存在的页面或地点「${g.id}」` })
    for (const g of r.pages) if (isPage(g.id) && doc.pages.find((x) => x.id === g.id)?.kind === 'part') issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${g.line} 行跳转到片段「${g.id}」：片段不能单独打开，只能用 <studio-part> 引用` })
    for (const x of r.parts) {
      const t = doc.pages.find((q) => q.id === x.id)
      if (!t) issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${x.line} 行引用了不存在的片段「${x.id}」` })
      else if (t.kind !== 'part') issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${x.line} 行用 <studio-part> 引用的「${t.name}」不是片段（kind 要是 part）` })
    }
    if (p.kind === 'part' && p.start) issues.push({ level: 'error', ref, message: `片段「${p.name}」不能当开局页面` })
    if (p.kind === 'part' && p.npc) issues.push({ level: 'warn', ref, message: `片段「${p.name}」绑定的对话对象不起作用（只有对话页才绑定 NPC）` })
    for (const a of r.assets) if (seen.get(a.id) !== 'assets') issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${a.line} 行用了不存在的素材「${a.id}」` })
    for (const e of r.syntax) issues.push({ level: 'error', ref, message: `页面「${p.name}」第 ${e.line} 行脚本有语法错误：${e.message}` })
    const els = new Map<string, number>()
    for (const e of r.elements) els.set(e.id, (els.get(e.id) ?? 0) + 1)
    for (const [el, n] of els) if (n > 1) issues.push({ level: 'warn', ref, message: `页面「${p.name}」里 data-el="${el}" 出现了 ${n} 次，编辑器定位元素时会混淆` })
    // 对话页留空时用平台的默认聊天外壳，不算空
    if (!p.html.trim() && p.kind !== 'chat') issues.push({ level: 'warn', ref, message: `页面「${p.name}」还是空的` })
  }
  if (doc.meta.cover && seen.get(doc.meta.cover) !== 'assets') issues.push({ level: 'error', ref: { kind: 'meta', id: 'meta' }, message: `封面用的素材「${doc.meta.cover}」不存在` })
  for (const x of doc.assets) if (x.layer && seen.get(x.layer.of) !== 'assets') issues.push({ level: 'error', ref: { kind: 'assets', id: x.id }, message: `图层「${x.name}」的原图「${x.layer.of}」不存在` })
  const cycle = partCycle(Object.fromEntries(doc.pages.filter((p) => p.kind === 'part').map((p) => [p.id, p.html])))
  if (cycle) issues.push({ level: 'error', ref: { kind: 'pages', id: cycle[0] }, message: `片段循环引用：${cycle.join(' → ')}` })
  if (doc.pages.filter((p) => p.start).length > 1) issues.push({ level: 'error', ref: { kind: 'meta', id: 'meta' }, message: `只能有一个开局页面（现在是 ${doc.pages.filter((p) => p.start).map((p) => p.name).join('、')}）` })
  const idOk = (id: string, params: string[], kind: Kind) => (refParams(id).length ? refParams(id).every((p) => params.includes(p)) : seen.get(id) === kind)
  const effectIssues = (effects: Effect[], ref: { kind: Kind; id: string }, what: string, params: string[] = []) => {
    for (const e of effects) {
      if (e.do === 'set' || e.do === 'add') {
        const m = refIssue(e.var, params, false)
        if (m) issues.push({ level: 'error', ref, message: `${what}：${m}` })
        if (e.roll !== undefined && !/^\s*-?(\d*d\d+|\d+)(\s*[+-]\s*(\d*d\d+|\d+))*\s*$/i.test(e.roll)) issues.push({ level: 'error', ref, message: `${what}：骰子「${e.roll}」看不懂（写成 1d6、2d6+1、1d4+1d4 这样）` })
        if (e.do === 'set' && typeof e.value === 'string') for (const p of refParams(e.value)) if (!params.includes(p)) issues.push({ level: 'error', ref, message: `${what}：值里的 {${p}} 不是这里的参数` })
      }
      if (e.do === 'event' || e.do === 'message') {
        const text = e.do === 'event' ? e.text : `${e.text}${e.prompt}`
        for (const p of refParams(text)) if (!params.includes(p)) issues.push({ level: 'error', ref, message: `${what}的文字里 {${p}} 不是这里的参数` })
      }
      if (e.do === 'go' && !idOk(e.to, params, 'locations')) issues.push({ level: 'error', ref, message: `${what}要让玩家角色走到不存在的地点「${e.to}」` })
      if (e.do === 'show' && e.page) {
        const pg = doc.pages.find((p) => p.id === e.page)
        if (!pg) issues.push({ level: 'error', ref, message: `${what}要打开不存在的页面「${e.page}」` })
        else if (pg.kind === 'part') issues.push({ level: 'error', ref, message: `${what}要打开片段「${pg.name}」：片段不能单独打开` })
        else if (pg.kind === 'scene' && pg.place) issues.push({ level: 'warn', ref, message: `${what}打开的「${pg.name}」是地点「${pg.place}」的画面，玩家看到的还是他所在地点的画面；要让人过去，用 go` })
      }
      if (e.do === 'script') {
        const sc = doc.scripts.find((x) => x.id === e.script)
        if (!sc) issues.push({ level: 'error', ref, message: `${what}要运行不存在的脚本「${e.script}」` })
        else if (sc.kind !== 'tool') issues.push({ level: 'error', ref, message: `${what}只能运行 kind 为 tool 的脚本，「${sc.name}」是 ${sc.kind}` })
      }
      if ((e.do === 'give' || e.do === 'take') && seen.get(e.item) !== 'items') issues.push({ level: 'error', ref, message: `${what}用到的物品「${e.item}」不存在` })
      if (e.do === 'event') for (const p of e.pages) if (!isPage(p)) issues.push({ level: 'error', ref, message: `${what}的提示要显示在不存在的页面「${p}」` })
      if (e.do === 'message') {
        const pg = doc.pages.find((p) => p.id === e.page)
        if (!pg) issues.push({ level: 'error', ref, message: `${what}要在不存在的页面「${e.page}」上发消息` })
        else if (pg.kind !== 'chat' && !(pg.kind === 'scene' && pg.place)) issues.push({ level: 'error', ref, message: `${what}要在「${pg.name}」上发消息，但它不是对话页，也不是属于地点的场景页` })
        if (!e.text.trim() && !e.prompt.trim()) issues.push({ level: 'error', ref, message: `${what}的主动消息要写 text（原样发出）或 prompt（让主持人写）` })
      }
      if (e.do === 'move' && !idOk(e.npc, params, 'npcs')) issues.push({ level: 'error', ref, message: `${what}要移动的角色「${e.npc}」不存在` })
      if (e.do === 'move' && e.to && !idOk(e.to, params, 'locations')) issues.push({ level: 'error', ref, message: `${what}要把角色移到不存在的地点「${e.to}」` })
      if (e.do === 'time' && !e.minutes && e.toHour === undefined) issues.push({ level: 'error', ref, message: `${what}推进时间要写 minutes 或 toHour` })
    }
  }
  for (const a of doc.actions) {
    const ref = { kind: 'actions' as const, id: a.id }
    const params = Object.keys(a.params)
    condIssues(a.when, ref, `动作「${a.name}」`, params)
    effectIssues(a.effects, ref, `动作「${a.name}」`, params)
    for (const [k, p] of Object.entries(a.params)) if (p.type === 'enum' && !p.values?.length) issues.push({ level: 'error', ref, message: `动作「${a.name}」的参数 ${k} 是选项，要写 values` })
    for (const who of a.by) if (!(ACTORS as readonly string[]).includes(who) && seen.get(who) !== 'npcs') issues.push({ level: 'error', ref, message: `动作「${a.name}」的「谁能做」里有不存在的角色「${who}」（玩家写 player，任何 NPC 写 npc，主持人写 host）` })
    if (!a.by.length) issues.push({ level: 'error', ref, message: `动作「${a.name}」没有人能做：「谁能做」至少写一个（玩家写 player）` })
  }
  for (const t of doc.triggers) {
    const ref = { kind: 'triggers' as const, id: t.id }
    condIssues(t.when, ref, `触发器「${t.name}」`)
    effectIssues(t.effects, ref, `触发器「${t.name}」`)
    if (t.every && !t.at) issues.push({ level: 'error', ref, message: `触发器「${t.name}」每天重复，要写 at（几点）` })
    if (!t.when.length && !t.at) issues.push({ level: 'warn', ref, message: `触发器「${t.name}」没有条件也没有时间，开局后第一次检查就会触发` })
    if (!t.effects.length) issues.push({ level: 'warn', ref, message: `触发器「${t.name}」还没有效果` })
  }
  if (!doc.investigators.length) issues.push({ level: 'warn', message: '还没有调查员，试玩时无法选择角色' })
  // 一个隐藏出口都没有：玩家一开局就能在出口列表里看到所有去处，主持人也会直接带他过去
  if (doc.locations.length >= 4 && isLoc(doc.meta.startLocation) && !doc.locations.some((l) => l.exits.some((x) => x.hidden)))
    issues.push({
      level: 'warn',
      ref: { kind: 'meta', id: 'meta' },
      message: '所有出口都是公开的：玩家一开局就能看到并走到每个地点。要靠线索才能找到的地方（查到地址、跟踪到的据点），把通往它的出口设成隐藏',
    })
  return issues
}

// ---------- diff ----------

export interface FieldDiff {
  field: string
  before: unknown
  after: unknown
}
export interface EntityDiff {
  kind: Kind | 'meta'
  id: string
  name: string
  type: 'added' | 'removed' | 'changed'
  fields: FieldDiff[]
}

type Rec = Record<string, unknown>
const key = (kind: string, id: string) => `${kind}/${id}`

function flatten(doc: WorldDoc): Map<string, { kind: Kind | 'meta'; id: string; rec: Rec }> {
  const m = new Map<string, { kind: Kind | 'meta'; id: string; rec: Rec }>()
  m.set(key('meta', 'meta'), { kind: 'meta', id: 'meta', rec: doc.meta as unknown as Rec })
  for (const kind of KINDS) for (const e of doc[kind] as Entity[]) m.set(key(kind, e.id), { kind, id: e.id, rec: e as unknown as Rec })
  return m
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function fieldDiffs(a: Rec, b: Rec): FieldDiff[] {
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return fields.filter((f) => !same(a[f], b[f])).map((f) => ({ field: f, before: a[f], after: b[f] }))
}

const recName = (kind: Kind | 'meta', rec: Rec) => (kind === 'meta' ? '模组总览' : entityName(rec as unknown as Entity))

export function diffDocs(before: WorldDoc, after: WorldDoc): EntityDiff[] {
  const a = flatten(before)
  const b = flatten(after)
  const out: EntityDiff[] = []
  for (const [k, x] of b) {
    const y = a.get(k)
    if (!y) out.push({ kind: x.kind, id: x.id, name: recName(x.kind, x.rec), type: 'added', fields: fieldDiffs({}, x.rec) })
    else {
      const fields = fieldDiffs(y.rec, x.rec)
      if (fields.length) out.push({ kind: x.kind, id: x.id, name: recName(x.kind, x.rec), type: 'changed', fields })
    }
  }
  for (const [k, y] of a) if (!b.has(k)) out.push({ kind: y.kind, id: y.id, name: recName(y.kind, y.rec), type: 'removed', fields: [] })
  return out
}

/**
 * 撤回用：把 after 变回 before 的一组修改。只碰这次改到的实体和字段，之后别的提案改的其他字段不受影响。
 * 顺序：先恢复被删的实体（出口等引用要指向它），再改回字段，最后删掉新增的。
 */
export function inverseChanges(before: WorldDoc, after: WorldDoc): Change[] {
  const diff = diffDocs(before, after)
  const entity = (kind: Kind, id: string) => findEntity(before, kind, id) as unknown as Record<string, unknown>
  const restore: Change[] = []
  const revert: Change[] = []
  const drop: Change[] = []
  for (const d of diff) {
    if (d.kind === 'meta') {
      revert.push({ op: 'meta', fields: Object.fromEntries(d.fields.map((f) => [f.field, f.before === undefined ? null : f.before])) })
      continue
    }
    if (d.type === 'removed') restore.push({ op: 'upsert', kind: d.kind, entity: entity(d.kind, d.id) })
    else if (d.type === 'added') drop.push({ op: 'delete', kind: d.kind, id: d.id })
    // 原来没有的可选字段（undefined）存不进 JSON：整个实体换回去
    else if (d.fields.some((f) => f.before === undefined)) revert.push({ op: 'upsert', kind: d.kind, entity: entity(d.kind, d.id) })
    else revert.push({ op: 'patch', kind: d.kind, id: d.id, fields: Object.fromEntries(d.fields.map((f) => [f.field, f.before])) })
  }
  return [...restore, ...revert, ...drop]
}

// ---------- 三路合并（字段级） ----------

export interface Conflict {
  kind: Kind | 'meta'
  id: string
  name: string
  /** '*' 表示整个实体：一边删了、另一边改了 */
  field: string
  base: unknown
  ours: unknown
  theirs: unknown
}
export type Resolution = 'ours' | 'theirs'
export const conflictKey = (c: { kind: string; id: string; field: string }) => `${c.kind}/${c.id}/${c.field}`

/**
 * base：草稿的起点；ours：主线当前版本；theirs：草稿。
 * 两边改了不同字段 → 自动合并；同一字段改得不一样 → 冲突，按 resolutions 取舍（缺省取 ours）。
 */
export function merge3(base: WorldDoc, ours: WorldDoc, theirs: WorldDoc, resolutions: Record<string, Resolution> = {}): { doc: WorldDoc; conflicts: Conflict[] } {
  const B = flatten(base)
  const O = flatten(ours)
  const T = flatten(theirs)
  const conflicts: Conflict[] = []
  const result = new Map<string, { kind: Kind | 'meta'; id: string; rec: Rec } | null>()
  const keys = [...new Set([...O.keys(), ...T.keys(), ...B.keys()])]
  for (const k of keys) {
    const b = B.get(k)
    const o = O.get(k)
    const t = T.get(k)
    const pick = (field: string, name: string, kind: Kind | 'meta', id: string, bv: unknown, ov: unknown, tv: unknown): Resolution => {
      const c: Conflict = { kind, id, name, field, base: bv, ours: ov, theirs: tv }
      conflicts.push(c)
      return resolutions[conflictKey(c)] ?? 'ours'
    }
    if (!b) {
      // 双方新增
      if (o && t && !same(o.rec, t.rec)) {
        const fields: Rec = { ...o.rec }
        for (const f of new Set([...Object.keys(o.rec), ...Object.keys(t.rec)]))
          if (!same(o.rec[f], t.rec[f]) && pick(f, recName(o.kind, o.rec), o.kind, o.id, undefined, o.rec[f], t.rec[f]) === 'theirs') fields[f] = t.rec[f]
        result.set(k, { ...o, rec: fields })
      } else result.set(k, o ?? t ?? null)
      continue
    }
    const oChanged = !o || !same(o.rec, b.rec)
    const tChanged = !t || !same(t.rec, b.rec)
    if (!tChanged) {
      result.set(k, o ?? null)
      continue
    }
    if (!oChanged) {
      result.set(k, t ?? null)
      continue
    }
    if (!o && !t) {
      result.set(k, null)
      continue
    }
    if (!o || !t) {
      // 一边删、一边改
      const r = pick('*', recName(b.kind, b.rec), b.kind, b.id, b.rec, o?.rec ?? null, t?.rec ?? null)
      result.set(k, r === 'ours' ? (o ?? null) : (t ?? null))
      continue
    }
    const rec: Rec = { ...b.rec }
    for (const f of new Set([...Object.keys(b.rec), ...Object.keys(o.rec), ...Object.keys(t.rec)])) {
      const bv = b.rec[f]
      const ov = o.rec[f]
      const tv = t.rec[f]
      if (same(ov, tv)) rec[f] = ov
      else if (same(bv, ov)) rec[f] = tv
      else if (same(bv, tv)) rec[f] = ov
      else rec[f] = pick(f, recName(o.kind, o.rec), o.kind, o.id, bv, ov, tv) === 'ours' ? ov : tv
    }
    result.set(k, { ...o, rec })
  }
  // 组装：保持主线的顺序，草稿新增的接在后面
  const order = [...O.keys(), ...[...T.keys()].filter((k) => !O.has(k))]
  const doc = { meta: (result.get(key('meta', 'meta'))?.rec ?? ours.meta) as unknown } as Rec
  for (const kind of KINDS) doc[kind] = []
  for (const k of order) {
    const r = result.get(k)
    if (r && r.kind !== 'meta') (doc[r.kind] as unknown[]).push(r.rec)
  }
  return { doc: WorldDoc.parse(doc), conflicts }
}

export function entityLabel(doc: WorldDoc, kind: Kind, id: string): string {
  const e = findEntity(doc, kind, id)
  return e ? entityName(e) : id
}

// ---------- 提案的「基线」：提出时草稿里这些字段是什么样，接受时对不上就说明草稿已经变了 ----------

/** 一组修改碰到的字段：patch / edit 记到字段，upsert / delete 记整个实体（'*'），meta 记到字段 */
export function touchedKeys(changes: Change[]): string[] {
  const out = new Set<string>()
  for (const c of changes) {
    if (c.op === 'meta') for (const f of Object.keys(c.fields)) out.add(`meta/meta/${f}`)
    else if (c.op === 'patch') for (const f of Object.keys(c.fields)) out.add(`${c.kind}/${c.id}/${f}`)
    else if (c.op === 'edit') out.add(`${c.kind}/${c.id}/${c.field}`)
    else if (c.op === 'delete') out.add(`${c.kind}/${c.id}/*`)
    else out.add(`${c.kind}/${String(c.entity.id)}/*`)
  }
  return [...out]
}

/** 某个字段（或整个实体）现在的值，序列化成字符串；不存在是 null */
export function fieldValue(doc: WorldDoc, k: string): string | null {
  const [kind, id, field] = k.split('/')
  const rec = (kind === 'meta' ? doc.meta : findEntity(doc, kind as Kind, id)) as Record<string, unknown> | undefined
  if (!rec) return null
  const v = field === '*' ? rec : rec[field]
  return v === undefined ? null : JSON.stringify(v)
}

export const baselineOf = (doc: WorldDoc, changes: Change[]): Record<string, string | null> => Object.fromEntries(touchedKeys(changes).map((k) => [k, fieldValue(doc, k)]))

export interface Drift {
  key: string
  kind: Kind | 'meta'
  id: string
  field: string
  name: string
  /** 提案之后：被改了 / 被删了 / 被别人新建了 */
  how: 'changed' | 'removed' | 'added'
}
/** 提案提出之后，草稿里它要改的字段被动过的地方（空 = 可以照原样应用） */
export function driftSince(doc: WorldDoc, base: Record<string, string | null>): Drift[] {
  const out: Drift[] = []
  for (const [k, was] of Object.entries(base)) {
    const now = fieldValue(doc, k)
    if (now === was) continue
    const [kind, id, field] = k.split('/') as [Kind | 'meta', string, string]
    const name = kind === 'meta' ? '模组总览' : entityLabel(doc, kind, id)
    out.push({ key: k, kind, id, field, name, how: was === null ? 'added' : now === null ? 'removed' : 'changed' })
  }
  return out
}

/**
 * 接受时真正要拦的过期：提案要改的字段在提案之后被动过，且照原样应用会覆盖别人的修改。
 * 只被局部替换（edit）改的字段例外：原文还在、仍然只出现一次，就说明作者改的是别处，照样能套上（像 git 补丁带上下文应用）。
 */
export function staleFor(doc: WorldDoc, base: Record<string, string | null>, changes: Change[]): Drift[] {
  const keys = new Set(touchedKeys(changes))
  const drift = driftSince(doc, Object.fromEntries(Object.entries(base).filter(([k]) => keys.has(k))))
  return drift.filter((d) => {
    const mine = changes.filter((c) => touchedKeys([c]).includes(d.key))
    if (d.how !== 'changed' || !mine.every((c) => c.op === 'edit')) return true
    try {
      applyChanges(doc, mine)
      return false
    } catch {
      return true
    }
  })
}
