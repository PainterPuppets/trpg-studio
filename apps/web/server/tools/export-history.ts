// 把一个作品的全部版本导出成「版本链种子」：交付时评审者第一次启动就能看到 v1…vN、每一版都能玩。
//   pnpm --filter web exec tsx server/tools/export-history.ts <数据库文件> <作品 id> <输出目录>
// 输出：<输出目录>/v1/ … vN/（每版一个作品文件夹，只有文字），assets/（所有版本用到的图片，按 hash 存一份），versions.json（每版的说明）
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { writeTree } from '@trpg/schema/fs'

import { openDb } from '../db'

const [file, workId, out] = process.argv.slice(2)
if (!file || !workId || !out) {
  console.error('用法：export-history.ts <数据库文件> <作品 id> <输出目录>')
  process.exit(1)
}
const db = openDb(file)
const versions = db.versions(workId)
const list: { version: number; message: string }[] = []
const ext = (mime: string) => mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'bin'
mkdirSync(path.join(out, 'assets'), { recursive: true })
for (const v of [...versions].sort((a, b) => a.version - b.version)) {
  const files = db.versionFiles(workId, v.version)
  writeTree(path.join(out, `v${v.version}`), files, true)
  for (const a of db.versionDoc(workId, v.version).assets) {
    const b = db.blob(a.hash)
    if (!b) throw new Error(`v${v.version} 的素材「${a.name}」找不到图片 ${a.hash}`)
    writeFileSync(path.join(out, 'assets', `${a.hash}.${ext(b.mime)}`), b.data)
  }
  list.push({ version: v.version, message: v.message })
}
writeFileSync(path.join(out, 'versions.json'), `${JSON.stringify(list, null, 2)}\n`)
console.log(`导出 ${list.length} 个版本到 ${out}`)
