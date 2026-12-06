---
id: ayou_mood
type: var
title: 阿柚的表情
scope: game
value_type: text
initial: normal
context: true
kp_editable: true
display: hidden
---

阿柚和玩家当面说话时，对话框旁边立绘的表情。只有三个值：normal（平常、放松地笑）、laugh（被逗笑、开心地笑出声）、shy（害羞、不好意思；手里捏着那张手写卡，递卡的时候用）。她的情绪明显变了再用 set_var 换，不用每句都换；递完卡、气氛平复后换回 normal 或 laugh。私信里不用管它。
