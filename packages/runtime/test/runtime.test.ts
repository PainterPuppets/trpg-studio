import { loadLighthouse } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { compileSnapshot, playerView, RuntimeMismatch, startGame, step } from '../src/index'
import type { GameEvent, GameState, TurnInput } from '../src/index'

const snap = compileSnapshot(loadLighthouse(), 'w1', 1)

const SCRIPT: TurnInput[] = [
  { player: '我看看信封里还有什么', commands: [{ tool: 'roll_check', skill: '侦查', clue: 'harbor-ticket' }], narration: '……' },
  { player: '去图书馆', commands: [{ tool: 'move_to_node', node: 'library' }] },
  { player: '翻旧报纸', commands: [{ tool: 'roll_check', skill: '图书馆使用', clue: 'old-newspaper' }] },
  { player: '看到报纸上的照片', commands: [{ tool: 'san_loss', success: '0', failure: '1d4', reason: '溺尸照片' }] },
]

function play(seed: string, script = SCRIPT) {
  let { state, events } = startGame(snap, seed)
  const all: GameEvent[] = [...events]
  for (const input of script) {
    const r = step(snap, state, input)
    state = r.state
    all.push(...r.events)
  }
  return { state, events: all }
}

describe('step 的确定性', () => {
  it('同一种子 + 同一输入 → 完全相同的事件与状态', () => {
    expect(play('seed-42')).toEqual(play('seed-42'))
  })

  it('骰子只取决于种子：换种子结果不同', () => {
    const rolls = (seed: string) => play(seed).events.filter((e) => e.type === 'roll').map((e) => (e.type === 'roll' ? e.roll : 0))
    expect(rolls('a')).not.toEqual(rolls('b'))
  })

  it('从存档的回合记录重放，得到与存档一致的状态', () => {
    const live = play('replay')
    // 存档只保存 (seed, 回合输入)；重放即可复现
    const replayed = play(live.state.seed)
    expect(replayed.state).toEqual(live.state)
  })

  it('step 不修改传入的状态，快照是冻结的', () => {
    const { state } = startGame(snap, 's')
    const before = JSON.stringify(state)
    step(snap, state, { player: 'x', commands: [{ tool: 'move_to_node', node: 'library' }] })
    expect(JSON.stringify(state)).toBe(before)
    expect(Object.isFrozen(snap.nodes.library)).toBe(true)
  })

  it('存档与快照版本不符时拒绝运行', () => {
    const other = compileSnapshot(loadLighthouse(), 'w1', 2)
    const { state } = startGame(snap, 's')
    expect(() => step(other, state, { player: 'x' })).toThrow(RuntimeMismatch)
  })
})

describe('游戏规则', () => {
  it('进入开场节点自动获得「自动」线索，并解锁它们指向的节点', () => {
    const { state } = startGame(snap, 's')
    expect(state.clues).toEqual(['keeper-will', 'mayor-letter'])
    const dests = playerView(snap, state).destinations.map((d) => d.id)
    expect(dests).toEqual(expect.arrayContaining(['library', 'mayor']))
    expect(dests).not.toContain('lighthouse')
  })

  it('能走到终局并按写好的结局结束', () => {
    let s: GameState = startGame(snap, 's').state
    const go = (cmds: unknown[]) => (s = step(snap, s, { player: '…', commands: cmds }).state)
    go([{ tool: 'move_to_node', node: 'mayor' }])
    go([{ tool: 'grant_clue', clue: 'mayor-mentions-library' }]) // 「交谈」是扮演方式，KP 可直接发放
    go([{ tool: 'move_to_node', node: 'library' }])
    go([{ tool: 'grant_clue', clue: 'borrow-record' }])
    // 主动节点由 KP 按触发条件引入（PC 查过图书馆之后）
    go([{ tool: 'move_to_node', node: 'cultist-hunters' }])
    go([{ tool: 'grant_clue', clue: 'hunter-tattoo' }])
    go([{ tool: 'move_to_node', node: 'lighthouse' }])
    expect(s.current).toBe('lighthouse')
    go([{ tool: 'end_game', ending: '阻止仪式' }])
    expect(s.status).toBe('ended')
    expect(s.ending).toMatch(/^阻止仪式/)
  })
})
