// 新建作品用的起点：原创演示模组「渡口夜灯」（seed/ferry-lantern/），以及只有一个地点的空白作品。
// 仅 Node：演示模组从文件夹读取，所以导出的 zip 和仓库里的文件逐字节一致。
import path from 'node:path'

import { type FileTree, parseModule, serializeModule } from './files'
import { readTree } from './fs'
import { DEFAULT_RULESET, type Ruleset, RULESETS } from './rulesets'
import { INVESTIGATOR_TEMPLATES } from './templates'
import type { WorldDoc } from './world'

export const DEMO_DIR = path.resolve(import.meta.dirname, '../seed/ferry-lantern')

function load(dir: string): { doc: WorldDoc; files: FileTree } {
  const files = readTree(dir)
  const r = parseModule(files)
  if (!r.doc) throw new Error(`模组解析失败（${dir}）：\n${r.issues.map((i) => `${i.path}${i.line ? `:${i.line}` : ''} ${i.message}`).join('\n')}`)
  return { doc: r.doc, files }
}

const demo = load(DEMO_DIR)
/** 演示模组「渡口夜灯」 */
export const DEMO_SEED: WorldDoc = demo.doc
export const demoFiles = (): FileTree => ({ ...demo.files })

const rulesetOf = (id?: string): Ruleset => RULESETS.find((r) => r.id === id) ?? DEFAULT_RULESET

/** 空白作品：一个起始地点 + 一名默认调查员，刚好能通过校验、能开局试玩。规则包整份复制进来 */
export function blankDoc(title = '未命名作品', ruleset?: string): WorldDoc {
  const rs = rulesetOf(ruleset)
  return { ...bare(title, rs.id === 'coc7'), meta: { ...bare(title, true).meta, ruleset: rs.part.ruleset, rules: rs.part.rules }, vars: structuredClone(rs.part.vars), scripts: structuredClone(rs.part.scripts) }
}
function bare(title: string, investigator: boolean): WorldDoc {
  return {
    meta: { title, subtitle: '', premise: '', kp: '', opening: '（这是第一段叙述。在「模组总览 → 开场」里改写它。）', startLocation: 'start', startDay: 1, startHour: 9, rules: '' },
    locations: [{ id: 'start', name: '起点', public: '（玩家在这里看到的场景。在地点「起点」里改写它。）', kp: '', exits: [] }],
    npcs: [],
    items: [],
    quests: [],
    lore: [],
    investigators: investigator ? [{ ...INVESTIGATOR_TEMPLATES[0].make(), id: 'investigator' }] : [{ id: 'investigator', name: '主角', occupation: '', public: '', values: {}, items: [] }],
    vars: [],
    scripts: [],
  }
}
/** 规则包的文件原样复制（保留作者能读的排版和注释），其余由序列化生成 */
export const blankFiles = (title?: string, ruleset?: string): FileTree => {
  const rs = rulesetOf(ruleset)
  return Object.fromEntries(Object.entries({ ...serializeModule(bare(title ?? '未命名作品', rs.id === 'coc7')), ...rs.files }).sort(([a], [b]) => a.localeCompare(b)))
}

export const STARTERS = {
  demo: { label: '示例模组「渡口夜灯」', doc: () => DEMO_SEED, files: demoFiles },
  blank: { label: '空白作品', doc: blankDoc, files: blankFiles },
} as const
export type StarterId = keyof typeof STARTERS
export { DEFAULT_RULESET, ensureRules, type Ruleset, RULESETS, withRuleset } from './rulesets'
