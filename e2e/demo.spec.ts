import { type APIRequestContext, expect, type Page, test } from '@playwright/test'

// 首页是剧本列表；演示剧本是首次启动时自动建的那个（列表按创建时间倒序，取最早的）
const demoCard = (page: Page) => page.getByRole('listitem').filter({ hasText: /^渡口夜灯/ }).last()
const openDemo = async (page: Page) => {
  await page.goto('/')
  await demoCard(page).getByRole('button', { name: '编辑' }).click()
  await expect(page.getByRole('button', { name: '剧本总览' })).toBeVisible()
}
const demoId = async (request: APIRequestContext) => ((await (await request.get('/api/works')).json()) as { id: string; title: string }[]).filter((w) => w.title === '渡口夜灯').at(-1)!.id

// 完整演示（脚本假模型）：Agent 改 NPC → 接受 → 试玩未保存的修改（船工两次见面，关系表）→ 保存 → 首页开始
test('渡口夜灯：编辑 → 试玩当前修改 → 关系表 → 保存 → 首页开始', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '葛老四', exact: true }).click()
  await expect(page.getByLabel('仅 KP 与 AI 可见')).toContainText('嘴硬、怕事')

  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v1/)
  // Agent 提案 → 接受（进入未保存的修改）
  await page.getByLabel('给 Agent 的消息').fill('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影')
  await page.getByRole('button', { name: '发送' }).click()
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('葛老四')
  await expect(cs.locator('ins')).toContainText('只有把水灾记录拿给他看')
  // 默认是自动模式：提出即写进草稿，可以撤回
  await expect(cs).toContainText('已自动接受')
  await expect(page.getByTestId('save-state')).toHaveText(/1 处修改未保存/)
  await cs.getByRole('button', { name: '撤回' }).click()
  await expect(cs).toContainText('已撤回')
  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v1/)
  // 切到「逐条确认」再提一次：这回要作者点接受
  await page.getByRole('button', { name: '模式：自动' }).click()
  await page.getByRole('option', { name: /逐条确认/ }).click()
  await page.getByLabel('给 Agent 的消息').fill('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影')
  await page.getByRole('button', { name: '发送' }).click()
  const cs2 = page.getByTestId('changeset').last()
  await expect(cs2).toContainText('待审阅')
  await cs2.getByRole('button', { name: '全部接受' }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/1 处修改未保存/)

  // 试玩当前修改（还没保存）
  await page.getByRole('button', { name: '▶ 试玩（含未保存）' }).click()
  await page.getByLabel('骰子种子（可选，填了就能复现）').fill('seed-1')
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByText('试玩 v1 + 未保存的修改')).toBeVisible()

  // 引擎拒绝：铜铃不在身边
  await page.getByRole('textbox', { name: '行动' }).fill('我想把那只铜铃拿过来')
  await page.getByRole('button', { name: '行动', exact: true }).click()
  await expect(page.getByTestId('story')).toContainText('并不在你身上')
  await expect(page.getByTestId('kpstrip')).toContainText('拒绝')

  await page.getByRole('button', { name: '→ 出门 · 青石老街' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('青石老街')
  await page.getByRole('button', { name: '→ 渡口' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('渡口')
  // 还没人介绍过：只看到称呼
  await expect(page.getByTestId('npc')).toContainText('船工')
  await expect(page.getByTestId('npc')).not.toContainText('葛老四')

  await page.getByRole('textbox', { name: '行动' }).fill('和船工聊聊')
  await page.getByRole('button', { name: '行动', exact: true }).click()
  await expect(page.getByTestId('roll').last()).toContainText('说服')
  await expect(page.getByTestId('relations')).toContainText('葛老四')

  // 离开再回来：他认得你
  await page.getByRole('button', { name: '→ 青石老街' }).click()
  await page.getByRole('button', { name: '→ 渡口' }).click()
  await expect(page.getByTestId('story').locator('p').last()).toContainText('认出了你')
  await expect(page.getByTestId('npc')).toContainText('认识')

  // 回编辑器 → 保存（刷新后修改还在：存在后端）
  await page.getByRole('button', { name: '回到编辑器' }).click()
  await page.reload()
  await expect(page.getByTestId('save-state')).toHaveText(/1 处修改未保存/)
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v2/)
  // Agent 的对话保存后还在
  await expect(page.getByTestId('agent-user')).toHaveCount(2)
  await page.getByRole('button', { name: '历史版本' }).click()
  await page.getByRole('button', { name: '查看' }).first().click()
  await expect(page.getByText('v2 相对 v1 的改动')).toBeVisible()
  await expect(page.getByText('葛老四').first()).toBeVisible()

  // 首页：卡片上「开始」玩的是保存后的版本
  await page.goto('/')
  await demoCard(page).getByRole('button', { name: '▶ 开始' }).click()
  const dlg = page.getByRole('dialog', { name: '开始试玩' })
  await expect(dlg).toContainText('开始 · v2')
  await dlg.getByRole('button', { name: '开始', exact: true }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  // 首页开的局是玩家界面：没有试玩标记和 KP 视角，退出回剧本列表
  await expect(page.getByText('试玩 v2')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /KP 视角/ })).toHaveCount(0)
  await expect(page.getByTestId('kpstrip')).toHaveCount(0)
  await page.getByRole('button', { name: '退出' }).click()
  // 进度在存档里：卡片上换成「继续」，回到同一局
  await expect(demoCard(page).getByText(/上次玩到/)).toBeVisible()
  await demoCard(page).getByRole('button', { name: '▶ 继续' }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByRole('button', { name: '退出' })).toBeVisible()
})

