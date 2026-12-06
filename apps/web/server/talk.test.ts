// 对话：群聊、面对面，NPC 自己做事。用合租室友 v15（种子自带），主持人是按顺序回放的脚本模型。
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { speakerBlocks } from '@trpg/schema'
import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

/** 按顺序回放写好的回合，记下每次看到的最后一条用户消息（本轮上下文）和工具结果 */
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
const say = (text: string): ModelTurn => ({ text, toolCalls: [] })
const lastUser = (h: AgentMessage[]) => ([...h].reverse().find((m) => m.role === 'user') as { text: string }).text

describe('对话：群聊、面对面、NPC 自己做事', () => {
  it('下播后阿柚约你并自己走到客厅；客厅里当面说话；群聊里两个人各说一句', async () => {
    const kp = new Script([
      // 放下夜宵后她偷偷道谢（主动消息）
      say('等下终于能吃了 谢谢！'),
      // 私信：玩家说替她圆了场 → 主持人记下标记
      call('set_var', { owner: 'game', var: 'covered_for_ayou', value: 'true', reason: '玩家替她跟王阿姨解释了' }), // 线上模型就是这样把 true 写成字符串的
      say('真的吗！！谢谢你'),
      // 01:00 阿柚主动约人的消息（主动消息）：发完自己走出房间
      call('perform_action', { action: 'ayou-come-out', as: 'ayou', reason: '约完就出来' }),
      say('我下播啦！来客厅一起吃呀'),
      // 23:00 王阿姨的私信（时间一下跳到 01:00，到点的都会发）
      say('小林啊，楼下说晚上有人喊'),
      // 客厅当面说话
      say('阿柚：你来啦\n\n她把炒粉往你这边推了推。'),
      // 群聊
      say('王阿姨：小林啊，这个月房租记得哈\n\n阿柚：收到～'),
    ])
    const app = createApp({ db: openDb(':memory:'), kpModel: kp, assistantModel: new Script([]) })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '我的合租室友是主播')
    const doc = (await req('GET', `/works/${w.id}/versions/15`)).doc
    const sid = (await req('POST', `/works/${w.id}/saves`, { version: 15, investigators: [doc.investigators[0].id] })).id

    // 开局：阿柚在自己房间直播，客厅里没人；王阿姨不在这套房子里
    let p = await req('POST', `/play/${sid}/goto`, { page: 'living-room' })
    expect(p.stage.state.present).toEqual([])
    await req('POST', `/play/${sid}/act`, { action: 'put-snack', page: 'living-room' })
    await req('POST', `/play/${sid}/goto`, { page: 'dm' })
    await req('POST', `/play/${sid}/turn`, { input: '王阿姨那边我帮你解释过了' })
    // 回房间等她下播 → 01:00：她发消息约你，然后自己走到客厅
    await req('POST', `/play/${sid}/goto`, { page: 'living-room' })
    p = await req('POST', `/play/${sid}/act`, { action: 'wait-room', page: 'living-room' })
    p = await req('GET', `/play/${sid}`)
    for (let i = 0; i < 20 && p.running; i++) p = await req('GET', `/play/${sid}`)
    expect(p.stage.state.done).toContain('ayou-come-out')
    expect(p.stage.state.present.map((x: any) => x.name)).toEqual(['阿柚'])
    expect(p.turns.find((t: any) => t.narration === '我下播啦！来客厅一起吃呀')?.page).toBe('dm')

    // 客厅：面对面说话，主持人的上下文写着在场的人，用多人说话的提醒
    p = await req('POST', `/play/${sid}/turn`, { input: '我来啦' })
    const faceCtx = lastUser(kp.seen.at(-1)!)
    expect(faceCtx).toContain('面对面说话的是在场的人：阿柚')
    expect(faceCtx).toContain('每段话段首写「名字：」')
    expect(p.turns.at(-1).page).toBe('living-room')
    // 窗口归窗口，记忆归人：当面的回放历史里没有私信的轮次，私信里和阿柚说的话写在本轮上下文「在场的人记得的」阿柚那一段
    const faceReplay = kp.seen.at(-1)!.slice(0, -1).filter((m) => m.role === 'user').map((m) => (m as { text: string }).text)
    expect(faceReplay.some((t) => t.includes('王阿姨那边我帮你解释过了'))).toBe(false)
    const faceMem = faceCtx.slice(faceCtx.indexOf('# 在场的人记得的'))
    expect(faceMem).toContain('## 阿柚')
    expect(faceMem).toMatch(/私信「[^」]+」\] 玩家「王阿姨那边我帮你解释过了」/)
    // 创作者视角：这一轮回放了哪些回合、发给模型的用户消息全文、系统提示
    const kpv = await req('GET', `/play/${sid}/kp`)
    const faceTurn = kpv.turns.at(-1)
    expect(faceTurn.context.message).toBe(faceCtx)
    expect(faceTurn.context.with).toEqual(['ayou'])
    expect(faceTurn.context.replay.map((i: number) => kpv.turns.find((t: any) => t.idx === i).input)).not.toContain('王阿姨那边我帮你解释过了')
    expect(faceTurn.context.memories.map((m: any) => m.name)).toEqual(['阿柚'])
    expect(faceTurn.context.memories[0].turns.map((i: number) => kpv.turns.find((t: any) => t.idx === i).input)).toContain('王阿姨那边我帮你解释过了')
    expect(kpv.system).toContain('#')
    const blocks = speakerBlocks(p.turns.at(-1).narration, p.stage.people)
    expect(blocks).toEqual([
      { who: { id: 'ayou', name: '阿柚' }, text: '你来啦' },
      { who: null, text: '她把炒粉往你这边推了推。' },
    ])

    // 群聊：两个人都在，各说一句；群成员的设定都带上
    await req('POST', `/play/${sid}/goto`, { page: 'group-602' })
    p = await req('POST', `/play/${sid}/turn`, { input: '大家晚上好' })
    const groupCtx = lastUser(kp.seen.at(-1)!)
    expect(groupCtx).toContain('群聊，成员：阿柚、王阿姨')
    expect(groupCtx).toContain('## 群成员：王阿姨')
    expect(speakerBlocks(p.turns.at(-1).narration, p.stage.people).map((b) => b.who?.name)).toEqual(['王阿姨', '阿柚'])
    // 群聊只回放群里的话：私信里说的不在群聊回放的历史里（最后一条是本轮消息）
    const groupHistory = kp.seen.at(-1)!.slice(0, -1).filter((m) => m.role === 'user').map((m) => (m as { text: string }).text)
    expect(groupHistory.some((t) => t.includes('王阿姨那边我帮你解释过了'))).toBe(false)
    // 群里两个人各有一段记忆：阿柚那段有私信和当面的话，王阿姨那段没有阿柚私信里的事
    const mem = groupCtx.slice(groupCtx.indexOf('# 在场的人记得的'))
    const ayouPart = mem.slice(mem.indexOf('## 阿柚'), mem.indexOf('## 王阿姨') > mem.indexOf('## 阿柚') ? mem.indexOf('## 王阿姨') : undefined)
    expect(ayouPart).toContain('王阿姨那边我帮你解释过了')
    expect(ayouPart).toContain('我来啦')
    const wangPart = mem.includes('## 王阿姨') ? mem.slice(mem.indexOf('## 王阿姨')).split('\n## ')[0] : ''
    expect(wangPart).not.toContain('王阿姨那边我帮你解释过了')
  })
})

