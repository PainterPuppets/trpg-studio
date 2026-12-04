import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { buildKpContext, execute, initialState, knownPlaces, playerView, Rejected, trialRun } from '../src'

const start = (ids = ['lin-zhiyuan'], seed = 'test') => initialState(doc, ids, seed)

describe('检定', () => {
  it('成功等级', () => {
    // 成功等级现在在 CoC 规则包的 lib 脚本里
    const r = trialRun(doc, start(), 'return [levelOf(1, 50), levelOf(10, 50), levelOf(25, 50), levelOf(50, 50), levelOf(51, 50), levelOf(100, 50), levelOf(97, 40)]')
    expect(r.result).toEqual([5, 4, 3, 2, 1, 0, 0])
  })
  it('同一种子掷出同样的结果', () => {
    const a = execute(doc, start(), 'roll_check', { skill: '侦查', reason: 't' })
    const b = execute(doc, start(), 'roll_check', { skill: '侦查', reason: 't' })
    expect(a.events).toEqual(b.events)
  })
  it('未知技能被拒绝', () => {
    expect(() => execute(doc, start(), 'roll_check', { skill: '飞行', reason: 't' })).toThrow(Rejected)
  })
  it('理智检定损失 ≥5 自动追加智力检定', () => {
    let hit = false
    for (let i = 0; i < 30 && !hit; i++) {
      const r = execute(doc, start(undefined, `s${i}`), 'sanity_check', { success: '6', fail: '6', reason: 't' })
      const ev = r.events[0] as { intRoll?: number }
      hit = ev.intRoll !== undefined
    }
    expect(hit).toBe(true)
  })
})

describe('世界状态', () => {
  it('只能沿出口移动', () => {
    expect(() => execute(doc, start(), 'move_player', { to: 'town-office', reason: 't' })).toThrow(/没有通往/)
    const r = execute(doc, start(), 'move_player', { to: 'han-room', reason: 't' })
    expect(r.state.players[0].location).toBe('han-room')
  })
  it('不在场的物品不能交给调查员', () => {
    expect(() => execute(doc, start(), 'give_item', { item: 'bronze-bell', to: 'p1', reason: 't' })).toThrow(/不在/)
    const s1 = execute(doc, start(), 'move_player', { to: 'han-room', reason: 't' }).state
    const r = execute(doc, s1, 'give_item', { item: 'han-ledger', to: 'p1', reason: 't' })
    expect(playerView(doc, r.state).players[0].inventory.map((i) => i.id)).toContain('han-ledger')
  })
  it('多名调查员时必须指明是谁', () => {
    expect(() => execute(doc, start(['lin-zhiyuan', 'su-man']), 'roll_check', { skill: '侦查', reason: 't' })).toThrow(/请指定 player/)
  })
})

describe('关系表', () => {
  it('按 (NPC, 调查员) 记，只注入在场的', () => {
    let s = start(['lin-zhiyuan', 'su-man'])
    s = execute(doc, s, 'relation', { op: 'add', npc: 'ge-laosi', player: 'p1', note: '被林之远逼问过，厌恶他；再沟通需困难成功' }).state
    s = execute(doc, s, 'relation', { op: 'add', npc: 'ge-laosi', player: 'p2', note: '和苏蔓聊得很投机' }).state
    // 只有 p1 去了渡口
    s = execute(doc, s, 'move_player', { player: 'p1', to: 'old-street', reason: 't' }).state
    s = execute(doc, s, 'move_player', { player: 'p1', to: 'ferry-dock', reason: 't' }).state
    const ctx = buildKpContext(doc, s, '')
    expect(ctx.text).toContain('厌恶他')
    // 角色的设定也给主持人（玩家自建的角色全靠这段）
    expect(ctx.text).toContain(`设定：${doc.investigators[0].public.trim().slice(0, 10)}`)
    expect(ctx.text).not.toContain('聊得很投机')
    // 改写和删除
    const id = s.relations[0].id
    s = execute(doc, s, 'relation', { op: 'update', npc: 'ge-laosi', player: 'p1', id, note: '看了水灾记录，态度缓和' }).state
    expect(s.relations[0].note).toBe('看了水灾记录，态度缓和')
    s = execute(doc, s, 'relation', { op: 'remove', npc: 'ge-laosi', player: 'p1', id }).state
    expect(s.relations).toHaveLength(1)
  })
})

