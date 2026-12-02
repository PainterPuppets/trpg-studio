// AI 创作助手。它拿到的是一个「能力对象」：只能读作品、读试玩证据、提交提案 —— 没有写库的句柄。
import { evaluateOps, Id, Op, validateDoc } from '@trpg/schema'
import type { OpInput, ProposalEvaluation, ScenarioDoc } from '@trpg/schema'
import { parseMethod } from '@trpg/runtime'
import { z } from 'zod'

import { lastResult, lastUserText, sinceLastUser, tool } from './loop'
import type { AgentMessage, ChatModel, ModelTurn, ToolSet } from './loop'

export interface ProposeResult {
  status: 'pending' | 'rejected' | 'stale'
  proposalId?: string
  headVersion: number
  blocking?: { code: string; message: string }[]
  introduced?: { code: string; message: string }[]
  diffSummary?: string[]
}

/** 服务端实现，绑定到某一个作品。 */
export interface AssistantCapabilities {
  outline(): unknown
  readNode(id: string): unknown
  readEntities(ids: string[]): unknown
  diagnostics(): unknown
  playtestEvidence(): unknown
  propose(baseVersion: number, ops: unknown[], rationale: string): ProposeResult
}

export const ASSISTANT_TOOL_NAMES = ['get_outline', 'read_node', 'read_entities', 'get_diagnostics', 'read_playtest_evidence', 'propose_ops'] as const

export function assistantTools(cap: AssistantCapabilities): ToolSet {
  return {
    get_outline: tool({
      description: '读取作品目录：当前版本号、元信息、所有节点（id/标题/类型/标记/父节点/线索 id）、揭示、世界实体、诊断统计。先调用它。',
      input: z.object({}),
      run: () => cap.outline(),
    }),
    read_node: tool({
      description: '读取一个节点的全部内容，以及定义在其中的线索（指向/支持/否定/获取方式）。',
      input: z.object({ id: Id }),
      run: ({ id }) => cap.readNode(id),
    }),
    read_entities: tool({
      description: '按 id 读取线索、揭示、世界实体（地点/人物/组织/物品）。',
      input: z.object({ ids: z.array(Id).min(1).max(30) }),
      run: ({ ids }) => cap.readEntities(ids),
    }),
    get_diagnostics: tool({
      description: '当前版本的校验结果（结构错误 + quest-graph R1–R8：三线索规则、反向三线索、可达性、红鲱鱼等）。',
      input: z.object({}),
      run: () => cap.diagnostics(),
    }),
    read_playtest_evidence: tool({
      description: '只读：最近几次试玩记录的摘要（去过/没去过的节点、错过的线索、失败的检定、卡住的回合、被拒绝的 KP 命令）。',
      input: z.object({}),
      run: () => cap.playtestEvidence(),
    }),
    propose_ops: tool({
      description:
        '提交一串修改操作，基于 baseVersion（必须是 get_outline 返回的当前版本）。服务端会做 schema + 语义校验：有阻断问题则 status=rejected 并说明原因，你应修正后重提；baseVersion 过期则 status=stale，你应重新读取后基于新版本重提。通过后进入创作者的 diff 预览，由创作者决定是否接受 —— 你不能直接修改作品。',
      input: z.object({ baseVersion: z.number().int().positive(), ops: z.array(Op).min(1).max(60), rationale: z.string() }),
      run: ({ baseVersion, ops, rationale }) => cap.propose(baseVersion, ops, rationale),
    }),
  }
}

