// 《我的合租室友是主播》v6 的剧情线，手机宽度（390×844）用真实模型走一遍，逐步截图。
// 需要一个正在运行的服务（pnpm dev），并在模型设置里选好主持人模型。
//
//   node scripts/record/roommate-story.mjs [前端地址] [输出目录] [路线]
//   默认：http://localhost:5173  docs/record/story  invite
//
// 路线 invite：放下夜宵 → 23:00 王阿姨来消息 → 替阿柚圆场 → 回房间等 → 01:00 阿柚约你 → 点茶几 → 结局「一起吃夜宵」
// 路线 alone：只在私信里聊 → 23:00 王阿姨 → 23:20 阿柚催夜宵 → 回房间等 → 01:00 晚安 → 结局「各自的夜晚」
// 每一步之后打印游戏时间和触发过的触发器。
import { mkdirSync } from 'node:fs'
import path from 'node:path'

import { chromium } from '@playwright/test'

const base = process.argv[2] ?? 'http://localhost:5173'
const out = path.resolve(process.argv[3] ?? 'docs/record/story')
const route = process.argv[4] ?? 'invite'
mkdirSync(out, { recursive: true })

const api = async (p, init) => {
  const r = await fetch(`${base}/api${p}`, { headers: { 'content-type': 'application/json' }, ...init })
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`)
  return r.json()
}
const work = (await api('/works')).find((w) => w.title === '我的合租室友是主播')
if (!work) throw new Error('没有找到作品《我的合租室友是主播》')
const version = 6
const doc = (await api(`/works/${work.id}/versions/${version}`)).doc
const save = (await api(`/works/${work.id}/saves`, { method: 'POST', body: JSON.stringify({ version, investigators: [doc.investigators[0].id] }) })).id
console.log(`v${version} 存档 ${save} 路线 ${route}`)

const browser = await chromium.launch()
const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })).newPage()
const frame = page.frameLocator('iframe.pageframe')
const idle = async () => {
  for (let i = 0; i < 180; i++) {
    if (!(await api(`/play/${save}`)).running) return
    await page.waitForTimeout(1000)
  }
  throw new Error('等太久：主持人一直没回完')
}
const log = async (what) => {
  const p = await api(`/play/${save}`)
  const k = await api(`/play/${save}/kp`)
  const fired = k.triggers.filter((t) => t.fired).map((t) => t.name)
  console.log(`${what.padEnd(14)} ${p.view.clock ?? ''}  触发过：${fired.join('、') || '无'}${p.stage.ended ? `  结局：${p.stage.ended.title}` : ''}`)
}
const goto = async (pg) => {
  await api(`/play/${save}/goto`, { method: 'POST', body: JSON.stringify({ page: pg }) })
  await page.reload()
  await page.waitForTimeout(1500)
  await idle()
  await page.waitForTimeout(800)
}
const say = async (text) => {
  const input = frame.locator('input, textarea').first()
  await input.fill(text)
  await input.press('Enter')
  await page.waitForTimeout(1500)
  await idle()
  await page.waitForTimeout(1200)
  await log(`「${text.slice(0, 8)}」`)
}
const act = async (action) => {
  await frame.locator(`[data-action="${action}"]`).first().click()
  await page.waitForTimeout(1500)
  await idle()
  await page.waitForTimeout(1200)
  await log(action)
}
let n = 0
const shot = (name) => page.screenshot({ path: path.join(out, `${route}-${String(++n).padStart(2, '0')}-${name}.png`) })

await page.goto(`${base}/#/play/${save}`)
await page.waitForTimeout(1500)
await log('开局')
if (route === 'invite') {
  await say('在的在的，我这就去门口拿')
  await goto('living-room')
  await act('put-snack')
  await shot('客厅放下夜宵')
  await goto('dm')
  await shot('私信-阿柚道谢')
  await say('放好啦，袋子里有筷子，你下播记得趁热吃')
  await say('周年直播加油！我在隔壁给你打call')
  await shot('王阿姨来消息')
  await goto('messages')
  await shot('消息列表')
  await goto('wang-chat')
  await say('阿姨，那是我打游戏太投入喊了几声，不好意思，以后一定注意。房租 5 号前转您')
  await shot('王阿姨-圆场')
  await goto('dm')
  await say('刚才房东问楼上吵不吵，我说是我在打游戏，你放心播')
  await goto('living-room')
  await shot('客厅-回房间')
  await act('wait-room')
  await goto('dm')
  await shot('01点-阿柚约你')
  await goto('living-room')
  await shot('客厅-茶几上的按钮')
  await act('sit-table')
} else {
  for (const t of ['在吗，我在打游戏', '等我这把打完', '马上马上', '这局好难', '刚打完']) await say(t)
  await shot('23点20-阿柚催夜宵')
  await goto('living-room')
  await act('wait-room')
  await goto('dm')
}
await page.waitForTimeout(1500)
await shot('结局')
await browser.close()
