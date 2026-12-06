---
id: finish-dinner
type: action
title: 吃完了，回房睡
once: true
manual: true
when:
  - var: sit-table
    op: =
    value: true
---

一起吃夜宵时，玩家觉得聊得差不多了，自己起身收拾、回房睡觉。点了之后结局「一起吃夜宵」。只能玩家自己点：主持人聊到收尾时用 end_game 写自己的结尾，不要替玩家点这个。