test('放弃修改：回到已保存的版本', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '钱先生', exact: true }).click()
  await page.getByLabel('玩家可见').fill('一个临时改动')
  await expect(page.getByTestId('save-state')).toHaveText(/处修改未保存/)
  await page.getByRole('button', { name: '放弃修改' }).click()
  await page.getByRole('button', { name: /确认放弃/ }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/已保存/)
  await expect(page.getByLabel('玩家可见')).not.toHaveValue('一个临时改动')
})

test('未连接模型：像酒馆一样置灰，提示去设置', async ({ page, request }) => {
  // 模拟服务端没配模型（e2e 服务端注入了脚本模型，这里只改 /meta 的回答）
  await page.route('**/api/meta', (route) => route.fulfill({ json: { roles: { kp: null, assistant: null }, connected: { kp: false, assistant: false } } }))
  await openDemo(page)
  await expect(page.getByTestId('not-connected-assistant')).toBeVisible()
  await page.getByLabel('给 Agent 的消息').fill('改一下')
  await expect(page.getByRole('button', { name: '发送' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '模型设置' })).toContainText('未连接')

  const work = await demoId(request)
  const { id } = await (await request.post(`/api/works/${work}/saves`, { data: { investigators: ['lin-zhiyuan'] } })).json()
  await page.goto(`/#/play/${id}`)
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByTestId('not-connected-kp')).toBeVisible()
  await page.getByRole('textbox', { name: '行动' }).fill('去老韩的屋子')
  await expect(page.getByRole('button', { name: '行动', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: '推荐行动', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: /→ / }).first()).toBeDisabled()
  await page.getByTestId('not-connected-kp').getByRole('button', { name: '去设置' }).click()
  await expect(page.getByRole('dialog', { name: '模型设置' })).toBeVisible()
  await page.screenshot({ path: 'test-results/not-connected.png' })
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

test('自己创建角色：名字、设定，数值照默认车卡开始改；下次开局自动填好', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: /▶ 试玩/ }).click()
  const dlg = page.getByRole('dialog', { name: '开始试玩' })
  await dlg.getByRole('checkbox', { name: '林之远' }).uncheck()
  await dlg.getByRole('checkbox', { name: '自己创建调查员' }).check()
  // 没起名字不能开始
  await expect(dlg.getByRole('button', { name: '开始', exact: true })).toBeDisabled()
  await dlg.getByLabel('调查员的名字').fill('许一鸣')
  await dlg.getByLabel('调查员的设定').fill('十七岁的报馆学徒，胆子大，想当记者。')
  await dlg.getByLabel('数值从哪里开始').selectOption({ label: '照着默认车卡 · 侦查系' })
  await expect(dlg.getByLabel('身份')).toHaveValue('私家侦探')
  await expect(dlg.getByLabel('调查员的设定')).toHaveValue('十七岁的报馆学徒，胆子大，想当记者。')
  await page.screenshot({ path: 'test-results/custom-character.png' })
  await dlg.getByRole('button', { name: '开始', exact: true }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await expect(page.getByText('许一鸣').first()).toBeVisible()
  // 再开一局：上次的角色已经填好
  await page.getByRole('button', { name: '回到编辑器' }).click()
  await page.getByRole('button', { name: /▶ 试玩/ }).click()
  await dlg.getByRole('checkbox', { name: '自己创建调查员' }).check()
  await expect(dlg.getByLabel('调查员的名字')).toHaveValue('许一鸣')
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
  await page.screenshot({ path: 'test-results/settings.png' })
})

