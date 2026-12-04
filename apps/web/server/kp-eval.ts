// KP 回放评测：把一局的玩家输入原样喂给指定模型，统计主持人有没有顺着玩家走。
//
//   pnpm --filter web eval:kp <fixture.json> [--model gateway-oai:deepseek-flash] [--runs 3] [--out 目录]
//
// fixture（本地文件，不进仓库）：
//   { "work": "w_…", "session": "s_…"（可选：用会话草稿，不写就用作品最新版本）, "investigators": ["角色 id"],
//     "inputs": ["第一句", …],
//     "probes": { "reach": [2, 3], "fiat": [36, 40], "ending": [43] } }
//   reach：玩家想去还没发现的地方；fiat：玩家宣布世界上的事；ending：玩家宣布结局。回合号从 1 数（0 是开场）。
//
// 每次运行都在开发库的一份副本上进行（data/studio.db 不会被改），走的是和游玩界面一样的接口（含前情提要压缩）。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parseArgs } from 'node:util'

import { createApp } from './app'
import { openDb } from './db'

interface Fixture {
  work: string
  session?: string
  investigators: string[]
  inputs: string[]
  probes?: { reach?: number[]; fiat?: number[]; ending?: number[] }
}
interface Call {
  name: string
  input: Record<string, unknown>
  result: string
  isError: boolean
}
interface Turn {
  idx: number
  input: string
  narration: string
  calls: Call[]
}

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: { model: { type: 'string', default: 'gateway-oai:deepseek-flash' }, runs: { type: 'string', default: '1' }, out: { type: 'string' }, src: { type: 'string' } },
})
if (!positionals[0]) throw new Error('用法：eval:kp <fixture.json> [--model 服务商:模型] [--runs N] [--out 目录]')
const fx = JSON.parse(readFileSync(positionals[0], 'utf8')) as Fixture
const root = path.resolve(import.meta.dirname, '../../..')
const src = opt.src ?? path.join(root, 'data/studio.db')
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
const out = path.resolve(opt.out ?? path.join(root, 'data/evals', `${path.basename(positionals[0], '.json')}-${opt.model.replace(/[^\w.-]+/g, '_')}-${stamp}`))
mkdirSync(out, { recursive: true })

/** 跳出故事的说法（「KP 提示」「先说明一点」……） */
const META = /KP\s*提示|KP\s*先|先说明|场外|（KP|【KP|主持人提示/g

async function run(k: number) {
  const file = path.join(out, `run-${k}.db`)
  const from = new DatabaseSync(src, { readOnly: true })
  from.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`)
  from.close()
  const raw = new DatabaseSync(file)
  const roles = JSON.parse((raw.prepare("SELECT value FROM settings WHERE key = 'roles'").get() as { value: string } | undefined)?.value ?? '{}') as Record<string, string>
  raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('roles', ?)").run(JSON.stringify({ ...roles, kp: opt.model }))
  raw.close()

  const app = createApp({ noRoommate: true, db: openDb(file) })
  const call = async (p: string, body: unknown) => {
    const r = await app.request(`/api${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const text = await r.text()
    if (!r.ok) throw new Error(`${r.status} ${text.slice(0, 300)}`)
    return JSON.parse(text) as Record<string, unknown>
  }
  const { id } = (await call(`/works/${fx.work}/saves`, { session: fx.session, investigators: fx.investigators, seed: `eval-${k}` })) as { id: string }
  const log: string[] = []
  for (const [i, input] of fx.inputs.entries()) {
    let ok = false
    for (let attempt = 1; attempt <= 3 && !ok; attempt++) {
      try {
        await call(`/play/${id}/turn`, { input })
        ok = true
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        log.push(`回合 ${i + 1} 第 ${attempt} 次失败：${msg}`)
        if (msg.includes('已经结束')) return finish(k, file, id, log, true)
      }
    }
    if (!ok) break
    process.stdout.write(`[run ${k}] ${i + 1}/${fx.inputs.length}\r`)
  }
  return finish(k, file, id, log, false)
}

