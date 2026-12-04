// 《我的合租室友是主播》手机宽度（390×844）真实试玩：用已配置的真实模型，录屏并逐步截图。
// 需要一个正在运行的服务（pnpm dev），并在模型设置里选好主持人模型。
//
//   node scripts/record/roommate-phone.mjs [前端地址] [输出目录] [版本号]
//   默认：http://localhost:5173  docs/record/phone  v4（这段录的是 v4 的世界书命中 / 未命中；v6 的剧情线见 roommate-story.mjs）
//
// 流程：私信（提到口味，但还没放夜宵 → 世界书未命中：条件不满足）→ 去客厅 → 点茶几放下夜宵 → 回私信（系统提示）
//      → 提到口味（命中）→ 聊别的（未命中：没有触发词）。每一轮之后打开「创作者视角」截一张本轮上下文。
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import path from 'node:path'

import { chromium } from '@playwright/test'

const base = process.argv[2] ?? 'http://localhost:5173'
const out = path.resolve(process.argv[3] ?? 'docs/record/phone')
const wantVersion = process.argv[4] ? Number(process.argv[4]) : undefined
mkdirSync(out, { recursive: true })

const api = async (p, init) => {
  const r = await fetch(`${base}/api${p}`, { headers: { 'content-type': 'application/json' }, ...init })
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`)
  return r.json()
}
const work = (await api('/works')).find((w) => w.title === '我的合租室友是主播')
if (!work) throw new Error('没有找到作品《我的合租室友是主播》')
const version = wantVersion ?? 4
const doc = (await api(`/works/${work.id}/versions/${version}`)).doc
const save = (await api(`/works/${work.id}/saves`, { method: 'POST', body: JSON.stringify({ version, investigators: [doc.investigators[0].id] }) })).id
console.log(`v${version} 存档 ${save}`)

const browser = await chromium.launch()
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, recordVideo: { dir: out, size: { width: 390, height: 844 } } })
const page = await ctx.newPage()
let n = 0
const shot = async (name) => {
  await page.waitForTimeout(600)
  const file = path.join(out, `${String(++n).padStart(2, '0')}-${name}.png`)
  await page.screenshot({ path: file })
  console.log('📸', path.basename(file))
}
const frame = () => page.frameLocator('iframe.pageframe')
const turns = async () => (await api(`/play/${save}`)).turns.length
/** 在私信里发一句，等阿柚回完 */
const say = async (text) => {
  const before = await turns()
  await frame().locator('input').fill(text)
  await frame().locator('input').press('Enter')
  for (let i = 0; i < 120; i++) {
    const p = await api(`/play/${save}`)
    if (!p.running && p.turns.length > before) break
    await page.waitForTimeout(1000)
  }
  await page.waitForTimeout(1500)
}
/** 打开「创作者视角」截本轮上下文，再关上 */
const context = async (name) => {
  await page.getByRole('button', { name: '创作者视角' }).click()
  await page.waitForTimeout(400)
  await shot(name)
  await page.locator('.scrim.open').click({ position: { x: 20, y: 20 } })
  await page.waitForTimeout(300)
}

await page.goto(`${base}/#/play/${save}`)
await frame().locator('input').waitFor()
await shot('私信-开场')

await say('炒粉要辣的吗？香菜要不要帮你挑掉')
await shot('私信-还没放夜宵就问口味')
await context('上下文-口味条目未命中-条件不满足')

await frame().locator('[data-goto="living-room"]').click()
await frame().locator('[data-el="snack"]').waitFor()
await shot('客厅')
await frame().locator('[data-el="snack"]').click()
await shot('客厅-夜宵放下了')
await frame().locator('[data-goto="dm"]').first().click()
await frame().locator('input').waitFor()
await shot('回到私信-系统提示')

await say('放好啦～可乐要不要去冰？香菜我已经挑掉了')
await shot('私信-放下之后问口味')
await context('上下文-口味条目命中')

await say('今晚直播玩什么游戏呀')
await shot('私信-聊别的')
await context('上下文-口味条目未命中-没有触发词')

const video = page.video()
await ctx.close()
await browser.close()
if (video) {
  const src = await video.path()
  renameSync(src, path.join(out, 'roommate-phone.webm'))
}
for (const f of readdirSync(out)) if (f.endsWith('.webm') && f !== 'roommate-phone.webm') console.log('（多余的录像）', f)
console.log(`完成：${out}`)
