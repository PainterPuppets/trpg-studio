import { expandParts } from '@trpg/schema'

// 页面沙箱：作品里的页面 HTML → iframe srcdoc。
// iframe 用 sandbox="allow-scripts allow-forms"：不同源，读不到编辑器、cookie 和接口；allow-forms 只是让 submit 事件能触发，真正的提交被 CSP 的 form-action 挡住。CSP 也禁止联网，
// 页面只能通过注入的 studio 对象（postMessage 桥）和外面打交道。素材写 asset:<id>，这里换成真实地址。

export interface StageState {
  vars: Record<string, unknown>
  items: string[]
  done: string[]
  turn: number
  /** 游戏时间：第几天、「23:05」 */
  day?: number
  time?: string
  /** 每个对话页一条消息线：{ page, name, npcName, last, unread, typing }（联系人列表用） */
  threads?: { page: string; name: string; npc: string | null; npcName: string | null; last: string; unread: number; typing: boolean }[]
  /** 人所在地点的场景页 */
  scene?: string | null
  /** 此刻和玩家在同一个地点的人（面对面能说话的） */
  present?: { id: string; name: string }[]
  /** 玩家角色所在的地点 */
  here?: { id: string; name: string } | null
  /** 每个 NPC：玩家眼里的叫法、在哪、玩家看得到的变量（规则里 scope 为 npc、visibility 为 player 的） */
  npcs?: Record<string, { name: string; location: string | null; vars: Record<string, unknown> }>
  /** 变量 id → 显示名 */
  varNames?: Record<string, string>
}
export interface ChatMsg {
  id: string
  /** narration：面对面时的动作、环境描写（不是谁说的话） */
  role: 'user' | 'npc' | 'notice' | 'narration'
  text: string
  /** 谁说的（npc 消息）：群聊、面对面时每条不一样 */
  from?: { id: string; name: string } | null
  streaming?: boolean
  /** 这个页面打开之后才到的消息（打开时已有的历史是 false）。页面可以只给它们做逐条出现的效果 */
  fresh?: boolean
}
export interface FrameInit {
  page: string
  kind: 'chat' | 'scene' | 'part'
  state: StageState
  assets: Record<string, string>
  npc: { id: string; name: string } | null
  /** 页面名（群聊的群名） */
  title?: string
  /** 群聊成员 */
  members?: { id: string; name: string }[]
  /** play：玩家在玩；edit：编辑器预览，点元素是「选中」而不是执行 */
  mode: 'play' | 'edit'
  /** 对话页：打开时已有的消息。页面脚本一开始就能读到历史，不用等第一次 change */
  chat?: { messages: ChatMsg[]; busy: boolean }
}

