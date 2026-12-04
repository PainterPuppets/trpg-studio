// 世界书逐条判定：限定页面 → 使用条件 → 常驻 → 触发词，每条都给出原因
import { blankDoc } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { checkLore, initialState } from '../src'

const doc = () => {
  const d = blankDoc('测试', 'none')
  d.vars.push({ id: 'snack', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false } as never)
  d.lore.push(
    { id: 'always-gated', title: '常驻但有条件', keys: [], always: true, visibility: 'kp', when: [{ var: 'snack', op: '=', value: true }], scan: 'recent', pages: [], content: 'x' } as never,
    { id: 'taste', title: '口味', keys: ['香菜'], always: false, visibility: 'kp', when: [{ var: 'snack', op: '=', value: true }], scan: 'input', pages: [], content: 'y' } as never,
  )
  return d
}

describe('checkLore', () => {
  it('常驻条目也要先满足使用条件', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    expect(checkLore(d, s, { input: '', recent: '' }).find((x) => x.id === 'always-gated')).toMatchObject({ hit: false, reason: expect.stringContaining('条件不满足') })
    s.vars.snack = true
    expect(checkLore(d, s, { input: '', recent: '' }).find((x) => x.id === 'always-gated')).toMatchObject({ hit: true, reason: expect.stringContaining('常驻') })
  })
  it('scan: input 只看玩家这一句：最近对话里提到也不算', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    s.vars.snack = true
    expect(checkLore(d, s, { input: '今晚玩什么', recent: '今晚玩什么\n香菜挑掉了' }).find((x) => x.id === 'taste')).toMatchObject({ hit: false, reason: expect.stringContaining('没有触发词') })
    expect(checkLore(d, s, { input: '香菜挑掉了', recent: '' }).find((x) => x.id === 'taste')).toMatchObject({ hit: true, reason: expect.stringContaining('「香菜」') })
  })
})
