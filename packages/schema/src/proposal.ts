// 评估一份提案：应用 ops → 完整校验 → 与基线比较诊断 → diff。编辑器、AI 助手、服务端共用这一个函数。
import type { ScenarioDoc } from './doc'
import { diffDocs } from './diff'
import type { DiffEntry } from './diff'
import { applyOps, Op, OpError } from './ops'
import { diagKey, validateDoc } from './validate'
import type { Diagnostic } from './validate'

export interface ProposalEvaluation {
  /** 能否落成新版本 */
  ok: boolean
  /** 阻止落版的问题：schema/结构错误，或者这次修改新引入的「不可达节点」 */
  blocking: Diagnostic[]
  /** 这次修改新引入的提醒（R1–R3 等），不阻止落版，但会在预览里标出并返回给 AI */
  introduced: Diagnostic[]
  /** 这次修改消除掉的提醒 */
  resolved: Diagnostic[]
  /** 新版本的全部诊断 */
  diagnostics: Diagnostic[]
  diff: DiffEntry[]
  doc: ScenarioDoc | null
}

/** 会阻止落版的提醒：新引入的不可达节点（加了分支却走不到，几乎总是 bug）。 */
const BLOCKING_WARNINGS = new Set(['R5-unreachable'])

export function evaluateOps(base: ScenarioDoc, rawOps: unknown[]): ProposalEvaluation {
  const fail = (blocking: Diagnostic[]): ProposalEvaluation => ({ ok: false, blocking, introduced: [], resolved: [], diagnostics: blocking, diff: [], doc: null })
  const ops: Op[] = []
  for (const [i, raw] of rawOps.entries()) {
    const p = Op.safeParse(raw)
    if (!p.success) return fail(p.error.issues.map((x) => ({ severity: 'error', code: 'op-schema', message: `第 ${i + 1} 个操作 ${x.path.join('.')}: ${x.message}`, entity: null })))
    ops.push(p.data)
  }
  let next: ScenarioDoc
  try {
    next = applyOps(base, ops)
  } catch (e) {
    if (e instanceof OpError) return fail([{ severity: 'error', code: 'op-target', message: e.message, entity: null }])
    throw e
  }
  const before = validateDoc(base)
  const after = validateDoc(next)
  if (!after.ok) return { ...fail(after.diagnostics.filter((d) => d.severity === 'error')), diagnostics: after.diagnostics }
  const old = new Set(before.diagnostics.map(diagKey))
  const now = new Set(after.diagnostics.map(diagKey))
  const introduced = after.diagnostics.filter((d) => !old.has(diagKey(d)))
  const resolved = before.diagnostics.filter((d) => !now.has(diagKey(d)))
  const blocking = introduced.filter((d) => BLOCKING_WARNINGS.has(d.code))
  return { ok: blocking.length === 0, blocking, introduced, resolved, diagnostics: after.diagnostics, diff: diffDocs(base, after.doc!), doc: after.doc }
}
