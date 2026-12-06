// 录屏：从零创作《我的合租室友是主播》，全程用真实模型。编辑器 1440×900 录一段，试玩在 390×844 手机宽度另录一段。
// 画面底部有一行字幕说明这一步在做什么。
//
// 准备（独立数据库，不碰 studio.db）：
//   pnpm --filter web build
//   TRPG_DB=$PWD/data/roommate-rec.db PORT=8798 pnpm --filter web exec tsx server/tools/record-server.ts
//   第一次启动后把模型设置复制进去：sqlite3 data/roommate-rec.db "attach 'data/roommate-dev.db' as src; insert or replace into main.settings select * from src.settings"
//
// 分段跑，每段是作品的一个版本，录像和截图在 data/record-make/<段>/：
//   node scripts/record/roommate-make.mjs 1   初始版：首页一句话起草（私信、阿柚、开场），保存，试玩一句
//   node scripts/record/roommate-make.mjs 2   修改 1：Agent 加客厅、入口、放下夜宵（逐条确认）；手机宽度：私信 → 客厅 → 回私信
//   node scripts/record/roommate-make.mjs 3   局部调整：按钮改成茶几热区；中途手改草稿 → 草稿已变 → 基于当前草稿重新生成；重跑流程
//   node scripts/record/roommate-make.mjs 4   结局：下播后约到客厅当面吃夜宵聊天
//   node scripts/record/roommate-make.mjs 5   修改 2：世界书「阿柚以前养过的猫」，命中和未命中
import { mkdirSync, readdirSync, renameSync } from 'node:fs'
import path from 'node:path'

import { chromium } from '@playwright/test'

const base = process.env.BASE ?? 'http://localhost:8798'
const seg = process.argv[2]
const out = path.resolve('data/record-make', seg)
mkdirSync(out, { recursive: true })

