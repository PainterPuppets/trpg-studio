// 推荐行动：玩家点「推荐行动」时才调用。只拿玩家视图和玩家看到过的叙述，代码上就拿不到「仅 KP」的文字，
// 所以不会把秘密（后窗能翻出去、NPC 吃哪一套）写进推荐里。
import type { PlayerView } from '@trpg/runtime'
import { z } from 'zod'

import { type ChatModel, runAgent, tool } from './loop'
import { LOCAL_ACTIONS } from './mock-kp'

export interface SuggestInput {
  view: PlayerView
  player: string
  /** 最近几回合玩家看到的内容（玩家输入 + KP 叙述），从旧到新 */
  recent: { input: string; narration: string }[]
}

const SYSTEM = `你在帮一名跑团玩家想下一步可以做什么。你只知道玩家知道的东西（下面的场景、背包、任务和最近的叙述），不知道任何幕后真相。

规则：
- 给 3 个简短的行动（每个不超过 14 个字），用玩家的口吻写意图，例如「翻翻床底」「问周晚晴哥哥最近怎么样」。
- 只提叙述或场景里已经出现过的人、物、地点和细节；不要编造新线索，不要暗示结果。
- 不要写技能名、难度或耗时，不要写「（侦查）」这样的括号说明。
- 三个行动尽量不同：一个就地调查、一个和人互动、一个换个地方或推进任务。
- 调用 suggest 工具给出结果。`

export function describeForSuggest(i: SuggestInput): string {
  const me = i.view.players.find((p) => p.id === i.player) ?? i.view.players[0]
  const sc = me.scene
  const lines = [
    `# 现在\n${i.view.clock}`,
    `# 你（${me.name}，${me.occupation}）所在：${sc.name}\n${sc.public}`,
    `出口：${sc.exits.map((x) => x.label || x.name).join('、') || '无'}`,
    `在场的人：${[...sc.npcs.map((n) => `${n.name}${n.status ? `（${n.status}）` : n.title ? `（${n.title}）` : ''}`), ...sc.others].join('、') || '没有人'}`,
    `背包：${me.inventory.map((x) => x.name).join('、') || '空'}`,
    `任务：${i.view.quests.filter((q) => q.status === 'active').map((q) => `${q.name}（下一步：${q.steps[q.done] ?? '？'}）`).join('；') || '无'}`,
    '# 最近发生的事',
    ...i.recent.map((r) => `${r.input ? `玩家：${r.input}\n` : ''}KP：${r.narration}`),
  ]
  return lines.join('\n')
}

export async function suggestActions(i: SuggestInput, model: ChatModel | null, signal?: AbortSignal): Promise<string[]> {
  if (!model) return mockSuggest(i)
  let options: string[] = []
  const tools = {
    suggest: tool({
      description: '给出推荐行动',
      input: z.object({ options: z.array(z.string()).min(1).max(4) }),
      run: ({ options: o }) => {
        options = o
        return '好的'
      },
    }),
  }
  const trace = await runAgent({ model, system: SYSTEM, tools, history: [{ role: 'user', text: describeForSuggest(i) }], maxSteps: 2, signal })
  if (!options.length) options = trace.finalText.split('\n').map((x) => x.replace(/^[-*\d.、\s]+/, '').trim()).filter(Boolean)
  return clean(options)
}

const clean = (xs: string[]) => [...new Set(xs.map((x) => x.replace(/[（(][^）)]*[）)]/g, '').trim()).filter(Boolean))].slice(0, 4)

/** 没有模型时的推荐：只看玩家视图和叙述里的关键词，配合 mock KP 的演示路径 */
export function mockSuggest(i: SuggestInput): string[] {
  const me = i.view.players.find((p) => p.id === i.player) ?? i.view.players[0]
  const sc = me.scene
  const last = i.recent.at(-1)?.narration ?? ''
  const npcIds = new Set(sc.npcs.map((n) => n.id))
  const has = (item: string) => me.inventory.some((x) => x.id === item)
  const out: string[] = []
  if (npcIds.has('wet-figure')) out.push('喊出「阿水」', '扑上去抓住它', '悄悄跟着它')
  if (npcIds.has('a-shui')) out.push(...(/灯亮着|熄/.test(last) ? ['答应熄掉渡口的灯', '跟他一起下水'] : ['问他老韩去了哪里', '问他这些年在哪里']))
  if (has('han-ledger')) out.push('翻开供奉账的最后一页')
  out.push(...(LOCAL_ACTIONS[sc.id] ?? []))
  if (['teahouse', 'han-room', 'ferry-dock'].includes(sc.id)) out.push('今晚守着渡口')
  for (const n of sc.npcs) if (!['wet-figure', 'a-shui'].includes(n.id)) out.push(`和${n.name}搭话`)
  for (const x of sc.exits.slice(0, 2)) {
    const l = x.label || x.name
    out.push(/^(回|出门|翻窗|沿河)/.test(l) ? l : `去${l}`)
  }
  return clean(out)
}
