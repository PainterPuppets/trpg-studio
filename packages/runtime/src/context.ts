// 每轮给 AI KP 的上下文：常驻总览 + 当前地点 + 在场 NPC（含他们对在场玩家角色的关系） + 相关物品/任务 + 触发的世界书。
// 只注入「此刻相关」的东西，其余地点和 NPC 只给名字和 id，避免 AI 编造也避免上下文膨胀。
import type { WorldDoc } from '@trpg/schema'

import { placeLabel } from './commands'
import { checkLore, hostActions, type LoreCheck, paramLine, participants, screenOf } from './pages'
import { clockLabel, exitOpen, type GameState, isImprovised, isNight, knowsNpc, type TimelineEvent, type Vars, worldOf } from './state'
import { formatVar, isEmptyVar } from './vars'

/** 规则包里标了 context 的变量，按 format 写成一行；空的跳过 */
export function varLine(doc: WorldDoc, scope: 'character' | 'npc' | 'game', vars: Vars): string {
  return doc.vars
    .filter((d) => d.scope === scope && d.context && !isEmptyVar(vars[d.id]) && !(d.type === 'number' && scope === 'npc' && vars[d.id] === 0))
    .map((d) => formatVar(d, vars[d.id], vars))
    .join(' ')
}
const npcVars = (doc: WorldDoc, vars: Vars) => {
  const t = varLine(doc, 'npc', vars ?? {})
  return t ? ` · ${t}` : ''
}

export interface ContextInfo {
  text: string
  /** 本轮注入了哪些实体（KP 视角里展示） */
  injected: { locations: string[]; npcs: string[]; items: string[]; quests: string[]; lore: string[]; relations: number }
  /** 每条世界书这一轮命中没有、为什么 */
  lore?: LoreCheck[]
  /** 这一轮带上的、上次对话之后发生的场景事件 */
  events?: TimelineEvent[]
  /** 玩家现在看到的页面；null = 叙述界面（作品有页面、但所在地点没有画面，也没打开什么）。作品没有页面时不写 */
  page?: string | null
  /** 在场的人各自在别处经历过的对话（这一轮带上了哪些回合、用没用见闻摘要） */
  memories?: { npc: string; name: string; turns: number[]; recap?: number }[]
}

/** 一个 NPC 在别处经历过的对话：更早的压成摘要，最近的是原文摘录（每行一回合） */
export interface NpcMemory {
  npc: string
  name: string
  recap?: { text: string; upto: number }
  turns: { idx: number; line: string }[]
}

/**
 * input：本轮玩家输入（只看本轮输入的世界书用它）；recentText：本轮输入 + 最近两轮。
 * unseen：上次对话之后玩家在场景页上做的事（引擎执行的动作），这一轮告诉主持人
 */
