// 页面、动作、世界书条件、提案过期：私信 → 客厅动作 → 回到私信，下一轮上下文里有这次动作和命中的世界书。
import type { AgentMessage, ChatModel, ModelTurn } from '@trpg/agents'
import { initialState, performAction, runTriggers } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'
import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

/** 记下每次收到的最后一条用户消息，回一句固定的话 */
class EchoKp implements ChatModel {
  name = 'test:echo-kp'
  seen: string[] = []
  async next(_s: string, history: AgentMessage[]): Promise<ModelTurn> {
    const last = [...history].reverse().find((m) => m.role === 'user')
    this.seen.push(last?.role === 'user' ? last.text : '')
    return { text: '看到啦，谢谢你～', toolCalls: [] }
  }
}
/** 按顺序回放写好的回合（工具调用或文字） */
class QueueModel implements ChatModel {
  name = 'test:queue'
  constructor(public turns: ModelTurn[]) {}
  async next(): Promise<ModelTurn> {
    return this.turns.shift() ?? { text: '好了。', toolCalls: [] }
  }
}

const kp = new EchoKp()
const agent = new QueueModel([])
const db = openDb(':memory:')
const app = createApp({ db, kpModel: kp, assistantModel: agent })
const req = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json()) as any }
}

const ROOM = `<div class="room"><img src="asset:room-bg" alt="">
<button data-el="snack-btn" data-action="place-snack">放下夜宵</button>
<a data-el="back" data-goto="dm">回私信</a></div>`

async function makeWork() {
  const w = (await req('POST', '/works', { starter: 'blank', ruleset: 'none', title: '合租' })).json.id
  const hash = db.putBlob(new Uint8Array([1, 2, 3]), 'image/png')
  const changes = [
    { op: 'upsert', kind: 'npcs', entity: { id: 'ayou', name: '阿柚', title: '主播室友', public: '在隔壁直播', kp: '嘴硬心软', location: 'start', known: true } },
    { op: 'upsert', kind: 'vars', entity: { id: 'snack_delivered', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false, context: true } },
    { op: 'upsert', kind: 'assets', entity: { id: 'room-bg', name: '客厅', file: 'room-bg.png', mime: 'image/png', hash } },
    { op: 'upsert', kind: 'actions', entity: { id: 'place-snack', name: '放下夜宵', once: true, effects: [{ do: 'set', var: 'snack_delivered', value: true }, { do: 'event', text: '你把夜宵放在了客厅桌上' }] } },
    { op: 'upsert', kind: 'pages', entity: { id: 'dm', name: '私信', kind: 'chat', npc: 'ayou', start: true, html: '' } },
    { op: 'upsert', kind: 'pages', entity: { id: 'living-room', name: '客厅', kind: 'scene', html: ROOM } },
    { op: 'upsert', kind: 'lore', entity: { id: 'pk', title: '直播 PK', keys: ['PK'], scan: 'input', when: [{ var: 'place-snack', op: '=', value: true }], content: '阿柚今晚和隔壁主播 PK，输了要吃芥末。' } },
  ]
  const v = await req('POST', `/works/${w}/edit`, { base: 1, changes, message: '初始版' })
  expect(v.status).toBe(200)
  return { w, version: v.json.version as number }
}

