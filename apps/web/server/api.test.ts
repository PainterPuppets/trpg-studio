import { type AgentMessage, type ChatModel, dispatch, type ModelTurn } from '@trpg/agents'
import { ScriptedAssistant, ScriptedKp, scriptedSuggest } from '@trpg/agents/testing'
import { DEMO_SEED as seed } from '@trpg/schema/seed'
import { beforeAll, describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

// 脚本假模型：只在测试里注入（产品不注入，没配模型就是「未连接」）
const scripted = { kpModel: (doc: any) => (get: any, pl: any) => new ScriptedKp(doc, get, pl), assistantModel: (doc: any) => new ScriptedAssistant(doc), suggest: async (i: any) => scriptedSuggest(i) }
const db = openDb(':memory:')
const app = createApp({ noRoommate: true, db, ...scripted })
/** 1×1 的 PNG */
const PNG = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0))
const req = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json()) as any }
}

/** 读完一个 UI 消息流，返回所有分片 */
async function chunks(r: Response): Promise<any[]> {
  const text = await r.text()
  return text
    .split('\n')
    .filter((l) => l.startsWith('data: ') && l !== 'data: [DONE]')
    .map((l) => JSON.parse(l.slice(6)))
}
const chat = (id: string, body: unknown, a = app) => a.request(`/api/play/${id}/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

let work: string
beforeAll(async () => {
  work = (await req('GET', '/works')).json[0].id
})

describe('附件：上传文档，Agent 按文档提案', () => {
  const upload = async (sid: string, name: string, body: BlobPart, type = 'text/markdown') => {
    const fd = new FormData()
    fd.append('file', new File([body], name, { type }))
    const r = await app.request(`/api/sessions/${sid}/attachments`, { method: 'POST', body: fd })
    return { status: r.status, json: (await r.json()) as any }
  }
  it('上传 Markdown → 提取文字；发消息带附件 → Agent 读附件后提案；消息上记着附件', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const up = await upload(sid, '河神传说.md', '# 河神传说\n\n镇上老人说，河里住着一位收灯的河神。每年七月十五，渡口要放三百盏河灯。')
    expect(up.status).toBe(200)
    expect(up.json).toMatchObject({ name: '河神传说.md', kind: 'md', chars: expect.any(Number) })
    const r = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '按这份文档补充设定', attachments: [up.json.id] })).json
    expect(r.messages[0].attachments).toEqual([expect.objectContaining({ id: up.json.id, name: '河神传说.md' })])
    const cs = r.changesets.at(-1)
    expect(cs.summary).toContain('河神传说')
    expect(JSON.stringify(cs.changes)).toContain('七月十五')
  })
  it('图片收原件；损坏的图片、不支持的格式给出可读的错误；别的剧本的附件不能用', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const bad = await upload(sid, '图.png', new Uint8Array([137, 80, 78, 71]), 'image/png')
    expect(bad.status).toBe(422)
    expect(bad.json.error).toContain('已损坏')
    const img = await upload(sid, '地图.png', PNG, 'image/png')
    expect(img.json).toMatchObject({ kind: 'image', mediaType: 'image/png' })
    const raw = await app.request(`/api/attachments/${img.json.id}/raw`)
    expect(raw.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await raw.arrayBuffer())).toEqual(PNG)
    expect((await upload(sid, '旧.doc', 'x', 'application/msword')).json.error).toContain('.docx')
    const w2 = (await req('POST', '/works', { starter: 'blank' })).json.id
    const sid2 = (await req('GET', `/works/${w2}/workspace`)).json.id
    const other = (await upload(sid2, 'a.txt', '别的剧本的文档', 'text/plain')).json.id
    expect((await req('POST', `/sessions/${sid}/chat`, { text: '看看', attachments: [other] })).status).toBe(409)
  })
  it('长文字：工具按行号分段读、搜索', async () => {
    const { assistantTools, TEXT_ONLY } = await import('@trpg/agents')
    const lines = [...Array.from({ length: 900 }, (_, i) => `第${i + 1}段：渡口的夜很长。`), '关键线索：铜铃在葛老四身上。']
    const src = { caps: TEXT_ONLY, list: () => [{ id: 'a1', name: '长.txt', kind: 'text' as const, lines: lines.length, pages: 0 }], lines: () => lines, pageTexts: () => [], pdfPages: async () => new Uint8Array(), image: () => { throw new Error() } }
    const tools = assistantTools(() => ({}) as never, () => 'x', src)
    const part = (await tools.read_attachment.run({ id: 'a1' })) as string
    expect(part).toContain('第 1–400 行')
    expect(part).toContain('    1\t第1段')
    expect(part).toContain('接着读 offset=401')
    const tail = (await tools.read_attachment.run({ id: 'a1', offset: 899, limit: 10 })) as string
    expect(tail).toContain('  901\t关键线索')
    expect(tail).toContain('已读到结尾')
    const hits = (await tools.search_attachment.run({ id: 'a1', query: '铜铃' })) as { line: number; text: string }[]
    expect(hits).toEqual([{ line: 901, text: '关键线索：铜铃在葛老四身上。' }])
  })
  it('PDF：能看 PDF 的模型按页拿原件（拆出那几页），只认文字的模型拿那几页的文字；一次最多 20 页', async () => {
    const { PDFDocument } = await import('pdf-lib')
    const pdf = await PDFDocument.create()
    for (let i = 0; i < 25; i++) pdf.addPage([200, 200])
    const bytes = await pdf.save()
    const w = (await req('POST', '/works', { starter: 'blank' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const up = (await upload(sid, '扫描.pdf', bytes as BlobPart, 'application/pdf')).json
    expect(up).toMatchObject({ kind: 'pdf', pages: 25 })
    const { attachmentSource } = await import('./attach')
    const { assistantTools } = await import('@trpg/agents')
    const files = db.attachments(sid)
    const vision = assistantTools(() => ({}) as never, () => 'x', attachmentSource(db, files, { images: true, pdf: true, mediaInToolResults: true }))
    const r = await dispatch(vision, { id: 'c', name: 'read_attachment', input: { id: up.id, pages: '3-5' } })
    expect(r.content).toContain('第 3–5 页的原件')
    expect(r.media?.[0].mediaType).toBe('application/pdf')
    expect((await PDFDocument.load(r.media![0].data)).getPageCount()).toBe(3)
    expect((await dispatch(vision, { id: 'c', name: 'read_attachment', input: { id: up.id, pages: '1-25' } })).content).toContain('一次最多读 20 页')
    const textOnly = assistantTools(() => ({}) as never, () => 'x', attachmentSource(db, files, { images: false, pdf: false, mediaInToolResults: false }))
    const t = await dispatch(textOnly, { id: 'c', name: 'read_attachment', input: { id: up.id, pages: '2' } })
    expect(t.media).toBeUndefined()
    expect(t.content).toContain('【第 2 页】')
  })
  it('附件随消息交给模型：能看图的模型拿到原图，只认文字的模型拿到说明', async () => {
    const { inlineAttachments } = await import('./attach')
    const w = (await req('POST', '/works', { starter: 'blank' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const img = (await upload(sid, '地图.png', PNG, 'image/png')).json
    const vision = await inlineAttachments(db, '看图', [img], true, { images: true, pdf: true, mediaInToolResults: false })
    expect(vision.media?.[0]).toMatchObject({ mediaType: 'image/png', name: '地图.png' })
    expect(vision.text).toContain(`【附件《地图.png》id: ${img.id}，图片】`)
    const blind = await inlineAttachments(db, '看图', [img], true, { images: false, pdf: false, mediaInToolResults: false })
    expect(blind.media).toBeUndefined()
    expect(blind.text).toContain('当前模型看不了图片')
    const older = await inlineAttachments(db, '看图', [img], false, { images: true, pdf: true, mediaInToolResults: false })
    expect(older.media).toBeUndefined()
  })
})

describe('从设定集起草', () => {
  const draft = async (idea: string, files: File[]) => {
    const fd = new FormData()
    fd.append('idea', idea)
    for (const f of files) fd.append('file', f)
    const r = await app.request('/api/works/draft', { method: 'POST', body: fd })
    return { status: r.status, json: (await r.json()) as any }
  }
  it('先读完所有文件：有读不了的整个拒绝并指明文件，不留半成品；都能读才建剧本、挂附件', async () => {
    const n = (await req('GET', '/works')).json.length
    const bad = await draft('', [new File(['# 设定'], '设定.md', { type: 'text/markdown' }), new File([new Uint8Array([1, 2])], '图.png', { type: 'image/png' })])
    expect(bad.status).toBe(422)
    expect(bad.json).toMatchObject({ file: '图.png', error: expect.stringContaining('《图.png》') })
    expect((await req('GET', '/works')).json.length).toBe(n)
    expect((await draft('  ', [])).status).toBe(409)
    const ok = await draft('改成短团', [new File(['# 设定\n\n雾港'], '设定.md', { type: 'text/markdown' }), new File([PNG as BlobPart], '地图.png', { type: 'image/png' })])
    expect(ok.status).toBe(200)
    expect(ok.json.attachments.map((a: any) => a.name)).toEqual(['设定.md', '地图.png'])
    expect((await req('GET', `/works/${ok.json.id}/workspace`)).json.id).toBe(ok.json.sid)
    expect(db.attachments(ok.json.sid)).toHaveLength(2)
    expect((await req('GET', '/works')).json.length).toBe(n + 1)
  })
  it('从输入框起草的剧本不带规则包：没有变量、脚本，读回来也不会被补成 CoC', async () => {
    const ok = await draft('一档恋爱综艺的第一期录制', [])
    const doc = (await req('GET', `/works/${ok.json.id}/versions/1`)).json.doc
    expect(doc.meta.ruleset).toBe('')
    expect(doc.vars).toEqual([])
    expect(doc.scripts).toEqual([])
    expect(doc.investigators[0].values).toEqual({})
  })
})

describe('对话：同一个草稿里的多段 Agent 对话', () => {
  it('不带 thread 发消息会新开对话；带 thread 接着聊；列表、只看一段、改名、删除', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const a = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '（只回答问题，不要提出修改）葛老四是谁？' })).json
    expect(a.thread.title).toBe('葛老四是谁？')
    expect(a.messages).toHaveLength(2)
    const b = (await req('POST', `/sessions/${sid}/chat?thread=new`, { text: '加一个 NPC：药铺的孙婆婆，在青石老街' })).json
    expect(b.thread.id).not.toBe(a.thread.id)
    // 接着第一段聊：历史只有第一段的
    const a2 = (await req('POST', `/sessions/${sid}/chat`, { text: '（只回答问题，不要提出修改）他住哪？', thread: a.thread.id })).json
    expect(a2.messages).toHaveLength(4)
    expect(a2.messages.every((m: any) => m.thread_id === a.thread.id)).toBe(true)
    // 列表：最近用过的在前
    const list = (await req('GET', `/sessions/${sid}/threads`)).json
    expect(list.map((t: any) => t.id)).toEqual([a.thread.id, b.thread.id])
    expect(list[0]).toMatchObject({ count: 4 })
    // 别的接口带 ?thread= 也只返回这一段
    expect((await req('GET', `/sessions/${sid}?thread=${b.thread.id}`)).json.messages).toHaveLength(2)
    expect((await req('GET', `/sessions/${sid}?thread=new`)).json.messages).toEqual([])
    await req('PATCH', `/threads/${a.thread.id}`, { title: '问葛老四' })
    expect((await req('GET', `/sessions/${sid}/threads`)).json[0].title).toBe('问葛老四')
    await req('DELETE', `/threads/${b.thread.id}`)
    expect((await req('GET', `/sessions/${sid}/threads`)).json).toHaveLength(1)
    expect((await req('GET', `/sessions/${sid}?thread=${b.thread.id}`)).status).toBe(404)
  })
})

describe('编辑器的保存流程：工作区 → 保存 → 新版本', () => {
  it('工作区复用同一个会话；保存生成新版本，会话保持打开、对话保留；放弃修改回到已保存版本', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    expect((await req('GET', `/works/${w}/workspace`)).json.id).toBe(sid)
    await req('POST', `/sessions/${sid}/chat`, { text: '让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影' })
    const cs = (await req('GET', `/sessions/${sid}`)).json.changesets[0]
    await req('POST', `/changesets/${cs.id}/decide`, { accept: [0], session: sid })
    // 没保存之前，剧本本身不变
    expect((await req('GET', `/works/${w}`)).json.work.head).toBe(1)
    const saved = await req('POST', `/sessions/${sid}/save`, {})
    expect(saved.json.version).toBe(2)
    expect(saved.json.payload.session.status).toBe('open')
    expect(saved.json.payload.draftDiff).toEqual([])
    expect(saved.json.payload.messages).toHaveLength(2)
    expect((await req('GET', `/works/${w}/versions/2`)).json.doc.npcs.find((n: any) => n.id === 'ge-laosi').kp).toContain('只有把水灾记录拿给他看')
    // 没改动时不能保存
    expect((await req('POST', `/sessions/${sid}/save`, {})).status).toBe(409)
    // 放弃修改
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '临时改动' } }] })
    expect((await req('POST', `/sessions/${sid}/revert`, {})).json.draftDiff).toEqual([])
  })

  it('剧本在别处被改过：不同字段自动合并；同一字段冲突时返回冲突列表，选择后再保存', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '工作区的改动' } }] })
    await req('POST', `/works/${w}/edit`, { base: 1, changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '别处的改动' } }] })
    const r = await req('POST', `/sessions/${sid}/save`, {})
    expect(r.status).toBe(409)
    expect(r.json.detail.conflicts).toHaveLength(1)
    const ok = await req('POST', `/sessions/${sid}/save`, { resolutions: { 'npcs/qian-clerk/public': 'theirs' } })
    expect(ok.json.version).toBe(3)
    expect((await req('GET', `/works/${w}/versions/3`)).json.doc.npcs.find((n: any) => n.id === 'qian-clerk').public).toBe('工作区的改动')
  })
})

describe('会话、提案与合并', () => {
  it('Agent 提案进草稿，接受后才改草稿；主线不变', async () => {
    const sid = (await req('POST', `/works/${work}/sessions`, { title: '船工更难搞' })).json.id
    const r = await req('POST', `/sessions/${sid}/chat`, { text: '让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影' })
    expect(r.json.changesets).toHaveLength(1)
    expect(r.json.messages.at(-1).reads).toContain('ge-laosi')
    expect(r.json.session.dirty).toBe(false)
    const cs = r.json.changesets[0]
    const after = await req('POST', `/changesets/${cs.id}/decide`, { accept: [0], session: sid })
    expect(after.json.session.dirty).toBe(true)
    expect((await req('GET', `/works/${work}`)).json.work.head).toBe(1)
  })

  it('自动模式：提出即写进草稿，可以撤回；撤回只恢复它改到的字段，之后别的修改保留', async () => {
    const sid = (await req('POST', `/works/${work}/sessions`, { title: '自动' })).json.id
    const r = await req('POST', `/sessions/${sid}/chat`, { text: '让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影', auto: true })
    const cs = r.json.changesets[0]
    expect(cs).toMatchObject({ status: 'accepted', auto: true, undoable: true })
    expect(r.json.doc.npcs.find((n: any) => n.id === 'ge-laosi').kp).toContain('只有把水灾记录拿给他看')
    // 工具结果告诉模型已经写进草稿
    expect(JSON.stringify(r.json.messages.at(-1))).not.toContain('等作者审阅')
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'patch', kind: 'npcs', id: 'ge-laosi', fields: { title: '老船工' } }] })
    const u = await req('POST', `/changesets/${cs.id}/undo`, { session: sid })
    const ge = u.json.doc.npcs.find((n: any) => n.id === 'ge-laosi')
    expect(ge.kp).not.toContain('只有把水灾记录拿给他看')
    expect(ge.title).toBe('老船工')
    expect(u.json.changesets[0]).toMatchObject({ undone: true, undoable: false })
    expect((await req('POST', `/changesets/${cs.id}/undo`, { session: sid })).status).toBe(409)
  })

  it('主线前进后合并：不同字段自动合并，同字段冲突可选', async () => {
    const sid = (await req('POST', `/works/${work}/sessions`, { title: '图书馆' })).json.id
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'patch', kind: 'locations', id: 'town-office', fields: { public: '草稿：图书馆' } }] })
    const head = (await req('GET', `/works/${work}`)).json.work.head
    await req('POST', `/works/${work}/edit`, { base: head, changes: [{ op: 'patch', kind: 'locations', id: 'town-office', fields: { public: '主线：图书馆' } }] })
    // 旧 base 再改主线 → 409
    expect((await req('POST', `/works/${work}/edit`, { base: head, changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { kp: 'x' } }] })).status).toBe(409)
    const s = (await req('GET', `/sessions/${sid}`)).json
    expect(s.session.behind).toBe(1)
    const pv = (await req('POST', `/sessions/${sid}/merge-preview`, {})).json
    expect(pv.conflicts).toHaveLength(1)
    const key = `locations/town-office/public`
    const m = await req('POST', `/sessions/${sid}/merge`, { resolutions: { [key]: 'theirs' } })
    const doc = (await req('GET', `/works/${work}/versions/${m.json.version}`)).json.doc
    expect(doc.locations.find((l: any) => l.id === 'town-office').public).toBe('草稿：图书馆')
  })

  it('更新草稿：把主线新改动合进草稿（反方向三路合并）', async () => {
    const sid = (await req('POST', `/works/${work}/sessions`, { title: '更新' })).json.id
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '草稿改的外貌', kp: '草稿改的 KP' } }] })
    const head = (await req('GET', `/works/${work}`)).json.work.head
    await req('POST', `/works/${work}/edit`, { base: head, changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { title: '主线改的身份', kp: '主线改的 KP' } }] })
    const pv = (await req('POST', `/sessions/${sid}/merge-preview`, { mode: 'rebase' })).json
    expect(pv.conflicts.map((c: any) => [c.field, c.ours, c.theirs])).toEqual([['kp', '草稿改的 KP', '主线改的 KP']])
    const after = (await req('POST', `/sessions/${sid}/rebase`, { resolutions: { 'npcs/qian-clerk/kp': 'theirs' } })).json
    expect(after.session.behind).toBe(0)
    const l = after.doc.npcs.find((n: any) => n.id === 'qian-clerk')
    expect([l.public, l.title, l.kp]).toEqual(['草稿改的外貌', '主线改的身份', '主线改的 KP'])
    // 更新后可以干净地合并
    expect((await req('POST', `/sessions/${sid}/merge-preview`, {})).json.conflicts).toEqual([])
  })

  it('还原生成新版本而不是删历史', async () => {
    const before = (await req('GET', `/works/${work}`)).json.versions.length
    const v = (await req('POST', `/works/${work}/restore`, { version: 1 })).json.version
    const w = (await req('GET', `/works/${work}`)).json
    expect(w.versions.length).toBe(before + 1)
    expect((await req('GET', `/works/${work}/versions/${v}`)).json.doc).toEqual(seed)
  })
})

describe('一局几名角色', () => {
  it('剧本写了 party 才能多选；不写只能选 1 名；超过上限拒绝', async () => {
    expect(seed.meta.party).toBe(2)
    expect((await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan', 'tpl-talker', 'tpl-investigator'] })).status).toBe(409)
    const files = (await req('GET', `/works/${work}/files`)).json.files as Record<string, string>
    expect(files['module.md']).toMatch(/^party: 2$/m)
    const solo = (await req('POST', '/works', { starter: 'blank' })).json.id
    const doc = (await req('GET', `/works/${solo}/versions/1`)).json.doc
    expect(doc.meta.party).toBeUndefined()
    const two = await req('POST', `/works/${solo}/saves`, { investigators: [doc.investigators[0].id, 'tpl-talker'] })
    expect(two.status).toBe(409)
    expect(two.json.error).toContain('只能选 1 名')
    expect((await req('POST', `/works/${solo}/saves`, { investigators: [doc.investigators[0].id] })).status).toBe(200)
  })
})

describe('封面', () => {
  it('示例模组带封面：列表给出图片地址，图片能取到；module.md 的 cover 读写一致；指向不存在的素材报错', async () => {
    const row = (await req('GET', '/works')).json.find((w: any) => w.id === work)
    expect(seed.meta.cover).toBe('cover')
    expect(row.cover).toMatch(/^\/api\/blobs\/[a-f0-9]{32}$/)
    expect(row.subtitle).toBe(seed.meta.subtitle)
    const img = await app.request(row.cover)
    expect(img.status).toBe(200)
    expect(img.headers.get('content-type')).toBe('image/jpeg')
    const files = (await req('GET', `/works/${work}/files`)).json.files as Record<string, string>
    expect(files['module.md']).toMatch(/^cover: cover$/m)
    const sid = (await req('POST', `/works/${work}/sessions`)).json.id
    const bad = await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'meta', fields: { cover: 'nope' } }] })
    expect(JSON.stringify(bad.json)).toContain('封面用的素材「nope」不存在')
    const off = await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'meta', fields: { cover: null } }] })
    expect(off.json.doc.meta.cover).toBeUndefined()
  })
})

describe('试玩', () => {
  it('玩家接口不含 KP 文字与关系表；KP 接口有', async () => {
    const id = (await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan'], seed: 'seed-1' })).json.id
    for (const input of ['出门去青石老街', '去渡口', '和船工聊聊']) expect((await req('POST', `/play/${id}/turn`, { input })).status).toBe(200)
    const play = await req('GET', `/play/${id}`)
    const text = JSON.stringify(play.json)
    for (const n of seed.npcs) expect(text).not.toContain(n.kp.slice(0, 16))
    expect(text).not.toContain('"relation"')
    expect(text).not.toContain('"reason"')
    const kp = (await req('GET', `/play/${id}/kp`)).json
    expect(kp.relations[0]).toMatchObject({ npc: 'ge-laosi', player: 'p1' })
  })
  it('从会话草稿开试玩，存档绑定草稿内容', async () => {
    const sid = (await req('POST', `/works/${work}/sessions`, { title: '开场改写' })).json.id
    await req('POST', `/sessions/${sid}/edit`, { changes: [{ op: 'meta', fields: { opening: '草稿里的开场。' } }] })
    const id = (await req('POST', `/works/${work}/saves`, { session: sid, investigators: ['su-man'] })).json.id
    const play = (await req('GET', `/play/${id}`)).json
    expect(play.turns[0].narration).toBe('草稿里的开场。')
    expect(play.save.label).toContain('未保存的修改')
  })
  it('首页开的局是游玩（play）：列表上能继续最近一局；编辑器的试玩和草稿不算；结束了就不再继续', async () => {
    const w = (await req('POST', '/works', { starter: 'demo' })).json.id
    const row = async () => (await req('GET', '/works')).json.find((x: any) => x.id === w)
    expect((await row()).resume).toBeNull()
    // 编辑器里的试玩（默认）不出现在「继续」里；草稿开的局即使要 play 也只能是试玩
    const t = (await req('POST', `/works/${w}/saves`, { investigators: ['su-man'] })).json.id
    expect((await req('GET', `/play/${t}`)).json.save.mode).toBe('test')
    const sid = (await req('GET', `/works/${w}/workspace`)).json.id
    const d = (await req('POST', `/works/${w}/saves`, { session: sid, mode: 'play', investigators: ['su-man'] })).json.id
    expect((await req('GET', `/play/${d}`)).json.save.mode).toBe('test')
    expect((await row()).resume).toBeNull()
    const id = (await req('POST', `/works/${w}/saves`, { version: 1, mode: 'play', investigators: ['su-man'] })).json.id
    expect((await req('GET', `/play/${id}`)).json.save.mode).toBe('play')
    expect((await row()).resume).toMatchObject({ id, version: 1 })
    // 结局之后不再「继续」
    const sv = db.save(id)
    db.setState(id, { ...(sv.state as any), ended: { title: '完', epilogue: '' } })
    expect((await row()).resume).toBeNull()
  })
})

describe('试玩：流式、重新生成、编辑、回退、推荐', () => {
  const fresh = async (seedStr = 'stream-1') => (await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan'], seed: seedStr })).json.id as string

  it('流式回合按协议输出文字和检定卡，结束后回合入库', async () => {
    const id = await fresh()
    await chunks(await chat(id, { input: '出门去青石老街' }))
    await chunks(await chat(id, { input: '去渡口' }))
    const cs = await chunks(await chat(id, { input: '和船工聊聊' }))
    expect(cs[0]).toEqual({ type: 'start', messageId: 'turn-3' })
    expect(cs.some((c) => c.type === 'text-delta')).toBe(true)
    const roll = cs.find((c) => c.type === 'data-roll')
    expect(roll.data).toMatchObject({ type: 'check', skill: '说服' })
    expect(roll.data.reason).toBeUndefined()
    expect(cs.some((c) => c.type === 'data-status' && c.transient)).toBe(true)
    expect(cs.at(-1).type).toBe('finish')
    // 流里不出现关系表、备忘这些 KP 内容
    expect(JSON.stringify(cs)).not.toContain('"relation"')
    const play = (await req('GET', `/play/${id}`)).json
    expect(play.turns).toHaveLength(4)
    expect(play.turns[3].parts.some((p: any) => p.type === 'data-roll')).toBe(true)
    expect(play.turns[2].parts.some((p: any) => p.type === 'data-event' && p.data.type === 'move' && p.data.to === '渡口')).toBe(true)
  })

  it('重新生成：从上一回合的快照重来，骰子不重掷，旧回合归档', async () => {
    const id = await fresh()
    await req('POST', `/play/${id}/turn`, { input: '出门去青石老街' })
    await req('POST', `/play/${id}/turn`, { input: '去渡口' })
    const before = (await req('POST', `/play/${id}/turn`, { input: '和船工聊聊' })).json
    const roll = (t: any) => t.parts.find((p: any) => p.type === 'data-roll').data.roll
    const cs = await chunks(await chat(id, { trigger: 'regenerate-message' }))
    expect(cs[0]).toEqual({ type: 'start', messageId: 'turn-3' })
    const after = (await req('GET', `/play/${id}`)).json
    expect(after.turns).toHaveLength(4)
    expect(after.turns[3].input).toBe('和船工聊聊')
    expect(roll(after.turns[3])).toBe(roll(before.turns[3]))
    // 关系表没有因为重来而记两遍
    expect((await req('GET', `/play/${id}/kp`)).json.relations).toHaveLength(1)
    expect((await req('POST', `/play/${id}/turn`, { regenerate: true })).status).toBe(200)
  })

  it('开场不能重新生成', async () => {
    const id = await fresh()
    expect((await req('POST', `/play/${id}/turn`, { regenerate: true })).status).toBe(409)
  })

  it('编辑叙述只改文字，检定卡和状态不动；后续上下文用改过的文字', async () => {
    const id = await fresh()
    await req('POST', `/play/${id}/turn`, { input: '出门去青石老街' })
    await req('POST', `/play/${id}/turn`, { input: '去渡口' })
    const before = (await req('POST', `/play/${id}/turn`, { input: '和船工聊聊' })).json
    const r = await req('PATCH', `/play/${id}/turns/3`, { narration: '船工瞪了你一眼。' })
    expect(r.status).toBe(200)
    const t = r.json.turns[3]
    expect(t.edited).toBe(true)
    expect(t.narration).toBe('船工瞪了你一眼。')
    expect(t.parts.filter((p: any) => p.type === 'text')).toEqual([{ type: 'text', text: '船工瞪了你一眼。' }])
    expect(t.parts.filter((p: any) => p.type !== 'text')).toEqual(before.turns[3].parts.filter((p: any) => p.type !== 'text'))
    expect(r.json.view).toEqual(before.view)
  })

  it('回到某一回合：状态换成那一回合的快照，之后的回合移走', async () => {
    const id = await fresh()
    await req('POST', `/play/${id}/turn`, { input: '出门去青石老街' })
    await req('POST', `/play/${id}/turn`, { input: '去渡口' })
    const r = await req('POST', `/play/${id}/rewind`, { idx: 1 })
    expect(r.json.turns).toHaveLength(2)
    expect(r.json.view.players[0].scene.id).toBe('old-street')
    // 回退之后可以接着玩
    expect((await req('POST', `/play/${id}/turn`, { input: '去渡口' })).json.turns).toHaveLength(3)
  })

  it('推荐行动只依据玩家视图，同一回合只生成一次', async () => {
    const id = await fresh()
    await req('POST', `/play/${id}/turn`, { input: '去老韩的屋子' })
    const a = (await req('POST', `/play/${id}/suggest`, {})).json.options
    expect(a[0]).toBe('搜查屋子')
    expect((await req('POST', `/play/${id}/suggest`, {})).json.options).toEqual(a)
  })

  it('停止：这一回合作废；进行中再发会被拒绝', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const slow: ChatModel = {
      name: 'slow',
      async next(_s, _h, _t, signal): Promise<ModelTurn> {
        await Promise.race([gate, new Promise((_, rej) => signal?.addEventListener('abort', () => rej(new Error('aborted'))))])
        return { text: '不该被保存', toolCalls: [] }
      },
    }
    const a2 = createApp({ noRoommate: true, db: openDb(':memory:'), kpModel: slow })
    const r2 = async (method: string, path: string, body?: unknown) => {
      const r = await a2.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      return { status: r.status, json: (await r.json()) as any }
    }
    const w = (await r2('GET', '/works')).json[0].id
    const id = (await r2('POST', `/works/${w}/saves`, { investigators: ['lin-zhiyuan'] })).json.id
    const pending = chat(id, { input: '去老韩的屋子' }, a2)
    await new Promise((r) => setTimeout(r, 20))
    expect((await r2('POST', `/play/${id}/turn`, { input: '再来' })).status).toBe(409)
    expect((await r2('GET', `/play/${id}`)).json.running).toBe(true)
    await r2('POST', `/play/${id}/stop`)
    const cs = await chunks(await pending)
    expect(cs.some((c) => c.type === 'abort')).toBe(true)
    release()
    const play = (await r2('GET', `/play/${id}`)).json
    expect(play.turns).toHaveLength(1)
    expect(play.running).toBe(false)
  })
})

describe('创作助手流式', () => {
  it('流式输出工具活动和文字；停止后记一条「已停止」，消息保持一问一答', async () => {
    let step = 0
    const slow: ChatModel = {
      name: 'slow-assistant',
      async next(_s, _h, _t, signal): Promise<ModelTurn> {
        if (step++ === 0) return { text: '先看看船工。', toolCalls: [{ id: 't1', name: 'read_entity', input: { id: 'meta' } }] }
        await new Promise((_, rej) => signal?.addEventListener('abort', () => rej(new Error('aborted'))))
        return { text: '不该被保存', toolCalls: [] }
      },
    }
    const a2 = createApp({ noRoommate: true, db: openDb(':memory:'), assistantModel: slow })
    const call = (method: string, path: string, body?: unknown) => a2.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
    const w = ((await (await call('GET', '/works')).json()) as any)[0].id
    const sid = ((await (await call('POST', `/works/${w}/sessions`, { title: 't' })).json()) as any).id
    const res = await call('POST', `/sessions/${sid}/chat/stream`, { text: '改一下船工' })
    expect(res.headers.get('content-type')).toContain('ndjson')
    const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buf = ''
    const events: any[] = []
    // 读到工具结束后停止
    while (!events.some((e) => e.type === 'tool' && e.phase === 'end')) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const l of lines) if (l.trim()) events.push(JSON.parse(l))
    }
    expect(events.some((e) => e.type === 'text' && e.delta === '先看看船工。')).toBe(true)
    expect(events.find((e) => e.type === 'tool' && e.phase === 'start')).toMatchObject({ name: 'read_entity' })
    // 第一个事件告诉前端这轮落在哪段对话（没传 thread = 新开一段，标题取消息）
    expect(events[0]).toMatchObject({ type: 'thread', thread: { title: '改一下船工' } })
    // 同一段对话进行中再发会被拒绝
    expect((await call('POST', `/sessions/${sid}/chat`, { text: '再来', thread: events[0].thread.id })).status).toBe(409)
    await call('POST', `/sessions/${sid}/stop`)
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buf += value
    }
    for (const l of buf.split('\n')) if (l.trim()) events.push(JSON.parse(l))
    const done = events.find((e) => e.type === 'done')
    expect(done).toBeTruthy()
    const msgs = done.payload.messages
    expect(msgs.map((m: any) => m.role)).toEqual(['user', 'assistant'])
    expect(msgs[1].content).toContain('（已停止）')
    expect(msgs[1].content).not.toContain('不该被保存')
    expect(msgs[1].reads).toEqual(['meta'])
  })
})

describe('编辑 Agent 向作者提问', () => {
  it('ask_author 结束这一轮，问题存在消息上；作者的回答发回去后接着做，模型看得到问题和回答', async () => {
    const seen: AgentMessage[][] = []
    let step = 0
    const model: ChatModel = {
      name: 'asking-assistant',
      async next(_s, h): Promise<ModelTurn> {
        seen.push([...h])
        step++
        if (step === 1) return { text: '', toolCalls: [{ id: 'q1', name: 'ask_author', input: { question: '阳台放在客厅哪一侧？', options: [{ label: '左边', description: '靠窗', recommended: true }, { label: '右边' }] } }] }
        // 提问之后不应该再被调用，直到作者回答
        if (step === 2) return { text: '好，阳台放在左边。', toolCalls: [] }
        return { text: '不该出现', toolCalls: [] }
      },
    }
    const a2 = createApp({ noRoommate: true, db: openDb(':memory:'), assistantModel: model })
    const call = async (method: string, path: string, body?: unknown) => (await a2.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<any>
    const w = (await call('GET', '/works'))[0].id
    const sid = (await call('POST', `/works/${w}/sessions`, { title: 't' })).id
    const p1 = await call('POST', `/sessions/${sid}/chat`, { text: '加个阳台' })
    expect(step).toBe(1)
    const asked = p1.messages.at(-1)
    expect(asked.role).toBe('assistant')
    // 没写正文时正文就是问题；选项带默认值
    expect(asked.content).toBe('阳台放在客厅哪一侧？')
    expect(asked.ask).toEqual({ question: '阳台放在客厅哪一侧？', options: [{ label: '左边', description: '靠窗', recommended: true }, { label: '右边', description: '', recommended: false }] })
    const p2 = await call('POST', `/sessions/${sid}/chat`, { text: '关于「阳台放在客厅哪一侧？」：左边', thread: asked.thread_id })
    expect(p2.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(p2.messages[3]).toMatchObject({ content: '好，阳台放在左边。', ask: null })
    // 第二轮的历史：提问的工具调用和结果、问题本身、作者的回答都在
    const h = seen[1]
    expect(h.some((m) => m.role === 'assistant' && m.toolCalls.some((c) => c.name === 'ask_author'))).toBe(true)
    expect(h.some((m) => m.role === 'tool' && m.results.some((r) => r.name === 'ask_author' && !r.isError))).toBe(true)
    expect(h.at(-1)).toMatchObject({ role: 'user', text: '关于「阳台放在客厅哪一侧？」：左边' })
  })

  it('选项不合法时不结束这一轮，错误回给模型', async () => {
    let step = 0
    const model: ChatModel = {
      name: 'bad-ask',
      async next(): Promise<ModelTurn> {
        if (step++ === 0) return { text: '', toolCalls: [{ id: 'q1', name: 'ask_author', input: { question: '要不要？', options: [{ label: '要' }] } }] }
        return { text: '那我直接做了。', toolCalls: [] }
      },
    }
    const a2 = createApp({ noRoommate: true, db: openDb(':memory:'), assistantModel: model })
    const call = async (method: string, path: string, body?: unknown) => (await a2.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json() as Promise<any>
    const w = (await call('GET', '/works'))[0].id
    const sid = (await call('POST', `/works/${w}/sessions`, { title: 't' })).id
    const p = await call('POST', `/sessions/${sid}/chat`, { text: '改改' })
    expect(step).toBe(2)
    expect(p.messages.at(-1)).toMatchObject({ content: '那我直接做了。', ask: null })
  })
})

describe('模型与服务商设置', () => {
  it('添加服务商后 key 不会回传；选择模型；删除后角色回退', async () => {
    const put = await app.request('/api/settings/providers/deepseek', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'openai-compatible', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1', apiKey: 'sk-secret-123456', models: ['deepseek-chat'] }),
    })
    expect(put.status).toBe(200)
    const st = (await req('GET', '/settings')).json
    expect(JSON.stringify(st)).not.toContain('sk-secret-123456')
    expect(st.providers.find((p: any) => p.id === 'deepseek')).toMatchObject({ hasKey: true, keyPreview: 'sk-…3456' })
    // 不传 apiKey = 保留原 key
    await app.request('/api/settings/providers/deepseek', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'openai-compatible', name: 'DeepSeek 2', baseURL: 'https://api.deepseek.com/v1' }) })
    expect((await req('GET', '/settings')).json.providers.find((p: any) => p.id === 'deepseek')).toMatchObject({ name: 'DeepSeek 2', hasKey: true })

    const bad = await app.request('/api/settings/roles', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kp: 'nope:x' }) })
    expect(bad.status).toBe(409)
    const ok = await app.request('/api/settings/roles', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kp: 'deepseek:deepseek-chat' }) })
    expect(((await ok.json()) as any).roles.kp).toBe('deepseek:deepseek-chat')

    await app.request('/api/settings/providers/deepseek', { method: 'DELETE' })
    expect((await req('GET', '/settings')).json.roles.kp ?? '').not.toContain('deepseek')
  })
})

describe('作品的文件夹形式：导入导出', () => {
  it('版本存为文件；编辑只重写改到的文件；导出 → 导入得到同样的文件夹', async () => {
    const w = (await req('POST', '/works')).json.id
    const v1 = (await req('GET', `/works/${w}/files`)).json.files as Record<string, string>
    expect(v1['reference/设计笔记.md']).toBeTruthy()
    await req('POST', `/works/${w}/edit`, { base: 1, changes: [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '戴眼镜的管理员。' } }] })
    const v2 = (await req('GET', `/works/${w}/files`)).json.files as Record<string, string>
    expect(Object.keys(v2).filter((p) => v2[p] !== v1[p])).toEqual(['world/characters/qian-clerk.md'])

    const zip = await app.request(`/api/works/${w}/export.zip`)
    expect(zip.headers.get('content-type')).toBe('application/zip')
    const imp = await app.request('/api/works/import', { method: 'POST', headers: { 'content-type': 'application/zip' }, body: await zip.arrayBuffer() })
    const id = ((await imp.json()) as any).id
    expect((await req('GET', `/works/${id}/files`)).json.files).toEqual(v2)
  })

  it('压缩包外层多一个文件夹也能导入；错误返回文件和行号；越界路径被拒绝', async () => {
    const files = (await req('GET', `/works/${work}/files`)).json.files as Record<string, string>
    const nested = Object.fromEntries(Object.entries(files).map(([p, t]) => [`渡口夜灯/${p}`, t]))
    expect((await req('POST', '/works/import', { files: nested })).status).toBe(200)

    const bad = { ...files, 'world/places/town-office.md': files['world/places/town-office.md'].replace('## 仅 KP', '## 秘密') }
    const r = await req('POST', '/works/import', { files: bad })
    expect(r.status).toBe(422)
    expect(r.json.issues).toContainEqual(expect.objectContaining({ level: 'error', path: 'world/places/town-office.md', line: expect.any(Number) }))

    expect((await req('POST', '/works/import', { files: { ...files, '../evil.md': 'x' } })).status).toBe(409)
  })

  it('导入成主线新版本：base 过期时拒绝', async () => {
    const w = (await req('POST', '/works')).json.id
    const files = (await req('GET', `/works/${w}/files`)).json.files as Record<string, string>
    files['world/places/town-office.md'] = files['world/places/town-office.md'].replace('一间旧祠堂改成的办公处', '手改过的图书馆')
    const r = await req('POST', `/works/${w}/import?base=1`, { files })
    expect(r.json.version).toBe(2)
    expect((await req('GET', `/works/${w}/versions/2`)).json.doc.locations.find((l: any) => l.id === 'town-office').public).toContain('手改过的图书馆')
    expect((await req('POST', `/works/${w}/import?base=1`, { files })).status).toBe(409)
  })
})

describe('默认车卡', () => {
  it('三种模板都能开局，名字可改，属性推导出 HP/MP/理智；作品本身不变', async () => {
    const r = await req('POST', `/works/${work}/saves`, { investigators: ['tpl-investigator', 'tpl-talker'], names: { 'tpl-investigator': '阿兰' }, seed: 'tpl' })
    const p = (await req('GET', `/play/${r.json.id}`)).json
    expect(p.view.players.map((x: any) => x.name)).toEqual(['阿兰', '玛格丽特·温斯洛'])
    // 角色卡现在按规则包的变量生成（sheet），数值不变
    const val = (id: string) => p.view.players[0].sheet.find((e: any) => e.id === id)?.value
    expect({ hp: val('hp'), san: val('san') }).toEqual({ hp: 11, san: 60 })
    expect((await req('POST', `/works/${work}/saves`, { investigators: ['tpl-fighter'] })).status).toBe(200)
    const head = (await req('GET', `/works/${work}`)).json.work.head
    expect((await req('GET', `/works/${work}/versions/${head}`)).json.doc.investigators.some((v: any) => v.id.startsWith('tpl-'))).toBe(false)
  })
})

describe('玩家自建角色', () => {
  it('名字、设定、数值由玩家填：数值按规则包的角色变量校验（截断、不认识的拒绝），设定进主持人的上下文；作品本身不变', async () => {
    const custom = { name: '许一鸣', occupation: '报馆学徒', public: '十七岁，胆子大，想当记者。', values: { hp: 9, san: 120, skills: { 侦查: 55 } } }
    const r = await req('POST', `/works/${work}/saves`, { investigators: ['custom-1', 'lin-zhiyuan'], custom: [custom], seed: 'c' })
    expect(r.status).toBe(200)
    const p = (await req('GET', `/play/${r.json.id}`)).json
    expect(p.view.players.map((x: any) => x.name)).toEqual(['许一鸣', '林之远'])
    const val = (id: string) => p.view.players[0].sheet.find((e: any) => e.id === id)?.value
    expect(val('hp')).toBe(9)
    expect(val('san')).toBeLessThanOrEqual(99)
    const bad = await req('POST', `/works/${work}/saves`, { investigators: ['custom-1'], custom: [{ ...custom, values: { 魅力: 3 } }] })
    expect(bad.status).toBe(409)
    expect(bad.json.error).toContain('魅力')
    expect((await req('POST', `/works/${work}/saves`, { investigators: ['custom-1'], custom: [{ ...custom, values: { hp: '很多' } }] })).status).toBe(409)
    const head = (await req('GET', `/works/${work}`)).json.work.head
    expect((await req('GET', `/works/${work}/versions/${head}`)).json.doc.investigators.some((v: any) => v.id.startsWith('custom-'))).toBe(false)
  })
})

describe('上下文压缩', () => {
  /** 记下模型每一步看到的历史；compact = 被要求写摘要时 */
  const recorder = (step: (h: any[], n: number) => ModelTurn) => {
    const calls: { history: any[]; compact: boolean }[] = []
    const model: ChatModel = {
      name: 'stub-model',
      async next(_s, h): Promise<ModelTurn> {
        const last = h.at(-1)
        const compact = last?.role === 'user' && last.text.includes('<对话记录>')
        calls.push({ history: [...h], compact })
        if (compact) return { text: '## 作者想要什么\n摘要：作者想看老韩的设定', toolCalls: [] }
        return step(h, calls.length)
      },
    }
    return { calls, model }
  }
  const appWith = (opts: Parameters<typeof createApp>[0]) => {
    const a = createApp({ noRoommate: true, ...opts })
    return async (method: string, path: string, body?: unknown) => {
      const r = await a.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
      return { status: r.status, json: (await r.json()) as any }
    }
  }
  /** 这一轮还没调用过工具就跑一段脚本（输出很长），调用过就收尾 */
  const scriptThenAnswer = (h: any[]): ModelTurn => {
    const i = h.findLastIndex((m) => m.role === 'user')
    if (!h.slice(i).some((m) => m.role === 'tool')) return { text: '', toolCalls: [{ id: `c${h.length}`, name: 'run_script', input: { code: 'return Array.from({ length: 1500 }, (_, i) => "第" + i + "行").join("\\n")' } }] }
    return { text: '算好了。', toolCalls: [] }
  }

  it('编辑 Agent：上一轮的工具调用回放给下一轮，长输出换成指针、能读回；/compact 之后历史换成交接摘要', async () => {
    const db2 = openDb(':memory:')
    const { calls, model } = recorder(scriptThenAnswer)
    const r = appWith({ db: db2, assistantModel: model })
    const w = (await r('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await r('GET', `/works/${w}/workspace`)).json.id
    const a = (await r('POST', `/sessions/${sid}/chat?thread=new`, { text: '算一下' })).json
    const tid = a.thread.id
    // 本轮内：模型看到的脚本输出已经是指针
    const inTurn = calls.at(-1)!.history.at(-1)
    expect(inTurn.role).toBe('tool')
    const id = /完整内容已存为 (out_\w+)/.exec(inTurn.results[0].content)![1]
    expect(db2.readOutput(sid, id)).toContain('第1499行')
    // 下一轮：上一轮的工具调用和结果还在
    await r('POST', `/sessions/${sid}/chat?thread=${tid}`, { text: '再算一次', thread: tid })
    const second = calls.find((c, i) => i > 1 && c.history.at(-1).text === '再算一次')!.history
    expect(second.map((m: any) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user'])
    expect(second[2].results[0].content).toContain(id)
    // 前端拿到的消息里不带 trace
    expect(JSON.stringify((await r('GET', `/sessions/${sid}?thread=${tid}`)).json.messages)).not.toContain('"trace"')

    const c = await r('POST', `/threads/${tid}/compact`)
    expect(c.status).toBe(200)
    expect(c.json.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant', 'compact'])
    expect(calls.at(-1)!.compact).toBe(true)
    // 压缩之后没有新消息，再压一次是 409
    expect((await r('POST', `/threads/${tid}/compact`)).status).toBe(409)
    await r('POST', `/sessions/${sid}/chat?thread=${tid}`, { text: '第三次', thread: tid })
    const third = calls.find((x) => !x.compact && x.history.at(-1).text?.endsWith('第三次'))!.history
    expect(third).toHaveLength(1)
    expect(third[0].text).toMatch(/^【上下文交接】/)
    expect(third[0].text).toContain('- 算一下')
    expect(third[0].text).toContain('作者想看老韩的设定')
  })

  it('编辑 Agent：快满了自动压缩，摘要排在新消息前面', async () => {
    const { calls, model } = recorder(() => ({ text: '收到。', toolCalls: [] }))
    const r = appWith({ db: openDb(':memory:'), assistantModel: model })
    const w = (await r('POST', '/works', { starter: 'demo' })).json.id
    const sid = (await r('GET', `/works/${w}/workspace`)).json.id
    // stub-model 认不出，按 64k 窗口；一条消息就超过 60%
    const a = (await r('POST', `/sessions/${sid}/chat?thread=new`, { text: `设定集：${'字'.repeat(45_000)}` })).json
    expect(a.messages.map((m: any) => m.role)).toEqual(['user', 'assistant'])
    const b = (await r('POST', `/sessions/${sid}/chat?thread=${a.thread.id}`, { text: '接着说', thread: a.thread.id })).json
    expect(b.messages.map((m: any) => m.role)).toEqual(['user', 'assistant', 'compact', 'user', 'assistant'])
    const last = calls.at(-1)!.history
    expect(last).toHaveLength(1)
    expect(last[0].text).toMatch(/接着说$/)
  })

  it('KP：回合多了把更早的回合压成前情提要，最近几回合保留原文；回退到提要之前就作废', async () => {
    const db2 = openDb(':memory:')
    const { calls, model } = recorder(() => ({ text: '你看了看。', toolCalls: [] }))
    const r = appWith({ db: db2, kpModel: model })
    const w = (await r('GET', '/works')).json[0].id
    const id = (await r('POST', `/works/${w}/saves`, { investigators: ['lin-zhiyuan'] })).json.id
    // 开场是第 0 回合：第 21 回合开始前已有 21 回合没压缩，超过 20
    for (let i = 1; i <= 20; i++) expect((await r('POST', `/play/${id}/turn`, { input: `行动${i}` })).status).toBe(200)
    expect(db2.recap(id)).toBeNull()
    await r('POST', `/play/${id}/turn`, { input: '行动21' })
    const recap = db2.recap(id)!
    expect(recap.text).toContain('作者想看老韩的设定')
    expect(recap.upto).toBe(14)
    const h = calls.at(-1)!.history
    const users = h.filter((m: any) => m.role === 'user')
    expect(users).toHaveLength(7)
    expect(users[0].text).toMatch(/^【前情提要】[\s\S]*行动15$/)
    expect(users.at(-1).text).toMatch(/^<本轮上下文>[\s\S]*行动21$/)
    // KP 视角里能看到这一回合用的前情提要
    expect((await r('GET', `/play/${id}/kp`)).status).toBe(200)
    await r('POST', `/play/${id}/rewind`, { idx: 10 })
    await r('POST', `/play/${id}/turn`, { input: '换个做法' })
    expect(db2.recap(id)).toBeNull()
    // 第 0–10 回合原文回放 + 这一回合
    expect(calls.at(-1)!.history.filter((m: any) => m.role === 'user')).toHaveLength(12)
  })
})