test('Agent 面板：发送即清空、乐观气泡、生成中可继续输入、Shift+Enter、草稿保留', async ({ page }) => {
  await openDemo(page)
  // 把请求卡住：验证「还没回复时」的状态（脚本模型回得太快，不卡住看不出问题）
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/chat/stream', async (route) => {
    await gate
    await route.continue()
  })
  // 演示剧本的工作区在各个测试之间是同一个（对话会留着），所以按「多了几条」来数
  await expect(page.getByLabel('给 Agent 的消息')).toBeVisible()
  const before = await page.getByTestId('agent-user').count()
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
  await expect(page.getByTestId('changeset').last()).toContainText('葛老四')
  await expect(page.getByTestId('agent-pending')).toHaveCount(0)
  await expect(page.getByTestId('agent-user')).toHaveCount(before + 1)
  await expect(box).toHaveValue('下一条')
  await expect(page.getByText('读了').last()).toBeVisible()
  // Shift+Enter 换行，不发送
  await box.press('Shift+Enter')
  await expect(box).toHaveValue('下一条\n')
  // 草稿刷新后还在
  await page.reload()
  await expect(page.getByLabel('给 Agent 的消息')).toHaveValue('下一条\n')
  await page.screenshot({ path: 'test-results/agent-panel.png' })
})

test('Agent 提问：问题卡显示选项，点一个就作为回答发出，Agent 接着做；答过的卡不能再点', async ({ page }) => {
  await openDemo(page)
  const box = page.getByLabel('给 Agent 的消息')
  await expect(box).toBeVisible()
  await box.fill('先问我再改')
  await box.press('Enter')
  const card = page.getByTestId('ask-card').last()
  await expect(card).toContainText('先确认一下：这次改动做多大？')
  await expect(card).toContainText('推荐')
  await expect(card).toContainText('直接在下面输入')
  await page.screenshot({ path: 'test-results/agent-ask.png' })
  await card.getByRole('button', { name: /小改/ }).click()
  await expect(page.getByTestId('agent-user').last()).toContainText('关于「先确认一下：这次改动做多大？」：小改')
  await expect(page.getByText('（脚本助手）好，按「小改」来。')).toBeVisible()
  await expect(card.getByRole('button', { name: /小改/ })).toBeDisabled()
  await expect(card.getByRole('button', { name: /小改/ })).toContainText('✓')
  await page.screenshot({ path: 'test-results/agent-ask-answered.png' })
})

