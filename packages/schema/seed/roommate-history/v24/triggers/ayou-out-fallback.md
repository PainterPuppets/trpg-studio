---
id: ayou-out-fallback
type: trigger
title: 01:10 阿柚还没出来，自己出来
at: 01:10
when:
  - var: invited
    op: =
    value: true
  - var: ayou-come-out
    op: =
    value: false
effects:
  - do: move
    npc: ayou
    to: flat
  - do: event
    text: 阿柚穿着睡衣、趿着拖鞋从房间里出来了
---

约过玩家之后，主持人通常会在约人的那条消息里让阿柚自己走出房间（ayou-come-out）；没有的话，十分钟后她自己出来。
