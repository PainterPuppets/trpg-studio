// 两个版本之间的结构化 diff，用于提案预览和版本历史。
import type { ScenarioDoc } from './doc'

export type Collection = 'meta' | 'nodes' | 'clues' | 'revelations' | 'world' | 'timeline'
export interface FieldChange {
  field: string
  before: unknown
  after: unknown
}
export interface DiffEntry {
  collection: Collection
  id: string
  title: string
  change: 'added' | 'removed' | 'modified'
  fields: FieldChange[]
}

const COLLECTIONS: Exclude<Collection, 'meta'>[] = ['nodes', 'clues', 'revelations', 'world', 'timeline']
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

function fieldDiff(a: Record<string, unknown>, b: Record<string, unknown>): FieldChange[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
  return keys.filter((k) => !same(a[k], b[k])).map((k) => ({ field: k, before: a[k], after: b[k] }))
}

export function diffDocs(before: ScenarioDoc, after: ScenarioDoc): DiffEntry[] {
  const out: DiffEntry[] = []
  const meta = fieldDiff(before.meta, after.meta)
  if (meta.length) out.push({ collection: 'meta', id: after.meta.id, title: after.meta.title, change: 'modified', fields: meta })
  for (const col of COLLECTIONS) {
    const a = new Map<string, Record<string, unknown>>(before[col].map((x) => [x.id, x as unknown as Record<string, unknown>]))
    const b = new Map<string, Record<string, unknown>>(after[col].map((x) => [x.id, x as unknown as Record<string, unknown>]))
    for (const [id, x] of b) {
      const old = a.get(id)
      if (!old) out.push({ collection: col, id, title: String(x.title), change: 'added', fields: fieldDiff({}, x) })
      else {
        const f = fieldDiff(old, x)
        if (f.length) out.push({ collection: col, id, title: String(x.title), change: 'modified', fields: f })
      }
    }
    for (const [id, x] of a) if (!b.has(id)) out.push({ collection: col, id, title: String(x.title), change: 'removed', fields: [] })
  }
  return out
}
