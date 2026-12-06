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

/**
 * 变量的写法：
 * - `favor`：整局变量，或玩家角色的变量（先找整局）；条件里也可以是动作 id（做过 = true）、触发器 id（触发过 = true）
 * - `player.hp`、`game.food`：明确是玩家角色的、整局的
 * - `npc.mom.hunger`：某个 NPC 的变量（规则里 scope 为 npc 的变量）
 * 带参数的动作里可以写 `{参数名}`，执行时换成玩家选的值：`npc.{who}.hunger`
 */
const SEG = '(?:[a-z0-9][a-z0-9_-]{0,47}|\\{[a-zA-Z_]\\w*\\})'
export const VarRef = z.string().regex(new RegExp(`^(?:(?:npc\\.${SEG}|player|game)\\.)?${SEG}$`), '变量写成 id、player.id、game.id 或 npc.角色id.变量id')

/** 拆开变量的写法：auto = 只写了 id（先找整局变量，再找玩家角色的） */
export type ParsedRef = { scope: 'auto' | 'player' | 'game'; key: string } | { scope: 'npc'; npc: string; key: string }
export function parseRef(ref: string): ParsedRef {
  const parts = ref.split('.')
  if (parts[0] === 'npc' && parts.length === 3) return { scope: 'npc', npc: parts[1], key: parts[2] }
  if ((parts[0] === 'player' || parts[0] === 'game') && parts.length === 2) return { scope: parts[0], key: parts[1] }
  return { scope: 'auto', key: ref }
}
/** 写法里的 {参数名} */
export const refParams = (text: string) => [...text.matchAll(/\{([a-zA-Z_]\w*)(?:\.name)?\}/g)].map((m) => m[1])
/** 「谁能做」里的保留字：玩家、主持人、任何 NPC */
export const ACTORS = ['player', 'host', 'npc'] as const

/** 条件：全部满足才算 */
export const Condition = z.object({
  var: VarRef,
  op: z.enum(['=', '!=', '>', '>=', '<', '<=']).default('='),
  value: z.union([z.number(), z.boolean(), z.string()]).default(true),
})
export type Condition = z.infer<typeof Condition>

/** 可见性「只给主持人」以前写作 kp，现在是 gm；读旧数据、旧文件时换过来 */
const kpToGm = (v: unknown) => (v === 'kp' ? 'gm' : v)

export const Lore = z.object({
  id: Id,
  title: z.string().min(1),
  /** 出现这些词时注入上下文 */
  keys: z.array(z.string()).default([]),
  /** 常驻：每轮都注入 */
  always: z.boolean().default(false),
  /** public：玩家也可以知道；gm：只给主持人（旧数据里的 kp 读成 gm） */
  visibility: z.preprocess(kpToGm, z.enum(['public', 'gm'])).default('gm'),
  /** 使用条件：状态满足这些条件时才可能注入（和关键词同时成立） */
  when: z.array(Condition).default([]),
  /** 关键词在哪里找：input = 只看本轮玩家输入；recent = 本轮输入加最近两轮对话和在场的名字 */
  scan: z.enum(['input', 'recent']).default('recent'),
  content: prose,
})

/** 参数（规则脚本的工具、带参数的动作共用） */
export const ParamDef = z.object({
  type: z.enum(['string', 'integer', 'number', 'boolean', 'enum', 'numbers']).default('string'),
  description: z.string().default(''),
  optional: z.boolean().default(false),
  default: z.unknown().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  values: z.array(z.string()).optional(),
})
// ---------- 页面、动作、素材 ----------

/**
 * 页面：作品里的一个 HTML 文件，试玩时放在沙箱 iframe 里运行，只能通过注入的 studio 对象和外面打交道。
 * chat = 对话页（私信）：绑定一个 NPC，消息收发走对话引擎；scene = 场景页：某个地点的画面（place），自由布局，靠动作改变状态；
 * part = 页面片段：不能单独打开，别的页面用 <studio-part name="id"> 引用（手机外框、通用按钮这类多个页面共用的部分）。
 * 可点的元素用 data-el（稳定 id，编辑器定位用）和 data-action（动作 id）标注。
 */
