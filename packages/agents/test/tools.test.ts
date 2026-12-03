// 编辑 Agent 的查资料、跑脚本工具
import { applyChanges, inverseChanges } from '@trpg/schema'
import { blankDoc, DEMO_SEED as doc, NO_RULESET, RULESETS } from '@trpg/schema/seed'
import { describe, expect, it } from 'vitest'

import { assistantTools, dispatch, htmlToText, type Proposal, rulePackChanges, runScript, webFetch } from '../src'

const caps = { images: true, pdf: true, mediaInToolResults: true }

describe('run_script（QuickJS 沙箱）', () => {
  it('能读剧本、掷骰、返回结果；没有 Node / 网络', async () => {
    const r = await runScript('const s = roll("3d6*5"); console.log("npc", doc.npcs.length); return { s, n: doc.npcs.length, req: typeof require, f: typeof fetch, p: typeof process }', { doc })
    expect(r.ok).toBe(true)
    expect(r.logs).toEqual([`npc ${doc.npcs.length}`])
    const out = r.result as { s: number; n: number; req: string; f: string; p: string }
    expect(out.s % 5).toBe(0)
    expect(out.s).toBeGreaterThanOrEqual(15)
    expect(out).toMatchObject({ n: doc.npcs.length, req: 'undefined', f: 'undefined', p: 'undefined' })
  })
  it('死循环被中断；语法错误给出可读的信息', async () => {
    const loop = await runScript('while (true) {}', {}, 300)
    expect(loop.ok).toBe(false)
    expect(loop.error).toContain('被中断')
    const bad = await runScript('return (', {})
    expect(bad.error).toMatch(/SyntaxError/)
  })
  it('change() 收集的修改作为一份提案提交，照常校验', async () => {
    const got: Proposal[] = []
    const tools = assistantTools(() => doc, (p) => (got.push(p), `cs_${got.length}`), undefined, { caps })
    const ok = await dispatch(tools, { id: 'a', name: 'run_script', input: { summary: '给所有 NPC 加一句', code: 'for (const n of doc.npcs) change({ op: "patch", kind: "npcs", id: n.id, fields: { kp: n.kp + "\\n（已核对）" } }); return doc.npcs.length' } })
    expect(ok.isError).toBe(false)
    expect(ok.content).toContain('已提交提案 cs_1')
    expect(got[0].summary).toBe('给所有 NPC 加一句')
    expect(got[0].changes).toHaveLength(doc.npcs.length)
    const bad = await dispatch(tools, { id: 'b', name: 'run_script', input: { code: 'change({ op: "patch", kind: "npcs", id: "nobody", fields: { kp: "x" } })' } })
    expect(bad.isError).toBe(true)
    expect(bad.content).toContain('提案不合法')
  })
})

describe('规则包：list_rulesets / apply_ruleset', () => {
  it('不带规则的空白剧本套上 CoC：整包变成一份提案；再换成纯叙事会删掉 CoC 的变量和脚本；自动接受后不重复叠加', async () => {
    let cur = blankDoc('综艺', NO_RULESET)
    expect(cur.meta.ruleset).toBe('')
    expect(cur.vars).toEqual([])
    const got: Proposal[] = []
    // 模拟自动模式：提案直接写进当前文档
    const tools = assistantTools(() => cur, (p) => (got.push(p), (cur = applyChanges(cur, p.changes)), { id: `cs_${got.length}`, applied: true }), undefined, { caps, rulesets: RULESETS })
    const list = await dispatch(tools, { id: 'l', name: 'list_rulesets', input: {} })
    expect(list.content).toContain('coc7')
    const r = await dispatch(tools, { id: 'a', name: 'apply_ruleset', input: { id: 'coc7' } })
    expect(r.isError).toBe(false)
    expect(r.content).toContain('已自动接受')
    expect(cur.meta.ruleset).toBe('克苏鲁的呼唤 7 版')
    expect(cur.vars.map((v) => v.id)).toContain('san')
    expect(cur.scripts.map((x) => x.id)).toContain('roll_check')
    await dispatch(tools, { id: 'b', name: 'apply_ruleset', input: { id: 'narrative' } })
    expect(cur.meta.ruleset).toBe('纯叙事')
    expect(cur.vars).toEqual([])
    expect(cur.scripts).toEqual([])
    expect((await dispatch(tools, { id: 'c', name: 'apply_ruleset', input: { id: 'dnd' } })).content).toContain('没有 id 为「dnd」的规则包')
  })
  it('撤回套用的规则包：原来没有的叫法也能去掉（经过 JSON 存取）', () => {
    const before = blankDoc('综艺', NO_RULESET)
    const after = applyChanges(before, rulePackChanges(before, RULESETS.find((r) => r.id === 'coc7')!))
    expect(after.meta.terms).toEqual({ character: '调查员', host: 'KP' })
    const undo = JSON.parse(JSON.stringify(inverseChanges(before, after)))
    const back = applyChanges(after, undo)
    expect(back.meta.terms).toBeUndefined()
    expect(back.meta.ruleset).toBe('')
    expect(back.vars).toEqual([])
    expect(back.scripts).toEqual([])
  })
})

describe('web_fetch', () => {
  const page = (body: string, type = 'text/html; charset=utf-8', status = 200, headers: Record<string, string> = {}) => async () => new Response(body, { status, headers: { 'content-type': type, ...headers } })
  it('HTML 转文字，去掉脚本和导航', () => {
    const r = htmlToText('<html><title>1920 年代物价</title><nav>菜单</nav><script>x()</script><h1>物价</h1><p>一份报纸 5 美分&amp;一杯咖啡</p></html>')
    expect(r.title).toBe('1920 年代物价')
    expect(r.text).toBe('物价\n一份报纸 5 美分&一杯咖啡')
  })
  it('分段读；本机、内网地址一律拒绝（包括跳转过去的）', async () => {
    const long = `<p>${'很长的文字。'.repeat(3000)}</p>`
    const t = (await webFetch('https://93.184.215.14/a', 0, caps, page(long) as typeof fetch)) as string
    expect(t).toContain('接着读 from=12000')
    await expect(webFetch('http://127.0.0.1:8787/api/settings', 0, caps)).rejects.toThrow('不能读本机或内网地址')
    await expect(webFetch('http://localhost/x', 0, caps)).rejects.toThrow('不能读本机或内网地址')
    await expect(webFetch('http://169.254.169.254/latest', 0, caps)).rejects.toThrow('不能读本机或内网地址')
    await expect(webFetch('file:///etc/passwd', 0, caps)).rejects.toThrow('http')
    const redirect = page('', 'text/html', 302, { location: 'http://10.0.0.1/admin' }) as typeof fetch
    await expect(webFetch('https://93.184.215.14/r', 0, caps, redirect)).rejects.toThrow('不能读本机或内网地址')
  })
  it('PDF 在模型能看时给原件', async () => {
    const r = await webFetch('https://93.184.215.14/a.pdf', 0, caps, page('%PDF-1.4', 'application/pdf') as typeof fetch)
    expect(typeof r).toBe('object')
    await expect(webFetch('https://93.184.215.14/a.pdf', 0, { ...caps, pdf: false }, page('%PDF-1.4', 'application/pdf') as typeof fetch)).rejects.toThrow('看不了 PDF')
  })
  it('搜索只在服务商自带时出现', () => {
    expect(Object.keys(assistantTools(() => doc, () => 'x', undefined, { caps }))).not.toContain('web_search')
    expect(Object.keys(assistantTools(() => doc, () => 'x', undefined, { caps: { ...caps, webSearch: true } }))).toContain('web_search')
  })
})
