// HTTP API。玩家侧接口（/play）只返回玩家视图；KP 文字、关系表、工具调用只在 /kp 接口里，给创作者试玩时看。
import { cropEditPrompt, editPrompt, envKeyOf, type ImageModel, imageModelFor, imageSize, type ImageTools } from '@trpg/agents'
import { type AgentHandlers, type AgentMessage, AskInput, assistantHistory, type ChatModel, chatModelFor, compactAssistant, needsCompact, compactKp, KP_KEEP_TURNS, kpNeedsCompact, kpSystem, compactMemory, type OutputStore, toReplay, envProviders, type KpHandlers, listModels, type Proposal, PROVIDER_PRESETS, ProviderConfig, runAssistant, runKpTurn, suggestActions, type SuggestInput, testModel, TEXT_ONLY, type TurnRecord } from '@trpg/agents'
import { advanceClock, canTalkOn, type ContextInfo, checkSheet, type GameEvent, type GameState, gotoPage, hasThreads, initialState, npcLabel, talkPages, threadKey, worldOf, migrateState, noticesFor, participants, peopleOn, performAction, threadTurns, witnessedElsewhere, memoryLine, type NpcMemory, HERE, playerView, Rejected, runTriggers, sceneOf, screenOf, scriptIssues, triggerDue, turnPage } from '@trpg/runtime'
import { Change, ChangeError, diffDocs, KIND_LABEL, staleFor, INVESTIGATOR_TEMPLATES, isTemplateId, parseModule, references, validate, type WorldDoc } from '@trpg/schema'
import { NO_RULESET, roommateHistory, RULESETS, STARTERS } from '@trpg/schema/seed'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { createUIMessageStream, createUIMessageStreamResponse } from 'ai'
import { Hono } from 'hono'
import { z } from 'zod'

import { type AttachmentInfo, Conflict, type Db, driftLabel, ImportError, NotFound, type SaveMode, threadTitle } from './db'
import { attachmentSource, inlineAttachments } from './attach'
import { cutout, CUTOUT_PROMPT } from './cutout'
import { extractLayer, type PctBox, planCrop, stitchLayer } from './layer'
import { composeLayer, viewImage } from './imgview'
import { joinShots, previewPage, type PreviewDeps, renderPage, shotReport } from './preview'
import { createPlaytest } from './playtest'
import { ExtractError, extract, MAX_UPLOAD } from './extract'
import { eventParts, legacyParts, type Part, type PlayMessage, replaceText, timelineParts } from './parts'

type KpFactory = (get: () => GameState, player: string | null) => ChatModel

/** 校验 + 规则包脚本的检查（语法错误、和引擎命令重名）：保存时就让作者看到，不等到试玩时才出错 */
const issuesOf = (doc: WorldDoc) => [...validate(doc), ...scriptIssues(doc).map((x) => ({ level: x.level, ref: { kind: 'scripts' as const, id: x.id }, message: x.message }))]

export interface AppOptions {
  db: Db
  /**
   * 测试和 e2e 注入的模型，替代设置里选的服务商。产品启动（server/main.ts）不传：
   * 没有配置模型时，KP 和 Agent 都是「未连接」，相关按钮置灰，接口返回 503。
   */
  kpModel?: ChatModel | ((doc: WorldDoc) => KpFactory)
  /** 不自动建试题作品（老测试按作品列表的第一个取演示模组） */
  noRoommate?: boolean
  /** 测试注入的图像模型 */
  imageModel?: ImageModel
  assistantModel?: ChatModel | ((doc: () => WorldDoc) => ChatModel)
  suggest?: (i: SuggestInput) => Promise<string[]>
}

class ModelError extends Error {}
/** 这个角色还没有选模型 */
class NoModel extends Error {}
const modelFailure = (ref: string, e: unknown) => {
  const msg = e instanceof Error ? e.message : String(e)
  return `模型调用失败（${ref}）：${msg.slice(0, 300)}。可以在右上角的模型设置里换一个模型，或点「测试」检查 key 和地址。`
}
type Role = 'kp' | 'assistant' | 'image'
const ROLE_LABEL: Record<Role, string> = { kp: '主持人', assistant: 'Agent', image: '图像' }

