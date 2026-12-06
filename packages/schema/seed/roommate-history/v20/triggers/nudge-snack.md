---
id: nudge-snack
type: trigger
title: 23:20 阿柚小心催夜宵
at: 23:20
when:
  - var: snack_placed
    op: =
    value: false
  - var: waited
    op: =
    value: false
effects:
  - do: message
    page: dm
    text: ""
    prompt: 现在 23:20，夜宵还在门口没人拿进来，阿柚直播中偷偷打字，又饿又不好意思。小心翼翼催一下：不说你不帮她，只说「外卖是不是还在门口」「好像要凉了」，带点自嘲，可以夹一句直播间里的事。不要责怪玩家，不要太长。
---

23:20 玩家还没放下夜宵，阿柚偷偷发私信小心翼翼催一下。
