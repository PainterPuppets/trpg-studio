// 基座：规则包可以换、可以改；脚本只能通过引擎改状态，骰子由引擎掷，出错不留半截改动。
import { type Script, type VarDef, type WorldDoc } from '@trpg/schema'
import { blankDoc, DEMO_SEED, ensureRules } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { endOfTurn, execute, initialState, migrateState, playerView, Rejected, ScriptError, scriptIssues, toolsFor } from '../src'

const tool = (id: string, code: string, params: Script['params'] = {}, extra: Partial<Script> = {}): Script => ({ id, name: id, kind: 'tool', description: id, params, label: '', code, ...extra })
const v = (x: Partial<VarDef> & { id: string }): VarDef => ({ name: x.id, scope: 'character', type: 'number', visibility: 'player', context: false, format: '', kpEditable: false, description: '', ...x })

/** 演示模组 + 一个自定义的「压力」规则 */
function withStress(): WorldDoc {
  return {
    ...DEMO_SEED,
    vars: [...DEMO_SEED.vars, v({ id: 'stress', name: '压力', initial: 0, min: 0, max: 10, kpEditable: true }), v({ id: 'omens', name: '凶兆', scope: 'game', initial: 0 })],
    scripts: [
      ...DEMO_SEED.scripts,
      tool('stress_check', `const p = player(input.player); const d = die(6); const s = set(p.id, 'stress', get(p.id, 'stress') + d); emit({ type: 'chip', text: '压力 +' + d }); return p.name + ' 压力 ' + s`, { player: { type: 'string', optional: true, description: '' } }),
      tool('half_then_reject', `set(player().id, 'stress', 5); set('game', 'omens', 3); reject('不行')`),
      tool('loop', 'while (true) {}'),
      tool('broken', 'return undefinedThing.x'),
      tool('rand', 'return [Math.random(), Math.random()]'),
      tool('fake_move', "emit({ type: 'move', who: 'p1', to: 'x' }); return 'ok'"),
    ],
  }
}
const start = (doc: WorldDoc, seed = 's') => initialState(doc, ['lin-zhiyuan'], seed)

