// 《克苏鲁的呼唤》7 版检定：百分骰、成功等级、奖励/惩罚骰、对抗。骰子只在这里掷。
import type { Dice } from './dice'
import type { PlayerState } from './state'

export type Difficulty = 'regular' | 'hard' | 'extreme'
export const DIFFICULTY_LABEL: Record<Difficulty, string> = { regular: '常规', hard: '困难', extreme: '极难' }

/** 0 大失败 · 1 失败 · 2 成功 · 3 困难成功 · 4 极难成功 · 5 大成功 */
export type Level = 0 | 1 | 2 | 3 | 4 | 5
export const LEVEL_LABEL = ['大失败', '失败', '成功', '困难成功', '极难成功', '大成功'] as const

const STAT_ALIAS: Record<string, string> = {
  str: '力量', con: '体质', siz: '体型', dex: '敏捷', app: '外貌', int: '智力', pow: '意志', edu: '教育',
  luck: '幸运', cr: '信用评级', 信用: '信用评级', 灵感: '智力', 理智: '理智', san: '理智', 魅力: '外貌',
}
/** 7 版基础值（调查员卡上没写的技能用这个） */
const BASE: Record<string, number> = {
  会计: 5, 人类学: 1, 估价: 5, 考古学: 1, 魅惑: 15, 攀爬: 20, 乔装: 5, 汽车驾驶: 20, 电气维修: 10, 话术: 5,
  斗殴: 25, 手枪: 20, 急救: 30, 历史: 5, 恐吓: 15, 跳跃: 20, 法律: 5, 图书馆使用: 20, 聆听: 20, 锁匠: 1,
  机械维修: 10, 医学: 1, 博物学: 10, 导航: 10, 神秘学: 5, 说服: 10, 心理学: 10, 骑术: 5, 妙手: 10, 侦查: 25,
  潜行: 20, 游泳: 20, 投掷: 20, 追踪: 10, 克苏鲁神话: 0,
}

export function skillValue(p: PlayerState, name: string): { name: string; value: number } | null {
  const raw = name.trim()
  const n = STAT_ALIAS[raw.toLowerCase()] ?? STAT_ALIAS[raw] ?? raw
  if (n === '理智') return { name: '理智', value: p.san }
  if (n in p.skills) return { name: n, value: p.skills[n] }
  if (n in p.stats) return { name: n, value: p.stats[n] }
  if (n === '闪避') return { name: n, value: Math.floor((p.stats['敏捷'] ?? 50) / 2) }
  if (n === '知识') return { name: n, value: p.stats['教育'] ?? 50 }
  if (n in BASE) return { name: n, value: BASE[n] }
  return null
}

/** 掷 d100，bonus>0 为奖励骰数，<0 为惩罚骰数（最多各 2 个） */
export function rollD100(dice: Dice, bonus = 0): { roll: number; tens: number[] } {
  const units = dice.die(10) - 1
  const n = 1 + Math.min(2, Math.abs(bonus))
  const tens: number[] = []
  for (let i = 0; i < n; i++) tens.push(dice.die(10) - 1)
  const val = (t: number) => (t === 0 && units === 0 ? 100 : t * 10 + units)
  const vals = tens.map(val)
  const roll = bonus > 0 ? Math.min(...vals) : bonus < 0 ? Math.max(...vals) : vals[0]
  return { roll, tens }
}

export function levelOf(roll: number, value: number): Level {
  if (roll === 1) return 5
  if (roll === 100 || (value < 50 && roll >= 96)) return 0
  if (roll <= Math.floor(value / 5)) return 4
  if (roll <= Math.floor(value / 2)) return 3
  if (roll <= value) return 2
  return 1
}

export const needed: Record<Difficulty, Level> = { regular: 2, hard: 3, extreme: 4 }

export function target(value: number, d: Difficulty) {
  return d === 'regular' ? value : d === 'hard' ? Math.floor(value / 2) : Math.floor(value / 5)
}