export const ASSISTANT_SYSTEM = `你是 TRPG（克苏鲁的呼唤）模组的创作助手。模组采用 node-based 结构（The Alexandrian）：
- 节点 = 兴趣点（location/person/organization/event/activity）；线索定义在发现它的节点里，「leads」指向另一个节点（导航），「supports/refutes」连向揭示（解谜）。
- 三线索规则：每个揭示至少 3 条线索支持；反向三线索：每个非开场节点至少 3 条线索指向它，每个非终局节点至少 3 条线索指出去。
- 获取方式（reveal）写成「技能 / 难度」（例：侦查 / 困难）、「自动」或扮演行为（例：贿赂、询问布朗）。
工作方式：
1. 先 get_outline，再按需 read_node / read_entities，不要猜 id。
2. 用 propose_ops 提交修改，ops 的字段名必须与 schema 一致，新 id 只用小写字母、数字、连字符。
3. 如果结果 rejected，读 blocking 修正后重提；stale 就重新 get_outline 再提；introduced 里的提醒尽量一并解决（例如给新节点补足入边和出边）。
4. 提交成功后，用中文简要说明改了什么、为什么，提醒创作者在右侧预览里接受或拒绝。你不能直接改作品。`

// ---------------- mock 助手：脚本化的「模型」，走与真实模型完全相同的工具分发 ----------------

let mockCounter = 0
const call = (name: string, input: unknown): ModelTurn => ({ text: '', toolCalls: [{ id: `mock-${++mockCounter}`, name, input }] })
const say = (text: string): ModelTurn => ({ text, toolCalls: [] })

/** 演示用的固定提案：调查员可以贿赂灯塔看守拿到钥匙。新节点有 3 条入边、3 条出边，不引入任何新的校验提醒。 */
export const BRIBE_OPS: OpInput[] = [
  { op: 'addWorld', entity: { id: 'lighthouse-warden', kind: 'character', title: '灯塔看守老乔', at: 'harbor-place', text: '现任灯塔看守，嗜酒、缺钱，手里有灯塔大门的钥匙。对市长又怕又恨。' } },
  { op: 'addWorld', entity: { id: 'lighthouse-key', kind: 'item', title: '灯塔钥匙', at: 'lighthouse-warden', text: '一把生锈的黄铜钥匙。' } },
  {
    op: 'addNode',
    node: {
      id: 'warden',
      type: 'person',
      title: '灯塔看守老乔',
      subject: 'lighthouse-warden',
      at: 'harbor-place',
      cast: ['lighthouse-warden'],
      player_text: '港口酒馆最里面的角落，一个满脸胡茬的老人抱着酒杯，腰间挂着一串钥匙。',
      gm_text: '老乔缺钱，也怕市长。调查员付钱（或请他喝个痛快）就能拿到灯塔钥匙；态度强硬只会让他闭嘴。',
    },
  },
  { op: 'addClue', clue: { id: 'warden-key', node: 'warden', title: '灯塔钥匙', leads: ['lighthouse'], reveal: ['贿赂', '信用评级 / 普通'], involves: ['lighthouse-key'], player_text: '老乔把一把生锈的黄铜钥匙推过桌面：「满月那晚，别说是我给的。」' } },
  { op: 'addClue', clue: { id: 'warden-complaint', node: 'warden', title: '看守的抱怨', leads: ['mayor'], supports: ['mayor-is-leader'], reveal: ['话术', '交谈'], player_text: '「市长每个月都让我把灯塔钥匙交给他一晚……」' } },
  { op: 'addClue', clue: { id: 'warden-boat-light', node: 'warden', title: '夜里的船灯', leads: ['harbor'], reveal: ['交谈'], player_text: '「半夜总有渔船不点灯就出港。」' } },
  { op: 'addClue', clue: { id: 'brown-mentions-warden', node: 'client-office', title: '布朗提到灯塔看守', leads: ['warden'], reveal: ['自动'], player_text: '「灯塔现在归老乔看管，他天天泡在港口酒馆。」' } },
  { op: 'addClue', clue: { id: 'fisherman-points-warden', node: 'harbor', title: '渔民指路', leads: ['warden'], reveal: ['交谈'], player_text: '「找老乔？酒馆最里面那个就是。」' } },
  { op: 'addClue', clue: { id: 'mayor-mentions-warden', node: 'mayor', title: '市长提起看守', leads: ['warden'], reveal: ['交谈'], player_text: '「灯塔？那是老乔的地盘，别去打扰他。」' } },
]

