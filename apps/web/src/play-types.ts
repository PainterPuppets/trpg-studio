// 试玩消息的形状：服务端（server/parts.ts）生成，前端（Play.tsx）用 useChat 接收。只放类型。
import type { UIMessage } from 'ai'

/** 玩家能看到的一个事件（已去掉 reason 等 KP 内容） */
export type PubEvent = { type: string; [k: string]: unknown }

export type PlayData = {
  /** 检定、对抗、理智检定：画成骰子卡 */
  roll: PubEvent
  /** 状态变化：获得物品、任务更新、时间、伤害、移动 */
  event: PubEvent
  /** 「检定 · 侦查」这类进行中的提示，不入库 */
  status: { label: string }
}

export type PlayMessage = UIMessage<unknown, PlayData>

/** 存进回合表的分片（和 PlayMessage 的 parts 一致） */
export type Part = { type: 'text'; text: string } | { type: 'data-roll'; id: string; data: PubEvent } | { type: 'data-event'; id: string; data: PubEvent }
