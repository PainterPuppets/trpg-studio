import { WorldDoc } from '@trpg/schema'
import { blankDoc } from '@trpg/schema/seed'
import sharp from 'sharp'
import { afterAll, describe, expect, it } from 'vitest'

import { closePreviewBrowser, previewPage, previewState } from './preview'

// 一张 9:16 的底图、一张 3:2 的图层（灯）。页面里故意写了一条会把图层拉伸的通用规则，还有一块挡住按钮的遮罩
const png = (w: number, h: number, color: string) => sharp({ create: { width: w, height: h, channels: 4, background: color } }).png().toBuffer()
const blobs = new Map<string, { mime: string; data: Uint8Array }>()
const deps = { blob: (h: string) => blobs.get(h) ?? null, vendor: () => null }

const HTML = `<style>
  html, body { margin: 0; height: 100%; }
  .bg { position: relative; width: 100%; height: 100%; }
  .bg > img { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
  .layer { position: absolute; height: auto; }
  .hot { position: absolute; left: 10%; top: 70%; width: 40%; height: 8%; }
  .mask { position: absolute; left: 0; top: 68%; width: 100%; height: 12%; background: rgba(0,0,0,.4); }
</style>
<div class="bg">
  <img src="asset:room" alt="房间">
  <img class="layer" src="asset:lamp" data-el="lamp" data-show-if="lamp_on" style="left:60%;top:20%;width:30%">
</div>
<button class="hot" data-action="lamp-on" data-el="lamp-btn">开灯</button>
<div style="position:absolute;left:10%;top:70%;width:40%;height:4%;pointer-events:none" data-el="tip">提示牌</div>
<div class="mask"></div>
<button style="position:absolute;left:110%;top:10px" data-goto="room" data-el="lost">在屏幕外</button>`

async function fixture(): Promise<WorldDoc> {
  blobs.set('aa11aa11aa11aa11', { mime: 'image/png', data: new Uint8Array(await png(360, 640, '#334')) })
  blobs.set('bb22bb22bb22bb22', { mime: 'image/png', data: new Uint8Array(await png(300, 200, '#fe5')) })
  const d = blankDoc('预览测试', 'none')
  return WorldDoc.parse({
    ...d,
    vars: [{ id: 'lamp_on', name: '开了灯', scope: 'game', type: 'boolean', initial: false }],
    actions: [{ id: 'lamp-on', name: '开灯', description: '', effects: [{ do: 'set', var: 'lamp_on', value: true }] }],
    assets: [
      { id: 'room', name: '房间', file: 'room.png', mime: 'image/png', hash: 'aa11aa11aa11aa11', width: 360, height: 640 },
      { id: 'lamp', name: '灯', file: 'lamp.png', mime: 'image/png', hash: 'bb22bb22bb22bb22', width: 300, height: 200, layer: { of: 'room', left: 60, top: 20, width: 30 } },
    ],
    pages: [{ id: 'room', name: '房间', kind: 'scene', place: 'start', html: HTML }],
  })
}

afterAll(() => closePreviewBrowser())

