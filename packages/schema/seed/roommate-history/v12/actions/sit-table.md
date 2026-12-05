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
    text: 你在客厅茶几边坐了下来
    pages:
      - dm
---

阿柚约过之后，玩家回到客厅，在茶几边坐下一起吃夜宵。