describe('数据边界', () => {
  it('玩家视图不含任何 KP 文字', () => {
    const s = start()
    const json = JSON.stringify(playerView(doc, s))
    for (const e of [...doc.npcs, ...doc.locations, ...doc.items, ...doc.quests]) if (e.kp.length > 8) expect(json).not.toContain(e.kp.slice(0, 20))
    expect(json).not.toContain(doc.meta.kp.slice(0, 20))
  })
  it('上下文只注入当前地点，世界书按关键词触发', () => {
    const ctx = buildKpContext(doc, start(), '我检查窗外')
    expect(ctx.injected.locations).toEqual(['teahouse'])
    expect(ctx.injected.npcs).toEqual(['zhou-wanqing'])
    expect(ctx.injected.lore).not.toContain('river-thing')
    expect(buildKpContext(doc, start(), '石阶上有湿脚印').injected.lore).toContain('river-thing')
  })
})

describe('隐藏出口', () => {
  it('揭示前玩家看不到、走不了；KP 上下文里标注；揭示后都放开', () => {
    let s = initialState(doc, ['lin-zhiyuan'], 'hidden')
    s = execute(doc, s, 'move_player', { to: 'han-room', reason: 't' }).state
    expect(playerView(doc, s).players[0].scene.exits.map((x) => x.to)).toEqual(['teahouse'])
    expect(() => execute(doc, s, 'move_player', { to: 'ferry-dock', reason: 't' })).toThrow(/还没被发现/)
    expect(buildKpContext(doc, s, 'p1').text).toContain('〔隐藏：玩家还不知道')
    const r = execute(doc, s, 'reveal_exit', { to: 'ferry-dock', reason: '窗锁松了' })
    expect(r.events[0]).toMatchObject({ type: 'reveal', label: '翻窗出去 · 渡口' })
    expect(playerView(doc, r.state).players[0].scene.exits.map((x) => x.to)).toContain('ferry-dock')
    expect(execute(doc, r.state, 'move_player', { to: 'ferry-dock', reason: 't' }).state.players[0].location).toBe('ferry-dock')
    expect(() => execute(doc, r.state, 'reveal_exit', { to: 'ferry-dock', reason: 't' })).toThrow(/已经被发现/)
  })
  it('只靠隐藏出口才能到的地点：KP 上下文标「玩家还不知道」，在别处揭示后放开', () => {
    // 把通往渡口的出口全部藏起来：渡口变成要靠线索才能找到的地方
    const d = structuredClone(doc)
    for (const l of d.locations) for (const x of l.exits) if (x.to === 'ferry-dock') x.hidden = true
    const s = initialState(d, ['lin-zhiyuan'], 'hidden')
    const tag = (st: typeof s) => buildKpContext(d, st, '').text.match(/ferry-dock=[^、\n]*/)?.[0]
    expect(tag(s)).toContain('玩家角色还不知道这个地方')
    // 在玩家走得到的地方揭示（比如在茶馆问到了路）
    const near = knownPlaces(d, s)
    const from = d.locations.find((l) => near.has(l.id) && l.exits.some((x) => x.to === 'ferry-dock'))!.id
    const r = execute(d, s, 'reveal_exit', { from, to: 'ferry-dock', reason: '问到了路' })
    expect(tag(r.state)).not.toContain('还不知道')
  })
})