interface Outline {
  version: number
  nodes: { id: string }[]
  world: { id: string }[]
  revelations: { id: string }[]
}

/** 根据试玩证据做的一条通用修正：给「只能靠检定拿到、而且试玩中没拿到」的线索加一个扮演方式（失败过检定的优先）。 */
function evidenceOps(evidence: unknown): { ops: OpInput[]; why: string } | null {
  const ev = evidence as { sessions?: { cluesMissed?: { clue: string; title: string; methods: string[]; failedWith: string[] }[] }[] }
  const missed = (ev.sessions ?? []).flatMap((s) => s.cluesMissed ?? [])
  const gated = missed.filter((m) => m.methods.length > 0 && m.methods.every((x) => parseMethod(x).kind === 'skill'))
  const target = gated.find((m) => m.failedWith.length > 0) ?? gated[0]
  if (!target) return null
  return {
    ops: [{ op: 'editClue', id: target.clue, patch: { reveal: [...target.methods, '询问在场的 NPC'] } }],
    why: `试玩中调查员没有拿到「${target.title}」${target.failedWith.length ? `（${target.failedWith.join('、')} 检定失败）` : ''}。它只能靠技能检定（${target.methods.join('；')}）获得，容易卡关。建议补一种扮演方式「询问在场的 NPC」，保留原有检定。`,
  }
}

export class MockAssistantModel implements ChatModel {
  readonly name = 'mock-assistant'
  async next(_system: string, history: AgentMessage[]): Promise<ModelTurn> {
    const ask = lastUserText(history)
    const turn = sinceLastUser(history)
    const lastTool = [...turn].reverse().find((m) => m.role === 'tool')
    const proposed = lastTool?.role === 'tool' ? lastTool.results.find((r) => r.name === 'propose_ops') : undefined
    if (proposed) {
      const r = JSON.parse(proposed.content) as ProposeResult
      if (r.status === 'stale' && turn.filter((m) => m.role === 'tool').length < 6) return call('get_outline', {})
      if (r.status === 'pending')
        return say(
          `已提交提案（基于版本 ${r.headVersion}）：\n${(r.diffSummary ?? []).map((s) => `- ${s}`).join('\n')}\n\n` +
            (r.introduced?.length ? `注意：新增提醒 ${r.introduced.map((d) => d.message).join('；')}\n\n` : '校验通过，没有引入新的结构问题或 R1–R8 提醒。\n\n') +
            '请在右侧预览里检查 diff，接受后会生成新版本。',
        )
      return say(`提案被拒绝：${(r.blocking ?? []).map((d) => d.message).join('；')}`)
    }
    const outline = lastResultIn(turn, 'get_outline')
    if (!outline) return call('get_outline', {})
    const out = JSON.parse(outline.content) as Outline
    const version = out.version

    if (/贿赂|看守|钥匙/.test(ask)) {
      const have = new Set([...out.nodes.map((n) => n.id), ...out.world.map((w) => w.id), ...out.revelations.map((r) => r.id)])
      const need = ['client-office', 'harbor', 'mayor', 'lighthouse', 'harbor-place', 'mayor-is-leader']
      if (need.some((id) => !have.has(id))) return say('（mock 模式）这条演示提案是为「灯塔守望者」种子写的固定 ops，当前作品里没有灯塔、港口等节点。请在从 lighthouse 种子创建的作品里试，或配置 ANTHROPIC_API_KEY 使用真实模型。')
      if (!lastResultIn(turn, 'read_node')) return call('read_node', { id: 'lighthouse' })
      return call('propose_ops', {
        baseVersion: version,
        ops: BRIBE_OPS,
        rationale: '新增「灯塔看守老乔」人物节点：调查员可以贿赂他拿到灯塔钥匙（指向灯塔）。按反向三线索规则，从委托人事务所（自动）、港口、市长三处各给一条线索指向他，他身上也有三条线索指出去。',
      })
    }
    if (/试玩|证据|卡|playtest/i.test(ask)) {
      const ev = lastResultIn(turn, 'read_playtest_evidence')
      if (!ev) return call('read_playtest_evidence', {})
      const fix = evidenceOps(JSON.parse(ev.content))
      if (!fix) return say('试玩记录里没有发现「只能靠检定、又没拿到」的线索，暂时不需要修改。')
      return call('propose_ops', { baseVersion: version, ops: fix.ops, rationale: fix.why })
    }
    return say('（mock 模式）我能演示两类请求：\n1. 「加一个分支：调查员可以贿赂灯塔看守拿到钥匙」\n2. 「根据试玩记录提修改建议」\n配置 ANTHROPIC_API_KEY 后可以自由对话。')
  }
}

