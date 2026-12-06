// 生存小样《停电第七天》：只有作品文件，引擎没为它改一行。基地是场景（当面说话、带参数的动作），
// 外面是叙述；主持人替玩家搜集（引擎掷骰）、临场加陌生人并让他抢东西；每天早上脚本结算并弹出「清晨」画面。
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { initialState, performAction } from '@trpg/runtime'
import { SURVIVAL_SEED } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

type Step = ModelTurn | ((h: AgentMessage[]) => ModelTurn)
/** 按顺序回放写好的回合；一步也可以是函数，看历史（比如上一个工具结果里的 id）再决定 */
class Script implements ChatModel {
  name = 'test:script'
  seen: AgentMessage[][] = []
  constructor(public turns: Step[]) {}
  async next(_s: string, history: AgentMessage[]): Promise<ModelTurn> {
    this.seen.push([...history])
    const t = this.turns.shift()
    return typeof t === 'function' ? t(history) : (t ?? { text: '……', toolCalls: [] })
  }
}
const call = (name: string, input: unknown): ModelTurn => ({ text: '', toolCalls: [{ id: `c${Math.random()}`, name, input }] })
const say = (text: string): ModelTurn => ({ text, toolCalls: [] })
const lastUser = (h: AgentMessage[]) => ([...h].reverse().find((m) => m.role === 'user') as { text: string }).text
const lastTool = (h: AgentMessage[]) => ([...h].reverse().find((m) => m.role === 'tool') as { results: { content: string }[] }).results.map((r) => r.content).join('\n')

/** 找一个第一次搜集就撞见陌生人的种子（骰子是引擎的种子随机，同一个种子结果固定） */
function encounterSeed(): string {
  for (let i = 0; i < 200; i++) {
    const seed = `s${i}`
    let s = initialState(SURVIVAL_SEED, ['me'], seed)
    s = { ...s, players: [{ ...s.players[0], location: 'wilds' }] }
    if (performAction(SURVIVAL_SEED, s, 'search', undefined, { kind: 'host' }).state.vars.stranger_near) return seed
  }
  throw new Error('没找到')
}