/** 对话页没写 HTML 时用的默认聊天外壳（作者或 Agent 可以整页重写成自己的样子） */
export const DEFAULT_CHAT_HTML = `<style>
  :root { --bg:#f3f1ee; --me:#ffd977; --them:#ffffff; --ink:#1f1d1a; --sub:#8a847b; --accent:#ff7a59; }
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--ink); font:15px/1.5 -apple-system, "PingFang SC", "Noto Sans SC", sans-serif; }
  .app { display:flex; flex-direction:column; height:100%; }
  header { display:flex; align-items:center; gap:10px; padding:12px 14px; background:#fff; border-bottom:1px solid #e6e1da; }
  .av { width:36px; height:36px; border-radius:50%; background:linear-gradient(135deg,#ff9a76,#ffcf71); display:grid; place-items:center; color:#fff; font-weight:600; }
  header b { display:block; font-size:15px; } header small { color:var(--sub); font-size:12px; }
  .log { flex:1; overflow:auto; padding:14px 12px; display:flex; flex-direction:column; gap:8px; }
  .msg { max-width:78%; padding:8px 12px; border-radius:16px; white-space:pre-wrap; word-break:break-word; box-shadow:0 1px 1px rgba(0,0,0,.04); }
  .npc { align-self:flex-start; background:var(--them); border-top-left-radius:4px; }
  .user { align-self:flex-end; background:var(--me); border-top-right-radius:4px; }
  .notice { align-self:center; font-size:12px; color:var(--sub); background:#e9e5df; border-radius:999px; padding:3px 12px; }
  .narration { align-self:center; max-width:88%; font-size:13px; color:var(--sub); font-style:italic; text-align:center; }
  .who { align-self:flex-start; font-size:12px; color:var(--sub); margin:2px 0 -4px 6px; }
  .typing { align-self:flex-start; color:var(--sub); font-size:13px; padding:4px 8px; }
  form { display:flex; gap:8px; padding:10px 12px calc(10px + env(safe-area-inset-bottom)); background:#fff; border-top:1px solid #e6e1da; }
  input { flex:1; border:1px solid #e1dbd2; border-radius:20px; padding:9px 14px; font:inherit; background:#faf8f5; }
  button { border:0; border-radius:20px; padding:0 16px; background:var(--accent); color:#fff; font:inherit; font-weight:600; }
  button:disabled { opacity:.45; }
</style>
<div class="app">
  <header><div class="av" id="av"></div><div><b id="name"></b><small>私信</small></div></header>
  <div class="log" id="log"></div>
  <form id="f"><input id="t" placeholder="发消息…" autocomplete="off"><button id="send" data-el="send">发送</button></form>
</div>
<script>
  const log = document.getElementById('log'), t = document.getElementById('t'), send = document.getElementById('send')
  const title = studio.chat.npc ? studio.chat.npc.name : studio.chat.title || ''
  document.getElementById('name').textContent = title
  document.getElementById('av').textContent = title ? title[0] : '?'
  if (studio.chat.group) document.querySelector('header small').textContent = studio.chat.members.map((x) => x.name).join('、')
  function draw() {
    log.innerHTML = ''
    let last = null
    for (const m of studio.chat.messages) {
      // 群聊：换人说话时在气泡上面写名字
      if (m.role === 'npc' && m.from && studio.chat.group && (!last || last.role !== 'npc' || !last.from || last.from.id !== m.from.id)) { const w = document.createElement('div'); w.className = 'who'; w.textContent = m.from.name; log.appendChild(w) }
      const d = document.createElement('div'); d.className = m.role === 'narration' ? 'narration' : 'msg ' + m.role; d.textContent = m.text; log.appendChild(d)
      last = m
    }
    if (studio.chat.busy && !studio.chat.messages.some((m) => m.streaming)) { const d = document.createElement('div'); d.className = 'typing'; d.textContent = '对方正在输入…'; log.appendChild(d) }
    send.disabled = studio.chat.busy
    log.scrollTop = log.scrollHeight
  }
  studio.chat.on('change', draw); draw()
  document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); const v = t.value.trim(); if (!v || studio.chat.busy) return; t.value = ''; studio.chat.send(v) })
</script>`

/** 叙述界面的页面 id：所在地点没有画面、也没打开什么时显示它 */
export const NARRATIVE_PAGE = '@narrative'

