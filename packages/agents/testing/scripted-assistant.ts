// 脚本创作助手：**只给测试和 e2e 用**，产品代码不引用。识别「提到了哪个实体」+「要新增/修改/删除」，
// 走和真实模型一样的工具（读 → 提案），所以草稿、审阅、合并流程都是真的；但它不会真正改写文字，只会把要求追加进 KP 说明。
import { type Change, entityName, type Entity, KINDS, type Kind, type WorldDoc } from '@trpg/schema'

import { type AgentMessage, type ChatModel, lastResult, lastUserText, type ModelTurn, sinceLastUser } from '../src/loop'
import { DRAFT_PREFIX } from '../src/assistant'

export class ScriptedAssistant implements ChatModel {
  readonly name = 'scripted-assistant'
  constructor(private doc: () => WorldDoc) {}

  private mentioned(t: string): { kind: Kind; e: Entity } | null {
    const d = this.doc()
    let best: { kind: Kind; e: Entity; len: number } | null = null
    for (const kind of KINDS)
      for (const e of d[kind] as Entity[]) {
        const words = [entityName(e), ...entityName(e).split(/\s*[·・]\s*/), 'title' in e && typeof e.title === 'string' && kind === 'npcs' ? e.title.split(/\s*·\s*/)[0] : ''].filter((w) => w.length >= 2)
        for (const w of words) if (t.includes(w) && (!best || w.length > best.len)) best = { kind, e, len: w.length }
      }
    return best
  }

  async next(_system: string, history: AgentMessage[]): Promise<ModelTurn> {
    // 压缩：只数一数记录里有几条，写一份固定格式的摘要
    if (lastUserText(history).includes('<对话记录>')) return { text: `## 作者想要什么\n（脚本助手的摘要）记录里有 ${(lastUserText(history).match(/【用户】/g) ?? []).length} 条作者消息。`, toolCalls: [] }
    const raw = lastUserText(history).replace(/^【上下文交接】[\s\S]*?\n---\n\n/, '').replace(/^【[^】]*】\n\n/, '')
    const noEdit = /^（只回答问题|^（先列出修改计划/.test(raw)
    const t = raw.replace(/^（[^）]*）/, '')
    const stage = sinceLastUser(history).filter((m) => m.role === 'assistant').length
    const call = (name: string, input: unknown) => ({ text: '', toolCalls: [{ id: `ma_${history.length}_${stage}`, name, input }] })
    const d = this.doc()
    const target = this.mentioned(t)

    // 「先问我」：用 ask_author 问一个问题，这一轮结束；作者回答（「关于「…」：选项」）后按回答说一句
    if (/先问我/.test(t) && stage === 0) return call('ask_author', { question: '先确认一下：这次改动做多大？', options: [{ label: '小改', description: '只动一处文字', recommended: true }, { label: '大改', description: '重写整段设定' }] })
    const answered = /^关于「先确认一下：这次改动做多大？」：(.+)$/.exec(t)
    if (answered) return { text: `（脚本助手）好，按「${answered[1]}」来。`, toolCalls: [] }

    if (noEdit) {
      if (stage === 0 && target) return call('read_entity', { id: target.e.id })
      return {
        text: raw.startsWith('（先列出')
          ? `（脚本助手）计划：${target ? `修改「${entityName(target.e)}」的 KP 说明，把这条要求写进去` : '先确认要改哪个实体'}。确认后切到「直接改」再发一次。`
          : `（脚本助手）${target ? `「${entityName(target.e)}」目前的玩家可见描述是：${(target.e as { public?: string }).public ?? ''}` : '没认出你问的是哪个实体。'}`,
        toolCalls: [],
      }
    }

    // 带附件：读附件 → 把文档要点作为一条世界书提案（验证上传 → 工具读取 → 提案这条路是通的）
    const att = /【附件《(.+?)》id: (\S+?)，/.exec(lastUserText(history))
    if (att) {
      const [, name, id] = att
      if (stage === 0) return call('read_attachment', { id, offset: 1, limit: 50 })
      if (stage === 1) {
        const r = lastResult(history, 'read_attachment')
        // 结果是带行号的行（「    3\t正文」），去掉行号
        const body = (r?.content ?? '')
          .split('\n')
          .filter((l) => /^\s*\d+\t/.test(l))
          .map((l) => l.replace(/^\s*\d+\t/, ''))
          .join('\n')
          .slice(0, 300)
        const lore = { op: 'upsert', kind: 'lore', entity: { id: `doc-${d.lore.length + 1}`, title: `文档：${name}`, keys: [], always: false, content: body } }
        // 从设定集起草：骨架（标题取文件名）+ 文档要点
        if (raw.startsWith(DRAFT_PREFIX)) {
          const idea = raw.slice(DRAFT_PREFIX.length).split('\n\n【附件')[0].trim()
          return call('propose_changes', { summary: `按《${name}》起草模组骨架`, changes: [...draftSkeleton(`「${name.replace(/\.[^.]+$/, '')}」${idea}`, d), lore] })
        }
        return call('propose_changes', { summary: `按《${name}》补一条世界书`, changes: [lore] })
      }
      const r = lastResult(history, 'propose_changes')
      return { text: r && !r.isError ? `${r.content}。\n\n（脚本助手只把文档开头记成一条世界书；真实模型会按文档改写相关实体。）` : summarize(r), toolCalls: [] }
    }

    // 从零起草：脚本不会写作，只按设想搭一个能开玩的骨架（真实模型会写完整的模组）
    if (raw.startsWith(DRAFT_PREFIX)) {
      if (stage === 0) return call('read_entity', { id: 'meta' })
      if (stage === 1) return call('propose_changes', { summary: '按设想起草模组骨架', changes: draftSkeleton(raw.slice(DRAFT_PREFIX.length).trim(), d) })
      const r = lastResult(history, 'propose_changes')
      return { text: r && !r.isError ? `${r.content}。\n\n（脚本助手只会搭骨架：三个地点、一个 NPC、一个任务。接上真实模型后会按你的设想写出完整的模组。）` : summarize(r), toolCalls: [] }
    }

    // 新增 NPC
    const add = /(新增|加一个|添加|新建|加个)/.test(t) && /(NPC|npc|人物|角色)/.test(t)
    if (add) {
      const name = (/[：:]\s*([^，,。\s]+)/.exec(t)?.[1] ?? '新人物').slice(0, 12)
      const loc = d.locations.find((l) => t.includes(l.name) || l.name.split(/\s*·\s*/).some((w) => w.length >= 2 && t.includes(w)))
      if (stage === 0) return call('list_entities', { kind: 'npcs' })
      if (stage === 1)
        return call('propose_changes', {
          summary: `新增 NPC ${name}`,
          changes: [{ op: 'upsert', kind: 'npcs', entity: { id: `npc-${d.npcs.length + 1}`, name, title: '', public: '（待补充外貌与第一印象）', kp: t, location: loc?.id ?? null } }],
        })
      return { text: summarize(lastResult(history, 'propose_changes')), toolCalls: [] }
    }

    if (target && /(删除|删掉|去掉这个)/.test(t)) {
      if (stage === 0) return call('read_entity', { id: target.e.id })
      if (stage === 1) return call('propose_changes', { summary: `删除 ${entityName(target.e)}`, changes: [{ op: 'delete', kind: target.kind, id: target.e.id }] })
      return { text: summarize(lastResult(history, 'propose_changes')), toolCalls: [] }
    }

    if (target && /(改|让|加|写|补充|更|增加|设定|应该)/.test(t) && 'kp' in target.e) {
      if (stage === 0) return call('read_entity', { id: target.e.id })
      if (stage === 1)
        return call('propose_changes', {
          summary: `按要求补充 ${entityName(target.e)} 的 KP 说明`,
          changes: [{ op: 'patch', kind: target.kind, id: target.e.id, fields: { kp: `${(target.e as { kp: string }).kp}\n\n${t}`.trim() } }],
        })
      return { text: summarize(lastResult(history, 'propose_changes')), toolCalls: [] }
    }

    if (stage === 0 && target) return call('read_entity', { id: target.e.id })
    return {
      text: target
        ? `（脚本助手）我读了「${entityName(target.e)}」。接上真实模型后我能回答关于它的问题；可以试试：「让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影」。`
        : '（脚本助手）没认出你说的是哪个实体。可以试试：「让葛老四更难开口：只有把水灾记录拿给他看，他才肯说出夜里的人影」，或「加一个 NPC：药铺的孙婆婆，在青石老街」。',
      toolCalls: [],
    }
  }
}

