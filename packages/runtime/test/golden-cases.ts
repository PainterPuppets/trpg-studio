// CoC 规则从引擎代码搬到规则包脚本时的对照用例：同样的种子、同样的命令，结果文字、事件、骰子状态和数值必须逐字一致。
export interface Case {
  seed: string
  players: string[]
  /** 先执行这些（例如先扣血），再执行 cmd */
  pre?: [string, Record<string, unknown>][]
  cmd: string
  input: Record<string, unknown>
}

const seeds = Array.from({ length: 12 }, (_, i) => `g${i}`)
const cases: Case[] = []
const add = (cmd: string, input: Record<string, unknown>, extra: Partial<Case> = {}) => {
  for (const seed of seeds) cases.push({ seed, players: ['lin-zhiyuan'], cmd, input, ...extra })
}
for (const skill of ['侦查', '图书馆使用', '力量', '理智', '闪避', '知识', '会计', 'luck', 'STR', '克苏鲁神话']) add('roll_check', { skill, reason: 'g' })
for (const bonus of [-2, -1, 1, 2]) add('roll_check', { skill: '侦查', bonus, reason: 'g' })
for (const difficulty of ['hard', 'extreme']) add('roll_check', { skill: '说服', difficulty, pushed: true, reason: 'g' })
add('roll_check', { skill: '飞行', reason: 'g' })
add('roll_check', { player: 'p2', skill: '侦查', reason: 'g' }, { players: ['lin-zhiyuan', 'su-man'] })
add('roll_check', { skill: '侦查', reason: 'g' }, { players: ['lin-zhiyuan', 'su-man'] })
add('opposed_check', { skill: '斗殴', npc: 'ge-laosi', npcSkill: '闪避', npcValue: 40, reason: 'g' })
add('opposed_check', { skill: '闪避', npc: 'ge-laosi', npcSkill: '斗殴', npcValue: 55, defender: 'player', reason: 'g' })
add('opposed_check', { skill: '斗殴', npc: 'nobody', npcSkill: '闪避', npcValue: 40, reason: 'g' })
add('sanity_check', { success: '1d4', fail: '1d10', reason: 'g' })
add('sanity_check', { success: '0', fail: '6', reason: 'g' })
add('sanity_check', { fail: '1d3+1', reason: 'g' })
add('sanity_check', { fail: 'xyz', reason: 'g' })
add('sanity_check', { success: '99', fail: '99', reason: 'g' })
add('damage', { target: 'p1', amount: '1d6', reason: 'g' })
add('damage', { target: 'p1', amount: '20', reason: 'g' })
add('damage', { target: 'ge-laosi', amount: '1d3+1', reason: 'g' })
add('damage', { target: 'nobody', amount: '2', reason: 'g' })
add('damage', { target: 'p1', amount: '-3', reason: 'g' })
add('adjust_player', { san: '1d6', reason: 'g' })
add('adjust_player', { san: '-3', hp: -2, money: 5.5, reason: 'g' })
add('adjust_player', { hp: 50, money: -0.3, skills: { 克苏鲁神话: 3, 侦查: -100 }, reason: 'g' })
add('adjust_player', { condition: '临时性疯狂', reason: 'g' })
add('adjust_player', { clearCondition: '临时性疯狂', reason: 'g' }, { pre: [['adjust_player', { condition: '临时性疯狂', reason: 'g' }]] })
add('adjust_player', { san: '200', reason: 'g' })
add('adjust_player', { reason: 'g' })
add('sanity_check', { fail: '1d6', reason: 'g' }, { pre: [['adjust_player', { san: '-45', reason: 'g' }]] })
add('damage', { target: 'p1', amount: '3', reason: 'g' }, { pre: [['damage', { target: 'p1', amount: '20', reason: 'g' }]] })
export const CASES = cases