/** 平台内置的叙述界面：主持人的叙述 + 输入框，顶上是地点、时间和玩家看得到的数值 */
export const DEFAULT_NARRATIVE_HTML = `<style>
  :root { --bg:#16181b; --ink:#e9e4da; --sub:#9a948a; --line:#2b2e33; --me:#c9a45c; }
  * { box-sizing: border-box; }
  html, body { margin:0; height:100%; background:var(--bg); color:var(--ink); font:15px/1.75 "Songti SC", "Noto Serif SC", serif; }
  .app { display:flex; flex-direction:column; height:100%; }
  header { padding:14px 18px 10px; border-bottom:1px solid var(--line); font:13px/1.5 -apple-system, "PingFang SC", sans-serif; color:var(--sub); }
  header b { color:var(--ink); font-size:16px; margin-right:8px; }
  .vars { margin-top:4px; display:flex; flex-wrap:wrap; gap:4px 12px; }
  .log { flex:1; overflow:auto; padding:16px 18px; }
  .log p { margin:0 0 14px; white-space:pre-wrap; }
  .log .user { color:var(--me); font-family:-apple-system, "PingFang SC", sans-serif; font-size:14px; border-left:2px solid var(--me); padding-left:10px; }
  .log .who { color:var(--me); font-weight:600; margin-right:4px; }
  .log .notice { color:var(--sub); font-size:13px; text-align:center; }
  .typing { color:var(--sub); font-size:13px; padding:0 18px 8px; }
  form { display:flex; gap:8px; padding:10px 12px calc(10px + env(safe-area-inset-bottom)); border-top:1px solid var(--line); }
  input { flex:1; border:1px solid var(--line); border-radius:10px; padding:10px 12px; font:15px -apple-system, "PingFang SC", sans-serif; background:#1e2125; color:var(--ink); }
  button { border:0; border-radius:10px; padding:0 16px; background:var(--me); color:#1a1a1a; font:600 15px -apple-system, "PingFang SC", sans-serif; }
  button:disabled { opacity:.45; }
</style>
<div class="app">
  <header><b id="place"></b><span id="time"></span><div class="vars" id="vars"></div></header>
  <div class="log" id="log"></div>
  <div class="typing" id="typing" hidden>……</div>
  <form id="f"><input id="t" placeholder="你要做什么？" autocomplete="off"><button id="send" data-el="send">行动</button></form>
</div>
<script>
  const log = document.getElementById('log'), t = document.getElementById('t'), send = document.getElementById('send')
  function head() {
    const s = studio.state
    document.getElementById('place').textContent = s.here ? s.here.name : ''
    document.getElementById('time').textContent = s.day ? '第' + s.day + '天 ' + (s.time || '') : ''
    const v = document.getElementById('vars'); v.innerHTML = ''
    for (const [k, x] of Object.entries(s.vars || {})) { if (typeof x === 'object' || !(s.varNames && k in s.varNames)) continue; const d = document.createElement('span'); d.textContent = (s.varNames && s.varNames[k] || k) + ' ' + (x === true ? '✓' : x === false ? '—' : x); v.appendChild(d) }
  }
  function draw() {
    log.innerHTML = ''
    for (const m of studio.chat.messages) {
      const d = document.createElement('p'); d.className = m.role
      if (m.role === 'npc' && m.from) { const w = document.createElement('span'); w.className = 'who'; w.textContent = m.from.name + '：'; d.appendChild(w) }
      d.appendChild(document.createTextNode(m.text)); log.appendChild(d)
    }
    document.getElementById('typing').hidden = !(studio.chat.busy && !studio.chat.messages.some((m) => m.streaming))
    send.disabled = studio.chat.busy
    log.scrollTop = log.scrollHeight
  }
  studio.on('state', head); head()
  studio.chat.on('change', draw); draw()
  document.getElementById('f').addEventListener('submit', (e) => { e.preventDefault(); const v = t.value.trim(); if (!v || studio.chat.busy) return; t.value = ''; studio.chat.send(v) })
</script>`

