---
id: starve-kid
type: trigger
title: 小满撑不住了
when:
  - var: npc.xiaoman.hunger
    op: ">="
    value: 100
effects:
  - do: end
    title: 没等到的车队
    epilogue: 小满发起了高烧，饿得连水都咽不下去。你背着她往城西大道跑，路上空空荡荡，车队还要再等一天。
---

小满饥饿到 100：坏结局。