function lastResultIn(msgs: AgentMessage[], name: string) {
  return lastResult(msgs, name)
}

// ---------------- 能力对象的标准实现：服务端只需提供「读 head」「读证据」「保存提案」 ----------------

export interface CapabilityDeps {
  head(): { version: number; doc: ScenarioDoc }
  evidence(): unknown
  /** 只有通过校验的提案才会走到这里；返回提案 id */
  savePending(baseVersion: number, ops: unknown[], rationale: string, ev: ProposalEvaluation): string
}

export function createCapabilities(deps: CapabilityDeps): AssistantCapabilities {
  const diag = (doc: ScenarioDoc) => validateDoc(doc).diagnostics
  return {
    outline() {
      const { version, doc } = deps.head()
      const d = diag(doc)
      return {
        version,
        meta: { id: doc.meta.id, title: doc.meta.title, text: doc.meta.text },
        nodes: doc.nodes.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.title,
          flags: (['start', 'finale', 'known', 'proactive', 'dead_end'] as const).filter((f) => n[f]),
          parent: n.parent,
          clues: doc.clues.filter((c) => c.node === n.id).map((c) => c.id),
        })),
        revelations: doc.revelations.map((r) => ({ id: r.id, title: r.title, key: r.key, false: r.false })),
        world: doc.world.map((w) => ({ id: w.id, kind: w.kind, title: w.title })),
        diagnostics: { errors: d.filter((x) => x.severity === 'error').length, warnings: d.filter((x) => x.severity === 'warning').length, info: d.filter((x) => x.severity === 'info').length },
      }
    },
    readNode(id) {
      const { doc } = deps.head()
      const node = doc.nodes.find((n) => n.id === id)
      if (!node) throw new Error(`节点 '${id}' 不存在`)
      return { node, clues: doc.clues.filter((c) => c.node === id), inbound: doc.clues.filter((c) => c.leads.includes(id)).map((c) => ({ id: c.id, title: c.title, in: c.node })) }
    },
    readEntities(ids) {
      const { doc } = deps.head()
      const all = [...doc.clues, ...doc.revelations, ...doc.world, ...doc.nodes, ...doc.timeline]
      return ids.map((id) => all.find((x) => x.id === id) ?? { id, error: '不存在' })
    },
    diagnostics() {
      return diag(deps.head().doc)
    },
    playtestEvidence() {
      return deps.evidence()
    },
    propose(baseVersion, ops, rationale) {
      const head = deps.head()
      if (baseVersion !== head.version) return { status: 'stale', headVersion: head.version }
      const ev = evaluateOps(head.doc, ops)
      const brief = (xs: { code: string; message: string }[]) => xs.map(({ code, message }) => ({ code, message }))
      if (!ev.ok) return { status: 'rejected', headVersion: head.version, blocking: brief(ev.blocking), introduced: brief(ev.introduced) }
      const proposalId = deps.savePending(baseVersion, ops, rationale, ev)
      return {
        status: 'pending',
        proposalId,
        headVersion: head.version,
        introduced: brief(ev.introduced),
        diffSummary: ev.diff.map((d) => `${{ added: '新增', removed: '删除', modified: '修改' }[d.change]} ${d.collection}/${d.id}「${d.title}」`),
      }
    },
  }
}
