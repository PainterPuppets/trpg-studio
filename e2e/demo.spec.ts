import { type APIRequestContext, expect, type Page, test } from '@playwright/test'

// 首页是作品列表；演示作品是首次启动时自动建的那个（列表按创建时间倒序，取最早的）
const openDemo = async (page: Page) => {
  await page.goto('/')
  await page.getByRole('link', { name: /^渡口夜灯/ }).last().click()
  await expect(page.getByRole('button', { name: '模组总览' })).toBeVisible()
}
const demoId = async (request: APIRequestContext) => ((await (await request.get('/api/works')).json()) as { id: string; title: string }[]).filter((w) => w.title === '渡口夜灯').at(-1)!.id

// mock 模式下的完整演示：Agent 改 NPC → 接受到草稿 → 试玩草稿（船工两次见面，关系表）→ 合并到主线
test('渡口夜灯：编辑 → 草稿试玩 → 关系表 → 合并', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '葛老四', exact: true }).click()
  await expect(page.getByLabel('仅 KP 与 AI 可见')).toContainText('嘴硬、怕事')

  // Agent 提案 → 接受到草稿
  await page.getByLabel('给 Agent 的消息').fill('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影')
  await page.getByRole('button', { name: '发送' }).click()
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('葛老四')
  await expect(cs.locator('ins')).toContainText('只有把水灾记录拿给他看')
  await cs.getByRole('button', { name: '全部接受到草稿' }).click()
  await expect(page.getByTestId('draftbar')).toContainText('1 个实体有改动')

  // 试玩草稿
  await page.getByRole('button', { name: '▶ 试玩草稿' }).click()
  await page.getByLabel('骰子种子（可选，填了就能复现）').fill('seed-1')
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByText('试玩 草稿「')).toBeVisible()

  // 引擎拒绝：铜铃不在身边
  await page.getByRole('textbox', { name: '行动' }).fill('我想把那只铜铃拿过来')
  await page.getByRole('button', { name: '行动', exact: true }).click()
  await expect(page.getByTestId('story')).toContainText('并不在你身上')
  await expect(page.getByTestId('kpstrip')).toContainText('拒绝')

  await page.getByRole('button', { name: '→ 出门 · 青石老街' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('青石老街')
  await page.getByRole('button', { name: '→ 渡口' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('渡口')
  await expect(page.getByTestId('npc')).toContainText('葛老四')

  await page.getByRole('textbox', { name: '行动' }).fill('和船工聊聊')
  await page.getByRole('button', { name: '行动', exact: true }).click()
  await expect(page.getByTestId('roll').last()).toContainText('说服')
  await expect(page.getByTestId('relations')).toContainText('葛老四')

  // 离开再回来：他认得你
  await page.getByRole('button', { name: '→ 青石老街' }).click()
  await page.getByRole('button', { name: '→ 渡口' }).click()
  await expect(page.getByTestId('story').locator('p').last()).toContainText('认出了你')
  await expect(page.getByTestId('npc')).toContainText('认识')

  // 回编辑器 → 合并
  await page.getByRole('button', { name: '回到编辑器' }).click()
  await page.getByRole('button', { name: '合并到主线…' }).click()
  await expect(page.getByTestId('merge')).toContainText('葛老四')
  await page.getByRole('button', { name: '合并为 v2' }).click()
  await expect(page.getByText('v2 相对 v1 的改动')).toBeVisible()
})

test('守夜 → 喊名字 → 交谈 → 结局（固定种子）', async ({ page, request }) => {
  const work = await demoId(request)
  // 找一个幸运检定会成功的种子
  let saveId = ''
  for (let i = 0; i < 30 && !saveId; i++) {
    const { id } = await (await request.post(`/api/works/${work}/saves`, { data: { investigators: ['lin-zhiyuan'], seed: `night-${i}` } })).json()
    const r = await (await request.post(`/api/play/${id}/turn`, { data: { input: '今晚守着渡口' } })).json()
    if (r.view.players[0].scene.npcs.some((n: { id: string }) => n.id === 'wet-figure')) saveId = id
  }
  expect(saveId).not.toBe('')
  await page.goto(`/#/play/${saveId}`)
  // 认出之前只看得到「人影」
  await expect(page.getByTestId('npc').filter({ hasText: '人影' })).toBeVisible()
  await expect(page.getByTestId('npc').filter({ hasText: '阿水' })).toHaveCount(0)
  // 推荐行动默认收起，点按钮才生成
  const suggest = async (option: string) => {
    await page.getByRole('button', { name: '推荐行动', exact: true }).click()
    await page.getByLabel('推荐行动', { exact: true }).getByRole('button', { name: option, exact: true }).click()
  }
  await suggest('喊出「阿水」')
  await expect(page.getByTestId('scene-name')).toHaveText('半沉的河伯庙')
  await expect(page.getByTestId('story')).toContainText('你认得我爹？')
  await suggest('问他老韩去了哪里')
  await expect(page.getByRole('button', { name: '行动', exact: true })).toBeVisible()
  await suggest('答应熄掉渡口的灯')
  await expect(page.getByTestId('ending')).toContainText('熄灯')
  await expect(page.getByTestId('relations')).toContainText('阿水')
})

test('对话交互：发送即清空、气泡、重新生成、编辑、回退、侧栏收起', async ({ page, request }) => {
  const work = await demoId(request)
  const { id } = await (await request.post(`/api/works/${work}/saves`, { data: { investigators: ['lin-zhiyuan'], seed: 'chat-ux' } })).json()
  await page.goto(`/#/play/${id}`)
  const box = page.getByRole('textbox', { name: '行动' })
  await box.fill('出门去青石老街')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect(page.getByTestId('you').last()).toHaveText('出门去青石老街')
  await expect(page.getByTestId('scene-name')).toHaveText('青石老街')
  await expect(page.getByTestId('story')).toContainText('来到 · 青石老街')

  await box.fill('去渡口')
  await page.getByRole('button', { name: '行动', exact: true }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('渡口')
  await box.fill('和船工聊聊')
  await box.press('Enter')
  const roll = page.getByTestId('roll').last()
  await expect(roll).toContainText('说服')
  const before = await roll.textContent()

  // 重新生成：同一回合重来，骰子不变
  await page.getByRole('button', { name: '↻ 重新生成' }).click()
  await expect(page.getByRole('button', { name: '↻ 重新生成' })).toBeVisible()
  await expect(page.getByTestId('roll').last()).toHaveText(before!)
  await expect(page.getByTestId('you')).toHaveCount(3)

  // 编辑最后一段叙述
  await page.getByRole('button', { name: '✎ 编辑' }).last().click()
  await page.getByLabel('编辑叙述').fill('船工眯起眼睛打量你。')
  await page.getByRole('button', { name: '保存' }).click()
  await expect(page.getByTestId('story')).toContainText('船工眯起眼睛打量你。')
  await expect(page.getByText('已编辑')).toBeVisible()

  // 回到第 1 回合结束时
  await page.getByRole('button', { name: '⟲ 回到这里' }).nth(1).click()
  await page.getByRole('button', { name: '确认回到这里' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('青石老街')
  await expect(page.getByTestId('you')).toHaveCount(1)

  // 两侧栏收起
  await page.getByRole('button', { name: '收起左栏' }).click()
  await expect(page.getByTestId('scene-name')).toHaveCount(0)
  await page.getByRole('button', { name: '展开左栏' }).click()
  await expect(page.getByTestId('scene-name')).toBeVisible()
  await page.getByRole('button', { name: '收起右栏' }).click()
  await expect(page.getByRole('button', { name: '展开右栏' })).toBeVisible()
  await page.screenshot({ path: 'test-results/play-chat.png', fullPage: true })
})

test('默认车卡开局；导入导出对话框；老韩屋子的后窗要先发现才能翻出去', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '导入导出' }).click()
  const dlg = page.getByRole('dialog', { name: '导入导出' })
  const [dl] = await Promise.all([page.waitForEvent('download'), dlg.getByRole('link', { name: /下载 v\d+ 的 zip/ }).click()])
  expect(dl.suggestedFilename()).toMatch(/^渡口夜灯-v\d+\.zip$/)
  await dlg.getByRole('button', { name: '关闭' }).click()

  await page.getByRole('button', { name: /▶ 试玩/ }).click()
  await page.getByRole('checkbox', { name: '林之远' }).uncheck()
  await page.getByRole('checkbox', { name: '侦查系' }).check()
  await page.getByLabel('侦查系的名字').fill('阿兰')
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByText('阿兰').first()).toBeVisible()

  const box = page.getByRole('textbox', { name: '行动' })
  await box.fill('去老韩的屋子')
  await box.press('Enter')
  await expect(page.getByTestId('scene-name')).toHaveText('老韩的屋子')
  await expect(page.getByRole('button', { name: /翻窗出去/ })).toHaveCount(0)
  await box.fill('搜查屋子，顺便检查后窗')
  await box.press('Enter')
  await expect(page.getByTestId('story')).toContainText('发现出口 · 翻窗出去 · 渡口')
  await expect(page.getByRole('button', { name: '→ 翻窗出去 · 渡口' })).toBeVisible()
})

test('模型设置：添加服务商，key 不回显，顶栏显示当前模型', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '模型设置' }).first().click()
  const dlg = page.getByRole('dialog', { name: '模型设置' })
  await dlg.getByLabel('添加服务商').selectOption({ label: 'Ollama（本地） · 本地服务不需要 key' })
  await dlg.locator('input[type=password]').fill('sk-e2e-secret-9999')
  await dlg.getByRole('button', { name: '保存' }).click()
  await expect(dlg.getByText('key sk-…9999')).toBeVisible()
  await expect(dlg.getByText('sk-e2e-secret-9999')).toHaveCount(0)
  await expect(dlg.getByText('TRPG_MOCK=1')).toBeVisible()
  await page.screenshot({ path: 'test-results/settings.png' })
})

