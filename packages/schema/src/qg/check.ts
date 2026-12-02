// Port of src/quest_graph/check.py: invariants from the Alexandrian node-based design articles.
import type { Diagnostic, Entity, IR, Severity } from './ir'
import { splitlines } from './parser'
import { pyStrip } from './registry'

const AUTO_WORDS = ['自动', 'auto']
const LONG_CLUE_LINES = 12
const byCodePoint = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)

export class Graph {
  ents: Map<string, Entity>
  nodes = new Map<string, Entity>()
  clues = new Map<string, Entity>()
  revelations = new Map<string, Entity>()
  children = new Map<string, string[]>()
  leads: [string, string][] = [] // (clue, target node)
  supports = new Map<string, Set<string>>() // revelation -> clues
  refutes = new Map<string, Set<string>>()
  adjacent = new Map<string, Set<string>>()
  next: [string, string][] = [] // plotted transitions (src node, dst node)

  constructor(public ir: IR) {
    this.ents = new Map(ir.entities.map((e) => [e.id, e]))
    for (const e of ir.entities) {
      if (e.kind === 'node') this.nodes.set(e.id, e)
      else if (e.kind === 'clue') this.clues.set(e.id, e)
      else if (e.kind === 'revelation') this.revelations.set(e.id, e)
    }
    for (const n of this.nodes.values()) if (n.parent && this.nodes.has(n.parent)) push(this.children, n.parent, n.id)
    for (const ed of ir.edges) {
      if (ed.type === 'leads') this.leads.push([ed.src, ed.dst])
      else if (ed.type === 'supports') add(this.supports, ed.dst, ed.src)
      else if (ed.type === 'refutes') add(this.refutes, ed.dst, ed.src)
      else if (ed.type === 'next') this.next.push([ed.src, ed.dst])
      else if (ed.type === 'adjacent') {
        add(this.adjacent, ed.src, ed.dst)
        add(this.adjacent, ed.dst, ed.src)
      }
    }
  }

  subtree(nid: string): Set<string> {
    const out = new Set<string>()
    const stack = [nid]
    while (stack.length) {
      const x = stack.pop()!
      if (out.has(x)) continue
      out.add(x)
      stack.push(...(this.children.get(x) ?? []))
    }
    return out
  }

  clueNode(cid: string): string | null {
    const c = this.clues.get(cid)
    return c && c.container && this.nodes.has(c.container) ? c.container : null
  }

  /** Clues that lead to this node (or into its subtree) from outside it. */
  inbound(nid: string): Set<string> {
    const sub = this.subtree(nid)
    return new Set(this.leads.filter(([c, t]) => sub.has(t) && !sub.has(this.clueNode(c) as string)).map(([c]) => c))
  }

  /** Countable (clue, target) leads from this node's subtree to outside it. */
  outbound(nid: string): Set<string> {
    const sub = this.subtree(nid)
    const out = new Set<string>()
    for (const [c, t] of this.leads) {
      if (sub.has(this.clueNode(c) as string) && !sub.has(t)) {
        if (this.clues.get(c)!.bonus || this.nodes.get(t)!.dead_end) continue
        out.add(`${c}\u0000${t}`)
      }
    }
    return out
  }

  /**
   * Nodes whose `start` / `finale` speaks for the whole module. Nodes are fractal: on a child,
   * the flag marks the entry / closing scene of its parent. Module level = flagged top-level
   * nodes plus flagged children of those, recursively; falls back to every flagged node when
   * no top-level node carries the flag.
   */
  moduleLevel(flag: 'start' | 'finale'): Entity[] {
    const flagged = [...this.nodes.values()].filter((n) => n[flag])
    const stack = flagged.filter((n) => !(n.parent && this.nodes.has(n.parent)))
    if (!stack.length) return flagged
    const out = new Set<Entity>()
    while (stack.length) {
      const x = stack.shift()!
      out.add(x)
      for (const c of this.children.get(x.id) ?? []) if (this.nodes.get(c)![flag]) stack.push(this.nodes.get(c)!)
    }
    return [...this.nodes.values()].filter((n) => out.has(n))
  }

