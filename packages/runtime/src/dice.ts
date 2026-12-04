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
  /** 「3」「1d4」「2d6+1」「1d4+1d4+1d6」：从左到右掷 */
  roll(expr: string): number {
    const p = parseDice(expr)
    if (!p) throw new Error(`无法解析的骰子表达式 ${expr}`)
    let sum = 0
    for (const t of p.terms) for (let i = 0; i < t.count; i++) sum += t.sign * this.die(t.sides)
    return sum + p.flat
  }
}

export interface DiceTerm {
  count: number
  sides: number
  sign: 1 | -1
}
/** 骰子表达式：若干项「NdM」或常数相加减，例如「2d6+1」「1d4+1d4+1d6」「1d6-1」。最多 8 项、骰子总数不超过 100 */
export function parseDice(expr: string): { terms: DiceTerm[]; flat: number } | null {
  const e = expr.replace(/\s+/g, '').toLowerCase()
  if (!e || !/^[+-]?(\d{0,2}d\d{1,3}|\d{1,3})([+-](\d{0,2}d\d{1,3}|\d{1,3}))*$/.test(e)) return null
  const terms: DiceTerm[] = []
  let flat = 0
  for (const m of e.matchAll(/([+-]?)(?:(\d{0,2})d(\d{1,3})|(\d{1,3}))/g)) {
    const sign = m[1] === '-' ? -1 : 1
    if (m[3]) {
      const count = m[2] ? Number(m[2]) : 1
      const sides = Number(m[3])
      if (count < 1 || sides < 1) return null
      terms.push({ count, sides, sign })
    } else flat += sign * Number(m[4])
  }
  if (terms.length + (flat ? 1 : 0) > 8 || terms.reduce((a, t) => a + t.count, 0) > 100) return null
  return { terms, flat }
}

export function maxDice(expr: string): number {
  const p = parseDice(expr)
  return p ? p.terms.reduce((a, t) => a + (t.sign > 0 ? t.count * t.sides : -t.count), 0) + p.flat : Infinity
}
