// 演示流程：从 lighthouse 种子新建 → 让 AI 加「贿赂灯塔看守」分支 → 看 diff、接受 → 新版本 → 从新版本试玩走到新节点。
import { expect, test } from '@playwright/test'

const shots = 'test-results/shots'

test('完整演示流程（mock）', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByText('mock 模式')).toBeVisible()

  // 1. 从种子新建作品
  await page.getByLabel('作品标题').fill('灯塔守望者 · 演示')
  await page.getByRole('button', { name: '新建' }).click()
  await expect(page.getByRole('heading', { name: '灯塔守望者 · 演示' })).toBeVisible()
  await expect(page.getByText('v1 ·')).toBeVisible()
  await page.screenshot({ path: `${shots}/1-editor.png`, fullPage: true })

  // 2. 让 AI 助手加分支
  await page.getByLabel('给 AI 助手的消息').fill('加一个分支：调查员可以贿赂灯塔看守拿到钥匙')
  await page.getByRole('button', { name: '发送' }).click()
  const proposal = page.getByTestId('proposal')
  await expect(proposal).toBeVisible()
  await expect(proposal.getByText('待审')).toBeVisible()
  await expect(proposal.getByText('节点「灯塔看守老乔」')).toBeVisible()
  await expect(proposal.getByText('校验通过')).toBeVisible()
  // 提案没接受前，作品还是 v1
  await expect(page.getByText('v1 ·')).toBeVisible()
  await page.screenshot({ path: `${shots}/2-proposal.png`, fullPage: true })

  // 3. 接受 → v2
  await proposal.getByRole('button', { name: '接受，生成新版本' }).click()
  await expect(page.getByText('v2 ·')).toBeVisible()
  await expect(proposal.getByText('已接受 → v2')).toBeVisible()
  await expect(page.locator('.pane-nodes').getByText('灯塔看守老乔')).toBeVisible()
  await expect(page.locator('.versions').getByText('AI')).toBeVisible()

  // 4. 从 v2 开始试玩（固定种子）
  await page.getByLabel('试玩版本').selectOption('2')
  await page.getByLabel('骰子种子').fill('demo')
  await page.getByRole('button', { name: '▶ 开始试玩' }).click()
  await expect(page.getByText('试玩 v2')).toBeVisible()
  await expect(page.getByText('获得线索「布朗提到灯塔看守」')).toBeVisible()

  // 5. 走到新节点，贿赂，拿钥匙，进灯塔，结束
  await page.getByRole('button', { name: '→ 灯塔看守老乔' }).click()
  await expect(page.getByText('📍 来到「灯塔看守老乔」')).toBeVisible()
  await page.getByLabel('玩家行动').fill('我把一叠钞票推过去，贿赂他把钥匙给我')
  await page.getByRole('button', { name: '行动' }).click()
  await expect(page.getByText('获得线索「灯塔钥匙」')).toBeVisible()
  // 和看守聊聊，得到去港口的线索；去港口转一圈（那里有只能靠检定拿到的线索，这次没拿）
  await page.getByLabel('玩家行动').fill('我请他喝一杯，跟他聊聊天')
  await page.getByRole('button', { name: '行动' }).click()
  await expect(page.getByText('获得线索「夜里的船灯」')).toBeVisible()
  await page.getByRole('button', { name: '→ 港口' }).click()
  await expect(page.getByText('📍 来到「港口」')).toBeVisible()
  await page.getByRole('button', { name: '→ 灯塔', exact: true }).click()
  await expect(page.getByText('📍 来到「灯塔」')).toBeVisible()
  await page.screenshot({ path: `${shots}/3-play.png`, fullPage: true })
  await page.getByRole('button', { name: '★ 阻止仪式' }).click()
  await expect(page.getByText('游戏结束：阻止仪式')).toBeVisible()
  await page.getByRole('button', { name: '验证重放' }).click()
  await expect(page.getByText('重放结果与存档一致')).toBeVisible()

  // 6. 闭环：把试玩记录交给 AI 助手
  await page.getByRole('link', { name: '交给 AI 助手分析' }).click()
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.locator('.msg.assistant').last()).toContainText('已提交提案')
  const fix = page.getByTestId('proposal').last()
  await expect(fix.getByText('待审')).toBeVisible()
  await expect(fix).toContainText('询问在场的 NPC')
  await page.screenshot({ path: `${shots}/4-evidence.png`, fullPage: true })
})

test('手机宽度（375px）下编辑器和试玩不崩', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('/')
  await page.locator('.card a').first().click()
  await expect(page.getByRole('tab', { name: '节点' })).toBeVisible()
  const noOverflow = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(376)
  await noOverflow()
  await page.getByRole('tab', { name: /AI 助手/ }).click()
  await page.getByLabel('给 AI 助手的消息').fill('贿赂灯塔看守')
  await page.getByRole('button', { name: '发送' }).click()
  await expect(page.getByTestId('proposal').first()).toBeVisible()
  await noOverflow()
  await page.screenshot({ path: `${shots}/m-ai.png`, fullPage: true })
  await page.getByRole('tab', { name: '详情' }).click()
  await noOverflow()
  await page.getByRole('button', { name: '▶ 开始试玩' }).click()
  await expect(page.getByLabel('玩家行动')).toBeVisible()
  await page.getByRole('button', { name: /→ 镇图书馆/ }).click()
  await expect(page.getByText('📍 来到「镇图书馆」')).toBeVisible()
  await noOverflow()
  await page.screenshot({ path: `${shots}/m-play.png`, fullPage: true })
})