/** 注入页面的 studio 对象（字符串形式，在 iframe 里运行） */
const SDK = String.raw`(() => {
  const INIT = window.__STUDIO_INIT__
  const L = { state: [], change: [] }
  let seq = 0
  const waits = new Map()
  const post = (m) => parent.postMessage(Object.assign({ __studio: 1 }, m), '*')
  const studio = {
    page: INIT.page, kind: INIT.kind, mode: INIT.mode, state: INIT.state, assets: INIT.assets,
    on(ev, fn) { (L[ev] = L[ev] || []).push(fn); return () => { L[ev] = L[ev].filter((f) => f !== fn) } },
    // studio.act('feed', { who: 'mom' })：带参数的动作；第二个参数是字符串时是元素 id（旧写法）
    act(action, a2, a3) {
      const args = a2 && typeof a2 === 'object' ? a2 : undefined
      const el = typeof a2 === 'string' ? a2 : typeof a3 === 'string' ? a3 : undefined
      return new Promise((res) => {
        if (INIT.mode === 'edit') return res({ ok: false, reason: '编辑预览里不执行动作' })
        const id = ++seq; waits.set(id, res); post({ type: 'act', id, action: String(action), el, args })
      })
    },
    // 页面 id（打开）、地点 id（走过去）；null 或不写 = 收起，回到所在地点的画面
    goto(page) { if (INIT.mode !== 'edit') post({ type: 'goto', page: page == null ? null : String(page) }) },
    close() { studio.goto(null) },
    asset(id) { return INIT.assets[id] || '' },
    chat: {
      npc: INIT.npc, title: INIT.title || '', group: !!(INIT.members && INIT.members.length), members: INIT.members || [],
      messages: INIT.chat ? INIT.chat.messages : [], busy: INIT.chat ? INIT.chat.busy : false,
      send(text) { if (INIT.mode !== 'edit' && String(text).trim()) post({ type: 'send', text: String(text) }) },
      on(ev, fn) { return studio.on(ev === 'message' || ev === 'stream' ? 'change' : ev, fn) },
    },
  }
  window.studio = studio
  if (INIT.mode === 'edit') document.documentElement.classList.add('studio-edit')
  // 页面刚打开时按当前状态初始化（比如「已放下」直接显示夜宵），这期间的 CSS 过渡不播，
  // 否则每次进页面都会把「从初始样式变到当前状态」演一遍。外面推来第一份状态、画完两帧后放开
  document.documentElement.classList.add('studio-boot')
  let booted = false
  const boot = () => { if (booted) return; booted = true; requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('studio-boot'))) }
  setTimeout(boot, 600)
  const emit = (ev, x) => (L[ev] || []).forEach((f) => { try { f(x) } catch (e) { console.error(e) } })
  addEventListener('message', (e) => {
    if (e.source !== parent || !e.data || !e.data.__studio) return
    const m = e.data
    if (m.type === 'state') { studio.state = m.state; emit('state', m.state); refresh(); boot() }
    if (m.type === 'chat') { studio.chat.messages = m.messages; studio.chat.busy = m.busy; emit('change', studio.chat) }
    if (m.type === 'result') { const r = waits.get(m.id); waits.delete(m.id); if (r) r({ ok: m.ok, reason: m.reason }) }
    if (m.type === 'highlight') mark(m.el)
  })
  // 标了 data-action / data-goto 的元素：平台统一接管点击。编辑预览里点 data-el 是选中
  const truthy = (v) => v !== undefined && v !== false && v !== 0 && v !== '' && v !== null
  function refresh() {
    for (const el of document.querySelectorAll('[data-action]')) el.classList.toggle('studio-done', studio.state.done.includes(el.dataset.action) && !argsOf(el))
    for (const el of document.querySelectorAll('[data-show-if]')) el.hidden = !truthy(cond(el.dataset.showIf))
    for (const el of document.querySelectorAll('[data-hide-if]')) el.hidden = truthy(cond(el.dataset.hideIf))
  }
  // data-show-if="snack_delivered" / "!snack_delivered" / 动作 id / "food<3" / "npc.mom.hunger>=60"：按状态显示
  function val(k) {
    const s = studio.state
    const p = k.split('.')
    if (p[0] === 'npc' && p.length === 3) { const n = (s.npcs || {})[p[1]]; return n ? n.vars[p[2]] : undefined }
    const key = p.length === 2 && (p[0] === 'player' || p[0] === 'game') ? p[1] : k
    return s.done.includes(key) || s.vars[key]
  }
  function cond(expr) {
    const m = expr.trim().match(/^(!?)([\w.{}-]+)\s*(<=|>=|!=|=|<|>)?\s*(.*)$/)
    if (!m) return false
    const v = val(m[2])
    if (!m[3]) return m[1] ? !truthy(v) : v
    const r = m[4] === 'true' ? true : m[4] === 'false' ? false : m[4] !== '' && !isNaN(Number(m[4])) ? Number(m[4]) : m[4]
    const ok = m[3] === '=' ? v === r : m[3] === '!=' ? v !== r : typeof v === 'number' && typeof r === 'number' && (m[3] === '<' ? v < r : m[3] === '<=' ? v <= r : m[3] === '>' ? v > r : v >= r)
    return m[1] ? !ok : ok
  }
  // data-arg-who="mom" → { who: 'mom' }
  function argsOf(el) {
    const out = {}
    for (const [k, v] of Object.entries(el.dataset)) if (k.startsWith('arg') && k.length > 3) out[k[3].toLowerCase() + k.slice(4)] = v
    return Object.keys(out).length ? out : undefined
  }
  let marked = null
  function mark(id) {
    if (marked) marked.classList.remove('studio-selected')
    marked = id ? document.querySelector('[data-el="' + CSS.escape(id) + '"]') : null
    if (marked) { marked.classList.add('studio-selected'); marked.scrollIntoView({ block: 'nearest' }) }
  }
  document.addEventListener('click', async (e) => {
    const t = e.target instanceof Element ? e.target : null
    if (!t) return
    if (INIT.mode === 'edit') {
      const el = t.closest('[data-el]')
      e.preventDefault(); e.stopPropagation()
      mark(el ? el.dataset.el : null)
      post({ type: 'select', el: el ? el.dataset.el : null, part: el && el.dataset.part ? el.dataset.part : null, tag: el ? el.tagName.toLowerCase() : null, text: el ? (el.textContent || '').trim().slice(0, 40) : '' })
      return
    }
    const a = t.closest('[data-action]'), g = t.closest('[data-goto]')
    if (a) {
      e.preventDefault()
      if (a.dataset.busy) return
      a.dataset.busy = '1'
      const args = argsOf(a)
      const r = await (args ? studio.act(a.dataset.action, args, a.dataset.el) : studio.act(a.dataset.action, a.dataset.el))
      delete a.dataset.busy
      a.dispatchEvent(new CustomEvent('studio:result', { detail: r, bubbles: true }))
      if (!r.ok) toast(r.reason)
    } else if (g) { e.preventDefault(); studio.goto(g.dataset.goto || null) }
  }, true)
  function toast(text) {
    const d = document.createElement('div'); d.className = 'studio-toast'; d.textContent = text; document.body.appendChild(d)
    setTimeout(() => d.remove(), 2600)
  }
  addEventListener('DOMContentLoaded', () => { refresh(); post({ type: 'ready' }) })
  addEventListener('error', (e) => post({ type: 'error', message: String(e.message || e) }))
})()`

