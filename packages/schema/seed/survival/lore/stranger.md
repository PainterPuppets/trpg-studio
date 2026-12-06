---
id: stranger
type: lore
title: 废墟里的陌生人
when:
  - var: stranger_near
    op: =
    value: true
always: true
---

附近有个饿极了的陌生人。还没出场的话，用 improvise 临场加上他（kind npc，seenAs 按外表写，例如「裹着军大衣的男人」），放在城西废墟。他先试探着要吃的：玩家分给他（give-food）他会道谢，说出药店后面巷子里的地窖；玩家拒绝、吓唬他或者转身走，他可能尾随，在玩家不注意时抢走口粮（perform_action steal，as 写他的 id）。看玩家怎么对他，不要每次都抢。
