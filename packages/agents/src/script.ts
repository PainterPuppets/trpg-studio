// run_script：在嵌入的 QuickJS 沙箱里跑 Agent 写的 JavaScript。
// 沙箱里没有网络、文件、Node API，只有：剧本的只读副本 doc、掷骰 roll()、收集修改的 change()、console.log。
// 有时间和内存上限。脚本产生的修改不直接生效，而是变成一份提案，照常要作者接受。
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten'

export const SCRIPT_TIMEOUT_MS = 5000
const MEMORY = 64 * 1024 * 1024
const OUT_CHARS = 20000
const LOG_LINES = 200

export interface ScriptResult {
  ok: boolean
  /** return 的值（JSON） */
  result: unknown
  logs: string[]
  /** change() 收集到的修改，未校验 */
  changes: unknown[]
  error?: string
  ms: number
}

/** 沙箱里预置的辅助函数 */
const PRELUDE = `
const __changes = [];
/** 收集一条修改（格式同 propose_changes 的 changes 里的一项） */
function change(c) { __changes.push(c); return c; }
/** 掷骰："1d100"、"3d6*5"、"2d6+6"、"1d4+1d6" */
function roll(expr) {
  const s = String(expr).replace(/\\s+/g, '');
  const m = /^((?:\\d*d\\d+|\\d+)(?:[+-](?:\\d*d\\d+|\\d+))*)(?:\\*(\\d+))?$/i.exec(s);
  if (!m) throw new Error('roll 的格式是 "3d6"、"2d6+6"、"3d6*5"');
  let total = 0;
  for (const t of m[1].match(/[+-]?[^+-]+/g)) {
    const sign = t[0] === '-' ? -1 : 1;
    const body = t.replace(/^[+-]/, '');
    const d = /^(\\d*)d(\\d+)$/i.exec(body);
    if (d) { const n = Number(d[1] || 1), f = Number(d[2]); for (let i = 0; i < n; i++) total += sign * (1 + Math.floor(Math.random() * f)); }
    else total += sign * Number(body);
  }
  return m[2] ? total * Number(m[2]) : total;
}
`

export async function runScript(code: string, data: Record<string, unknown>, timeoutMs = SCRIPT_TIMEOUT_MS): Promise<ScriptResult> {
  const QuickJS = await getQuickJS()
  const runtime = QuickJS.newRuntime()
  runtime.setMemoryLimit(MEMORY)
  runtime.setMaxStackSize(1024 * 1024)
  const t0 = Date.now()
  runtime.setInterruptHandler(shouldInterruptAfterDeadline(t0 + timeoutMs))
  const vm = runtime.newContext()
  const logs: string[] = []
  try {
    const log = vm.newFunction('log', (...args) => {
      if (logs.length >= LOG_LINES) return
      logs.push(
        args
          .map((a) => {
            const v = vm.dump(a)
            return typeof v === 'string' ? v : JSON.stringify(v)
          })
          .join(' ')
          .slice(0, 1000),
      )
    })
    const con = vm.newObject()
    vm.setProp(con, 'log', log)
    vm.setProp(con, 'error', log)
    vm.setProp(vm.global, 'console', con)
    con.dispose()
    log.dispose()
    for (const [k, v] of Object.entries(data)) {
      const s = vm.newString(JSON.stringify(v))
      vm.setProp(vm.global, `__${k}_json`, s)
      s.dispose()
    }
    const globals = Object.keys(data)
      .map((k) => `const ${k} = JSON.parse(__${k}_json);`)
      .join('\n')
    const wrapped = `${PRELUDE}\n${globals}\nconst __out = (function () {\n${code}\n})();\nJSON.stringify({ result: __out === undefined ? null : __out, changes: __changes })`
    const r = vm.evalCode(wrapped, 'script.js')
    if (r.error) {
      const e = vm.dump(r.error) as { name?: string; message?: string } | string
      r.error.dispose()
      const msg = typeof e === 'string' ? e : `${e?.name ?? 'Error'}: ${e?.message ?? JSON.stringify(e)}`
      const timedOut = Date.now() - t0 >= timeoutMs || /interrupted/i.test(msg)
      return { ok: false, result: null, logs, changes: [], error: timedOut ? `超过 ${timeoutMs / 1000} 秒，被中断了（是不是死循环？）` : msg, ms: Date.now() - t0 }
    }
    const out = JSON.parse(vm.dump(r.value) as string) as { result: unknown; changes: unknown[] }
    r.value.dispose()
    return { ok: true, result: out.result, logs, changes: out.changes, ms: Date.now() - t0 }
  } catch (e) {
    return { ok: false, result: null, logs, changes: [], error: e instanceof Error ? e.message : String(e), ms: Date.now() - t0 }
  } finally {
    vm.dispose()
    runtime.dispose()
  }
}

/** 给模型看的结果：结果 JSON + 日志，过长截断 */
export function formatScriptResult(r: ScriptResult): string {
  const parts: string[] = []
  if (r.logs.length) parts.push(`console 输出：\n${r.logs.join('\n')}`)
  if (r.ok) {
    const json = JSON.stringify(r.result, null, 2) ?? 'null'
    parts.push(`返回值：\n${json.length > OUT_CHARS ? `${json.slice(0, OUT_CHARS)}\n…（截断，共 ${json.length} 字）` : json}`)
  } else parts.push(`出错：${r.error}`)
  parts.push(`（用时 ${r.ms} ms）`)
  return parts.join('\n\n')
}
