// 触发器和主动消息、多个联系人：到点 / 条件满足 → 对方主动发消息；每个联系人一条独立的消息线
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

/** 记下每次调用时收到的整段历史，回一句固定的话 */
class RecordingKp implements ChatModel {
  name = 'test:recording-kp'
  calls: AgentMessage[][] = []
  async next(_s: string, history: AgentMessage[]): Promise<ModelTurn> {
    this.calls.push(structuredClone(history))
    return { text: '看到啦，谢谢你～', toolCalls: [] }
  }
}
const lastUser = (h: AgentMessage[]) => [...h].reverse().find((m) => m.role === 'user')?.text ?? ''
const allText = (h: AgentMessage[]) => h.map((m) => ('text' in m ? m.text : '')).join('\n')

const ROOM = `<div><button data-el="snack" data-action="put">放下夜宵</button><a data-el="back" data-goto="dm">回私信</a></div>`

function setup(kp?: ChatModel) {
  const db = openDb(':memory:')
  const app = createApp({ db, noRoommate: true, ...(kp ? { kpModel: kp } : {}) })
  const req = async (method: string, path: string, body?: unknown) => {
    const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json()) as any }
  }
  /** 等主动消息发完 */
  const settle = async (save: string) => {
    for (let i = 0; i < 100; i++) {
      const p = (await req('GET', `/play/${save}`)).json
      if (!p.running) return p
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('主动消息一直没发完')
  }
  const make = async () => {
    const w = (await req('POST', '/works', { starter: 'blank', ruleset: 'none', title: '合租' })).json.id
    const changes = [
      { op: 'meta', fields: { startHour: 22.5, opening: '室友！在吗' } },
      { op: 'upsert', kind: 'npcs', entity: { id: 'ayou', name: '阿柚', title: '主播室友', public: '', kp: '嘴硬心软', location: 'start', known: true } },
      { op: 'upsert', kind: 'npcs', entity: { id: 'aunt', name: '王阿姨', title: '房东', public: '', kp: '热心但啰嗦', location: null, known: true } },
      { op: 'upsert', kind: 'vars', entity: { id: 'snack', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false, context: true } },
      { op: 'upsert', kind: 'actions', entity: { id: 'put', name: '放下夜宵', once: true, effects: [{ do: 'set', var: 'snack', value: true }, { do: 'event', text: '你把夜宵放在了客厅桌上', pages: ['dm'] }] } },
      { op: 'upsert', kind: 'pages', entity: { id: 'dm', name: '阿柚', kind: 'chat', npc: 'ayou', start: true, minutes: 30, html: '' } },
      { op: 'upsert', kind: 'pages', entity: { id: 'aunt-dm', name: '王阿姨', kind: 'chat', npc: 'aunt', minutes: 10, html: '' } },
      { op: 'upsert', kind: 'pages', entity: { id: 'room', name: '客厅', kind: 'scene', html: ROOM } },
      { op: 'upsert', kind: 'triggers', entity: { id: 'rent', name: '房东催房租', at: '23:00', effects: [{ do: 'message', page: 'aunt-dm', text: '小林啊，这个月房租记得 5 号转我哈' }] } },
      { op: 'upsert', kind: 'triggers', entity: { id: 'thanks', name: '阿柚道谢', when: [{ var: 'put', value: true }], effects: [{ do: 'message', page: 'dm', prompt: '阿柚从门缝看到夜宵了，偷偷道谢' }] } },
    ]
    const v = await req('POST', `/works/${w}/edit`, { base: 1, changes, message: '两个联系人' })
    expect(v.status, JSON.stringify(v.json)).toBe(200)
    const save = (await req('POST', `/works/${w}/saves`, { version: v.json.version, investigators: ['investigator'] })).json.id as string
    return { w, save }
  }
  return { db, req, settle, make }
}

