// 新建作品用的起点：原创演示模组「渡口夜灯」（seed/ferry-lantern/），以及只有一个地点的空白作品。
// 仅 Node：演示模组从文件夹读取，所以导出的 zip 和仓库里的文件逐字节一致。
import path from 'node:path'

import { type FileTree, parseModule, serializeModule } from './files'
import { readTree } from './fs'
import { INVESTIGATOR_TEMPLATES } from './templates'
import type { WorldDoc } from './world'

export const DEMO_DIR = path.resolve(import.meta.dirname, '../seed/ferry-lantern')

function load(dir: string): { doc: WorldDoc; files: FileTree } {
  const files = readTree(dir)
  const r = parseModule(files)
  if (!r.doc) throw new Error(`模组解析失败（${dir}）：\n${r.issues.map((i) => `${i.path}${i.line ? `:${i.line}` : ''} ${i.message}`).join('\n')}`)
  return { doc: r.doc, files }
}

const demo = load(DEMO_DIR)
/** 演示模组「渡口夜灯」 */
export const DEMO_SEED: WorldDoc = demo.doc
export const demoFiles = (): FileTree => ({ ...demo.files })

/** 空白作品：一个起始地点 + 一名默认调查员，刚好能通过校验、能开局试玩 */
export function blankDoc(title = '未命名作品'): WorldDoc {
  return {
    meta: { title, subtitle: '', premise: '', kp: '', opening: '（这是第一段叙述。在「模组总览 → 开场」里改写它。）', startLocation: 'start', startDay: 1, startHour: 9 },
    locations: [{ id: 'start', name: '起点', public: '（玩家在这里看到的场景。在地点「起点」里改写它。）', kp: '', exits: [] }],
    npcs: [],
    items: [],
    quests: [],
    lore: [],
    investigators: [{ ...INVESTIGATOR_TEMPLATES[0].make(), id: 'investigator' }],
  }
}
export const blankFiles = (title?: string): FileTree => serializeModule(blankDoc(title))

export const STARTERS = {
  demo: { label: '示例模组「渡口夜灯」', doc: () => DEMO_SEED, files: demoFiles },
  blank: { label: '空白作品', doc: blankDoc, files: blankFiles },
} as const
export type StarterId = keyof typeof STARTERS
