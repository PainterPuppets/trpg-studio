// 脚本推荐器：**只给测试和 e2e 用**。
import { cleanSuggestions, type SuggestInput } from '../src/suggest'
import { LOCAL_ACTIONS } from './scripted-kp'

/** 脚本推荐器：只看玩家视图和叙述里的关键词，配合脚本 KP 的演示路径 */
export function scriptedSuggest(i: SuggestInput): string[] {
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
  return cleanSuggestions(out)
}
