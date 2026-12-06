---
id: ayou-come-out
type: action
title: 阿柚走出房间
once: true
by:
  - ayou
when:
  - var: invited
    op: =
    value: true
effects:
  - do: move
    npc: ayou
    to: flat
  - do: event
    text: 阿柚穿着睡衣、趿着拖鞋从房间里出来了
---

阿柚下播、约过玩家之后，自己从房间走到客厅。之后玩家在客厅能和她当面说话。
