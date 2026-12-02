// 服务端专用：用 quest-graph 的 Markdown 解析器读取内置的 lighthouse 种子模组，转成 ScenarioDoc。
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import type { ScenarioDoc } from './doc'
import { fromIR } from './ir-bridge'
import { lint } from './qg/check'
import type { IR, ModuleFiles } from './qg/ir'
import { parseModule } from './qg/parser'

export const SEED_DIR = fileURLToPath(new URL('../seed/lighthouse', import.meta.url))

export function readModuleDir(root: string): ModuleFiles {
  const files: ModuleFiles = new Map()
  const walk = (dir: string) => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.name.endsWith('.md')) files.set(path.relative(root, full).split(path.sep).join('/'), readFileSync(full, 'utf8'))
    }
  }
  walk(root)
  return files
}

/** qg 原生解析 + lint 的结果（测试里用来对照）。 */
export function parseSeedIR(dir = SEED_DIR): IR {
  return lint(parseModule(readModuleDir(dir)))
}

export function loadLighthouse(): ScenarioDoc {
  return fromIR(parseModule(readModuleDir(SEED_DIR)))
}
