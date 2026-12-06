// 操作的缺口：NPC 的变量、带参数的动作、骰子和脚本、每天重复的触发器、剧本决定给玩家看什么画面、叙述界面
import { validate, WorldDoc } from '@trpg/schema'
import { blankDoc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { actionBlocked, applyEffects, gotoPage, hasThreads, HERE, initialState, performAction, runTriggers, screenOf, threadKey, triggerDue, turnPage } from '../src'

const doc = () => {
  const d = blankDoc('末世测试', 'none')
  d.meta.startHour = 7
  d.locations = [
    { id: 'base', name: '基地', public: '仓库改的基地', kp: '', exits: [{ to: 'wilds', label: '出门', hidden: false }] },
    { id: 'wilds', name: '废墟', public: '塌了一半的街区', kp: '', exits: [{ to: 'base', label: '回基地', hidden: false }] },
  ]
  d.meta.startLocation = 'base'
  d.npcs.push({ id: 'mom', name: '妈妈', title: '', public: '', kp: '说明', location: 'base', known: true }, { id: 'kid', name: '小满', title: '', public: '', kp: '说明', location: 'base', known: true })
  d.vars.push(
    { id: 'food', name: '食物', scope: 'game', type: 'number', initial: 5, min: 0 } as never,
    { id: 'hunger', name: '饥饿', scope: 'npc', type: 'number', initial: 20, min: 0, max: 100, visibility: 'player' } as never,
  )
  d.scripts.push({
    id: 'scavenge',
    name: '搜集',
    kind: 'tool',
    description: '',
    params: {},
    label: '',
    code: `const got = roll('1d4'); set('game', 'food', get('game', 'food') + got); effect({ do: 'event', text: '搜到 ' + got + ' 份食物' }); return got`,
  } as never)
  d.scripts.push({ id: 'broken', name: '坏脚本', kind: 'tool', description: '', params: {}, label: '', code: `set('game', 'food', 99); throw new Error('坏了')` } as never)
  d.pages.push(
    { id: 'base-scene', name: '基地', kind: 'scene', npc: null, members: [], place: 'base', start: true, description: '', minutes: 0, html: '<button data-action="feed" data-arg-who="mom">喂妈妈</button>' },
    { id: 'letter', name: '一封信', kind: 'scene', npc: null, members: [], place: null, start: false, description: '', minutes: 0, html: '<p>信</p>' },
  )
  d.actions.push(
    {
      id: 'feed',
      name: '送饭',
      description: '',
      params: { who: { type: 'enum', values: ['mom', 'kid'], description: '给谁', optional: false } },
      when: [{ var: 'food', op: '>=', value: 1 }],
      once: false,
      by: ['player'],
      manual: false,
      effects: [
        { do: 'add', var: 'food', value: -1 },
        { do: 'add', var: 'npc.{who}.hunger', value: -15 },
        { do: 'event', text: '你把一份口粮递给了{who.name}', pages: [] },
      ],
    },
    { id: 'go-out', name: '出门', description: '', params: {}, when: [], once: false, by: ['player'], manual: false, effects: [{ do: 'go', to: 'wilds' }, { do: 'script', script: 'scavenge', input: {} }] },
    { id: 'read-letter', name: '看信', description: '', params: {}, when: [], once: true, by: ['host'], manual: false, effects: [{ do: 'show', page: 'letter' }] },
    { id: 'steal', name: '抢物资', description: '', params: {}, when: [], once: false, by: ['npc'], manual: false, effects: [{ do: 'add', var: 'food', value: -2 }] },
    { id: 'bad', name: '坏动作', description: '', params: {}, when: [], once: false, by: ['player'], manual: false, effects: [{ do: 'add', var: 'food', value: 1 }, { do: 'script', script: 'broken', input: {} }] },
  )
  d.triggers.push(
    { id: 'morning', name: '早上结算', description: '', when: [], at: '08:00', once: true, every: 'day', effects: [{ do: 'add', var: 'npc.mom.hunger', value: 10 }, { do: 'add', var: 'npc.kid.hunger', value: 10 }] },
    { id: 'oops', name: '出错的触发器', description: '', when: [{ var: 'food', op: '>=', value: 100 }], at: null, once: true, every: null, effects: [{ do: 'add', var: 'food', value: -1 }, { do: 'script', script: 'broken', input: {} }] },
  )
  return WorldDoc.parse(d)
}

const hunger = (s: ReturnType<typeof initialState>, id: string) => s.npcs[id].vars.hunger

describe('NPC 的变量和带参数的动作', () => {
  it('校验通过：npc.{who}.hunger、{who.name}、data-arg-*', () => {
    expect(validate(doc()).filter((i) => i.level === 'error')).toEqual([])
  })
  it('参数代进变量和文字；页面传来的字符串参数照样认', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    const r = performAction(d, s, 'feed', 'base-scene', { kind: 'player' }, { who: 'mom' })
    expect(r.state.vars.food).toBe(4)
    expect(hunger(r.state, 'mom')).toBe(5)
    expect(hunger(r.state, 'kid')).toBe(20)
    expect(r.events[0].text).toBe('你把一份口粮递给了妈妈')
  })
  it('参数不对、没给参数都拒绝，状态不变', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    expect(() => performAction(d, s, 'feed', undefined, { kind: 'player' }, { who: 'dog' })).toThrow(/参数不对/)
    expect(() => performAction(d, s, 'feed')).toThrow(/参数不对/)
    expect(s.vars.food).toBe(5)
  })
  it('条件用的是同一套：食物吃完就送不了', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    for (let i = 0; i < 5; i++) s = performAction(d, s, 'feed', undefined, { kind: 'player' }, { who: i % 2 ? 'mom' : 'kid' }).state
    expect(() => performAction(d, s, 'feed', undefined, { kind: 'player' }, { who: 'mom' })).toThrow(/food >= 1（现在是 0）/)
  })
})