test('Agent 面板：发送即清空、乐观气泡、生成中可继续输入、Shift+Enter、草稿保留', async ({ page }) => {
  await openDemo(page)
  // 把请求卡住：验证「还没回复时」的状态（mock 模型回得太快，不卡住看不出问题）
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/chat/stream', async (route) => {
    await gate
    await route.continue()
  })
  const box = page.getByLabel('给 Agent 的消息')
  await box.fill('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect(page.getByTestId('agent-user').last()).toContainText('让葛老四更难开口')
  await expect(page.getByTestId('agent-pending')).toContainText('在想')
  await expect(page.getByRole('button', { name: '停止' })).toBeVisible()
  // 生成中照样能写下一条
  await box.fill('下一条')
  await expect(box).toHaveValue('下一条')
  release()
  await expect(page.getByTestId('changeset')).toContainText('葛老四')
  await expect(page.getByTestId('agent-pending')).toHaveCount(0)
  await expect(page.getByTestId('agent-user')).toHaveCount(1)
  await expect(box).toHaveValue('下一条')
  await expect(page.getByText('读了')).toBeVisible()
  // Shift+Enter 换行，不发送
  await box.press('Shift+Enter')
  await expect(box).toHaveValue('下一条\n')
  // 草稿刷新后还在
  await page.reload()
  await expect(page.getByLabel('给 Agent 的消息')).toHaveValue('下一条\n')
  await page.screenshot({ path: 'test-results/agent-panel.png' })
})

