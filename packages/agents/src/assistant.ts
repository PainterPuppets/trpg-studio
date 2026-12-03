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

实体字段（upsert 时按这个形状写；id 只能用小写英文、数字和连字符）：
- meta：{ title, subtitle, premise, kp, opening, startLocation: 地点id, startDay, startHour }
- locations：{ id, name, public, kp, exits: [{ to: 地点id, label: "出口说明", hidden: false }] }。出口要双向写：A 的 exits 里有 B，B 的 exits 里也要有 A
- npcs：{ id, name, title: "一句话身份", public, kp, location: 地点id 或 null }
- items：{ id, name, public, kp, at: { kind: "location", id: 地点id } | { kind: "npc", id: NPCid } | { kind: "player" } | { kind: "nowhere" } }
- quests：{ id, name, public, kp, steps: ["步骤标题", …], startActive: true/false }
- lore：{ id, title, content, keys: ["触发词", …], always: false, visibility: "kp" | "public" }（注意世界书用 title 和 content，不是 name 和 kp）
- 删除实体：{ op: "delete", kind, id }，引用它的出口、位置会自动清理。空白作品里的「起点」可以直接改写成开局地点，用不上就删掉（同时把 meta.startLocation 指向新的开局地点）

工作方式：
- 先用 list_entities / read_entity / search 看清现状，再调用 propose_changes 提出修改。一次提案可以包含多个实体。
- patch 只写要改的字段；改长文字时给出完整的新文字。新建实体用 upsert，id 用小写英文和连字符。
- 提案会进入草稿等待作者审阅，不会直接生效。提案后用一两句话说明改了什么、为什么。
- 只是提问时直接回答，不要提案。

从零起草（作者消息以「（从零起草）」开头，作品是空白的，只有一个「起点」地点和一名默认调查员）：
- 按作者的一句话设想，一次提出一份能直接开玩的骨架：meta（title、subtitle、premise、opening、kp，kp 里写清真相、流程和至少两种结局，startLocation 指向开局地点）；4–6 个地点，出口要双向连通；3–5 个 NPC（每人写清 public 和 kp：秘密、怎样才会松口）；1–2 个任务（3 个步骤）；2–3 条世界书（至少一条 always 的时代背景）。
- 「起点」可以用 patch 改名改写成开局地点，不必删除。调查员保留默认的那一个。
- 尽量放进一次 propose_changes；太长可以分两三次（后面的提案可以引用前面新建的实体）。要写得紧凑：每段 public 一两句，每段 kp 两三句，meta.kp 不超过四百字。作者之后会让你逐个扩写。
- 不要先读其他实体，作品是空的。附了文档的话先读文档（长的先看结构、再读要用的部分），按文档起草，文档没写的再按设想补；没附文档就直接提案。
- 先提案，再用三五句话说明这个模组怎么玩、作者接下来最值得补什么。

附件（作者上传的文档：设定、大纲、旧模组、跑团记录……）：
- 消息末尾会列出附件和 id。短的附件全文已经附在消息里；长的只给开头，用 read_attachment 分段读（from 是起始字数），用 search_attachment 找关键词。
- 先弄清文档的结构（目录、章节），再按需要读相关部分，不必从头读到尾；读到的内容足够就动手。
- 「按文档改」时以文档为准，但写进剧本时仍然遵守上面的结构：地点、NPC、物品、任务各两段文字，加最少的结构字段。改写成适合 KP 和玩家的文字，不要整段照搬原文。
- 文档和现有剧本冲突、或者文档里没写清楚的地方，在说明里指出来，不要自己编造。
- 文档很长、要改的很多时，可以分几次提案（每次一组相关实体，比如先地点再 NPC），后一次可以引用前一次新建的实体；作者需要按顺序接受。`

/** 附件来源：服务端从数据库读；工具只能读当前工作区的附件 */
export interface AttachmentSource {
  list: () => { id: string; name: string; chars: number }[]
  text: (id: string) => string
}
const READ_MAX = 12000

export function assistantTools(doc: () => WorldDoc, onPropose: (p: Proposal) => string, files?: AttachmentSource): ToolSet {
  /** 这一轮已经提出、还没被接受的修改 */
  const staged: Change[] = []
  const fileTools: ToolSet = files
    ? {
        list_attachments: tool({
          description: '列出作者上传的附件（id、文件名、字数）',
          input: z.object({}),
          run: () => files.list(),
        }),
        read_attachment: tool({
          description: `分段读附件的文字。from 是起始位置（字数，从 0 开始），length 默认 6000，最多 ${READ_MAX}`,
          input: z.object({ id: z.string(), from: z.number().int().min(0).default(0), length: z.number().int().min(100).max(READ_MAX).default(6000) }),
          run: ({ id, from, length }) => {
            const f = files.list().find((x) => x.id === id)
            if (!f) throw new Error(`没有 id 为「${id}」的附件`)
            const t = files.text(id)
            const end = Math.min(t.length, from + length)
            const more = end < t.length ? `\n\n（后面还有 ${t.length - end} 字，下一段 from=${end}）` : '\n\n（已读到结尾）'
            return `《${f.name}》第 ${from}–${end} 字，共 ${t.length} 字：\n\n${t.slice(from, end)}${more}`
          },
        }),
        search_attachment: tool({
          description: '在附件里搜索关键词，返回命中位置（from）和前后文；再用 read_attachment 从附近读',
          input: z.object({ id: z.string(), query: z.string().min(1) }),
          run: ({ id, query }) => {
            const f = files.list().find((x) => x.id === id)
            if (!f) throw new Error(`没有 id 为「${id}」的附件`)
            const t = files.text(id)
            const hits: { from: number; text: string }[] = []
            let i = t.indexOf(query)
            while (i >= 0 && hits.length < 10) {
              hits.push({ from: Math.max(0, i - 200), text: t.slice(Math.max(0, i - 200), i + query.length + 200) })
              i = t.indexOf(query, i + query.length)
            }
            return hits.length ? hits : `《${f.name}》里没有「${query}」`
          },
        }),
      }
    : {}
  return {
    ...fileTools,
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
        // 同一轮里的提案叠在一起校验：后一个提案可以引用前一个新建的实体（作者接受时按顺序接受）
        const before = staged.length ? applyChanges(doc(), staged) : doc()
        let after: WorldDoc
        try {
          after = applyChanges(before, changes)
        } catch (e) {
          if (e instanceof ChangeError) throw new Error(`提案不合法：${e.message}`)
          throw e
        }
        const diff = diffDocs(before, after)
        staged.push(...changes)
        const id = onPropose({ summary, changes, diff })
        return `已提交提案 ${id}：${diff.map((d) => `${d.type === 'added' ? '新增' : d.type === 'removed' ? '删除' : '修改'} ${d.name}${d.fields.length && d.type === 'changed' ? `（${d.fields.map((f) => f.field).join('、')}）` : ''}`).join('；')}`
      },
    }),
  }
}

export async function runAssistant(opts: { model: ChatModel; doc: () => WorldDoc; history: AgentMessage[]; onPropose: (p: Proposal) => string; attachments?: AttachmentSource; on?: AgentHandlers; signal?: AbortSignal }) {
  // 有附件时要读文档、可能分几次提案，步数放宽
  const maxSteps = opts.attachments?.list().length ? 24 : 10
  return runAgent({ model: opts.model, system: SYSTEM, tools: assistantTools(opts.doc, opts.onPropose, opts.attachments), history: opts.history, maxSteps, on: opts.on, signal: opts.signal })
}