export const Page = z.object({
  id: Id,
  name: z.string().min(1),
  kind: z.enum(['chat', 'scene', 'part']).default('scene'),
  /** chat：和谁对话 */
  npc: Id.nullable().default(null),
  /** chat：群聊的成员（写了就是群聊，npc 不用写）。群里的人都看得到群里说的话 */
  members: z.array(Id).default([]),
  /** scene：这是哪个地点的画面。写了以后，玩家人在这个地点时看到的就是它；打开它 = 走到这个地点 */
  place: Id.nullable().default(null),
  /** 开局停在这个页面 */
  start: z.boolean().default(false),
  /** 页面说明：给 AI 主持人和编辑 Agent 看（这个页面是什么、在这里怎么回应） */
  description: prose,
  /** chat：玩家每发一条消息，游戏时间过去几分钟（0 = 不自动走，只靠主持人和动作推进） */
  minutes: z.number().int().min(0).max(240).default(0),
  html: prose,
})

/** 写 id 的地方也可以写 `{参数名}`（带参数的动作执行时换成玩家选的值） */
const IdOrParam = z.string().regex(/^(?:[a-z0-9][a-z0-9_-]{0,47}|\{[a-zA-Z_]\w*\})$/, 'id 只能用小写字母、数字、下划线和连字符，或者写 {参数名}')

/**
 * 动作的效果：引擎按顺序执行，不经过模型。文字里的 `{参数名}` 换成参数的值，`{参数名.name}` 换成那个角色、地点、物品的名字。
 * 简单的事用声明式效果；随机、算式、遍历所有人这类写成脚本（do: script），脚本里也能用 effect() 执行这里的任何一种
 */
export const Effect = z.discriminatedUnion('do', [
  /** 改变量。value 写成 `{参数名}` 就是参数的值；roll 写骰子（「1d6+2」）就用掷出来的数 */
  z.object({ do: z.literal('set'), var: VarRef, value: z.union([z.number(), z.boolean(), z.string()]).default(0), roll: z.string().optional() }),
  z.object({ do: z.literal('add'), var: VarRef, value: z.number().default(0), roll: z.string().optional() }),
  z.object({ do: z.literal('give'), item: Id }),
  z.object({ do: z.literal('take'), item: Id }),
  /** 记进时间线：主持人下一轮会看到；pages 上显示一条系统提示（不写 = 所有对话页） */
  z.object({ do: z.literal('event'), text: z.string().min(1), pages: z.array(Id).default([]) }),
  /**
   * 对话页上的对象主动发一条消息。text = 原样发出；prompt = 交给主持模型按当时的上下文写（写给主持人的提示，玩家看不到）。
   * 两个都写时 text 优先
   */
  z.object({ do: z.literal('message'), page: Id, text: z.string().default(''), prompt: z.string().default('') }),
  /** NPC 走到某个地点（to = null：离场）。走到玩家所在的地方，就能和玩家面对面说话 */
  z.object({ do: z.literal('move'), npc: IdOrParam, to: IdOrParam.nullable() }),
  /** 玩家角色走到某个地点（不检查出口：这是剧本安排的），进入地点的自动脚本照常运行，打开的界面收起 */
  z.object({ do: z.literal('go'), to: IdOrParam }),
  /** 给玩家看一个页面（叠在场景上面的界面：信、地图、来电……）；page = null 收起，回到所在地点的画面 */
  z.object({ do: z.literal('show'), page: Id.nullable() }),
  /** 运行一段规则脚本（scripts 里 kind 为 tool 的）：input 是传给它的参数，动作的参数会一起传进去 */
  z.object({ do: z.literal('script'), script: Id, input: z.record(z.string(), z.unknown()).default({}) }),
  /** 推进游戏时间：minutes 分钟，或到下一个 toHour 点（例如 1 = 凌晨一点） */
  z.object({ do: z.literal('time'), minutes: z.number().int().min(1).max(60 * 24).optional(), toHour: z.number().min(0).max(23.99).optional() }),
  /** 这一局结束 */
  z.object({ do: z.literal('end'), title: z.string().min(1), epilogue: z.string().default('') }),
])
export type Effect = z.infer<typeof Effect>

export const Action = z.object({
  id: Id,
  name: z.string().min(1),
  /** 给 AI 看：这个动作在故事里意味着什么 */
  description: prose,
  /**
   * 参数：做的时候要选的东西（给谁送饭、建哪座建筑）。页面上写 data-arg-参数名="值"，或 studio.act(id, { 参数名: 值 })；
   * 主持人执行时在 args 里给。效果、条件里用 {参数名} 引用。once 不分参数：做过一次就算做过
   */
  params: z.record(z.string().regex(/^[a-zA-Z_]\w*$/), ParamDef).default({}),
  /** 前置条件：不满足时引擎拒绝 */
  when: z.array(Condition).default([]),
  /** 只能做一次 */
  once: z.boolean().default(false),
  /**
   * 谁能做：player = 玩家角色（在画面上点，或者玩家说了要做、主持人替他执行）；NPC id = 这个 NPC（主持人扮演他时执行）；
   * npc = 任何 NPC（包括主持人临场加的路人）；host = 主持人自己按剧情需要执行（给玩家看一封信、让天黑下来）。
   * 不写 = 只有玩家
   */
  by: z.array(Id).default(['player']),
  /** 只能玩家亲手点：主持人不能替玩家执行（结局选择、花钱这类关键决定） */
  manual: z.boolean().default(false),
  effects: z.array(Effect).default([]),
})

