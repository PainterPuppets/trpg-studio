import { describe, expect, it } from 'vitest'

import { applyChanges, ChangeError, elementSnippet, expandParts, pageRefs, parseModule, references, serializeModule, validate, type WorldDoc } from '../src/index'
import { blankDoc as seedBlank } from '../src/seed'

const room = `<div class="room">
  <img src="asset:living-room-bg" alt="客厅">
  <button data-el="snack-btn" data-action="place-snack">放下夜宵</button>
  <a data-el="back" data-goto="dm">回私信</a>
</div>
<script type="module">
  studio.on('state', (s) => { document.body.dataset.snack = s.vars.snack_delivered })
</script>`

function doc(): WorldDoc {
  const d = seedBlank('合租', 'none')
  return {
    ...d,
    npcs: [{ id: 'ayou', name: '阿柚', title: '主播室友', public: '', kp: '', location: 'start', known: true }],
    vars: [{ id: 'snack_delivered', name: '夜宵已放下', scope: 'game', type: 'boolean', initial: false, visibility: 'player', context: true, format: '', kpEditable: false, description: '' }],
    pages: [
      { id: 'dm', name: '私信', kind: 'chat', npc: 'ayou', members: [], place: null, start: true, description: '', minutes: 0, html: '<div id="chat"></div>' },
      { id: 'living-room', name: '客厅', kind: 'scene', npc: null, members: [], place: null, start: false, description: '', minutes: 0, html: room },
    ],
    actions: [{ id: 'place-snack', name: '放下夜宵', description: '', when: [], once: true, by: ['player'], manual: false, params: {}, effects: [{ do: 'set', var: 'snack_delivered', value: true }, { do: 'event', text: '你把夜宵放在客厅桌上', pages: ['dm'] }] }],
    assets: [{ id: 'living-room-bg', name: '客厅背景', file: 'living-room.jpg', mime: 'image/jpeg', hash: 'abcdef0123456789', prompt: '夜晚的客厅', alt: '' }],
  }
}

describe('页面、动作、素材', () => {
  it('静态找出页面引用的动作、页面、素材和元素', () => {
    const r = pageRefs(room)
    expect(r.actions.map((x) => x.id)).toEqual(['place-snack'])
    expect(r.pages.map((x) => x.id)).toEqual(['dm'])
    expect(r.assets.map((x) => x.id)).toEqual(['living-room-bg'])
    expect(r.elements.map((x) => x.id)).toEqual(['snack-btn', 'back'])
    expect(r.syntax).toEqual([])
    expect(elementSnippet(room, 'snack-btn')).toBe('<button data-el="snack-btn" data-action="place-snack">放下夜宵</button>')
  })

  it('合法的作品没有错误；引用不存在的动作、脚本语法错误都会被拒绝', () => {
    expect(validate(doc()).filter((i) => i.level === 'error')).toEqual([])
    expect(() => applyChanges(doc(), [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: 'data-action="place-snack"', new_text: 'data-action="serve-snack"' }])).toThrow(/不存在的动作「serve-snack」/)
    expect(() => applyChanges(doc(), [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: "studio.on('state'", new_text: "studio.on('state' {" }])).toThrow(/语法错误/)
  })

  it('局部修改：原文必须正好出现一次，找不到时说明草稿已变', () => {
    const moved = applyChanges(doc(), [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: '<button data-el="snack-btn" data-action="place-snack">放下夜宵</button>', new_text: '<div data-el="desk" class="hotspot" data-action="place-snack" style="left:40%;top:60%"></div>' }])
    expect(pageRefs(moved.pages[1].html).actions.map((x) => x.id)).toEqual(['place-snack'])
    expect(() => applyChanges(moved, [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: 'data-el="snack-btn"', new_text: '' }])).toThrow(ChangeError)
    expect(() => applyChanges(moved, [{ op: 'edit', kind: 'pages', id: 'living-room', field: 'html', old_text: 'data-el="snack-btn"', new_text: '' }])).toThrow(/找不到要替换的原文/)
  })

  it('删除被页面引用的动作会被拒绝，references 能列出谁在用', () => {
    expect(references(doc(), 'place-snack').map((r) => r.how)).toContain('页面里的动作')
    expect(() => applyChanges(doc(), [{ op: 'delete', kind: 'actions', id: 'place-snack' }])).toThrow(/不存在的动作/)
  })

  it('文件格式来回转换不丢内容', () => {
    const files = serializeModule(doc())
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['pages/dm.html', 'pages/living-room.html', 'actions/place-snack.md', 'assets/living-room-bg.md']))
    expect(files['pages/living-room.html'].startsWith('<!---\n')).toBe(true)
    const back = parseModule(files)
    expect(back.issues.filter((i) => i.level === 'error')).toEqual([])
    expect(back.doc!.pages.find((p) => p.id === 'living-room')!.html).toBe(room)
    expect(back.doc!.actions[0]).toEqual(doc().actions[0])
    expect(back.doc!.assets[0]).toEqual(doc().assets[0])
  })

  it('空白作品仍然合法', () => {
    expect(validate(seedBlank()).filter((i) => i.level === 'error')).toEqual([])
  })
})

