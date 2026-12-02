// 试玩快照：把某个作品版本编译成只读、自包含的运行时数据。运行时和 AI KP 只读它，不读作品库。
import type { Clue, Node, ScenarioDoc } from '@trpg/schema'

export type Difficulty = 'regular' | 'hard' | 'extreme'
export interface Method {
  raw: string
  /** auto = 进入节点自动获得；skill = 需要技能检定；roleplay = 靠扮演/行动（询问、贿赂……），由 KP 判断 */
  kind: 'auto' | 'skill' | 'roleplay'
  skill: string | null
  difficulty: Difficulty
}

export interface SnapClue extends Clue {
  methods: Method[]
  /** 所有方式都是技能检定：KP 只能通过 roll_check 成功来发放 */
  gated: boolean
}
export interface SnapNode extends Node {
  clues: string[]
  children: string[]
}
export interface Snapshot {
  workId: string
  version: number
  hash: string
  title: string
  intro: string
  start: string
  nodes: Record<string, SnapNode>
  clues: Record<string, SnapClue>
  names: Record<string, string>
}

/** CoC 7 版调查员技能（演示用预设卡） */
export const DEFAULT_SKILLS: Record<string, number> = {
  侦查: 60, 图书馆使用: 70, 聆听: 50, 话术: 45, 说服: 50, 心理学: 50, 神秘学: 30, 医学: 40, 会计: 35, 信用评级: 40,
  生物学: 20, 历史: 40, 格斗: 50, 闪避: 35, 恐吓: 30, 潜行: 40, 锁匠: 20, 急救: 40, 魅惑: 40, 法律: 30, 考古学: 20, 克苏鲁神话: 0, 幸运: 50,
}
const DIFFICULTY: Record<string, Difficulty> = { 普通: 'regular', 困难: 'hard', 极难: 'extreme', regular: 'regular', hard: 'hard', extreme: 'extreme' }
const AUTO = ['自动', 'auto']

export function parseMethod(raw: string): Method {
  const [head, tail] = raw.split('/').map((s) => s.trim())
  if (AUTO.some((w) => raw.toLowerCase().includes(w))) return { raw, kind: 'auto', skill: null, difficulty: 'regular' }
  if (head in DEFAULT_SKILLS) return { raw, kind: 'skill', skill: head, difficulty: DIFFICULTY[tail ?? ''] ?? 'regular' }
  return { raw, kind: 'roleplay', skill: null, difficulty: 'regular' }
}

function hashString(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o)
    for (const v of Object.values(o)) deepFreeze(v)
  }
  return o
}

export function compileSnapshot(doc: ScenarioDoc, workId: string, version: number): Snapshot {
  const nodes: Record<string, SnapNode> = {}
  for (const n of doc.nodes) nodes[n.id] = { ...structuredClone(n), clues: [], children: [] }
  for (const n of doc.nodes) if (n.parent && nodes[n.parent]) nodes[n.parent].children.push(n.id)
  const clues: Record<string, SnapClue> = {}
  for (const c of doc.clues) {
    const methods = c.reveal.map(parseMethod)
    clues[c.id] = { ...structuredClone(c), methods, gated: methods.length > 0 && methods.every((m) => m.kind === 'skill') }
    nodes[c.node]?.clues.push(c.id)
  }
  const names: Record<string, string> = {}
  for (const x of [...doc.nodes, ...doc.clues, ...doc.revelations, ...doc.world]) names[x.id] = x.title
  const tops = doc.nodes.filter((n) => n.start && !n.parent)
  const start = (tops[0] ?? doc.nodes.find((n) => n.start) ?? doc.nodes[0])?.id
  if (!start) throw new Error('作品没有节点，无法试玩')
  const body = { workId, version, title: doc.meta.title, intro: doc.meta.text, start, nodes, clues, names }
  return deepFreeze({ ...body, hash: hashString(JSON.stringify(body)) })
}
