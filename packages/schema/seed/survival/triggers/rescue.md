---
id: rescue
type: trigger
title: 救援车来了
when:
  - var: nights
    op: ">="
    value: 3
  - var: npc.mom.hunger
    op: "<"
    value: 100
  - var: npc.xiaoman.hunger
    op: "<"
    value: 100
effects:
  - do: end
    title: 第十天的早晨
    epilogue: 七点刚过，城西大道上传来了喇叭声。你牵着小满、扶着妈妈走出仓库，阳光照在满是灰的车窗上。你们撑过来了。
---

撑过三晚（第四天早上结算之后）而且没人饿到 100：好结局。触发器按文件名的顺序检查，所以条件里写明「没人饿倒」，不靠先后。
