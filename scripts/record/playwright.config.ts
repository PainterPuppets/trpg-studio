import { defineConfig } from '@playwright/test'

// 录制 README 里的演示 GIF：mock 模型、全新数据库、逐字吐出叙述。用法见 scripts/record/record.sh
export default defineConfig({
  testDir: '.',
  timeout: 180_000,
  outputDir: '../../test-results/record',
  use: { baseURL: 'http://localhost:5198', viewport: { width: 1280, height: 760 }, video: { mode: 'on', size: { width: 1280, height: 760 } } },
  webServer: {
    command: 'cd ../.. && rm -f data/record.db* && TRPG_MOCK=1 TRPG_MOCK_DELAY_MS=12 TRPG_DB=$PWD/data/record.db PORT=8798 WEB_PORT=5198 pnpm --filter web dev:e2e',
    url: 'http://localhost:5198',
    reuseExistingServer: false,
    timeout: 60_000,
  },
})
