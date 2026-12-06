---
id: starve-mom
type: trigger
title: 妈妈撑不住了
when:
  - var: npc.mom.hunger
    op: ">="
    value: 100
effects:
  - do: end
    title: 漫长的第八夜
    epilogue: 妈妈把最后一点吃的都塞给了小满。那天夜里她再没醒过来。救援车来的时候，你抱着小满站在仓库门口，很久都没有说话。
---

妈妈饥饿到 100：坏结局。
