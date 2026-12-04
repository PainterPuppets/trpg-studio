// 作品文档：以文字为主。每个实体两段文字（玩家可见 / 仅 KP 与 AI 可见），
// 再加上引擎必须追踪的少量结构：地点出口（可以先隐藏）、NPC 起始位置、物品起始归属、任务步骤标题、世界书触发词。
// 存盘形式是一个文件夹（见 files.ts）；这里是编辑器和引擎用的内部结构。
import { z } from 'zod'

export const Id = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,47}$/, 'id 只能用小写字母、数字、下划线和连字符')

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
  /**
   * 玩家一开始就能看到这个名字：开局就认识他（导师、家人、老朋友），或者名字本身就是外表称呼（「湿漉漉的人影」）。
   * 不是的话，玩家只看到主持人按外表给的称呼，直到得知他的名字
   */
  known: z.boolean().default(false),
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

/** 角色卡上的数值：键是规则包里角色变量的 id（例如 CoC 的 hp、san、skills），值的类型由变量声明决定 */
export const VarValue = z.union([z.number(), z.boolean(), z.string(), z.record(z.string(), z.number()), z.array(z.string())])
export type VarValue = z.infer<typeof VarValue>

/** 旧格式的调查员（数值是固定字段）→ values */
const LEGACY_SHEET = ['stats', 'skills', 'hp', 'san', 'mp', 'money'] as const
export const Investigator = z.preprocess(
  (raw) => {
    if (!raw || typeof raw !== 'object') return raw
    const r = raw as Record<string, unknown>
    if (!LEGACY_SHEET.some((k) => k in r)) return raw
    // patch 里直接写 hp: 12 这样的旧写法也认：并进 values
    const values: Record<string, unknown> = { ...((r.values as Record<string, unknown>) ?? {}) }
    const rest: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) if ((LEGACY_SHEET as readonly string[]).includes(k)) values[k] = v
    else if (k !== 'values') rest[k] = v
    return { ...rest, values }
  },
  z.object({
    id: Id,
    name: z.string().min(1),
    occupation: z.string().default(''),
    age: z.number().int().optional(),
    public: prose,
    /** 角色卡数值（按规则包的角色变量） */
    values: z.record(z.string(), VarValue).default({}),
    /** 随身物品（物品 id） */
    items: z.array(Id).default([]),
  }),
)

// ---------- 规则包：变量与脚本 ----------

/**
 * 变量：规则包声明，引擎追踪。character = 每个角色一份（角色卡上的值是初值）；npc = 每个 NPC 一份；game = 整局一份。
 * description 是给 KP 看的更新规则（自然语言）。
 */
export const VarDef = z.object({
  id: Id,
  name: z.string().min(1),
  scope: z.enum(['character', 'npc', 'game']).default('character'),
  type: z.enum(['number', 'boolean', 'text', 'numbers', 'tags']).default('number'),
  /** 没有在角色卡里写时的初值 */
  initial: VarValue.optional(),
  /** 初值取自另一个变量的初值（例如 HP 上限 = 开局 HP） */
  copy: Id.optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  /** 上限取另一个变量的当前值（例如 hp 的上限是 hp_max） */
  maxVar: Id.optional(),
  /** player：玩家能看到（状态栏）；kp：只有 KP 知道 */
  visibility: z.enum(['player', 'kp']).default('player'),
  /** 每回合给 KP 的上下文里带上当前值 */
  context: z.boolean().default(false),
  /** 游玩界面上怎么显示：bar 进度条；value 数字；list 一张表（numbers）；tags 标签；hidden 不显示。不写按类型 */
  display: z.enum(['bar', 'value', 'list', 'tags', 'hidden']).optional(),
  /** 进度条的满格：另一个变量的 id 或一个数；不写用 maxVar / max */
  barMax: z.union([z.number(), Id]).optional(),
  /** 上下文里的写法，{name} {value} {max} 会被替换；不写就是「名字 值」 */
  format: z.string().default(''),
  /** KP 可以用通用的 set_var 直接改（规则包没有专门的工具时） */
  kpEditable: z.boolean().default(false),
  description: prose,
})

