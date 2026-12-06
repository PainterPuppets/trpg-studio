// 给一个作品配封面：图片放进图片库，加一份素材 cover，module 的 cover 指向它，提交成主线新版本（和编辑器里手改保存一样，不碰任何会话的草稿）。
//   pnpm --filter web exec tsx server/tools/set-cover.ts <数据库文件> <作品 id> <图片> <提示词文件> <画面说明>
// 服务器开着也能跑（SQLite WAL）；跑之前先用 sqlite3 .backup 备份数据库。
import { readFileSync } from 'node:fs'

import { imageSize } from '@trpg/agents'

import { openDb } from '../db'

const [file, workId, image, promptFile, alt] = process.argv.slice(2)
if (!file || !workId || !image || !promptFile || !alt) {
  console.error('用法：set-cover.ts <数据库文件> <作品 id> <图片> <提示词文件> <画面说明>')
  process.exit(1)
}
const db = openDb(file)
const w = db.work(workId)
const data = new Uint8Array(readFileSync(image))
const mime = /\.png$/i.test(image) ? 'image/png' : 'image/jpeg'
const hash = db.putBlob(data, mime)
const doc = db.versionDoc(w.id, w.head)
const id = 'cover'
const entity = { id, name: `封面 · ${doc.meta.title}`, file: `${id}.${mime === 'image/png' ? 'png' : 'jpg'}`, mime, hash, ...(imageSize(data) ?? {}), prompt: readFileSync(promptFile, 'utf8').trim(), alt }
const v = db.editMain(w.id, w.head, [{ op: 'upsert', kind: 'assets', entity }, { op: 'meta', fields: { cover: id } }], '加封面：剧本列表卡片上显示（Gemini 生成）')
console.log(`《${doc.meta.title}》v${w.head} → v${v}，封面 ${hash}`)
