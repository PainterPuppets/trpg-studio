---
id: tv-on
type: action
title: 开电视
once: false
when:
  - var: tv_on
    op: =
    value: false
effects:
  - do: set
    var: tv_on
    value: true
  - do: event
    text: 你打开了客厅的电视
    pages:
      - dm
---

打开客厅的电视，屏幕亮起来，有声音。
