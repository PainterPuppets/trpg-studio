---
id: goodnight-covered
type: trigger
title: 01:00 下播，只圆了场，晚安
at: 01:00
when:
  - var: snack_placed
    op: =
    value: false
  - var: covered_for_ayou
    op: =
    value: true
effects:
  - do: message
    page: dm
    text: 我下播啦，今晚好累😮‍💨 王阿姨也跟我说了，谢谢你帮我解释……真的。我先去睡了，晚安～
    prompt: ""
  - do: end
    title: 各自的夜晚
    epilogue: 周年直播顺利结束了。隔壁的蓝光灭了，门缝下只剩一线黑。你们都知道对方今晚帮过、或者记过自己什么，只是都还没想好怎么开口。合租的日子还长，明天的客厅，也许会不一样。
---

01:00 玩家替她圆过场但没放下夜宵：她道晚安并提到王阿姨，然后结局。