describe('页面与动作', () => {
  it('私信 → 客厅动作（引擎执行）→ 回到私信：提示出现，下一轮上下文带上事件和命中的世界书', async () => {
    const { w, version } = await makeWork()
    const save = (await req('POST', `/works/${w}/saves`, { version, investigators: ['investigator'] })).json.id
    let p = (await req('GET', `/play/${save}`)).json
    expect(p.stage.page).toBe('dm')
    expect(p.stage.pages.map((x: any) => x.id)).toEqual(['dm', 'living-room'])
    expect(p.stage.assets['room-bg']).toMatch(/^\/api\/blobs\//)

    // 一轮私信：世界书条件还不满足（没放夜宵），提到 PK 也不注入
    await req('POST', `/play/${save}/turn`, { input: '今晚 PK 吗？' })
    let ctx = (await req('GET', `/play/${save}/kp`)).json.turns.at(-1).context
    expect(ctx.page).toBe('dm')
    expect(ctx.lore.find((x: any) => x.id === 'pk')).toMatchObject({ hit: false, reason: expect.stringContaining('条件不满足') })

    await req('POST', `/play/${save}/goto`, { page: 'living-room' })
    const ok = (await req('POST', `/play/${save}/act`, { action: 'place-snack', element: 'snack-btn' })).json
    expect(ok.ok).toBe(true)
    expect(ok.stage.state.vars.snack_delivered).toBe(true)
    // 只能做一次：第二次被拒绝，状态不变
    const again = (await req('POST', `/play/${save}/act`, { action: 'place-snack' })).json
    expect(again).toMatchObject({ ok: false, reason: expect.stringContaining('已经做过') })
    // 不存在的动作（页面脚本里写成变量、静态检查不到的）：运行时拒绝
    expect((await req('POST', `/play/${save}/act`, { action: 'serve-snack' })).json).toMatchObject({ ok: false, reason: expect.stringContaining('没有动作') })

    p = (await req('POST', `/play/${save}/goto`, { page: 'dm' })).json
    expect(p.stage.pages[0].notices.map((n: any) => n.text)).toEqual(['你把夜宵放在了客厅桌上'])

    // 下一轮：命中关键词的输入
    await req('POST', `/play/${save}/turn`, { input: '你看到夜宵了吗？今晚 PK 加油' })
    const sent = kp.seen.at(-1)!
    expect(sent).toContain('上次对话之后发生的事')
    expect(sent).toContain('你把夜宵放在了客厅桌上')
    expect(sent).toContain('夜宵已放下 true')
    expect(sent).toContain('输了要吃芥末')
    const kpv = (await req('GET', `/play/${save}/kp`)).json
    ctx = kpv.turns.at(-1).context
    expect(ctx.events.map((e: any) => e.text)).toEqual(['你把夜宵放在了客厅桌上'])
    expect(ctx.lore.find((x: any) => x.id === 'pk')).toMatchObject({ hit: true, reason: expect.stringContaining('「PK」') })
    expect(kpv.actions.map((a: any) => [a.action, a.ok])).toEqual([['place-snack', true], ['place-snack', false], ['serve-snack', false]])

    // 再下一轮：事件已经交代过，不再重复；没提到 PK 就不注入
    await req('POST', `/play/${save}/turn`, { input: '晚安' })
    expect(kp.seen.at(-1)).not.toContain('上次对话之后发生的事')
    ctx = (await req('GET', `/play/${save}/kp`)).json.turns.at(-1).context
    expect(ctx.lore.find((x: any) => x.id === 'pk')).toMatchObject({ hit: false, reason: expect.stringContaining('没有触发词') })
  })

  it('导出的 zip 带上素材图片，导入回来还原', async () => {
    const { w } = await makeWork()
    const zip = await app.request(`/api/works/${w}/export.zip`)
    const imp = await app.request('/api/works/import', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: await zip.arrayBuffer() })
    expect(imp.status).toBe(200)
    const id = ((await imp.json()) as any).id
    const doc = (await req('GET', `/works/${id}/versions/1`)).json.doc
    expect(doc.pages.find((p: any) => p.id === 'living-room').html).toBe(ROOM)
  })
})