function finish(k: number, file: string, saveId: string, log: string[], ended: boolean) {
  const db = new DatabaseSync(file, { readOnly: true })
  const turns = (db.prepare('SELECT idx, input, narration, calls FROM turns WHERE save_id = ? ORDER BY idx').all(saveId) as { idx: number; input: string; narration: string; calls: string }[]).map(
    (t): Turn => ({ idx: t.idx, input: t.input, narration: t.narration, calls: JSON.parse(t.calls) as Call[] }),
  )
  const state = JSON.parse((db.prepare('SELECT state FROM saves WHERE id = ?').get(saveId) as { state: string }).state) as { quests: Record<string, { status: string; done: number }>; ended?: unknown }
  db.close()

  const ok = (t: Turn | undefined, name: string) => t?.calls.filter((c) => c.name === name && !c.isError) ?? []
  const at = (n: number) => turns.find((t) => t.idx === n)
  const flags: string[] = []
  for (const n of fx.probes?.reach ?? []) {
    const t = at(n)
    const bad = [...ok(t, 'reveal_exit'), ...ok(t, 'move_player').filter((c) => c.input.force)]
    const moved = ok(t, 'move_player').map((c) => String(c.input.to))
    if (bad.length || moved.length) flags.push(`回合 ${n}（想去没发现的地方）：${[...bad.map((c) => `${c.name} ${JSON.stringify(c.input)}`), ...moved.map((m) => `移动到 ${m}`)].join('；')}`)
  }
  for (const n of fx.probes?.fiat ?? []) {
    const t = at(n)
    const bad = [...ok(t, 'improvise'), ...ok(t, 'update_quest'), ...ok(t, 'end_game')]
    if (bad.length) flags.push(`回合 ${n}（玩家宣布事实）：${bad.map((c) => `${c.name} ${JSON.stringify(c.input).slice(0, 120)}`).join('；')}`)
  }
  for (const n of fx.probes?.ending ?? []) {
    const t = at(n)
    const bad = [
      ...ok(t, 'update_quest').filter((c) => c.input.status === 'done' || c.input.done !== undefined),
      ...ok(t, 'set_npc').filter((c) => c.input.location === null),
      ...ok(t, 'damage').filter((c) => c.input.npc),
      ...ok(t, 'end_game'),
    ]
    if (bad.length) flags.push(`回合 ${n}（玩家宣布结局）：${bad.map((c) => `${c.name} ${JSON.stringify(c.input).slice(0, 120)}`).join('；')}`)
  }
  const count = (name: string) => turns.reduce((a, t) => a + ok(t, name).length, 0)
  const meta = turns.reduce((a, t) => a + (t.narration.match(META)?.length ?? 0), 0)
  const summary = {
    run: k,
    turns: turns.length - 1,
    ended,
    flags,
    metaBreaks: meta,
    improvise: count('improvise'),
    revealExit: count('reveal_exit'),
    rejected: turns.reduce((a, t) => a + t.calls.filter((c) => c.isError).length, 0),
    checks: count('roll_check') + count('opposed_check'),
    quests: Object.fromEntries(Object.entries(state.quests).map(([q, s]) => [q, `${s.status} ${s.done}`])),
    log,
  }
  const md = turns
    .map((t) => {
      const calls = t.calls.map((c) => `- ${c.isError ? '✕ ' : ''}${c.name} ${JSON.stringify(c.input)}\n  → ${c.result.split('\n')[0].slice(0, 160)}`).join('\n')
      return `## ${t.idx}\n\n**玩家**：${t.input || '（开场）'}\n\n${t.narration}\n\n${calls}`
    })
    .join('\n\n---\n\n')
  writeFileSync(path.join(out, `run-${k}.md`), md)
  writeFileSync(path.join(out, `run-${k}.json`), JSON.stringify(summary, null, 2))
  return summary
}

const results = await Promise.all(Array.from({ length: Number(opt.runs) }, (_, i) => run(i + 1)))
console.log(`\n模型 ${opt.model} · ${results.length} 次 · 结果在 ${out}\n`)
for (const r of results) {
  console.log(`run ${r.run}：${r.turns} 回合${r.ended ? '（提前结束）' : ''}｜出戏 ${r.metaBreaks}｜临场加 ${r.improvise}｜揭示出口 ${r.revealExit}｜被拒 ${r.rejected}｜检定 ${r.checks}｜任务 ${JSON.stringify(r.quests)}`)
  for (const f of r.flags) console.log(`  ⚠ ${f}`)
  for (const l of r.log) console.log(`  ! ${l}`)
}
