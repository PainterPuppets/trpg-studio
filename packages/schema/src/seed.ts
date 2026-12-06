// 新建作品用的起点：原创演示模组「渡口夜灯」（seed/ferry-lantern/），以及只有一个地点的空白作品。
// 仅 Node：演示模组从文件夹读取，所以导出的 zip 和仓库里的文件逐字节一致。
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { type FileTree, parseModule, serializeModule } from './files'
import { readBinaries, readTree } from './fs'
import { DEFAULT_RULESET, type Ruleset, RULESETS } from './rulesets'
import { INVESTIGATOR_TEMPLATES } from './templates'
import type { WorldDoc } from './world'

export const DEMO_DIR = path.resolve(import.meta.dirname, '../seed/ferry-lantern')

/** 模组文件夹：文本文件 + assets/ 下的图片（封面之类，新建作品时放进图片库） */
function load(dir: string): { doc: WorldDoc; files: FileTree; images: Record<string, Uint8Array> } {
  const files = readTree(dir)
  const r = parseModule(files)
  if (!r.doc) throw new Error(`模组解析失败（${dir}）：\n${r.issues.map((i) => `${i.path}${i.line ? `:${i.line}` : ''} ${i.message}`).join('\n')}`)
  const images = existsSync(path.join(dir, 'assets')) ? readBinaries(path.join(dir, 'assets')) : {}
  return { doc: r.doc, files, images }
}

const demo = load(DEMO_DIR)
/** 试题作品《我的合租室友是主播》的初始版（v1）：私信页、阿柚、开场、世界书 */
export const ROOMMATE_DIR = path.resolve(import.meta.dirname, '../seed/roommate')
const roommate = load(ROOMMATE_DIR)
export const ROOMMATE_SEED: WorldDoc = roommate.doc
export const roommateFiles = (): FileTree => ({ ...roommate.files })
/**
 * 试题作品的完整版本链（初始版 → 加客厅 → 局部调整 → 世界书），由 server/tools/export-history.ts 从真实创作过程导出：
 * 每版一个文件夹，图片按 hash 放在 assets/。第一次启动时整条链导入，评审者能从历史版本里玩任何一版。
 */
export const ROOMMATE_HISTORY_DIR = path.resolve(import.meta.dirname, '../seed/roommate-history')
export function roommateHistory(): { versions: { message: string; files: FileTree }[]; images: Record<string, Uint8Array> } | null {
  const list = path.join(ROOMMATE_HISTORY_DIR, 'versions.json')
  if (!existsSync(list)) return null
  const meta = JSON.parse(readFileSync(list, 'utf8')) as { version: number; message: string }[]
  return {
    versions: meta.map((v) => ({ message: v.message, files: readTree(path.join(ROOMMATE_HISTORY_DIR, `v${v.version}`)) })),
    images: readBinaries(path.join(ROOMMATE_HISTORY_DIR, 'assets')),
  }
}
/** 生存小样《停电第七天》：只写作品文件、不改引擎做出来的末世生存（NPC 的数值、每天结算、带参数的动作、随机遭遇、基地有画面而外出是叙述） */
export const SURVIVAL_DIR = path.resolve(import.meta.dirname, '../seed/survival')
const survival = load(SURVIVAL_DIR)
export const SURVIVAL_SEED: WorldDoc = survival.doc
export const survivalFiles = (): FileTree => ({ ...survival.files })
/** 演示模组「渡口夜灯」 */
export const DEMO_SEED: WorldDoc = demo.doc
export const demoFiles = (): FileTree => ({ ...demo.files })

/** ruleset：规则包 id；'none' = 不带规则（规则名为空，读取时不会被补成 CoC），由 Agent 起草时自己决定要不要套规则包 */
export const NO_RULESET = 'none'
const rulesetOf = (id?: string): Ruleset | null => (id === NO_RULESET ? null : (RULESETS.find((r) => r.id === id) ?? DEFAULT_RULESET))

/** 空白作品：一个起始地点 + 一名默认角色，刚好能通过校验、能开局试玩。规则包整份复制进来 */
export function blankDoc(title = '未命名作品', ruleset?: string): WorldDoc {
  const rs = rulesetOf(ruleset)
  const doc = bare(title, rs?.id === 'coc7')
  if (!rs) return { ...doc, meta: { ...doc.meta, ruleset: '' } }
  return { ...doc, meta: { ...doc.meta, ruleset: rs.part.ruleset, rules: rs.part.rules, terms: rs.part.terms }, vars: structuredClone(rs.part.vars), scripts: structuredClone(rs.part.scripts) }
}
function bare(title: string, investigator: boolean): WorldDoc {
  return {
    meta: { title, subtitle: '', premise: '', kp: '', opening: '（这是第一段叙述。在「剧本总览 → 开场」里改写它。）', guide: '', startLocation: 'start', startDay: 1, startHour: 9, rules: '' },
    locations: [{ id: 'start', name: '起点', public: '（玩家在这里看到的场景。在地点「起点」里改写它。）', kp: '', exits: [] }],
    npcs: [],
    items: [],
    quests: [],
    lore: [],
    investigators: investigator ? [{ ...INVESTIGATOR_TEMPLATES[0].make(), id: 'investigator' }] : [{ id: 'investigator', name: '主角', occupation: '', public: '', values: {}, items: [] }],
    vars: [],
    scripts: [],
    pages: [],
    actions: [],
    triggers: [],
    assets: [],
  }
}
/** 规则包的文件原样复制（保留作者能读的排版和注释），其余由序列化生成 */
export const blankFiles = (title?: string, ruleset?: string): FileTree => {
  const rs = rulesetOf(ruleset)
  const files = rs ? { ...serializeModule(bare(title ?? '未命名作品', rs.id === 'coc7')), ...rs.files } : serializeModule(blankDoc(title, NO_RULESET))
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)))
}

export const STARTERS = {
  demo: { label: '示例模组「渡口夜灯」', doc: () => DEMO_SEED, files: demoFiles, images: () => demo.images },
  roommate: { label: '示例作品《我的合租室友是主播》', doc: () => ROOMMATE_SEED, files: roommateFiles, images: () => roommate.images },
  survival: { label: '示例作品《停电第七天》（末世生存）', doc: () => SURVIVAL_SEED, files: survivalFiles, images: () => survival.images },
  blank: { label: '空白作品', doc: blankDoc, files: blankFiles, images: () => ({}) as Record<string, Uint8Array> },
} as const
export type StarterId = keyof typeof STARTERS
export { DEFAULT_RULESET, ensureRules, type Ruleset, RULESETS, withRuleset } from './rulesets'
