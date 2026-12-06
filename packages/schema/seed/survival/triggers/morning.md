---
id: morning
type: trigger
title: 每天早上结算
at: "07:00"
every: day
effects:
  - do: script
    script: daily_upkeep
---

每天 07:00：家人吃早饭、饥饿结算、撑过的夜 +1，弹出「清晨」画面。
