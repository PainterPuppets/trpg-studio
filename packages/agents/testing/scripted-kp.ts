// 脚本 KP：**只给测试和 e2e 用**，产品代码不引用。它不读文字，只按关键词走演示模组「渡口夜灯」的一条路径，
// 但每一步都和真实模型一样通过引擎工具改世界，所以测试能验证检定、拒绝、关系表这些真实行为。
import type { GameState, PlayerState } from '@trpg/runtime'
import type { WorldDoc } from '@trpg/schema'

import { kpAction } from '../src/kp'
import { type AgentMessage, type ChatModel, lastUserText, type ModelTurn, sinceLastUser, type ToolCall } from '../src/loop'

type Results = { name: string; content: string; isError: boolean }[]
type Step = (ctx: { s: GameState; p: PlayerState; last: Results }) => { calls: [string, Record<string, unknown>][] } | { text: string }

const ok = (last: Results, name: string) => last.find((r) => r.name === name && !r.isError)
const passed = (last: Results) => /检定成功/.test(ok(last, 'roll_check')?.content ?? '')

export class ScriptedKp implements ChatModel {
  readonly name = 'scripted-kp'
  private steps: Step[] | null = null
  constructor(
    private doc: WorldDoc,
    private get: () => GameState,
    private player: string | null,
  ) {}

  /** TRPG_SCRIPT_DELAY_MS 设了就逐字吐出叙述（录制演示 GIF 用；测试里不设） */
  readonly stream?: ChatModel['stream'] = Number(process.env.TRPG_SCRIPT_DELAY_MS) > 0
    ? async (system, history, _tools, onText, signal) => {
        const turn = await this.next(system, history)
        const ms = Number(process.env.TRPG_SCRIPT_DELAY_MS)
        for (let i = 0; i < turn.text.length; i += 3) {
          signal?.throwIfAborted()
          onText(turn.text.slice(i, i + 3))
          await new Promise((r) => setTimeout(r, ms))
        }
        return turn
      }
    : undefined

  /** 脚本里只含推荐行动（已从 KP 拿掉，改由推荐器负责）的步骤会被跳过 */
  private skipped = 0