describe('认识谁', () => {
  // 开局在茶馆：周晚晴开场就介绍过（known），葛老四在渡口，没人介绍过
  const toDock = () => {
    let s = start()
    s = execute(doc, s, 'move_player', { to: 'old-street', reason: 't' }).state
    return execute(doc, s, 'move_player', { to: 'ferry-dock', reason: 't' }).state
  }
  it('不认识的 NPC：玩家视图只给称呼，不给名字和身份；KP 上下文提醒', () => {
    expect(playerView(doc, start()).players[0].scene.npcs.map((n) => n.name)).toContain('周晚晴')
    const s = toDock()
    const npc = playerView(doc, s).players[0].scene.npcs.find((n) => n.id === 'ge-laosi')!
    expect(npc.name).toBe('陌生人')
    expect(npc.title).toBe('')
    expect(buildKpContext(doc, s, '').text).toContain('【玩家认知】林之远 还不知道他叫什么')
  })
  it('seenAs 给称呼，known 之后才看到名字', () => {
    let s = toDock()
    s = execute(doc, s, 'set_npc', { npc: 'ge-laosi', seenAs: '撑篙的老船工', reason: 't' }).state
    expect(playerView(doc, s).players[0].scene.npcs.find((n) => n.id === 'ge-laosi')?.name).toBe('撑篙的老船工')
    s = execute(doc, s, 'set_npc', { npc: 'ge-laosi', known: true, reason: 't' }).state
    const npc = playerView(doc, s).players[0].scene.npcs.find((n) => n.id === 'ge-laosi')!
    expect([npc.name, npc.title]).toEqual(['葛老四', '船工'])
    expect(buildKpContext(doc, s, '').text).not.toContain('【玩家认知】')
  })
  it('旧存档没有 knows：开局就认识的 + 关系表里打过交道的', () => {
    const s = toDock()
    const old = structuredClone(s) as unknown as { players: { knows?: string[] }[]; relations: unknown[] }
    delete old.players[0].knows
    old.relations.push({ id: 'r1', npc: 'ge-laosi', player: 'p1', note: '见过', turn: 1, updated: 1 })
    const v = playerView(doc, old as never).players[0].scene.npcs.find((n) => n.id === 'ge-laosi')
    expect(v?.name).toBe('葛老四')
  })
})

describe('临场加 NPC 和物品', () => {
  it('加的物品不能凭空落进玩家手里：放在 NPC 身上，再照常 give_item；不改剧本', () => {
    expect(() => execute(doc, start(), 'improvise', { kind: 'item', name: '撬棍', public: '一根生锈的铁撬棍', at: 'p1', reason: 't' })).toThrow(Rejected)
    const n = execute(doc, start(), 'improvise', { kind: 'npc', name: '赵四', title: '跑堂的伙计', public: '瘦高', reason: 't' })
    const npc = n.state.improvised!.npcs[0].id
    const r = execute(doc, n.state, 'improvise', { kind: 'item', name: '撬棍', public: '一根生锈的铁撬棍', at: npc, reason: 't' })
    const id = r.state.improvised!.items[0].id
    expect(r.state.items[id]).toEqual({ kind: 'npc', id: npc })
    const g = execute(doc, r.state, 'give_item', { item: id, to: 'p1', reason: 't' })
    expect(playerView(doc, g.state).players[0].inventory.map((x) => x.name)).toContain('撬棍')
    expect(doc.items.some((x) => x.name === '撬棍')).toBe(false)
  })
  it('加 NPC：在场、可以检定和记关系，玩家看到的是称呼', () => {
    const r = execute(doc, start(), 'improvise', { kind: 'npc', name: '赵四', title: '跑堂的伙计', public: '瘦高，肩上搭着白毛巾', reason: 't' })
    const id = r.state.improvised!.npcs[0].id
    expect(playerView(doc, r.state).players[0].scene.npcs.find((n) => n.id === id)?.name).toBe('跑堂的伙计')
    expect(buildKpContext(doc, r.state, '').text).toContain(`赵四（${id}）`)
    const rel = execute(doc, r.state, 'relation', { op: 'add', npc: id, note: '收了小费' })
    expect(rel.state.relations[0].npc).toBe(id)
    expect(() => execute(doc, r.state, 'improvise', { kind: 'npc', name: '周晚晴', public: 'x', reason: 't' })).toThrow(/已经有/)
  })
})

describe('骰子表达式', () => {
  it('多项相加减', async () => {
    const { parseDice, Dice, maxDice } = await import('../src')
    expect(parseDice('1d4+1d4+1d6')?.terms).toHaveLength(3)
    expect(parseDice('2d6 + 1')).toEqual({ terms: [{ count: 2, sides: 6, sign: 1 }], flat: 1 })
    expect(parseDice('d6-1')?.flat).toBe(-1)
    expect(parseDice('1d6+')).toBeNull()
    expect(parseDice('abc')).toBeNull()
    expect(maxDice('1d4+1d4+1d6')).toBe(14)
    const d = new Dice(7)
    for (let i = 0; i < 50; i++) {
      const v = d.roll('1d4+1d4+1d6')
      expect(v).toBeGreaterThanOrEqual(3)
      expect(v).toBeLessThanOrEqual(14)
    }
  })
  it('规则工具里的复合骰子不再被拒绝', () => {
    const r = execute(doc, start(), 'adjust_player', { san: '1d4+1d6', reason: 't' })
    expect(r.result).toMatch(/理智/)
  })
})