test('Agent 面板：跑的时候切到主线，结果不会把视图拉回会话；停止时没送达的消息还回输入框', async ({ page }) => {
  await openDemo(page)
  let release!: () => void
  let gate = new Promise<void>((r) => (release = r))
  await page.route('**/chat/stream', async (route) => {
    await gate
    await route.continue().catch(() => {})
  })
  const box = page.getByLabel('给 Agent 的消息')
  await box.fill('加一个 NPC：药铺的孙婆婆，在青石老街')
  await box.press('Enter')
  await expect(page.getByTestId('agent-pending')).toBeVisible()
  await expect(page.getByTestId('draftbar')).toBeVisible()
  // 切回主线
  await page.getByTestId('draftbar').getByRole('button', { name: '回到主线' }).click()
  await expect(page.getByTestId('draftbar')).toHaveCount(0)
  release()
  await page.waitForTimeout(800)
  await expect(page.getByTestId('draftbar')).toHaveCount(0)
  await expect(page.getByText(/正在直接编辑主线/)).toBeVisible()

  // 停止：请求还没到服务端 → 文字还回输入框
  gate = new Promise<void>((r) => (release = r))
  await box.fill('这条会被停止')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await page.getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('agent-pending')).toHaveCount(0, { timeout: 8000 })
  await expect(box).toHaveValue('这条会被停止')
  release()
})