describe('触发器和主动消息', () => {
  it('每条私信过 30 分钟 → 到 23:00 房东主动发来固定的话：记在房东的对话里，未读 1', async () => {
    const kp = new RecordingKp()
    const { req, make } = setup(kp)
    const { save } = await make()
    const p = (await req('POST', `/play/${save}/turn`, { input: '我去拿' })).json
    expect(p.turns.map((t: any) => [t.idx, t.page, t.input])).toEqual([
      [0, null, ''],
      [1, 'dm', '我去拿'],
      [2, 'aunt-dm', ''],
    ])
    expect(p.turns[2].parts[0].text).toBe('小林啊，这个月房租记得 5 号转我哈')
    const threads = Object.fromEntries(p.stage.state.threads.map((t: any) => [t.page, t]))
    expect(threads['aunt-dm']).toMatchObject({ unread: 1, last: '小林啊，这个月房租记得 5 号转我哈', npcName: '王阿姨' })
    expect(threads.dm.unread).toBe(0)
    // 固定文字不调用模型
    expect(kp.calls.length).toBe(1)
    // 打开房东的对话 = 看过了
    const g = (await req('POST', `/play/${save}/goto`, { page: 'aunt-dm' })).json
    expect(g.stage.state.threads.find((t: any) => t.page === 'aunt-dm').unread).toBe(0)
  })

  it('房东的对话只回放房东那边的回合：不知道你和阿柚说了什么', async () => {
    const kp = new RecordingKp()
    const { req, make } = setup(kp)
    const { save } = await make()
    await req('POST', `/play/${save}/turn`, { input: '我去门口拿夜宵，别担心' })
    await req('POST', `/play/${save}/goto`, { page: 'aunt-dm' })
    await req('POST', `/play/${save}/turn`, { input: '好的阿姨' })
    const h = kp.calls.at(-1)!
    expect(allText(h)).not.toContain('我去门口拿夜宵')
    expect(allText(h)).toContain('（玩家没有发消息。王阿姨主动发来消息）')
    expect(allText(h)).toContain('小林啊，这个月房租')
    expect(lastUser(h)).toContain('和 王阿姨 的对话')
  })

  it('客厅里点了动作 → 触发器满足 → 阿柚按提示主动发消息（模型写），这件事这一轮带给阿柚、不带给房东', async () => {
    const kp = new RecordingKp()
    const { req, settle, make } = setup(kp)
    const { save } = await make()
    await req('POST', `/play/${save}/goto`, { page: 'room' })
    const a = (await req('POST', `/play/${save}/act`, { action: 'put', element: 'snack' })).json
    expect(a.ok).toBe(true)
    const p = await settle(save)
    const t = p.turns.at(-1)
    expect([t.page, t.input, t.parts[0].text]).toEqual(['dm', '', '看到啦，谢谢你～'])
    const u = lastUser(kp.calls.at(-1)!)
    expect(u).toContain('阿柚主动给玩家发消息。阿柚从门缝看到夜宵了，偷偷道谢')
    expect(u).toContain('玩家没有发消息')
    expect(u).toContain('你把夜宵放在了客厅桌上')
    // 玩家还在客厅；阿柚那边未读 1
    expect(p.stage.page).toBe('room')
    expect(p.stage.state.threads.find((x: any) => x.page === 'dm').unread).toBe(1)
    // 创作者视角：触发器为什么触发；场景动作记录里有它
    const k = (await req('GET', `/play/${save}/kp`)).json
    expect(k.triggers.find((x: any) => x.id === 'thanks')).toMatchObject({ fired: true, due: false, reason: '已经触发过' })
    expect(k.actions.some((x: any) => x.action === 'thanks')).toBe(true)
    // 主动消息不能重新生成
    const r = await req('POST', `/play/${save}/turn`, { regenerate: true })
    expect(r.status).toBe(409)
    // 之后在房东那边聊：放夜宵这件事只显示在私信，不告诉房东
    await req('POST', `/play/${save}/goto`, { page: 'aunt-dm' })
    await req('POST', `/play/${save}/turn`, { input: '阿姨好' })
    expect(lastUser(kp.calls.at(-1)!)).not.toContain('你把夜宵放在了客厅桌上')
  })

  it('没连接主持人模型：要模型写的主动消息留在发件箱里，告诉创作者原因', async () => {
    const { req, settle, make } = setup()
    const { save } = await make()
    await req('POST', `/play/${save}/goto`, { page: 'room' })
    await req('POST', `/play/${save}/act`, { action: 'put' })
    const p = await settle(save)
    expect(p.stage.pumpError).toContain('没有连接主持人模型')
    expect(p.turns.length).toBe(1)
    const k = (await req('GET', `/play/${save}/kp`)).json
    expect(k.outbox).toMatchObject([{ page: 'dm', from: 'thanks' }])
  })
})
