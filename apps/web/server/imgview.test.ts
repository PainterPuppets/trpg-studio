import sharp from 'sharp'
import { describe, expect, it } from 'vitest'

import { composeLayer } from './imgview'

const solid = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 4, background } }).png().toBuffer()

describe('图层叠回原图看效果', () => {
  // 立绘常常比 768 宽：描框和缩小要分开做（sharp 先缩放再叠加），否则报「叠加的图比底图大」
  it('原图比 768 宽时也能合成，整张图缩到宽 768', async () => {
    const base = new Uint8Array(await solid(896, 1200, '#888888'))
    const layer = new Uint8Array(await solid(200, 160, '#ff0000'))
    const r = await composeLayer(base, layer, { left: 38, top: 20, width: 23 })
    const m = await sharp(r.full).metadata()
    expect(m.width).toBe(768)
    expect(r.box.left).toBeCloseTo(38, 0)
    expect((await sharp(r.zoom).metadata()).width).toBeGreaterThan(0)
  })
})
