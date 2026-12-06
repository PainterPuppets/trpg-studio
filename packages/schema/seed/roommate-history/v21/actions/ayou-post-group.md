---
id: ayou-post-group
type: action
title: 阿柚在群里回一句
by:
  - ayou
params:
  what:
    description: 她要在群里回的话（一句话概括）
effects:
  - do: message
    page: group-602
    text: ""
    prompt: 阿柚（只有她说话）趁直播空档偷偷在 602 合租群里回一句，说的是：{what}。很短，一条，语气乖巧。私事（直播、粉丝）绝不在群里说。
---

玩家在私信里请阿柚去群里说句话、她也愿意时，主持人扮演她执行这个动作，在 what 里写她要说的话。
