import { defineConfig } from '@playwright/test'

// e2e 用脚本假模型（apps/web/test-server/e2e.ts）和一个全新的数据库，结果可复现
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  use: { baseURL: 'http://localhost:5199', screenshot: 'only-on-failure' },
  webServer: {
    command: 'rm -f data/e2e.db* && TRPG_DB=$PWD/data/e2e.db PORT=8799 WEB_PORT=5199 pnpm --filter web dev:e2e',
    url: 'http://localhost:5199',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
