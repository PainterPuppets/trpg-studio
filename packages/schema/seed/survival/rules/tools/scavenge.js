/*---
id: scavenge
type: tool
host: false
title: 翻找
description: 动作 search 运行它：掷骰决定找到多少口粮和木柴，三分之一的机会撞见陌生人，推进两小时。主持人不要直接调用，用 search。
label: 翻找中
---*/
const food = die(3) - 1   // 0–2 份
const wood = die(2) - 1   // 0–1 捆
set('game', 'food', get('game', 'food') + food)
set('game', 'wood', get('game', 'wood') + wood)
const found = [food ? food + ' 份口粮' : '', wood ? wood + ' 捆木柴' : ''].filter(Boolean)
effect({ do: 'event', text: found.length ? '你在废墟里翻到了 ' + found.join('和') : '你翻了两个小时，什么也没找到' })
let met = false
if (!get('game', 'stranger_near') && die(6) <= 2) {
  set('game', 'stranger_near', true)
  met = true
  effect({ do: 'event', text: '废墟另一头传来脚步声，有人在看着你' })
}
effect({ do: 'time', minutes: 120 })
return (found.length ? '找到 ' + found.join('、') : '什么也没找到') + (met ? '；撞见了一个陌生人（用 improvise 加上他）' : '')
