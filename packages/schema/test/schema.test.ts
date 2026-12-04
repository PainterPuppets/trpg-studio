import { describe, expect, it } from 'vitest'

import { applyChanges, ChangeError, conflictKey, diffDocs, merge3, references, validate } from '../src'
import { DEMO_SEED as seed } from '../src/seed'

describe('演示模组', () => {
  it('没有错误级问题', () => {
    expect(validate(seed).filter((i) => i.level === 'error')).toEqual([])
  })
  it('一个隐藏出口都没有时提醒作者', () => {
    const hint = (d: typeof seed) => validate(d).some((i) => i.message.startsWith('所有出口都是公开的'))
    expect(hint(seed)).toBe(false)
    const open = structuredClone(seed)
    for (const l of open.locations) for (const x of l.exits) x.hidden = false
    expect(hint(open)).toBe(true)
  })
  it('每个 NPC 只有两段文字、位置和开局认不认识，没有机制字段', () => {
    expect(Object.keys(seed.npcs[0]).sort()).toEqual(['id', 'known', 'kp', 'location', 'name', 'public', 'title'])
  })
})

describe('changes', () => {
  it('patch 只改指定字段', () => {
    const d = applyChanges(seed, [{ op: 'patch', kind: 'npcs', id: 'ge-laosi', fields: { public: '新的描述' } }])
    const j = d.npcs.find((n) => n.id === 'ge-laosi')!
    expect(j.public).toBe('新的描述')
    expect(j.kp).toBe(seed.npcs.find((n) => n.id === 'ge-laosi')!.kp)
  })
  it('悬空引用被拒绝', () => {
    expect(() => applyChanges(seed, [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { location: 'moon' } }])).toThrow(ChangeError)
  })
  it('删除地点会级联清理出口、NPC 位置和物品', () => {
    expect(references(seed, 'town-office').map((r) => r.id).sort()).toEqual(['flood-record', 'old-street', 'qian-clerk'])
    const d = applyChanges(seed, [{ op: 'delete', kind: 'locations', id: 'town-office' }])
    expect(d.locations.find((l) => l.id === 'old-street')!.exits.some((x) => x.to === 'town-office')).toBe(false)
    expect(d.npcs.find((n) => n.id === 'qian-clerk')!.location).toBeNull()
    expect(d.items.find((i) => i.id === 'flood-record')!.at).toEqual({ kind: 'nowhere' })
  })
  it('id 跨类型唯一', () => {
    expect(() => applyChanges(seed, [{ op: 'upsert', kind: 'items', entity: { id: 'town-office', name: 'x' } }])).toThrow(/已被/)
  })
  it('diff 给出字段级差异', () => {
    const d = applyChanges(seed, [
      { op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { kp: '新' } },
      { op: 'upsert', kind: 'npcs', entity: { id: 'sun-popo', name: '孙婆婆', location: null } },
    ])
    const diff = diffDocs(seed, d)
    expect(diff.find((x) => x.id === 'qian-clerk')).toMatchObject({ type: 'changed', fields: [{ field: 'kp', after: '新' }] })
    expect(diff.find((x) => x.id === 'sun-popo')?.type).toBe('added')
  })
})

describe('三路合并', () => {
  const ours = applyChanges(seed, [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '主线改了外貌' } }])
  const theirs = applyChanges(seed, [
    { op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { kp: '草稿改了 KP' } },
    { op: 'patch', kind: 'locations', id: 'town-office', fields: { public: '草稿版图书馆' } },
  ])
  it('不同字段自动合并', () => {
    const { doc, conflicts } = merge3(seed, ours, theirs)
    expect(conflicts).toEqual([])
    const l = doc.npcs.find((n) => n.id === 'qian-clerk')!
    expect([l.public, l.kp]).toEqual(['主线改了外貌', '草稿改了 KP'])
    expect(doc.locations.find((x) => x.id === 'town-office')!.public).toBe('草稿版图书馆')
  })
  it('同一字段冲突按选择取舍', () => {
    const t2 = applyChanges(seed, [{ op: 'patch', kind: 'npcs', id: 'qian-clerk', fields: { public: '草稿也改了外貌' } }])
    const r1 = merge3(seed, ours, t2)
    expect(r1.conflicts).toHaveLength(1)
    expect(r1.doc.npcs.find((n) => n.id === 'qian-clerk')!.public).toBe('主线改了外貌')
    const r2 = merge3(seed, ours, t2, { [conflictKey(r1.conflicts[0])]: 'theirs' })
    expect(r2.doc.npcs.find((n) => n.id === 'qian-clerk')!.public).toBe('草稿也改了外貌')
  })
})
