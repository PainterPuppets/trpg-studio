---
id: goodnight
type: trigger
title: 01:00 下播，没圆场，晚安
at: 01:00
when:
  - var: covered_for_ayou
    op: =
    value: false
effects:
  - do: message
    page: dm
    text: 我下播啦，今晚好累😮‍💨 我先去睡了，晚安～
    prompt: ""
  - do: end
    title: 各自的夜晚
    epilogue: 周年直播顺利结束了。隔壁的蓝光灭了，门缝下只剩一线黑。你们各自回到自己的房间，客厅的灯没人关。合租的日子还长，明天的客厅，也许会不一样。
---

01:00 玩家没替她圆过场（不论夜宵放没放）：她发一句晚安就去睡，然后结局。