describe('规则包', () => {
  it('纯叙事规则：没有检定工具，检定命令被拒绝；世界命令照常可用', () => {
    const doc = blankDoc('t', 'narrative')
    const names = toolsFor(doc).map((t) => t.name)
    expect(names).not.toContain('roll_check')
    expect(names).toContain('move_player')
    expect(names).not.toContain('set_var')
    const s = initialState(doc, ['investigator'], 'x')
    expect(() => execute(doc, s, 'roll_check', { skill: '侦查', reason: 't' })).toThrow(/未知命令/)
    expect(playerView(doc, s).players[0].sheet).toEqual([])
  })

  it('自定义工具：引擎掷骰（同种子同结果），按声明截断，事件进记录', () => {
    const doc = withStress()
    expect(toolsFor(doc).map((t) => t.name)).toEqual(expect.arrayContaining(['stress_check', 'roll_check', 'set_var']))
    const a = execute(doc, start(doc), 'stress_check', {})
    const b = execute(doc, start(doc), 'stress_check', {})
    expect(a).toEqual(b)
    expect(a.state.rng).not.toBe(start(doc).rng)
    expect(a.events).toEqual([{ type: 'chip', text: expect.stringMatching(/^压力 \+[1-6]$/) }])
    let s = a.state
    for (let i = 0; i < 6; i++) s = execute(doc, s, 'stress_check', {}).state
    expect(s.players[0].vars.stress).toBe(10)
  })

  it('拒绝和出错都不留半截改动；死循环会被中断', () => {
    const doc = withStress()
    const s = start(doc)
    expect(() => execute(doc, s, 'half_then_reject', {})).toThrow(Rejected)
    expect(s.players[0].vars.stress).toBe(0)
    expect(s.vars.omens).toBe(0)
    expect(() => execute(doc, s, 'broken', {})).toThrow(ScriptError)
    const t0 = Date.now()
    expect(() => execute(doc, s, 'loop', {})).toThrow(/被中断/)
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(() => execute(doc, s, 'fake_move', {})).toThrow(/引擎自己的/)
  })

  it('Math.random 也是引擎的种子随机', () => {
    const doc = withStress()
    const a = execute(doc, start(doc, 'r'), 'rand', {})
    expect(JSON.parse(a.result)).toEqual(JSON.parse(execute(doc, start(doc, 'r'), 'rand', {}).result))
    expect(JSON.parse(a.result)).not.toEqual(JSON.parse(execute(doc, start(doc, 'q'), 'rand', {}).result))
  })

  it('set_var 只能改标明 KP 可以改的变量，类型不对被拒绝，数值截断；只有玩家可见的变量变化给玩家看', () => {
    const doc = withStress()
    const s = start(doc)
    const r = execute(doc, s, 'set_var', { var: 'stress', value: 99, reason: 't' })
    expect(r.state.players[0].vars.stress).toBe(10)
    expect(r.events[0]).toMatchObject({ type: 'var', owner: 'p1', var: 'stress', before: 0, after: 10 })
    expect(() => execute(doc, s, 'set_var', { var: 'san', value: 1, reason: 't' })).toThrow(/不能直接改/)
    expect(() => execute(doc, s, 'set_var', { var: 'stress', value: 'x', reason: 't' })).toThrow(/要是数字/)
    // 模型把数字写成字符串也收下
    expect(execute(doc, s, 'set_var', { var: 'stress', value: '3', reason: 't' }).state.players[0].vars.stress).toBe(3)
    expect(() => execute(doc, s, 'set_var', { var: 'nope', value: 1, reason: 't' })).toThrow(/没有变量/)
  })

  it('自动脚本：进入地点、回合结束时运行；出错的只丢掉自己的改动，记一条 rejected', () => {
    const doc: WorldDoc = {
      ...withStress(),
      scripts: [
        ...withStress().scripts,
        { id: 'on_enter', name: '进门', kind: 'hook', on: 'enter', description: '', params: {}, label: '', code: "set(input.player, 'stress', get(input.player, 'stress') + 1); emit({ type: 'chip', text: '到了 ' + input.to })" },
        { id: 'bad_hook', name: '坏的', kind: 'hook', on: 'enter', description: '', params: {}, label: '', code: "set('game', 'omens', 9); throw new Error('boom')" },
        { id: 'tick', name: '每回合', kind: 'hook', on: 'turn_end', description: '', params: {}, label: '', code: "set('game', 'omens', get('game', 'omens') + 1)" },
      ],
    }
    const r = execute(doc, start(doc), 'move_player', { to: 'old-street', reason: 't' })
    expect(r.state.players[0].vars.stress).toBe(1)
    expect(r.state.vars.omens).toBe(0)
    expect(r.events.map((e) => e.type)).toEqual(['move', 'chip', 'rejected'])
    expect(endOfTurn(doc, r.state).state.vars.omens).toBe(1)
  })

  it('保存时检查：语法错误、和引擎命令重名的工具不生效', () => {
    const doc = { ...withStress(), scripts: [...withStress().scripts, tool('move_player', 'return 1'), tool('typo', 'return (')] }
    const issues = scriptIssues(doc)
    expect(issues).toContainEqual(expect.objectContaining({ id: 'move_player', level: 'error' }))
    expect(issues).toContainEqual(expect.objectContaining({ id: 'typo', level: 'error', message: expect.stringMatching(/语法错误/) }))
    expect(toolsFor(doc).filter((t) => t.name === 'move_player')).toHaveLength(1)
    expect(scriptIssues(DEMO_SEED)).toEqual([])
  })
})

describe('旧作品和旧存档', () => {
  it('没有规则包的旧文档按 CoC 7 版补上；旧格式调查员的数值并进 values', () => {
    const legacy = { ...DEMO_SEED, meta: { ...DEMO_SEED.meta, ruleset: undefined, rules: '' }, vars: [], scripts: [] }
    const doc = ensureRules(legacy)
    expect(doc.meta.ruleset).toBe('克苏鲁的呼唤 7 版')
    expect(doc.scripts.map((x) => x.id)).toContain('roll_check')
    // 显式选了「没有规则」的作品不会被补
    expect(ensureRules({ ...legacy, meta: { ...legacy.meta, ruleset: '纯叙事' } }).vars).toEqual([])
  })

  it('旧存档：调查员的 hp/san… 和 NPC 的 damage 换成变量，接着玩结果不变', () => {
    const s = start(DEMO_SEED, 'legacy')
    const p = s.players[0]
    const old = {
      ...s,
      vars: undefined,
      players: [{ id: p.id, investigatorId: p.investigatorId, name: p.name, location: p.location, hp: 7, hpMax: 11, san: 41, sanStart: 60, mp: 12, money: 3.5, stats: p.vars.stats, skills: p.vars.skills, conditions: ['昏迷'] }],
      npcs: Object.fromEntries(Object.entries(s.npcs).map(([k, n]) => [k, { location: n.location, status: n.status, damage: k === 'ge-laosi' ? 4 : 0 }])),
    }
    const m = migrateState(DEMO_SEED, old)
    expect(m.players[0].vars).toMatchObject({ hp: 7, hp_max: 11, san: 41, san_start: 60, money: 3.5, conditions: ['昏迷'] })
    expect(m.npcs['ge-laosi'].vars.wounds).toBe(4)
    const r = execute(DEMO_SEED, old as never, 'damage', { target: 'ge-laosi', amount: '2', reason: 't' })
    expect(r.result).toMatch(/累计 6/)
  })
})
