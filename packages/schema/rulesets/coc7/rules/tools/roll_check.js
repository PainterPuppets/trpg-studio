/*---
id: roll_check
type: tool
title: 技能检定
label: 检定 · {skill}
description: 请求一次技能或属性检定（引擎掷骰并判定成功等级）。用于玩家行动结果不确定、且失败会有意义时。
params:
  player:
    type: string
    optional: true
    description: 调查员 id（p1、p2…）。只有一名调查员时可省略
  skill:
    type: string
    description: 技能或属性名，例如 侦查、说服、图书馆使用、外貌、信用评级、力量、幸运
  difficulty:
    type: enum
    values: [regular, hard, extreme]
    default: regular
  bonus:
    type: integer
    min: -2
    max: 2
    default: 0
    description: 奖励骰（正）或惩罚骰（负）个数
  pushed:
    type: boolean
    default: false
    description: 是否为孤注一掷（重骰前必须已向玩家说明失败后果）
  reason:
    type: string
    description: 为什么要这样做（一句话，只显示在 KP 记录里，玩家看不到）
---*/

const p = player(input.player)
const sk = skillValue(p, input.skill)
if (!sk) reject(`${p.name} 没有「${input.skill}」这项技能或属性。可用：${[...Object.keys(p.vars.stats), ...Object.keys(p.vars.skills)].join('、')}`)
const { roll } = rollD100(input.bonus)
const lv = levelOf(roll, sk.value)
const success = lv >= NEEDED[input.difficulty]
const t = target(sk.value, input.difficulty)
emit({ type: 'check', player: p.id, skill: sk.name, value: sk.value, difficulty: input.difficulty, target: t, roll, bonus: input.bonus, pushed: input.pushed, level: LEVEL_LABEL[lv], success, reason: input.reason })
return `${p.name} ${sk.name}（${sk.value}）${DIFFICULTY_LABEL[input.difficulty]}难度${input.pushed ? '·孤注一掷' : ''}：掷出 ${roll}，目标 ≤${t}，${LEVEL_LABEL[lv]} → ${success ? '检定成功' : '检定失败'}`
