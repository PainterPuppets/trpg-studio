---
id: stream-end-invite
type: trigger
title: 01:00 下播，两件事都做了，主动约
at: 01:00
when:
  - var: snack_placed
    op: =
    value: true
  - var: covered_for_ayou
    op: =
    value: true
effects:
  - do: set
    var: invited
    value: true
  - do: message
    page: dm
    text: ""
    prompt: 01:00，阿柚刚下播，松了口气，主动私信约玩家到客厅一起吃夜宵（夜宵若已放下就说一起把它吃了）、看今晚直播回放。语气放松、开心、有点撒娇。如果 covered_for_ayou 为 true，她已经知道玩家替她跟房东王阿姨圆了场（王阿姨也给她发过消息），要明确感谢这件事，更感激。她其实准备了一张手写感谢卡，绝对不要在私信里提到或暗示。发完消息，用 perform_action 执行 ayou-come-out（as=ayou），她从房间走到客厅。
---

01:00 阿柚下播，玩家已放下夜宵且已替她圆场（好感正常为 50）：私信约玩家到客厅一起吃夜宵、看回放。