describe('页面预览截图', () => {
  it('状态：人站到场景页的地点，after 里的动作照常执行，vars 再覆盖', async () => {
    const doc = await fixture()
    expect(previewState(doc, { page: 'room' }).state.vars.lamp_on).toBe(false)
    expect(previewState(doc, { page: 'room', after: ['lamp-on'] }).state).toMatchObject({ vars: { lamp_on: true }, done: ['lamp-on'] })
    const bad = previewState(doc, { page: 'room', after: ['nope'], time: '23:40' })
    expect(bad.notes.join()).toContain('nope')
    expect(bad.state.time).toBe('23:40')
  })

  it('截图并量出元素：按状态隐藏、被挡住、超出屏幕、图片被拉伸', async () => {
    const doc = await fixture()
    const before = await previewPage(doc, { page: 'room', viewport: 'short' }, deps)
    expect(before.media).toHaveLength(1)
    const meta = await sharp(before.media[0].data).metadata()
    expect(meta.width).toBe(750) // 375 × 2 倍
    expect(before.text).toMatch(/data-el="lamp"[^\n]*隐藏；按状态隐藏（data-show-if="lamp_on"）/)
    expect(before.text).toMatch(/data-el="lamp-btn"[^\n]*被挡住[^\n]*中心点被 <div\.mask> 挡住/)
    expect(before.text).toMatch(/data-el="lost"[^\n]*在屏幕外/)
    // 点不到的提示牌（pointer-events: none）不算被挡住
    expect(before.text).toMatch(/data-el="tip"[^\n]*：可见/)

    const after = await previewPage(doc, { page: 'room', viewport: 'both', after: ['lamp-on'] }, deps)
    expect(after.text).toContain('左 375×667，右 375×812')
    expect(after.text).toMatch(/data-el="lamp"[^\n]*图片被拉伸变形：原图 300×200/)
    // 两个尺寸并排一张图
    const m2 = await sharp(after.media[0].data).metadata()
    expect(m2.width).toBeGreaterThan(1500)
  }, 30_000)

  it('图层要和原图对齐：原样叠上去不报；裁出一块、挪了位置都报出来', async () => {
    const doc = await fixture()
    const page = (body: string) =>
      WorldDoc.parse({
        ...doc,
        pages: [{ ...doc.pages[0], html: `<style>html,body{margin:0;height:100%}.bg{position:relative;width:100%;height:100%}.bg>img.base{position:absolute;left:0;top:0;width:100%;height:100%}.layer{position:absolute;height:auto}</style><div class="bg"><img class="base" src="asset:room">${body}</div>` }],
      })
    const ok = await previewPage(page(`<img class="layer" src="asset:lamp" data-el="lamp" style="left:60%;top:20%;width:30%">`), { page: 'room', viewport: 'short' }, deps)
    expect(ok.text).toMatch(/data-el="lamp"[^\n]*可见/)
    expect(ok.text).not.toContain('的图层')

    // 这次厨房踩的坑：用 overflow:hidden 的小窗口只露出碗，再搬到别处
    const win = await previewPage(page(`<div class="bowl" data-el="lamp" style="position:absolute;left:10%;top:60%;width:15%;height:6%;overflow:hidden"><img src="asset:lamp" style="position:absolute;width:400%;left:-250%;top:-100%"></div>`), { page: 'room', viewport: 'short' }, deps)
    expect(win.text).toMatch(/素材 lamp[^\n]*没和原图对齐：按原图它应在屏幕 x 60–90%/)
    expect(win.text).toMatch(/被外面的 <div\.bowl> 裁掉了一部分（overflow: hidden）/)

    const clip = await previewPage(page(`<img class="layer" src="asset:lamp" data-el="lamp" style="left:60%;top:20%;width:30%;clip-path:inset(20% 20% 20% 20%)">`), { page: 'room', viewport: 'short' }, deps)
    expect(clip.text).toMatch(/data-el="lamp"[^\n]*图层，自己有 clip-path/)
    expect(clip.text).not.toContain('没和原图对齐')

    const nobase = await previewPage(WorldDoc.parse({ ...doc, pages: [{ ...doc.pages[0], html: `<img src="asset:lamp" data-el="lamp" style="width:50%">` }] }), { page: 'room', viewport: 'short' }, deps)
    expect(nobase.text).toMatch(/图层，页面里没有它的原图 room/)
  }, 60_000)

  it('页面报错会列出来', async () => {
    const doc = await fixture()
    const broken = WorldDoc.parse({ ...doc, pages: [{ ...doc.pages[0], html: `${HTML}<script>nope()</script>` }] })
    const r = await previewPage(broken, { page: 'room', viewport: 'short' }, deps)
    expect(r.text).toMatch(/页面报错：\n- .*nope/)
  }, 30_000)
})
