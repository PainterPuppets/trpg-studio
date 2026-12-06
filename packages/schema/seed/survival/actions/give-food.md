---
id: give-food
type: action
title: 分给陌生人一份口粮
when:
  - var: stranger_near
    op: =
    value: true
  - var: food
    op: ">="
    value: 1
effects:
  - do: add
    var: food
    value: -1
  - do: set
    var: stranger_near
    value: false
  - do: event
    text: 你分了一份口粮给那个陌生人
---

玩家把一份口粮给了陌生人。他会道谢，告诉玩家药店后面那条巷子有一家的地窖没被翻过。
