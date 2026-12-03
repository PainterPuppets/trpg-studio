import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { buildKpContext, execute, initialState, playerView, Rejected, trialRun } from '../src'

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
})
