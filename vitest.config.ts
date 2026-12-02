import { defineConfig } from 'vitest/config'
export default defineConfig({ test: { include: ['packages/*/test/**/*.test.ts', 'apps/web/server/**/*.test.ts'] } })
