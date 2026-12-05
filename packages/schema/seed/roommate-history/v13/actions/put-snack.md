---
id: put-snack
type: action
title: 放下夜宵
once: true
effects:
  - do: set
    var: snack_placed
    value: true
  - do: add
    var: favor
    value: 10
  - do: event
    text: 你把夜宵放在了客厅桌上
    pages:
      - dm
---

把阿柚的外卖放到客厅的矮茶几上，帮了她一个大忙。引擎自动加好感 +10。
