// 主持人执行动作：玩家在私信里说「放好了」，主持人替他执行「放下夜宵」；人不在客厅就不能替他放。
// 用合租室友 v14（种子自带），主持人是按顺序回放的脚本模型。
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

/** 按顺序回放写好的回合，记下每次看到的历史 */
class Script implements ChatModel {
  name = 'test:script'
  seen: AgentMessage[][] = []
  constructor(public turns: ModelTurn[]) {}
  async next(_s: string, history: AgentMessage[]): Promise<ModelTurn> {
    this.seen.push([...history])
    return this.turns.shift() ?? { text: '嗯嗯', toolCalls: [] }
  }
}
const call = (name: string, input: unknown): ModelTurn => ({ text: '', toolCalls: [{ id: `c${Math.random()}`, name, input }] })

async function setup(turns: ModelTurn[]) {
  const kp = new Script(turns)
  const app = createApp({ db: openDb(':memory:'), kpModel: kp, assistantModel: new Script([]) })
  const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
  const w = (await req('GET', '/works')).find((x: any) => x.title === '我的合租室友是主播')
  const doc = (await req('GET', `/works/${w.id}/versions/14`)).doc
  const sid = (await req('POST', `/works/${w.id}/saves`, { version: 14, investigators: [doc.investigators[0].id] })).id
  return { kp, req, sid }
}
const toolResults = (h: AgentMessage[]) => h.flatMap((m) => (m.role === 'tool' ? m.results.map((r) => r.content) : []))

describe('主持人执行动作', () => {
  it('玩家在私信里说放好了：主持人替他放下夜宵，阿柚的道谢并进这一轮，不另发一条；下一轮不再交代这件事', async () => {
    const { kp, req, sid } = await setup([call('perform_action', { action: 'put-snack', reason: '玩家说放好了' }), { text: '啊啊谢谢你！！', toolCalls: [] }])
    const before = (await req('GET', `/play/${sid}`)).turns.length
    // 第一轮的上下文里列出了能替玩家做的动作
    const p = await req('POST', `/play/${sid}/turn`, { input: '外卖我拿进来放客厅桌上啦' })
    const ctx = kp.seen[0].at(-1) as { text: string }
    expect(ctx.text).toContain('put-snack=放下夜宵｜替玩家执行')
    expect(ctx.text).not.toContain('sit-table=')
    const result = toolResults(kp.seen[1]).join('\n')
    expect(result).toContain('已执行「放下夜宵」')
    expect(result).toContain('这一轮回复里要一并体现')
    expect(p.stage.state.done).toContain('put-snack')
    // 道谢的触发器已经触发，但它的消息并进了这一轮：只多了玩家这一回合
    expect(p.turns.length).toBe(before + 1)
    expect(p.turns.at(-1).narration).toBe('啊啊谢谢你！！')
    // 私信里有「你把夜宵放在了客厅桌上」的提示，客厅图层也会显示（done 里有 put-snack）
    expect(p.stage.pages.find((x: any) => x.id === 'dm').notices.map((n: any) => n.text)).toContain('你把夜宵放在了客厅桌上')
    // 下一轮：这件事不再作为「上次对话之后发生的事」交代
    await req('POST', `/play/${sid}/turn`, { input: '快吃吧' })
    expect((kp.seen.at(-1)!.at(-1) as { text: string }).text).not.toContain('上次对话之后发生的事')
    // 创作者视角的动作记录：主持人替玩家做的
    const log = (await req('GET', `/play/${sid}/kp`)).actions
    expect(log.find((x: any) => x.action === 'put-snack')).toMatchObject({ ok: true })
  })

  it('人在厨房：放下夜宵不在可执行的动作里；硬要执行被引擎拒绝，状态不变', async () => {
    const { kp, req, sid } = await setup([call('perform_action', { action: 'put-snack', reason: 'x' }), { text: '嗯？', toolCalls: [] }])
    await req('POST', `/play/${sid}/goto`, { page: 'kitchen-scene' })
    await req('POST', `/play/${sid}/goto`, { page: 'dm' })
    const p = await req('POST', `/play/${sid}/turn`, { input: '我把外卖放桌上了' })
    expect((kp.seen[0].at(-1) as { text: string }).text).not.toContain('put-snack=')
    expect(toolResults(kp.seen[1]).join('\n')).toMatch(/要在城东两居室才能做/)
    expect(p.stage.state.done).not.toContain('put-snack')
  })
})
