// 规则包：平台自带的规则（变量、工具脚本、规则说明），新建作品时整份复制进作品的 rules/ 文件夹，之后作品自己改。
// 仅 Node：从 rulesets/<id>/ 读取。旧作品（没有 rules/rules.md）读取时补上 CoC 7 版。
import path from 'node:path'

import { type FileTree, parseModule } from './files'
import { readTree } from './fs'
import type { Terms, WorldDoc } from './world'

const DIR = path.resolve(import.meta.dirname, '../rulesets')

export interface Ruleset {
  id: string
  label: string
  blurb: string
  files: FileTree
  /** 规则包本身解析出来的部分 */
  part: Pick<WorldDoc, 'vars' | 'scripts'> & { ruleset: string; rules: string; terms?: Terms }
}

function load(id: string, label: string, blurb: string): Ruleset {
  const files = readTree(path.join(DIR, id))
  // 规则包单独解析：借一个最小的模组外壳
  const shell: FileTree = { ...files, 'module.md': '---\ntype: module\ntitle: x\nstart: x\n---\n', 'world/places/x.md': '---\nid: x\ntype: place\ntitle: x\n---\n\n## 玩家可见\n\nx\n' }
  const r = parseModule(shell)
  if (!r.doc) throw new Error(`规则包 ${id} 解析失败：\n${r.issues.map((i) => `${i.path}${i.line ? `:${i.line}` : ''} ${i.message}`).join('\n')}`)
  return { id, label, blurb, files, part: { vars: r.doc.vars, scripts: r.doc.scripts, ruleset: r.doc.meta.ruleset ?? label, rules: r.doc.meta.rules, terms: r.doc.meta.terms } }
}

export const RULESETS: Ruleset[] = [
  load('coc7', '克苏鲁的呼唤 7 版', '百分骰检定、理智、HP、技能；调查员角色卡。'),
  load('narrative', '纯叙事', '没有骰子和数值，主持人只按故事和常识裁定。'),
]
export const DEFAULT_RULESET = RULESETS[0]

/** 把规则包装进文档（替换原有的规则） */
export function withRuleset(doc: WorldDoc, rs: Ruleset = DEFAULT_RULESET): WorldDoc {
  return { ...doc, meta: { ...doc.meta, ruleset: rs.part.ruleset, rules: rs.part.rules, terms: rs.part.terms }, vars: structuredClone(rs.part.vars), scripts: structuredClone(rs.part.scripts) }
}

/**
 * 读取时补全旧作品：没有规则包的按 CoC 7 版补上（那时规则写死在引擎里，就是 CoC）；
 * 用的是平台规则包、但还没有叫法（terms 出现之前存的）的，补上那个规则包的叫法（CoC：调查员 / KP）
 */
export function ensureRules(doc: WorldDoc): WorldDoc {
  if (doc.meta.ruleset === undefined) {
    if (doc.vars.length || doc.scripts.length) return { ...doc, meta: { ...doc.meta, ruleset: '' } }
    return withRuleset(doc)
  }
  if (doc.meta.terms === undefined) {
    const rs = RULESETS.find((r) => r.part.terms && r.part.ruleset === doc.meta.ruleset)
    if (rs) return { ...doc, meta: { ...doc.meta, terms: structuredClone(rs.part.terms) } }
  }
  return doc
}
