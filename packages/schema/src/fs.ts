// 仅 Node：模组文件夹 ⇄ FileTree
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { FileTree } from './files'

const TEXT = /\.(md|json|txt|ya?ml|js)$/i

export function readTree(dir: string): FileTree {
  const out: FileTree = {}
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel))) {
      if (name === '.DS_Store' || name === '.git') continue
      const r = rel ? `${rel}/${name}` : name
      const full = path.join(dir, r)
      if (statSync(full).isDirectory()) walk(r)
      else if (TEXT.test(name)) out[r] = readFileSync(full, 'utf8')
    }
  }
  walk('')
  return out
}

export function writeTree(dir: string, files: FileTree, clean = false) {
  if (clean) rmSync(dir, { recursive: true, force: true })
  for (const [r, text] of Object.entries(files)) {
    const root = path.resolve(dir)
    const full = path.resolve(root, r)
    if (!full.startsWith(root + path.sep)) throw new Error(`路径越界：${r}`)
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, text)
  }
}
