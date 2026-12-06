// 录制《我的合租室友是主播》从零创作过程用的服务端：独立数据库，不预先导入试题作品和生存小样（要在录屏里从零做出来）。
// 和产品入口一样不注入任何模型：模型设置从别的数据库复制进来（见 roommate-build.mjs 的说明）。
//
//   pnpm --filter web build
//   TRPG_DB=$PWD/data/roommate-build.db PORT=8798 pnpm --filter web exec tsx server/tools/record-server.ts
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'

import { createApp } from '../app'
import { openDb } from '../db'

const app = createApp({ db: openDb(), noRoommate: true })
const dist = path.resolve(import.meta.dirname, '../../dist')
if (!existsSync(dist)) throw new Error('先构建前端：pnpm --filter web build')
app.use('/*', serveStatic({ root: path.relative(process.cwd(), dist) }))
app.get('*', (c) => c.html(readFileSync(path.join(dist, 'index.html'), 'utf8')))
const port = Number(process.env.PORT ?? 8798)
serve({ fetch: app.fetch, port }, () => console.log(`[record] http://localhost:${port}`))
