---
id: steal
type: action
title: 抢走口粮
by:
  - npc
when:
  - var: stranger_near
    op: =
    value: true
effects:
  - do: add
    var: food
    value: -2
  - do: set
    var: stranger_near
    value: false
  - do: event
    text: 有人趁你不注意，抢走了两份口粮
---

饿极了的陌生人（主持人临场加的）趁玩家不注意抢走两份口粮，然后跑掉。主持人扮演他时执行（as 写他的 id）。
