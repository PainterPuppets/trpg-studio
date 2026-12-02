import { describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

function setup() {
  const db = openDb(':memory:')
  const app = createApp({ db, mock: true })
  const req = async (method: string, url: string, body?: unknown) => {
    const res = await app.request(url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: res.status, json: (await res.json()) as any }
  }
  return { db, req }
}

describe('API：完整演示流程（mock）', () => {
  it('种子 → AI 提案 → diff → 接受 → 新版本 → 从新版本试玩走到新节点 → 重放一致', async () => {
    const { req } = setup()
    const works = (await req('GET', '/api/works')).json
    expect(works).toHaveLength(1)
    const wid = works[0].id

    const chat = await req('POST', `/api/works/${wid}/chat`, { message: '加一个分支：调查员可以贿赂灯塔看守拿到钥匙' })
    expect(chat.status).toBe(200)
    expect(chat.json.proposals).toHaveLength(1)
    // 提案还没接受：作品仍是版本 1
    expect((await req('GET', `/api/works/${wid}`)).json.version).toBe(1)

    const [p] = (await req('GET', `/api/works/${wid}/proposals`)).json
    expect(p.status).toBe('pending')
    expect(p.evaluation.diff.some((d: any) => d.id === 'warden' && d.change === 'added')).toBe(true)
    expect(p.evaluation.introduced).toEqual([])

    const acc = await req('POST', `/api/proposals/${p.id}/accept`)
    expect(acc.json.version).toBe(2)
    const v2 = (await req('GET', `/api/works/${wid}/versions/2`)).json
    expect(v2.author).toBe('ai')
    expect(v2.diff.length).toBeGreaterThan(0)
    // 旧版本原样保留
    expect((await req('GET', `/api/works/${wid}/versions/1`)).json.doc.nodes.some((n: any) => n.id === 'warden')).toBe(false)

    const save = (await req('POST', `/api/works/${wid}/saves`, { version: 2, seed: 'demo' })).json
    expect(save.view.destinations.map((d: any) => d.id)).toContain('warden')
    const t1 = (await req('POST', `/api/saves/${save.id}/turn`, { text: '去港口酒馆找灯塔看守老乔' })).json
    expect(t1.view.scene.id).toBe('warden')
    const t2 = (await req('POST', `/api/saves/${save.id}/turn`, { text: '我贿赂他，把钱塞给他' })).json
    expect(t2.view.clues.map((c: any) => c.id)).toContain('warden-key')
    const t3 = (await req('POST', `/api/saves/${save.id}/turn`, { text: '用钥匙进灯塔' })).json
    expect(t3.view.scene.id).toBe('lighthouse')

    expect((await req('GET', `/api/saves/${save.id}/replay`)).json).toEqual({ identical: true, turns: 3 })
    // 版本 1 的存档里没有新节点
    const old = (await req('POST', `/api/works/${wid}/saves`, { version: 1, seed: 'demo' })).json
    expect(old.view.destinations.map((d: any) => d.id)).not.toContain('warden')
  })

  it('玩家视图不泄露 GM 文本和未获得的线索', async () => {
    const { req } = setup()
    const wid = (await req('GET', '/api/works')).json[0].id
    const save = (await req('POST', `/api/works/${wid}/saves`, { seed: 'x' })).json
    const raw = JSON.stringify(save)
    expect(raw).not.toContain('市长汉德森是深海教团的首领')
    expect(raw).not.toContain('港口的船票') // 需要检定的线索，还没拿到
    expect(raw).not.toContain('gm_text')
  })

  it('回合事件也经过玩家投影：被拒绝命令的原因、检定对应的线索都不外泄', async () => {
    const db = openDb(':memory:')
    const app = createApp({ db, mock: true })
    const wid = db.listWorks()[0].id
    const created = await app.request(`/api/works/${wid}/saves`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ seed: 'leak' }) })
    const sid = ((await created.json()) as any).id
    // mock KP 会把「侦查」检定绑到需要检定的线索「港口的船票」上；再尝试直接跳到终局（被拒绝）
    const t1 = await app.request(`/api/saves/${sid}/turn`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: '我用侦查检查信封' }) })
    const body1 = (await t1.json()) as any
    const rolls = body1.events.filter((e: any) => e.type === 'roll')
    expect(rolls).toHaveLength(1)
    expect(rolls[0].clue).toBeNull()
    // 直接构造一个越权回合写入存档，再读回玩家视图
    const save = db.getSave(sid)!
    const { compileSnapshot, step } = await import('@trpg/runtime')
    const snap = compileSnapshot(db.getVersion(wid, 1)!.doc, wid, 1)
    const r = step(snap, save.state, { player: 'x', commands: [{ tool: 'move_to_node', node: 'lighthouse' }, { tool: 'grant_clue', clue: 'cult-boat' }] })
    db.appendTurn(sid, { player: 'x' }, r.events, r.state)
    const raw2 = await (await app.request(`/api/saves/${sid}`)).text()
    expect(raw2).toContain('"type":"rejected"')
    expect(raw2).not.toContain('还不知道怎么去「灯塔」')
    expect(raw2).not.toContain('教团的船')
    expect(raw2).not.toContain('cult-boat')
  })
})

describe('API：版本与乐观锁', () => {
  it('基于过期版本的提交被拒绝（409），提案在 head 变化后接受会变成 stale', async () => {
    const { req } = setup()
    const wid = (await req('GET', '/api/works')).json[0].id
    await req('POST', `/api/works/${wid}/chat`, { message: '贿赂灯塔看守' })
    const [p] = (await req('GET', `/api/works/${wid}/proposals`)).json

    const edit = await req('POST', `/api/works/${wid}/ops`, { baseVersion: 1, ops: [{ op: 'editNode', id: 'library', patch: { title: '雾港镇图书馆' } }] })
    expect(edit.json.version).toBe(2)
    const again = await req('POST', `/api/works/${wid}/ops`, { baseVersion: 1, ops: [{ op: 'editNode', id: 'library', patch: { title: 'x' } }] })
    expect(again.status).toBe(409)
    expect(again.json.headVersion).toBe(2)

    const acc = await req('POST', `/api/proposals/${p.id}/accept`)
    expect(acc.status).toBe(409)
    expect((await req('GET', `/api/works/${wid}/proposals`)).json[0].status).toBe('stale')
    // 让 AI 基于新版本重提
    const re = await req('POST', `/api/works/${wid}/chat`, { message: '贿赂灯塔看守' })
    expect(re.json.proposals).toHaveLength(1)
    expect((await req('POST', `/api/proposals/${re.json.proposals[0]}/accept`)).json.version).toBe(3)
  })

  it('非法的手动编辑返回 422 和诊断', async () => {
    const { req } = setup()
    const wid = (await req('GET', '/api/works')).json[0].id
    const r = await req('POST', `/api/works/${wid}/ops`, { baseVersion: 1, ops: [{ op: 'link', clue: 'keeper-will', rel: 'leads', target: 'nowhere' }] })
    expect(r.status).toBe(422)
    expect(r.json.evaluation.blocking[0].code).toBe('broken-link')
  })

  it('数据库层面禁止修改旧版本', () => {
    const { db } = setup()
    expect(() => db.raw.exec("UPDATE versions SET message = 'hack'")).toThrow(/immutable/)
    expect(() => db.raw.exec('DELETE FROM versions')).toThrow(/immutable/)
  })
})
