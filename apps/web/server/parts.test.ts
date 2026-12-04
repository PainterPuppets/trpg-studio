import { execute, initialState } from '@trpg/runtime'
import { DEMO_SEED as doc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { publicEvent } from './parts'

describe('玩家看到的事件', () => {
  it('不认识的 NPC 在对抗和「获得」里只露称呼', () => {
    let s = initialState(doc, ['lin-zhiyuan'], 't')
    s = execute(doc, s, 'move_player', { to: 'old-street', reason: 't' }).state
    s = execute(doc, s, 'move_player', { to: 'ferry-dock', reason: 't' }).state
    s = execute(doc, s, 'set_npc', { npc: 'ge-laosi', seenAs: '撑篙的老船工', reason: 't' }).state
    const opp = publicEvent(doc, { type: 'opposed', player: 'p1', skill: '说服', value: 50, roll: 10, level: '成功', npc: 'ge-laosi', npcSkill: '心理学', npcValue: 40, npcRoll: 50, npcLevel: '失败', winner: 'player', reason: 'x' }, s)
    expect(opp?.npc).toBe('撑篙的老船工')
    const got = publicEvent(doc, { type: 'item', item: 'x', name: '铜铃', from: '葛老四', to: '林之远', reason: 'x' }, s)
    expect(got?.from).toBe('撑篙的老船工')
    s = execute(doc, s, 'set_npc', { npc: 'ge-laosi', known: true, reason: 't' }).state
    expect(publicEvent(doc, { type: 'item', item: 'x', name: '铜铃', from: '葛老四', to: '林之远', reason: 'x' }, s)?.from).toBe('葛老四')
  })
})
