/*---
id: opposed_check
type: tool
title: 对抗检定
label: 对抗 · {skill}
description: 对抗检定：调查员与 NPC 各掷一次，比较成功等级。同等级时防守方胜（调查员攻击时 NPC 是防守方；调查员闪避/反击时调查员是防守方）。
params:
  player:
    type: string
    optional: true
    description: 调查员 id（p1、p2…）。只有一名调查员时可省略
  skill:
    type: string
  npc:
    type: string
    description: NPC id
  npcSkill:
    type: string
    description: NPC 使用的技能名，例如 闪避
  npcValue:
    type: integer
    min: 1
    max: 100
    description: NPC 的技能值（从 NPC 的 KP 说明里读）
  defender:
    type: enum
    values: [npc, player]
    default: npc
    description: 防守方，平局时获胜
  reason:
    type: string
    description: 为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）
---*/

const p = player(input.player)
const n = npc(input.npc)
const sk = skillValue(p, input.skill)
if (!sk) reject(`${p.name} 没有「${input.skill}」`)
const a = rollD100().roll
const b = rollD100().roll
const la = levelOf(a, sk.value)
const lb = levelOf(b, input.npcValue)
// 双方都失败：防守方守住；同等级成功：防守方胜
const winner = la > lb ? 'player' : la < lb ? 'npc' : input.defender
emit({ type: 'opposed', player: p.id, skill: sk.name, value: sk.value, roll: a, level: LEVEL_LABEL[la], npc: n.id, npcSkill: input.npcSkill, npcValue: input.npcValue, npcRoll: b, npcLevel: LEVEL_LABEL[lb], winner, reason: input.reason })
return `对抗：${p.name} ${sk.name}（${sk.value}）掷 ${a} ${LEVEL_LABEL[la]}；${n.name} ${input.npcSkill}（${input.npcValue}）掷 ${b} ${LEVEL_LABEL[lb]} → ${winner === 'player' ? p.name : n.name} 胜`
