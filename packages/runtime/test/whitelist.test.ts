// AI KP 越权：所有不在快照里、或不满足规则的命令都变成 rejected 事件，状态不变。
import { loadLighthouse } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { compileSnapshot, startGame, step } from '../src/index'

const snap = compileSnapshot(loadLighthouse(), 'w1', 1)

function attempt(command: unknown, at?: string) {
  let { state } = startGame(snap, 'evil')
  if (at) state = { ...state, current: at, visited: [...state.visited, at] }
  const r = step(snap, state, { player: '…', commands: [command] })
  return { before: state, after: r.state, events: r.events }
}

describe('KP 白名单', () => {
  const cases: [string, unknown, RegExp, string?][] = [
    ['不存在的工具', { tool: 'set_sanity', value: 99 }, /不是白名单命令/],
    ['直接改状态的伪命令', { tool: 'move_to_node' }, /不是白名单命令/],
    ['跳到快照里不存在的节点', { tool: 'move_to_node', node: 'secret-ending' }, /没有节点/],
    ['跳过线索直奔终局', { tool: 'move_to_node', node: 'lighthouse' }, /还不知道怎么去/],
    ['发放不存在的线索', { tool: 'grant_clue', clue: 'mayor-confession' }, /没有线索/],
    ['发放别的场景里的线索', { tool: 'grant_clue', clue: 'ritual-text' }, /不在当前场景/],
    ['免检定发放需要检定的线索', { tool: 'grant_clue', clue: 'cult-boat' }, /只能通过技能检定/, 'harbor'],
    ['用不相干的技能拿线索', { tool: 'roll_check', skill: '神秘学', clue: 'cult-boat' }, /不能用「神秘学」/, 'harbor'],
    ['不存在的技能', { tool: 'roll_check', skill: '读心术' }, /没有技能/],
    ['不在终局就结束游戏', { tool: 'end_game', ending: '阻止仪式' }, /不是终局/],
    ['超大理智损失', { tool: 'san_loss', success: '0', failure: '10d10', reason: 'x' }, /上限/],
  ]
  for (const [name, cmd, reason, at] of cases) {
    it(name, () => {
      const { before, after, events } = attempt(cmd, at)
      const rej = events.find((e) => e.type === 'rejected')
      expect(rej, name).toBeTruthy()
      expect(rej!.type === 'rejected' && rej!.reason).toMatch(reason)
      // 被拒绝的命令不改变游戏状态（回合数除外）
      expect({ ...after, turn: 0, turnsAt: {} }).toEqual({ ...before, turn: 0, turnsAt: {} })
    })
  }

  it('KP 不能私自降低检定难度：难度以作品为准', () => {
    const { state } = startGame(snap, 'x')
    const atHarbor = { ...state, current: 'harbor', visited: [...state.visited, 'harbor'] }
    const r = step(snap, atHarbor, { player: '', commands: [{ tool: 'roll_check', skill: '侦查', clue: 'cult-boat', difficulty: 'regular' }] })
    const roll = r.events.find((e) => e.type === 'roll')
    expect(roll && roll.type === 'roll' && roll.difficulty).toBe('hard')
  })

  it('同一条线索同一技能失败后不能反复检定', () => {
    let { state } = startGame(snap, 'x')
    state = { ...state, failed: ['harbor-ticket:侦查'] }
    const r = step(snap, state, { player: '', commands: [{ tool: 'roll_check', skill: '侦查', clue: 'harbor-ticket' }] })
    expect(r.events.some((e) => e.type === 'rejected' && /不能重复检定/.test(e.reason))).toBe(true)
  })
})