/** 脚本：tool = KP 能调用的工具；lib = 所有脚本共用的函数；hook = 在某个时机自动运行 */
export const ParamDef = z.object({
  type: z.enum(['string', 'integer', 'number', 'boolean', 'enum', 'numbers']).default('string'),
  description: z.string().default(''),
  optional: z.boolean().default(false),
  default: z.unknown().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  values: z.array(z.string()).optional(),
})
export const Script = z.object({
  id: Id,
  name: z.string().min(1),
  kind: z.enum(['tool', 'lib', 'hook']).default('tool'),
  /** tool：给 KP 的说明；hook：什么时候运行、做什么 */
  description: prose,
  /** tool 的参数 */
  params: z.record(z.string(), ParamDef).default({}),
  /** 工具执行时游玩界面上的提示，{参数名} 会被替换，例如「检定 · {skill}」 */
  label: z.string().default(''),
  /** hook 的时机：turn_end 每回合结束；time 时间推进后；enter 调查员进入地点后 */
  on: z.enum(['turn_end', 'time', 'enter']).optional(),
  code: z.string().default(''),
})

/** 叫法：规则包可以改。不写就用中性的「角色」「主持人」（不默认是跑团，也不默认是 CoC） */
export const Terms = z.object({
  /** 玩家扮演的人，例如 CoC 的「调查员」、综艺的「嘉宾」 */
  character: z.string().trim().max(8).optional(),
  /** 主持的 AI，例如 CoC 的「KP」、综艺的「导演」 */
  host: z.string().trim().max(8).optional(),
})
export type Terms = z.infer<typeof Terms>
export const DEFAULT_TERMS = { character: '角色', host: '主持人' } as const
export const termsOf = (m: { terms?: Terms }): { character: string; host: string } => ({ character: m.terms?.character || DEFAULT_TERMS.character, host: m.terms?.host || DEFAULT_TERMS.host })
/** 拼进叫法后，中文和英文、数字之间留空格：「仅KP与」→「仅 KP 与」 */
export const sp = (s: string) => s.replace(/([A-Za-z0-9])(?=[\u4e00-\u9fff])/g, '$1 ').replace(/([\u4e00-\u9fff])(?=[A-Za-z0-9])/g, '$1 ')

export const Meta = z.object({
  title: z.string().min(1),
  subtitle: z.string().default(''),
  /** 开场前告诉玩家的前情（玩家可见） */
  premise: prose,
  /** 常驻 KP 总览：真相、模组流程、结局。每轮都给 AI */
  kp: prose,
  /** 第一段叙述 */
  opening: prose,
  /** 角色引导（玩家可见）：开局时告诉玩家可以扮演什么样的人、要想好什么。写了就默认让玩家自己建角色 */
  guide: prose,
  startLocation: Id,
  /** 开局时间：第几天、几点 */
  startDay: z.number().int().default(1),
  startHour: z.number().min(0).max(23.99).default(9),
  /** 规则包名，例如「克苏鲁的呼唤 7 版」「纯叙事」。没有这个字段的是旧作品（服务端读取时补上 CoC 规则包） */
  ruleset: z.string().optional(),
  /** 规则说明：给 KP 的规则（掷骰、理智、孤注一掷……），每轮都给 */
  rules: prose,
  /** 叫法（随规则包） */
  terms: Terms.optional(),
})

export const WorldDoc = z.object({
  meta: Meta,
  locations: z.array(Location).default([]),
  npcs: z.array(Npc).default([]),
  items: z.array(Item).default([]),
  quests: z.array(Quest).default([]),
  lore: z.array(Lore).default([]),
  investigators: z.array(Investigator).default([]),
  vars: z.array(VarDef).default([]),
  scripts: z.array(Script).default([]),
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
export type VarDef = z.infer<typeof VarDef>
export type ParamDef = z.infer<typeof ParamDef>
export type Script = z.infer<typeof Script>
export type WorldDoc = z.infer<typeof WorldDoc>

export const KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators', 'vars', 'scripts'] as const
/** 世界设定（地图、人物、物品……）和规则（变量、脚本）分开显示 */
export const WORLD_KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators'] as const
export const RULE_KINDS = ['vars', 'scripts'] as const
export type Kind = (typeof KINDS)[number]
export const KIND_LABEL: Record<Kind | 'meta', string> = {
  meta: '剧本总览',
  locations: '地点',
  npcs: 'NPC',
  items: '物品',
  quests: '任务',
  lore: '世界书',
  investigators: '角色',
  vars: '变量',
  scripts: '脚本',
}
/** 实体类型的显示名：「角色」随规则包的叫法（CoC 叫调查员） */
export const kindLabel = (kind: Kind | 'meta', meta: { terms?: Terms }) => (kind === 'investigators' ? termsOf(meta).character : KIND_LABEL[kind])
export const ENTITY_SCHEMA = {
  locations: Location,
  npcs: Npc,
  items: Item,
  quests: Quest,
  lore: Lore,
  investigators: Investigator,
  vars: VarDef,
  scripts: Script,
} as const

export type Entity = Location | Npc | Item | Quest | Lore | Investigator | VarDef | Script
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
