import { describe, expect, it } from 'vitest'

import { applyChanges, ChangeError, elementSnippet, pageRefs, parseModule, references, serializeModule, validate, type WorldDoc } from '../src/index'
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
      { id: 'dm', name: '私信', kind: 'chat', npc: 'ayou', start: true, description: '', minutes: 0, html: '<div id="chat"></div>' },
      { id: 'living-room', name: '客厅', kind: 'scene', npc: null, start: false, description: '', minutes: 0, html: room },
    ],
    actions: [{ id: 'place-snack', name: '放下夜宵', description: '', when: [], once: true, effects: [{ do: 'set', var: 'snack_delivered', value: true }, { do: 'event', text: '你把夜宵放在客厅桌上', pages: ['dm'] }] }],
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

describe('示例作品《我的合租室友是主播》', () => {
  it('种子文件夹能解析，没有错误；开局停在私信页', async () => {
    const { ROOMMATE_DIR } = await import('../src/seed')
    const { readTree } = await import('../src/fs')
    const r = parseModule(readTree(ROOMMATE_DIR))
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([])
    expect(r.doc!.pages.map((p) => [p.id, p.kind, p.start])).toEqual([['dm', 'chat', true]])
  })
})