  async next(_system: string, history: AgentMessage[]): Promise<ModelTurn> {
    // 压缩成前情提要：脚本 KP 不会总结，只列出记录里的玩家行动
    if (lastUserText(history).includes('<对话记录>')) return { text: `## 剧情经过\n${(lastUserText(history).match(/【用户】.*/g) ?? []).map((l) => `- ${l.slice(4)}`).join('\n')}`, toolCalls: [] }
    const since = sinceLastUser(history)
    const stage = since.filter((m) => m.role === 'assistant').length
    const s = this.get()
    const p = s.players.find((x) => x.id === this.player) ?? s.players[0]
    if (stage === 0) {
      this.steps = this.plan(kpAction(lastUserText(history)).replace(/^\[[^\]]+\]\s*/, ''), s, p)
      this.skipped = 0
    }
    const lastTool = [...since].reverse().find((m) => m.role === 'tool')
    const last: Results = lastTool && lastTool.role === 'tool' ? lastTool.results : []
    let out: ReturnType<Step>
    let calls: [string, Record<string, unknown>][]
    for (;;) {
      const step = this.steps![stage + this.skipped] ?? (() => ({ text: '（脚本 KP 没有更多内容）' }))
      out = step({ s, p, last })
      if ('text' in out) return { text: out.text, toolCalls: [] }
      calls = out.calls.filter(([name]) => name !== 'suggest_actions')
      if (calls.length) break
      this.skipped++
    }
    const toolCalls: ToolCall[] = calls.map(([name, input], i) => ({ id: `script_${s.turn}_${stage}_${i}`, name, input: { player: p.id, ...input } }))
    // 没有 player 参数的命令去掉 player
    for (const c of toolCalls) if (['set_npc', 'give_item', 'update_quest', 'note', 'advance_time', 'suggest_actions', 'end_game', 'damage', 'inspect'].includes(c.name)) delete (c.input as Record<string, unknown>).player
    return { text: '', toolCalls }
  }

  private loc(p: PlayerState) {
    return this.doc.locations.find((l) => l.id === p.location)!
  }
  private here(s: GameState, p: PlayerState, npc: string) {
    return s.npcs[npc]?.location === p.location
  }
  private rel(s: GameState, p: PlayerState, npc: string) {
    return s.relations.filter((r) => r.npc === npc && r.player === p.id)
  }
  private describe(s: GameState, p: PlayerState, to?: string): string {
    const l = this.doc.locations.find((x) => x.id === (to ?? p.location))!
    const npcs = this.doc.npcs.filter((n) => s.npcs[n.id]?.location === l.id)
    const who = npcs.map((n) => {
      const r = this.rel(s, p, n.id)
      if (!r.length) return `${n.title ? n.title + ' ' : ''}${n.name}在这里。`
      const note = r.at(-1)!.note
      return `${n.name}认出了你——${note.includes('厌恶') ? '他的脸立刻沉了下来' : note.includes('打发') ? '「又是你？」他头也不抬' : '冲你点了点头'}。`
    })
    return [l.public, ...who].join('\n\n')
  }


  private plan(t: string, s: GameState, p: PlayerState): Step[] {
    const doc = this.doc
    const here = this.loc(p)
    const name = p.name
    type Call = [string, Record<string, unknown>]
    const sugg = (options: string[]): Call => ['suggest_actions', { options: [...new Set(options)].slice(0, 4) }]
    const has = (...words: string[]) => words.some((w) => t.includes(w))
    const attack = () => has('攻击', '扑', '抓住', '开枪', '揍', '打他', '动手')
    const exitText = (x: { to: string; label: string }) => {
      const l = x.label || doc.locations.find((y) => y.id === x.to)!.name
      return /^(回|出门|翻窗|沿河)/.test(l) ? l : `去${l}`
    }
    /** 当前地点的出口建议 */
    const nav = (locId = here.id, n = 2) => doc.locations.find((l) => l.id === locId)!.exits.filter((x) => !x.hidden).slice(0, n).map(exitText)
    const present = (id: string) => this.here(s, p, id)
    const lanternAt = s.items['han-lantern']

    // —— 人影 / 认出之前的阿水 ——
    const figure = present('wet-figure') ? 'wet-figure' : present('a-shui') && here.id !== 'river-shrine' ? 'a-shui' : null
    if (figure && attack()) {
      let hit = false
      return [
        () => ({ calls: [['opposed_check', { skill: '斗殴', npc: figure, npcSkill: '闪避', npcValue: 40, defender: 'npc', reason: '扑向人影' }]] }),
        ({ last }) => {
          hit = (ok(last, 'opposed_check')?.content ?? '').endsWith(`${name} 胜`)
          const holds = lanternAt?.kind === 'npc' && (lanternAt as { id: string }).id === figure
          return hit
            ? { calls: [['damage', { target: figure, amount: '1d3', reason: '拳头命中' }], ...(holds ? [['give_item', { item: 'han-lantern', to: p.location, reason: '马灯脱手掉在石阶上' }] as Call] : [])] }
            : { calls: [['set_npc', { npc: figure, location: null, status: '', reason: '闪开攻击，提着马灯跳回河里' }]] }
        },
        () => ({ calls: [sugg(hit ? ['喊出「阿水」', '捡起地上的马灯', '再扑上去'] : [...nav(), '明晚继续守夜'])] }),
        () => ({ text: hit ? '你的拳头砸在那东西的肩上，手感又湿又冷，像打在一条泡胀的鱼上。马灯哐当一声掉在石阶上。它没有还手，只是缩起身子，喉咙里发出一声很轻的、孩子似的呜咽。' : '人影一矮身躲开了你，提着马灯跳进河里。水面合上，连个水花都没留下。' }),
      ]
    }
    if (figure && has('阿水', '喊', '名字', '叫住', '跟着', '你好')) {
      return [
        () => ({
          calls: [
            ...(present('wet-figure') ? [['set_npc', { npc: 'wet-figure', location: null, reason: '认出了人影是谁' }] as Call] : []),
            ['set_npc', { npc: 'a-shui', location: 'river-shrine', status: '坐在供桌旁', reason: '听到自己的名字，走回河伯庙' }],
            ['move_player', { to: 'river-shrine', force: true, reason: '跟着人影穿过芦苇荡' }],
          ],
        }),
        () => ({ calls: [['sanity_check', { success: '0', fail: '1d4', reason: '看清了这张灰绿色的、长着腮的孩子的脸' }]] }),
        () => ({ calls: [['relation', { op: 'add', npc: 'a-shui', note: `${name}叫出了他的名字，没有动手；他愿意和${name}说话` }], sugg(['问他老韩去了哪里', '问他这些年在哪里', '攻击他'])] }),
        () => ({ text: '人影停住了。过了很久，它转过身，提着灯走进芦苇荡，像是在等你跟上。你跟着它一直走到那座半沉的庙里。它在供桌旁坐下，把灯放在膝上。\n\n灯光终于照到了那张脸：皮肤灰绿，颈侧两道细缝一张一合——可那眉眼，和老韩屋里供着的小像一模一样。\n\n「你认得我爹？」它问。' }),
      ]
    }
    if (has('捡', '拾起') && lanternAt?.kind === 'location' && (lanternAt as { id: string }).id === here.id) {
      return [
        () => ({ calls: [['give_item', { item: 'han-lantern', to: p.id, reason: '捡起掉落的马灯' }]] }),
        () => ({ calls: [sugg(figure ? ['喊出「阿水」', '扑上去抓住它'] : nav())] }),
        () => ({ text: '你把马灯捡起来。玻璃罩里全是水汽，灯芯却还亮着，摸上去冰凉。' }),
      ]
    }
    if (figure) {
      return [
        () => ({ calls: [sugg(['喊出「阿水」', '扑上去抓住它', '悄悄跟着它'])] }),
        () => ({ text: '人影一动不动地看着你，水珠顺着它的衣角滴在石阶上。手里的马灯晃了一下。' }),
      ]
    }

    // —— 河伯庙里的阿水 ——
    if (present('a-shui')) {
      if (attack()) {
        return [
          () => ({ calls: [['opposed_check', { skill: '斗殴', npc: 'a-shui', npcSkill: '闪避', npcValue: 40, defender: 'npc', reason: '攻击阿水' }]] }),
          () => ({ calls: [['set_npc', { npc: 'a-shui', location: null, status: '', reason: '抱着马灯跳回河里，不再上岸' }], ['update_quest', { quest: 'find-light', status: 'done', reason: '渡口不会再亮灯了' }]] }),
          () => ({ calls: [['end_game', { title: '沉灯', epilogue: '阿水没有还手。他抱着马灯退进水里，一点点沉下去，灯光在水底亮了很久才灭。从那以后，渡口再也没亮过灯。老韩去了哪里，你永远不会知道了。' }]] }),
          () => ({ text: '他躲开了你，眼里有一点失望，像个被大人凶了的孩子。' }),
        ]
      }
      if (has('答应', '熄', '再见', '离开', '跟他', '一起', '下水')) {
        const follow = has('跟他', '一起', '下水')
        return [
          () => ({
            calls: [
              ['set_npc', { npc: 'a-shui', location: null, status: '', reason: follow ? '带着调查员回到河里' : '沉回河里，不再等了' }],
              ['update_quest', { quest: 'find-light', status: 'done', reason: '渡口不再亮灯' }],
              ['update_quest', { quest: 'find-han', status: 'done', reason: '知道了老韩的下落' }],
              ['adjust_player', { ...(follow ? {} : { san: '1d6', money: 10 }), skills: { 克苏鲁神话: 3 }, reason: '模组奖励' }],
            ],
          }),
          () => ({
            calls: [
              [
                'end_game',
                follow
                  ? { title: '河底', epilogue: `${name}牵着阿水的手走进河里。水没过头顶的时候，一点也不冷。芦溪镇后来贴过一张寻人启事，没有人来认。` }
                  : { title: '熄灯', epilogue: '你回到渡口，吹灭了桩上的马灯。第二天夜里，第三天夜里，灯都没有再亮。周晚晴付了十块银元。至于要不要告诉她阿水回来过——那是你的事了。' },
              ],
            ],
          }),
          () => ({ text: follow ? '你弯下腰，握住那只冰凉的手。河水漫上来，带着淤泥和芦苇的味道。' : '「谢谢你。」阿水把灯放在供桌上，走进水里。水面合上之前，他回头看了一眼渡口的方向。' }),
        ]
      }
      return [
        () => ({ calls: [['sanity_check', { success: '0', fail: '1d4', reason: '听阿水讲河底的事' }]] }),
        () => ({
          calls: [
            ['relation', { op: 'add', npc: 'a-shui', note: `请${name}熄掉渡口的灯，好让他不再等` }],
            ['update_quest', { quest: 'find-han', done: 3, reason: '知道了老韩的下落' }],
            sugg(['答应熄掉渡口的灯', '跟他一起下水', '攻击他']),
          ],
        }),
        () => ({ text: '阿水说得很慢。他只记得水很冷，然后很黑，然后就是这座庙。「爹在这里许过愿。它说，一个换一个。爹下去了，换我上来。」\n\n他低头看着膝上的马灯：「爹说过，等着，爹来接你。可他不会来了，对不对？」他抬起头，「你帮我把渡口的灯熄了吧。灯亮着，我就会一直等。」' }),
      ]
    }

    // —— 铜铃：葛老四在场时是逼问；不在场时演示引擎拒绝 ——
    if (has('铜铃', '那只铃', '铃铛')) {
      if (present('ge-laosi')) {
        return [
          () => ({ calls: [['roll_check', { skill: '恐吓', reason: '拿铜铃逼葛老四说实话' }]] }),
          ({ last }) => {
            const prev = this.rel(s, p, 'ge-laosi').at(-1)
            const note = passed(last) ? `被${name}逼着说出了夜里的人影；心里很不痛快` : `${name}拿铜铃逼问他，没问出什么`
            return { calls: [prev ? ['relation', { op: 'update', npc: 'ge-laosi', id: prev.id, note }] : ['relation', { op: 'add', npc: 'ge-laosi', note }], sugg(passed(last) ? ['去芦苇荡', '今晚守着渡口'] : nav())] }
          },
          () => ({ text: this.rel(this.get(), p, 'ge-laosi').at(-1)!.note.includes('说出') ? '葛老四攥紧了腰上的铃，半天才开口：「……三更天，有个湿淋淋的孩子从水里上来，把灯点上，坐在船头。那身形，像极了阿水。」他啐了一口，「这事你别往外说。」' : '葛老四把铃往身后一藏：「一只破铃铛，有什么好问的？」' }),
        ]
      }
      return [
        () => ({ calls: [['give_item', { item: 'bronze-bell', to: p.id, reason: '玩家想拿到铜铃' }]] }),
        () => ({ calls: [sugg(nav())] }),
        () => ({ text: '你伸手一摸——那只铜铃并不在你身上，它还别在渡口船工葛老四的腰上。' }),
      ]
    }

    // —— 守夜 ——
    if (has('监视', '蹲守', '守夜', '埋伏', '守着')) {
      const spot = 'ferry-dock'
      return [
        () => ({ calls: [['advance_time', { toHour: 23, reason: '入夜蹲守' }], ['roll_check', { skill: '幸运', reason: '今晚人影会不会上岸' }]] }),
        ({ last }) =>
          passed(last)
            ? {
                calls: [
                  ['set_npc', { npc: 'wet-figure', location: spot, status: '提着马灯坐在船头', reason: '三更上岸点灯（人影就是阿水）' }],
                  ...(here.id === spot ? [] : [['move_player', { to: spot, force: true, reason: '去渡口守夜' }] as Call]),
                ],
              }
            : { calls: [['advance_time', { toHour: 6, reason: '一夜无事' }]] },
        ({ last }) =>
          ok(last, 'set_npc')
            ? { calls: [['note', { op: 'add', text: '人影三更从河里上岸，点亮渡口的马灯' }], sugg(['喊出「阿水」', '扑上去抓住它', '悄悄跟着它'])] }
            : { calls: [sugg(['今晚继续守夜', ...nav()])] },
        ({ last }) =>
          ok(last, 'note')
            ? { text: '三更天，河面上的雾浓得化不开。水里忽然哗啦一声，一个瘦小的人影爬上石阶，浑身往下滴水。它摘下桩上的马灯，点亮，抱着灯坐在船头，望着镇子的方向，像在等什么人。' }
            : { text: '你守到天色发白。渡口只有水拍石阶的声音，桩上的马灯一直是黑的。' },
      ]
    }

    // —— 移动（出口按钮发的就是「去 + 出口名」） ——
    const exit = here.exits.find((x) => {
      const target = doc.locations.find((l) => l.id === x.to)!
      const words = [x.label, target.name, ...target.name.split(/\s*·\s*/), ...x.label.split(/\s*·\s*/), target.name.slice(-2)].filter((w) => w.length >= 2)
      return words.some((w) => t.includes(w))
    })
    if (exit && has('去', '前往', '回', '走', '进', '下', '翻', '出门', '看看', '爬', '追')) {
      const far = ['reed-marsh', 'river-shrine'].includes(exit.to) || ['reed-marsh', 'river-shrine'].includes(here.id)
      return [
        () => ({ calls: [['move_player', { to: exit.to, reason: '玩家前往' }], ['advance_time', { minutes: far ? 20 : 5, reason: '路上' }]] }),
        ({ last }) => {
          // 被引擎拒绝（例如还没发现的后窗）：留在原地
          const at = this.get().players.find((x) => x.id === p.id)!.location
          if (!ok(last, 'move_player')) return { calls: [sugg(nav())] }
          const npcs = doc.npcs.filter((n) => this.get().npcs[n.id]?.location === at)
          // 不认识的人：按身份给个称呼（真主持人按外表写）
          const me = this.get().players.find((x) => x.id === p.id)!
          const strangers = npcs.filter((n) => !me.knows.includes(n.id) && !this.get().npcs[n.id].seenAs)
          const label = (n: (typeof npcs)[number]) => (me.knows.includes(n.id) ? n.name : n.title)
          return { calls: [...strangers.map((n): Call => ['set_npc', { npc: n.id, seenAs: n.title, reason: '第一次见到' }]), sugg([...npcs.slice(0, 2).map((n) => `和${label(n)}搭话`), ...(LOCAL_ACTIONS[at] ?? []), ...nav(at)])] }
        },
        () => {
          const at = this.get().players.find((x) => x.id === p.id)!.location
          return { text: at === exit.to ? this.describe(this.get(), p, exit.to) : `你看了看${exit.label || '那边'}——现在还过不去。` }
        },
      ]
    }

    // —— 读供奉账 ——
    if (has('供奉账', '账本') && s.items['han-ledger']?.kind === 'player') {
      return [
        () => ({ calls: [sugg(['今晚守着渡口', '去后院 · 老韩的屋子', ...nav()])] }),
        () => ({ text: '账本上每晚一行：「供馒头四个，米酒一碗。」从六月一直记到七天前。最后一行的字抖得厉害：「它说够了。一命换一命。阿水，爹来了。」' }),
      ]
    }

    // —— 搜查老韩的屋子 ——
    if (here.id === 'han-room' && has('搜', '翻', '找', '检查', '调查', '孤注一掷')) {
      const pushed = has('孤注一掷', '再仔细', '再找')
      const window = has('窗')
      return [
        () => ({ calls: [['advance_time', { minutes: pushed ? 60 : 120, reason: '把屋子翻了个遍' }], ['roll_check', { skill: '侦查', pushed, reason: '在老韩的屋子里找到有用的东西' }]] }),
        ({ last }) => {
          const won = passed(last)
          const calls: Call[] = []
          if (won || pushed) calls.push(['give_item', { item: 'han-ledger', to: p.id, reason: '找到供奉账' }], ['update_quest', { quest: 'find-han', done: 2, reason: '找到老韩留下的账本' }])
          if (!won && pushed) calls.push(['adjust_player', { money: -5, reason: '碰翻油灯烧了旧信，周晚晴要扣酬金' }], ['relation', { op: 'add', npc: 'zhou-wanqing', note: `${name}在老韩屋里碰翻油灯，烧了几封旧信，她很不高兴` }])
          if (window) calls.push(['note', { op: 'add', text: '老韩屋子的后窗插销被拆了，翻出去就是渡口' }], ['reveal_exit', { to: 'ferry-dock', reason: '发现后窗的插销被拆掉了' }])
          calls.push(['update_quest', { quest: 'find-light', done: 1, reason: '搜查过老韩的屋子' }])
          return { calls }
        },
        ({ last }) => ({ calls: [sugg(ok(last, 'give_item') ? ['翻开供奉账的最后一页', '今晚守着渡口', ...nav()] : ['孤注一掷：再仔细翻一遍', '检查屋子的后窗', ...nav()])] }),
        () => {
          const got = this.get().items['han-ledger']?.kind === 'player'
          const burnt = !!this.get().relations.find((r) => r.npc === 'zhou-wanqing' && r.player === p.id && r.note.includes('油灯'))
          const win = window ? '\n\n后窗的插销不见了，只剩两个钉眼。推开窗，几步之外就是渡口的石阶。' : ''
          return {
            text: got
              ? `${burnt ? '你掀床板时胳膊肘碰翻了神龛上的油灯，几封旧信一下子烧了起来。周晚晴闻声赶来，脸色很难看。\n\n' : ''}床板底下压着一本油纸包着的薄账本，封皮上写着「供」字。${win}`
              : `你翻遍了床铺和方桌，只翻出几件旧衣裳和一把生锈的剪刀。${win}`,
          }
        },
      ]
    }

    // —— 船工葛老四 ——
    if (present('ge-laosi') && has('葛老四', '船工', '聊', '搭话', '问', '恭维', '递烟', '孤注一掷', '记录')) {
      const rel = this.rel(s, p, 'ge-laosi')
      const hostile = rel.some((r) => r.note.includes('厌恶'))
      const friendly = rel.some((r) => r.note.includes('聊过') || r.note.includes('说出'))
      if (has('记录', '卷宗') && s.items['flood-record']?.kind === 'player') {
        const prev = rel.at(-1)
        const note = `看了${name}拿来的水灾记录，说出了夜里的人影`
        return [
          () => ({ calls: [prev ? ['relation', { op: 'update', npc: 'ge-laosi', id: prev.id, note }] : ['relation', { op: 'add', npc: 'ge-laosi', note }], sugg(['今晚守着渡口', '去芦苇荡'])] }),
          () => ({ text: '葛老四盯着卷宗上那行字看了很久，手指在「尸未获」三个字上停住。「……三更天，有个湿淋淋的孩子从水里上来点灯。那身形，像极了阿水。」' }),
        ]
      }
      if (friendly) {
        let saw = false
        return [
          () => ({ calls: [['roll_check', { skill: '心理学', reason: '他是不是有所隐瞒' }]] }),
          ({ last }) => {
            saw = passed(last)
            return { calls: [sugg(['去芦苇荡', '提起他腰上的铜铃', '今晚守着渡口'])] }
          },
          () => ({ text: `葛老四认出了你，冲你点点头。可一问到夜里的灯，他就低头去补网：「我还得撑船呢。」${saw ? '\n\n他的手在抖。他不是不知道，是不敢说。' : ''}` }),
        ]
      }
      const pushed = has('孤注一掷', '恭维', '递烟', '再试')
      const skill = has('恭维', '夸', '递烟') ? '魅惑' : '说服'
      return [
        () => ({ calls: [['roll_check', { skill, difficulty: hostile ? 'hard' : 'regular', pushed: pushed && !hostile && rel.length > 0, reason: hostile ? '他厌恶这个调查员，需要困难成功' : '让葛老四愿意聊聊' }]] }),
        ({ last }) => {
          const won = passed(last)
          const calls: Call[] = []
          const prev = rel.at(-1)
          if (won) {
            const note = `和${name}聊过老韩，挺喜欢这个人`
            calls.push(['set_npc', { npc: 'ge-laosi', known: true, reason: '他报了名字：葛老四' }])
            calls.push(prev ? ['relation', { op: 'update', npc: 'ge-laosi', id: prev.id, note }] : ['relation', { op: 'add', npc: 'ge-laosi', note }])
            calls.push(['update_quest', { quest: 'find-han', done: Math.max(1, s.quests['find-han'].done), reason: '知道了老韩最近的样子' }])
            calls.push(sugg(['去芦苇荡', '问他夜里有没有见过怪事', '回青石老街']))
          } else if (prev && !hostile) {
            calls.push(['relation', { op: 'update', npc: 'ge-laosi', id: prev.id, note: `厌恶${name}：被纠缠后抄起竹篙赶人；以后和他沟通需要困难成功` }])
            calls.push(sugg(nav()))
          } else if (!prev) {
            calls.push(['relation', { op: 'add', npc: 'ge-laosi', note: `${name}第一次来搭话时被他不耐烦地打发了` }])
            calls.push(sugg(['孤注一掷：递根烟恭维他', ...nav()]))
          } else calls.push(sugg(nav()))
          return { calls }
        },
        () => {
          const rel2 = this.rel(this.get(), p, 'ge-laosi').at(-1)
          if (rel2?.note.includes('聊过')) return { text: '葛老四把烟别到耳后，话匣子打开了。他和老韩撑了三十年船，「阿水没了以后，他人就空了。」这半年老韩夜里常往下游芦苇荡走，「说是去给阿水烧纸。」他朝下游一指：「那边有座破庙，半截泡在水里。」' }
          if (rel2?.note.includes('厌恶')) return { text: '「滚！」葛老四抄起竹篙往石阶上一拍，水溅了你一身，「再来烦我，我把你撑到河当中扔下去！」看来以后很难再跟他好好说话了。' }
          return { text: '葛老四瞥了你一眼，继续补网：「没空，要过河就上船，不过河就别挡道。」' }
        },
      ]
    }

    // —— 镇公所查卷宗 ——
    if (here.id === 'town-office' && has('查', '找', '档案', '卷宗', '旧', '资料', '孤注一掷', '帮忙')) {
      if (s.items['flood-record']?.kind === 'player') return [() => ({ calls: [sugg(nav())] }), () => ({ text: '能找的都已经找到了。' })]
      const pushed = has('孤注一掷', '帮忙')
      return [
        () => ({ calls: [['advance_time', { minutes: 180, reason: '翻旧卷宗' }], ['roll_check', { skill: '图书馆使用', pushed, reason: '在旧卷宗里找民国四年的水灾记录' }]] }),
        ({ last }) => (passed(last) || pushed ? { calls: [['give_item', { item: 'flood-record', to: p.id, reason: '找到了' }], ['update_quest', { quest: 'find-light', done: 2, reason: '镇上的线索' }]] } : { calls: [sugg(['孤注一掷：请钱先生帮忙', ...nav()])] }),
        ({ last }) => (ok(last, 'give_item') ? { calls: [sugg(['今晚守着渡口', ...nav()])] } : { text: '几个小时过去了，你只翻到一堆田亩册和婚书。' }),
        () => ({ text: '在一摞民国四年的卷宗里，你找到那场大水的记录。死者名单很长，其中一行墨迹洇开了：「韩氏子，名水，年九岁，失足落水，尸未获。」\n\n钱先生在一旁叹气：「那年老韩在这门口跪了三天，求人下河捞儿子。」' }),
      ]
    }

    // —— 河伯庙的石碑 ——
    if (here.id === 'river-shrine' && has('看', '查', '检查', '四周', '石碑')) {
      return [
        () => ({ calls: [['roll_check', { skill: '侦查', reason: '石碑上刻着什么' }]] }),
        ({ last }) => (passed(last) ? { calls: [['note', { op: 'add', text: '河伯庙石碑的鳞纹间刻着一个「韩」字；供品是新鲜的' }], sugg(['今晚守着渡口', ...nav()])] } : { calls: [sugg(['再仔细看看石碑', '今晚守着渡口', ...nav()])] }),
        ({ last }) => ({ text: ok(last, 'note') ? '石碑上刻的不是字，是一圈套一圈的鳞纹，中间一个张着嘴的人形。你凑近了才看见，鳞纹之间刻着一个小小的「韩」字，刀痕还很新。供桌上的馒头是软的，像今早才放上去。' : '石碑上长满了青苔，摸上去滑腻腻的。你看不出什么名堂。' }),
      ]
    }

    // —— 其他在场 NPC ——
    const npc = doc.npcs.find((n) => present(n.id) && (t.includes(n.name) || has('搭话', '聊', '问', '汇报', '打听')))
    if (npc) {
      const known = this.rel(s, p, npc.id).length > 0
      const lines = NPC_LINES[npc.id] ?? `${npc.name}礼貌地听你说完，但似乎帮不上什么忙。`
      return [
        () => ({ calls: known ? [sugg(nav(here.id, 3))] : [['relation', { op: 'add', npc: npc.id, note: `和${name}聊过这件事` }], sugg(npc.id === 'zhou-wanqing' ? ['今晚守着渡口', '去后院 · 老韩的屋子', ...nav()] : nav(here.id, 3))] }),
        () => ({ text: known ? `${npc.name}认出了你：「又见面了。」${lines}` : lines }),
      ]
    }

    // —— 兜底 ——
    return [
      () => ({ calls: [sugg(nav(here.id, 3))] }),
      () => ({ text: `${FALLBACK}\n\n${this.describe(s, p)}` }),
    ]
  }
}

export const FALLBACK = '（脚本 KP 只认得演示路径上的关键词。）'

/** 进入某地点时额外给的建议 */
export const LOCAL_ACTIONS: Record<string, string[]> = {
  'han-room': ['搜查屋子'],
  'river-shrine': ['看看石碑四周'],
  'town-office': ['查旧卷宗'],
}

const NPC_LINES: Record<string, string> = {
  'zhou-wanqing': '周晚晴认真听你说完，想了想：「要不今晚守着渡口？看看到底是谁点的灯。」',
  'qian-clerk': '钱先生推了推眼镜：「民国四年的卷宗在里屋第三个架子上，自己去翻吧，别弄乱了。」',
}