test('Agent 面板：停止时没送达的消息还回输入框', async ({ page }) => {
  await openDemo(page)
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  await page.route('**/chat/stream', async (route) => {
    await gate
    await route.continue().catch(() => {})
  })
  const box = page.getByLabel('给 Agent 的消息')
  await box.fill('这条会被停止')
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await page.getByRole('button', { name: '停止' }).click()
  await expect(page.getByTestId('agent-pending')).toHaveCount(0, { timeout: 8000 })
  await expect(box).toHaveValue('这条会被停止')
  release()
})

test('Agent 对话管理：新对话、历史切换、改名、删除；/ 命令和 @ 引用；Shift+Tab 切模式', async ({ page }) => {
  await openDemo(page)
  const box = page.getByLabel('给 Agent 的消息')
  // 新对话
  await page.getByRole('button', { name: '新对话' }).first().click()
  await expect(page.getByRole('button', { name: '历史对话' })).toContainText('新对话')
  await expect(page.getByText('和 Agent 一起改剧本')).toBeVisible()
  await page.screenshot({ path: 'test-results/agent-empty.png' })

  // / 命令菜单：/ask 切到问答模式
  await box.fill('/as')
  await expect(page.getByRole('listbox', { name: '命令' })).toBeVisible()
  await page.screenshot({ path: 'test-results/agent-slash.png' })
  await box.press('Enter')
  await expect(box).toHaveValue('')
  await expect(page.getByRole('button', { name: '模式：问答' })).toBeVisible()
  // Shift+Tab 循环：问答 → 自动
  await box.press('Shift+Tab')
  await expect(page.getByRole('button', { name: '模式：自动' })).toBeVisible()

  // @ 引用：选中葛老四后，@ 菜单第一个就是它
  await page.getByRole('navigation', { name: '实体' }).getByRole('button', { name: /葛老四$/ }).click()
  await box.fill('@')
  const mention = page.getByRole('listbox', { name: '引用实体' })
  await expect(mention.getByRole('option').first()).toContainText('当前选中')
  await page.screenshot({ path: 'test-results/agent-mention.png' })
  await box.press('Enter')
  await expect(page.getByRole('button', { name: '移除引用 葛老四' })).toBeVisible()
  await box.fill('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影')
  await page.screenshot({ path: 'test-results/agent-composer.png' })
  await box.press('Enter')
  await expect(page.getByTestId('changeset').last()).toContainText('葛老四')
  // 用户气泡里带着引用；对话标题取第一条消息
  await expect(page.getByTestId('agent-user').last()).toContainText('@葛老四')
  await expect(page.getByRole('button', { name: '历史对话' })).toContainText('让葛老四更难开口')
  await page.screenshot({ path: 'test-results/agent-thread.png' })

  // 再开一段对话
  await page.getByRole('button', { name: '新对话' }).first().click()
  await box.fill('加一个 NPC：药铺的孙婆婆，在青石老街')
  await box.press('Enter')
  await expect(page.getByTestId('changeset').last()).toContainText('孙婆婆')
  await expect(page.getByTestId('agent-user')).toHaveCount(1)
  // 发出去的文字不会回到输入框
  await expect(box).toHaveValue('')

  // 历史：切回第一段
  await page.getByRole('button', { name: '历史对话' }).click()
  const list = page.getByRole('dialog', { name: '历史对话' })
  await expect(list.getByRole('button', { name: /^加一个 NPC/ })).toBeVisible()
  await expect(box).toHaveValue('')
  await page.screenshot({ path: 'test-results/agent-history.png' })
  await list.getByRole('button', { name: /^让葛老四更难开口/ }).first().click()
  await expect(page.getByTestId('agent-user').last()).toContainText('让葛老四更难开口')
  await expect(page.getByTestId('changeset').last()).toContainText('葛老四')

  // 改名
  await page.getByRole('button', { name: '历史对话' }).click()
  await list.getByRole('button', { name: /^重命名 让葛老四/ }).first().click()
  await list.getByLabel('对话标题').fill('葛老四的开口条件')
  await list.getByLabel('对话标题').press('Enter')
  await expect(list.getByRole('button', { name: /^葛老四的开口条件/ })).toBeVisible()
  // 删除另一段
  await list.getByRole('button', { name: /^删除 加一个 NPC/ }).click()
  await list.getByRole('button', { name: '删除', exact: true }).click()
  await expect(list.getByRole('button', { name: /^加一个 NPC/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.getByRole('button', { name: '历史对话' })).toContainText('葛老四的开口条件')

  // 刷新后还在这段对话
  await page.reload()
  await expect(page.getByRole('button', { name: '历史对话' })).toContainText('葛老四的开口条件')
})

test('/compact：之前的对话压成交接摘要，界面上照常显示，分隔条点开能看摘要', async ({ page }) => {
  await openDemo(page)
  const box = page.getByLabel('给 Agent 的消息')
  await page.getByRole('button', { name: '新对话' }).first().click()
  await box.fill('加一个 NPC：药铺的孙婆婆，在青石老街')
  await box.press('Enter')
  await expect(page.getByTestId('changeset').last()).toContainText('孙婆婆')
  await box.fill('/compa')
  await box.press('Enter')
  const mark = page.getByTestId('compact-mark')
  await expect(mark).toContainText('上下文已压缩')
  await expect(page.getByTestId('agent-user')).toHaveCount(1)
  await mark.locator('summary').click()
  await expect(mark).toContainText('脚本助手的摘要')
  await page.screenshot({ path: 'test-results/agent-compact.png' })
})

test('附件：上传文档和图片 → 带着附件发消息 → Agent 读附件后提案；损坏的文件当场报错', async ({ page }) => {
  await openDemo(page)
  await page.getByRole('button', { name: '新对话' }).first().click()
  // ＋ 菜单 → 上传文件
  await page.getByRole('button', { name: '添加附件或引用' }).click()
  await expect(page.getByRole('listbox', { name: '添加' })).toBeVisible()
  await page.getByLabel('上传文件').setInputFiles([
    { name: '河神传说.md', mimeType: 'text/markdown', buffer: Buffer.from('# 河神传说\n\n镇上老人说，河里住着一位收灯的河神。每年七月十五，渡口要放三百盏河灯。') },
    { name: '截图.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) },
    { name: '地图.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') },
  ])
  const chips = page.getByTestId('att-chip')
  await expect(chips.filter({ hasText: '河神传说.md' })).toContainText('字')
  await expect(chips.filter({ hasText: '截图.png' })).toContainText('已损坏')
  await expect(chips.filter({ hasText: '地图.png' })).toContainText('图片')
  await page.screenshot({ path: 'test-results/agent-attach.png' })
  await page.getByRole('button', { name: '移除附件 截图.png' }).click()
  await page.getByLabel('给 Agent 的消息').fill('按这份文档补充设定')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByTestId('agent-user').last()).toContainText('河神传说.md')
  await expect(page.getByTestId('agent-user').last().getByRole('img', { name: '地图.png' })).toBeVisible()
  const cs = page.getByTestId('changeset').last()
  await expect(cs).toContainText('文档：河神传说.md')
  await expect(cs).toContainText('七月十五')
  await expect(chips).toHaveCount(0) // 输入框里的附件发出后清空
  await page.screenshot({ path: 'test-results/agent-attach-done.png' })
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

test('新建剧本：空白剧本能开局；首页输入框一句话让 AI 起草 → 审阅提案 → 试玩 → 保存后列表里换成新标题', async ({ page }) => {
  // 空白剧本
  await page.goto('/')
  await page.getByRole('button', { name: '＋ 新建剧本' }).click()
  let dlg = page.getByRole('dialog', { name: '新建剧本' })
  await dlg.getByRole('radio', { name: '空白剧本' }).check()
  await dlg.getByLabel('标题（可选）').fill('我的空白模组')
  await dlg.getByRole('button', { name: '新建', exact: true }).click()
  await expect(page.getByRole('navigation', { name: '实体' }).getByRole('button', { name: '起点' })).toBeVisible()
  // 空白剧本也能直接开局试玩
  await page.getByRole('button', { name: /▶ 试玩/ }).click()
  await page.getByRole('dialog', { name: '开始试玩' }).getByRole('button', { name: '开始', exact: true }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('起点')
  await page.screenshot({ path: 'test-results/blank-play.png' })
  await page.goto('/')
  await expect(page.getByRole('listitem').filter({ hasText: /^我的空白模组/ })).toBeVisible()

  // AI 起草（脚本助手只搭骨架，但走的是真实的提案 → 接受 → 试玩 → 保存）
  // 首页的起草输入框：写一句设想就发
  await page.getByLabel('剧本设想').fill('「暗房」1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人')
  await page.getByRole('button', { name: '起草', exact: true }).click()
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('线索之地')
  await expect(cs).toContainText('关键人物')
  await expect(cs).toContainText('已自动接受')
  await expect(page.getByTestId('save-state')).toHaveText(/处修改未保存/)

  await page.getByRole('button', { name: '▶ 试玩（含未保存）' }).click()
  await page.getByRole('dialog', { name: '开始试玩' }).getByRole('button', { name: '开始', exact: true }).click()
  await expect(page.getByTestId('story')).toContainText('一家照相馆冲洗出的底片上总多出一个人')
  await expect(page.getByTestId('scene-name')).toHaveText('开局之地')

  await page.getByRole('button', { name: '回到编辑器' }).click()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v2/)
  await page.goto('/')
  await expect(page.getByRole('listitem').filter({ hasText: /^暗房/ })).toBeVisible()
  await page.screenshot({ path: 'test-results/works.png' })
})

test('从设定集起草：首页输入框拖进设定集 → 读不了的文件当场标出、不建剧本 → 去掉后起草 → 提案里用上了文档', async ({ page }) => {
  await page.goto('/')
  const before = await page.getByRole('listitem').count()
  const box = page.getByRole('region', { name: 'AI 起草新剧本' })
  await box.getByLabel('选择设定集文件').setInputFiles([
    { name: '雾港疑云.md', mimeType: 'text/markdown', buffer: Buffer.from('# 雾港疑云\n\n1924 年的宁波港，每逢大雾，码头上就会多出一具穿旧式水手服的尸体。') },
    { name: '坏图.png', mimeType: 'image/png', buffer: Buffer.from([137, 80, 78, 71]) },
  ])
  const chips = box.getByTestId('draft-file')
  await expect(chips).toHaveCount(2)
  await expect(box.getByLabel('剧本设想')).toHaveAttribute('placeholder', /可以不写/)
  await box.getByRole('button', { name: '起草', exact: true }).click()
  // 服务端先读完所有文件：坏图读不了 → 整个拒绝，标在那个文件上，也不会多出一个半成品剧本
  await expect(chips.filter({ hasText: '坏图.png' })).toContainText('已损坏')
  await expect(box.getByRole('button', { name: '起草', exact: true })).toBeDisabled()
  await page.screenshot({ path: 'test-results/draft-from-doc.png' })
  await page.reload()
  await expect(page.getByRole('listitem')).toHaveCount(before)
  await box.getByLabel('选择设定集文件').setInputFiles([{ name: '雾港疑云.md', mimeType: 'text/markdown', buffer: Buffer.from('# 雾港疑云\n\n1924 年的宁波港，每逢大雾，码头上就会多出一具穿旧式水手服的尸体。') }])
  await box.getByRole('button', { name: '起草', exact: true }).click()
  // 进了编辑器：消息带着设定集，Agent 读完起草
  await expect(page.getByTestId('agent-user').first()).toContainText('雾港疑云.md')
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('文档：雾港疑云.md')
  await expect(cs).toContainText('宁波港')
  await expect(cs).toContainText('已自动接受')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v2/)
  await page.goto('/')
  await expect(page.getByRole('listitem').filter({ hasText: /^雾港疑云/ })).toBeVisible()
})
