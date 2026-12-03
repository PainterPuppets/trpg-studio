/*---
id: adjust_player
type: tool
title: 调整数值
description: 调整调查员的数值：理智、生命、金钱、技能成长（增量，可为负）。用于奖励、扣钱、治疗等。
params:
  player:
    type: string
    optional: true
    description: 调查员 id（p1、p2…）。只有一名调查员时可省略
  san:
    type: string
    optional: true
    description: 理智增量，可为骰子表达式，如 1d6 或 -1
  hp:
    type: integer
    optional: true
  money:
    type: number
    optional: true
  skills:
    type: numbers
    optional: true
    description: '技能增量，例如 {"克苏鲁神话": 3}'
  condition:
    type: string
    optional: true
    description: 添加一个文字状态，例如「临时性疯狂」
  clearCondition:
    type: string
    optional: true
  reason:
    type: string
    description: 为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）
---*/

const p = player(input.player)
const parts = []
if (input.san) {
  const d = roll(input.san)
  const v = set(p.id, 'san', Math.max(0, Math.min(99, get(p.id, 'san') + d)))
  parts.push(`理智 ${d >= 0 ? '+' : ''}${d} → ${v}`)
}
if (input.hp) {
  const v = set(p.id, 'hp', Math.max(0, Math.min(get(p.id, 'hp_max'), get(p.id, 'hp') + input.hp)))
  parts.push(`HP ${input.hp >= 0 ? '+' : ''}${input.hp} → ${v}`)
}
if (input.money) {
  const v = set(p.id, 'money', Math.round((get(p.id, 'money') + input.money) * 100) / 100)
  parts.push(`金钱 ${input.money >= 0 ? '+' : ''}${input.money} → $${v}`)
}
for (const [k, d] of Object.entries(input.skills ?? {})) {
  const cur = skillValue(player(p.id), k)?.value ?? 0
  const skills = { ...get(p.id, 'skills'), [k]: Math.max(0, Math.min(99, cur + d)) }
  set(p.id, 'skills', skills)
  parts.push(`${k} ${d >= 0 ? '+' : ''}${d} → ${skills[k]}`)
}
const conds = get(p.id, 'conditions')
if (input.condition && !conds.includes(input.condition)) {
  set(p.id, 'conditions', [...conds, input.condition])
  parts.push(`状态：${input.condition}`)
}
if (input.clearCondition) {
  set(p.id, 'conditions', get(p.id, 'conditions').filter((c) => c !== input.clearCondition))
  parts.push(`解除：${input.clearCondition}`)
}
if (!parts.length) reject('没有要调整的内容')
emit({ type: 'adjust', player: p.id, summary: parts.join('，'), reason: input.reason })
return `${p.name}：${parts.join('，')}`
