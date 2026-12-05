---
id: cook
type: action
title: 做饭
effects:
  - do: set
    var: cooked
    value: true
  - do: time
    minutes: 20
  - do: event
    text: 你在厨房煮了点热乎的吃的，香味飘了出去。
    pages: []
---

你在厨房开火，给自己（也许还有阿柚）做了点热乎的吃的。
