// 玩家视图：只含玩家可见文字。服务端只把这个发给试玩界面的玩家侧，KP 文字和关系表永远不在这里。
// 角色卡按规则包的变量声明生成：只有 visibility 是 player 的变量才在这里。
import { termsOf, type VarDef, type WorldDoc } from '@trpg/schema'

import { clockLabel, exitOpen, type GameState, knowsNpc, npcLabel, type VarValue, type Vars, worldOf } from './state'
import { migrateState } from './vars'

export interface SheetEntry {
  id: string
  name: string
  type: VarDef['type']
  /** bar 进度条 · value 数字 · list 表 · tags 标签 */
  display: 'bar' | 'value' | 'list' | 'tags'
  value: VarValue
  /** 进度条的满格 */
  max?: number
}

export interface PlayerView {
  title: string
  subtitle: string
  premise: string
  clock: string
  ended: GameState['ended']
  ruleset: string
  /** 叫法（随规则包）：character 玩家角色、host 主持人 */
  terms: { character: string; host: string }
  players: {
    id: string
    name: string
    occupation: string
    age?: number
    sheet: SheetEntry[]
    inventory: { id: string; name: string; public: string }[]
    scene: {
      id: string
      name: string
      public: string
      exits: { to: string; label: string; name: string }[]
      npcs: { id: string; name: string; title: string; public: string; status: string }[]
      others: string[]
    }
  }[]
  quests: { id: string; name: string; public: string; status: string; steps: string[]; done: number; hiddenSteps: number }[]
}

const DEFAULT_DISPLAY: Record<VarDef['type'], SheetEntry['display']> = { number: 'value', boolean: 'value', text: 'value', numbers: 'list', tags: 'tags' }

export function sheetOf(doc: WorldDoc, vars: Vars): SheetEntry[] {
  return doc.vars
    .filter((d) => d.scope === 'character' && d.visibility === 'player' && d.display !== 'hidden')
    .map((d): SheetEntry => {
      const display = (d.display ?? DEFAULT_DISPLAY[d.type]) as SheetEntry['display']
      const mx = d.barMax ?? d.maxVar ?? d.max
      const max = typeof mx === 'number' ? mx : typeof mx === 'string' && typeof vars[mx] === 'number' ? (vars[mx] as number) : undefined
      return { id: d.id, name: d.name, type: d.type, display, value: vars[d.id], ...(display === 'bar' ? { max } : {}) }
    })
}

export function playerView(script: WorldDoc, state: GameState): PlayerView {
  const s = migrateState(script, state)
  const doc = worldOf(script, s)
  return {
    title: doc.meta.title,
    subtitle: doc.meta.subtitle,
    premise: doc.meta.premise,
    clock: clockLabel(s),
    ended: s.ended,
    ruleset: doc.meta.ruleset ?? '',
    terms: termsOf(doc.meta),
    players: s.players.map((p) => {
      const inv = doc.investigators.find((v) => v.id === p.investigatorId)
      const l = doc.locations.find((x) => x.id === p.location)
      return {
        id: p.id,
        name: p.name,
        occupation: inv?.occupation ?? '',
        age: inv?.age,
        sheet: sheetOf(doc, p.vars),
        inventory: doc.items.filter((it) => s.items[it.id]?.kind === 'player' && (s.items[it.id] as { id: string }).id === p.id).map((it) => ({ id: it.id, name: it.name, public: it.public })),
        scene: {
          id: p.location,
          name: l?.name ?? p.location,
          public: l?.public ?? '',
          exits: (l?.exits ?? []).filter((x) => exitOpen(s, p.location, x)).map((x) => ({ to: x.to, label: x.label, name: doc.locations.find((y) => y.id === x.to)?.name ?? x.to })),
          // 不认识的 NPC：只给称呼，名字和身份都不给（推荐行动和界面都只读这份视图）
          npcs: doc.npcs
            .filter((n) => s.npcs[n.id]?.location === p.location)
            .map((n) => ({ id: n.id, name: npcLabel(p, n, s.npcs[n.id]), title: knowsNpc(p, n.id) ? n.title : '', public: n.public, status: s.npcs[n.id].status })),
          others: s.players.filter((o) => o.id !== p.id && o.location === p.location).map((o) => o.name),
        },
      }
    }),
    quests: doc.quests
      .filter((q) => s.quests[q.id] && s.quests[q.id].status !== 'hidden')
      .map((q) => {
        const st = s.quests[q.id]
        const shown = st.status === 'done' ? q.steps.length : Math.min(q.steps.length, st.done + 1)
        return { id: q.id, name: q.name, public: q.public, status: st.status, steps: q.steps.slice(0, shown), done: st.done, hiddenSteps: q.steps.length - shown }
      }),
  }
}
