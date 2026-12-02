import { describe, expect, it } from 'vitest'

import { applyOps, blankDoc, evaluateOps, fromIR, Op, runChecks, toIR, validateDoc } from '../src/index'
import { loadLighthouse, parseSeedIR } from '../src/seed'

const key = (d: { code: string; entity: string | null }) => `${d.code}:${d.entity}`

describe('IR 桥接（复用 quest-graph）', () => {
  it('lighthouse 经 fromIR→toIR 往返后，qg 的 R1–R8 结论与原生解析一致', () => {
    const native = parseSeedIR()
    const ours = runChecks(toIR(fromIR(native)))
    expect(ours.map(key).sort()).toEqual(native.diagnostics.map(key).sort())
  })

  it('往返保留节点网：线索的 指向 / 支持 / 否定 边数一致', () => {
    const native = parseSeedIR()
    const ir = toIR(loadLighthouse())
    for (const t of ['leads', 'supports', 'refutes', 'contains', 'subject', 'cast'] as const) {
      expect(ir.edges.filter((e) => e.type === t).length, t).toBe(native.edges.filter((e) => e.type === t).length)
    }
  })

  it('改坏种子后，qg 规则能报出来（R2 入边不足、R5 不可达）', () => {
    const doc = loadLighthouse()
    const broken = applyOps(doc, [
      { op: 'addNode', node: { ...blankDoc('x', 'x').nodes[1], id: 'orphan', title: '孤岛', finale: false, endings: [] } },
    ] as Op[])
    const codes = validateDoc(broken).diagnostics.map((d) => key(d))
    expect(codes).toContain('R5-unreachable:orphan')
    expect(codes).toContain('R2-inbound:orphan')
  })
})

describe('schema 校验', () => {
  it('种子与空白作品都通过', () => {
    expect(validateDoc(loadLighthouse()).ok).toBe(true)
    expect(validateDoc(blankDoc('new-work', '新作品')).ok).toBe(true)
  })

  it('非法 id、缺字段被 zod 拒绝', () => {
    const doc = loadLighthouse() as unknown as { nodes: { id: string }[] }
    doc.nodes[0].id = 'Bad ID'
    const r = validateDoc(doc)
    expect(r.ok).toBe(false)
    expect(r.diagnostics[0].code).toBe('schema')
  })

  it('悬空引用、错误目标、重复 id、父子环都是 error', () => {
    const base = loadLighthouse()
    const cases: [unknown[], string][] = [
      [[{ op: 'link', clue: 'keeper-will', rel: 'leads', target: 'nowhere' }], 'broken-link'],
      [[{ op: 'link', clue: 'keeper-will', rel: 'leads', target: 'mayor-is-leader' }], 'wrong-target'],
      [[{ op: 'editNode', id: 'lighthouse', patch: { parent: 'lantern-room' } }], 'parent-cycle'],
      [[{ op: 'editClue', id: 'keeper-will', patch: { node: 'ghost-node' } }], 'broken-link'],
    ]
    for (const [ops, code] of cases) {
      const ev = evaluateOps(base, ops)
      expect(ev.ok, code).toBe(false)
      expect(ev.blocking.map((d) => d.code), code).toContain(code)
    }
  })
})

describe('ops', () => {
  it('applyOps 不修改输入（旧版本不可变）', () => {
    const base = loadLighthouse()
    const frozen = JSON.stringify(base)
    applyOps(base, [{ op: 'editNode', id: 'library', patch: { title: '新图书馆' } }])
    expect(JSON.stringify(base)).toBe(frozen)
  })

  it('patch 只改写了的字段，不会把其他字段重置为默认值', () => {
    const base = loadLighthouse()
    const ev = evaluateOps(base, [{ op: 'editNode', id: 'client-office', patch: { title: '律师事务所' } }])
    expect(ev.ok).toBe(true)
    const n = ev.doc!.nodes.find((x) => x.id === 'client-office')!
    expect(n.start).toBe(true)
    expect(n.title).toBe('律师事务所')
    expect(ev.diff).toHaveLength(1)
    expect(ev.diff[0].fields.map((f) => f.field)).toEqual(['title'])
  })

  it('未知 op、目标不存在、id 冲突都被拒绝', () => {
    const base = loadLighthouse()
    expect(evaluateOps(base, [{ op: 'deleteEverything' }]).blocking[0].code).toBe('op-schema')
    expect(evaluateOps(base, [{ op: 'editNode', id: 'nope', patch: {} }]).blocking[0].code).toBe('op-target')
    expect(evaluateOps(base, [{ op: 'addRevelation', revelation: { id: 'library', title: 'x' } }]).blocking[0].code).toBe('op-target')
  })

  it('新增一个走不到的节点会被阻止（R5），而原本就有的提醒不算新问题', () => {
    const base = loadLighthouse()
    const ev = evaluateOps(base, [{ op: 'addNode', node: { id: 'secret-cave', type: 'location', title: '秘密洞穴' } }])
    expect(ev.ok).toBe(false)
    expect(ev.blocking.map(key)).toContain('R5-unreachable:secret-cave')
  })

  it('删除节点时一并删除其中的线索，指向它的线索变成悬空引用而被拒绝', () => {
    const ev = evaluateOps(loadLighthouse(), [{ op: 'removeNode', id: 'harbor' }])
    expect(ev.ok).toBe(false)
    expect(ev.blocking.every((d) => d.code === 'broken-link')).toBe(true)
  })
})
