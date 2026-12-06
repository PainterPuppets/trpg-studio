---
id: feed
type: action
title: 分一份口粮
params:
  who:
    type: enum
    values:
      - mom
      - xiaoman
    description: 给谁
when:
  - var: food
    op: ">="
    value: 1
effects:
  - do: add
    var: food
    value: -1
  - do: add
    var: npc.{who}.hunger
    value: -25
  - do: event
    text: 你把一份口粮递给了{who.name}
---

把一份口粮直接给一个家人（冷的，就着水吃）。饥饿 -25。
