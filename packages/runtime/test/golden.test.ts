// 对照：CoC 规则（现在是规则包脚本）和原来写死在引擎里的实现逐字一致。golden/coc.jsonl 由旧引擎生成（CAPTURE=1）。
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { execute, type GameState, initialState, Rejected } from '../src'
import { CASES } from './golden-cases'

const FILE = path.join(import.meta.dirname, 'golden', 'coc.jsonl')

/** 和状态结构无关的投影：只看数值 */
export function project(s: GameState, full: boolean) {
  const anyS = s as unknown as { players: Record<string, unknown>[]; npcs: Record<string, { damage?: number }> }
  return {
    rng: s.rng,
    players: anyS.players.map((p) => {
      const v = (p.vars ?? p) as Record<string, unknown>
      return { hp: v.hp, hpMax: v.hpMax ?? v.hp_max, san: v.san, sanStart: v.sanStart ?? v.san_start, mp: v.mp, money: v.money, conditions: v.conditions, ...(full ? { skills: v.skills, stats: v.stats } : {}) }
    }),
    npcDamage: Object.fromEntries(Object.entries(anyS.npcs).map(([k, n]) => [k, (n as { vars?: { wounds?: number }; damage?: number }).vars?.wounds ?? n.damage ?? 0])),
  }
}

async function runCase(c: (typeof CASES)[number]) {
  let s = initialState(doc, c.players, c.seed)
  for (const [cmd, input] of c.pre ?? []) s = (await execute(doc, s, cmd as never, input)).state
  try {
    const r = await execute(doc, s, c.cmd as never, c.input)
    return { result: r.result, events: r.events, state: project(r.state, c.cmd === 'adjust_player') }
  } catch (e) {
    if (e instanceof Rejected) return { rejected: e.message }
    throw e
  }
}

describe('CoC 规则对照', () => {
  it('和旧引擎逐字一致', async () => {
    const got = []
    for (const c of CASES) got.push(await runCase(c))
    if (process.env.CAPTURE) {
      writeFileSync(FILE, `${got.map((x) => JSON.stringify(x)).join('\n')}\n`)
      return
    }
    const want = readFileSync(FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as unknown)
    expect(got.length).toBe(want.length)
    for (let i = 0; i < want.length; i++) expect({ i, case: CASES[i], ...got[i] }).toEqual({ i, case: CASES[i], ...(want[i] as object) })
  })
})
