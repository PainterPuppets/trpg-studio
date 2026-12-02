// ScenarioDoc <-> quest-graph IR。作品以 ScenarioDoc 存储；校验时转成 IR，原样复用 qg 的 runChecks（R1–R8）。
import { emptyEntity, IR_VERSION } from './qg/ir'
import type { Edge, EdgeType, Entity, IR } from './qg/ir'
import { ScenarioDoc } from './doc'
import type { ScenarioDocInput } from './doc'

const TIER_OUT = { immediate: 'immediate', noticeable: 'noticeable', investigate: 'investigate' } as const

export function toIR(doc: ScenarioDoc): IR {
  const entities: Entity[] = []
  const edges: Edge[] = []
  const ent = (file: string, init: Partial<Entity> & Pick<Entity, 'id' | 'kind' | 'title'>) => {
    const e = emptyEntity({ file, source: { file, line_start: 1, line_end: 1 }, ...init })
    entities.push(e)
    return e
  }
  const edge = (type: EdgeType, src: string, dsts: (string | null)[], file: string) => {
    for (const dst of dsts) if (dst) edges.push({ type, src, dst, source: { file, line_start: 1, line_end: 1 } })
  }

  ent('module.md', { id: doc.meta.id, kind: 'module', title: doc.meta.title, gm_text: doc.meta.text, body: doc.meta.text, meta: { system: doc.meta.system, players: doc.meta.players, length: doc.meta.length } })
  for (const r of doc.revelations) {
    ent('module.md', { id: r.id, kind: 'revelation', title: r.title, key: r.key, false: r.false, gm_text: r.text, body: r.text, container: doc.meta.id })
  }
  for (const n of doc.nodes) {
    const f = `nodes/${n.id}.md`
    ent(f, {
      id: n.id,
      kind: 'node',
      title: n.title,
      node_type: n.type,
      start: n.start,
      finale: n.finale,
      known: n.known,
      proactive: n.proactive,
      dead_end: n.dead_end,
      parent: n.parent,
      adjacent: [...n.adjacent],
      tags: [...n.tags],
      triggers: [...n.triggers],
      changes: [...n.changes],
      endings: [...n.endings],
      time: n.time,
      player_text: n.player_text,
      gm_text: n.gm_text,
      body: [n.player_text, n.gm_text].filter(Boolean).join('\n\n'),
    })
    edge('adjacent', n.id, n.adjacent, f)
    edge('next', n.id, n.next, f)
    edge('subject', n.id, [n.subject], f)
    edge('at', n.id, [n.at], f)
    edge('cast', n.id, n.cast, f)
    if (n.parent) edge('contains', n.parent, [n.id], f)
  }
  for (const c of doc.clues) {
    const f = `nodes/${c.node}.md`
    ent(f, {
      id: c.id,
      kind: 'clue',
      title: c.title,
      container: c.node,
      reveal: [...c.reveal],
      tier: TIER_OUT[c.tier],
      bonus: c.bonus,
      player_text: c.player_text,
      gm_text: c.gm_text,
      body: [c.player_text, c.gm_text].filter(Boolean).join('\n\n'),
    })
    edge('found_in', c.id, [c.node], f)
    edge('leads', c.id, c.leads, f)
    edge('supports', c.id, c.supports, f)
    edge('refutes', c.id, c.refutes, f)
    edge('involves', c.id, c.involves, f)
  }
  for (const w of doc.world) {
    const f = `world/${w.kind}s/${w.id}.md`
    ent(f, { id: w.id, kind: w.kind, title: w.title, parent: w.kind === 'place' ? w.parent : null, gm_text: w.text, body: w.text })
    edge('at', w.id, [w.at], f)
    edge('member_of', w.id, w.factions, f)
    if (w.kind === 'place' && w.parent) edge('contains', w.parent, [w.id], f)
  }
  if (doc.timeline.length) {
    ent('world/timeline.md', { id: `${doc.meta.id}-timeline`, kind: 'timeline', title: '时间线' })
    for (const t of doc.timeline) {
      ent('world/timeline.md', { id: t.id, kind: 'entry', title: t.title, time: t.time, track: t.track, container: `${doc.meta.id}-timeline`, gm_text: t.text, body: t.text })
      edge('at', t.id, t.at, 'world/timeline.md')
      edge('cast', t.id, t.cast, 'world/timeline.md')
      edge('scene', t.id, t.scene, 'world/timeline.md')
    }
  }
  return { ir_version: IR_VERSION, module: doc.meta.id, entities, edges, diagnostics: [] }
}

/** 从 qg 解析出的 IR 导入作品（用于把 Markdown 模组，例如 lighthouse 种子，变成 ScenarioDoc）。 */
export function fromIR(ir: IR): ScenarioDoc {
  const out = (src: string, type: EdgeType) => ir.edges.filter((e) => e.src === src && e.type === type).map((e) => e.dst)
  const one = (src: string, type: EdgeType) => out(src, type)[0] ?? null
  const mod = ir.entities.find((e) => e.kind === 'module')
  if (!mod) throw new Error('IR 里没有 module')
  const str = (v: unknown) => (v === undefined || v === null ? '' : String(v))
  const input: ScenarioDocInput = {
    meta: { id: mod.id, title: mod.title, system: str(mod.meta.system) || 'coc7', players: str(mod.meta.players), length: str(mod.meta.length), text: mod.gm_text },
    nodes: [],
    clues: [],
    revelations: [],
    world: [],
    timeline: [],
  }
  for (const e of ir.entities) {
    if (e.kind === 'node') {
      input.nodes!.push({
        id: e.id,
        type: e.node_type as ScenarioDoc['nodes'][number]['type'],
        title: e.title,
        start: e.start,
        finale: e.finale,
        known: e.known,
        proactive: e.proactive,
        dead_end: e.dead_end,
        parent: e.parent,
        adjacent: e.adjacent,
        next: out(e.id, 'next'),
        subject: one(e.id, 'subject'),
        at: one(e.id, 'at'),
        cast: out(e.id, 'cast'),
        time: e.time,
        tags: e.tags,
        player_text: e.player_text,
        gm_text: e.gm_text,
        triggers: e.triggers,
        changes: e.changes,
        endings: e.endings,
      })
    } else if (e.kind === 'clue' && e.container) {
      input.clues!.push({
        id: e.id,
        node: e.container,
        title: e.title,
        leads: out(e.id, 'leads'),
        supports: out(e.id, 'supports'),
        refutes: out(e.id, 'refutes'),
        reveal: e.reveal,
        tier: (e.tier ?? 'investigate') as 'investigate',
        bonus: e.bonus,
        involves: out(e.id, 'involves'),
        player_text: e.player_text,
        gm_text: e.gm_text,
      })
    } else if (e.kind === 'revelation') {
      input.revelations!.push({ id: e.id, title: e.title, key: e.key, false: e.false, text: e.gm_text })
    } else if (e.kind === 'place' || e.kind === 'character' || e.kind === 'faction' || e.kind === 'item') {
      input.world!.push({ id: e.id, kind: e.kind, title: e.title, parent: e.kind === 'place' ? e.parent : null, at: one(e.id, 'at'), factions: out(e.id, 'member_of'), text: e.gm_text })
    } else if (e.kind === 'entry') {
      input.timeline!.push({ id: e.id, title: e.title, time: e.time, at: out(e.id, 'at'), cast: out(e.id, 'cast'), scene: out(e.id, 'scene'), track: (e.track ?? 'background') as 'background', text: e.gm_text })
    }
  }
  return ScenarioDoc.parse(input)
}
