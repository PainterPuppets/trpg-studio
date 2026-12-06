// 规则包脚本在嵌入的 QuickJS 里运行：没有网络、文件、Node API，只有引擎给的函数。
// 骰子和随机数都向引擎要（种子随机，记进存档），脚本没法伪造；改变量也要经过引擎的类型检查和上下限。
//
// 脚本里能用的：
//   input                  工具的参数（已按声明校验）
//   game                   { turn, day, minute }（只读）
//   die(n)                 掷一个 n 面骰
//   roll(expr)             「3」「-1」「1d6」「2d6+1」，格式不对会拒绝这次调用
//   player(id?)            调查员（只有一名时可省略 id）：{ id, name, location, vars }
//   players()              所有调查员
//   npc(id)                NPC：{ id, name, location, status, vars }
//   get(owner, key)        读变量；owner 是调查员 id、NPC id 或 'game'
//   set(owner, key, value) 写变量，返回截断后的值
//   emit(event)            记一条事件（检定卡等），event.type 必填
//   effect(e)              执行一个效果（和动作、触发器的效果一样：{ do: 'event', text }、{ do: 'show', page }、{ do: 'move', npc, to }……）
//   reject(message)        拒绝这次调用：什么都不改，原因交给 KP
//   console.log(...)       调试输出（试运行时能看到）
// Math.random 也换成了引擎的随机数。
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten'

import { Rejected } from './errors'

const QuickJS = await getQuickJS()

export const SCRIPT_TIMEOUT_MS = 1000
const MEMORY = 32 * 1024 * 1024

/** 脚本自己出错（语法错误、运行时异常、超时）：和「拒绝」区分开，方便作者排查 */
export class ScriptError extends Error {}

const PRELUDE = `
const __c = (op, ...a) => { const r = __host(op, JSON.stringify(a)); return r === undefined ? undefined : JSON.parse(r) };
function die(n) { return __c('die', n) }
function roll(expr) { return __c('roll', String(expr)) }
function player(id) { return __c('player', id ?? null) }
function players() { return __c('players') }
function npc(id) { return __c('npc', id) }
function get(owner, key) { return __c('get', owner, key) }
function set(owner, key, value) { return __c('set', owner, key, value) }
function emit(event) { __c('emit', event) }
function effect(e) { return __c('effect', e) }
function reject(message) { __c('reject', String(message)); throw new Error(String(message)) }
Math.random = () => __c('random');
const console = { log: (...a) => __c('log', a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')) };
console.error = console.log;
`

export interface Host {
  /** 宿主函数；抛 Rejected 表示拒绝这次调用 */
  call(op: string, args: unknown[]): unknown
}

/**
 * 运行一段脚本：先是共用的 lib，再把 body 包成函数运行，返回它的 return 值。
 * 拒绝 → Rejected；脚本出错 → ScriptError。
 */
export function runSandboxed(opts: { libs: { id: string; code: string }[]; body: string; name: string; globals: Record<string, unknown>; host: Host; timeoutMs?: number }): unknown {
  const timeout = opts.timeoutMs ?? SCRIPT_TIMEOUT_MS
  const rt = QuickJS.newRuntime()
  rt.setMemoryLimit(MEMORY)
  rt.setMaxStackSize(512 * 1024)
  const t0 = Date.now()
  rt.setInterruptHandler(shouldInterruptAfterDeadline(t0 + timeout))
  const vm = rt.newContext()
  let rejection: string | null = null
  try {
    const fn = vm.newFunction('__host', (opH, argsH) => {
      const op = vm.getString(opH)
      const args = JSON.parse(vm.getString(argsH)) as unknown[]
      try {
        const r = opts.host.call(op, args)
        return r === undefined ? vm.undefined : vm.newString(JSON.stringify(r))
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        if (e instanceof Rejected) rejection ??= msg
        return { error: vm.newError(msg) }
      }
    })
    vm.setProp(vm.global, '__host', fn)
    fn.dispose()
    for (const [k, v] of Object.entries(opts.globals)) {
      const h = vm.newString(JSON.stringify(v ?? null))
      vm.setProp(vm.global, `__g_${k}`, h)
      h.dispose()
    }
    const globals = Object.keys(opts.globals).map((k) => `const ${k} = JSON.parse(__g_${k});`).join('\n')
    const libs = opts.libs.map((l) => `// ---- lib ${l.id} ----\n${l.code}`).join('\n')
    const src = `${PRELUDE}\n${globals}\n${libs}\nconst __out = (function () {\n${opts.body}\n})();\n__out === undefined ? null : JSON.stringify(__out)`
    const r = vm.evalCode(src, `${opts.name}.js`)
    if (rejection) {
      if (r.error) r.error.dispose()
      else r.value.dispose()
      throw new Rejected(rejection)
    }
    if (r.error) {
      const e = vm.dump(r.error) as { name?: string; message?: string } | string
      r.error.dispose()
      const msg = typeof e === 'string' ? e : `${e?.name ?? 'Error'}: ${e?.message ?? JSON.stringify(e)}`
      if (Date.now() - t0 >= timeout || /interrupted/i.test(msg)) throw new ScriptError(`脚本「${opts.name}」超过 ${timeout} ms，被中断了（是不是死循环？）`)
      throw new ScriptError(`脚本「${opts.name}」出错：${msg}`)
    }
    const out = vm.dump(r.value) as string | null
    r.value.dispose()
    return out === null ? undefined : JSON.parse(out)
  } finally {
    vm.dispose()
    rt.dispose()
  }
}

/** 只编译不运行：保存时检查语法 */
export function compileError(code: string, name: string, wrap = true): string | null {
  const vm = QuickJS.newContext()
  try {
    const r = vm.evalCode(wrap ? `(function () {\n${code}\n})` : code, `${name}.js`, { compileOnly: true })
    if (r.error) {
      const e = vm.dump(r.error) as { message?: string } | string
      r.error.dispose()
      return typeof e === 'string' ? e : (e?.message ?? '语法错误')
    }
    r.value.dispose()
    return null
  } finally {
    vm.dispose()
  }
}
