// 作品文档：以文字为主。每个实体两段文字（玩家可见 / 仅 KP 与 AI 可见），
// 再加上引擎必须追踪的少量结构：地点出口（可以先隐藏）、NPC 起始位置、物品起始归属、任务步骤标题、世界书触发词。
// 存盘形式是一个文件夹（见 files.ts）；这里是编辑器和引擎用的内部结构。
import { z } from 'zod'

export const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,47}$/, 'id 只能用小写字母、数字和连字符')

const prose = z.string().default('')

export const Exit = z.object({
  to: Id,
  /** 出口的说明文字（玩家可见），例如「从外侧撬开窗户」 */
  label: z.string().default(''),
  /** 需要先被发现：KP 调用 reveal_exit 之前，玩家看不到这个出口，也不能走 */
  hidden: z.boolean().default(false),
})

export const Location = z.object({
  id: Id,
  name: z.string().min(1),
  public: prose,
  kp: prose,
  exits: z.array(Exit).default([]),
  /** 编辑器地图上的位置，只影响显示 */
  map: z.object({ x: z.number(), y: z.number() }).optional(),
})

export const Npc = z.object({
  id: Id,
  name: z.string().min(1),
  /** 一句话身份，例如「船工」 */
  title: z.string().default(''),
  public: prose,
  kp: prose,
  /** 开局所在地点；null 表示不在任何玩家能去的地方（例如还没登场） */
  location: Id.nullable().default(null),
})

export const ItemAt = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('location'), id: Id }),
  z.object({ kind: z.literal('npc'), id: Id }),
  z.object({ kind: z.literal('player') }),
  z.object({ kind: z.literal('nowhere') }),
])

export const Item = z.object({
  id: Id,
  name: z.string().min(1),
  public: prose,
  kp: prose,
  at: ItemAt.default({ kind: 'nowhere' }),
})

export const Quest = z.object({
  id: Id,
  name: z.string().min(1),
  public: prose,
  kp: prose,
  /** 任务栏里显示的步骤标题；完成与否由 AI 判断、引擎记账 */
  steps: z.array(z.string()).default([]),
  /** 开局就出现在任务栏 */
  startActive: z.boolean().default(false),
})

export const Lore = z.object({
  id: Id,
  title: z.string().min(1),
  /** 出现这些词时注入上下文 */
  keys: z.array(z.string()).default([]),
  /** 常驻：每轮都注入 */
  always: z.boolean().default(false),
  /** public：玩家也可以知道；kp：只给 AI */
  visibility: z.enum(['public', 'kp']).default('kp'),
  content: prose,
})

export const Investigator = z.object({
  id: Id,
  name: z.string().min(1),
  occupation: z.string().default(''),
  age: z.number().int().optional(),
  public: prose,
  /** 属性：力量 体质 体型 敏捷 外貌 智力 意志 教育 幸运 信用评级 */
  stats: z.record(z.string(), z.number().int()).default({}),
  skills: z.record(z.string(), z.number().int()).default({}),
  hp: z.number().int().default(10),
  san: z.number().int().default(50),
  mp: z.number().int().default(10),
  money: z.number().default(0),
  /** 随身物品（物品 id） */
  items: z.array(Id).default([]),
})

export const Meta = z.object({
  title: z.string().min(1),
  subtitle: z.string().default(''),
  /** 开场前告诉玩家的前情（玩家可见） */
  premise: prose,
  /** 常驻 KP 总览：真相、模组流程、结局。每轮都给 AI */
  kp: prose,
  /** 第一段叙述 */
  opening: prose,
  startLocation: Id,
  /** 开局时间：第几天、几点 */
  startDay: z.number().int().default(1),
  startHour: z.number().min(0).max(23.99).default(9),
})

export const WorldDoc = z.object({
  meta: Meta,
  locations: z.array(Location).default([]),
  npcs: z.array(Npc).default([]),
  items: z.array(Item).default([]),
  quests: z.array(Quest).default([]),
  lore: z.array(Lore).default([]),
  investigators: z.array(Investigator).default([]),
})

export type Exit = z.infer<typeof Exit>
export type Location = z.infer<typeof Location>
export type Npc = z.infer<typeof Npc>
export type ItemAt = z.infer<typeof ItemAt>
export type Item = z.infer<typeof Item>
export type Quest = z.infer<typeof Quest>
export type Lore = z.infer<typeof Lore>
export type Investigator = z.infer<typeof Investigator>
export type Meta = z.infer<typeof Meta>
export type WorldDoc = z.infer<typeof WorldDoc>

export const KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators'] as const
export type Kind = (typeof KINDS)[number]
export const KIND_LABEL: Record<Kind | 'meta', string> = {
  meta: '模组总览',
  locations: '地点',
  npcs: 'NPC',
  items: '物品',
  quests: '任务',
  lore: '世界书',
  investigators: '调查员',
}
export const ENTITY_SCHEMA = {
  locations: Location,
  npcs: Npc,
  items: Item,
  quests: Quest,
  lore: Lore,
  investigators: Investigator,
} as const

export type Entity = Location | Npc | Item | Quest | Lore | Investigator
export const entityName = (e: Entity): string => ('name' in e ? e.name : e.title)

export function findEntity(doc: WorldDoc, kind: Kind, id: string): Entity | undefined {
  return (doc[kind] as Entity[]).find((e) => e.id === id)
}

/** 按 id 在所有类型里找（id 全局唯一） */
export function locate(doc: WorldDoc, id: string): { kind: Kind; entity: Entity } | undefined {
  for (const kind of KINDS) {
    const entity = findEntity(doc, kind, id)
    if (entity) return { kind, entity }
  }
  return undefined
}
