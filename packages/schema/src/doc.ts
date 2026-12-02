// 作品数据模型：编辑器 / AI 助手 / 运行时三方共用的唯一标准。
// 字段沿用 quest-graph IR（FORMAT.md v0.3）：节点、线索、揭示、世界实体、时间线条目。
import { z } from 'zod'

export const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
export const Id = z.string().regex(ID_PATTERN, 'id 只能用小写字母、数字和连字符')

export const NODE_TYPES = ['location', 'person', 'organization', 'event', 'activity'] as const
export const NodeType = z.enum(NODE_TYPES)

const text = z.string().default('')
const ids = z.array(Id).default([])
const strings = z.array(z.string()).default([])

/** 节点网的节点（兴趣点）。player_text = 读给玩家的引用块；gm_text = 给 KP 的说明。 */
export const Node = z.object({
  id: Id,
  type: NodeType,
  title: z.string().min(1),
  start: z.boolean().default(false),
  finale: z.boolean().default(false),
  known: z.boolean().default(false),
  proactive: z.boolean().default(false),
  dead_end: z.boolean().default(false),
  parent: Id.nullable().default(null),
  adjacent: ids,
  next: ids,
  subject: Id.nullable().default(null),
  at: Id.nullable().default(null),
  cast: ids,
  time: z.string().nullable().default(null),
  tags: strings,
  player_text: text,
  gm_text: text,
  triggers: strings,
  changes: strings,
  endings: strings,
})
export type Node = z.infer<typeof Node>

export const TIERS = ['immediate', 'noticeable', 'investigate'] as const
/** 线索：定义在发现它的节点里（node）。leads = 导航边；supports/refutes = 解谜边。 */
export const Clue = z.object({
  id: Id,
  node: Id,
  title: z.string().min(1),
  leads: ids,
  supports: ids,
  refutes: ids,
  /** 获取方式，例如「侦查 / 困难」「自动」「贿赂」 */
  reveal: strings,
  tier: z.enum(TIERS).default('investigate'),
  bonus: z.boolean().default(false),
  involves: ids,
  player_text: text,
  gm_text: text,
})
export type Clue = z.infer<typeof Clue>

export const Revelation = z.object({
  id: Id,
  title: z.string().min(1),
  key: z.boolean().default(false),
  false: z.boolean().default(false),
  text,
})
export type Revelation = z.infer<typeof Revelation>

export const WORLD_KINDS = ['place', 'character', 'faction', 'item'] as const
export const WorldEntity = z.object({
  id: Id,
  kind: z.enum(WORLD_KINDS),
  title: z.string().min(1),
  /** 仅 place：上级地点 */
  parent: Id.nullable().default(null),
  /** character/faction：通常在哪（place）；item：在哪或被谁持有 */
  at: Id.nullable().default(null),
  /** 仅 character：所属组织 */
  factions: ids,
  text,
})
export type WorldEntity = z.infer<typeof WorldEntity>

export const TimelineEntry = z.object({
  id: Id,
  title: z.string().min(1),
  time: z.string().nullable().default(null),
  at: ids,
  cast: ids,
  scene: ids,
  track: z.enum(['background', 'pc']).default('background'),
  text,
})
export type TimelineEntry = z.infer<typeof TimelineEntry>

export const Meta = z.object({
  id: Id,
  title: z.string().min(1),
  system: z.string().default('coc7'),
  players: z.string().default(''),
  length: z.string().default(''),
  /** 模组简介 / 真相，给 KP 和作者看 */
  text,
})
export type Meta = z.infer<typeof Meta>

export const SCHEMA_VERSION = 1
export const ScenarioDoc = z.object({
  schema_version: z.literal(SCHEMA_VERSION).default(SCHEMA_VERSION),
  meta: Meta,
  nodes: z.array(Node).default([]),
  clues: z.array(Clue).default([]),
  revelations: z.array(Revelation).default([]),
  world: z.array(WorldEntity).default([]),
  timeline: z.array(TimelineEntry).default([]),
})
export type ScenarioDoc = z.infer<typeof ScenarioDoc>
export type ScenarioDocInput = z.input<typeof ScenarioDoc>

/** 作品里所有带 id 的东西，按集合归类。 */
export type EntityKind = 'module' | 'node' | 'clue' | 'revelation' | WorldEntity['kind'] | 'entry'

export function kindIndex(doc: ScenarioDoc): Map<string, EntityKind> {
  const m = new Map<string, EntityKind>()
  m.set(doc.meta.id, 'module')
  for (const n of doc.nodes) m.set(n.id, 'node')
  for (const c of doc.clues) m.set(c.id, 'clue')
  for (const r of doc.revelations) m.set(r.id, 'revelation')
  for (const w of doc.world) m.set(w.id, w.kind)
  for (const t of doc.timeline) m.set(t.id, 'entry')
  return m
}

/** 一个最小可玩的新作品：开场 → 终局。 */
export function blankDoc(id: string, title: string): ScenarioDoc {
  return ScenarioDoc.parse({
    meta: { id, title, text: '在这里写模组简介和真相。' },
    nodes: [
      { id: 'opening', type: 'location', title: '开场', start: true, player_text: '调查员们收到了一封奇怪的信。' },
      { id: 'finale', type: 'event', title: '终局', finale: true, endings: ['成功：真相大白', '失败：一切归于沉寂'] },
    ],
    clues: [{ id: 'strange-letter', node: 'opening', title: '奇怪的信', leads: ['finale'], reveal: ['自动'] }],
  })
}
