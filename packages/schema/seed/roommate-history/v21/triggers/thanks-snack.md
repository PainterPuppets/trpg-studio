---
id: thanks-snack
type: trigger
title: 放下夜宵后阿柚道谢
when:
  - var: snack_placed
    op: =
    value: true
effects:
  - do: message
    page: dm
    text: ""
    prompt: 玩家刚把夜宵放在客厅桌上。阿柚在直播间里趁弹幕刷屏的空档偷偷打字道谢：很快、很短、有点开心又有点怕被粉丝发现，可以提一句「等下终于能吃了」。不要提下播后的安排。
---

玩家在客厅放下夜宵后，阿柚在直播间里偷偷打字道谢。
