import { describe, expect, it } from 'vitest'

import { applyChanges, type FileTree, normalizeDoc, parseModule, serializeModule, sp, termsOf, WorldDoc } from '../src'
import { blankDoc, DEMO_SEED as seed, ensureRules, NO_RULESET } from '../src/seed'

const parseOk = (files: FileTree) => {
  const r = parseModule(files)
  expect(r.issues.filter((i) => i.level === 'error')).toEqual([])
  return r.doc!
}

describe('文件夹格式', () => {
  it('来回转换：内部结构 → 文件 → 内部结构 不丢东西', () => {
    const files = serializeModule(seed)
    expect(files['module.md']).toMatch(/^---\nid: module\ntype: module\n/)
    expect(files['world/places/han-room.md']).toContain('## 仅 KP')
    expect(normalizeDoc(parseOk(files))).toEqual(normalizeDoc(seed))
    // 再序列化一次，逐字节一样
    expect(serializeModule(parseOk(files), files)).toEqual(files)
  })

  it('手改过格式的文件，在别处改动后保持逐字节不变；改到的实体就地重写', () => {
    const files = serializeModule(seed)
    const hand = files['world/characters/zhou-wanqing.md'].replace('## 玩家可见\n\n', '## 玩家可见\n\n<!-- 作者手写的注释 -->\n')
    const tree: FileTree = { ...files, 'world/characters/zhou-wanqing.md': hand }
    const doc = parseOk(tree)
    const next = applyChanges(doc, [{ op: 'patch', kind: 'locations', id: 'town-office', fields: { public: '新的图书馆描述。' } }])
    const out = serializeModule(next, tree)
    expect(out['world/characters/zhou-wanqing.md']).toBe(hand)
    expect(out['world/places/town-office.md']).toContain('新的图书馆描述。')
    const changed = Object.keys(out).filter((p) => out[p] !== tree[p])
    expect(changed).toEqual(['world/places/town-office.md'])
  })

  it('reference/、下划线开头和不认识的文件原样保留；实体文件可以挪到别的目录', () => {
    const files = serializeModule(seed)
    const { 'world/items/flashlight.md': torch, ...rest } = files
    const tree: FileTree = { ...rest, 'props/手电筒.md': torch, 'reference/原书摘录.md': '# 摘录\n\n## 随便什么标题\n', '_drafts/想法.md': '---\ntype: place\n---\n乱写', 'README.txt': 'hi' }
    const doc = parseOk(tree)
    expect(doc.items.find((i) => i.id === 'flashlight')).toBeTruthy()
    const next = applyChanges(doc, [{ op: 'patch', kind: 'items', id: 'flashlight', fields: { public: '一支新手电。' } }])
    const out = serializeModule(next, tree)
    expect(out['props/手电筒.md']).toContain('一支新手电。')
    expect(out['world/items/flashlight.md']).toBeUndefined()
    for (const p of ['reference/原书摘录.md', '_drafts/想法.md', 'README.txt']) expect(out[p]).toBe(tree[p])
  })

  it('增删实体：新的放进约定目录，删掉的文件消失', () => {
    const files = serializeModule(seed)
    const next = applyChanges(parseOk(files), [
      { op: 'upsert', kind: 'npcs', entity: { id: 'new-npc', name: '新人', title: '', location: null, public: '', kp: '' } },
      { op: 'delete', kind: 'lore', id: seed.lore[0].id },
    ])
    const out = serializeModule(next, files)
    expect(out['world/characters/new-npc.md']).toContain('title: 新人')
    expect(Object.keys(out).some((p) => p.endsWith(`/${seed.lore[0].id}.md`))).toBe(false)
  })

  it('错误带文件和行号：不认识的二级标题、坏 YAML、重复 id、悬空引用', () => {
    const files = serializeModule(seed)
    const bad: FileTree = {
      ...files,
      'world/places/town-office.md': files['world/places/town-office.md'].replace('## 仅 KP', '## 秘密'),
      'world/items/x.md': '---\nid: x\ntype: item\ntitle: [坏\n---\n',
      'world/items/dup.md': '---\nid: flashlight\ntype: item\ntitle: 重复\n---\n',
    }
    const r = parseModule(bad)
    expect(r.doc).toBeNull()
    const h2 = r.issues.find((i) => i.message.includes('## 秘密'))!
    expect(h2.path).toBe('world/places/town-office.md')
    expect(bad[h2.path].split('\n')[h2.line! - 1]).toBe('## 秘密')
    expect(r.issues.some((i) => i.path === 'world/items/x.md' && /YAML/.test(i.message))).toBe(true)
    expect(r.issues.some((i) => /重复/.test(i.message))).toBe(true)

    const dangling = parseModule({ ...files, 'world/characters/zhou-wanqing.md': files['world/characters/zhou-wanqing.md'].replace(/^at: .*$/m, 'at: nowhere-place') })
    expect(dangling.issues.some((i) => i.level === 'error' && i.path === 'world/characters/zhou-wanqing.md')).toBe(true)
  })

  it('隐藏出口写在 frontmatter 里', () => {
    const files = serializeModule(seed)
    expect(files['world/places/han-room.md']).toMatch(/to: ferry-dock\n\s+label: 翻窗出去 · 渡口\n\s+hidden: true/)
    expect(WorldDoc.parse(parseOk(files)).locations.find((l) => l.id === 'han-room')!.exits.find((x) => x.to === 'ferry-dock')!.hidden).toBe(true)
  })
})

describe('叫法（terms）', () => {
  it('CoC 规则包叫调查员 / KP，写在 rules.md 里，存取不丢；不写就是角色 / 主持人；编辑叫法只改 rules.md', () => {
    expect(termsOf(seed.meta)).toEqual({ character: '调查员', host: 'KP' })
    expect(termsOf(blankDoc('x', NO_RULESET).meta)).toEqual({ character: '角色', host: '主持人' })
    expect(sp('仅KP与 AI 可见')).toBe('仅 KP 与 AI 可见')
    expect(sp('仅主持人与 AI 可见')).toBe('仅主持人与 AI 可见')
    const files = serializeModule(seed)
    const next = applyChanges(seed, [{ op: 'meta', fields: { terms: { character: '嘉宾', host: '导演' } } }])
    const out = serializeModule(next, files)
    const changed = Object.keys(out).filter((k) => out[k] !== files[k])
    expect(changed).toEqual(['rules/rules.md'])
    expect(termsOf(parseModule(out).doc!.meta)).toEqual({ character: '嘉宾', host: '导演' })
    // terms 出现之前存的 CoC 作品：读取时补上 CoC 的叫法
    const old = { ...seed, meta: { ...seed.meta, terms: undefined } }
    expect(ensureRules(old).meta.terms).toEqual({ character: '调查员', host: 'KP' })
    expect(ensureRules(blankDoc('x', NO_RULESET)).meta.terms).toBeUndefined()
  })
})