export function buildKpContext(script: WorldDoc, s: GameState, recentText: string, opts: { input?: string; unseen?: TimelineEvent[]; memories?: NpcMemory[] } = {}): ContextInfo {
  const doc = worldOf(script, s)
  const out: string[] = []
  const inj: ContextInfo['injected'] = { locations: [], npcs: [], items: [], quests: [], lore: [], relations: 0 }
  out.push(`# 剧本：${doc.meta.title}`, doc.meta.kp.trim())
  out.push(`\n# 现在\n${clockLabel(s)}${isNight(s) ? '（夜间）' : ''}`)
  const gameVars = varLine(doc, 'game', s.vars)
  if (gameVars) out.push(gameVars)

  out.push('\n# 玩家角色')
  for (const p of s.players) {
    const inv = s.players.length ? doc.investigators.find((v) => v.id === p.investigatorId) : undefined
    const items = Object.entries(s.items).filter(([, pl]) => pl.kind === 'player' && pl.id === p.id).map(([id]) => doc.items.find((x) => x.id === id)?.name ?? id)
    const vars = varLine(doc, 'character', p.vars)
    out.push(`- ${p.id} ${p.name}（${inv?.occupation ?? ''}）在 ${doc.locations.find((l) => l.id === p.location)?.name ?? p.location}${vars ? `｜${vars}` : ''}${items.length ? `｜携带：${items.join('、')}` : ''}`)
    // 角色的设定（玩家自建的角色全靠这段）：照它来扮演、来回应
    if (inv?.public.trim()) out.push(`  设定：${inv.public.trim()}`)
  }

  const here = [...new Set(s.players.map((p) => p.location))]
  for (const lid of here) out.push(...renderLocation(doc, s, lid, inj))

  const carried = doc.items.filter((it) => s.items[it.id]?.kind === 'player' && !inj.items.includes(it.id))
  if (carried.length) {
    out.push('\n# 玩家角色携带的物品')
    for (const it of carried) {
      inj.items.push(it.id)
      out.push(`- ${it.name}（${it.id}）在 ${placeLabel(doc, s, s.items[it.id])}：${it.public}${it.kp ? ` ｜仅主持人：${it.kp}` : ''}`)
    }
  }

  const quests = doc.quests.filter((q) => s.quests[q.id]?.status !== 'hidden')
  if (quests.length) {
    out.push('\n# 任务')
    for (const q of quests) {
      const st = s.quests[q.id]
      inj.quests.push(q.id)
      out.push(`- ${q.name}（${q.id}）【${st.status}】步骤 ${st.done}/${q.steps.length}：${q.steps.map((x, i) => `${i < st.done ? '✔' : '·'}${x}`).join(' ')}｜${q.public}${q.kp ? ` ｜仅主持人：${q.kp}` : ''}`)
    }
  }

  const shown = screenOf(doc, s)
  const page = shown ? doc.pages.find((p) => p.id === shown) : undefined
  if (page) {
    const people = participants(doc, s, page.id)
    const group = page.kind === 'chat' && page.members.length > 0
    const kind = page.kind === 'chat' ? (group ? `群聊，成员：${people.map((n) => n.name).join('、')}` : `对话页${people[0] ? `，和 ${people[0].name} 的对话` : ''}`) : page.place ? `场景页，玩家角色人在这里；面对面说话的是在场的人：${people.map((n) => n.name).join('、') || '现在没有别人'}` : '场景页'
    out.push(`\n# 当前页面：${page.name}（${page.id}，${kind}）`)
    if (page.description.trim()) out.push(page.description.trim())
    // 私信和群聊的人不一定在身边：把他们的设定带上（在场的已经在上面的地点里了）
    if (page.kind === 'chat')
      for (const npc of people) {
        if (inj.npcs.includes(npc.id)) continue
        inj.npcs.push(npc.id)
        out.push(`\n## ${group ? '群成员' : '对话对象'}：${npc.name}（${npc.id}）· ${npc.title}`, `【玩家可见】${npc.public}`)
        if (npc.kp.trim()) out.push(`【仅主持人】${npc.kp}`)
        const rel = s.relations.filter((r) => r.npc === npc.id)
        inj.relations += rel.length
        if (rel.length) out.push(`【关系表】${rel.map((r) => `${r.id}：${r.note}`).join('；')}`)
      }
  } else if (doc.pages.length) {
    out.push('\n# 当前画面：叙述（这个地点没有画面，玩家看到的就是你的叙述和输入框）')
  }
  if (doc.pages.length) {
    const others = doc.pages.filter((p) => p.id !== page?.id && p.kind !== 'part')
    if (others.length) out.push(`其他页面：${others.map((p) => `${p.id}=${p.name}${p.kind === 'scene' && p.place ? `（${doc.locations.find((l) => l.id === p.place)?.name ?? p.place}的画面）` : ''}`).join('、')}`)
  }
  const memories = opts.memories ?? []
  if (memories.length) {
    out.push('\n# 在场的人记得的（别处说过的话，只有本人知道；要不要提、当着谁提，按这个人的性格和场合判断）')
    for (const m of memories) {
      out.push(`## ${m.name}`)
      if (m.recap) out.push(`更早的（摘要）：${m.recap.text.trim()}`)
      out.push(...m.turns.map((t) => t.line))
    }
  }
  const unseen = opts.unseen ?? []
  if (unseen.length) {
    out.push('\n# 上次对话之后发生的事（玩家在其他页面上做的，已经由引擎执行；这一轮要自然地体现出来）')
    for (const e of unseen) out.push(`- [${doc.pages.find((p) => p.id === e.page)?.name ?? e.page ?? '场景'}] ${e.text}`)
  }
  if (s.done?.length) out.push(`\n# 玩家做过的动作\n${s.done.map((id) => `${id}=${doc.actions.find((a) => a.id === id)?.name ?? id}`).join('、')}`)
  // 此刻能执行的动作：只列做得了的（条件满足、人在那里），主持人不会去试做不了的
  const can = hostActions(doc, s, inj.npcs)
  if (can.length) {
    out.push('\n# 现在可以执行的动作（perform_action；由引擎执行，结果确定）')
    for (const { action: a, actor } of can) {
      const who = actor.kind === 'npc' ? `由 ${doc.npcs.find((n) => n.id === actor.id)?.name ?? actor.id} 做（as=${actor.id}）` : a.by.includes('host') ? '主持人按剧情需要执行（不用等玩家开口）' : '替玩家执行：玩家这一轮明确说他的角色做了 / 要做这件事时'
      const params = Object.keys(a.params).length ? `｜参数 args：${paramLine(a)}` : ''
      out.push(`- ${a.id}=${a.name}｜${who}${params}${a.description.trim() ? `｜${a.description.trim()}` : ''}`)
    }
  }

  const scan = [recentText, ...inj.locations.map((id) => doc.locations.find((l) => l.id === id)?.name ?? ''), ...inj.npcs.map((id) => doc.npcs.find((n) => n.id === id)?.name ?? '')].join('\n')
  const checks = checkLore(doc, s, { input: opts.input ?? recentText, recent: scan })
  const lore = doc.lore.filter((x) => checks.find((c) => c.id === x.id)?.hit)
  if (lore.length) {
    out.push('\n# 世界书')
    for (const x of lore) {
      inj.lore.push(x.id)
      out.push(`- ${x.title}${x.visibility === 'gm' ? '（仅主持人）' : ''}：${x.content}`)
    }
  }

  if (s.facts.length) out.push('\n# 主持人备忘', ...s.facts.map((f) => `- ${f.id}：${f.text}`))

  const extra = s.improvised ? [...s.improvised.npcs, ...s.improvised.items] : []
  if (extra.length) out.push('\n# 临场加的（这一局里你用 improvise 加的，剧本里没有）', extra.map((e) => `${e.id}=${e.name}`).join('、'))

  const offstage = doc.npcs.filter((n) => !inj.npcs.includes(n.id))
  const known = knownPlaces(doc, s)
  out.push(
    '\n# 其他地点（只有名字，需要时移动过去再看）',
    doc.locations
      .filter((l) => !inj.locations.includes(l.id))
      .map((l) => `${l.id}=${l.name}${known.has(l.id) ? '' : '〔玩家角色还不知道这个地方，也走不过去〕'}`)
      .join('、'),
    '\n# 不在场的 NPC',
    offstage.map((n) => `${n.id}=${n.name}${s.npcs[n.id]?.location ? `（在 ${doc.locations.find((l) => l.id === s.npcs[n.id].location)?.name}）` : '（未登场）'}`).join('、'),
  )
  return { text: out.join('\n'), injected: inj, lore: checks, events: unseen, ...(doc.pages.length ? { page: shown } : {}), ...(memories.length ? { memories: memories.map((m) => ({ npc: m.npc, name: m.name, turns: m.turns.map((t) => t.idx), ...(m.recap ? { recap: m.recap.upto } : {}) })) } : {}) }
}

