// 玩家视图：只含玩家可见文字。服务端只把这个发给试玩界面的玩家侧，KP 文字和关系表永远不在这里。
import type { WorldDoc } from '@trpg/schema'

import { clockLabel, exitOpen, type GameState } from './state'

export interface PlayerView {
  title: string
  subtitle: string
  premise: string
  clock: string
  ended: GameState['ended']
  players: {
    id: string
    name: string
    occupation: string
    age?: number
    hp: number
    hpMax: number
    san: number
    sanStart: number
    mp: number
    luck: number
    money: number
    conditions: string[]
    stats: Record<string, number>
    skills: Record<string, number>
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

export function playerView(doc: WorldDoc, s: GameState): PlayerView {
  return {
    title: doc.meta.title,
    subtitle: doc.meta.subtitle,
    premise: doc.meta.premise,
    clock: clockLabel(s),
    ended: s.ended,
    players: s.players.map((p) => {
      const inv = doc.investigators.find((v) => v.id === p.investigatorId)
      const l = doc.locations.find((x) => x.id === p.location)
      return {
        id: p.id,
        name: p.name,
        occupation: inv?.occupation ?? '',
        age: inv?.age,
        hp: p.hp,
        hpMax: p.hpMax,
        san: p.san,
        sanStart: p.sanStart,
        mp: p.mp,
        luck: p.stats['幸运'] ?? 0,
        money: p.money,
        conditions: p.conditions,
        stats: p.stats,
        skills: p.skills,
        inventory: doc.items.filter((it) => s.items[it.id]?.kind === 'player' && (s.items[it.id] as { id: string }).id === p.id).map((it) => ({ id: it.id, name: it.name, public: it.public })),
        scene: {
          id: p.location,
          name: l?.name ?? p.location,
          public: l?.public ?? '',
          exits: (l?.exits ?? []).filter((x) => exitOpen(s, p.location, x)).map((x) => ({ to: x.to, label: x.label, name: doc.locations.find((y) => y.id === x.to)?.name ?? x.to })),
          npcs: doc.npcs.filter((n) => s.npcs[n.id]?.location === p.location).map((n) => ({ id: n.id, name: n.name, title: n.title, public: n.public, status: s.npcs[n.id].status })),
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