describe('跨窗口：私聊里请人去群里说一句', () => {
  it('主持人用 send_message 让王阿姨往群里发：私聊里只有答应的话，群里随后出现她发的消息；不在群里的人、当前对话被拒绝', async () => {
    const kp = new Script([
      // 发到当前这条对话：拒绝；不在群里的人：拒绝；然后正确地让王阿姨发到群里
      call('send_message', { as: 'wang', to: 'wang-chat', what: '你好', reason: 't' }),
      call('send_message', { as: 'nobody', to: 'group-602', what: '你好', reason: 't' }),
      call('send_message', { as: 'wang', to: 'group-602', what: '楼下的事弄清楚了，是小林看电视声音大', reason: '玩家请她在群里说' }),
      say('好嘞小林，阿姨这就去群里说一声哈'),
      // 群里：排队的消息由王阿姨发出，群里其他人（阿柚）接了一句
      say('王阿姨：大家晚上好哈，楼下的事弄清楚了，是小林看电视声音大了点，没事了哈\n\n阿柚：收到～'),
    ])
    const db = openDb(':memory:')
    const app = createApp({ db, kpModel: kp, assistantModel: new Script([]) })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '我的合租室友是主播')
    const doc = (await req('GET', `/works/${w.id}/versions/20`)).doc
    const sid = (await req('POST', `/works/${w.id}/saves`, { version: 20, investigators: [doc.investigators[0].id] })).id
    await req('POST', `/play/${sid}/goto`, { page: 'wang-chat' })
    let p = await req('POST', `/play/${sid}/turn`, { input: '阿姨你能在群里说一句么' })
    for (let i = 0; i < 20 && (p.running || p.stage.state.outbox?.length); i++) p = await req('GET', `/play/${sid}`)
    const results = (db.turns(sid).find((t) => t.input === '阿姨你能在群里说一句么')!.calls as { result: string }[]).map((c) => c.result)
    expect(results[0]).toContain('就是当前这条对话')
    expect(results[1]).toContain('不在「602 合租群」里')
    expect(results[2]).toContain('已排队')
    expect(p.turns.filter((t: any) => t.page === 'wang-chat').at(-1).narration).toBe('好嘞小林，阿姨这就去群里说一声哈')
    const group = p.turns.filter((t: any) => t.page === 'group-602')
    expect(group.map((t: any) => t.narration)).toEqual(['王阿姨：大家晚上好哈，楼下的事弄清楚了，是小林看电视声音大了点，没事了哈\n\n阿柚：收到～'])
    expect(speakerBlocks(group[0].narration, p.stage.people).map((b) => b.who?.name)).toEqual(['王阿姨', '阿柚'])
    // 群里那条照 what 写；按群聊写：发起的人先说，其他人可以接一轮
    const groupMsg = lastUser(kp.seen.at(-1)!)
    expect(groupMsg).toContain('楼下的事弄清楚了，是小林看电视声音大')
    expect(groupMsg).toContain('群里其他人按各自的性格')
    expect(groupMsg).not.toContain('只有王阿姨说话')
  })
})

