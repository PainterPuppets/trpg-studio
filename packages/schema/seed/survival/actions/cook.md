---
id: cook
type: action
title: 生火煮一锅热饭
when:
  - var: wood
    op: ">="
    value: 1
  - var: food
    op: ">="
    value: 2
effects:
  - do: add
    var: wood
    value: -1
  - do: add
    var: food
    value: -2
  - do: add
    var: npc.mom.hunger
    value: -20
  - do: add
    var: npc.xiaoman.hunger
    value: -20
  - do: time
    minutes: 40
  - do: event
    text: 你烧了一捆柴，用两份口粮煮了一锅热糊糊，一家人围着火吃完了
---

两份口粮煮成一锅，妈妈和小满各吃一碗（每人饥饿 -20），还能暖和一阵。花四十分钟。