describe('骰子和脚本', () => {
  it('脚本效果：随机数用存档的种子，同一个存档重来结果一样；脚本里 effect() 写事件', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 'seed-a')
    const a = performAction(d, s, 'go-out')
    const b = performAction(d, s, 'go-out')
    expect(a.state.vars.food).toBe(b.state.vars.food)
    expect(a.state.vars.food).toBeGreaterThan(5)
    expect(a.state.rng).not.toBe(s.rng)
    expect(a.events.map((e) => e.text)).toEqual([`搜到 ${(a.state.vars.food as number) - 5} 份食物`])
    // 接着再做一次，种子已经往前走了
    const c = performAction(d, a.state, 'go-out')
    expect(c.state.rng).not.toBe(a.state.rng)
  })
  it('roll 效果', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 3)
    const r = applyEffects(d, s, [{ do: 'add', var: 'food', value: 0, roll: '2d6' }], { page: null })
    expect(s.vars.food).toBeGreaterThanOrEqual(7)
    expect(r.changes[0]).toMatch(/2d6 掷出/)
  })
  it('动作里的脚本出错：整个动作不做', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    expect(() => performAction(d, s, 'bad')).toThrow(/坏了/)
    expect(s.vars.food).toBe(5)
  })
  it('触发器里的脚本出错：只撤回这个触发器自己的改动，记下原因', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    s.vars.food = 100
    const fired = runTriggers(d, s).filter((f) => f.id === 'oops')
    expect(fired[0].error).toMatch(/坏了/)
    expect(s.vars.food).toBe(100)
    expect(s.fired).toContain('oops')
  })
})

describe('每天重复的触发器', () => {
  it('每天 08:00 一次；同一天不重复；跳过几天只补一次', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    expect(runTriggers(d, s)).toEqual([])
    s.minute = 8 * 60
    expect(runTriggers(d, s).map((f) => f.id)).toEqual(['morning'])
    expect(hunger(s, 'mom')).toBe(30)
    expect(runTriggers(d, s)).toEqual([])
    expect(triggerDue(d, s, d.triggers[0]).reason).toMatch(/今天 08:00 已经触发过/)
    s.minute = 23 * 60
    expect(runTriggers(d, s)).toEqual([])
    s.day += 1
    s.minute = 9 * 60
    expect(runTriggers(d, s).map((f) => f.id)).toEqual(['morning'])
    expect(hunger(s, 'mom')).toBe(40)
    s.day += 3
    expect(runTriggers(d, s).map((f) => f.id)).toEqual(['morning'])
    expect(runTriggers(d, s)).toEqual([])
  })
})

