// e2e 和录制演示 GIF 用的服务端入口：和 server/main.ts 一样，只是注入了脚本假模型（packages/agents/testing），
// 结果可复现、不花钱。产品启动走 server/main.ts，那里不注入任何模型：没配模型就是「未连接」。
import { serve } from '@hono/node-server'
import { ScriptedAssistant, ScriptedKp, scriptedSuggest } from '@trpg/agents/testing'

import { createApp } from '../server/app'
import { openDb } from '../server/db'

const app = createApp({
  noRoommate: process.env.E2E_ROOMMATE !== "1",
  db: openDb(),
  kpModel: (doc) => (get, player) => new ScriptedKp(doc, get, player),
  assistantModel: (doc) => new ScriptedAssistant(doc),
  suggest: async (i) => scriptedSuggest(i),
})
const port = Number(process.env.PORT ?? 8799)
serve({ fetch: app.fetch, port }, () => console.log(`[e2e api] http://localhost:${port}`))
