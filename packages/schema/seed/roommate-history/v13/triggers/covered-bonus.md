---
id: covered-bonus
type: trigger
title: 替阿柚圆场加好感
when:
  - var: covered_for_ayou
    op: =
    value: true
effects:
  - do: add
    var: favor
    value: 10
---

主持人把 covered_for_ayou 设为 true 时，引擎稳定加好感 +10（一次）。
