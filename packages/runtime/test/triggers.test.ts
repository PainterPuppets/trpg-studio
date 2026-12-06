// 触发器：到点 + 条件 → 引擎执行效果；主动消息进发件箱；事件按对话页分别交代
import { blankDoc } from '@trpg/schema/seed'
import { Trigger, WorldDoc } from '@trpg/schema'
import { describe, expect, it } from 'vitest'

import { applyEffects, initialState, performAction, runTriggers, takeUnseen, triggerDue, triggerTime, turnPage } from '../src'

const doc = () => {
  const d = blankDoc('测试', 'none')
  d.meta.startDay = 1
  d.meta.startHour = 22.5
  d.npcs.push({ id: 'ayou', name: '阿柚', title: '', public: '', kp: '', location: 'start', known: true }, { id: 'aunt', name: '王阿姨', title: '', public: '', kp: '', location: null, known: true })
  d.vars.push({ id: 'snack', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false } as never, { id: 'favor', name: '好感', scope: 'game', type: 'number', initial: 30 } as never)
  d.pages.push(
    { id: 'dm', name: '私信', kind: 'chat', npc: 'ayou', members: [], place: null, start: true, description: '', minutes: 10, html: '' },
    { id: 'aunt-dm', name: '房东', kind: 'chat', npc: 'aunt', members: [], place: null, start: false, description: '', minutes: 10, html: '' },
    { id: 'room', name: '客厅', kind: 'scene', npc: null, members: [], place: null, start: false, description: '', minutes: 0, html: '' },
  )
  d.actions.push({ id: 'put', name: '放下', description: '', when: [], once: true, by: ['player'], manual: false, params: {}, effects: [{ do: 'set', var: 'snack', value: true }, { do: 'event', text: '你把夜宵放在了客厅桌上', pages: ['dm'] }] })
  const t = (x: { id: string } & Record<string, unknown>) => Trigger.parse({ name: x.id, ...x })
  d.triggers.push(
    t({ id: 'rent', at: '23:00', effects: [{ do: 'message', page: 'aunt-dm', text: '小林啊，房租记得哦' }] }),
    t({ id: 'thanks', when: [{ var: 'put', op: '=', value: true }], effects: [{ do: 'add', var: 'favor', value: 5 }, { do: 'message', page: 'dm', prompt: '阿柚看到夜宵了，道谢' }] }),
    t({ id: 'after-thanks', when: [{ var: 'thanks', op: '=', value: true }], effects: [{ do: 'event', text: '阿柚在直播里提到了室友', pages: [] }] }),
    t({ id: 'off-air', at: '01:00', when: [{ var: 'favor', op: '>=', value: 60 }], effects: [{ do: 'end', title: '一起吃夜宵', epilogue: '' }] }),
  )
  return WorldDoc.parse(d)
}

describe('触发器', () => {
  it('at 按开局之后第一次到这个钟点算：22:30 开局，01:00 是第二天', () => {
    const d = doc()
    expect(triggerTime(d, '23:00')).toBe(1 * 1440 + 23 * 60)
    expect(triggerTime(d, '01:00')).toBe(2 * 1440 + 60)
  })
  it('没到时间不触发；到了只触发一次，消息进发件箱', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    expect(runTriggers(d, s)).toEqual([])
    expect(triggerDue(d, s, d.triggers[0]).reason).toBe('还没到 23:00')
    applyEffects(d, s, [{ do: 'time', minutes: 30 }], { page: null })
    expect(runTriggers(d, s).map((f) => f.id)).toEqual(['rent'])
    expect(s.outbox).toMatchObject([{ page: 'aunt-dm', text: '小林啊，房租记得哦', from: 'rent' }])
    expect(runTriggers(d, s)).toEqual([])
  })
  it('动作做过 → 触发器满足；触发器触发过 → 下一个触发器满足（同一次检查里连着触发）', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    s = performAction(d, s, 'put', 'room').state
    const fired = runTriggers(d, s)
    expect(fired.map((f) => f.id)).toEqual(['thanks', 'after-thanks'])
    expect(s.vars.favor).toBe(35)
    expect(s.outbox?.[0]).toMatchObject({ page: 'dm', prompt: '阿柚看到夜宵了，道谢' })
  })
  it('结局：到点且条件满足', () => {
    const d = doc()
    const s = initialState(d, ['investigator'], 1)
    s.vars.favor = 70
    applyEffects(d, s, [{ do: 'time', toHour: 1 }], { page: null })
    expect(runTriggers(d, s).map((f) => f.id)).toContain('off-air')
    expect(s.ended).toMatchObject({ title: '一起吃夜宵' })
  })
})

describe('多个对话', () => {
  it('事件按对话页分别交代：只显示在私信的不会告诉房东；不限页面的两边各交代一次', () => {
    const d = doc()
    let s = initialState(d, ['investigator'], 1)
    s = performAction(d, s, 'put', 'room').state
    runTriggers(d, s)
    const chats = ['dm', 'aunt-dm']
    expect(takeUnseen(s, 'aunt-dm', chats).map((e) => e.text)).toEqual(['阿柚在直播里提到了室友'])
    expect(takeUnseen(s, 'dm', chats).map((e) => e.text)).toEqual(['你把夜宵放在了客厅桌上', '阿柚在直播里提到了室友'])
    expect(takeUnseen(s, 'dm', chats)).toEqual([])
  })
  it('回合属于哪个对话：记在上下文里；开场算开局的对话页', () => {
    const d = doc()
    expect(turnPage(d, { idx: 0, context: null })).toBe('dm')
    expect(turnPage(d, { idx: 3, context: { page: 'aunt-dm' } })).toBe('aunt-dm')
  })
})