describe('页面片段', () => {
  const shell = '<div class="phone"><span data-el="clock">22:30</span><main><studio-slot></studio-slot></main><studio-part name="homebar"></studio-part></div>'
  const homebar = '<i data-el="homebar" data-goto="dm"></i>'
  it('展开引用：内容放进插槽，片段里可以再引用片段，片段里的元素标上来自哪个片段', () => {
    const out = expandParts('<studio-part name="shell"><p data-el="own">本页</p></studio-part>', { shell, homebar })
    expect(out).toBe('<div class="phone"><span data-part="shell" data-el="clock">22:30</span><main><p data-el="own">本页</p></main><i data-part="homebar" data-el="homebar" data-goto="dm"></i></div>')
  })
  it('找不到的片段和循环引用不会卡死', () => {
    expect(expandParts('<studio-part name="nope">x</studio-part>', {})).toBe('<!-- 没有片段「nope」 -->x')
    expect(expandParts('<studio-part name="a"></studio-part>', { a: '<studio-part name="a"></studio-part>' })).toContain('循环引用')
  })
  it('校验：引用的片段要存在且是 part；不能跳转到片段、不能拿片段开局；循环引用报错', () => {
    const d = doc()
    const withParts: WorldDoc = {
      ...d,
      pages: [
        ...d.pages.map((p) => (p.id === 'living-room' ? { ...p, html: `<studio-part name="shell">${room}</studio-part>` } : p)),
        { id: 'shell', name: '手机外框', kind: 'part', npc: null, members: [], place: null, start: false, description: '', minutes: 0, html: shell },
        { id: 'homebar', name: 'Home 条', kind: 'part', npc: null, members: [], place: null, start: false, description: '', minutes: 0, html: homebar },
      ],
    }
    expect(validate(withParts).filter((i) => i.level === 'error')).toEqual([])
    expect(references(withParts, 'shell').map((r) => r.id)).toEqual(['living-room'])
    const bad = (pages: WorldDoc['pages']) => validate({ ...withParts, pages }).filter((i) => i.level === 'error').map((i) => i.message).join('\n')
    expect(bad(withParts.pages.map((p) => (p.id === 'living-room' ? { ...p, html: '<studio-part name="ghost"></studio-part>' } : p)))).toMatch(/不存在的片段「ghost」/)
    expect(bad(withParts.pages.map((p) => (p.id === 'living-room' ? { ...p, html: '<studio-part name="dm"></studio-part>' } : p)))).toMatch(/不是片段/)
    expect(bad(withParts.pages.map((p) => (p.id === 'living-room' ? { ...p, html: '<a data-goto="shell">x</a>' } : p)))).toMatch(/跳转到片段「shell」/)
    expect(bad(withParts.pages.map((p) => (p.id === 'homebar' ? { ...p, html: '<studio-part name="shell"></studio-part>' } : p)))).toMatch(/片段循环引用/)
  })
})

describe('示例作品《我的合租室友是主播》', () => {
  it('种子文件夹能解析，没有错误；开局停在私信页', async () => {
    const { ROOMMATE_DIR } = await import('../src/seed')
    const { readTree } = await import('../src/fs')
    const r = parseModule(readTree(ROOMMATE_DIR))
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([])
    expect(r.doc!.pages.map((p) => [p.id, p.kind, p.start])).toEqual([['dm', 'chat', true]])
  })
})
