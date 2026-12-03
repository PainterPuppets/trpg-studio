// 创作助手：读作品、提出修改（changeset）。修改先进会话草稿，由作者逐条或整体接受，不直接写主线。
import { applyChanges, Change, ChangeError, diffDocs, type EntityDiff, entityName, KINDS, locate, type WorldDoc } from '@trpg/schema'
import { z } from 'zod'

import { type AgentHandlers, type AgentMessage, type ChatModel, runAgent, tool, type ToolSet } from './loop'

/** 「用一句话让 AI 起草」发出的消息前缀（前端 Works.tsx 用同一个字符串） */
export const DRAFT_PREFIX = '（从零起草）'

export interface Proposal {
  summary: string
  changes: Change[]
  diff: EntityDiff[]
}

const SYSTEM = `你是跑团模组编辑器里的创作助手，帮作者修改一个《克苏鲁的呼唤》模组。

作品结构（刻意保持简单）：
- 每个实体（地点、NPC、物品、任务、世界书）主要是两段文字：public（玩家可见）和 kp（只给 AI KP 看：秘密、动机、怎样才会松口、检定建议）。
- 结构化字段只有引擎必须追踪的：地点出口 exits、NPC 起始位置 location、物品起始位置 at、任务步骤 steps、世界书触发词 keys / always / visibility、调查员数值。
- 不要发明新字段。检定难度、开口条件、态度变化等，都用自然语言写进 kp 文字。运行时的态度和记忆由游戏里的关系表处理，不属于设定。
- 模组总览（meta.kp）每轮都会给 AI KP：真相、流程、结局写在那里。

工作方式：
- 先用 list_entities / read_entity / search 看清现状，再调用 propose_changes 提出修改。一次提案可以包含多个实体。
- patch 只写要改的字段；改长文字时给出完整的新文字。新建实体用 upsert，id 用小写英文和连字符。
- 提案会进入草稿等待作者审阅，不会直接生效。提案后用一两句话说明改了什么、为什么。
- 只是提问时直接回答，不要提案。

从零起草（作者消息以「（从零起草）」开头，作品是空白的，只有一个「起点」地点和一名默认调查员）：
- 按作者的一句话设想，一次提出一份能直接开玩的骨架：meta（title、subtitle、premise、opening、kp，kp 里写清真相、流程和至少两种结局，startLocation 指向开局地点）；4–6 个地点，出口要双向连通；3–5 个 NPC（每人写清 public 和 kp：秘密、怎样才会松口）；1–2 个任务（3 个步骤）；2–3 条世界书（至少一条 always 的时代背景）。
- 「起点」可以用 patch 改名改写成开局地点，不必删除。调查员保留默认的那一个。
- 全部内容放进**一次** propose_changes（还没接受的提案不会进草稿，分几次提的话，后面的提案引用不到前面新建的地点）。所以要写得紧凑：每段 public 一两句，每段 kp 两三句，meta.kp 不超过四百字。作者之后会让你逐个扩写。
- 不要先读其他实体，作品是空的；直接提案。
- 先提案，再用三五句话说明这个模组怎么玩、作者接下来最值得补什么。`

export function assistantTools(doc: () => WorldDoc, onPropose: (p: Proposal) => string): ToolSet {
  return {
    list_entities: tool({
      description: '列出作品里的实体（id、名称、一句话）。kind 可选：locations npcs items quests lore investigators',
      input: z.object({ kind: z.enum(KINDS).optional() }),
      run: ({ kind }) => {
        const d = doc()
        const kinds = kind ? [kind] : KINDS
        return kinds.map((k) => ({ kind: k, entities: (d[k] as { id: string }[]).map((e) => ({ id: e.id, name: entityName(e as never), public: ((e as { public?: string; content?: string }).public ?? (e as { content?: string }).content ?? '').slice(0, 40) })) }))
      },
    }),
    read_entity: tool({
      description: '读取一个实体的完整内容；id 为 meta 时读取模组总览',
      input: z.object({ id: z.string() }),
      run: ({ id }) => {
        const d = doc()
        if (id === 'meta') return d.meta
        const hit = locate(d, id)
        if (!hit) throw new Error(`没有 id 为「${id}」的实体`)
        return { kind: hit.kind, ...hit.entity }
      },
    }),
    search: tool({
      description: '在所有文字里搜索关键词，返回命中的实体',
      input: z.object({ query: z.string().min(1) }),
      run: ({ query }) => {
        const d = doc()
        const hits: { kind: string; id: string; name: string }[] = []
        if (JSON.stringify(d.meta).includes(query)) hits.push({ kind: 'meta', id: 'meta', name: '模组总览' })
        for (const k of KINDS) for (const e of d[k] as { id: string }[]) if (JSON.stringify(e).includes(query)) hits.push({ kind: k, id: e.id, name: entityName(e as never) })
        return hits
      },
    }),
    propose_changes: tool({
      description: '提出一组修改（进入草稿等待作者审阅）。changes 的格式：{op:"patch",kind,id,fields} | {op:"upsert",kind,entity} | {op:"delete",kind,id} | {op:"meta",fields}',
      input: z.object({ summary: z.string().describe('一句话说明这组修改'), changes: z.array(Change).min(1) }),
      run: ({ summary, changes }) => {
        const before = doc()
        let after: WorldDoc
        try {
          after = applyChanges(before, changes)
        } catch (e) {
          if (e instanceof ChangeError) throw new Error(`提案不合法：${e.message}`)
          throw e
        }
        const diff = diffDocs(before, after)
        const id = onPropose({ summary, changes, diff })
        return `已提交提案 ${id}：${diff.map((d) => `${d.type === 'added' ? '新增' : d.type === 'removed' ? '删除' : '修改'} ${d.name}${d.fields.length && d.type === 'changed' ? `（${d.fields.map((f) => f.field).join('、')}）` : ''}`).join('；')}`
      },
    }),
  }
}

export async function runAssistant(opts: { model: ChatModel; doc: () => WorldDoc; history: AgentMessage[]; onPropose: (p: Proposal) => string; on?: AgentHandlers; signal?: AbortSignal }) {
  return runAgent({ model: opts.model, system: SYSTEM, tools: assistantTools(opts.doc, opts.onPropose), history: opts.history, maxSteps: 10, on: opts.on, signal: opts.signal })
}
