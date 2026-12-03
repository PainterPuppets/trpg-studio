import { expect, test } from '@playwright/test'

// 演示：剧本列表 → 编辑 → AI 助手改 NPC → 接受 → 试玩当前修改（引擎拒绝、检定、关系表）→ 保存 → 列表里开始 → 用一句话新建剧本
test('record demo', async ({ page }) => {
  const pause = (ms = 900) => page.waitForTimeout(ms)
  const act = async (text: string) => {
    const box = page.getByRole('textbox', { name: '行动' })
    await box.pressSequentially(text, { delay: 40 })
    await pause(300)
    await page.getByRole('button', { name: '行动', exact: true }).click()
  }

  await page.goto('/')
  await pause(1200)
  await page.getByRole('listitem').filter({ hasText: /^渡口夜灯/ }).getByRole('button', { name: '编辑' }).click()
  await expect(page.getByRole('button', { name: '模组总览' })).toBeVisible()
  await pause()
  await page.getByRole('button', { name: '葛老四', exact: true }).click()
  await pause(1500)

  // 1. AI 助手提案 → 接受（成为未保存的修改）
  await page.getByLabel('给 Agent 的消息').pressSequentially('让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影', { delay: 25 })
  await page.getByRole('button', { name: '发送' }).click()
  const cs = page.getByTestId('changeset')
  await expect(cs).toContainText('葛老四')
  await pause(2200)
  await cs.getByRole('button', { name: '全部接受' }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/未保存/)
  await pause(1200)

  // 2. 试玩当前修改
  await page.getByRole('button', { name: '▶ 试玩（含未保存）' }).click()
  await pause(800)
  await page.getByLabel('骰子种子（可选，填了就能复现）').fill('seed-1')
  await page.getByRole('button', { name: '开始' }).click()
  await expect(page.getByTestId('story')).toContainText('周晚晴把你让进茶馆前堂')
  await pause(1500)
  await act('我想把那只铜铃拿过来')
  await expect(page.getByTestId('story')).toContainText('并不在你身上')
  await pause(2000)
  await page.getByRole('button', { name: '→ 出门 · 青石老街' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('青石老街')
  await pause()
  await page.getByRole('button', { name: '→ 渡口' }).click()
  await expect(page.getByTestId('scene-name')).toHaveText('渡口')
  await pause(1200)
  await act('和船工聊聊')
  await expect(page.getByTestId('relations')).toContainText('葛老四')
  await pause(2500)

  // 3. 回编辑器保存 → 剧本列表里「开始」玩保存后的版本
  await page.getByRole('button', { name: '回到编辑器' }).click()
  await pause()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByTestId('save-state')).toHaveText(/已保存 · v2/)
  await pause(1500)
  await page.getByRole('button', { name: '← 剧本列表' }).click()
  await pause(800)
  await page.getByRole('listitem').filter({ hasText: /^渡口夜灯/ }).getByRole('button', { name: '▶ 开始' }).click()
  await pause(1500)
  await page.getByRole('dialog', { name: '开始试玩' }).getByRole('button', { name: '取消' }).click()
  await pause(500)

  // 4. 用一句话新建剧本
  await page.getByRole('button', { name: '＋ 新建剧本' }).click()
  const dlg = page.getByRole('dialog', { name: '新建剧本' })
  await pause(800)
  await dlg.getByRole('radio', { name: '用一句话让 AI 起草' }).check()
  await dlg.getByLabel('一句话设想').pressSequentially('「暗房」1930 年代的上海，一家照相馆冲洗出的底片上总多出一个人', { delay: 25 })
  await pause(500)
  await dlg.getByRole('button', { name: '新建并起草' }).click()
  await expect(page.getByTestId('changeset')).toContainText('线索之地')
  await pause(3000)
})