/** 一个地点的完整场景：地点文字、在场 NPC（含与在场玩家角色的关系）、这里的物品 */
export function renderLocation(script: WorldDoc, s: GameState, lid: string, inj: ContextInfo['injected'] = { locations: [], npcs: [], items: [], quests: [], lore: [], relations: 0 }): string[] {
  const doc = worldOf(script, s)
  const out: string[] = []
    const l = doc.locations.find((x) => x.id === lid)
    if (!l) return []
    inj.locations.push(l.id)
    out.push(`\n# 地点：${l.name}（${l.id}）`, `【玩家可见】${l.public}`)
    if (l.kp.trim()) out.push(`【仅主持人】${l.kp}`)
    out.push(`【出口】${l.exits.map((x) => `${x.to}（${x.label || doc.locations.find((y) => y.id === x.to)?.name}）${x.hidden ? (exitOpen(s, l.id, x) ? '〔已发现〕' : '〔隐藏：玩家还不知道；确实发现时调用 reveal_exit〕') : ''}`).join('、') || '无'}`)

    const npcs = doc.npcs.filter((n) => s.npcs[n.id]?.location === l.id)
    for (const n of npcs) {
      const st = s.npcs[n.id]
      inj.npcs.push(n.id)
      out.push(`\n## 在场 NPC：${n.name}（${n.id}）· ${n.title}${isImprovised(s, n.id) ? ' ·（临场加的）' : ''}${st.status ? ` ·【状态】${st.status}` : ''}${npcVars(doc, st.vars)}`, `【玩家可见】${n.public}`)
      if (n.kp.trim()) out.push(`【仅主持人】${n.kp}`)
      const present = s.players.filter((p) => p.location === l.id)
      const strangers = present.filter((p) => !knowsNpc(p, n.id))
      if (strangers.length)
        out.push(
          `【玩家认知】${strangers.map((p) => p.name).join('、')} 还不知道他叫什么、是什么人，${st.seenAs ? `只看到「${st.seenAs}」` : '还没有称呼：他出场时用 set_npc 的 seenAs 按外表给一个'}。叙述里不要直呼其名；得知名字时用 set_npc 的 known=true 记下`,
        )
      const rel = s.relations.filter((r) => r.npc === n.id && present.some((p) => p.id === r.player))
      inj.relations += rel.length
      out.push(
        `【关系表】${rel.length ? rel.map((r) => `${r.id} 对 ${s.players.find((p) => p.id === r.player)?.name}：${r.note}`).join('；') : '和在场的玩家角色没有过交集（第一次见面）'}`,
      )
    }
    const items = doc.items.filter((it) => {
      const pl = s.items[it.id]
      return (pl?.kind === 'location' && pl.id === l.id) || (pl?.kind === 'npc' && npcs.some((n) => n.id === pl.id))
    })
    if (items.length) {
      out.push('\n## 这里的物品（玩家未必已经发现）')
      for (const it of items) {
        inj.items.push(it.id)
        out.push(`- ${it.name}（${it.id}）在 ${placeLabel(doc, s, s.items[it.id])}：${it.public}${it.kp ? ` ｜仅主持人：${it.kp}` : ''}`)
      }
    }
  return out
}

/** 玩家角色知道、走得到的地点：从各自所在的地点出发，只沿已经发现的出口走 */
export function knownPlaces(doc: WorldDoc, s: GameState): Set<string> {
  const seen = new Set(s.players.map((p) => p.location))
  const queue = [...seen]
  while (queue.length) {
    const id = queue.shift()
    const l = doc.locations.find((x) => x.id === id)
    for (const x of l?.exits ?? [])
      if (exitOpen(s, l!.id, x) && !seen.has(x.to)) {
        seen.add(x.to)
        queue.push(x.to)
      }
  }
  return seen
}

/** 别处一回合写成一行：什么时间、在哪、玩家说了什么、怎么回的（回复太长截断） */
export function memoryLine(t: { input: string; narration: string; state?: unknown }, where: string): string {
  const st = t.state as GameState | null | undefined
  const when = st ? `${clockLabel(st)} · ` : ''
  const said = t.input.trim() ? `玩家「${t.input.trim()}」→ ` : ''
  const reply = t.narration.trim().replace(/\s+/g, ' ')
  return `- [${when}${where}] ${said}${reply.length > 300 ? `${reply.slice(0, 300)}…` : reply}`
}
