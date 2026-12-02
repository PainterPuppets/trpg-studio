import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'

import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'

import { createApp } from './app'
import { openDb } from './db'

const app = createApp({ db: openDb() })
const dist = path.resolve(import.meta.dirname, '../dist')
if (existsSync(dist)) {
  app.use('/*', serveStatic({ root: path.relative(process.cwd(), dist) }))
  app.get('*', (c) => c.html(readFileSync(path.join(dist, 'index.html'), 'utf8')))
}
const port = Number(process.env.PORT ?? 8787)
serve({ fetch: app.fetch, port }, () => console.log(`[api] http://localhost:${port}`))