/**
 * 触发器：条件满足（并且到了 at 指定的游戏时间）时，引擎自动执行效果，不需要玩家点。
 * 引擎在玩家点了动作、换了页面、每一回合结束之后检查。主动消息（message）由它发出
 */
export const Trigger = z.object({
  id: Id,
  name: z.string().min(1),
  /** 给 AI 看：这件事在故事里意味着什么 */
  description: prose,
  when: z.array(Condition).default([]),
  /** 游戏时间到了这个钟点才触发（"01:00"；从开局起算第一次到这个钟点） */
  at: z
    .string()
    .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null),
  /** 只触发一次（默认）；关掉后条件一直满足就每次检查都触发 */
  once: z.boolean().default(true),
  /** day = 每天到 at 这个钟点触发一次（不管 once）。一次跳过好几天时只补一次 */
  every: z.enum(['day']).nullable().default(null),
  effects: z.array(Effect).default([]),
})

/** 素材：图片本体存在内容寻址的 blob 里（hash），作品里只记元信息；页面里写 asset:<id> 引用 */
export const Asset = z.object({
  id: Id,
  name: z.string().min(1),
  /** 文件名，例如 living-room.jpg（导出时放在 assets/ 下） */
  file: z.string().min(1),
  mime: z.string().default('image/png'),
  hash: z.string().regex(/^[a-f0-9]{16,64}$/),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  /** 生成用的提示词（重新生成时用） */
  prompt: prose,
  /** 图上有什么、东西大概在哪：给看不到图的模型用 */
  alt: prose,
  /**
   * 图层：从另一张图（of）上「只改一处」生成，抠出改动的那一块，透明背景。
   * left / top / width 是它在原图上的位置（百分比），页面里照这个摆就能和原图严丝合缝地叠上
   */
  layer: z.object({ of: Id, left: z.number(), top: z.number(), width: z.number() }).optional(),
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
  visibility: z.preprocess(kpToGm, z.enum(['player', 'gm'])).default('player'),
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
export const Script = z.object({
  id: Id,
  name: z.string().min(1),
  kind: z.enum(['tool', 'lib', 'hook']).default('tool'),
  /** tool：给 KP 的说明；hook：什么时候运行、做什么 */
  description: prose,
  /** tool 的参数 */
  params: z.record(z.string(), ParamDef).default({}),
  /** tool：主持人能不能直接调用（不写 = 能）。false = 只给动作、触发器的 do: script 用（每天的结算、掷骰搜集这类引擎的事） */
  host: z.boolean().optional(),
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
  /** 封面：一张素材的 id（剧本列表的卡片上显示，建议竖图 3:4） */
  cover: Id.optional(),
  /** 一局最多几名角色（一个玩家同时扮演）。不写 = 1，开局时单选 */
  party: z.number().int().min(1).max(4).optional(),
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
  pages: z.array(Page).default([]),
  actions: z.array(Action).default([]),
  triggers: z.array(Trigger).default([]),
  assets: z.array(Asset).default([]),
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
export type Page = z.infer<typeof Page>
export type Action = z.infer<typeof Action>
export type Trigger = z.infer<typeof Trigger>
export type Asset = z.infer<typeof Asset>
export type WorldDoc = z.infer<typeof WorldDoc>

export const KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators', 'vars', 'scripts', 'pages', 'actions', 'triggers', 'assets'] as const
/** 世界设定（地图、人物、物品……）和规则（变量、脚本）分开显示 */
export const WORLD_KINDS = ['locations', 'npcs', 'items', 'quests', 'lore', 'investigators'] as const
export const RULE_KINDS = ['vars', 'scripts'] as const
/** 玩家看到的界面：页面、动作、素材 */
export const UI_KINDS = ['pages', 'actions', 'triggers', 'assets'] as const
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
  pages: '页面',
  actions: '动作',
  triggers: '触发器',
  assets: '素材',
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
  pages: Page,
  actions: Action,
  triggers: Trigger,
  assets: Asset,
} as const

export type Entity = Location | Npc | Item | Quest | Lore | Investigator | VarDef | Script | Page | Action | Trigger | Asset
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
