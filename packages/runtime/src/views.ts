// 三种只读投影：玩家看到的、AI KP 能读的、AI 助手能读的试玩证据。
import { accessible } from './engine'
import type { GameEvent, GameState } from './engine'
import type { Snapshot } from './snapshot'

/** 玩家视图：不含 GM 文本、未获得的线索、真相。 */
export function playerView(snap: Snapshot, s: GameState) {
  const here = snap.nodes[s.current]
  const acc = accessible(snap, s)
  const hints = new Set<string>()
  for (const cid of here.clues) {
    if (s.clues.includes(cid)) continue
    for (const m of snap.clues[cid].methods) if (m.kind === 'skill' && !s.failed.includes(`${cid}:${m.skill}`)) hints.add(m.skill!)
  }
  return {
    title: snap.title,
    version: snap.version,
    status: s.status,
    ending: s.ending,
    turn: s.turn,
    scene: { id: here.id, title: here.title, text: here.player_text },
    destinations: [...acc].filter(([id]) => !snap.nodes[id].proactive).map(([id, why]) => ({ id, title: snap.nodes[id].title, why })),
    skillHints: [...hints],
    endings: here.finale || here.endings.length ? here.endings.map((e) => e.split(/[：:]/)[0].trim()) : [],
    clues: s.clues.map((cid) => {
      const c = snap.clues[cid]
      return { id: cid, title: c.title, text: c.player_text, leads: c.leads.filter((t) => snap.nodes[t]).map((t) => snap.nodes[t].title) }
    }),
    investigator: s.investigator,
  }
}
export type PlayerView = ReturnType<typeof playerView>

/** KP 视图：AI KP 的全部可读材料 —— 当前场景（含 GM 文本）、此处的线索与获取方式、可去的节点、主动节点触发条件、调查员。 */
export function kpView(snap: Snapshot, s: GameState) {
  const here = snap.nodes[s.current]
  return {
    module: { title: snap.title, intro: snap.intro },
    status: s.status,
    scene: {
      id: here.id,
      title: here.title,
      player_text: here.player_text,
      gm_text: here.gm_text,
      changes: here.changes,
      endings: here.endings,
      finale: here.finale,
      children: here.children.map((c) => ({ id: c, title: snap.nodes[c].title })),
    },
    clues_here: here.clues.map((cid) => {
      const c = snap.clues[cid]
      return { id: cid, title: c.title, obtained: s.clues.includes(cid), methods: c.reveal, gated: c.gated, player_text: c.player_text, gm_text: c.gm_text }
    }),
    can_move_to: [...accessible(snap, s)].map(([id, why]) => ({ id, title: snap.nodes[id].title, why })),
    proactive: Object.values(snap.nodes)
      .filter((n) => n.proactive && n.id !== s.current)
      .map((n) => ({ id: n.id, title: n.title, triggers: n.triggers })),
    obtained_clues: s.clues.map((c) => snap.clues[c].title),
    failed_checks: s.failed,
    investigator: s.investigator,
  }
}

/** 试玩证据：给 AI 助手当只读材料，据此提修改建议。 */
export function playtestEvidence(snap: Snapshot, s: GameState, events: GameEvent[]) {
  const missed = s.visited.flatMap((nid) =>
    snap.nodes[nid].clues
      .filter((cid) => !s.clues.includes(cid))
      .map((cid) => ({
        clue: cid,
        title: snap.clues[cid].title,
        node: nid,
        methods: snap.clues[cid].reveal,
        failedWith: s.failed.filter((f) => f.startsWith(`${cid}:`)).map((f) => f.split(':')[1]),
      })),
  )
  return {
    version: s.version,
    turns: s.turn,
    status: s.status,
    ending: s.ending,
    visited: s.visited,
    unvisited: Object.keys(snap.nodes).filter((n) => !s.visited.includes(n)),
    current: s.current,
    turnsWithoutProgress: s.turn - s.lastProgress,
    turnsAt: s.turnsAt,
    cluesObtained: s.clues,
    cluesMissed: missed,
    failedRolls: events.filter((e) => e.type === 'roll' && !e.success).map((e) => (e.type === 'roll' ? { skill: e.skill, clue: e.clue, roll: e.roll, target: e.target } : null)),
    rejectedKpCommands: events.filter((e) => e.type === 'rejected').map((e) => (e.type === 'rejected' ? { command: e.command, reason: e.reason } : null)),
  }
}
export type PlaytestEvidence = ReturnType<typeof playtestEvidence>

/** 玩家看到的事件流：被拒绝的 KP 命令只说「被规则拒绝」（原因里可能有未获得的线索、没去过的节点），检定不暴露是为哪条线索。 */
export function playerEvents(events: GameEvent[]): GameEvent[] {
  return events.map((e) => {
    if (e.type === 'rejected') return { type: 'rejected', turn: e.turn, command: null, reason: 'KP 的一个操作不符合模组规则，已被运行时拒绝' }
    if (e.type === 'roll') return { ...e, clue: null }
    return e
  })
}
