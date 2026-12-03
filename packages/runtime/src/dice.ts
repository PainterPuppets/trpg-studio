// 种子随机：mulberry32。RNG 状态是存档的一部分，所以同样的存档 + 同样的输入 → 同样的骰子。
export function nextRandom(rng: number): [number, number] {
  let t = (rng + 0x6d2b79f5) >>> 0
  let x = Math.imul(t ^ (t >>> 15), t | 1)
  x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
  return [((x ^ (x >>> 14)) >>> 0) / 4294967296, t]
}

export function seedFrom(seed: string | number): number {
  const s = String(seed)
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return h >>> 0
}

export class Dice {
  constructor(public state: number) {}
  die(sides: number): number {
    const [r, s] = nextRandom(this.state)
    this.state = s
    return 1 + Math.floor(r * sides)
  }
  /** [0, 1) 的随机数（给脚本里的 Math.random） */
  random(): number {
    const [r, s] = nextRandom(this.state)
    this.state = s
    return r
  }
  d100(): number {
    return this.die(100)
  }
  /** 「3」「1d4」「2d6+1」 */
  roll(expr: string): number {
    const p = parseDice(expr)
    if (!p) throw new Error(`无法解析的骰子表达式 ${expr}`)
    let sum = p.flat
    for (let i = 0; i < p.count; i++) sum += this.die(p.sides)
    return sum
  }
}

export function parseDice(expr: string): { count: number; sides: number; flat: number } | null {
  const m = /^\s*(?:(\d{1,2})?d(\d{1,3}))?\s*(?:([+-]?)\s*(\d{1,3}))?\s*$/i.exec(expr)
  if (!m || (!m[2] && !m[4])) return null
  const count = m[2] ? Number(m[1] ?? 1) : 0
  const sides = m[2] ? Number(m[2]) : 0
  const flat = m[4] ? Number(m[4]) * (m[3] === '-' ? -1 : 1) : 0
  return { count, sides, flat }
}

export function maxDice(expr: string): number {
  const p = parseDice(expr)
  return p ? p.count * p.sides + p.flat : Infinity
}
