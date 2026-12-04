// 不注入模型：和产品启动一样。走真实的「设置 → AI SDK → HTTP」路径，对面是一个本地假 OpenAI 兼容服务。
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createApp } from './app'
import { openDb } from './db'

for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY', 'AI_GATEWAY_API_KEY']) delete process.env[k]

const requests: any[] = []
let replies: ((body: any) => any)[] = []
let server: Server
let base = ''
const completion = (message: any, finish: string) => ({ id: 'c', object: 'chat.completion', created: 0, model: 'fake-1', choices: [{ index: 0, message, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = ''
    req.on('data', (d) => (raw += d))
    req.on('end', () => {
      if (req.url === '/v1/models') {
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify({ data: [{ id: 'fake-1' }, { id: 'fake-2' }] }))
      }
      const body = JSON.parse(raw)
      requests.push({ auth: req.headers.authorization, body })
      const next = replies.shift() ?? (() => completion({ role: 'assistant', content: '好' }, 'stop'))
      const out = next(body)
      if (!body.stream) {
        res.setHeader('content-type', 'application/json')
        return res.end(JSON.stringify(out))
      }
      // 流式：把一次完整回复拆成 OpenAI 的 SSE 片段（文字逐字、工具调用一次给全）
      res.setHeader('content-type', 'text/event-stream')
      const { message, finish_reason } = out.choices[0]
      const chunk = (delta: any, finish: string | null = null) => `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake-1', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      let sse = chunk({ role: 'assistant', content: '' })
      for (const ch of [...(message.content ?? '')]) sse += chunk({ content: ch })
      ;(message.tool_calls ?? []).forEach((t: any, index: number) => (sse += chunk({ tool_calls: [{ index, ...t }] })))
      sse += chunk({}, finish_reason)
      sse += `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 0, model: 'fake-1', choices: [], usage: out.usage })}\n\ndata: [DONE]\n\n`
      res.end(sse)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`
})
afterAll(() => server.close())