const api = async (p, init) => {
  const r = await fetch(`${base}/api${p}`, { headers: { 'content-type': 'application/json' }, ...init })
  if (!r.ok) throw new Error(`${p}: HTTP ${r.status} ${await r.text()}`)
  return r.json()
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** 录屏里做出来的作品：除了自带的示例模组，最新建的那个 */
const findWork = async () => (await api('/works')).filter((w) => w.title !== '渡口夜灯').sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
const headDoc = async (w) => (await api(`/works/${w.id}/versions/${w.head}`)).doc

// 字幕：固定在画面底部的一行字
const CAPTION = () => {
  const mk = () => {
    if (document.getElementById('rec-cap')) return
    const d = document.createElement('div')
    d.id = 'rec-cap'
    // 手机上放顶部：页面的输入框、返回按钮都在底部
    d.style.cssText = (innerWidth < 600 ? 'top:10px;font-size:13px;' : 'bottom:14px;font-size:15px;') + 'position:fixed;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:92vw;padding:8px 16px;border-radius:10px;background:rgba(0,0,0,.78);color:#fff;font-weight:600;line-height:1.5;font-family:-apple-system,"PingFang SC",sans-serif;pointer-events:none;text-align:center;display:none'
    document.body.appendChild(d)
  }
  window.__cap = (t) => {
    mk()
    const d = document.getElementById('rec-cap')
    d.textContent = t
    d.style.display = t ? 'block' : 'none'
  }
  document.addEventListener('DOMContentLoaded', mk)
}

const browser = await chromium.launch()
const contexts = []
async function open(name, viewport, mobile = false) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, isMobile: mobile, hasTouch: mobile, recordVideo: { dir: out, size: viewport } })
  await ctx.addInitScript(CAPTION)
  const page = await ctx.newPage()
  contexts.push({ name, ctx, page })
  let n = 0
  page.cap = async (t) => {
    console.log(`[${name}] ${t}`)
    await page.evaluate((x) => window.__cap?.(x), t).catch(() => {})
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
/** 等 Agent 这一轮做完：先等它开始（停止按钮出现），再等停止按钮消失 */
async function waitAgent(p, label = 'Agent') {
  const stop = p.locator('button[aria-label="停止"]')
  await stop.first().waitFor({ timeout: 90_000 }).catch(() => {})
  const t0 = Date.now()
  while ((await stop.count()) > 0) {
    if (Date.now() - t0 > 20 * 60_000) throw new Error(`${label} 超过 20 分钟还没做完`)
    await p.waitForTimeout(2000)
  }
  console.log(`  ${label} 用时 ${Math.round((Date.now() - t0) / 1000)}s`)
  await p.waitForTimeout(1500)
}
async function tell(p, text) {
  await agentBox(p).fill(text)
  await p.waitForTimeout(800)
  await p.getByRole('button', { name: '发送' }).click()
  await waitAgent(p)
}
/** 把所有待审阅的提案逐份接受 */
async function acceptAll(p) {
  for (let i = 0; i < 12; i++) {
    const btn = p.getByTestId('changeset').getByRole('button', { name: '全部接受' }).and(p.locator(':enabled'))
    if (!(await btn.count())) break
    await btn.first().scrollIntoViewIfNeeded()
    await p.waitForTimeout(700)
    await btn.first().click()
    await p.waitForTimeout(1500)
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
/** 左栏点一个条目：有未保存修改时名字前面多一个圆点（title 也算进按钮名字），按结尾匹配 */
const openEntity = (p, name) =>
  p
    .getByRole('navigation', { name: '实体' })
    .getByRole('button', { name: new RegExp(`(^|\\s)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })
    .first()
    .click()
async function openEditor(p, w) {
  await p.goto(`${base}/#/w/${w.id}`)
  await agentBox(p).waitFor()
  await p.waitForTimeout(1000)
}

// ---------- 试玩（手机宽度，编辑器里开的试玩：带创作者视角） ----------
async function phonePlay(version) {
  const w = await findWork()
  const doc = (await api(`/works/${w.id}/versions/${version}`)).doc
  const inv = doc.investigators[0]?.id
  const save = (await api(`/works/${w.id}/saves`, { method: 'POST', body: JSON.stringify({ version, investigators: [inv] }) })).id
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
      await p.waitForTimeout(2500)
    },
    async say(text) {
      const before = await turns()
      const box = frame().locator('input:visible, textarea:visible').first()
      await box.click()
      await box.fill('')
      await box.pressSequentially(text, { delay: 40 })
      await box.press('Enter')
      for (let i = 0; i < 180; i++) {
        const s = await api(`/play/${save}`)
        if (!s.running && s.turns.length > before) break
        await p.waitForTimeout(1000)
      }
      await p.waitForTimeout(2500)
    },
    async click(sel) {
      await frame().locator(sel).locator('visible=true').first().click()
      await p.waitForTimeout(2000)
    },
    /** 打开「创作者视角」截本轮上下文，再关上 */
    async context(label) {
      const cap = await p.evaluate(() => document.getElementById('rec-cap')?.textContent ?? '')
      await p.evaluate(() => window.__cap?.(''))
      await p.getByRole('button', { name: '创作者视角' }).click()
      await p.waitForTimeout(800)
      // 滚到「带上的事件」和世界书判定那里
      await p.locator('.bsheet').getByText(/上次对话之后发生的事|世界书/).first().scrollIntoViewIfNeeded().catch(() => {})
      await p.waitForTimeout(600)
      await p.shot(label)
      await p.waitForTimeout(1500)
      await p.locator('.scrim.open').click({ position: { x: 20, y: 20 } })
      await p.waitForTimeout(500)
      await p.evaluate((t) => window.__cap?.(t), cap)
    },
  }
  return g
}

async function finish() {
  for (const { name, ctx, page } of contexts) {
    const v = page.video()
    await ctx.close()
    if (v) renameSync(await v.path(), path.join(out, `${name}.webm`))
  }
  await browser.close()
  for (const f of readdirSync(out)) if (f.endsWith('.webm') && !contexts.some((c) => `${c.name}.webm` === f)) console.log('（多余的录像）', f)
  console.log(`完成：${out}`)
}

// ================= 各段 =================
const IDEA = `《我的合租室友是主播》：都市日常的互动小说。玩家是刚搬进城东一套两居室的上班族「小林」；合租室友阿柚二十出头，是个恐怖游戏主播，镜头前话多胆小爱尖叫，镜头外其实很内向。
开场是深夜 23:10，阿柚正在直播，给玩家发私信：外卖到门口了，求玩家帮她拿进来放到客厅桌上，千万别敲她的门（弹幕会疯）。玩家从和阿柚的私信开始，可以一直和她聊下去。
先只做初始版：一个仿手机聊天软件的私信页面、阿柚、开场、一个好感变量。不要套规则包，先不要做别的页面和场景。`

const SEG = {
  async 1() {
    const p = await open('editor', { width: 1440, height: 900 })
    await p.goto(`${base}/#/`)
    await p.waitForTimeout(1500)
    await p.cap('第 1 段 · 新建作品：在首页写一句设想，Agent 起草初始版')
    await p.getByLabel('剧本设想').click()
    await p.getByLabel('剧本设想').pressSequentially(IDEA.slice(0, 60), { delay: 25 })
    await p.getByLabel('剧本设想').fill(IDEA)
    await p.shot('首页设想')
    await p.getByRole('button', { name: '起草', exact: true }).click()
    await agentBox(p).waitFor({ timeout: 60_000 })
    await p.cap('Agent 读空白作品，起草私信页、阿柚、开场和好感变量（自动模式：提案直接进草稿，作者点「保存」才成为版本）')
    await waitAgent(p, '起草')
    await p.shot('起草完成')
    const w = await findWork()
    const doc = (await api(`/works/${w.id}/workspace`).then((s) => api(`/sessions/${s.id}`))).doc
    const dm = doc.pages.find((x) => x.kind === 'chat')
    if (dm) {
      await openEntity(p, dm.name)
      await p.waitForTimeout(2500)
      await p.cap(`草稿里的私信页「${dm.name}」：左边沙箱预览，右边 HTML`)
      await p.shot('私信页')
    }
    await p.cap('点「保存」：草稿成为一个不可变版本')
    console.log('  ', await save(p))
    await p.shot('保存后')
    await p.cap('编辑器里「▶ 试玩」：开一局，和阿柚说一句')
    await p.getByRole('button', { name: /▶ 试玩/ }).click()
    const dlg = p.getByRole('dialog', { name: '开始试玩' })
    const name = dlg.getByLabel(/的名字/)
    if (await name.isVisible().catch(() => false)) await name.fill('小林')
    await dlg.getByRole('button', { name: '开始', exact: true }).click()
    await p.waitForURL(/#\/play\//)
    await p.waitForTimeout(3000)
    const fr = p.frameLocator('iframe.pageframe:not(.pageframe-leaving)')
    const box = fr.locator('input:visible, textarea:visible').first()
    await box.click()
    await box.pressSequentially('收到！我这就去门口拿，你安心直播', { delay: 40 })
    await box.press('Enter')
    await p.cap('主持人（真实模型）扮演阿柚回复；右侧是创作者视角：本轮实际发给模型的上下文')
    await p.waitForTimeout(25_000)
    await p.shot('试玩-第一句')
    await p.waitForTimeout(3000)
  },

  async 2() {
    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    await openEditor(p, w)
    await p.cap('第 2 段 · 修改 1：让 Agent 加一个能互动的客厅（逐条确认模式：每份提案作者审阅后才进草稿）')
    await setMode(p, '逐条确认')
    await tell(p, '加一个能互动的客厅页面：竖屏背景图（深夜的合租客厅，暖色落地灯，矮茶几在画面中下方，阿柚的房门关着、门缝透出直播的蓝光，茶几上是空的）。页面上有一个「放下夜宵」按钮，点了以后记下夜宵已经放下，阿柚回到私信能看到一行提示「你把夜宵放在了客厅桌上」，只能放一次，而且只能玩家自己在客厅点，主持人不能替玩家做。客厅要有回私信的入口，私信页顶部也加一个去客厅的入口。')
    await p.cap('Agent 读作品、生成背景图、提出修改：作者在提案卡上看 diff，决定是否接受')
    await p.shot('提案')
    await acceptAll(p)
    await p.shot('接受后')
    const doc = (await api(`/works/${w.id}/workspace`).then((s) => api(`/sessions/${s.id}`))).doc
    const lr = doc.pages.find((x) => x.kind === 'scene')
    if (lr) {
      await openEntity(p, lr.name)
      await p.waitForTimeout(3000)
      await p.cap(`接受后的客厅页「${lr.name}」：独立的布局、背景图和按钮`)
      await p.shot('客厅页')
    }
    console.log('  ', await save(p))
    await p.cap('保存成新版本，接着在手机宽度下试玩')
    await p.waitForTimeout(2000)
    await playSnack('v2-按钮')
  },

  async 3() {
    const w = await findWork()
    const doc = await headDoc(w)
    const lr = doc.pages.find((x) => x.kind === 'scene')
    const act = doc.actions[0]
    const p = await open('editor', { width: 1440, height: 900 })
    await openEditor(p, w)
    await setMode(p, '逐条确认')
    await p.cap('第 3 段 · 局部调整：在客厅预览里点选「放下夜宵」按钮，交给 Agent')
    await openEntity(p, lr.name)
    await p.waitForTimeout(3000)
    const pv = p.frameLocator('.pageedit-phone iframe')
    await pv.locator(`[data-action="${act.id}"]`).locator('visible=true').first().click()
    await p.waitForTimeout(1200)
    await p.getByRole('button', { name: '@ 交给 Agent' }).click()
    await p.shot('选中按钮')
    await agentBox(p).fill('把「放下夜宵」从按钮改成茶几桌面上的热区：玩家直接点桌面就放下夜宵，还是用同一个动作，不要新建动作。热区平时只有淡淡的高亮提示，放过之后不再响应。背景是铺满的，热区要跟着图走，手机上不同宽度都要压在茶几上。')
    await p.getByRole('button', { name: '发送' }).click()
    await waitAgent(p, '热区')
    await p.shot('热区提案')
    // 失败与恢复：提案待审时作者自己改了按钮文字
    await p.cap('提案待审时，作者在 HTML 里手改了按钮的文字并点「应用」……')
    const code = p.getByLabel('页面 HTML')
    const html = await code.inputValue()
    const btnText = (await pv.locator(`[data-action="${act.id}"]`).first().innerText()).trim()
    const changed = btnText && html.includes(btnText) ? html.replace(btnText, btnText.replace('放下夜宵', '把夜宵放桌上')) : html
    if (changed === html) console.log('  ⚠ 没找到按钮文字，失败演示可能不成立：', btnText)
    await code.fill(changed)
    await p.waitForTimeout(800)
    await p.getByRole('button', { name: /^应用/ }).click()
    await p.waitForTimeout(2500)
    await p.cap('……提案改的正是这一段：提案卡变红「提案之后草稿变了」，不能照原样应用（接口返回 409），草稿不动')
    await p.getByTestId('changeset-problem').last().scrollIntoViewIfNeeded().catch(() => {})
    await p.shot('草稿已变')
    await p.waitForTimeout(3000)
    await p.cap('点「基于当前草稿重新生成」：旧提案作废，原因发给 Agent，它重新读页面再提')
    await p.getByRole('button', { name: '基于当前草稿重新生成' }).last().click()
    await waitAgent(p, '重新生成')
    await p.shot('重新生成的提案')
    await acceptAll(p)
    await p.waitForTimeout(3000)
    await p.cap('接受后：热区压在茶几上，还是同一个动作')
    await p.shot('热区')
    console.log('  ', await save(p))
    await playSnack('v3-热区')
  },

  async 5() {
    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    await openEditor(p, w)
    await setMode(p, '逐条确认')
    await p.cap('第 5 段 · 修改 2：让 Agent 加一条带使用条件的世界书')
    await tell(p, '加一条世界书「阿柚以前养过的猫」：阿柚大学时养过一只三花猫，叫年糕。全职直播以后搬家，房东不让养，只好把年糕送回老家给妈妈，现在只能视频看它；有一次年糕踩着键盘把她的直播关了。这条只给主持人看，而且只在两个人在客厅一起吃夜宵之后、玩家这一句提到猫（猫、养猫、三花、小猫、宠物）时才告诉主持人；没到吃夜宵、或者没聊到猫，都不要注入。')
    await p.cap('Agent 提出一条新增：内容、触发词、使用条件、扫描范围；作者审阅后接受')
    await p.shot('提案')
    await acceptAll(p)
    await p.waitForTimeout(1500)
    console.log('  ', await save(p))
    await showLore(p)
  },

  /** 补录：在左栏打开那条世界书 */
  async '5e'() {
    const p = await open('editor', { width: 1440, height: 900 })
    await openEditor(p, await findWork())
    await showLore(p)
  },

  async 4() {

    const w = await findWork()
    const p = await open('editor', { width: 1440, height: 900 })
    await openEditor(p, w)
    await setMode(p, '逐条确认')
    await p.cap('第 4 段 · 今晚的结局：下播后约到客厅，当面吃夜宵聊天')
    await tell(p, '加今晚的结局。阿柚 01:00 下播。为了不用干等，客厅加一个「回房间等她下播」的入口，玩家点了时间直接到 01:00（只能玩家自己点，主持人不能代做）。下播时如果夜宵已经放下，她私信约玩家到客厅一起吃夜宵；玩家回到客厅后她也从房间出来，两个人在客厅面对面聊天（客厅页上要能直接说话，看得到对话），聊得差不多时由主持人收尾，结局「一起吃的夜宵」。如果夜宵没放，她发一句晚安就睡了，结局「各自的夜晚」。改完自己试玩一遍两条线再告诉我。')
    await p.cap('Agent 加触发器、动作和客厅里的对话，自己试玩两条线；作者逐份审阅')
    await p.shot('提案')
    await acceptAll(p)
    await p.waitForTimeout(2000)
    await p.shot('接受后')
    console.log('  ', await save(p))
  },
}

/** 手机宽度：私信 → 客厅放下夜宵 → 回私信，看事件和本轮上下文 */
async function playSnack(tag) {
  const w = await findWork()
  const g = await phonePlay(w.head)
  const { p, doc } = g
  const dm = doc.pages.find((x) => x.kind === 'chat')
  const lr = doc.pages.find((x) => x.kind === 'scene')
  const act = doc.actions[0]
  await g.open()
  await p.cap(`试玩 v${w.head}：从和阿柚的私信开始`)
  await p.shot(`${tag}-私信`)
  await g.say('收到！我这就去门口拿')
  // 入口可能写页面 id，也可能写地点 id（走到客厅这个地点，画面就是它的场景页）
  await g.click(lr.place ? `[data-goto="${lr.id}"], [data-goto="${lr.place}"]` : `[data-goto="${lr.id}"]`)
  await p.cap('从私信的入口进客厅')
  await p.shot(`${tag}-客厅`)
  await g.click(`[data-action="${act.id}"]`)
  await p.cap('点一下：动作由引擎执行（不经过模型），客厅立刻变化')
  await p.shot(`${tag}-放下夜宵`)
  await g.click(`[data-goto="${dm.id}"]`)
  await p.cap('回到私信：这件事作为一行提示出现在对话里')
  await p.shot(`${tag}-回私信`)
  await g.say('放好啦，下播记得吃')
  await p.cap('阿柚的回复用上了这件事；打开创作者视角看本轮上下文')
  await p.shot(`${tag}-阿柚回复`)
  await g.context(`${tag}-本轮上下文`)
}

/** 左栏「世界书」展开（没展开才点），打开最新那条 */
async function showLore(p) {
  const lore = (await headDoc(await findWork())).lore.at(-1)
  const group = p.getByRole('navigation', { name: '实体' }).locator('button[aria-expanded]', { hasText: '世界书' })
  if ((await group.getAttribute('aria-expanded')) === 'false') await group.click()
  await p.waitForTimeout(800)
  await openEntity(p, lore.title)
  await p.waitForTimeout(1500)
  await p.cap(`最终版里定位到「世界书 → ${lore.title}」：触发词、使用条件、扫描范围都能直接看和改`)
  await p.shot('世界书条目')
  await p.waitForTimeout(3000)
}

/** 等引擎和主持人把排队的事做完（触发器、主动消息） */
async function settle(g, ms = 120_000) {
  const t0 = Date.now()
  await g.p.waitForTimeout(2500)
  while (Date.now() - t0 < ms) {
    const s = await api(`/play/${g.save}`)
    if (!s.running) break
    await g.p.waitForTimeout(1000)
  }
  await g.p.waitForTimeout(2500)
}

/** 第 4 段的手机试玩：放下夜宵 → 回房间等 → 01:00 私信邀约 → 去客厅当面聊 → 结局 */
async function playEnding(tag, extra) {
  const w = await findWork()
  const g = await phonePlay(w.head)
  const { p } = g
  await g.open()
  if (extra?.first) await extra.first(g)
  await p.cap(`试玩 v${w.head}：先帮她把夜宵放到客厅`)
  await g.say('收到！我这就去门口拿')
  await g.click('[data-goto="living-room"], [data-goto="start"]')
  await g.click('[data-action="put-snack"]')
  await p.shot(`${tag}-放下夜宵`)
  await p.cap('点「回房间等她下播」：玩家走回自己房间，时间直接到 01:00')
  await g.click('[data-action="wait-in-room"]')
  await settle(g)
  await p.cap('01:00 触发器：夜宵放下了 → 阿柚下播后发私信约你（引擎到点执行，主持人写这条消息）')
  await p.shot(`${tag}-下播`)
  await g.click('[data-goto="dm-ayou"]')
  await p.shot(`${tag}-私信邀约`)
  if (extra?.dm) await extra.dm(g)
  await g.click('[data-el="close-phone"]')
  await p.cap('收起手机，去客厅：阿柚也从房间出来了')
  await g.click('[data-action="go-living-night"]')
  await p.shot(`${tag}-客厅见面`)
  await p.cap('在客厅面对面聊天：同一个主持人，现在是当面说话')
  if (extra?.talk) await extra.talk(g)
  else {
    await g.say('你今天直播玩的什么呀，隔着门都听到你尖叫了')
    await p.shot(`${tag}-当面聊-1`)
    await g.say('下次外卖到了直接私信我就行，别客气')
    await p.shot(`${tag}-当面聊-2`)
  }
  await g.context(`${tag}-本轮上下文`)
  await settle(g, 30_000)
  await p.shot(`${tag}-最后`)
  return g
}

// 只重录手机试玩（编辑器那段已经录好）
SEG['4p'] = () => playEnding('v5-结局')
SEG['5p'] = () =>
  playEnding('v6-世界书', {
    async first(g) {
      await g.p.cap('还没吃夜宵：在私信里问猫 → 世界书「阿柚以前养过的猫」不进上下文（使用条件不满足）')
      await g.say('对了，你喜欢猫吗？楼下好像有只三花')
      await g.p.shot('v6-私信问猫')
      await g.context('v6-上下文-未命中-条件不满足')
    },
    async talk(g) {
      await g.p.cap('吃夜宵时问猫 → 命中：条件满足，这一句里有「猫」')
      await g.say('你以前养过猫吗？总觉得你会很喜欢猫')
      await g.p.shot('v6-当面问猫')
      await g.context('v6-上下文-命中')
      await g.p.cap('接着聊别的 → 未命中：这一句没有触发词')
      await g.say('今天直播玩的什么游戏呀，隔着门都听到你尖叫了')
      await g.p.shot('v6-当面聊别的')
      await g.context('v6-上下文-未命中-没有触发词')
    },
  })
SEG['2p'] = () => playSnack('v2-按钮')
SEG['3p'] = () => playSnack('v3-热区')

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
