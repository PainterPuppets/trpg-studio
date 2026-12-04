---
id: wait-room
type: action
title: 回自己房间等她下播
once: true
effects:
  - do: set
    var: waited
    value: true
  - do: time
    toHour: 1
  - do: event
    text: 你回了自己房间，刷着手机等隔壁安静下来。不知不觉，已经凌晨一点了
    pages:
      - dm
---

玩家回自己房间，等阿柚直播结束，时间直接到凌晨一点。
