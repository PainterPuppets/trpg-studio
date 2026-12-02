// 有类型的修改操作。AI 助手（propose_ops）和创作者手动编辑都只能通过它们改作品。
import { z } from 'zod'

import { Clue, Id, Meta, Node, Revelation, ScenarioDoc, WorldEntity } from './doc'

const NodePatch = Node.omit({ id: true }).partial()
const CluePatch = Clue.omit({ id: true }).partial()
const RevelationPatch = Revelation.omit({ id: true }).partial()
const WorldPatch = WorldEntity.omit({ id: true }).partial()
const MetaPatch = Meta.omit({ id: true }).partial()

// patch 里的字段不能用 default 补齐，否则「没写」会被当成「改回默认值」
const noDefaults = <T extends z.ZodObject>(s: T) =>
  z.object(Object.fromEntries(Object.entries(s.shape).map(([k, v]) => [k, unwrapDefault(v as z.ZodType).optional()]))) as unknown as T
function unwrapDefault(t: z.ZodType): z.ZodType {
  let x: z.ZodType = t
  while (x instanceof z.ZodOptional || x instanceof z.ZodDefault) x = (x as z.ZodOptional<z.ZodType>).unwrap() as z.ZodType
  return x
}

export const LinkRel = z.enum(['leads', 'supports', 'refutes'])

export const Op = z.discriminatedUnion('op', [
  z.object({ op: z.literal('addNode'), node: Node }),
  z.object({ op: z.literal('editNode'), id: Id, patch: noDefaults(NodePatch) }),
  z.object({ op: z.literal('removeNode'), id: Id }),
  z.object({ op: z.literal('addClue'), clue: Clue }),
  z.object({ op: z.literal('editClue'), id: Id, patch: noDefaults(CluePatch) }),
  z.object({ op: z.literal('removeClue'), id: Id }),
  z.object({ op: z.literal('link'), clue: Id, rel: LinkRel, target: Id }),
  z.object({ op: z.literal('unlink'), clue: Id, rel: LinkRel, target: Id }),
  z.object({ op: z.literal('addRevelation'), revelation: Revelation }),
  z.object({ op: z.literal('editRevelation'), id: Id, patch: noDefaults(RevelationPatch) }),
  z.object({ op: z.literal('removeRevelation'), id: Id }),
  z.object({ op: z.literal('addWorld'), entity: WorldEntity }),
  z.object({ op: z.literal('editWorld'), id: Id, patch: noDefaults(WorldPatch) }),
  z.object({ op: z.literal('removeWorld'), id: Id }),
  z.object({ op: z.literal('editMeta'), patch: noDefaults(MetaPatch) }),
])
export type Op = z.infer<typeof Op>
export type OpInput = z.input<typeof Op>

/** 一次提案：基于哪个版本、改什么、为什么。 */
export const ProposalInput = z.object({
  baseVersion: z.number().int().positive(),
  ops: z.array(Op).min(1).max(100),
  rationale: z.string().default(''),
})
export type ProposalInput = z.infer<typeof ProposalInput>

export class OpError extends Error {
  constructor(
    public index: number,
    message: string,
  ) {
    super(`第 ${index + 1} 个操作：${message}`)
  }
}

/** 纯函数：把 ops 依次应用到 doc 上，返回新 doc（输入不变）。目标不存在 / id 已存在时抛 OpError。 */
export function applyOps(base: ScenarioDoc, ops: Op[]): ScenarioDoc {
  const doc: ScenarioDoc = structuredClone(base)
  ops.forEach((op, i) => applyOne(doc, op, i))
  return doc
}

function findIn<T extends { id: string }>(list: T[], id: string, what: string, i: number): T {
  const x = list.find((e) => e.id === id)
  if (!x) throw new OpError(i, `${what} '${id}' 不存在`)
  return x
}
function removeFrom<T extends { id: string }>(list: T[], id: string, what: string, i: number) {
  const idx = list.findIndex((e) => e.id === id)
  if (idx < 0) throw new OpError(i, `${what} '${id}' 不存在`)
  list.splice(idx, 1)
}
function assertNew(doc: ScenarioDoc, id: string, i: number) {
  const taken = [doc.meta.id, ...doc.nodes.map((x) => x.id), ...doc.clues.map((x) => x.id), ...doc.revelations.map((x) => x.id), ...doc.world.map((x) => x.id), ...doc.timeline.map((x) => x.id)]
  if (taken.includes(id)) throw new OpError(i, `id '${id}' 已存在`)
}

function applyOne(doc: ScenarioDoc, op: Op, i: number) {
  switch (op.op) {
    case 'addNode':
      assertNew(doc, op.node.id, i)
      doc.nodes.push(structuredClone(op.node))
      return
    case 'editNode':
      Object.assign(findIn(doc.nodes, op.id, '节点', i), structuredClone(op.patch))
      return
    case 'removeNode':
      removeFrom(doc.nodes, op.id, '节点', i)
      doc.clues = doc.clues.filter((c) => c.node !== op.id) // 节点里的线索随节点一起删除
      return
    case 'addClue':
      assertNew(doc, op.clue.id, i)
      doc.clues.push(structuredClone(op.clue))
      return
    case 'editClue':
      Object.assign(findIn(doc.clues, op.id, '线索', i), structuredClone(op.patch))
      return
    case 'removeClue':
      removeFrom(doc.clues, op.id, '线索', i)
      return
    case 'link': {
      const c = findIn(doc.clues, op.clue, '线索', i)
      if (!c[op.rel].includes(op.target)) c[op.rel].push(op.target)
      return
    }
    case 'unlink': {
      const c = findIn(doc.clues, op.clue, '线索', i)
      if (!c[op.rel].includes(op.target)) throw new OpError(i, `线索 '${op.clue}' 没有 ${op.rel} → '${op.target}'`)
      c[op.rel] = c[op.rel].filter((t) => t !== op.target)
      return
    }
    case 'addRevelation':
      assertNew(doc, op.revelation.id, i)
      doc.revelations.push(structuredClone(op.revelation))
      return
    case 'editRevelation':
      Object.assign(findIn(doc.revelations, op.id, '揭示', i), structuredClone(op.patch))
      return
    case 'removeRevelation':
      removeFrom(doc.revelations, op.id, '揭示', i)
      return
    case 'addWorld':
      assertNew(doc, op.entity.id, i)
      doc.world.push(structuredClone(op.entity))
      return
    case 'editWorld':
      Object.assign(findIn(doc.world, op.id, '世界实体', i), structuredClone(op.patch))
      return
    case 'removeWorld':
      removeFrom(doc.world, op.id, '世界实体', i)
      return
    case 'editMeta':
      Object.assign(doc.meta, structuredClone(op.patch))
      return
  }
}
