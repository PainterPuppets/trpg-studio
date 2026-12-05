// 画面和地点：场景页属于地点，看到的画面由「人在哪 + 打开了什么」推出来
import { blankDoc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { execute, gotoPage, initialState, sceneOf, screenOf } from '../src'

const doc = () => {
  const d = blankDoc('测试', 'none')
  d.locations = [
    { id: 'flat', name: '客厅', public: '', kp: '', exits: [{ to: 'kitchen', label: '', hidden: false }] },
    { id: 'kitchen', name: '厨房', public: '', kp: '', exits: [{ to: 'flat', label: '', hidden: false }] },
    { id: 'roof', name: '天台', public: '', kp: '', exits: [] },
  ]
  d.meta.startLocation = 'flat'
  const page = (id: string, kind: 'chat' | 'scene', place: string | null, start = false) => ({ id, name: id, kind, npc: kind === 'chat' ? 'ayou' : null, members: [] as string[], place, start, description: '', minutes: 0, html: '' })
  d.npcs.push({ id: 'ayou', name: '阿柚', title: '', public: '', kp: '', location: 'flat', known: true })
  d.pages.push(page('dm', 'chat', null), page('phone', 'scene', null), page('living-room', 'scene', 'flat', true), page('kitchen-scene', 'scene', 'kitchen'))
  return d
}

describe('画面和地点', () => {
  it('打开属于地点的场景页 = 走过去；拿出手机再收起，回到人所在的地点', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    expect(screenOf(d, s)).toBe('living-room')
    s = gotoPage(d, s, 'kitchen-scene')
    expect(s.players[0].location).toBe('kitchen')
    expect(screenOf(d, s)).toBe('kitchen-scene')
    s = gotoPage(d, s, 'phone')
    expect(screenOf(d, s)).toBe('phone')
    expect(sceneOf(d, s)).toBe('kitchen-scene')
    s = gotoPage(d, s, sceneOf(d, s)!)
    expect(s.players[0].location).toBe('kitchen')
    expect(screenOf(d, s)).toBe('kitchen-scene')
  })

  it('主持人把人移到别处，画面跟着换；打开着手机时手机不动，收起后是新地点', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    s = execute(d, s, 'move_player', { to: 'kitchen', reason: '' }).state
    expect(screenOf(d, s)).toBe('kitchen-scene')
    s = gotoPage(d, s, 'dm')
    s = execute(d, s, 'move_player', { to: 'flat', reason: '' }).state
    expect(screenOf(d, s)).toBe('dm')
    expect(sceneOf(d, s)).toBe('living-room')
  })

  it('没有出口就走不过去', () => {
    const d = doc()
    d.pages.push({ id: 'roof-scene', name: '天台', kind: 'scene', npc: null, members: [], place: 'roof', start: false, description: '', minutes: 0, html: '' })
    const s = initialState(d, ['investigator'], 1)
    expect(() => gotoPage(d, s, 'roof-scene')).toThrow(/没有通往/)
  })

  it('没绑地点的旧场景页照旧：打开什么就是什么', () => {
    const d = doc()
    for (const p of d.pages) p.place = null
    let s = initialState(d, ['investigator'], 1)
    s = gotoPage(d, s, 'kitchen-scene')
    expect(s.players[0].location).toBe('flat')
    expect(screenOf(d, s)).toBe('kitchen-scene')
  })
})
