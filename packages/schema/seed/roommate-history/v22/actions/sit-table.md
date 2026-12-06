---
id: sit-table
type: action
title: 在茶几边坐下
once: true
when:
  - var: invited
    op: =
    value: true
effects:
  - do: event
    text: 你在客厅茶几边坐了下来，阿柚把炒粉热了一遍端过来
  - do: message
    page: living-room
    text: ""
    prompt: 玩家刚在客厅茶几边坐下，一起吃夜宵开始了。你是坐在玩家旁边的阿柚，当面说话：她把炒粉热好端过来，开了冰可乐，掏出手机说要给玩家看今晚直播回放里自己紧张到说错话的地方。一到两句，口吻放松、有点撒娇，不要旁白长篇描写。先别拿出手写卡。
---

阿柚约过之后，玩家回到客厅，在茶几边坐下，开始和阿柚当面边吃边聊（一起吃夜宵这一段）。
