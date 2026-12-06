---
id: hunger
type: var
title: 饥饿
scope: npc
value_type: number
initial: 40
min: 0
max: 100
visibility: player
context: true
display: bar
format: 饥饿 {value}/100
---

每个人一份。0 是吃饱，100 是撑不住了。每天早上一夜过去 +35，早饭吃一份冷口粮 -15；平时 feed 一份 -25，做成热饭 cook 每人 -20。