describe('谁能做', () => {
  it('host：主持人自己按剧情执行，不用玩家开口；玩家不能点', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    const a = d.actions.find((x) => x.id === 'read-letter')!
    expect(actionBlocked(d, s, a, { kind: 'host' })).toBeNull()
    expect(actionBlocked(d, s, a, { kind: 'player' })).toMatch(/不是玩家角色能做的事/)
  })
  it('npc：任何 NPC 都能做，包括临场加的', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    s.improvised = { npcs: [{ id: 'x1', name: '流浪汉', title: '', public: '', kp: '', location: 'base', known: false }], items: [] }
    s.npcs.x1 = { location: 'base', status: '', vars: { hunger: 50 } }
    const r = performAction(d, s, 'steal', undefined, { kind: 'npc', id: 'x1' })
    expect(r.state.vars.food).toBe(3)
    expect(r.events).toEqual([])
    expect(() => performAction(d, s, 'steal', undefined, { kind: 'npc', id: 'ghost' })).toThrow(/没有角色/)
  })
})

describe('画面：剧本决定给玩家看什么', () => {
  it('show 打开一个界面，show null 收起；go 让人走过去，那里没有画面就是叙述', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    expect(screenOf(d, s)).toBe('base-scene')
    s = performAction(d, s, 'read-letter', undefined, { kind: 'host' }).state
    expect(screenOf(d, s)).toBe('letter')
    applyEffects(d, s, [{ do: 'show', page: null }], { page: null })
    expect(screenOf(d, s)).toBe('base-scene')
    s = performAction(d, s, 'go-out').state
    expect(s.players[0].location).toBe('wilds')
    expect(screenOf(d, s)).toBeNull()
  })
  it('goto 地点 id 走过去（要有出口），null 收起', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    s = gotoPage(d, s, 'letter')
    expect(screenOf(d, s)).toBe('letter')
    s = gotoPage(d, s, null)
    expect(screenOf(d, s)).toBe('base-scene')
    s = gotoPage(d, s, 'wilds')
    expect(s.players[0].location).toBe('wilds')
    expect(screenOf(d, s)).toBeNull()
    s = gotoPage(d, s, 'base-scene')
    expect(s.players[0].location).toBe('base')
    expect(screenOf(d, s)).toBe('base-scene')
  })
  it('叙述和属于地点的场景页是同一条「现场」线；只有私信的老作品仍是一条线', () => {
    const d = doc()
    expect(threadKey(d, null)).toBe(HERE)
    expect(threadKey(d, 'base-scene')).toBe(HERE)
    expect(turnPage(d, { idx: 3, context: { page: null } })).toBeNull()
    expect(turnPage(d, { idx: 0, context: null })).toBeNull()
    expect(hasThreads(d)).toBe(false)
    const withDm = WorldDoc.parse({ ...d, pages: [...d.pages, { id: 'dm', name: '私信', kind: 'chat', npc: 'mom' }] })
    expect(hasThreads(withDm)).toBe(true)
    expect(threadKey(withDm, 'dm')).toBe('dm')
    const dmOnly = WorldDoc.parse({ ...d, pages: [{ id: 'dm', name: '私信', kind: 'chat', npc: 'mom', start: true }], actions: d.actions.filter((a) => !a.effects.some((e) => e.do === 'show')) })
    expect(hasThreads(dmOnly)).toBe(false)
  })
})

describe('校验', () => {
  it('参数没声明、变量作用域不对、地点不存在、每天重复没写时间都报错', () => {
    const d = doc()
    d.actions.push({ id: 'x', name: 'x', description: '', params: {}, when: [], once: false, by: ['player'], manual: false, effects: [{ do: 'add', var: 'npc.{who}.hunger', value: 1 }, { do: 'add', var: 'npc.mom.food', value: 1 }, { do: 'go', to: 'moon' }, { do: 'set', var: 'food', value: 1, roll: 'abc' }] })
    d.triggers.push({ id: 'y', name: 'y', description: '', when: [], at: null, once: true, every: 'day', effects: [{ do: 'show', page: 'nope' }] })
    const msgs = validate(d).filter((i) => i.level === 'error').map((i) => i.message)
    expect(msgs.some((m) => m.includes('{who} 不是这里的参数'))).toBe(true)
    expect(msgs.some((m) => m.includes('没有每个 NPC 一份'))).toBe(true)
    expect(msgs.some((m) => m.includes('不存在的地点「moon」'))).toBe(true)
    expect(msgs.some((m) => m.includes('骰子「abc」'))).toBe(true)
    expect(msgs.some((m) => m.includes('每天重复，要写 at'))).toBe(true)
    expect(msgs.some((m) => m.includes('不存在的页面「nope」'))).toBe(true)
  })
})
