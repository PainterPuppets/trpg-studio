// 编辑 Agent 的试玩（playtest 工具）：Agent 像玩家一样玩它此刻看到的作品。
// 和 /api/play/* 走同一组函数；peek 不调模型、不记回合；Agent 开的局不出现在作者的存档列表里。
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { afterAll, describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'
import { closePreviewBrowser } from './preview'

/** 按顺序回放写好的回合；记下每次拿到的工具结果 */
class ScriptAgent implements ChatModel {
  name = 'test:script-agent'
  turns: ModelTurn[] = []
  results: string[] = []
  async next(_s: string, history: AgentMessage[]): Promise<ModelTurn> {
    const last = history.at(-1)
    if (last?.role === 'tool') this.results.push(...last.results.map((r) => r.content))
    return this.turns.shift() ?? { text: '好了。', toolCalls: [] }
  }
}
class EchoKp implements ChatModel {
  name = 'test:echo-kp'
  calls = 0
  async next(): Promise<ModelTurn> {
    this.calls++
    return { text: '看到啦，谢谢你～', toolCalls: [] }
  }
}

const kp = new EchoKp()
const agent = new ScriptAgent()
const db = openDb(':memory:')
const app = createApp({ db, kpModel: kp, assistantModel: agent })
const req = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json()) as any }
}
afterAll(() => closePreviewBrowser())

const ROOM = `<style>html,body{margin:0;height:100%}</style><div style="position:relative;height:100%;background:#334">
<button data-el="snack-btn" data-action="place-snack" style="position:absolute;left:30%;top:60%;width:40%;height:10%">放下夜宵</button>
<a data-el="back" data-goto="dm" style="position:absolute;left:4%;top:4%">回私信</a></div>`
const DM = `<a data-el="to-room" data-goto="living-room">去客厅</a><div id="log"></div>`

async function makeWork() {
  const w = (await req('POST', '/works', { starter: 'blank', ruleset: 'none', title: '合租' })).json.id
  const changes = [
    { op: 'upsert', kind: 'npcs', entity: { id: 'ayou', name: '阿柚', title: '主播室友', public: '在隔壁直播', kp: '嘴硬心软', location: 'start', known: true } },
    { op: 'upsert', kind: 'vars', entity: { id: 'snack_delivered', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false, context: true } },
    { op: 'upsert', kind: 'actions', entity: { id: 'place-snack', name: '放下夜宵', once: true, effects: [{ do: 'set', var: 'snack_delivered', value: true }, { do: 'event', text: '你把夜宵放在了客厅桌上' }] } },
    { op: 'upsert', kind: 'actions', entity: { id: 'water-plant', name: '浇花', effects: [{ do: 'event', text: '你浇了花' }] } },
    { op: 'upsert', kind: 'pages', entity: { id: 'dm', name: '私信', kind: 'chat', npc: 'ayou', start: true, html: DM } },
    { op: 'upsert', kind: 'pages', entity: { id: 'living-room', name: '客厅', kind: 'scene', html: ROOM } },
  ]
  const v = await req('POST', `/works/${w}/edit`, { base: 1, changes, message: '初始版' })
  expect(v.status).toBe(200)
  return { w, sid: (await req('GET', `/works/${w}/workspace`)).json.id as string }
}

const call = (id: string, name: string, input: unknown): ModelTurn => ({ text: '', toolCalls: [{ id, name, input }] })