  reachable(): Set<string> {
    const seeds = [...this.moduleLevel('start').map((n) => n.id), ...[...this.nodes.values()].filter((n) => n.known || n.proactive).map((n) => n.id)]
    const nbr = new Map<string, Set<string>>()
    for (const [c, t] of this.leads) {
      const s = this.clueNode(c)
      if (s) add(nbr, s, t)
    }
    for (const [a, b] of this.next) add(nbr, a, b)
    for (const [a, bs] of this.adjacent) for (const b of bs) add(nbr, a, b)
    for (const [p, cs] of this.children)
      for (const c of cs) {
        add(nbr, p, c)
        add(nbr, c, p)
      }
    const seen = new Set<string>()
    const stack = [...seeds]
    while (stack.length) {
      const x = stack.pop()!
      if (seen.has(x)) continue
      seen.add(x)
      stack.push(...(nbr.get(x) ?? []))
    }
    return seen
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  if (!m.has(k)) m.set(k, [])
  m.get(k)!.push(v)
}
function add<K, V>(m: Map<K, Set<V>>, k: K, v: V) {
  if (!m.has(k)) m.set(k, new Set())
  m.get(k)!.add(v)
}

/** Exactly one acquisition method, and it is not automatic. */
const singleMethod = (c: Entity) => c.reveal.length === 1 && !AUTO_WORDS.some((w) => c.reveal[0].toLowerCase().includes(w))

function d(severity: Severity, code: string, message: string, ent: Entity | null): Diagnostic {
  return { severity, code, message, file: ent?.file ?? null, line: ent?.source.line_start ?? null, entity: ent?.id ?? null }
}

export function runChecks(ir: IR): Diagnostic[] {
  const g = new Graph(ir)
  const out: Diagnostic[] = []
  const nodes = [...g.nodes.values()]
  const starts = g.moduleLevel('start')
  const finales = new Set(g.moduleLevel('finale').map((n) => n.id))
  if (nodes.length && !starts.length) out.push(d('warning', 'no-start', '没有起始节点（start: true）', null))
  if (nodes.length && !finales.size) out.push(d('info', 'no-finale', '没有终局节点（finale: true）', null))

  const sup = (id: string) => g.supports.get(id) ?? new Set<string>()

  // R1 three clue rule / R6 red herrings
  for (const r of g.revelations.values()) {
    const n = sup(r.id).size
    if (r.false) {
      if (!g.refutes.get(r.id)?.size) out.push(d('warning', 'R6-red-herring', `虚假揭示「${r.title}」没有任何线索 否定 它`, r))
      continue
    }
    if (n < 3) out.push(d('warning', 'R1-three-clue', `揭示「${r.title}」只有 ${n} 条线索支持（至少 3 条）`, r))
  }

  // R2 / R3 inverted three clue rule (top-level nodes; children counted via parent)
  for (const nd of nodes) {
    if (nd.parent && g.nodes.has(nd.parent)) continue
    const sub = g.subtree(nd.id)
    const scheduledIn = g.next.some(([a, b]) => sub.has(b) && !sub.has(a))
    const scheduledOut = g.next.some(([a, b]) => sub.has(a) && !sub.has(b))
    // a parent whose subtree holds the start (or a known / proactive scene) is entered that way
    const entered = [...sub].some((x) => starts.some((s) => s.id === x) || g.nodes.get(x)!.known || g.nodes.get(x)!.proactive)
    const exemptIn = entered || nd.dead_end || scheduledIn
    const nIn = g.inbound(nd.id).size
    if (!exemptIn && g.adjacent.get(nd.id)?.size) {
      if (nIn === 0) out.push(d('info', 'R2-geography-only', `节点「${nd.title}」没有任何线索指向它，只能靠地理连接到达`, nd))
    } else if (!exemptIn && nIn < 3) out.push(d('warning', 'R2-inbound', `节点「${nd.title}」只有 ${nIn} 条线索指向它（至少 3 条）`, nd))
    // a proactive scene comes to the PCs; it need not send them anywhere
    const exemptOut = nd.dead_end || nd.proactive || scheduledOut || [...sub].some((x) => finales.has(x) || g.nodes.get(x)!.endings.length > 0)
    if (!exemptOut) {
      const n = g.outbound(nd.id).size
      if (n < 3) out.push(d('warning', 'R3-outbound', `节点「${nd.title}」只有 ${n} 条可计入的线索指出去（至少 3 条）`, nd))
    }
  }

  // R5 reachability
  if (starts.length) {
    const seen = g.reachable()
    for (const nd of nodes) if (!seen.has(nd.id)) out.push(d('warning', 'R5-unreachable', `节点「${nd.title}」从起始节点出发无法到达`, nd))
  }

  // R7 single-point chokepoints
  for (const r of g.revelations.values()) {
    if (r.key && !r.false && sup(r.id).size <= 3) {
      for (const cid of [...sup(r.id)].sort(byCodePoint)) {
        const c = g.clues.get(cid)!
        if (singleMethod(c)) out.push(d('info', 'R7-chokepoint', `线索「${c.title}」只有一种获取方式，而它是关键揭示「${r.title}」的必要线索`, c))
      }
    }
  }
  for (const nd of nodes) {
    if ((nd.parent && g.nodes.has(nd.parent)) || nd.start || nd.known || nd.proactive || nd.dead_end) continue
    const subR7 = g.subtree(nd.id)
    if (g.next.some(([a, b]) => subR7.has(b) && !subR7.has(a))) continue // the source schedules this scene
    const inbound = g.inbound(nd.id)
    // an automatic lead can't be missed, so the node has no chokepoint
    if ([...inbound].some((c) => !singleMethod(g.clues.get(c)!) && g.clues.get(c)!.reveal.length === 1)) continue
    if (inbound.size > 0 && inbound.size <= 3) {
      for (const cid of [...inbound].sort(byCodePoint)) {
        const c = g.clues.get(cid)!
        if (singleMethod(c))
          out.push(d('info', 'R7-chokepoint', `线索「${c.title}」只有一种获取方式，而「${nd.title}」一共只有 ${inbound.size} 条线索指向它，少了这条就更难到达`, c))
      }
    }
  }

  // a clue block whose GM text runs long probably swallowed the next scene
  for (const c of g.clues.values()) {
    const lines = splitlines(c.gm_text).filter((ln) => pyStrip(ln))
    if (lines.length > LONG_CLUE_LINES)
      out.push(d('warning', 'clue-body-long', `线索「${c.title}」的说明有 ${lines.length} 行，可能把后面的剧情也包了进来；线索块应放在节点文件最后，后面的剧情通常属于另一个节点`, c))
  }

  // R8 solve clues too early
  const startIds = new Set(starts.map((n) => n.id))
  for (const r of g.revelations.values()) {
    if (!r.key) continue
    for (const cid of [...sup(r.id)].sort(byCodePoint)) {
      if (startIds.has(g.clueNode(cid) as string)) {
        const c = g.clues.get(cid)!
        out.push(d('info', 'R8-early-solve', `起始节点里的线索「${c.title}」直接支持关键揭示「${r.title}」`, c))
      }
    }
  }
  return out
}

export function stats(ir: IR) {
  const g = new Graph(ir)
  const nodes = [...g.nodes.values()]
  const count = <T,>(xs: T[]) => xs.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<T, number>())
  const byType = count(nodes.map((n) => n.node_type as string))
  const sortedIds = (f: (n: Entity) => boolean) => nodes.filter(f).map((n) => n.id).sort(byCodePoint)
  const adjPairs = new Set<string>()
  for (const [a, bs] of g.adjacent) for (const b of bs) adjPairs.add([a, b].sort(byCodePoint).join('\u0000'))
  return {
    nodes: nodes.length,
    nodes_by_type: Object.fromEntries([...byType.entries()].sort(([a], [b]) => byCodePoint(a, b))),
    start: g.moduleLevel('start').map((n) => n.id).sort(byCodePoint),
    finale: g.moduleLevel('finale').map((n) => n.id).sort(byCodePoint),
    proactive: sortedIds((n) => n.proactive),
    clues: g.clues.size,
    leads: g.leads.length,
    connections: {
      leads: new Set(g.leads.filter(([c]) => g.clueNode(c)).map(([c, t]) => `${g.clueNode(c)}\u0000${t}`)).size,
      sequence: new Set(g.next.map(([a, b]) => `${a}\u0000${b}`)).size,
      proactive_nodes: nodes.filter((n) => n.proactive).length,
      adjacent_pairs: adjPairs.size,
      contained_nodes: [...g.children.values()].reduce((s, v) => s + v.length, 0),
    },
    revelations: g.revelations.size,
    key_revelations: [...g.revelations.values()].filter((r) => r.key).length,
    world: {
      places: ir.entities.filter((e) => e.kind === 'place').length,
      characters: ir.entities.filter((e) => e.kind === 'character').length,
      factions: ir.entities.filter((e) => e.kind === 'faction').length,
      items: ir.entities.filter((e) => e.kind === 'item').length,
      timeline_entries: ir.entities.filter((e) => e.kind === 'entry').length,
      linked_nodes: new Set(ir.edges.filter((ed) => (ed.type === 'subject' || ed.type === 'at' || ed.type === 'cast') && g.nodes.has(ed.src)).map((ed) => ed.src)).size,
    },
    references: ir.entities.filter((e) => e.kind === 'reference').length,
    diagnostics: Object.fromEntries(count(ir.diagnostics.map((x) => x.severity))),
  }
}
export type Stats = ReturnType<typeof stats>

const ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 }

/** Parse + lint + sort, exactly like the Python CLI's `_load`. */
export function lint(ir: IR): IR {
  ir.diagnostics.push(...runChecks(ir))
  ir.diagnostics.sort((a, b) => ORDER[a.severity] - ORDER[b.severity] || byCodePoint(a.file ?? '', b.file ?? '') || (a.line ?? 0) - (b.line ?? 0))
  return ir
}
