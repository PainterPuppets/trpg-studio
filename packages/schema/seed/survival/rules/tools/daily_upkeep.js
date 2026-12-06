/*---
id: daily_upkeep
type: tool
host: false
title: 清晨结算
description: 每天早上由触发器 morning 运行：一夜过去每个在仓库的家人饥饿 +35，有口粮就每人吃一份（饥饿 -15），撑过的夜 +1，然后弹出「清晨」画面。主持人不要调用。
label: 清晨结算
---*/
// 遍历家人：人数 × 口粮，口粮不够的人饿着
const family = ['mom', 'xiaoman']
let food = get('game', 'food')
const lines = []
for (const id of family) {
  const n = npc(id)
  if (n.location !== 'base') continue
  let h = n.vars.hunger + 35
  if (food > 0) {
    food -= 1
    h -= 15
    lines.push(n.name + '吃了一份早饭')
  } else {
    lines.push(n.name + '没有早饭吃')
  }
  set(id, 'hunger', h)
}
set('game', 'food', food)
const nights = get('game', 'nights') + 1
set('game', 'nights', nights)
const text = '第' + game.day + '天清晨，撑过了第 ' + nights + ' 晚。' + lines.join('，') + '。'
set('game', 'report', text)
effect({ do: 'event', text })
effect({ do: 'show', page: 'morning-report' })
return text