const BASE_CSS = `[data-action],[data-goto]{cursor:pointer}[hidden]{display:none!important}
.studio-boot *,.studio-boot *::before,.studio-boot *::after{transition:none!important}
.studio-toast{position:fixed;left:50%;bottom:72px;transform:translateX(-50%);background:rgba(20,20,20,.86);color:#fff;padding:8px 14px;border-radius:10px;font:13px/1.4 system-ui,sans-serif;z-index:2147483647;max-width:80%;text-align:center}
.studio-edit [data-el]{outline:1px dashed rgba(127,209,189,.55);outline-offset:1px}
.studio-edit [data-el]:hover{outline:2px solid rgba(127,209,189,.9)}
.studio-selected{outline:3px solid #c9a45c!important;outline-offset:2px}`

const esc = (s: string) => s.replace(/</g, '\\u003c')

/** 页面 HTML → 完整的 srcdoc。origin：素材和库的来源（CSP 只放行它）；parts：作品里的页面片段（id → HTML），先把引用展开 */
export function buildSrcdoc(html: string, init: FrameInit, origin: string, parts: Record<string, string> = {}): string {
  const body = (expandParts(html, parts).trim() || (init.kind === 'chat' ? DEFAULT_CHAT_HTML : '<p style="padding:24px;color:#888">（这个页面还是空的）</p>')).replace(/asset:([a-z0-9][a-z0-9_-]*)/g, (m, id: string) => (init.assets[id] ? origin + init.assets[id] : m))
  const csp = `default-src 'none'; script-src 'unsafe-inline' ${origin}; style-src 'unsafe-inline' ${origin}; img-src ${origin} data: blob:; media-src ${origin} data:; font-src ${origin} data:; connect-src 'none'; form-action 'none'`
  const importmap = JSON.stringify({ imports: { preact: `${origin}/api/vendor/preact.mjs`, 'preact/hooks': `${origin}/api/vendor/preact-hooks.mjs`, htm: `${origin}/api/vendor/htm.mjs` } })
  const assets = Object.fromEntries(Object.entries(init.assets).map(([k, v]) => [k, origin + v]))
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>${BASE_CSS}</style><script type="importmap">${importmap}</script><script>window.__STUDIO_INIT__=${esc(JSON.stringify({ ...init, assets }))};${SDK}</script>`
  const full = /<html[\s>]/i.test(body) ? body : `<!doctype html><html><head></head><body>${body}</body></html>`
  return /<head(\s[^>]*)?>/i.test(full) ? full.replace(/<head(\s[^>]*)?>/i, (m) => `${m}${head}`) : full.replace(/<html(\s[^>]*)?>/i, (m) => `${m}<head>${head}</head>`)
}