function summarize(r: { content: string; isError: boolean } | null): string {
  if (!r) return '（没有生成提案）'
  if (r.isError) return `提案没有通过校验：${r.content}`
  return `${r.content}。\n\n（脚本助手只会把你的要求原样追加进 KP 说明；接上真实模型后会真正改写文字。）`
}

function draftSkeleton(idea: string, d: WorldDoc): Change[] {
  const quoted = /[「《“"]([^」》”"]{1,20})[」》”"]/.exec(idea)?.[1]
  const title = (quoted ?? idea.split(/[，,。.；;！!？?\s]/)[0] ?? '').slice(0, 16) || '新模组'
  const start = d.meta.startLocation
  return [
    { op: 'meta', fields: { title, premise: idea, opening: `${idea}\n\n故事从这里开始。`, kp: `【真相】（待补充）\n\n【模组流程】从「开局之地」出发，去「线索之地」找到线索，在「真相之地」揭开真相。\n\n【结局】①（待补充）②（待补充）。游戏结束时调用 end_game。` } },
    { op: 'patch', kind: 'locations', id: start, fields: { name: '开局之地', public: '（待补充：玩家一开始看到的场景）', exits: [{ to: 'clue-place', label: '线索之地' }], map: { x: 160, y: 200 } } },
    { op: 'upsert', kind: 'locations', entity: { id: 'clue-place', name: '线索之地', public: '（待补充）', kp: '（待补充：这里能找到什么、需要什么检定）', exits: [{ to: start, label: '回开局之地' }, { to: 'truth-place', label: '真相之地' }], map: { x: 420, y: 200 } } },
    { op: 'upsert', kind: 'locations', entity: { id: 'truth-place', name: '真相之地', public: '（待补充）', kp: '（待补充：高潮在这里发生）', exits: [{ to: 'clue-place', label: '回线索之地' }], map: { x: 680, y: 200 } } },
    { op: 'upsert', kind: 'npcs', entity: { id: 'key-npc', name: '关键人物', title: '（待补充）', public: '（待补充：外貌与第一印象）', kp: '（待补充：秘密，以及怎样才会松口）', location: 'clue-place' } },
    { op: 'upsert', kind: 'quests', entity: { id: 'main-quest', name: title, public: idea, steps: ['到线索之地调查', '让关键人物开口', '揭开真相'], startActive: true } },
  ]
}