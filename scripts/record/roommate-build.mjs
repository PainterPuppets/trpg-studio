// 录屏：从零搭一个能玩的《我的合租室友是主播》，全程真实模型。三段：
//   1 起草：首页一句设想 + 一张参考图 → 微信样式的私信、阿柚、开场
//   2 客厅：Agent 生成客厅、手机按钮和「拿在手里的手机」，茶几上放夜宵的按钮；手机宽度试玩
//   3 结局：作者上传三张立绘，Agent 做下播邀约、当面吃夜宵聊天（立绘随表情换）；手机宽度试玩到结局
//
// 准备（独立数据库）：
//   pnpm --filter web build
//   TRPG_DB=$PWD/data/roommate-build.db PORT=8798 pnpm --filter web exec tsx server/tools/record-server.ts
//   sqlite3 data/roommate-build.db "attach 'data/roommate-dev.db' as src; insert or replace into main.settings select * from src.settings"
// 参考图和立绘放在 data/record-build/ref/。编辑器的字幕录在画面里；手机画面的字幕记进 captions.json，后期用 compose.py 叠在手机两边。
import { mkdirSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'

import { chromium } from '@playwright/test'

const base = process.env.BASE ?? 'http://localhost:8798'
const seg = process.argv[2]
const DB = path.resolve(process.env.REC_DB ?? 'data/roommate-build4.db')
const out = path.resolve('data/record-build', seg)
const ref = (f) => path.resolve('data/record-build/ref', f)
mkdirSync(out, { recursive: true })

const api = async (p, init) => {
  const r = await fetch(`${base}/api${p}`, { headers: { 'content-type': 'application/json' }, ...init })
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`)
  return r.json()
}
const findWork = async () => (await api('/works')).filter((w) => w.title !== '渡口夜灯').sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
const draftDoc = async (w) => (await api(`/works/${w.id}/workspace`).then((s) => api(`/sessions/${s.id}`))).doc

const CAPTION = () => {
  window.__cap = (t) => {
    let d = document.getElementById('rec-cap')
    if (!d) {
      d = document.createElement('div')
      d.id = 'rec-cap'
      d.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:2147483647;max-width:80vw;padding:8px 18px;border-radius:10px;background:rgba(0,0,0,.8);color:#fff;font:600 16px/1.5 -apple-system,"PingFang SC",sans-serif;pointer-events:none;text-align:center'
      document.body.appendChild(d)
    }
    d.textContent = t
    d.style.display = t ? 'block' : 'none'
  }
}

const browser = await chromium.launch()
const contexts = []
async function open(name, viewport, mobile = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, recordVideo: { dir: out, size: viewport } })
  if (!mobile) await ctx.addInitScript(CAPTION)
  const page = await ctx.newPage()
  const t0 = Date.now()
  const caps = []
  contexts.push({ name, ctx, page, caps })
  let n = 0
  page.cap = async (t) => {
    console.log(`[${name}] ${t}`)
    caps.push({ t: (Date.now() - t0) / 1000, text: t })
    if (!mobile) await page.evaluate((x) => window.__cap?.(x), t).catch(() => {})
  }
  page.shot = async (label) => {
    await page.waitForTimeout(500)
    const file = path.join(out, `${name}-${String(++n).padStart(2, '0')}-${label}.png`)
    await page.screenshot({ path: file })
    console.log('📸', path.basename(file))
  }
  return page
}

// ---------- 编辑器 ----------
const agentBox = (p) => p.getByLabel('给 Agent 的消息')
async function waitAgent(p, label = 'Agent') {
  const stop = p.locator('button[aria-label="停止"]')
  await stop.first().waitFor({ timeout: 90_000 }).catch(() => {})
  const t0 = Date.now()
  while ((await stop.count()) > 0) {
    if (Date.now() - t0 > 25 * 60_000) throw new Error(`${label} 超过 25 分钟`)
    await p.waitForTimeout(2000)
  }
  console.log(`  ${label} 用时 ${Math.round((Date.now() - t0) / 1000)}s`)
  await p.waitForTimeout(1500)
}
async function tell(p, text, files = []) {
  if (files.length) {
    await p.locator('input[aria-label="上传文件"]').setInputFiles(files.map(ref))
    await p.waitForTimeout(2500)
  }
  await agentBox(p).fill(text)
  await p.waitForTimeout(1500)
  await p.getByRole('button', { name: '发送' }).click()
  await waitAgent(p)
}
async function acceptAll(p) {
  for (let i = 0; i < 16; i++) {
    const btn = p.getByTestId('changeset').getByRole('button', { name: '全部接受' }).and(p.locator(':enabled'))
    if (!(await btn.count())) break
    await btn.first().scrollIntoViewIfNeeded()
    await p.waitForTimeout(600)
    await btn.first().click()
    await p.waitForTimeout(1200)
  }
}
async function save(p) {
  await p.getByRole('button', { name: '保存', exact: true }).click()
  await p.getByTestId('save-state').filter({ hasText: '已保存' }).waitFor({ timeout: 60_000 })
  await p.waitForTimeout(1200)
  return (await p.getByTestId('save-state').innerText()).trim()
}
async function setMode(p, label) {
  const cur = p.locator('button[aria-label^="模式："]')
  if ((await cur.getAttribute('aria-label')) === `模式：${label}`) return
  await cur.click()
  await p.getByRole('option', { name: new RegExp(label) }).click()
}
const nav = (p) => p.getByRole('navigation', { name: '实体' })
const openEntity = (p, name) =>
  nav(p)
    .getByRole('button', { name: new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .first()
    .click()
async function openEditor(p, w) {
  await p.goto(`${base}/#/w/${w.id}`)
  await agentBox(p).waitFor()
  await p.waitForTimeout(1000)
}
/** 在编辑器里打开一个页面，预览停一会儿 */
async function showPage(p, page, cap, label) {
  if (!page) return
  await openEntity(p, page.name)
  await p.waitForTimeout(3500)
  await p.cap(cap)
  await p.shot(label)
  await p.waitForTimeout(2500)
}

// ---------- 手机试玩：玩家界面（首页开的局），不带创作者视角 ----------
async function phonePlay() {
  const w = await findWork()
  const doc = (await api(`/works/${w.id}/versions/${w.head}`)).doc
  const inv = doc.investigators[0]?.id
  const save = (await api(`/works/${w.id}/saves`, { method: 'POST', body: JSON.stringify({ version: w.head, investigators: inv ? [inv] : [], mode: 'play' }) })).id
  const p = await open('phone', { width: 390, height: 844 }, true)
  const frame = () => p.frameLocator('iframe.pageframe:not(.pageframe-leaving)')
  const turns = async () => (await api(`/play/${save}`)).turns.length
  const g = {
    p,
    doc,
    save,
    frame,
    async open() {
      await p.goto(`${base}/#/play/${save}`)
      await frame().locator('body').waitFor()
      await p.waitForTimeout(3000)
    },
    async say(text) {
      const before = await turns()
      const box = frame().locator('input:visible, textarea:visible').first()
      await box.click()
      await box.pressSequentially(text, { delay: 45 })
      await box.press('Enter')
      for (let i = 0; i < 180; i++) {
        const s = await api(`/play/${save}`)
        if (!s.running && s.turns.length > before) break
        await p.waitForTimeout(1000)
      }
      await p.waitForTimeout(3000)
    },
    /** 按选择器或文字点；找不到时把当前页面的 HTML 存下来方便查 */
    async click(what) {
      const f = frame()
      const loc = typeof what === 'string' ? f.locator(what) : f.getByText(what)
      try {
        await loc.locator('visible=true').first().click({ timeout: 8000 })
      } catch (e) {
        writeFileSync(path.join(out, `找不到-${String(what).replace(/[^\w一-龥]/g, '')}.html`), await f.locator('html').innerHTML().catch(() => ''))
        throw e
      }
      await p.waitForTimeout(2200)
    },
    async settle(ms = 120_000) {
      const t0 = Date.now()
      await p.waitForTimeout(2500)
      while (Date.now() - t0 < ms) {
        if (!(await api(`/play/${save}`)).running) break
        await p.waitForTimeout(1000)
      }
      await p.waitForTimeout(2500)
    },
    /** 存档里的变量（直接读数据库：玩家视图里不一定有） */
    vars: () => JSON.parse(execFileSync('sqlite3', [DB, `select json_extract(state, '$.vars') from saves where id = '${save}'`]).toString() || '{}'),
    ended: () => execFileSync('sqlite3', [DB, `select json_extract(state, '$.ended') is not null from saves where id = '${save}'`]).toString().trim() === '1',
  }
  return g
}

async function finish() {
  for (const { name, ctx, page, caps } of contexts) {
    const v = page.video()
    await ctx.close()
    if (v) renameSync(await v.path(), path.join(out, `${name}.webm`))
    writeFileSync(path.join(out, `${name}.captions.json`), JSON.stringify(caps, null, 1))
  }
  await browser.close()
  console.log(`完成：${out}`)
}

// ================= 各段 =================
// 作者输入的原话（四轮）
const R1 = `《我的合租室友是主播》：都市日常的互动小说。玩家刚搬进一套两居室；合租室友阿柚二十出头，是恐怖游戏主播，镜头前话多胆小爱尖叫，镜头外其实很内向。
开场深夜 23:10，阿柚在直播，给玩家发私信：外卖到门口了，求玩家帮她拿进来放到客厅茶几上，千万别敲她的门。
落地：阿柚、开场、一个好感变量，和一个像微信的私信页（参照附图：顶部是名字和红点「直播中」，两边带头像的气泡，底部输入框和绿色「发送」）。`
const R2 = `1. 增加客厅场景页（开局就在客厅）：竖屏背景图，深夜的合租客厅，暖色落地灯，矮茶几在画面中下方、上面是空的，右边阿柚的房门关着、门缝透出直播的蓝光。背景铺满手机屏幕。
2. 右下角一个圆形的手机按钮，点开是拿在手里的手机：后面是压暗的客厅，上方「收起手机」点了回到客厅；手机里有状态栏（游戏时间）、私信页就显示在这个手机里。开场时手机是打开的，停在阿柚的私信。`
const R3 = `客厅的茶几上增加一个交互按钮「🥡 放下夜宵」，点击后桌子上出现夜宵`
const R4 = `增加一个卧室场景，从客厅可以回到卧室，在卧室里有【休息】的交互按钮，点击后时间来到1小时后。如果帮阿柚拿了外卖，那么阿柚会私信约玩家到客厅一起吃夜宵
回到客厅的时候可以看到阿柚的立绘，阿柚需要有几张表情差分，出现对话框玩家可以直接和阿柚聊天，阿柚会随着变量切换表情差分（平常 / 大笑 / 害羞），主持人按她当下的情绪改这个变量。
聊到她道谢、互道晚安，主持人用结局「一起吃的夜宵」收尾；玩家也可以点「🌙 吃完了，回房睡」结束。`

/** 编辑器里一轮：说给 Agent → 接受提案 → 看一个页面 → 保存 */
async function round(p, w, { title, text, files = [], after, page }) {
  await openEditor(p, w)
  await setMode(p, '逐条确认')
  await p.cap(title)
  await tell(p, text, files)
  await p.cap('Agent 提出修改，作者看 diff 接受')
  await p.shot('提案')
  await acceptAll(p)
  await p.waitForTimeout(1500)
  if (after) await after(p)
  const doc = await draftDoc(w)
  if (page) await showPage(p, page(doc), page.cap, '页面')
  await p.cap('保存')
  console.log('  ', await save(p))
  await p.waitForTimeout(1500)
}

const SEG = {
  async 1() {
    const p = await open('editor', { width: 1440, height: 900 })
    await p.goto(`${base}/#/`)
    await p.waitForTimeout(1500)
    await p.cap('第一轮 · 起草：首页写设想，附一张微信聊天的参考图')
    await p.locator('input[aria-label="选择设定集文件"]').setInputFiles([ref('参考-微信私信.jpg')])
    await p.waitForTimeout(1500)
    await p.getByLabel('剧本设想').click()
    await p.getByLabel('剧本设想').pressSequentially(R1.slice(0, 40), { delay: 25 })
    await p.getByLabel('剧本设想').fill(R1)
    await p.waitForTimeout(2000)
    await p.shot('首页设想')
    await p.getByRole('button', { name: '起草', exact: true }).click()
    await agentBox(p).waitFor({ timeout: 90_000 })
    await p.cap('Agent 起草：阿柚、开场、好感变量、私信页')
    await waitAgent(p, '起草')
    await p.shot('起草完成')
    const doc = await draftDoc(await findWork())
    await showPage(p, doc.pages.find((x) => x.kind === 'chat'), '起草出来的私信页，左边是实时预览', '私信页')
    await p.cap('保存，成为第一个版本')
    console.log('  ', await save(p))
    await p.waitForTimeout(2000)
  },

  async 2() {
    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    const scene = (d) => d.pages.find((x) => x.kind === 'scene')
    scene.cap = '客厅页：背景铺满，右下角是手机按钮'
    await round(p, w, { title: '第二轮 · 加客厅和手机', text: R2, page: scene })
    await play2()
  },
  '2p': () => play2(),

  async 3() {
    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    const scene = (d) => d.pages.find((x) => x.kind === 'scene' && /客厅/.test(x.name)) ?? d.pages.find((x) => x.kind === 'scene')
    scene.cap = '客厅页：茶几上的「放下夜宵」'
    await round(p, w, { title: '第三轮 · 茶几上加「放下夜宵」', text: R3, page: scene })
    await play3()
  },
  '3p': () => play3(),

  async 4() {
    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    const scene = (d) => d.pages.find((x) => x.kind === 'scene' && /卧室|房间/.test(x.name) && !/阿柚/.test(x.name))
    scene.cap = '新加的卧室页'
    await round(p, w, {
      title: '第四轮 · 卧室、下播邀约、当面聊天和表情差分',
      text: R4,
      page: scene,
      async after(p) {
        // 左栏依次点开阿柚的立绘
        const doc = await draftDoc(w)
        const faces = doc.assets.filter((a) => /立绘|表情|阿柚/.test(a.name) && !/背景/.test(a.name))
        if (faces.length) await p.cap('Agent 画的阿柚立绘和表情差分')
        for (const a of faces.slice(0, 4)) {
          await openEntity(p, a.name).catch(() => {})
          await p.waitForTimeout(1800)
        }
        if (faces.length) await p.shot('立绘')
      },
    })
    await play4()
  },
  '4p': () => play4(),
}

const phoneBtn = '[data-el*="phone"], [aria-label*="手机"], .phone-btn, .phone-button'

async function play2() {
  const g = await phonePlay()
  const { p } = g
  await g.open()
  await p.cap('开局：手机拿在手里，停在阿柚的私信')
  await p.shot('私信')
  await g.say('收到！我这就去门口拿')
  await p.shot('私信-回复')
  await p.cap('收起手机，回到客厅')
  await g.click(/收起/)
  await p.shot('客厅')
  await p.cap('点右下角的手机按钮，再拿出手机')
  await g.click(phoneBtn)
  await p.shot('拿出手机')
  await p.waitForTimeout(1500)
}

async function play3() {
  const g = await phonePlay()
  const { p } = g
  await g.open()
  await g.say('收到！我这就去门口拿')
  await p.cap('收起手机，回到客厅')
  await g.click(/收起/)
  await p.shot('客厅')
  await p.cap('点茶几上的「放下夜宵」')
  await g.click(/放下夜宵/)
  await p.cap('夜宵出现在茶几上')
  await p.shot('放下夜宵')
  await p.waitForTimeout(2500)
}

async function play4() {
  const g = await phonePlay()
  const { p } = g
  await g.open()
  await p.cap('从头玩：回阿柚，收起手机，放下夜宵')
  await g.say('收到！我这就去门口拿')
  await g.click(/收起/)
  await g.click(/放下夜宵/)
  await p.shot('客厅-一个人')
  await p.cap('回卧室')
  await g.click(/卧室|回房/)
  await p.shot('卧室')
  await p.cap('点「休息」：时间过去 1 小时')
  await g.click(/休息/)
  await g.settle()
  await p.cap('阿柚下播，私信约你到客厅吃夜宵')
  if (!(await g.frame().getByText(/收起/).count())) await g.click(phoneBtn).catch(() => {})
  await p.waitForTimeout(2500)
  await p.shot('私信邀约')
  await g.click(/收起/).catch(() => {})
  await p.cap('回到客厅：阿柚在这里，直接和她说话')
  await g.click(/客厅/)
  await p.shot('客厅-阿柚')
  const lines = ['你今天直播玩的什么呀，隔着门都听到你尖叫了', '哈哈哈你叫得比游戏里的鬼还吓人', '其实你镜头外挺安静的，我还挺喜欢这样的你', '谢谢你的夜宵，那我先去睡啦，晚安']
  for (const [i, t] of lines.entries()) {
    await g.say(t)
    console.log('  变量:', JSON.stringify(g.vars()))
    await p.shot(`当面聊-${i + 1}`)
    if (g.ended()) break
  }
  await g.settle(30_000)
  if (!g.ended()) {
    await p.cap('点「吃完了，回房睡」结束')
    await g.click(/回房睡|吃完了/).catch(() => {})
    await g.settle(30_000)
  }
  await p.cap('结局：一起吃的夜宵')
  await p.waitForTimeout(3000)
  await p.shot('结局')
  await p.waitForTimeout(3000)
}

try {
  if (!SEG[seg]) throw new Error(`没有第 ${seg} 段`)
  await SEG[seg]()
} catch (e) {
  console.error(e)
  for (const { page, name } of contexts) await page.screenshot({ path: path.join(out, `${name}-失败.png`) }).catch(() => {})
  process.exitCode = 1
} finally {
  await finish()
}
