// 仅 Node：模组文件夹 ⇄ FileTree
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import type { FileTree } from './files'

const TEXT = /\.(md|json|txt|ya?ml|js|html)$/i
/** 素材图片：不进 FileTree（只放文本），单独读成字节 */
export const BINARY = /\.(png|jpe?g|webp|gif|svg)$/i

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

export function readBinaries(dir: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {}
  const walk = (rel: string) => {
    for (const name of readdirSync(path.join(dir, rel))) {
      if (name === '.git') continue
      const r = rel ? `${rel}/${name}` : name
      const full = path.join(dir, r)
      if (statSync(full).isDirectory()) walk(r)
      else if (BINARY.test(name)) out[r] = new Uint8Array(readFileSync(full))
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