const app = createApp({ noRoommate: true, db: openDb(':memory:') })
const req = async (method: string, path: string, body?: unknown) => {
  const r = await app.request(`/api${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
  return { status: r.status, json: (await r.json()) as any }
}

describe('真实模型路径（假 OpenAI 兼容服务）', () => {
  it('没有配置模型时是「未连接」：回合和 Agent 都返回 503，什么都不写', async () => {
    expect((await req('GET', '/meta')).json).toEqual({ roles: { kp: null, assistant: null, image: null }, connected: { kp: false, assistant: false, image: false } })
    const work = (await req('GET', '/works')).json[0].id
    const save = (await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan'] })).json.id
    const turn = await req('POST', `/play/${save}/turn`, { input: '去老韩的屋子' })
    expect(turn.status).toBe(503)
    expect(turn.json).toMatchObject({ code: 'no-model', error: expect.stringContaining('未连接模型') })
    expect((await req('GET', `/play/${save}`)).json.turns).toHaveLength(1)
    expect((await req('POST', `/play/${save}/suggest`, {})).status).toBe(503)
    const sid = (await req('GET', `/works/${work}/workspace`)).json.id
    const chat = await req('POST', `/sessions/${sid}/chat`, { text: '改一下葛老四' })
    expect(chat.status).toBe(503)
    expect((await req('GET', `/sessions/${sid}`)).json.messages).toEqual([])
    // 界面实际用的两个流式接口
    const raw = async (path: string, body: unknown) => {
      const r = await app.request(`/api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      return { status: r.status, text: await r.text() }
    }
    const stream = await raw(`/sessions/${sid}/chat/stream`, { text: '改一下葛老四' })
    expect(stream.text).toContain('未连接模型')
    expect((await req('GET', `/sessions/${sid}`)).json.messages).toEqual([])
    const play = await raw(`/play/${save}/chat`, { input: '去老韩的屋子' })
    expect(play.text).toContain('未连接模型')
    expect((await req('GET', `/play/${save}`)).json.turns).toHaveLength(1)
  })

  it('添加服务商 → 列模型 → 测试 → 设为 KP → 跑一回合', async () => {
    expect((await req('PUT', '/settings/providers/fake', { type: 'openai-compatible', name: '假服务', baseURL: base, apiKey: 'sk-fake-key' })).status).toBe(200)
    expect((await req('GET', '/settings/providers/fake/models')).json.models).toEqual(['fake-1', 'fake-2'])
    const t = (await req('POST', '/settings/test', { ref: 'fake:fake-1' })).json
    expect(t).toMatchObject({ ok: true, message: '好' })
    expect(requests.at(-1).auth).toBe('Bearer sk-fake-key')
    await req('PUT', '/settings/roles', { kp: 'fake:fake-1', assistant: 'fake:fake-1' })

    const work = (await req('GET', '/works')).json[0].id
    const save = (await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan'], seed: 'live' })).json
    requests.length = 0
    replies = [
      () =>
        completion(
          {
            role: 'assistant',
            content: '你走进老韩的屋子。',
            tool_calls: [
              { id: 'call_1', type: 'function', function: { name: 'move_player', arguments: JSON.stringify({ to: 'han-room', reason: '进屋' }) } },
              { id: 'call_2', type: 'function', function: { name: 'adjust_player', arguments: JSON.stringify({ skills: { 侦查: 1 }, reason: 'record 字段' }) } },
            ],
          },
          'tool_calls',
        ),
      () => completion({ role: 'assistant', content: '灰尘在光里浮动。' }, 'stop'),
    ]
    const r = await req('POST', `/play/${save.id}/turn`, { input: '去老韩的屋子' })
    expect(r.status).toBe(200)
    expect(r.json.turns.at(-1).narration).toBe('你走进老韩的屋子。\n\n灰尘在光里浮动。')
    expect(r.json.view.players[0].scene.id).toBe('han-room')

    // 发出去的请求：带系统提示、工具（非严格），第二次请求回传了工具结果
    const [first, second] = requests.map((x) => x.body)
    expect(first.model).toBe('fake-1')
    expect(first.messages[0].role).toBe('system')
    const mv = first.tools.find((x: any) => x.function.name === 'move_player')
    expect(mv.function.parameters.properties.to).toBeTruthy()
    expect(mv.function.strict).not.toBe(true)
    expect(second.messages.filter((m: any) => m.role === 'tool').map((m: any) => m.tool_call_id)).toEqual(['call_1', 'call_2'])
    expect((await req('GET', `/play/${save.id}/kp`)).json.turns.at(-1).context.model).toBe('fake:fake-1')

    // Agent 对话也走同一个服务商
    const sid = (await req('POST', `/works/${work}/sessions`, { title: 'live' })).json.id
    replies = [() => completion({ role: 'assistant', content: '收到，没有要改的。' }, 'stop')]
    const chat = await req('POST', `/sessions/${sid}/chat`, { text: '你好' })
    expect(chat.json.messages.at(-1).content).toBe('收到，没有要改的。')
  })

  it('服务商连不上：回合返回可读错误且不写存档；Agent 对话里记一条失败消息', async () => {
    await req('PUT', '/settings/providers/dead', { type: 'openai-compatible', name: '断线', baseURL: 'http://127.0.0.1:9/v1' })
    await req('PUT', '/settings/roles', { kp: 'dead:x', assistant: 'dead:x' })
    const work = (await req('GET', '/works')).json[0].id
    const save = (await req('POST', `/works/${work}/saves`, { investigators: ['lin-zhiyuan'] })).json
    const before = (await req("GET", `/play/${save.id}`)).json.turns.length
    const r = await req('POST', `/play/${save.id}/turn`, { input: '去老韩的屋子' })
    expect(r.status).toBe(502)
    expect(r.json.error).toMatch(/^模型调用失败（dead:x）/)
    expect((await req('GET', `/play/${save.id}`)).json.turns).toHaveLength(before)

    const sid = (await req('POST', `/works/${work}/sessions`, { title: 'dead' })).json.id
    const chat = await req('POST', `/sessions/${sid}/chat`, { text: '你好' })
    expect(chat.status).toBe(200)
    expect(chat.json.messages.map((m: any) => m.role)).toEqual(['user', 'assistant'])
    expect(chat.json.messages[1].content).toMatch(/^模型调用失败/)
    expect((await req('POST', '/settings/test', { ref: 'dead:x' })).json.ok).toBe(false)
  }, 30_000)
})