describe('跨窗口：群里帮了阿柚，她私下发私信道谢', () => {
  it('群聊这一轮主持人让阿柚 send_message 到私信：群里只有当着大家的话，私信随后出现道谢；写私信时阿柚记得群里的事', async () => {
    const kp = new Script([
      call('send_message', { as: 'ayou', to: 'dm', what: '谢谢刚才在群里帮我说话', reason: '当着王阿姨不好意思多说' }),
      say('王阿姨：行吧，那这次就算了哈\n\n阿柚：嗯嗯'),
      // 私信：排队的道谢由阿柚发出
      say('刚才谢谢你呀……我都不知道怎么跟阿姨解释'),
    ])
    const db = openDb(':memory:')
    const app = createApp({ db, kpModel: kp, assistantModel: new Script([]) })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '我的合租室友是主播')
    const doc = (await req('GET', `/works/${w.id}/versions/20`)).doc
    const sid = (await req('POST', `/works/${w.id}/saves`, { version: 20, investigators: [doc.investigators[0].id] })).id
    await req('POST', `/play/${sid}/goto`, { page: 'group-602' })
    let p = await req('POST', `/play/${sid}/turn`, { input: '阿姨，晚上的声音是我看电视，不怪阿柚' })
    for (let i = 0; i < 20 && (p.running || p.stage.state.outbox?.length); i++) p = await req('GET', `/play/${sid}`)
    expect(p.turns.filter((t: any) => t.page === 'group-602').at(-1).narration).toBe('王阿姨：行吧，那这次就算了哈\n\n阿柚：嗯嗯')
    const dm = p.turns.filter((t: any) => t.page === 'dm').at(-1)
    expect(dm.narration).toBe('刚才谢谢你呀……我都不知道怎么跟阿姨解释')
    // 私信是一条，等玩家回：用的是私信的提醒，不是群聊
    const dmMsg = lastUser(kp.seen.at(-1)!)
    expect(dmMsg).toContain('谢谢刚才在群里帮我说话')
    expect(dmMsg).not.toContain('群里其他人按各自的性格')
    // 阿柚记得群里的事：她那一段里有玩家在群里说的话
    const mem = dmMsg.slice(dmMsg.indexOf('# 在场的人记得的'))
    expect(mem).toContain('## 阿柚')
    expect(mem).toContain('阿姨，晚上的声音是我看电视，不怪阿柚')
    // 私信有未读
    expect(p.stage.state.threads.find((t: any) => t.page === 'dm').unread).toBeGreaterThan(0)
  })
})

describe('speakerBlocks', () => {
  const people = [{ id: 'ayou', name: '阿柚' }, { id: 'wang', name: '王阿姨' }]
  it('段首「名字：」是这个人说的；没有名字的是旁白；全角半角冒号、方括号都认', () => {
    expect(speakerBlocks('阿柚: 嗯\n\n【王阿姨】：好哈\n\n门开了。\n\n路人：喂', people)).toEqual([
      { who: people[0], text: '嗯' },
      { who: people[1], text: '好哈' },
      { who: null, text: '门开了。' },
      { who: null, text: '路人：喂' },
    ])
  })
  it('私信：所有段落都算对方的', () => {
    expect(speakerBlocks('嗯\n\n阿柚：好', people, people[0]).map((b) => b.who?.id)).toEqual(['ayou', 'ayou'])
  })
})

describe('各人的见闻摘要', () => {
  it('回退到摘要覆盖的回合之前，摘要作废', async () => {
    const db = openDb(':memory:')
    const app = createApp({ db, kpModel: new Script([say('嗯嗯')]), assistantModel: new Script([]) })
    const req = async (method: string, path: string, body?: unknown) => (await (await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json()) as any
    const w = (await req('GET', '/works')).find((x: any) => x.title === '我的合租室友是主播')
    const doc = (await req('GET', `/works/${w.id}/versions/15`)).doc
    const sid = (await req('POST', `/works/${w.id}/saves`, { version: 15, investigators: [doc.investigators[0].id] })).id
    db.setNpcRecaps(sid, { ayou: { text: '旧的摘要', upto: 99 }, wang: { text: '还有效', upto: 0 } })
    await req('POST', `/play/${sid}/turn`, { input: '在吗' })
    expect(db.npcRecaps(sid)).toEqual({ wang: { text: '还有效', upto: 0 } })
  })
})