test.describe('手机试玩', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
  test('贴底输入、出口一键、抽屉、KP 面板、无横向滚动', async ({ page, request }) => {
    const work = await demoId(request)
    const { id } = await (await request.post(`/api/works/${work}/saves`, { data: { investigators: ['lin-zhiyuan'], seed: 'mobile' } })).json()
    await page.goto(`/#/play/${id}`)
    await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(await overflow()).toBeLessThanOrEqual(0)

    // 输入框在屏幕底部
    const box = page.getByRole('textbox', { name: '行动' })
    const bb = (await box.boundingBox())!
    expect(bb.y + bb.height).toBeGreaterThan(844 - 90)
    // 触屏上 Enter 换行，点按钮发送；发送即清空
    await box.fill('看看四周')
    await box.press('Enter')
    await expect(box).toHaveValue('看看四周\n')
    await page.getByRole('button', { name: '行动', exact: true }).tap()
    await expect(box).toHaveValue('')
    await expect(page.getByTestId('you').last()).toHaveText('看看四周')

    // 出口一键
    await page.getByRole('button', { name: '→ 出门 · 青石老街' }).tap()
    await expect(page.getByTestId('story')).toContainText('来到 · 青石老街')
    await expect(page.locator('.mtop-t strong')).toHaveText('青石老街')

    // 左抽屉：场景
    await page.getByRole('button', { name: '场景、出口、在场的人' }).tap()
    await expect(page.getByTestId('scene-name')).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/mobile-left.png' })
    await page.locator('.drawer.l').getByRole('button', { name: '关闭' }).tap()
    await expect(page.getByTestId('scene-name')).toBeHidden()

    // 右抽屉：调查员
    await page.getByRole('button', { name: '调查员、背包、任务' }).tap()
    await expect(page.getByTestId('inventory')).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/mobile-right.png' })
    await page.locator('.drawer.r').getByRole('button', { name: '关闭' }).tap()

    // KP 视角面板
    await page.getByRole('button', { name: '更多' }).tap()
    await page.getByRole('menuitem', { name: '查看 KP 视角' }).tap()
    await expect(page.getByTestId('relations')).toBeVisible()
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/mobile-kp.png' })
    await page.locator('.bsheet').getByRole('button', { name: '关闭' }).tap()
    await expect(page.getByTestId('relations')).toBeHidden()

    expect(await overflow()).toBeLessThanOrEqual(0)
    await page.waitForTimeout(300)
    await page.screenshot({ path: 'test-results/mobile-play.png' })
  })
})

test('新建作品：空白作品能开局；一句话让 AI 起草 → 审阅提案 → 试玩草稿 → 合并后列表里换成新标题', async ({ page }) => {
  // 空白作品
  await page.goto('/')
  await page.getByRole('button', { name: '＋ 新建作品' }).click()
  let dlg = page.getByRole('dialog', { name: '新建作品' })
  await dlg.getByRole('radio', { name: '空白作品' }).check()
  await dlg.getByLabel('标题（可选）').fill('我的空白模组')
  await dlg.getByRole('button', { name: '新建', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '实体' }).getByRole('button', { name: '起点' })).toBeVisible()
  // 空白作品也能直接开局试玩
  await page.getByRole('button', { name: /▶ 试玩/ }).click()
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('起点')
  await page.screenshot({ path: 'test-results/blank-play.png' })
  await page.goto('/')
  await expect(page.getByRole('link', { name: /^我的空白模组/ })).toBeVisible()

  // AI 起草（mock 助手只搭骨架，但走的是真实的提案 → 草稿 → 试玩 → 合并）
  await page.getByRole('button', { name: '＋ 新建作品' }).click()
  dlg = page.getByRole('dialog', { name: '新建作品' })
  await dlg.getByRole('radio', { name: '用一句话让 AI 起草' }).check()
  await dlg.getByLabel('一句话设想').fill('「暗房」1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人')
  await dlg.getByRole('button', { name: '新建并起草' }).click()
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('线索之地')
  await expect(cs).toContainText('关键人物')
  await cs.getByRole('button', { name: '全部接受到草稿' }).click()
  await expect(page.getByTestId('draftbar')).toBeVisible()

  await page.getByRole('button', { name: '▶ 试玩草稿' }).click()
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('story')).toContainText('一家照相馆冲洗出的底片上总多出一个人')
  await expect(page.getByTestId('scene-name')).toHaveText('开局之地')

  await page.getByRole('button', { name: '回到编辑器' }).click()
  await page.getByRole('button', { name: '合并到主线…' }).click()
  await page.getByRole('button', { name: '合并为 v2' }).click()
  await expect(page.getByText('v2 相对 v1 的改动')).toBeVisible()
  await page.goto('/')
  await expect(page.getByRole('link', { name: /^暗房/ })).toBeVisible()
  await page.screenshot({ path: 'test-results/works.png' })
})
