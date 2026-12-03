/*---
id: sanity_check
type: tool
title: 理智检定
label: 理智检定
description: 理智检定。成功损失 success，失败损失 fail（可为骰子表达式，如 1d4、1d6、0）。单次损失 ≥5 时引擎自动追加智力检定。
params:
  player:
    type: string
    optional: true
    description: 调查员 id（p1、p2…）。只有一名调查员时可省略
  success:
    type: string
    default: '0'
  fail:
    type: string
  reason:
    type: string
    description: 为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）
---*/

const p = player(input.player)
const san = p.vars.san
const d100 = rollD100().roll
const success = d100 <= san && d100 !== 100
const loss = Math.max(0, roll(success ? input.success : input.fail))
const after = set(p.id, 'san', Math.max(0, san - loss))
// 显示的「检定前理智」是剩余 + 损失（理智被扣到 0 时也这样算）
const ev = { type: 'sanity', player: p.id, roll: d100, san: after + loss, success, loss, after, reason: input.reason }
let extra = ''
if (loss >= 5) {
  const int = p.vars.stats['智力'] ?? 50
  ev.intRoll = rollD100().roll
  ev.insane = ev.intRoll <= int
  if (ev.insane) addCondition(p, '临时性疯狂')
  extra = `；单次损失 ≥5，智力检定掷 ${ev.intRoll}/${int} → ${ev.insane ? '理解了所见之物，陷入临时性疯狂' : '震惊但保持理智'}`
}
if (after === 0) addCondition(p, '永久疯狂')
emit(ev)
return `${p.name} 理智检定：掷 ${d100}/${ev.san} ${success ? '成功' : '失败'}，损失 ${loss}，剩余 ${after}${extra}`
