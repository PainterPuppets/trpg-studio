/*---
id: damage
type: tool
title: 伤害
label: 结算伤害
description: 对调查员或 NPC 造成伤害（骰子表达式或数字）。
params:
  target:
    type: string
    description: 调查员 id 或 NPC id
  amount:
    type: string
  reason:
    type: string
    description: 为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）
---*/

const amount = Math.max(0, roll(input.amount))
const p = players().find((x) => x.id === input.target)
if (p) {
  const hp = set(p.id, 'hp', Math.max(0, p.vars.hp - amount))
  const max = p.vars.hp_max
  if (hp === 0) addCondition(p, '濒死')
  emit({ type: 'damage', target: p.id, amount, after: `${hp}/${max}`, reason: input.reason })
  return `${p.name} 受到 ${amount} 点伤害，HP ${hp}/${max}${hp === 0 ? '，倒地濒死' : ''}`
}
const n = npc(input.target)
const total = set(n.id, 'wounds', n.vars.wounds + amount)
emit({ type: 'damage', target: n.id, amount, after: `累计 ${total}`, reason: input.reason })
return `${n.name} 受到 ${amount} 点伤害（累计 ${total}）。请对照 KP 说明里的 HP 判断后果，必要时用 set_npc 改状态。`