describe('生存小样《停电第七天》', () => {
  it('基地当面说话 → 出门是叙述（记得刚才说的）→ 搜集、陌生人抢口粮 → 回基地 → 睡觉，清晨结算弹出画面', async () => {
    const kp = new Script([
      // 1 仓库里和家人说话（面对面，多人）
      say('妈妈：天黑前一定回来。\n\n小满：哥，你什么时候回来？'),
      // 2 废墟：玩家说翻找 → 替玩家执行 search（引擎掷骰）
      call('perform_action', { action: 'search', reason: '玩家说在便利店后面翻找' }),
      say('你在便利店后面的仓库里翻了很久。'),
      // 3 撞见陌生人：临场加上他，玩家转身就走，他抢走口粮
      call('improvise', { kind: 'npc', name: '军大衣男人', title: '饿极了的幸存者', public: '裹着脏军大衣，眼睛盯着你的背包', at: 'wilds', seenAs: '裹着军大衣的男人', reason: '搜集时撞见' }),
      (h) => call('perform_action', { action: 'steal', as: lastTool(h).match(/（(x[^）]+|[a-z]+\d+)）/)![1], reason: '玩家没理他，他趁机下手' }),
      say('他突然扑上来，扯走了你背包侧袋里的东西，消失在巷子里。'),
      // 4 回基地
      call('move_player', { to: 'base', reason: '玩家说回仓库' }),
      say('你推开卷帘门，台灯还亮着。'),
    ])
    const app = createApp({ db: openDb(':memory:'), kpModel: kp, assistantModel: new Script([]) })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '停电第七天')
    expect(w).toBeTruthy()
    const sid = (await req('POST', `/works/${w.id}/saves`, { investigators: ['me'], seed: encounterSeed() })).id

    // 开局在仓库：场景页，家人在场
    let p = await req('GET', `/play/${sid}`)
    expect(p.stage.page).toBe('base-scene')
    expect(p.stage.state.present.map((x: any) => x.name)).toEqual(['妈妈', '小满'])
    expect(p.stage.state.npcs.xiaoman.vars.hunger).toBe(40)

    // 当面说话
    p = await req('POST', `/play/${sid}/turn`, { input: '我出去找点吃的' })
    expect(lastUser(kp.seen.at(-1)!)).toContain('面对面说话的是在场的人：妈妈、小满')
    expect(p.turns.at(-1).page).toBe('base-scene')

    // 带参数的动作：页面上 data-arg-who 传来的
    p = await req('POST', `/play/${sid}/act`, { action: 'feed', args: { who: 'xiaoman' }, page: 'base-scene' })
    expect(p.ok).toBe(true)
    expect(p.stage.state.npcs.xiaoman.vars.hunger).toBe(15)
    expect(p.stage.state.vars.food).toBe(3)
    p = await req('POST', `/play/${sid}/act`, { action: 'feed', args: { who: 'dad' } })
    expect(p.ok).toBe(false)

    // 出门：走到没有画面的地点 → 叙述界面
    p = await req('POST', `/play/${sid}/goto`, { page: 'wilds' })
    expect(p.stage.page).toBeNull()
    expect(p.stage.state.here).toEqual({ id: 'wilds', name: '城西废墟' })
    p = await req('POST', `/play/${sid}/turn`, { input: '我去便利店后面翻翻' })
    const wildCtx = kp.seen.at(-2)!
    expect(lastUser(wildCtx)).toContain('当前画面：叙述')
    // 叙述和仓库是同一条「现场」线：主持人记得刚才在仓库里说的话
    expect(wildCtx.some((m) => m.role === 'user' && (m as { text: string }).text.includes('我出去找点吃的'))).toBe(true)
    expect(p.turns.at(-1).page).toBeNull()
    expect(p.stage.state.time).toBe('20:00')
    const afterSearch = p.stage.state.vars.food
    expect(afterSearch).toBeGreaterThanOrEqual(3)

    // 陌生人：世界书按条件命中，主持人临场加上他，他自己抢走口粮
    p = await req('POST', `/play/${sid}/turn`, { input: '我不理他，继续往前走' })
    expect(lastUser(kp.seen.at(-3)!)).toContain('废墟里的陌生人')
    expect(p.stage.state.vars.food).toBe(Math.max(0, afterSearch - 2))
    // 玩家看到的是称呼，不是主持人起的名字
    expect(JSON.stringify(p.turns.at(-1).parts)).toContain('裹着军大衣的男人：抢走口粮')

    // 主持人把人移回仓库：画面跟着换回场景
    p = await req('POST', `/play/${sid}/turn`, { input: '回仓库' })
    expect(p.stage.page).toBe('base-scene')

    // 睡觉 → 07:00 每天的结算：脚本遍历家人、吃早饭、撑过一晚，然后弹出「清晨」画面
    p = await req('POST', `/play/${sid}/act`, { action: 'sleep' })
    expect(p.stage.state.time).toBe('07:00')
    expect(p.stage.page).toBe('morning-report')
    expect(p.stage.state.vars.nights).toBe(1)
    expect(p.stage.state.vars.report).toMatch(/^第2天清晨，撑过了第 1 晚。/)
    // 起来：收起，回到所在地点的画面
    p = await req('POST', `/play/${sid}/goto`, { page: null })
    expect(p.stage.page).toBe('base-scene')
    // 同一天不再结算
    p = await req('GET', `/play/${sid}`)
    expect(p.stage.state.vars.nights).toBe(1)
  })

  it('只睡觉不找吃的撑不过三晚：是坏结局，不是救援', async () => {
    const app = createApp({ db: openDb(':memory:') })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '停电第七天')
    const sid = (await req('POST', `/works/${w.id}/saves`, { investigators: ['me'] })).id
    let p: any
    for (let night = 0; night < 3; night++) {
      p = await req('POST', `/play/${sid}/act`, { action: 'sleep' })
      if (p.stage.ended) break
      await req('POST', `/play/${sid}/goto`, { page: null })
    }
    // 一直不出门找吃的：四份口粮两个早上吃完，第三个早上没饭吃，两个人都饿到 100，是坏结局而不是救援
    expect(['漫长的第八夜', '没等到的车队']).toContain(p.stage.ended?.title)
    expect(p.stage.state.vars.nights).toBe(3)
  })
})