describe('playtest：Agent 自己试玩', () => {
  it('还没被接受的提案也在试玩里：加世界书 → 同一个状态下命中、未命中各 peek 一句，不调模型、不记回合', async () => {
    const { w, sid } = await makeWork()
    const lore = { op: 'upsert', kind: 'lore', entity: { id: 'taste', title: '夜宵口味', keys: ['香菜'], scan: 'input', when: [{ var: 'snack_delivered', op: '=', value: true }], content: '阿柚不吃香菜。' } }
    agent.results = []
    agent.turns.push(
      call('c1', 'propose_changes', { summary: '加世界书', changes: [lore] }),
      call('c2', 'playtest', {
        steps: [
          { do: 'peek', text: '要香菜吗' },
          { do: 'goto', page: 'living-room' },
          { do: 'act', action: 'place-snack' },
          { do: 'goto', page: 'dm' },
          { do: 'peek', text: '要香菜吗' },
          { do: 'peek', text: '今晚播什么' },
          { do: 'act', action: 'water-plant' },
          { do: 'peek', text: '这步不该执行' },
        ],
      }),
      { text: '验证过了。', toolCalls: [] },
    )
    const calls0 = kp.calls
    const r = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '加一条口味世界书，验证一下' })).json
    expect(r.changesets.at(-1).status).toBe('pending')
    const out = agent.results.at(-1)!
    const steps = out.split(/\n(?=\d+\. )/)
    expect(steps.find((x) => x.startsWith('1. '))).toMatch(/✗ 未命中 夜宵口味（taste）：条件不满足/)
    expect(steps.find((x) => x.startsWith('3. '))).toMatch(/act place-snack：✓ 事件：「你把夜宵放在了客厅桌上」/)
    expect(steps.find((x) => x.startsWith('3. '))).toMatch(/画面上点得到：data-el="snack-btn"/)
    expect(steps.find((x) => x.startsWith('3. '))).toMatch(/变量 snack_delivered：false → true/)
    expect(steps.find((x) => x.startsWith('5. '))).toMatch(/✓ 命中 夜宵口味/)
    expect(steps.find((x) => x.startsWith('5. '))).toMatch(/带上的「上次对话之后发生的事」：「你把夜宵放在了客厅桌上」/)
    expect(steps.find((x) => x.startsWith('6. '))).toMatch(/✗ 未命中 夜宵口味（taste）/)
    // 浇花动作存在，但私信页上没有入口：玩家点不到，不执行
    expect(steps.find((x) => x.startsWith('7. '))).toMatch(/act water-plant：✗ 玩家点不到，没有执行。\n\s+⚠ 当前画面「私信」上没有这个入口.*作品里没有页面放这个入口.*跳到 living-room/s)
    expect(out).toMatch(/后面 1 步没有执行/)
    expect(out).not.toMatch(/这步不该执行/)
    expect(kp.calls).toBe(calls0)
    const save = /存档 (save_[\w-]+)：之后/.exec(out)![1]
    expect(db.turns(save)).toHaveLength(1)
    expect((db.save(save).state as any).done).toEqual(['place-snack'])
    // Agent 开的局不出现在作者的存档列表里
    expect((await req('GET', `/works/${w}`)).json.saves.map((s: any) => s.id)).not.toContain(save)
  }, 30_000)

  it('say 调真实主持人、记回合；接着玩只能是自己开的局', async () => {
    const { w, sid } = await makeWork()
    agent.results = []
    agent.turns.push(call('c1', 'playtest', { steps: [{ do: 'say', text: '收到' }, { do: 'state' }] }), { text: '好。', toolCalls: [] })
    await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '试玩一下' })
    const out = agent.results.at(-1)!
    expect(out).toMatch(/主持人在 私信（dm） 回复：\n\s+看到啦，谢谢你～/)
    expect(out).toMatch(/state：第 1 天/)
    const save = /存档 (save_[\w-]+)：之后/.exec(out)![1]
    expect(db.turns(save)).toHaveLength(2)

    // 作者自己开的局：Agent 不能接着玩
    const mine = (await req('POST', `/works/${w}/saves`, { session: sid, investigators: ['investigator'] })).json.id
    agent.turns.push(call('c2', 'playtest', { save: mine, steps: [{ do: 'state' }] }), { text: '好。', toolCalls: [] })
    await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '接着玩' })
    expect(agent.results.at(-1)).toMatch(/不是你用 playtest 开的局/)
  }, 30_000)
  it('内置作品《合租室友》最新版：私信 → 收起手机到客厅放夜宵 → 手机 → 消息 → 回私信，世界书命中与未命中；截图、到点触发器', async () => {
    const w = (await req('GET', '/works')).json.find((x: any) => x.title === '我的合租室友是主播').id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    agent.results = []
    agent.turns.push(
      call('c1', 'playtest', {
        steps: [
          { do: 'goto', page: null },
          { do: 'act', action: 'put-snack' },
          { do: 'goto', page: 'phone' },
          { do: 'goto', page: 'messages' },
          { do: 'goto', page: 'dm' },
          { do: 'peek', text: '可乐要去冰吗' },
          { do: 'peek', text: '今晚播什么游戏' },
          { do: 'look' },
          { do: 'set', time: '23:00' },
          { do: 'state' },
        ],
      }),
      { text: '好。', toolCalls: [] },
    )
    await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '走一遍主流程' })
    const out = agent.results.at(-1)!
    const steps = out.split(/\n(?=\d+\. )/)
    const at = (n: number) => steps.find((x) => x.startsWith(`${n}. `)) ?? ''
    expect(out).not.toMatch(/玩家点不到/)
    expect(at(1)).toMatch(/→ 客厅（living-room）/)
    expect(at(2)).toMatch(/act put-snack：✓.*画面上点得到：data-el="snack"/s)
    expect(at(5)).toMatch(/goto dm：✓.*用变量调用 studio\.goto/s)
    expect(at(5)).toMatch(/→ 阿柚（dm）/)
    expect(at(6)).toMatch(/✓ 命中 阿柚的夜宵口味/)
    expect(at(6)).toMatch(/带上的「上次对话之后发生的事」：「你把夜宵放在了客厅桌上」/)
    expect(at(7)).toMatch(/✗ 未命中 阿柚的夜宵口味.*没有触发词/)
    expect(at(8)).toMatch(/look：阿柚（dm），截图见附件 1/)
    expect(at(9)).toMatch(/触发器触发：.*wang-complaint/)
    expect(at(10)).toMatch(/已触发 王阿姨/)
  }, 60_000)
})
