---
id: end-together
type: trigger
title: 结局：一起吃夜宵（玩家起身回房）
when:
  - var: finish-dinner
    op: =
    value: true
effects:
  - do: end
    title: 一起吃夜宵
    epilogue: 炒粉吃到见底，冰可乐也喝完了。阿柚把两个空盒子叠在一起，在房门口回头冲你挥了挥手：「晚安，室友。」这一晚客厅的灯，终于是你们一起关的。
---

一起吃夜宵时，玩家点了「吃完了，回房睡」，进入结局。主持人在对话里自然收尾时也可以自己用 end_game 结束（标题同样是「一起吃夜宵」），见作品设定。