describe('Agent 提案：校验失败、草稿已变', () => {
  it('引用不存在的动作：提案被拒绝，作者能看到原因；草稿不变', async () => {
    const { w } = await makeWork()
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    agent.turns.push(
      { text: '', toolCalls: [{ id: 'c1', name: 'propose_changes', input: { summary: '桌面上的按钮', changes: [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: 'data-action="place-snack"', new_text: 'data-action="serve-snack"' }] } }] },
      { text: '改用已有的动作。', toolCalls: [] },
    )
    const r = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '把放下夜宵改成桌面上的按钮' })).json
    const cs = r.changesets.at(-1)
    expect(cs).toMatchObject({ status: 'rejected', error: expect.stringContaining('不存在的动作「serve-snack」') })
    expect(r.doc.pages.find((p: any) => p.id === 'living-room').html).toBe(ROOM)
  })

  it('提案待审时作者手改了同一段：接受返回 409「草稿已经变了」，草稿不动；重新提出后可以接受', async () => {
    const { w } = await makeWork()
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const hotspot = '<div data-el="desk" class="hot" data-action="place-snack" style="left:40%;top:62%;width:30%;height:12%"></div>'
    const edit = { op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: '<button data-el="snack-btn" data-action="place-snack">放下夜宵</button>', new_text: hotspot }
    agent.turns.push({ text: '', toolCalls: [{ id: 'c1', name: 'propose_changes', input: { summary: '底部按钮换成桌面上的按钮', changes: [edit] } }] }, { text: '好了。', toolCalls: [] })
    let r = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '把放下夜宵从底部移到桌面上' })).json
    const cs = r.changesets.at(-1)
    expect(cs.status).toBe('pending')
    expect(cs.drift).toEqual([])
    // 作者在提案待审时手改了这个页面
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: '放下夜宵</button>', new_text: '放下宵夜</button>' }] })
    r = (await req('GET', `/sessions/${sid}`)).json
    expect(r.changesets.at(-1).drift[0]).toMatchObject({ id: 'living-room', field: 'html', how: 'changed' })
    const d = await req('POST', `/changesets/${cs.id}/decide`, { accept: [0], session: sid })
    expect(d.status).toBe(409)
    expect(d.json.error).toContain('草稿已经变了')
    expect(d.json.detail.code).toBe('stale')
    const now = (await req('GET', `/sessions/${sid}`)).json.doc.pages.find((p: any) => p.id === 'living-room').html
    expect(now).toContain('放下宵夜')
    // 恢复：基于当前草稿重新提出
    agent.turns.push({ text: '', toolCalls: [{ id: 'c2', name: 'propose_changes', input: { summary: '底部按钮换成桌面上的按钮（基于当前草稿）', changes: [{ ...edit, old_text: '<button data-el="snack-btn" data-action="place-snack">放下宵夜</button>' }] } }] }, { text: '好了。', toolCalls: [] })
    r = (await req('POST', `/sessions/${sid}/chat`, { text: '草稿已经变了，请基于当前草稿重新提出', thread: r.messages.at(-1)?.thread_id ?? undefined })).json
    const cs2 = r.changesets.at(-1)
    expect((await req('POST', `/changesets/${cs2.id}/decide`, { accept: [0], session: sid })).status).toBe(200)
    const html = (await req('GET', `/sessions/${sid}`)).json.doc.pages.find((p: any) => p.id === 'living-room').html
    expect(html).toContain('data-el="desk"')
    expect(html).toContain('data-action="place-snack"')
  })

  it('局部替换的提案：作者改的是同一页的别处，原文还在，照样能接受', async () => {
    const { w } = await makeWork()
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const edit = { op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: '<button data-el="snack-btn" data-action="place-snack">放下夜宵</button>', new_text: '<div data-el="desk" data-action="place-snack"></div>' }
    agent.turns.push({ text: '', toolCalls: [{ id: 'c1', name: 'propose_changes', input: { summary: '按钮', changes: [edit] } }] }, { text: '好了。', toolCalls: [] })
    const cs = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '改成按钮' })).json.changesets.at(-1)
    // 作者改的是返回链接，和提案要替换的那段不重叠
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: '回私信</a>', new_text: '← 回私信</a>' }] })
    expect((await req('GET', `/sessions/${sid}`)).json.changesets.at(-1).drift).toEqual([])
    expect((await req('POST', `/changesets/${cs.id}/decide`, { accept: [0], session: sid })).status).toBe(200)
    const html = (await req('GET', `/sessions/${sid}`)).json.doc.pages.find((p: any) => p.id === 'living-room').html
    expect(html).toContain('data-el="desk"')
    expect(html).toContain('← 回私信')
  })
})

