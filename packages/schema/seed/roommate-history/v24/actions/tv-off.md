---
id: tv-off
type: action
title: 关电视
once: false
when:
  - var: tv_on
    op: =
    value: true
effects:
  - do: set
    var: tv_on
    value: false
  - do: event
    text: 你关掉了客厅的电视
    pages:
      - dm
---

关掉客厅的电视。
