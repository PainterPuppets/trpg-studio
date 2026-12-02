// 作品校验 = zod schema + 结构校验（悬空引用、错误目标、重复 id、父子环）+ qg 的 R1–R8。
// 结构错误是 error，会阻止落版；R1–R8 是 warning/info，原样来自 quest-graph。
import { runChecks } from './qg/check'
import { ScenarioDoc, kindIndex } from './doc'
import type { EntityKind } from './doc'
import { toIR } from './ir-bridge'

export interface Diagnostic {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
  entity: string | null
}

const err = (code: string, message: string, entity: string | null = null): Diagnostic => ({ severity: 'error', code, message, entity })

/** 每个引用字段允许指向的类型（与 qg parser 的 EXPECTED 一致）。 */
export function structuralCheck(doc: ScenarioDoc): Diagnostic[] {
  const out: Diagnostic[] = []
  const seen = new Map<string, string>()
  const all: [string, string][] = [
    [doc.meta.id, 'module'],
    ...doc.nodes.map((n) => [n.id, 'node'] as [string, string]),
    ...doc.clues.map((c) => [c.id, 'clue'] as [string, string]),
    ...doc.revelations.map((r) => [r.id, 'revelation'] as [string, string]),
    ...doc.world.map((w) => [w.id, w.kind] as [string, string]),
    ...doc.timeline.map((t) => [t.id, 'entry'] as [string, string]),
  ]
  for (const [id, kind] of all) {
    if (seen.has(id)) out.push(err('duplicate-id', `id '${id}' 重复（${seen.get(id)} 和 ${kind}）`, id))
    else seen.set(id, kind)
  }
  const kinds = kindIndex(doc)
  const ref = (src: string, field: string, targets: (string | null)[], allowed: EntityKind[]) => {
    for (const t of targets) {
      if (!t) continue
      const k = kinds.get(t)
      if (!k) out.push(err('broken-link', `${src}.${field} 指向不存在的 id [[${t}]]`, src))
      else if (!allowed.includes(k)) out.push(err('wrong-target', `${src}.${field} 的目标必须是 ${allowed.join('/')}，[[${t}]] 是 ${k}`, src))
    }
  }
  for (const n of doc.nodes) {
    ref(n.id, 'parent', [n.parent], ['node'])
    ref(n.id, 'adjacent', n.adjacent, ['node'])
    ref(n.id, 'next', n.next, ['node'])
    ref(n.id, 'subject', [n.subject], ['place', 'character', 'faction'])
    ref(n.id, 'at', [n.at], ['place'])
    ref(n.id, 'cast', n.cast, ['character', 'faction'])
  }
  for (const c of doc.clues) {
    ref(c.id, 'node', [c.node], ['node'])
    ref(c.id, 'leads', c.leads, ['node'])
    ref(c.id, 'supports', c.supports, ['revelation'])
    ref(c.id, 'refutes', c.refutes, ['revelation'])
    ref(c.id, 'involves', c.involves, ['place', 'character', 'faction', 'item'])
    if (!c.leads.length && !c.supports.length && !c.refutes.length)
      out.push({ severity: 'warning', code: 'clue-no-effect', message: `线索「${c.title}」没有 指向/支持/否定，它只是氛围，应写成叙述`, entity: c.id })
  }
  for (const w of doc.world) {
    if (w.kind === 'place') ref(w.id, 'parent', [w.parent], ['place'])
    else if (w.parent) out.push(err('bad-field', `只有 place 可以有 parent（${w.id} 是 ${w.kind}）`, w.id))
    ref(w.id, 'at', [w.at], w.kind === 'item' ? ['place', 'character'] : ['place'])
    if (w.kind !== 'character' && w.factions.length) out.push(err('bad-field', `只有 character 可以有 factions（${w.id}）`, w.id))
    ref(w.id, 'factions', w.factions, ['faction'])
  }
  for (const t of doc.timeline) {
    ref(t.id, 'at', t.at, ['place'])
    ref(t.id, 'cast', t.cast, ['character', 'faction'])
    ref(t.id, 'scene', t.scene, ['node'])
  }
  // 节点的父子关系不能成环
  const parentOf = new Map(doc.nodes.map((n) => [n.id, n.parent]))
  for (const n of doc.nodes) {
    let x: string | null | undefined = n.parent
    const path = new Set([n.id])
    while (x) {
      if (path.has(x)) {
        out.push(err('parent-cycle', `节点 ${n.id} 的 parent 链成环`, n.id))
        break
      }
      path.add(x)
      x = parentOf.get(x)
    }
  }
  return out
}

export interface ValidationResult {
  ok: boolean
  doc: ScenarioDoc | null
  diagnostics: Diagnostic[]
}

/** 完整校验：schema → 结构 → R1–R8（只有结构无误才跑，qg 的 Graph 假设引用都有效）。 */
export function validateDoc(input: unknown): ValidationResult {
  const parsed = ScenarioDoc.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      doc: null,
      diagnostics: parsed.error.issues.map((i) => err('schema', `${i.path.join('.') || '(root)'}: ${i.message}`)),
    }
  }
  const doc = parsed.data
  const structural = structuralCheck(doc)
  if (structural.some((d) => d.severity === 'error')) return { ok: false, doc, diagnostics: structural }
  const rules = runChecks(toIR(doc)).map((d) => ({ severity: d.severity, code: d.code, message: d.message, entity: d.entity }))
  return { ok: true, doc, diagnostics: [...structural, ...rules] }
}

export const diagKey = (d: Diagnostic) => `${d.code}\u0000${d.entity ?? ''}`