describe('试题作品的版本链种子', () => {
  it('空数据库第一次启动：导入 v1–v24 和背景图，每一版都能开局', async () => {
    const fresh = openDb(':memory:')
    const a = createApp({ db: fresh, kpModel: kp, assistantModel: agent })
    const get = async (p: string) => (await (await a.request(`/api${p}`)).json()) as any
    const w = (await get('/works')).find((x: any) => x.title === '我的合租室友是主播')
    expect(w.head).toBe(24)
    expect(w.cover).toMatch(/^\/api\/blobs\//)
    const info = await get(`/works/${w.id}`)
    expect(info.versions.map((v: any) => v.version)).toEqual([24, 23, 22, 21, 20, 19, 18, 17, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1])
    for (const version of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]) {
      const doc = (await get(`/works/${w.id}/versions/${version}`)).doc
      const r = await a.request(`/api/works/${w.id}/saves`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version, investigators: [doc.investigators[0].id] }) })
      const save = ((await r.json()) as any).id
      const p = await get(`/play/${save}`)
      expect(p.stage.page).toBe('dm')
      expect(p.stage.pages.length).toBe(version === 1 ? 1 : version < 5 ? 2 : version < 7 ? 4 : version < 10 ? 5 : version < 12 ? 9 : version < 15 ? 10 : version < 16 ? 12 : 13)
      expect(p.stage.state.time).toBe('22:30')
      for (const url of Object.values(p.stage.assets) as string[]) {
        const img = await a.request(url)
        expect(img.status).toBe(200)
        expect(img.headers.get('content-type')).toMatch(/^image\/(jpeg|png)$/)
      }
    }
    const v4 = (await get(`/works/${w.id}/versions/4`)).doc
    expect(v4.lore.find((l: any) => l.id === 'ayou-snack-taste')).toMatchObject({ when: [{ var: 'snack_placed', value: true }], scan: 'input' })
    expect(v4.pages.find((p: any) => p.id === 'living-room').html).toContain('data-action=\'put-snack\'')
    const v6 = (await get(`/works/${w.id}/versions/6`)).doc
    expect(v6.triggers.map((t: any) => t.id)).toEqual(expect.arrayContaining(['wang-complaint', 'nudge-snack', 'stream-end-invite', 'goodnight', 'end-together']))
    expect(v6.pages.find((p: any) => p.id === 'wang-chat')).toMatchObject({ kind: 'chat', npc: 'wang', minutes: 10 })
    // v8 起手机是拿在手里的东西（v9 是最新的）。两个对话页是同一个聊天软件，对话页里不再有「去客厅」
    const v8 = (await get(`/works/${w.id}/versions/9`)).doc
    const html = (id: string) => v8.pages.find((p: any) => p.id === id).html as string
    expect(html('dm')).toBe(html('wang-chat'))
    expect(html('dm')).not.toContain('living-room"')
    expect(html('living-room')).toContain("data-goto='phone'")
    expect(v8.vars.find((v: any) => v.id === 'here')).toMatchObject({ type: 'text', initial: 'living-room' })
    // v10 起：共用部分是片段；夜宵和电视是从客厅图生成的图层，按状态显示
    const v11 = (await get(`/works/${w.id}/versions/11`)).doc
    expect(v11.pages.filter((p: any) => p.kind === 'part').map((p: any) => p.id).sort()).toEqual(['chat-app', 'contacts', 'phone-button', 'phone-shell'])
    expect(v11.pages.find((p: any) => p.id === 'dm').html).toContain('<studio-part name="chat-app">')
    expect(v11.assets.find((a: any) => a.id === 'living-room-snack').layer).toMatchObject({ of: 'living-room-bg' })
    const room = v11.pages.find((p: any) => p.id === 'living-room').html as string
    expect(room).toContain('data-show-if="put-snack"')
    expect(room).toContain('data-show-if="tv_on"')
    // v12：编辑器里加的厨房（地点 + 场景页 + 做饭）；v13：世界书只留带条件的「夜宵口味」，另外两条并进角色卡和地点卡
    const v12 = (await get(`/works/${w.id}/versions/12`)).doc
    expect(v12.locations.map((l: any) => l.id).sort()).toEqual(['flat', 'kitchen'])
    expect(v12.pages.find((p: any) => p.id === 'kitchen-scene').html).toContain('data-action="cook"')
    const v13 = (await get(`/works/${w.id}/versions/13`)).doc
    expect(v13.lore.map((l: any) => l.id)).toEqual(['ayou-snack-taste'])
    expect(v13.lore[0]).toMatchObject({ when: [{ var: 'snack_placed', value: true }], scan: 'input' })
    expect(v13.npcs.find((n: any) => n.id === 'ayou').public).toContain('柚子皮')
    expect(v13.locations.find((l: any) => l.id === 'flat').public).toContain('合租约定')
    // v14：场景页属于地点；不再用变量 here 记场景
    const v14 = (await get(`/works/${w.id}/versions/14`)).doc
    expect(v14.pages.find((p: any) => p.id === 'living-room').place).toBe('flat')
    expect(v14.pages.find((p: any) => p.id === 'kitchen-scene').place).toBe('kitchen')
    expect(v14.vars.find((v: any) => v.id === 'here')).toBeUndefined()
    expect(v14.pages.find((p: any) => p.id === 'phone-shell').html).toContain('studio.state.scene')
    // 试玩 v14：走到厨房 → 拿出手机 → 收起，回到厨房
    const post = async (p: string, body: unknown) => (await (await a.request(`/api${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as any
    const sid = (await post(`/works/${w.id}/saves`, { version: 14, investigators: [v14.investigators[0].id] })).id
    expect((await post(`/play/${sid}/goto`, { page: 'living-room' })).stage.state.scene).toBe('living-room')
    let st = await post(`/play/${sid}/goto`, { page: 'kitchen-scene' })
    expect(st.stage.page).toBe('kitchen-scene')
    expect(st.view.players[0].scene.id).toBe('kitchen')
    st = await post(`/play/${sid}/goto`, { page: 'phone' })
    expect(st.stage).toMatchObject({ page: 'phone', state: { scene: 'kitchen-scene' } })
    st = await post(`/play/${sid}/goto`, { page: st.stage.state.scene })
    expect(st.stage.page).toBe('kitchen-scene')
    // v16–v19 是作者在编辑器里改的（我的房间、做饭出现热面）；v20：三个图层按范围重新生成，只占东西本身那一小块，页面里原样按位置叠上
    const v20 = (await get(`/works/${w.id}/versions/20`)).doc
    for (const id of ['living-room-tv-on', 'living-room-snack', 'kitchen-noodles']) {
      const l = v20.assets.find((x: any) => x.id === id).layer
      expect(l.width).toBeLessThan(40)
      const page = v20.pages.find((p: any) => p.html.includes(`asset:${id}`)).html as string
      expect(page).toContain(`left:${l.left}%;top:${l.top}%;width:${l.width}%`)
    }
    const kitchen = v20.pages.find((p: any) => p.id === 'kitchen-scene').html as string
    expect(kitchen).toContain('.bg > img.base {')
    expect(kitchen).not.toMatch(/\.bg > img \{|class="bowl"/)
    // v21：当面说话的对话框里有阿柚立绘（三种表情，看 ayou_mood）；坐下后不直接结局，先当面聊，起身回房或主持人收尾才结束
    const v21 = (await get(`/works/${w.id}/versions/21`)).doc as WorldDoc
    expect(v21.assets.filter((x) => x.id.startsWith('ayou-')).map((x) => x.id).sort()).toEqual(['ayou-laugh', 'ayou-normal', 'ayou-shy'])
    const talk = v21.pages.find((p) => p.id === 'talk')!.html
    for (const m of ['normal', 'laugh', 'shy']) expect(talk).toContain(`src="asset:ayou-${m}" data-mood="${m}"`)
    expect(v21.vars.find((v) => v.id === 'ayou_mood')).toMatchObject({ type: 'text', initial: 'normal', kpEditable: true })
    let g = initialState(v21, [v21.investigators[0].id], 1)
    g.vars.invited = true
    g = performAction(v21, g, 'sit-table', 'living-room').state
    expect(g.outbox?.map((o) => o.page)).toEqual(['living-room'])
    runTriggers(v21, g)
    expect(g.ended).toBeNull()
    g = performAction(v21, g, 'finish-dinner', 'living-room').state
    runTriggers(v21, g)
    expect(g.ended).toMatchObject({ title: '一起吃夜宵' })
    // v22：「吃完了，回房睡」只能玩家自己点，主持人收尾用 end_game 写自己的结尾
    const v22 = (await get(`/works/${w.id}/versions/22`)).doc as WorldDoc
    let h = initialState(v22, [v22.investigators[0].id], 1)
    h.vars.invited = true
    h = performAction(v22, h, 'sit-table', 'living-room').state
    expect(() => performAction(v22, h, 'finish-dinner', 'living-room', { kind: 'host' })).toThrow('只能玩家自己在画面上点')
    expect(performAction(v22, h, 'finish-dinner', 'living-room').state.done).toContain('finish-dinner')
    // v23：立绘不再叠名字（对话里已有）；shy 只在递卡那一轮
    const v23 = (await get(`/works/${w.id}/versions/23`)).doc as WorldDoc
    expect(v23.pages.find((p) => p.id === 'talk')!.html).not.toContain('face-name')
    expect(v23.vars.find((v) => v.id === 'ayou_mood')!.description).toContain('接过卡之后的下一轮')
  })
})