export function createApp(opts: AppOptions) {
  const { db } = opts
  const app = new Hono()

  app.onError((err, c) => {
    if (err instanceof NotFound) return c.json({ error: err.message }, 404)
    if (err instanceof ExtractError) return c.json({ error: err.message }, 422)
    if (err instanceof ImportError) return c.json({ error: err.message, issues: err.issues }, 422)
    if (err instanceof Conflict) return c.json({ error: err.message, detail: err.detail }, 409)
    if (err instanceof ModelError) return c.json({ error: err.message }, 502)
    if (err instanceof NoModel) return c.json({ error: err.message, code: 'no-model' }, 503)
    if (err instanceof ChangeError || err instanceof z.ZodError) return c.json({ error: err.message }, 400)
    console.error(err)
    return c.json({ error: err instanceof Error ? err.message : String(err) }, 500)
  })

  const api = new Hono()
  // ---------- 模型与服务商 ----------
  const stored = () => db.getSetting<ProviderConfig[]>('providers', [])
  const allProviders = (): ProviderConfig[] => [...envProviders(), ...stored()]
  const defaultRef = () => {
    const env = envProviders()
    if (env.some((p) => p.id === 'env-anthropic')) return `env-anthropic:${process.env.TRPG_MODEL ?? 'claude-opus-5-5'}`
    return env[0]?.models[0] ? `${env[0].id}:${env[0].models[0]}` : null
  }
  /** 每个角色选的模型（「服务商 id:模型 id」）；null = 未连接 */
  const roles = (): Record<Role, string | null> => {
    const r = db.getSetting<Partial<Record<Role, string | null>>>('roles', {})
    // 旧数据库里可能存着已经去掉的 'mock'：当作没选
    const pick = (x: string | null | undefined) => (x === 'mock' ? null : x === undefined ? defaultRef() : x)
    // 图像模型没有默认值：生图要花钱，作者自己选
    return { kp: pick(r.kp), assistant: pick(r.assistant), image: r.image ?? null }
  }
  const injected = (role: Role) => (role === 'kp' ? opts.kpModel : role === 'assistant' ? opts.assistantModel : opts.imageModel)
  const injectedName = (role: Role) => {
    const m = injected(role)
    return m ? (typeof m === 'function' ? `test:脚本 ${ROLE_LABEL[role]}` : m.name) : null
  }
  /** 界面上显示的当前模型；null = 未连接 */
  const shownRoles = (): Record<Role, string | null> => ({ kp: injectedName('kp') ?? roles().kp, assistant: injectedName('assistant') ?? roles().assistant, image: injectedName('image') ?? roles().image })
  const NO_MODEL: Record<Role, string> = {
    kp: '未连接模型：试玩需要一个主持人模型，请在右上角的模型设置里选择。',
    assistant: '未连接模型：Agent 需要一个模型，请在右上角的模型设置里选择。',
    image: '未连接图像模型：生图需要一个图像模型，请在右上角的模型设置里选择。',
  }
  /** 图像模型：测试注入的，或设置里选的；没选是 null */
  const imageModel = (): ImageModel | null => {
    if (opts.imageModel) return opts.imageModel
    const ref = roles().image
    return ref ? imageModelFor(ref, allProviders(), envKeyOf) : null
  }
  /** 页面预览截图：素材从数据库读，库从依赖里读 */
  const previewDeps: PreviewDeps = {
    blob: (hash) => db.blob(hash),
    vendor: (name) => (VENDOR[name] ? new Uint8Array(readFileSync(VENDOR[name])) : null),
  }
  /** 给 Agent 的生图工具：生成 → 存 blob → 返回 hash（没配图像模型时 Agent 没有这个工具） */
  const imageTools = (): ImageTools | undefined => {
    const m = imageModel()
    if (!m) return undefined
    return {
      generate: async (prompt, aspect, signal, o) => {
        const img = await m.generate(o?.cutout ? `${prompt}\n${CUTOUT_PROMPT}` : prompt, { aspect, signal }).catch((e: unknown) => {
          throw new Error(`生图失败（${m.name}）：${e instanceof Error ? e.message.slice(0, 300) : String(e)}`)
        })
        if (o?.cutout) {
          // 抠成透明底：背景几乎没抠掉说明模型没画纯色背景，照实告诉 Agent
          const c = await cutout(img.data)
          if (c.removed < 5) throw new Error(`抠图失败：背景不是纯色（只抠掉了 ${c.removed}%），换个说法重新生成`)
          return { hash: db.putBlob(c.png, 'image/png'), mime: 'image/png', width: c.width, height: c.height }
        }
        return { hash: db.putBlob(img.data, img.mime), mime: img.mime, ...(imageSize(img.data) ?? {}) }
      },
      read: (hash) => {
        const b = db.blob(hash)
        return b ? { mediaType: b.mime, data: b.data } : null
      },
      view: async (hash, o) => {
        const b = db.blob(hash)
        if (!b) return null
        const v = await viewImage(b.data, o)
        return { mediaType: 'image/png', data: v.png, note: v.note }
      },
      compose: async (baseHash, layerHash, pos) => {
        const b = db.blob(baseHash)
        const l = db.blob(layerHash)
        if (!b || !l) return null
        const c = await composeLayer(b.data, l.data, pos)
        return { full: { mediaType: 'image/png', data: c.full }, zoom: { mediaType: 'image/png', data: c.zoom }, box: c.box }
      },
      ...(m.edit
        ? {
            // 改图 → 抠图层。模型偶尔会把别处也重画：改动区域以外变化太多就重来，最多三次
            layer: async (baseHash: string, what: string, signal?: AbortSignal, box?: PctBox) => {
              const b = db.blob(baseHash)
              if (!b) throw new Error('原图不见了')
              if (box) {
                // 裁一块改、再缝回去（ComfyUI 的 Inpaint Crop & Stitch）：box 以外一个像素都不变
                const plan = await planCrop(b.data, box)
                let last = ''
                for (let tries = 1; tries <= 3; tries++) {
                  try {
                    const img = await m.edit!({ data: plan.crop, mime: 'image/png' }, cropEditPrompt(what), { aspect: plan.aspect, signal, refs: [{ data: plan.marked, mime: 'image/png' }] })
                    const l = await stitchLayer(b.data, img.data, plan)
                    // 红框外也大改了（换了构图、视角）：缝回去会接不上
                    if (l.drift > 22) {
                      last = `模型把红框外也重画了（外圈平均差 ${l.drift}）`
                      continue
                    }
                    if (l.change < 3) {
                      last = '红框里几乎没有变化：模型没有按要求改'
                      continue
                    }
                    return { hash: db.putBlob(l.png, 'image/png'), mime: 'image/png', width: l.width, height: l.height, left: l.left, top: l.top, width_pct: l.widthPct, area: l.area, outside: 0, drift: l.drift, tries }
                  } catch (e) {
                    if (signal?.aborted) throw e
                    last = e instanceof Error ? e.message.slice(0, 300) : String(e)
                  }
                }
                throw new Error(`生成图层失败（${m.name}）：${last}`)
              }
              const size = imageSize(b.data)
              const ratio = size ? size.width / size.height : 9 / 16
              const aspect = (['9:16', '3:4', '1:1', '4:3', '16:9'] as const).reduce((best, a) => {
                const [x, y] = a.split(':').map(Number)
                const [bx, by] = best.split(':').map(Number)
                return Math.abs(x / y - ratio) < Math.abs(bx / by - ratio) ? a : best
              }, '9:16' as const as '9:16' | '3:4' | '1:1' | '4:3' | '16:9')
              let last = ''
              for (let tries = 1; tries <= 3; tries++) {
                try {
                  const img = await m.edit!({ data: b.data, mime: b.mime }, editPrompt(what), { aspect, signal })
                  const l = await extractLayer(b.data, img.data)
                  // 别处零星的重绘已经不进图层；整张图都变了（构图换了）或者改动散得到处都是，就重来
                  if (l.outside > 20) {
                    last = `模型把整张图重画了（图层以外 ${l.outside}% 的像素变了）`
                    continue
                  }
                  if (l.area > 60) {
                    last = `改动散得太开（图层占了原图 ${l.area}% 的面积），不像只改了一处`
                    continue
                  }
                  return { hash: db.putBlob(l.png, 'image/png'), mime: 'image/png', width: l.width, height: l.height, left: l.left, top: l.top, width_pct: l.widthPct, area: l.area, outside: l.outside, tries }
                } catch (e) {
                  if (signal?.aborted) throw e
                  last = e instanceof Error ? e.message.slice(0, 300) : String(e)
                }
              }
              throw new Error(`生成图层失败（${m.name}）：${last}`)
            },
          }
        : {}),
    }
  }
  /** 当前角色用哪个模型（设置里选的）；没选就抛 NoModel */
  const resolve = (role: Role): { ref: string; model: ChatModel } => {
    const ref = roles()[role]
    if (!ref) throw new NoModel(NO_MODEL[role])
    return { ref, model: chatModelFor(ref, allProviders()) }
  }
  const publicProvider = (p: ProviderConfig & { source?: string }) => {
    const { apiKey, ...rest } = p
    return { ...rest, source: p.source ?? 'stored', hasKey: p.source === 'env' || !!apiKey, keyPreview: apiKey ? `${apiKey.slice(0, 3)}…${apiKey.slice(-4)}` : null }
  }

  api.get('/meta', (c) => {
    const r = shownRoles()
    return c.json({ roles: r, connected: { kp: !!r.kp, assistant: !!r.assistant, image: !!r.image } })
  })
  api.get('/settings', (c) =>
    c.json({ roles: roles(), providers: allProviders().map(publicProvider), presets: PROVIDER_PRESETS, roleLabels: ROLE_LABEL }),
  )
  api.put('/settings/roles', async (c) => {
    // null = 取消选择（回到未连接）
    const body = z.object({ kp: z.string().min(1).nullable().optional(), assistant: z.string().min(1).nullable().optional(), image: z.string().min(1).nullable().optional() }).parse(await c.req.json())
    for (const [role, ref] of Object.entries(body))
      if (ref)
        try {
          if (role === 'image') imageModelFor(ref, allProviders(), envKeyOf)
          else chatModelFor(ref, allProviders())
        } catch (e) {
          throw new Conflict(e instanceof Error ? e.message : String(e))
        }
    db.setSetting('roles', { ...db.getSetting('roles', {}), ...body })
    return c.json({ roles: roles() })
  })
  api.put('/settings/providers/:id', async (c) => {
    const id = c.req.param('id')
    if (id.startsWith('env-')) throw new Conflict('环境变量里的服务商只能通过环境变量修改')
    const body = (await c.req.json()) as Record<string, unknown>
    const prev = stored().find((p) => p.id === id)
    // 不传 apiKey 表示保留原来的 key（前端拿不到明文）
    const next = ProviderConfig.parse({ ...body, id, apiKey: body.apiKey === undefined ? prev?.apiKey : body.apiKey || undefined })
    db.setSetting('providers', [...stored().filter((p) => p.id !== id), next])
    return c.json(publicProvider(next))
  })
  api.delete('/settings/providers/:id', (c) => {
    const id = c.req.param('id')
    db.setSetting('providers', stored().filter((p) => p.id !== id))
    // 正在用这个服务商的角色退回默认
    const r = db.getSetting<Partial<Record<Role, string>>>('roles', {})
    db.setSetting('roles', Object.fromEntries(Object.entries(r).filter(([, ref]) => !ref?.startsWith(`${id}:`))))
    return c.json({ ok: true })
  })
  api.get('/settings/providers/:id/models', async (c) => {
    const p = allProviders().find((x) => x.id === c.req.param('id'))
    if (!p) throw new NotFound('服务商不存在')
    return c.json(await listModels(p))
  })
  api.post('/settings/test', async (c) => {
    const body = z.object({ ref: z.string() }).parse(await c.req.json())
    return c.json(await testModel(body.ref, allProviders()))
  })

  // ---------- 作品 ----------
  /** 从示例模组新建：先把模组带的图片（封面等）放进图片库，素材按 hash 找得到 */
  const createStarter = (id: 'demo' | 'roommate' | 'survival', message?: string) => {
    const st = STARTERS[id]
    for (const [name, img] of Object.entries(st.images())) db.putBlob(img, mimeOf(name))
    return db.createWork(st.doc(), message ?? `从${st.label}创建`, st.files())
  }
  /** 剧本列表：带上主线最新版的封面、副标题、前情，给卡片用 */
  api.get('/works', (c) =>
    c.json(
      db.listWorks().map((w) => {
        const { meta: m, assets } = db.versionDoc(w.id, w.head)
        const cover = m.cover ? assets.find((a) => a.id === m.cover) : undefined
        return { ...w, subtitle: m.subtitle, premise: m.premise.slice(0, 240), cover: cover ? `/api/blobs/${cover.hash}` : null, resume: db.lastPlay(w.id) }
      }),
    ),
  )
  api.get('/rulesets', (c) => c.json(RULESETS.map(({ id, label, blurb }) => ({ id, label, blurb }))))
  // 新建作品：从示例模组或空白作品开始。「用一句话让 AI 起草」= 空白作品 + 一个会话，前端把设想发给创作助手（走同一条提案 → 草稿 → 合并的路）
  api.post('/works', async (c) => {
    const body = z.object({ starter: z.enum(['demo', 'blank', 'roommate', 'survival']).default('demo'), title: z.string().trim().max(40).optional(), ruleset: z.string().optional() }).parse(await c.req.json().catch(() => ({})))
    const st = STARTERS[body.starter]
    const title = body.title || undefined
    if (body.starter === 'blank') return c.json({ id: db.createWork(STARTERS.blank.doc(title, body.ruleset), '新建空白作品', STARTERS.blank.files(title, body.ruleset)) })
    return c.json({ id: createStarter(body.starter) })
  })
  /**
   * 从输入框起草：一句设想和 / 或几份设定集（multipart：idea、title、file 可多个）。
   * 先把所有文件读完，有读不了的就整个拒绝（422，指明哪个文件），不留下半成品剧本；
   * 都读好了才建空白剧本，附件挂到它的工作区上。起草本身由编辑器里的 Agent 发起，照常走提案、审阅、保存。
   */
  api.post('/works/draft', async (c) => {
    const form = await c.req.parseBody({ all: true })
    const files = ([] as unknown[]).concat(form.file ?? []).filter((f): f is File => f instanceof File)
    const idea = typeof form.idea === 'string' ? form.idea.trim() : ''
    const title = typeof form.title === 'string' ? form.title.trim().slice(0, 40) : ''
    if (!idea && !files.length) throw new Conflict('写一句设想，或者附上设定集')
    if (files.length > 10) throw new Conflict('一次最多 10 个文件')
    resolveAssistantOrThrow()
    const read = []
    for (const file of files) {
      try {
        if (file.size > MAX_UPLOAD) throw new ExtractError(`文件太大（${(file.size / 1048576).toFixed(1)} MB），上限 20 MB`)
        read.push({ file, r: await extract(file.name, file.type, new Uint8Array(await file.arrayBuffer())) })
      } catch (e) {
        if (e instanceof ExtractError) return c.json({ error: `《${file.name}》${e.message}`, file: file.name }, 422)
        throw e
      }
    }
    // 不带规则包：要不要套 CoC 之类的规则由 Agent 按设想决定
    const id = db.createWork(STARTERS.blank.doc(title || 'AI 起草中', NO_RULESET), '新建空白作品（AI 起草）', STARTERS.blank.files(title || 'AI 起草中', NO_RULESET))
    const sid = db.workspace(id)
    const attachments = read.map(({ file, r }) => db.addAttachment(sid, { name: file.name, kind: r.kind, size: file.size, text: r.text, truncated: r.truncated, pages: r.pages, mediaType: r.mediaType, data: r.data }))
    return c.json({ id, sid, attachments })
  })
  if (!db.listWorks().length) createStarter('demo')
  // 试题作品：没有就建一份初始版（私信页、阿柚、开场、世界书）
  if (!opts.noRoommate && !db.listWorks().some((w: { title: string }) => w.title === STARTERS.roommate.doc().meta.title)) {
    // 有导出的版本链就整条导入（每一版都能玩），否则只建初始版
    const h = roommateHistory()
    if (h?.versions.length) {
      for (const [name, img] of Object.entries(h.images)) db.putBlob(img, mimeOf(name))
      const first = parseModule(h.versions[0].files)
      if (!first.doc) throw new Error('试题作品版本链 v1 解析失败')
      const id = db.createWork(first.doc, h.versions[0].message, h.versions[0].files)
      h.versions.slice(1).forEach((v, i) => db.importVersion(id, i + 1, v.files, v.message))
    } else createStarter('roommate', '初始版：私信、阿柚、开场、世界书')
  }
  // 生存小样：同样没有就建一份
  if (!opts.noRoommate && !db.listWorks().some((w: { title: string }) => w.title === STARTERS.survival.doc().meta.title)) createStarter('survival')

  // ---------- 导入导出：文件夹（JSON：路径 → 文本）或 zip ----------
  const readUpload = async (c: { req: { header(n: string): string | undefined; arrayBuffer(): Promise<ArrayBuffer>; json(): Promise<unknown> } }) => {
    const type = c.req.header('content-type') ?? ''
    if (type.includes('zip') || type.includes('octet-stream')) {
      const buf = new Uint8Array(await c.req.arrayBuffer())
      const tree = cleanTree(zipToTree(buf))
      ingestAssets(tree, zipBinaries(buf))
      return tree
    }
    const body = z.object({ files: z.record(z.string(), z.string()), binaries: z.record(z.string(), z.string()).optional() }).parse(await c.req.json())
    const tree = cleanTree(body.files)
    ingestAssets(tree, Object.fromEntries(Object.entries(body.binaries ?? {}).map(([p, b64]) => [p, new Uint8Array(Buffer.from(b64, 'base64'))])))
    return tree
  }
  /** 导入时：素材图片按内容存进 blobs；作品里记的 hash 必须有对应的图片 */
  const ingestAssets = (tree: Record<string, string>, bins: Record<string, Uint8Array>) => {
    const byName = new Map<string, string>()
    for (const [p, data] of Object.entries(bins)) byName.set(p.split('/').pop()!, db.putBlob(data, mimeOf(p)))
    const r = parseModule(tree)
    const missing = (r.doc?.assets ?? []).filter((a) => !db.blob(a.hash))
    for (const a of missing) {
      const h = byName.get(a.file)
      if (!h) throw new ImportError([{ level: 'error', path: r.sources[`assets/${a.id}`] ?? `assets/${a.id}.md`, message: `素材「${a.name}」的图片文件 ${a.file} 不在压缩包里` }])
      if (h !== a.hash) throw new ImportError([{ level: 'error', path: r.sources[`assets/${a.id}`] ?? `assets/${a.id}.md`, message: `素材「${a.name}」的 hash 和图片 ${a.file} 对不上（图片被换过？把 hash 改成 ${h}）` }])
    }
  }
  api.post('/works/import', async (c) => c.json(db.importWork(await readUpload(c), '导入文件夹')))
  api.post('/works/:id/import', async (c) => {
    const base = Number(c.req.query('base'))
    if (!Number.isInteger(base)) throw new Conflict('缺少 base（当前主线版本号）')
    return c.json(db.importVersion(c.req.param('id'), base, await readUpload(c)))
  })
  api.get('/works/:id/files', (c) => {
    const w = db.work(c.req.param('id'))
    const v = c.req.query('version') ? Number(c.req.query('version')) : w.head
    return c.json({ version: v, files: db.versionFiles(w.id, v) })
  })
  api.get('/works/:id/export.zip', (c) => {
    const w = db.work(c.req.param('id'))
    const v = c.req.query('version') ? Number(c.req.query('version')) : w.head
    const files = db.versionFiles(w.id, v)
    const bins: Record<string, Uint8Array> = {}
    for (const a of db.versionDoc(w.id, v).assets) {
      const b = db.blob(a.hash)
      if (b) bins[`assets/${a.file}`] = b.data
    }
    const zip = zipSync({ ...Object.fromEntries(Object.entries(files).map(([p, t]) => [p, strToU8(t)])), ...bins })
    const name = encodeURIComponent(`${w.title}-v${v}.zip`)
    return c.body(zip, 200, { 'content-type': 'application/zip', 'content-disposition': `attachment; filename*=UTF-8''${name}` })
  })

  api.get('/works/:id', (c) => {
    const w = db.work(c.req.param('id'))
    const sessions = db.sessions(w.id).map(({ draft: _d, ...s }) => ({ ...s, behind: w.head - s.base_version }))
    return c.json({ work: w, versions: db.versions(w.id), sessions, saves: db.saves(w.id) })
  })
  api.get('/works/:id/versions/:v', (c) => {
    const doc = db.versionDoc(c.req.param('id'), Number(c.req.param('v')))
    return c.json({ doc, issues: issuesOf(doc) })
  })
  api.get('/works/:id/diff', (c) => {
    const id = c.req.param('id')
    return c.json(diffDocs(db.versionDoc(id, Number(c.req.query('from'))), db.versionDoc(id, Number(c.req.query('to')))))
  })
  api.post('/works/:id/edit', async (c) => {
    const body = z.object({ base: z.number().int(), changes: z.array(Change).min(1), message: z.string().default('手动编辑') }).parse(await c.req.json())
    return c.json({ version: db.editMain(c.req.param('id'), body.base, body.changes, body.message) })
  })
  api.post('/works/:id/restore', async (c) => {
    const body = z.object({ version: z.number().int() }).parse(await c.req.json())
    return c.json({ version: db.restore(c.req.param('id'), body.version) })
  })
  api.get('/works/:id/references/:eid', (c) => c.json(references(db.versionDoc(c.req.param('id'), db.work(c.req.param('id')).head), c.req.param('eid'))))

  // ---------- 会话 ----------
  /**
   * thread：只带这段对话的消息。undefined = 全部消息（脚本、测试用）；null = 新对话（空）。
   * 编辑器的所有写接口都带 ?thread=，返回的 payload 才不会把别的对话的消息混进来。
   */
  const sessionPayload = (sid: string, thread?: string | null) => {
    const s = db.session(sid)
    const w = db.work(s.work_id)
    const doc = db.sessionDoc(s)
    const { draft: _d, ...meta } = s
    return {
      session: { ...meta, behind: w.head - s.base_version, dirty: !!s.draft && diffDocs(db.versionDoc(s.work_id, s.base_version), doc).length > 0 },
      doc,
      issues: issuesOf(doc),
      draftDiff: diffDocs(db.versionDoc(s.work_id, s.base_version), doc),
      messages: db.messages(sid, thread),
      // 待审的提案附上「提出之后草稿被动过的地方」：界面提前标出「已过期」
      changesets: db.changesets(sid).map((cs) => (cs.status === 'pending' && cs.base ? { ...cs, drift: staleFor(doc, cs.base, cs.changes).map((d) => ({ ...d, label: driftLabel(d) })) } : cs)),
      thread: thread ? db.thread(thread) : null,
    }
  }
  const threadQ = (c: { req: { query: (k: string) => string | undefined } }) => {
    const t = c.req.query('thread')
    return t === undefined ? undefined : t === '' || t === 'new' ? null : t
  }
  api.post('/works/:id/sessions', async (c) => {
    const body = z.object({ title: z.string().min(1).default('新会话') }).parse(await c.req.json().catch(() => ({})))
    return c.json({ id: db.createSession(c.req.param('id'), body.title) })
  })
  api.get('/sessions/:sid', (c) => c.json(sessionPayload(c.req.param('sid'), threadQ(c))))
  api.post('/sessions/:sid/edit', async (c) => {
    const body = z.object({ changes: z.array(Change).min(1) }).parse(await c.req.json())
    db.editDraft(c.req.param('sid'), body.changes)
    return c.json(sessionPayload(c.req.param('sid'), threadQ(c)))
  })
  // ---------- 素材：作者在编辑器里上传或生成的图片，直接进草稿（和手改一样） ----------
  const assetEntity = (doc: WorldDoc, want: { id?: string; name: string; hash: string; mime: string; width?: number; height?: number; prompt?: string; alt?: string }) => {
    const old = want.id ? doc.assets.find((a) => a.id === want.id) : undefined
    let id = want.id ?? 'asset'
    if (!old) for (let n = 1; JSON.stringify(doc).includes(`"${id}"`); n++) id = `${want.id ?? 'asset'}-${n}`
    const ext = want.mime.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'
    return { ...(old ?? {}), id, name: want.name, file: `${id}.${ext}`, mime: want.mime, hash: want.hash, width: want.width, height: want.height, prompt: want.prompt ?? old?.prompt, alt: want.alt ?? old?.alt }
  }
  api.post('/sessions/:sid/assets/upload', async (c) => {
    const sid = c.req.param('sid')
    const form = await c.req.parseBody()
    const file = form.file
    if (!(file instanceof File)) throw new Conflict('没有收到文件')
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) throw new Conflict('只能上传 PNG、JPEG、WebP、GIF 图片')
    if (file.size > MAX_UPLOAD) throw new Conflict('图片太大，上限 20 MB')
    const data = new Uint8Array(await file.arrayBuffer())
    const doc = db.sessionDoc(db.session(sid))
    const entity = assetEntity(doc, { id: typeof form.id === 'string' && form.id ? form.id : undefined, name: typeof form.name === 'string' && form.name ? form.name : file.name.replace(/\.[a-z]+$/i, ''), hash: db.putBlob(data, file.type), mime: file.type, ...(imageSize(data) ?? {}) })
    db.editDraft(sid, [{ op: 'upsert', kind: 'assets', entity }])
    return c.json({ id: entity.id, ...sessionPayload(sid, threadQ(c)) })
  })
  api.post('/sessions/:sid/assets/generate', async (c) => {
    const sid = c.req.param('sid')
    const body = z.object({ id: z.string().optional(), name: z.string().min(1), prompt: z.string().min(4), aspect: z.enum(['9:16', '16:9', '1:1', '3:4', '4:3']).default('9:16'), alt: z.string().optional() }).parse(await c.req.json())
    const tools = imageTools()
    if (!tools) throw new NoModel(NO_MODEL.image)
    const img = await tools.generate(body.prompt, body.aspect, c.req.raw.signal)
    const entity = assetEntity(db.sessionDoc(db.session(sid)), { ...body, ...img })
    db.editDraft(sid, [{ op: 'upsert', kind: 'assets', entity }])
    return c.json({ id: entity.id, ...sessionPayload(sid, threadQ(c)) })
  })
  /** 从一张素材生成图层（编辑器素材面板的按钮）：结果直接进草稿 */
  api.post('/sessions/:sid/assets/layer', async (c) => {
    const sid = c.req.param('sid')
    const body = z.object({ id: z.string().optional(), name: z.string().min(1), base: z.string(), what: z.string().min(4) }).parse(await c.req.json())
    const tools = imageTools()
    if (!tools) throw new NoModel(NO_MODEL.image)
    if (!tools.layer) throw new Conflict('当前的图像模型不能在原图上改图，换一个支持看图改图的模型（例如 Gemini 图像模型）')
    const doc = db.sessionDoc(db.session(sid))
    const b = doc.assets.find((x) => x.id === body.base)
    if (!b) throw new Conflict(`没有素材「${body.base}」`)
    const r = await tools.layer(b.hash, body.what, c.req.raw.signal)
    const entity = { ...assetEntity(doc, { id: body.id, name: body.name, hash: r.hash, mime: r.mime, width: r.width, height: r.height, prompt: body.what, alt: `叠在「${b.name}」上的图层：${body.what}` }), layer: { of: b.id, left: r.left, top: r.top, width: r.width_pct } }
    db.editDraft(sid, [{ op: 'upsert', kind: 'assets', entity }])
    return c.json({ id: entity.id, ...sessionPayload(sid, threadQ(c)) })
  })
  // ---------- 附件：图片、PDF 留原件，文字类提取成纯文本 ----------
  api.post('/sessions/:sid/attachments', async (c) => {
    const sid = c.req.param('sid')
    db.session(sid)
    const form = await c.req.parseBody()
    const file = form.file
    if (!(file instanceof File)) throw new Conflict('没有收到文件')
    if (file.size > MAX_UPLOAD) throw new ExtractError(`文件太大（${(file.size / 1048576).toFixed(1)} MB），上限 20 MB`)
    const r = await extract(file.name, file.type, new Uint8Array(await file.arrayBuffer()))
    return c.json(db.addAttachment(sid, { name: file.name, kind: r.kind, size: file.size, text: r.text, truncated: r.truncated, pages: r.pages, mediaType: r.mediaType, data: r.data }))
  })
  /** 原件（界面上显示图片缩略图、打开 PDF） */
  api.get('/attachments/:id/raw', (c) => {
    const r = db.attachmentData(c.req.param('id'))
    if (!r.data) throw new NotFound('这个附件没有原件')
    return c.body(new Uint8Array(r.data), 200, { 'content-type': r.media_type, 'cache-control': 'private, max-age=31536000, immutable', 'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(r.name)}` })
  })

  // ---------- 对话（同一个草稿里的多段 Agent 对话） ----------
  api.get('/sessions/:sid/threads', (c) => c.json(db.threads(c.req.param('sid'))))
  api.patch('/threads/:tid', async (c) => {
    const body = z.object({ title: z.string().trim().min(1).max(60) }).parse(await c.req.json())
    db.thread(c.req.param('tid'))
    db.renameThread(c.req.param('tid'), body.title)
    return c.json({ ok: true })
  })
  api.delete('/threads/:tid', (c) => {
    const tid = c.req.param('tid')
    if (agentRuns.has(tid)) throw new Conflict('这段对话里 Agent 还在处理，先停止')
    db.deleteThread(tid)
    return c.json({ ok: true })
  })
  api.post('/threads/:tid/stop', (c) => {
    agentRuns.get(c.req.param('tid'))?.abort()
    return c.json({ ok: true })
  })

  /** 同一段对话同一时间只跑一轮助手（key = 对话 id）；停止接口用它中断 */
  const agentRuns = new Map<string, AbortController>()
  /** Agent 用哪个模型：测试注入的，或设置里选的；没选就抛 NoModel（503） */
  const resolveAssistantOrThrow = (doc: () => WorldDoc = () => { throw new Error('no doc') }): { ref: string; model: ChatModel } => {
    const inj = opts.assistantModel
    if (inj) return typeof inj === 'function' ? { ref: 'test:assistant', model: inj(doc) } : { ref: inj.name, model: inj }
    try {
      return resolve('assistant')
    } catch (e) {
      if (e instanceof NoModel) throw e
      throw new ModelError(modelFailure(roles().assistant ?? '?', e))
    }
  }
  /** thread 不传：新开一段对话，标题取这条消息 */
  const ChatBody = z.object({ text: z.string().min(1), context: z.string().optional(), thread: z.string().optional(), attachments: z.array(z.string()).max(10).default([]), auto: z.boolean().default(false) })
  /** 这轮用哪段对话：给了就校验归属；没给就新建 */
  const threadFor = (sid: string, body: z.infer<typeof ChatBody>) => {
    if (body.thread) {
      const t = db.thread(body.thread)
      if (t.session_id !== sid) throw new Conflict('这段对话不属于这个剧本')
      return t.id
    }
    return db.createThread(sid, threadTitle(body.text))
  }
  /**
   * 跑一轮创作助手。用户消息先入库；无论成功、失败还是被停止，都写一条助手消息，保持「用户 → 助手」交替。
   * on：流式回调（文字片段、工具开始/结束）
   */
  /** 这段对话给模型拼历史用的行：消息 + 每轮的工具记录 */
  const threadRows = (sid: string, tid: string) => {
    const traces = new Map(db.traces(tid).map((t) => [t.id, t.trace as AgentMessage[] | null]))
    return db.messages(sid, tid).map((m) => ({ ...m, trace: traces.get(m.id) ?? null }))
  }
  const outputStore = (sid: string): OutputStore => ({ save: (name, content) => db.saveOutput(sid, name, content), read: (id) => db.readOutput(sid, id) })
  /**
   * 压缩一段对话：把上一次压缩之后的消息（含工具调用）交给模型写交接摘要，记成一条 compact 消息。
   * 之后给模型的历史 = 作者的原话 + 摘要 + 压缩之后的消息；完整记录还在数据库里，界面照常显示。
   */
  async function compactThread(sid: string, tid: string, model: ChatModel, signal?: AbortSignal) {
    const rows = threadRows(sid, tid)
    const cut = rows.findLastIndex((r) => r.role === 'compact')
    const messages = await assistantHistory(rows.slice(cut + 1), async (r) => ({ text: r.content }))
    if (!messages.length) throw new Conflict('上次压缩之后还没有新的对话')
    const cs = db.changesets(sid)
    const status: Record<string, string> = { pending: '待审阅', accepted: '已接受', partial: '部分接受', rejected: '已否决' }
    const notes = cs.length ? `这些提案现在的状态（以这里为准）：\n${cs.map((c) => `- ${c.id}「${c.summary}」：${status[c.status] ?? c.status}`).join('\n')}` : undefined
    const summary = await compactAssistant(model, { messages, previous: cut >= 0 ? rows[cut].content : undefined, notes, signal })
    db.addMessage(sid, 'compact', summary, [], null, tid)
  }
  /**
   * 跑一轮创作助手。用户消息先入库；无论成功、失败还是被停止，都写一条助手消息，保持「用户 → 助手」交替。
   * on：流式回调（文字片段、工具开始/结束）；onCompact：开始自动压缩时通知界面
   */
  async function assistantTurn(sid: string, tid: string, body: z.infer<typeof ChatBody>, on: AgentHandlers = {}, signal?: AbortSignal, onCompact?: () => void) {
    const s = db.session(sid)
    if (s.status !== 'open') throw new Conflict('会话已关闭')
    if (agentRuns.has(tid)) throw new Conflict('Agent 还在处理上一条消息')
    const assistant = resolveAssistantOrThrow(() => db.sessionDoc(db.session(sid)))
    const ac = new AbortController()
    agentRuns.set(tid, ac)
    const sig = signal ? AbortSignal.any([ac.signal, signal]) : ac.signal
    try {
      const userText = body.context ? `【${body.context}】\n\n${body.text}` : body.text
      for (const id of body.attachments) if (db.attachmentText(id).session_id !== sid) throw new Conflict('附件不属于这个剧本')
      const caps = assistant.model.caps ?? TEXT_ONLY
      // 附件：最新一条消息带内容（短文字全文、图片和短 PDF 原件、长的给开头），更早的只带名字和 id，需要时再用工具读
      const build = async (extra: { role: string; content: string }[] = []) => {
        const rows = [...threadRows(sid, tid), ...extra]
        const last = rows.findLastIndex((m) => m.role === 'user')
        return assistantHistory(rows, (r, i) => inlineAttachments(db, r.content, (r as { attachments?: AttachmentInfo[] }).attachments ?? [], i === last, caps))
      }
      // 快满了：先把之前的对话压成交接摘要（这条新消息不压），再开始这一轮。压缩失败就照常跑，不挡住作者
      const prior = threadRows(sid, tid).length > 0
      if (prior && needsCompact(await build([{ role: 'user', content: userText }]), assistant.model)) {
        onCompact?.()
        await compactThread(sid, tid, assistant.model, sig).catch((e: unknown) => console.warn('自动压缩失败：', e instanceof Error ? e.message : e))
      }
      db.addMessage(sid, 'user', userText, [], null, tid, body.attachments)
      const history = await build()
      const files = db.attachments(sid)
      const doc = () => db.sessionDoc(db.session(sid))
      const proposed: string[] = []
      const reads = new Set<string>()
      const store = outputStore(sid)
      let partial = ''
      const handlers: AgentHandlers = {
        ...on,
        step: () => {
          partial = ''
          on.step?.()
        },
        text: (d) => {
          partial += d
          on.text?.(d)
        },
        toolStart: (call) => {
          if (call.name === 'read_entity') reads.add(String((call.input as { id?: unknown })?.id))
          on.toolStart?.(call)
        },
      }
      const trace = await runAssistant({
        model: assistant.model,
        doc,
        history,
        attachments: files.length ? attachmentSource(db, files, caps) : undefined,
        outputs: store,
        rulesets: RULESETS,
        on: handlers,
        signal: sig,
        // 自动模式：提出即接受，写进草稿（仍要作者点「保存」才进正式版本）；接受不了就留着等审阅
        onReject: (p) => {
          proposed.push(db.addChangeset(sid, p.summary, p.changes, [], { error: p.error }))
        },
        images: imageTools(),
        preview: (d, req, signal) => previewPage(d, req, previewDeps, signal),
        playtest: (d, req, signal) => playtest(sid, d, req, signal),
        onPropose: (p: Proposal) => {
          const id = db.addChangeset(sid, p.summary, p.changes, p.diff, { base: p.base })
          proposed.push(id)
          if (!body.auto) return id
          try {
            db.decide(id, p.changes.map((_, i) => i), true)
            return { id, applied: true }
          } catch (e) {
            if (e instanceof Conflict) return id
            throw e
          }
        },
      }).catch((e: unknown) => (sig.aborted ? ({ stopped: true } as const) : ({ failed: modelFailure(assistant.ref, e) } as const)))
      const cs = proposed.length ? proposed.join(',') : null
      // 失败、被停止也记成一条助手消息：用户能在对话里看到原因
      if ('stopped' in trace) db.addMessage(sid, 'assistant', `${partial.trim() ? `${partial.trim()}\n\n` : ''}（已停止）`, [...reads], cs, tid)
      else if ('failed' in trace) db.addMessage(sid, 'assistant', trace.failed, [...reads], cs, tid)
      // 这一轮的工具调用和结果也存下来，下一轮回放（长输出换成指针）
      else {
        // 向作者提问（ask_author）：问题存在消息上，界面显示成问题卡；正文没写就用问题本身（回放给模型时要有一句话）
        const ask = trace.stoppedBy?.name === 'ask_author' ? AskInput.parse(trace.stoppedBy.input) : null
        db.addMessage(sid, 'assistant', trace.finalText.trim() || ask?.question || '（没有回复）', [...reads], cs, tid, [], toReplay(trace.history.slice(history.length), store), ask)
      }
    } finally {
      if (agentRuns.get(tid) === ac) agentRuns.delete(tid)
    }
  }
  /** 手动压缩一段对话 */
  api.post('/threads/:tid/compact', async (c) => {
    const tid = c.req.param('tid')
    const t = db.thread(tid)
    if (agentRuns.has(tid)) throw new Conflict('这段对话里 Agent 还在处理，先停止')
    const assistant = resolveAssistantOrThrow(() => db.sessionDoc(db.session(t.session_id)))
    const ac = new AbortController()
    agentRuns.set(tid, ac)
    try {
      await compactThread(t.session_id, tid, assistant.model, ac.signal).catch((e: unknown) => {
        if (e instanceof Conflict) throw e
        throw new ModelError(modelFailure(assistant.ref, e))
      })
    } finally {
      agentRuns.delete(tid)
    }
    return c.json(sessionPayload(t.session_id, tid))
  })
  /** 不流式（脚本和测试用） */
  api.post('/sessions/:sid/chat', async (c) => {
    const sid = c.req.param('sid')
    const body = ChatBody.parse(await c.req.json())
    // 先确认模型可用，免得没连接时白建一段空对话
    resolveAssistantOrThrow()
    for (const id of body.attachments) if (db.attachmentText(id).session_id !== sid) throw new Conflict('附件不属于这个剧本')
    const tid = threadFor(sid, body)
    await assistantTurn(sid, tid, body)
    return c.json(sessionPayload(sid, threadQ(c) === undefined && !body.thread ? undefined : tid))
  })
  /**
   * 流式：每行一个 JSON 事件（NDJSON）。
   * {type:'text',delta} | {type:'step'} | {type:'tool',phase:'start'|'end',id,name,input,isError?,result?} | {type:'done',payload} | {type:'error',message,payload?}
   */
  api.post('/sessions/:sid/chat/stream', async (c) => {
    const sid = c.req.param('sid')
    const body = ChatBody.parse(await c.req.json())
    const s = db.session(sid)
    if (s.status !== 'open') throw new Conflict('会话已关闭')
    if (body.thread && agentRuns.has(body.thread)) throw new Conflict('Agent 还在处理上一条消息')
    resolveAssistantOrThrow()
    for (const id of body.attachments) if (db.attachmentText(id).session_id !== sid) throw new Conflict('附件不属于这个剧本')
    const tid = threadFor(sid, body)
    const enc = new TextEncoder()
    const stream = new ReadableStream<Uint8Array>({
      start: async (ctl) => {
        let open = true
        const send = (o: unknown) => {
          if (!open) return
          try {
            ctl.enqueue(enc.encode(`${JSON.stringify(o)}\n`))
          } catch {
            open = false
          }
        }
        send({ type: 'thread', thread: db.thread(tid) })
        try {
          await assistantTurn(
            sid,
            tid,
            body,
            {
              step: () => send({ type: 'step' }),
              text: (delta) => send({ type: 'text', delta }),
              toolStart: (call) => send({ type: 'tool', phase: 'start', id: call.id, name: call.name, input: call.input }),
              toolEnd: (call, r) => send({ type: 'tool', phase: 'end', id: call.id, name: call.name, input: call.input, isError: r.isError, result: r.content.slice(0, call.name === 'run_script' || call.name === 'playtest' || call.name.startsWith('web_') ? 3000 : 300) }),
            },
            c.req.raw.signal,
            () => send({ type: 'compact' }),
          )
          send({ type: 'done', payload: sessionPayload(sid, tid) })
        } catch (e) {
          send({ type: 'error', message: e instanceof Error ? e.message : String(e), payload: sessionPayload(sid, tid) })
        } finally {
          open = false
          try {
            ctl.close()
          } catch {}
        }
      },
    })
    return new Response(stream, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' } })
  })
  /** 停止这个剧本里所有在跑的对话 */
  api.post('/sessions/:sid/stop', (c) => {
    for (const t of db.threads(c.req.param('sid'))) agentRuns.get(t.id)?.abort()
    return c.json({ ok: true })
  })
  api.post('/changesets/:cid/decide', async (c) => {
    const body = z.object({ accept: z.array(z.number().int()), session: z.string() }).parse(await c.req.json())
    db.decide(c.req.param('cid'), body.accept)
    return c.json(sessionPayload(body.session, threadQ(c)))
  })
  api.post('/changesets/:cid/undo', async (c) => {
    const body = z.object({ session: z.string() }).parse(await c.req.json())
    db.undoChangeset(c.req.param('cid'))
    return c.json(sessionPayload(body.session, threadQ(c)))
  })
  api.post('/sessions/:sid/merge-preview', async (c) => {
    const body = z.object({ resolutions: z.record(z.string(), z.enum(['ours', 'theirs'])).default({}), mode: z.enum(['merge', 'rebase']).default('merge') }).parse(await c.req.json().catch(() => ({})))
    const { doc: _d, ...rest } = db.mergePreview(c.req.param('sid'), body.resolutions, body.mode)
    return c.json(rest)
  })
  api.post('/sessions/:sid/merge', async (c) => {
    const body = z.object({ resolutions: z.record(z.string(), z.enum(['ours', 'theirs'])).default({}), message: z.string().optional() }).parse(await c.req.json().catch(() => ({})))
    const s = db.session(c.req.param('sid'))
    return c.json({ version: db.merge(s.id, body.resolutions, body.message ?? `合并会话「${s.title}」`) })
  })
  api.post('/sessions/:sid/rebase', async (c) => {
    const body = z.object({ resolutions: z.record(z.string(), z.enum(['ours', 'theirs'])).default({}) }).parse(await c.req.json().catch(() => ({})))
    db.rebase(c.req.param('sid'), body.resolutions)
    return c.json(sessionPayload(c.req.param('sid'), threadQ(c)))
  })
  // 编辑器：每个剧本一个工作区（常开的草稿会话）；保存 = 生成新版本，工作区接着用
  api.get('/works/:id/workspace', (c) => c.json({ id: db.workspace(c.req.param('id')) }))
  /** 没写版本说明时：按改动生成一句，例如「新增 页面「客厅」、动作「放下夜宵」；修改 页面「私信」」 */
  const autoMessage = (sid: string) => {
    const s = db.session(sid)
    const diff = diffDocs(db.versionDoc(s.work_id, s.base_version), db.sessionDoc(s))
    const label = (d: { kind: string; name: string }) => (d.kind === 'meta' ? '剧本总览' : `${KIND_LABEL[d.kind as keyof typeof KIND_LABEL] ?? d.kind}「${d.name}」`)
    const part = (type: string, word: string) => {
      const xs = diff.filter((d) => d.type === type)
      return xs.length ? `${word} ${xs.slice(0, 4).map(label).join('、')}${xs.length > 4 ? ` 等 ${xs.length} 项` : ''}` : ''
    }
    return [part('added', '新增'), part('changed', '修改'), part('removed', '删除')].filter(Boolean).join('；') || '保存'
  }
  api.post('/sessions/:sid/save', async (c) => {
    const body = z.object({ resolutions: z.record(z.string(), z.enum(['ours', 'theirs'])).default({}), message: z.string().max(200).optional() }).parse(await c.req.json().catch(() => ({})))
    const sid = c.req.param('sid')
    const version = db.saveDraft(sid, body.resolutions, body.message?.trim() || autoMessage(sid))
    return c.json({ version, payload: sessionPayload(sid, threadQ(c)) })
  })
  api.post('/sessions/:sid/revert', (c) => {
    db.revert(c.req.param('sid'))
    return c.json(sessionPayload(c.req.param('sid'), threadQ(c)))
  })
  api.post('/sessions/:sid/discard', (c) => {
    db.discard(c.req.param('sid'))
    return c.json({ ok: true })
  })

  // ---------- 试玩 ----------
  /** 每个存档同一时间只跑一个回合；停止接口用它中断 */
  const running = new Map<string, AbortController>()
  // ---------- 触发器和主动消息 ----------
  /** 正在发主动消息的存档（发送中的那条在哪个对话页上：对方正在输入） */
  const pumping = new Map<string, Promise<void>>()
  const typing = new Map<string, string>()
  const pumpAborts = new Map<string, AbortController>()
  const pumpErrors = new Map<string, string>()
  /** 回放时：这回合是对方主动发来的 */
  const proactiveOf = (doc: WorldDoc, t: { context: unknown }): { proactive?: string } => {
    const c = t.context as { proactive?: unknown; page?: string } | null
    if (!c?.proactive) return {}
    const npc = doc.pages.find((p) => p.id === c.page)?.npc
    return { proactive: `${doc.npcs.find((n) => n.id === npc)?.name ?? '对方'}主动发来消息` }
  }
  /**
   * 检查触发器，然后把发件箱里的主动消息逐条发出：固定文字直接发；提示交给主持模型写（只在那个对话里，不给工具）。
   * 每发一条都重新读存档状态、只改自己那几样（回合数、发件箱、已交代、已读），玩家这期间点动作、换页面不会被覆盖。
   * 玩家的回合进行中不发（回合结束后会再叫一次）。没连接主持人模型时消息留在发件箱里
   */
  const pump = (saveId: string): Promise<void> => {
    const cur = pumping.get(saveId)
    if (cur) return cur
    if (running.has(saveId)) return Promise.resolve()
    const p = drain(saveId)
      .catch((e: unknown) => {
        pumpErrors.set(saveId, e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        pumping.delete(saveId)
        typing.delete(saveId)
        pumpAborts.delete(saveId)
      })
    pumping.set(saveId, p)
    return p
  }
  /** 检查触发器，到点的执行并记进动作记录（主动消息只进发件队列，由 pump 发） */
  const fireTriggers = (saveId: string) => {
    const sv = db.save(saveId)
    if (!sv.doc.triggers.length) return []
    const s = migrateState(sv.doc, sv.state)
    const fired = runTriggers(sv.doc, s)
    if (fired.length) {
      db.setState(saveId, s)
      for (const f of fired) db.logAction(saveId, { afterTurn: s.turn, page: screenOf(sv.doc, s), element: null, action: f.id, ok: !f.error, detail: { trigger: true, name: f.name, reason: f.error ?? f.reason, changes: f.changes, events: f.events.map((e) => e.text) } })
    }
    return fired
  }
  const drain = async (saveId: string) => {
    const ac = new AbortController()
    pumpAborts.set(saveId, ac)
    // 一次最多发这么多条（触发器互相连锁时兜底）
    for (let n = 0; n < 8; n++) {
      const sv = db.save(saveId)
      const doc = sv.doc
      if (!doc.triggers.length && !(sv.state as GameState).outbox?.length) return
      fireTriggers(saveId)
      const s = migrateState(doc, db.save(saveId).state)
      const item = s.outbox?.[0]
      if (!item) {
        pumpErrors.delete(saveId)
        return
      }
      let narration = item.text.trim()
      let context: Record<string, unknown> = { page: item.page }
      let told: number[] = []
      let acted: { action: string; as: string }[] = []
      if (!narration) {
        let kp: ReturnType<typeof kpModel>
        try {
          kp = kpModel(doc)
        } catch (e) {
          if (e instanceof NoModel) {
            pumpErrors.set(saveId, '没有连接主持人模型：主动消息在排队，连接后会发出')
            return
          }
          throw e
        }
        typing.set(saveId, item.page)
        const all = db.turns(saveId)
        const memories = await npcMemories(saveId, doc, all, item.page, s, typeof kp.model === 'function' ? kp.model(() => s, null) : kp.model, ac.signal)
        const history = threadTurns(doc, all, item.page).map((t): TurnRecord => ({ idx: t.idx, player: t.player, input: t.input, narration: t.narration, calls: t.calls as TurnRecord['calls'], ...proactiveOf(doc, t) }))
        const r = await runKpTurn({ doc, state: s, player: null, input: '', history, model: kp.model, page: item.page, proactive: item.prompt, memories, signal: ac.signal }).catch((e: unknown) => {
          if (ac.signal.aborted) throw e
          throw new ModelError(modelFailure(kp.ref, e))
        })
        narration = r.narration
        context = { ...r.context, model: kp.ref, with: participants(doc, s, item.page).map((n) => n.id), replay: r.sent.replay, message: r.sent.message }
        told = (r.context.events ?? []).map((e) => e.seq)
        acted = r.calls.filter((x) => x.name === 'perform_action' && !x.isError).map((x) => x.input as { action: string; as: string })
      }
      // 提交：重新读状态，只改这条消息相关的
      let fresh = migrateState(doc, db.save(saveId).state)
      // 对方发消息时自己做了的动作（只能是他自己的动作）：在最新的状态上重做一遍，做不了就算了
      for (const x of acted) {
        try {
          const done = performAction(doc, fresh, x.action, item.page, { kind: 'npc', id: x.as })
          for (const e of done.events) (e.seenOn ??= []).push(threadKey(doc, item.page))
          fresh = done.state
          db.logAction(saveId, { afterTurn: fresh.turn, page: item.page, element: null, action: x.action, ok: true, detail: { by: x.as, changes: done.changes, events: done.events.map((e) => e.text) } })
        } catch (e) {
          if (!(e instanceof Rejected)) throw e
        }
      }
      fresh.turn += 1
      fresh.outbox = (fresh.outbox ?? []).filter((o) => o.seq !== item.seq)
      const key = threadKey(doc, item.page)
      for (const e of fresh.timeline ?? []) if (told.includes(e.seq)) hasThreads(doc) ? (e.seenOn ??= []).includes(key) || e.seenOn.push(key) : (e.seen = true)
      if (screenOf(doc, fresh) === item.page) fresh.read = { ...fresh.read, [item.page]: fresh.turn }
      db.appendTurn(saveId, { player: null, input: '', narration, events: [], calls: [], context: { ...context, page: item.page, proactive: { from: item.from, prompt: item.prompt, fixed: !!item.text.trim() } }, parts: [{ type: 'text', text: narration }] }, fresh)
      typing.delete(saveId)
      pumpErrors.delete(saveId)
    }
  }
  const acquire = (saveId: string) => {
    if (running.has(saveId)) throw new Conflict('上一回合还在进行中')
    if (typing.has(saveId)) throw new Conflict('对方正在输入，等这条消息发完')
    const ac = new AbortController()
    running.set(saveId, ac)
    return { ac, release: () => running.get(saveId) === ac && running.delete(saveId) }
  }
  const suggestCache = new Map<string, string[]>()

  const playPayload = (saveId: string) => {
    const sv = db.save(saveId)
    const state = sv.state as GameState
    const turns = db.turns(saveId)
    return {
      ...(sv.doc.pages.length ? { stage: stageOf(saveId, sv.doc, state, turns) } : {}),
      save: { id: sv.id, label: sv.label, version: sv.version, session_id: sv.session_id, work_id: sv.work_id, mode: sv.mode },
      view: playerView(sv.doc, state),
      // 对方正在输入（主动消息正在生成）也算：前端据此禁用发送、轮询直到发完
      running: running.has(saveId) || typing.has(saveId),
      turns: turns.map((t) => ({
        idx: t.idx,
        player: t.player,
        input: t.input,
        narration: t.narration,
        edited: t.edited,
        canRewind: !!t.state,
        parts: (t.parts as Part[] | null) ?? legacyParts(sv.doc, t.narration, t.events as GameEvent[], state),
        page: (t.context as { page?: string } | null)?.page ?? null,
      })),
    }
  }
  /**
   * 页面模式：存档里那份作品快照的页面（HTML 原样给，素材换成地址由前端替换），
   * 和页面能读到的状态（studio.state）：玩家看得到的变量、背包、做过的动作、时间线提示。
   */
  const stageOf = (saveId: string, doc: WorldDoc, s: GameState, turns: ReturnType<typeof db.turns>) => {
    // 每个对话页一条消息线：最后一条、未读数（玩家看到之后对方新发来的）、对方是不是正在输入
    const shown = screenOf(doc, s)
    const world = worldOf(doc, s)
    const label = (id: string) => {
      const n = world.npcs.find((x) => x.id === id)
      return n && s.players[0] ? npcLabel(s.players[0], n, s.npcs[id]) : (n?.name ?? id)
    }
    const threads = doc.pages
      .filter((p) => p.kind === 'chat')
      .map((p) => {
        const mine = turns.filter((t) => turnPage(doc, t) === p.id)
        const last = mine.at(-1)
        const lastLine = last ? (last.narration.split(/\n{2,}/).map((x) => x.trim()).filter(Boolean).at(-1) ?? '') : ''
        const read = shown === p.id ? Infinity : (s.read?.[p.id] ?? 0)
        return { page: p.id, name: p.name, npc: p.npc, npcName: doc.npcs.find((n) => n.id === p.npc)?.name ?? null, last: lastLine, unread: mine.filter((t) => t.idx > read).length, typing: typing.get(saveId) === p.id }
      })
    const visibleVars = Object.fromEntries(Object.entries(s.vars).filter(([k]) => doc.vars.find((v) => v.id === k)?.visibility !== 'gm'))
    const p1 = s.players[0]
    const charVars = Object.fromEntries(Object.entries(p1?.vars ?? {}).filter(([k]) => doc.vars.find((v) => v.id === k)?.visibility === 'player'))
    return {
      /** 玩家看到的页面；null = 叙述界面（所在地点没有画面，也没打开什么） */
      page: shown,
      pages: doc.pages.map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.kind,
        npc: p.npc,
        npcName: doc.npcs.find((n) => n.id === p.npc)?.name ?? null,
        members: p.members.map((m) => ({ id: m, name: label(m) })),
        place: p.place,
        html: p.html,
        notices: noticesFor(doc, s, p.id).map((e) => ({ seq: e.seq, turn: e.turn, text: e.text })),
      })),
      /** 每个人在玩家眼里叫什么（不认识的只给称呼）：多人对话按「名字：」拆分说话人时用 */
      people: world.npcs.map((n) => ({ id: n.id, name: label(n.id) })),
      assets: Object.fromEntries(doc.assets.map((a) => [a.id, `/api/blobs/${a.hash}`])),
      state: {
        vars: { ...charVars, ...visibleVars },
        items: doc.items.filter((it) => s.items[it.id]?.kind === 'player').map((it) => it.id),
        done: s.done ?? [],
        turn: s.turn,
        /** 游戏时间：第几天、几点（「23:05」），页面做状态栏、时钟用 */
        day: s.day,
        time: `${String(Math.floor(s.minute / 60)).padStart(2, '0')}:${String(s.minute % 60).padStart(2, '0')}`,
        threads,
        /** 人所在地点的场景页（收起手机之类的界面时回到这里）；所在地点没有画面时是 null */
        scene: sceneOf(doc, s),
        /** 和玩家在同一个地点的人：面对面能说话的 */
        present: world.npcs.filter((n) => s.npcs[n.id]?.location === s.players[0]?.location).map((n) => ({ id: n.id, name: label(n.id) })),
        /** 玩家角色所在的地点 */
        here: p1 ? { id: p1.location, name: doc.locations.find((l) => l.id === p1.location)?.name ?? p1.location } : null,
        /** 每个 NPC 在玩家眼里叫什么、在哪、玩家看得到的变量（studio.state.npcs.mom.vars.hunger） */
        npcs: Object.fromEntries(
          world.npcs.map((n) => [n.id, { name: label(n.id), location: s.npcs[n.id]?.location ?? null, vars: Object.fromEntries(Object.entries(s.npcs[n.id]?.vars ?? {}).filter(([k]) => doc.vars.find((v) => v.id === k && v.scope === 'npc')?.visibility === 'player')) }]),
        ),
        /** 变量的显示名（叙述界面顶上的数值用） */
        varNames: Object.fromEntries(doc.vars.filter((v) => v.visibility === 'player' && v.display !== 'hidden').map((v) => [v.id, v.name])),
      },
      actions: doc.actions.map((a) => ({ id: a.id, name: a.name })),
      /** 对方正在输入的对话页 */
      typing: typing.get(saveId) ?? null,
      /** 主动消息发不出去时的原因（例如没连接主持人模型），排队的消息还在 */
      pumpError: pumpErrors.get(saveId) ?? null,
      ended: s.ended,
    }
  }
  const resolveKpForSuggest = () => {
    const inj = opts.kpModel
    if (inj && typeof inj !== 'function') return { ref: inj.name, model: inj }
    try {
      return resolve('kp')
    } catch (e) {
      if (e instanceof NoModel) throw e
      throw new ModelError(modelFailure(roles().kp ?? '?', e))
    }
  }
  /** 这个存档用的 KP：测试注入的，或设置里选的；没选就抛 NoModel */
  const kpModel = (doc: WorldDoc): { ref: string; model: ChatModel | KpFactory } => {
    const inj = opts.kpModel
    if (inj) return typeof inj === 'function' ? { ref: 'test:kp', model: inj(doc) } : { ref: inj.name, model: inj }
    try {
      return resolve('kp')
    } catch (e) {
      if (e instanceof NoModel) throw e
      throw new ModelError(modelFailure(roles().kp ?? '?', e))
    }
  }

  /**
   * 在场的人各自在别处经历过的对话（窗口归窗口，记忆归人）：最近几回合给原文摘录，
   * 多了把更早的压成这个人自己的见闻摘要（存在 saves.npc_recaps，回退到摘要覆盖的回合之前就作废）。
   * 压缩失败就只带最近的原文，不挡住这一回合；没有模型（peek）时不压缩
   */
  const MEMORY_KEEP = 4
  const MEMORY_COMPACT = 8
  const npcMemories = async (saveId: string, doc: WorldDoc, all: ReturnType<typeof db.turns>, page: string | null, state: GameState, model: ChatModel | null, signal: AbortSignal, on?: KpHandlers): Promise<NpcMemory[]> => {
    const lastIdx = all.at(-1)?.idx ?? -1
    const recaps = db.npcRecaps(saveId)
    let changed = false
    for (const [k, r] of Object.entries(recaps))
      if (r.upto > lastIdx) {
        delete recaps[k]
        changed = true
      }
    const out: NpcMemory[] = []
    for (const { npc, turns } of witnessedElsewhere(doc, all, page, state)) {
      let rc = recaps[npc.id]
      let items = turns.filter((x) => x.turn.idx > (rc?.upto ?? -1))
      if (model && items.length > MEMORY_COMPACT) {
        const old = items.slice(0, -MEMORY_KEEP)
        on?.status?.(`整理${npc.name}的记忆`)
        const text = await compactMemory(model, { doc, name: npc.name, lines: old.map((x) => memoryLine(x.turn, x.where)), previous: rc?.text, signal }).catch((e: unknown) => {
          if (signal.aborted) throw e
          console.warn(`${npc.name}的见闻摘要失败：`, e instanceof Error ? e.message : e)
          return null
        })
        if (text) {
          rc = { text, upto: old.at(-1)!.turn.idx }
          recaps[npc.id] = rc
          changed = true
          items = items.slice(-MEMORY_KEEP)
        }
      }
      items = items.slice(-MEMORY_COMPACT * 2)
      out.push({ npc: npc.id, name: npc.name, ...(rc ? { recap: rc } : {}), turns: items.map((x) => ({ idx: x.turn.idx, line: memoryLine(x.turn, x.where) })) })
    }
    if (changed) db.setNpcRecaps(saveId, recaps)
    return out
  }

  /** 跑一回合（新回合或重新生成最后一回合）。失败或中止时什么都不写。 */
  const playTurn = async (saveId: string, req: { input?: string; player?: string; regenerate?: boolean; peek?: boolean }, on: KpHandlers, signal: AbortSignal) => {
    const sv = db.save(saveId)
    const turns = db.turns(saveId)
    let base = sv.state as GameState
    let history = turns
    let input = req.input?.trim() ?? ''
    let player = req.player ?? base.players[0].id
    const last = turns.at(-1)
    if (req.regenerate) {
      if (!last || last.idx === 0) throw new Conflict('开场不能重新生成')
      const prev = turns.at(-2)!
      if (!prev.state) throw new Conflict('这是旧存档，上一回合没有状态快照，无法重新生成')
      base = prev.state as GameState
      history = turns.slice(0, -1)
      input = last.input
      player = last.player ?? player
    } else if (!input) throw new Conflict('行动不能为空')
    if (base.ended) throw new Conflict('这局已经结束了')
    if (req.regenerate && (last?.context as { proactive?: unknown } | null)?.proactive) throw new Conflict('这是对方主动发来的消息，不能重新生成')
    // peek：只拼这一轮的上下文（编辑 Agent 试玩看世界书、事件），不要模型、什么都不写
    const kp = req.peek ? null : kpModel(sv.doc)
    const model = kp?.model
    const rec = (t: (typeof history)[number]): TurnRecord => ({ idx: t.idx, player: t.player, input: t.input, narration: t.narration, calls: t.calls as TurnRecord['calls'], ...proactiveOf(sv.doc, t) })
    // 多个对话页：主持人只回放这个对话里的回合；在场的人在别处说过的话放进本轮上下文的「在场的人记得的」（窗口归窗口，记忆归人）
    // 叙述界面和属于地点的场景页共用「现场」一条线（见 threadKey）
    const screen = sv.doc.pages.length ? screenOf(sv.doc, base) : null
    const thread = sv.doc.pages.length && hasThreads(sv.doc) ? threadKey(sv.doc, screen) : null
    if (thread && !canTalkOn(sv.doc, screen)) throw new Conflict('这个页面上不能说话')
    const memories = await npcMemories(saveId, sv.doc, history, screen, base, model ? (typeof model === 'function' ? model(() => base, player) : model) : null, signal, on)
    if (thread) history = threadTurns(sv.doc, history, screen)
    // 前情提要：整局一条线时整局一份；多条线时只给「现场」这条线（玩家自己走过的故事），私信、群聊靠回放和各人的见闻
    // 回退到它总结的回合之前，它就作废了
    let recap = !thread || thread === HERE ? db.recap(saveId) : null
    const lastIdx = history.at(-1)?.idx ?? -1
    if (recap && recap.upto > lastIdx) {
      db.setRecap(saveId, null)
      recap = null
    }
    let after = history.filter((t) => t.idx > (recap?.upto ?? -1))
    // 回合多了：更早的回合压成前情提要，最近几回合保留原文。压缩失败就照常回放，不挡住这一回合
    if ((!thread || thread === HERE) && kp && model && kpNeedsCompact(sv.doc, after.map(rec), typeof model === 'function' ? { name: kp.ref } : model)) {
      const old = after.slice(0, -KP_KEEP_TURNS)
      on.status?.('整理前情提要')
      const summarizer = typeof model === 'function' ? model(() => base, player) : model
      const text = await compactKp(summarizer, { doc: sv.doc, turns: old.map(rec), previous: recap?.text, signal }).catch((e: unknown) => {
        if (signal.aborted) throw e
        console.warn('前情提要压缩失败：', e instanceof Error ? e.message : e)
        return null
      })
      if (text) {
        recap = { text, upto: old.at(-1)!.idx }
        db.setRecap(saveId, recap)
        after = after.slice(-KP_KEEP_TURNS)
      }
    }
    const r = await runKpTurn({
      doc: sv.doc,
      state: base,
      player,
      input,
      history: after.map(rec),
      memories,
      recap: recap?.text,
      model,
      peek: req.peek,
      on,
      signal,
    }).catch((e: unknown) => {
      if (signal.aborted || !kp) throw e
      throw new ModelError(modelFailure(kp.ref, e))
    })
    signal.throwIfAborted()
    if (req.peek || !kp) return { peek: r.context }
    // 对话页：每条消息过去几分钟；玩家看过了这条回复；回合进行时玩家可能换了页面，以现在的为准
    const pgId = screenOf(sv.doc, r.state)
    const pg = pgId ? sv.doc.pages.find((p) => p.id === pgId) : undefined
    if (pg?.kind === 'chat' && pg.minutes) advanceClock(r.state, { minutes: pg.minutes })
    if (pg && talkPages(sv.doc).includes(pg)) r.state.read = { ...r.state.read, [pg.id]: r.state.turn }
    // 回合进行时玩家换了页面：以玩家的为准；没换就保留这一轮里打开、收起的（主持人执行了 show）
    const now = (db.save(saveId).state as GameState).page
    if (sv.doc.pages.length && now !== base.page) r.state.page = now
    const audience = sv.doc.pages.length ? peopleOn(sv.doc, base, screen).map((n) => n.id) : []
    const t = { player, input, narration: r.narration, events: r.events, calls: r.calls, context: { ...r.context, model: kp.ref, recap: recap ?? undefined, with: audience, replay: r.sent.replay, message: r.sent.message }, parts: timelineParts(sv.doc, r.timeline, r.state) }
    // 主持人执行的动作也记进动作记录（创作者视角）：谁做的、在哪
    for (const x of r.calls) {
      if (x.name !== 'perform_action') continue
      const i = x.input as { action?: string; as?: string }
      db.logAction(saveId, { afterTurn: base.turn, page: pgId, element: null, action: i.action ?? '', ok: !x.isError, detail: x.isError ? { by: i.as || 'host', reason: x.result } : { by: i.as || 'host', result: x.result } })
    }
    return req.regenerate ? db.replaceLastTurn(saveId, last!.idx, t, r.state) : db.appendTurn(saveId, t, r.state)
  }

  /** 开局：存档里复制一份作品，开场作为第 0 回合 */
  const startSave = (workId: string, label: string, version: number, session: string | null, doc: WorldDoc, investigators: string[], seed?: string, byAgent = false, mode: SaveMode = 'test') => {
    const state = initialState(doc, investigators, seed ?? crypto.randomUUID())
    const id = db.createSave(workId, label, version, session, doc, state, byAgent, mode)
    db.appendTurn(id, { player: null, input: '', narration: doc.meta.opening, events: [], calls: [], context: null, parts: [{ type: 'text', text: doc.meta.opening }] }, state)
    return id
  }
  /** 场景动作：引擎执行，不经过模型。拒绝时 ok=false 和原因，状态不变；成功失败都记进动作记录 */
  const actOn = (saveId: string, body: { action: string; element?: string; page?: string; args?: Record<string, unknown> }): { ok: true; events: string[] } | { ok: false; reason: string } => {
    if (running.has(saveId)) throw new Conflict('主持人正在回复，稍后再操作')
    const sv = db.save(saveId)
    const state = sv.state as GameState
    const page = body.page ?? screenOf(sv.doc, state)
    try {
      const r = performAction(sv.doc, state, body.action, page ?? undefined, { kind: 'player' }, body.args)
      db.setState(saveId, r.state)
      db.logAction(saveId, { afterTurn: state.turn, page, element: body.element ?? null, action: body.action, ok: true, detail: { ...(body.args ? { args: body.args } : {}), changes: r.changes, events: r.events.map((e) => e.text) } })
      return { ok: true, events: r.events.map((e) => e.text) }
    } catch (e) {
      if (!(e instanceof Rejected)) throw e
      db.logAction(saveId, { afterTurn: state.turn, page, element: body.element ?? null, action: body.action, ok: false, detail: { ...(body.args ? { args: body.args } : {}), reason: e.message } })
      return { ok: false, reason: e.message }
    }
  }
  /** 换页面：页面 id、地点 id（走过去），或 null（收起界面）。做不到抛 Conflict */
  const gotoOn = (saveId: string, page: string | null) => {
    const sv = db.save(saveId)
    try {
      const s = gotoPage(sv.doc, sv.state as GameState, page)
      // 打开对话页 = 看过了这个对话里的消息
      const shown = screenOf(sv.doc, s)
      if (shown && talkPages(sv.doc).some((p) => p.id === shown)) s.read = { ...s.read, [shown]: s.turn }
      db.setState(saveId, s)
    } catch (e) {
      if (e instanceof Rejected) throw new Conflict(e.message)
      throw e
    }
  }
  /** 创作者视角（KP 视角）：关系表、备忘、每回合的上下文、动作记录、触发器 */
  const kpViewOf = (saveId: string) => {
    const sv = db.save(saveId)
    const state = sv.state as GameState
    const name = (id: string) => sv.doc.npcs.find((n) => n.id === id)?.name ?? id
    return {
      relations: state.relations.map((r) => ({ ...r, npcName: name(r.npc), playerName: state.players.find((p) => p.id === r.player)?.name ?? r.player })),
      facts: state.facts,
      npcs: sv.doc.npcs.map((n) => ({ id: n.id, name: n.name, ...state.npcs[n.id], locationName: sv.doc.locations.find((l) => l.id === state.npcs[n.id]?.location)?.name ?? null })),
      turns: db.turns(sv.id).map((t) => ({ idx: t.idx, input: t.input, narration: t.narration, events: t.events, calls: t.calls, context: t.context })),
      // 主持人的系统提示（每一轮都一样，创作者视角里和本轮上下文一起看）
      system: kpSystem(sv.doc),
      actions: db.actionLog(sv.id),
      // 触发器：每个现在是什么情况（触发过、为什么还没触发）；排队中的主动消息
      triggers: sv.doc.triggers.map((t) => ({ id: t.id, name: t.name, at: t.at, fired: (state.fired ?? []).includes(t.id), ...triggerDue(sv.doc, migrateState(sv.doc, state), t) })),
      outbox: state.outbox ?? [],
    }
  }

  /** 编辑 Agent 的试玩：和上面的路由调同一组函数 */
  const playtest = createPlaytest({
    db,
    startSave,
    actOn,
    gotoOn,
    fireTriggers,
    pump,
    say: async (saveId, input, signal) => {
      const { ac, release } = acquire(saveId)
      try {
        await playTurn(saveId, { input }, {}, AbortSignal.any([ac.signal, signal]))
      } finally {
        release()
      }
    },
    peek: async (saveId, input, signal) => {
      const r = await playTurn(saveId, { input, peek: true }, {}, signal)
      return (r as { peek: ContextInfo }).peek
    },
    stage: (saveId) => {
      const sv = db.save(saveId)
      return stageOf(saveId, sv.doc, sv.state as GameState, db.turns(saveId))
    },
    kpView: (saveId) => kpViewOf(saveId) as never,
    render: (doc, page, state, chat, req, signal) => renderPage(doc, page, state, chat, req, previewDeps, signal),
    join: joinShots,
    report: shotReport,
  })

  const CustomCharacter = z.object({ name: z.string().trim().min(1).max(40), occupation: z.string().trim().max(40).default(''), public: z.string().max(4000).default(''), values: z.record(z.string(), z.unknown()).default({}) })
  api.post('/works/:id/saves', async (c) => {
    const workId = c.req.param('id')
    const body = z.object({ version: z.number().int().optional(), session: z.string().optional(), mode: z.enum(['play', 'test']).default('test'), investigators: z.array(z.string()).min(1).max(4), seed: z.string().optional(), names: z.record(z.string(), z.string().max(40)).optional(), custom: z.array(CustomCharacter).max(2).default([]) }).parse(await c.req.json())
    let doc: WorldDoc
    let label: string
    let version: number
    if (body.session) {
      const s = db.session(body.session)
      doc = db.sessionDoc(s)
      version = s.base_version
      label = `v${s.base_version} + 未保存的修改`
    } else {
      version = body.version ?? db.work(workId).head
      doc = db.versionDoc(workId, version)
      label = `v${version}`
    }
    const party = doc.meta.party ?? 1
    if (body.investigators.length > party) throw new Conflict(party === 1 ? '这个剧本一局只能选 1 名角色' : `这个剧本一局最多 ${party} 名角色`)
    // 默认车卡：模板调查员加进这个存档自己的模组副本里（不改作品本身）
    const extra = body.investigators.filter((x) => isTemplateId(x) && !doc.investigators.some((v) => v.id === x))
    if (extra.length) doc = { ...doc, investigators: [...doc.investigators, ...extra.map((x) => INVESTIGATOR_TEMPLATES.find((t) => t.id === x)!.make(body.names?.[x]))] }
    // 玩家自建的角色：同样只加进存档自己的副本。id 是 custom-1、custom-2，按规则包的角色变量校验数值
    if (body.custom.length) {
      const made = body.custom.map((x, i) => {
        try {
          return { id: `custom-${i + 1}`, name: x.name, occupation: x.occupation, public: x.public, values: checkSheet(doc.vars, x.values), items: [] }
        } catch (e) {
          if (e instanceof Rejected) throw new Conflict(e.message)
          throw e
        }
      })
      doc = { ...doc, investigators: [...doc.investigators.filter((v) => !made.some((m) => m.id === v.id)), ...made] }
    }
    // 草稿（含未保存的修改）只能试玩
    const id = startSave(workId, label, version, body.session ?? null, doc, body.investigators, body.seed, false, body.session ? 'test' : body.mode)
    void pump(id)
    return c.json({ id })
  })
  api.get('/play/:sid', (c) => {
    const saveId = c.req.param('sid')
    // 还有没发出去的主动消息（服务重启过、刚连上模型）：接着发
    if (!pumping.has(saveId) && !running.has(saveId) && (db.save(saveId).state as GameState).outbox?.length) void pump(saveId)
    return c.json(playPayload(saveId))
  })

  /** 不流式的一回合（脚本和测试用）；界面用下面的 /chat */
  api.post('/play/:sid/turn', async (c) => {
    const saveId = c.req.param('sid')
    const body = z.object({ input: z.string().max(2000).optional(), player: z.string().optional(), regenerate: z.boolean().optional() }).parse(await c.req.json())
    const { ac, release } = acquire(saveId)
    try {
      await playTurn(saveId, body, {}, ac.signal)
    } finally {
      release()
    }
    // 不流式的接口等主动消息也发完（脚本和测试要确定的结果）
    await pump(saveId)
    return c.json(playPayload(saveId))
  })

  /** 流式回合：按 AI SDK 的 UI 消息流协议输出，前端用 useChat 接收 */
  api.post('/play/:sid/chat', async (c) => {
    const saveId = c.req.param('sid')
    const body = z
      .object({ trigger: z.enum(['submit-message', 'regenerate-message']).default('submit-message'), input: z.string().max(2000).optional(), player: z.string().optional() })
      .parse(await c.req.json())
    db.save(saveId)
    const regenerate = body.trigger === 'regenerate-message'
    const { ac, release } = acquire(saveId)
    const signal = AbortSignal.any([ac.signal, c.req.raw.signal])
    const idx = db.turns(saveId).length - (regenerate ? 1 : 0)
    const stream = createUIMessageStream<PlayMessage>({
      execute: async ({ writer }) => {
        writer.write({ type: 'start', messageId: `turn-${idx}` })
        let textId: string | null = null
        let n = 0
        const endText = () => {
          if (textId) writer.write({ type: 'text-end', id: textId })
          textId = null
        }
        try {
          await playTurn(saveId, { input: body.input, player: body.player, regenerate }, {
            text: (d) => {
              if (!textId) {
                textId = `t${n++}`
                writer.write({ type: 'text-start', id: textId })
              }
              writer.write({ type: 'text-delta', id: textId, delta: d })
            },
            status: (label) => {
              endText()
              writer.write({ type: 'data-status', data: { label }, transient: true })
            },
            events: (evs, st) => {
              endText()
              const sv = db.save(saveId)
              for (const p of eventParts(sv.doc, evs, st, () => `e${n++}`)) writer.write(p as never)
            },
          }, signal)
          endText()
          writer.write({ type: 'finish' })
        } catch (e) {
          endText()
          if (signal.aborted) writer.write({ type: 'abort' })
          else writer.write({ type: 'error', errorText: e instanceof Error ? e.message : String(e) })
        } finally {
          release()
          void pump(saveId)
        }
      },
    })
    return createUIMessageStreamResponse({ stream })
  })
  /** 场景动作：引擎执行，不经过模型。拒绝时返回 ok=false 和原因（状态不变），页面自己决定怎么提示 */
  api.post('/play/:sid/act', async (c) => {
    const saveId = c.req.param('sid')
    const body = z.object({ action: z.string().min(1).max(64), element: z.string().max(64).optional(), page: z.string().max(64).optional(), args: z.record(z.string(), z.unknown()).optional() }).parse(await c.req.json())
    const r = actOn(saveId, body)
    if (r.ok) void pump(saveId)
    return c.json({ ...r, ...playPayload(saveId) })
  })
  api.post('/play/:sid/goto', async (c) => {
    const saveId = c.req.param('sid')
    // page：页面 id、地点 id（走过去），或 null（收起界面）
    const body = z.object({ page: z.string().min(1).max(64).nullable() }).parse(await c.req.json())
    gotoOn(saveId, body.page)
    void pump(saveId)
    return c.json(playPayload(saveId))
  })
  /** 页面沙箱里 import map 指向的库（preact、htm），从依赖里原样读出 */
  api.get('/vendor/:name', (c) => {
    const file = VENDOR[c.req.param('name')]
    if (!file) throw new NotFound('没有这个库')
    return new Response(readFileSync(file), { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400', 'access-control-allow-origin': '*' } })
  })
  /** 素材本体：内容寻址，永不变 */
  api.get('/blobs/:hash', (c) => {
    const b = db.blob(c.req.param('hash'))
    if (!b) throw new NotFound('素材不存在')
    return new Response(b.data as Uint8Array<ArrayBuffer>, { headers: { 'content-type': b.mime, 'cache-control': 'public, max-age=31536000, immutable' } })
  })
  api.post('/play/:sid/stop', (c) => {
    running.get(c.req.param('sid'))?.abort()
    pumpAborts.get(c.req.param('sid'))?.abort()
    return c.json({ ok: true })
  })
  /** 改 KP 的叙述：只改文字分片，检定卡和事件不动 */
  api.patch('/play/:sid/turns/:idx', async (c) => {
    const saveId = c.req.param('sid')
    const idx = Number(c.req.param('idx'))
    const body = z.object({ narration: z.string().min(1).max(20000) }).parse(await c.req.json())
    if (running.has(saveId)) throw new Conflict('这一局正在生成，稍后再改')
    const cur = playPayload(saveId).turns.find((t) => t.idx === idx)
    if (!cur) throw new NotFound(`第 ${idx} 回合不存在`)
    db.editTurn(saveId, idx, body.narration.trim(), replaceText(cur.parts, body.narration.trim()))
    return c.json(playPayload(saveId))
  })
  /** 回到第 idx 回合结束时 */
  api.post('/play/:sid/rewind', async (c) => {
    const saveId = c.req.param('sid')
    const body = z.object({ idx: z.number().int().min(0) }).parse(await c.req.json())
    if (running.has(saveId) || pumping.has(saveId)) throw new Conflict('这一局正在生成，稍后再回退')
    db.rewind(saveId, body.idx)
    return c.json(playPayload(saveId))
  })
  /** 推荐行动：只给推荐器玩家视图和玩家看过的叙述。同一回合只生成一次。 */
  api.post('/play/:sid/suggest', async (c) => {
    const saveId = c.req.param('sid')
    const body = z.object({ player: z.string().optional() }).parse(await c.req.json().catch(() => ({})))
    const sv = db.save(saveId)
    const state = sv.state as GameState
    const turns = db.turns(saveId)
    const player = body.player ?? state.players[0].id
    const key = `${saveId}:${turns.length}:${turns.at(-1)?.created_at}:${player}`
    let options = suggestCache.get(key)
    if (!options) {
      // 推荐器只拿玩家视图；用的是 KP 那个模型（它只需要会说话，不需要工厂）
      const input: SuggestInput = { view: playerView(sv.doc, state), player, recent: turns.slice(-3).map((t) => ({ input: t.input, narration: t.narration })) }
      if (opts.suggest) options = await opts.suggest(input)
      else {
        const kp = resolveKpForSuggest()
        options = await suggestActions(input, kp.model).catch((e: unknown) => {
          throw new ModelError(modelFailure(kp.ref, e))
        })
      }
      suggestCache.set(key, options)
    }
    return c.json({ options })
  })
  /** KP 视角：只给创作者试玩时看 */
  api.get('/play/:sid/kp', (c) => c.json(kpViewOf(c.req.param('sid'))))

  app.route('/api', api)
  return app
}

const requireWeb = createRequire(path.resolve(import.meta.dirname, '../package.json'))
const VENDOR: Record<string, string> = {
  'preact.mjs': requireWeb.resolve('preact').replace(/preact\.js$/, 'preact.mjs'),
  'preact-hooks.mjs': path.join(path.dirname(requireWeb.resolve('preact')), '../hooks/dist/hooks.mjs'),
  'htm.mjs': path.join(path.dirname(requireWeb.resolve('htm')), 'htm.mjs'),
}

// ---------- 导入的文件夹：只收文本文件，路径必须在模组内 ----------
const TEXT_FILE = /\.(md|json|txt|ya?ml|js|html)$/i
const IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i
export const mimeOf = (p: string) => ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' })[p.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream'
/** 压缩包里的素材图片（assets/ 下） */
function zipBinaries(buf: Uint8Array): Record<string, Uint8Array> {
  return unzipSync(buf, { filter: (f) => IMAGE_FILE.test(f.name) && !f.name.includes('__MACOSX') && f.originalSize < MAX_BYTES })
}
const MAX_FILES = 2000
const MAX_BYTES = 8 * 1024 * 1024

function zipToTree(buf: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  let total = 0
  const entries = unzipSync(buf, { filter: (f) => TEXT_FILE.test(f.name) && !f.name.includes('__MACOSX') && f.originalSize < MAX_BYTES })
  for (const [p, data] of Object.entries(entries)) {
    total += data.length
    if (total > MAX_BYTES) throw new Conflict('压缩包太大（文本超过 8 MB）')
    out[p] = strFromU8(data)
  }
  return out
}

/** 去掉压缩包外面那层文件夹（module.md 不在根目录时），拒绝越界路径 */
function cleanTree(files: Record<string, string>): Record<string, string> {
  const entries = Object.entries(files).map(([p, t]) => [p.replace(/\\/g, '/').replace(/^\.?\//, ''), t] as const)
  if (entries.length > MAX_FILES) throw new Conflict(`文件太多（超过 ${MAX_FILES} 个）`)
  for (const [p] of entries) if (p.split('/').some((seg) => seg === '..' || seg === '') || p.startsWith('/')) throw new Conflict(`不允许的路径：${p}`)
  let tree = Object.fromEntries(entries.filter(([p]) => TEXT_FILE.test(p) && !p.split('/').includes('.DS_Store')))
  for (let i = 0; i < 3 && !('module.md' in tree); i++) {
    const tops = new Set(Object.keys(tree).map((p) => p.split('/')[0]))
    if (tops.size !== 1 || Object.keys(tree).some((p) => !p.includes('/'))) break
    const top = [...tops][0]
    tree = Object.fromEntries(Object.entries(tree).map(([p, t]) => [p.slice(top.length + 1), t]))
  }
  return tree
}
