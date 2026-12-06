// 持久化：作品主线版本（不可变）、会话（自带草稿）、Agent 提案、试玩存档与回合。
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { migrateState } from '@trpg/runtime'
import { applyChanges, type Change, ChangeError, conflictKey, diffDocs, type Drift, staleFor, inverseChanges, type EntityDiff, type FileIssue, type FileTree, merge3, parseModule, type Resolution, serializeModule, WorldDoc } from '@trpg/schema'
import { ensureRules } from '@trpg/schema/seed'

/** 读出来的文档：旧作品（规则写死在引擎里的时候存的）补上 CoC 7 版规则包 */
const loadDoc = (json: string): WorldDoc => ensureRules(WorldDoc.parse(JSON.parse(json)))

const SCHEMA = `
CREATE TABLE IF NOT EXISTS works (id TEXT PRIMARY KEY, title TEXT NOT NULL, head INTEGER NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS versions (
  work_id TEXT NOT NULL REFERENCES works(id), version INTEGER NOT NULL, parent INTEGER,
  doc TEXT NOT NULL, author TEXT NOT NULL, message TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (work_id, version)
);
CREATE TRIGGER IF NOT EXISTS versions_no_update BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id), title TEXT NOT NULL,
  base_version INTEGER NOT NULL, draft TEXT, edits INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('open','merged','discarded')), merged_version INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL REFERENCES sessions(id),
  role TEXT NOT NULL, content TEXT NOT NULL, reads TEXT, changeset_id TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS changesets (
  id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), summary TEXT NOT NULL,
  changes TEXT NOT NULL, diff TEXT NOT NULL, decisions TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','partial','rejected')), created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saves (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id), label TEXT NOT NULL,
  version INTEGER NOT NULL, session_id TEXT, doc TEXT NOT NULL, state TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS turns (
  save_id TEXT NOT NULL REFERENCES saves(id), idx INTEGER NOT NULL, player TEXT, input TEXT NOT NULL,
  narration TEXT NOT NULL, events TEXT NOT NULL, calls TEXT NOT NULL, context TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (save_id, idx)
);
`

/** play = 首页「开始」的玩家界面；test = 编辑器里的试玩 */
export type SaveMode = 'play' | 'test'

export class Conflict extends Error {
  constructor(message: string, public detail?: unknown) {
    super(message)
  }
}
export class NotFound extends Error {}
/** 导入的文件夹有错误：带文件和行号 */
export class ImportError extends Error {
  constructor(public issues: FileIssue[]) {
    super(`导入失败：${issues.filter((i) => i.level === 'error').length} 个错误`)
  }
}

const now = () => new Date().toISOString()
const HOW = { changed: '在提案之后被改过', removed: '在提案之后被删掉了', added: '在提案之后被新建了' } as const
export const driftLabel = (d: Drift) => `${d.name}${d.field === '*' ? '' : ` 的 ${d.field}`}${HOW[d.how]}`
/** 对话标题：取第一条消息，去掉引用和模式前缀 */
export function threadTitle(raw: string) {
  const t = raw
    .replace(/^【[\s\S]*?】\n\n/, '')
    .replace(/^（[^）]{0,30}）/, '')
    .replace(/\s+/g, ' ')
    .trim()
  return (t.length > 24 ? `${t.slice(0, 24)}…` : t) || '新对话'
}
export interface AttachmentInfo {
  id: string
  name: string
  kind: string
  size: number
  chars: number
  /** PDF 页数；其余是 0 */
  pages: number
  mediaType: string
  truncated: boolean
}
export interface ThreadRow {
  id: string
  session_id: string
  title: string
  created_at: string
  updated_at: string
}
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`

export type Db = ReturnType<typeof openDb>

export interface TurnInput {
  player: string | null
  input: string
  narration: string
  events: unknown
  calls: unknown
  context: unknown
  /** 玩家看到的消息分片（按发生顺序的文字和事件） */
  parts?: unknown[]
}

export interface SessionRow {
  id: string
  work_id: string
  title: string
  base_version: number
  draft: string | null
  edits: number
  status: 'open' | 'merged' | 'discarded'
  merged_version: number | null
  created_at: string
  updated_at: string
}
export interface ChangesetRow {
  id: string
  session_id: string
  summary: string
  changes: Change[]
  diff: EntityDiff[]
  decisions: Record<number, 'accepted' | 'rejected'> | null
  status: 'pending' | 'accepted' | 'partial' | 'rejected'
  /** 自动模式下提出即接受 */
  auto: boolean
  /** 已撤回（撤回后状态保持 accepted / partial，只是这个标记） */
  undone: boolean
  /** 还能撤回：接受过、没撤回过 */
  undoable: boolean
  /** 提出时草稿里要改的字段的值（旧提案没有） */
  base: Record<string, string | null> | null
  /** 没通过校验：原因（这种提案状态是 rejected，从没进过草稿） */
  error: string | null
  created_at: string
}

export function openDb(file = process.env.TRPG_DB ?? path.resolve(import.meta.dirname, '../../../data/studio.db')) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)
  // 回合表的新列：state = 这一回合结束后的状态快照（回退、重新生成用），parts = 玩家看到的消息分片，edited = 叙述被改过
  const cols = new Set((db.prepare('PRAGMA table_info(turns)').all() as { name: string }[]).map((c) => c.name))
  if (!cols.has('state')) db.exec('ALTER TABLE turns ADD COLUMN state TEXT')
  if (!cols.has('parts')) db.exec('ALTER TABLE turns ADD COLUMN parts TEXT')
  if (!cols.has('edited')) db.exec('ALTER TABLE turns ADD COLUMN edited INTEGER NOT NULL DEFAULT 0')
  // 版本的存盘形式是文件夹（路径 → 文本）；doc 是从它解析出来的缓存。旧版本没有 files，用时现生成
  const vcols = new Set((db.prepare('PRAGMA table_info(versions)').all() as { name: string }[]).map((c) => c.name))
  // 提案：自动接受、撤回（undo = 接受时算好的反向修改）
  const ccols = new Set((db.prepare('PRAGMA table_info(changesets)').all() as { name: string }[]).map((c) => c.name))
  if (!ccols.has('auto')) db.exec('ALTER TABLE changesets ADD COLUMN auto INTEGER NOT NULL DEFAULT 0')
  if (!ccols.has('undo')) db.exec('ALTER TABLE changesets ADD COLUMN undo TEXT')
  if (!ccols.has('undone')) db.exec('ALTER TABLE changesets ADD COLUMN undone INTEGER NOT NULL DEFAULT 0')
  // 提案的基线（提出时草稿里这些字段的值，接受时对比）和没通过校验的原因（这种提案直接记为 rejected，作者能看到）
  if (!ccols.has('base')) db.exec('ALTER TABLE changesets ADD COLUMN base TEXT')
  if (!ccols.has('error')) db.exec('ALTER TABLE changesets ADD COLUMN error TEXT')
  if (!vcols.has('files')) db.exec('ALTER TABLE versions ADD COLUMN files TEXT')
  // 对话：同一个工作区（草稿）里可以有多段和 Agent 的对话，像 Claude Code 里同一个仓库开多个会话
  db.exec(`CREATE TABLE IF NOT EXISTS threads (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), title TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0
  )`)
  const mcols = new Set((db.prepare('PRAGMA table_info(messages)').all() as { name: string }[]).map((c) => c.name))
  if (!mcols.has('thread_id')) db.exec('ALTER TABLE messages ADD COLUMN thread_id TEXT')
  // 消息带的附件（id 列表）
  if (!mcols.has('attachments')) db.exec('ALTER TABLE messages ADD COLUMN attachments TEXT')
  // 附件：上传时提取好的纯文本。挂在工作区上，同一个剧本的各段对话都能引用
  db.exec(`CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), name TEXT NOT NULL, kind TEXT NOT NULL,
    size INTEGER NOT NULL, chars INTEGER NOT NULL, truncated INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL, created_at TEXT NOT NULL
  )`)
  // 图片、PDF 的原件（模型能看就直接给它看）
  const acols = new Set((db.prepare('PRAGMA table_info(attachments)').all() as { name: string }[]).map((c) => c.name))
  if (!acols.has('data')) db.exec('ALTER TABLE attachments ADD COLUMN data BLOB')
  if (!acols.has('pages')) db.exec('ALTER TABLE attachments ADD COLUMN pages INTEGER NOT NULL DEFAULT 0')
  if (!acols.has('media_type')) db.exec("ALTER TABLE attachments ADD COLUMN media_type TEXT NOT NULL DEFAULT 'text/plain'")
  // 旧数据：每个会话已有的消息归成一段对话
  for (const r of db.prepare('SELECT session_id, MIN(created_at) AS first, MAX(created_at) AS last FROM messages WHERE thread_id IS NULL GROUP BY session_id').all() as { session_id: string; first: string; last: string }[]) {
    const tid = newId('t')
    const firstUser = db.prepare("SELECT content FROM messages WHERE session_id = ? AND thread_id IS NULL AND role = 'user' ORDER BY id LIMIT 1").get(r.session_id) as { content: string } | undefined
    db.prepare('INSERT INTO threads (id, session_id, title, created_at, updated_at) VALUES (?,?,?,?,?)').run(tid, r.session_id, threadTitle(firstUser?.content ?? '之前的对话'), r.first, r.last)
    db.prepare('UPDATE messages SET thread_id = ? WHERE session_id = ? AND thread_id IS NULL').run(tid, r.session_id)
  }
  // 上下文压缩：助手消息带上这一轮的工具调用和结果（回放给模型）；太长的工具输出另存，模型按 id 读回
  if (!mcols.has('trace')) db.exec('ALTER TABLE messages ADD COLUMN trace TEXT')
  // 助手向作者提的问题（ask_author）：{ question, options }，界面显示成问题卡
  if (!mcols.has('ask')) db.exec('ALTER TABLE messages ADD COLUMN ask TEXT')
  db.exec(`CREATE TABLE IF NOT EXISTS tool_outputs (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT NOT NULL, content TEXT NOT NULL, created_at TEXT NOT NULL
  )`)
  // 试玩的「前情提要」：更早回合的交接摘要，upto = 总结到第几回合（含）
  const scols = new Set((db.prepare('PRAGMA table_info(saves)').all() as { name: string }[]).map((c) => c.name))
  if (!scols.has('recap')) db.exec('ALTER TABLE saves ADD COLUMN recap TEXT')
  // 每个 NPC 在别处经历过的对话压成的见闻摘要：{ [npc]: { text, upto } }
  if (!scols.has('npc_recaps')) db.exec('ALTER TABLE saves ADD COLUMN npc_recaps TEXT')
  // 编辑 Agent 试玩开的局：不出现在作者的存档列表里，Agent 也只能接着玩自己开的局
  if (!scols.has('by_agent')) db.exec('ALTER TABLE saves ADD COLUMN by_agent INTEGER NOT NULL DEFAULT 0')
  // play = 从首页「开始」玩的局（玩家界面，首页能接着玩）；test = 编辑器里开的试玩（带创作者视角）。旧存档都算试玩
  if (!scols.has('mode')) db.exec("ALTER TABLE saves ADD COLUMN mode TEXT NOT NULL DEFAULT 'test'")
  // 被重新生成或回退掉的回合不删，挪到这里
  db.exec(`CREATE TABLE IF NOT EXISTS turns_archive (
    save_id TEXT NOT NULL, idx INTEGER NOT NULL, player TEXT, input TEXT NOT NULL, narration TEXT NOT NULL,
    events TEXT NOT NULL, calls TEXT NOT NULL, context TEXT, created_at TEXT NOT NULL,
    state TEXT, parts TEXT, edited INTEGER NOT NULL DEFAULT 0, archived_at TEXT NOT NULL, reason TEXT NOT NULL
  )`)

  // 素材的本体：按内容 hash 存一份，作品里只记 hash（版本、草稿、存档都只存元信息）
  db.exec(`CREATE TABLE IF NOT EXISTS blobs (hash TEXT PRIMARY KEY, mime TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL)`)
  // 场景动作记录：玩家在页面上点了什么、引擎执行了还是拒绝了（创作者视角看）
  db.exec(`CREATE TABLE IF NOT EXISTS action_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, save_id TEXT NOT NULL, after_turn INTEGER NOT NULL, page TEXT, element TEXT,
    action TEXT NOT NULL, ok INTEGER NOT NULL, detail TEXT NOT NULL, created_at TEXT NOT NULL
  )`)

  const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE')
    try {
      const r = fn()
      db.exec('COMMIT')
      return r
    } catch (e) {
      db.exec('ROLLBACK')
      throw e
    }
  }
  type Arg = string | number | null | Uint8Array
  const one = <T>(sql: string, ...args: Arg[]) => db.prepare(sql).get(...args) as T | undefined
  const all = <T>(sql: string, ...args: Arg[]) => db.prepare(sql).all(...args) as T[]
  const attachmentInfo = (id: string): AttachmentInfo | null => {
    const r = one<Omit<AttachmentInfo, 'truncated'> & { truncated: number }>('SELECT id, name, kind, size, chars, pages, media_type AS mediaType, truncated FROM attachments WHERE id = ?', id)
    return r ? { ...r, truncated: !!r.truncated } : null
  }
  const run = (sql: string, ...args: Arg[]) => db.prepare(sql).run(...args)

  const insertTurn = (saveId: string, t: TurnInput, state: unknown) => {
    const idx = one<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE save_id = ?', saveId)?.n ?? 0
    run(
      'INSERT INTO turns (save_id, idx, player, input, narration, events, calls, context, created_at, state, parts, edited) VALUES (?,?,?,?,?,?,?,?,?,?,?,0)',
      saveId, idx, t.player, t.input, t.narration, JSON.stringify(t.events), JSON.stringify(t.calls), JSON.stringify(t.context ?? null), now(), JSON.stringify(state), t.parts ? JSON.stringify(t.parts) : null,
    )
    run('UPDATE saves SET state = ?, updated_at = ? WHERE id = ?', JSON.stringify(state), now(), saveId)
    return idx
  }
  const archiveFrom = (saveId: string, idx: number, reason: string) => {
    run(
      'INSERT INTO turns_archive (save_id, idx, player, input, narration, events, calls, context, created_at, state, parts, edited, archived_at, reason) SELECT save_id, idx, player, input, narration, events, calls, context, created_at, state, parts, edited, ?, ? FROM turns WHERE save_id = ? AND idx >= ?',
      now(), reason, saveId, idx,
    )
    run('DELETE FROM turns WHERE save_id = ? AND idx >= ?', saveId, idx)
  }

  const work = (id: string) => {
    const w = one<{ id: string; title: string; head: number; created_at: string }>('SELECT * FROM works WHERE id = ?', id)
    if (!w) throw new NotFound(`作品 ${id} 不存在`)
    return w
  }
  const versionDoc = (workId: string, v: number): WorldDoc => {
    const r = one<{ doc: string }>('SELECT doc FROM versions WHERE work_id = ? AND version = ?', workId, v)
    if (!r) throw new NotFound(`版本 v${v} 不存在`)
    return loadDoc(r.doc)
  }
  const versionFiles = (workId: string, v: number): FileTree => {
    const r = one<{ files: string | null; doc: string }>('SELECT files, doc FROM versions WHERE work_id = ? AND version = ?', workId, v)
    if (!r) throw new NotFound(`版本 v${v} 不存在`)
    if (!r.files) return serializeModule(loadDoc(r.doc))
    const tree = JSON.parse(r.files) as FileTree
    // 旧作品的文件夹里没有 rules/：按补上规则包的文档补出规则文件，其余文件原样
    return parseModule(tree).doc?.meta.ruleset === undefined ? serializeModule(loadDoc(r.doc), tree) : tree
  }
  /** files 不给时：从上一版的文件出发，只重写改到的实体文件 */
  const insertVersion = (workId: string, parent: number | null, doc: WorldDoc, author: string, message: string, files?: FileTree) => {
    const v = (parent ?? 0) + 1
    const tree = files ?? serializeModule(doc, parent === null ? undefined : versionFiles(workId, parent))
    run('INSERT INTO versions (work_id, version, parent, doc, author, message, created_at, files) VALUES (?,?,?,?,?,?,?,?)', workId, v, parent, JSON.stringify(doc), author, message, now(), JSON.stringify(tree))
    if (parent === null) return v
    // 作品标题跟着主线的模组标题走（AI 起草或手改标题后，作品列表里也跟着变）
    run('UPDATE works SET head = ?, title = ? WHERE id = ?', v, doc.meta.title, workId)
    return v
  }
  const session = (id: string): SessionRow => {
    const s = one<SessionRow>('SELECT * FROM sessions WHERE id = ?', id)
    if (!s) throw new NotFound(`会话 ${id} 不存在`)
    return s
  }
  const sessionDoc = (s: SessionRow) => (s.draft ? loadDoc(s.draft) : versionDoc(s.work_id, s.base_version))
  const parseCs = ({ undo, base, ...r }: Record<string, string>): ChangesetRow => ({
    ...(r as unknown as ChangesetRow),
    base: base ? JSON.parse(base) : null,
    error: r.error ?? null,
    changes: JSON.parse(r.changes),
    diff: JSON.parse(r.diff),
    decisions: r.decisions ? JSON.parse(r.decisions) : null,
    auto: !!r.auto,
    undone: !!r.undone,
    undoable: !!undo && !r.undone,
  })

  return {
    raw: db,
    // ---------- 设置（服务商与模型选择） ----------
    getSetting<T>(key: string, fallback: T): T {
      const r = one<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)
      return r ? (JSON.parse(r.value) as T) : fallback
    },
    setSetting(key: string, value: unknown) {
      run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value))
    },
    // ---------- 作品与主线 ----------
    listWorks: () => all<{ id: string; title: string; head: number; created_at: string }>('SELECT * FROM works ORDER BY created_at DESC'),
    createWork(doc: WorldDoc, message = '从模板创建', files?: FileTree) {
      return tx(() => {
        const id = newId('w')
        run('INSERT INTO works VALUES (?,?,?,?)', id, doc.meta.title, 1, now())
        insertVersion(id, null, doc, '作者', message, files)
        return id
      })
    },
    /** 导入一个文件夹成为新作品；文件原样保存 */
    importWork(files: FileTree, message = '导入') {
      const r = parseModule(files)
      if (!r.doc) throw new ImportError(r.issues)
      return { id: this.createWork(r.doc, message, files), issues: r.issues }
    },
    /** 把一个文件夹导入成主线的新版本（乐观锁同 editMain） */
    importVersion(workId: string, base: number, files: FileTree, message = '导入文件夹') {
      const r = parseModule(files)
      if (!r.doc) throw new ImportError(r.issues)
      const doc = r.doc
      return tx(() => {
        const w = work(workId)
        if (w.head !== base) throw new Conflict(`主线已前进到 v${w.head}，请刷新后再导入`, { head: w.head })
        return { version: insertVersion(workId, base, doc, '作者', message, files), issues: r.issues }
      })
    },
    work,
    versionDoc,
    versionFiles,
    versions: (workId: string) =>
      all<{ version: number; parent: number | null; author: string; message: string; created_at: string }>(
        'SELECT version, parent, author, message, created_at FROM versions WHERE work_id = ? ORDER BY version DESC',
        workId,
      ),
    /** 在主线上手改：base 必须是当前 head（乐观锁） */
    editMain(workId: string, base: number, changes: Change[], message: string) {
      return tx(() => {
        const w = work(workId)
        if (w.head !== base) throw new Conflict(`主线已前进到 v${w.head}，请刷新后再改`, { head: w.head })
        const next = applyChanges(versionDoc(workId, base), changes)
        if (!diffDocs(versionDoc(workId, base), next).length) return base
        return insertVersion(workId, base, next, '作者', message)
      })
    },
    /** 还原：把旧版本复制成新版本，不删历史 */
    restore(workId: string, version: number) {
      return tx(() => {
        const w = work(workId)
        return insertVersion(workId, w.head, versionDoc(workId, version), '作者', `还原为 v${version}`, versionFiles(workId, version))
      })
    },

    // ---------- 会话（自带草稿） ----------
    createSession(workId: string, title: string) {
      const w = work(workId)
      const id = newId('s')
      run('INSERT INTO sessions (id, work_id, title, base_version, draft, status, created_at, updated_at) VALUES (?,?,?,?,NULL,?,?,?)', id, workId, title, w.head, 'open', now(), now())
      return id
    },
    sessions: (workId: string) => all<SessionRow>('SELECT * FROM sessions WHERE work_id = ? ORDER BY created_at DESC', workId),
    session,
    sessionDoc,
    editDraft(sid: string, changes: Change[]) {
      return tx(() => {
        const s = session(sid)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        const next = applyChanges(sessionDoc(s), changes)
        run('UPDATE sessions SET draft = ?, edits = edits + 1, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), sid)
      })
    },
    /** thread 不传 = 这个会话的全部消息；传 null = 新对话（还没有消息） */
    messages: (sid: string, thread?: string | null) =>
      (thread === null
        ? []
        : thread === undefined
          ? all<{ id: number; role: string; content: string; reads: string | null; changeset_id: string | null; thread_id: string | null; attachments: string | null; created_at: string }>('SELECT * FROM messages WHERE session_id = ? ORDER BY id', sid)
          : all<{ id: number; role: string; content: string; reads: string | null; changeset_id: string | null; thread_id: string | null; attachments: string | null; created_at: string }>('SELECT * FROM messages WHERE session_id = ? AND thread_id = ? ORDER BY id', sid, thread)
      ).map((m) => {
        const ids = m.attachments ? (JSON.parse(m.attachments) as string[]) : []
        // trace 只给模型回放用，不发给前端
        const { trace: _t, ask, ...rest } = m as typeof m & { trace?: unknown; ask?: string | null }
        return { ...rest, ask: ask ? (JSON.parse(ask) as unknown) : null, reads: m.reads ? (JSON.parse(m.reads) as string[]) : [], attachments: ids.map(attachmentInfo).filter((x): x is AttachmentInfo => !!x) }
      }),
    /** role = compact：一次上下文压缩，content 是交接摘要；trace：助手这一轮的工具调用和结果（回放给模型） */
    addMessage(sid: string, role: 'user' | 'assistant' | 'compact', content: string, reads: string[] = [], changesetId: string | null = null, thread: string | null = null, attachments: string[] = [], trace: unknown[] | null = null, ask: unknown = null) {
      run('INSERT INTO messages (session_id, role, content, reads, changeset_id, thread_id, attachments, created_at, trace, ask) VALUES (?,?,?,?,?,?,?,?,?,?)', sid, role, content, JSON.stringify(reads), changesetId, thread, attachments.length ? JSON.stringify(attachments) : null, now(), trace ? JSON.stringify(trace) : null, ask ? JSON.stringify(ask) : null)
      if (thread) run('UPDATE threads SET updated_at = ? WHERE id = ?', now(), thread)
    },
    /** 给模型拼历史用：带 trace */
    traces: (thread: string) => all<{ id: number; trace: string | null }>('SELECT id, trace FROM messages WHERE thread_id = ? ORDER BY id', thread).map((m) => ({ id: m.id, trace: m.trace ? (JSON.parse(m.trace) as unknown[]) : null })),
    saveOutput(sid: string, name: string, content: string) {
      const id = newId('out')
      run('INSERT INTO tool_outputs (id, session_id, name, content, created_at) VALUES (?,?,?,?,?)', id, sid, name, content, now())
      return id
    },
    readOutput: (sid: string, id: string) => one<{ content: string }>('SELECT content FROM tool_outputs WHERE id = ? AND session_id = ?', id, sid)?.content,
    // ---------- 附件 ----------
    addAttachment(sid: string, a: { name: string; kind: string; size: number; text: string; truncated: boolean; pages?: number; mediaType?: string; data?: Uint8Array | null }) {
      session(sid)
      const id = newId('att')
      db.prepare('INSERT INTO attachments (id, session_id, name, kind, size, chars, truncated, text, pages, media_type, data, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)').run(
        id, sid, a.name, a.kind, a.size, a.text.replaceAll('\f', '').length, a.truncated ? 1 : 0, a.text, a.pages ?? 0, a.mediaType ?? 'text/plain', a.data ?? null, now(),
      )
      return attachmentInfo(id)!
    },
    /** 原件（图片、PDF）；文字类附件没有 */
    attachmentData(id: string) {
      const r = one<{ data: Uint8Array | null; media_type: string; name: string }>('SELECT data, media_type, name FROM attachments WHERE id = ?', id)
      if (!r) throw new NotFound(`附件 ${id} 不存在`)
      return r
    },
    attachmentInfo,
    /** 全文（只给服务端组装 Agent 的输入、工具读取用；前端只拿 info） */
    attachmentText(id: string) {
      const r = one<{ text: string; session_id: string }>('SELECT text, session_id FROM attachments WHERE id = ?', id)
      if (!r) throw new NotFound(`附件 ${id} 不存在`)
      return r
    },
    /** 工作区里的全部附件（Agent 的 list_attachments） */
    attachments: (sid: string) => all<{ id: string }>('SELECT id FROM attachments WHERE session_id = ? ORDER BY created_at', sid).map((r) => attachmentInfo(r.id)!),
    // ---------- 对话 ----------
    createThread(sid: string, title: string) {
      session(sid)
      const id = newId('t')
      run('INSERT INTO threads (id, session_id, title, created_at, updated_at) VALUES (?,?,?,?,?)', id, sid, title, now(), now())
      return id
    },
    thread(tid: string) {
      const t = one<ThreadRow & { deleted: number }>('SELECT * FROM threads WHERE id = ?', tid)
      if (!t || t.deleted) throw new NotFound(`对话 ${tid} 不存在`)
      return t
    },
    /** 对话列表：最近用过的在前；带消息数和最后一条的预览 */
    threads: (sid: string) =>
      all<ThreadRow & { count: number; last: string | null }>(
        `SELECT t.*, (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS count,
           (SELECT content FROM messages m WHERE m.thread_id = t.id ORDER BY id DESC LIMIT 1) AS last
         FROM threads t WHERE t.session_id = ? AND t.deleted = 0 ORDER BY t.updated_at DESC`,
        sid,
      ).map(({ last, ...t }) => ({ ...t, preview: last ? last.replace(/^【[\s\S]*?】\n\n/, '').replace(/\s+/g, ' ').slice(0, 60) : '' })),
    renameThread(tid: string, title: string) {
      run('UPDATE threads SET title = ? WHERE id = ? AND deleted = 0', title, tid)
    },
    /** 删除对话：只是隐藏；它提过的修改如果已经接受，照样留在草稿里 */
    deleteThread(tid: string) {
      run('UPDATE threads SET deleted = 1 WHERE id = ?', tid)
    },
    addChangeset(sid: string, summary: string, changes: Change[], diff: EntityDiff[], opt: { base?: Record<string, string | null>; error?: string } = {}) {
      const id = newId('cs')
      run(
        'INSERT INTO changesets (id, session_id, summary, changes, diff, status, created_at, base, error) VALUES (?,?,?,?,?,?,?,?,?)',
        id,
        sid,
        summary,
        JSON.stringify(changes),
        JSON.stringify(diff),
        opt.error ? 'rejected' : 'pending',
        now(),
        opt.base ? JSON.stringify(opt.base) : null,
        opt.error ?? null,
      )
      return id
    },
    /** 待审的提案：提出之后草稿里它要改的字段被动过的地方 */
    drift(csId: string): Drift[] {
      const r = one<Record<string, string>>('SELECT * FROM changesets WHERE id = ?', csId)
      if (!r) throw new NotFound(`提案 ${csId} 不存在`)
      const cs = parseCs(r)
      if (cs.status !== 'pending' || !cs.base) return []
      return staleFor(sessionDoc(session(cs.session_id)), cs.base, cs.changes)
    },
    changesets: (sid: string) => all<Record<string, string>>('SELECT * FROM changesets WHERE session_id = ? ORDER BY created_at', sid).map(parseCs),
    /** 审阅提案：accept 为要接受的 change 下标；其余视为拒绝。接受的部分写入草稿，同时记下撤回用的反向修改。auto：自动模式代作者接受 */
    decide(csId: string, accept: number[], auto = false) {
      return tx(() => {
        const r = one<Record<string, string>>('SELECT * FROM changesets WHERE id = ?', csId)
        if (!r) throw new NotFound(`提案 ${csId} 不存在`)
        const cs = parseCs(r)
        if (cs.status !== 'pending') throw new Conflict('这个提案已经处理过了')
        const s = session(cs.session_id)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        const chosen = cs.changes.filter((_, i) => accept.includes(i))
        // 草稿在提案之后被改过（手改、别的提案、撤回）：它要改的字段对不上就整份拒绝，草稿不动
        if (chosen.length && cs.base) {
          const drift = staleFor(sessionDoc(s), cs.base, chosen)
          if (drift.length) throw new Conflict(`草稿已经变了，这份提案无法应用：${drift.map(driftLabel).join('；')}`, { code: 'stale', drift })
        }
        let undo: string | null = null
        if (chosen.length) {
          const before = sessionDoc(s)
          let next: WorldDoc
          try {
            next = applyChanges(before, chosen)
          } catch (e) {
            if (e instanceof ChangeError) throw new Conflict(`草稿已经变了，这组修改无法直接应用：${e.message}`)
            throw e
          }
          undo = JSON.stringify(inverseChanges(before, next))
          run('UPDATE sessions SET draft = ?, edits = edits + 1, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), s.id)
        }
        const decisions = Object.fromEntries(cs.changes.map((_, i) => [i, accept.includes(i) ? 'accepted' : 'rejected']))
        const status = chosen.length === cs.changes.length ? 'accepted' : chosen.length ? 'partial' : 'rejected'
        run('UPDATE changesets SET status = ?, decisions = ?, auto = ?, undo = ? WHERE id = ?', status, JSON.stringify(decisions), auto ? 1 : 0, undo, csId)
        return status
      })
    },
    /** 撤回一个已接受的提案：把它改到的实体和字段恢复成接受前的样子。之后的修改依赖它时撤回不了 */
    undoChangeset(csId: string) {
      return tx(() => {
        const r = one<Record<string, string>>('SELECT * FROM changesets WHERE id = ?', csId)
        if (!r) throw new NotFound(`提案 ${csId} 不存在`)
        if (!r.undo || r.undone) throw new Conflict('这个提案没有可以撤回的修改')
        const s = session(r.session_id)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        let next: WorldDoc
        try {
          next = applyChanges(sessionDoc(s), JSON.parse(r.undo) as Change[])
        } catch (e) {
          if (e instanceof ChangeError) throw new Conflict(`后面的修改用到了它，撤回不了：${e.message}`)
          throw e
        }
        run('UPDATE sessions SET draft = ?, edits = edits + 1, updated_at = ? WHERE id = ?', JSON.stringify(next), now(), s.id)
        run('UPDATE changesets SET undone = 1 WHERE id = ?', csId)
      })
    },
    /** 草稿 vs 主线：三路合并预览（base = 草稿起点） */
    mergePreview(sid: string, resolutions: Record<string, Resolution> = {}, mode: 'merge' | 'rebase' = 'merge') {
      const s = session(sid)
      const head = work(s.work_id).head
      const base = versionDoc(s.work_id, s.base_version)
      const main = versionDoc(s.work_id, head)
      const draft = sessionDoc(s)
      // merge：我们 = 主线、他们 = 草稿；rebase：我们 = 草稿、他们 = 主线
      const [ours, theirs] = mode === 'merge' ? [main, draft] : [draft, main]
      const m = merge3(base, ours, theirs, resolutions)
      return { head, base: s.base_version, conflicts: m.conflicts, doc: m.doc, diff: diffDocs(ours, m.doc) }
    },
    /** 合并到主线，生成新版本 */
    merge(sid: string, resolutions: Record<string, Resolution>, message: string) {
      return tx(() => {
        const s = session(sid)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        const head = work(s.work_id).head
        const m = merge3(versionDoc(s.work_id, s.base_version), versionDoc(s.work_id, head), sessionDoc(s), resolutions)
        if (!diffDocs(versionDoc(s.work_id, head), m.doc).length) throw new Conflict('草稿相对主线没有改动')
        const v = insertVersion(s.work_id, head, applyChanges(m.doc, []), `会话「${s.title}」`, message)
        run("UPDATE sessions SET status = 'merged', merged_version = ?, updated_at = ? WHERE id = ?", v, now(), sid)
        return v
      })
    },
    /** 把主线的新改动合进草稿（「落后 N 版 → 更新」） */
    rebase(sid: string, resolutions: Record<string, Resolution>) {
      return tx(() => {
        const s = session(sid)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        const head = work(s.work_id).head
        // 注意方向：草稿是「我们」，主线是「他们」，冲突缺省保留草稿
        const m = merge3(versionDoc(s.work_id, s.base_version), sessionDoc(s), versionDoc(s.work_id, head), resolutions)
        run('UPDATE sessions SET base_version = ?, draft = ?, updated_at = ? WHERE id = ?', head, JSON.stringify(applyChanges(m.doc, [])), now(), sid)
        return head
      })
    },
    /** 编辑器用的工作区：这个作品最近一个打开的会话；没有就新建。手改和接受的提案都写进它的草稿 */
    workspace(workId: string) {
      work(workId)
      const open = one<{ id: string; draft: string | null; base_version: number }>("SELECT id, draft, base_version FROM sessions WHERE work_id = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 1", workId)
      if (!open) return this.createSession(workId, '编辑')
      // 没有未保存的修改时跟上最新版本（别处还原、导入过）；有修改时留着，保存时三路合并
      const head = work(workId).head
      if (open.draft === null && open.base_version !== head) run('UPDATE sessions SET base_version = ? WHERE id = ?', head, open.id)
      return open.id
    },
    /**
     * 保存：把草稿合并成主线的新版本，会话保持打开（基于新版本、草稿清空），Agent 对话接着用。
     * 主线在这期间被别处改过、且同一字段有冲突时，不自动取舍：抛 Conflict，带上冲突列表。
     */
    saveDraft(sid: string, resolutions: Record<string, Resolution>, message: string) {
      return tx(() => {
        const s = session(sid)
        if (s.status !== 'open') throw new Conflict('会话已关闭')
        const head = work(s.work_id).head
        const m = merge3(versionDoc(s.work_id, s.base_version), versionDoc(s.work_id, head), sessionDoc(s), resolutions)
        const unresolved = m.conflicts.filter((c) => !(conflictKey(c) in resolutions))
        if (unresolved.length) throw new Conflict(`剧本在别处被改过，有 ${unresolved.length} 处冲突需要选择`, { conflicts: unresolved })
        if (!diffDocs(versionDoc(s.work_id, head), m.doc).length) throw new Conflict('没有需要保存的修改')
        const v = insertVersion(s.work_id, head, applyChanges(m.doc, []), '作者', message)
        run('UPDATE sessions SET base_version = ?, draft = NULL, updated_at = ? WHERE id = ?', v, now(), sid)
        return v
      })
    },
    /** 放弃未保存的修改：草稿回到当前主线，对话保留 */
    revert(sid: string) {
      const s = session(sid)
      if (s.status !== 'open') throw new Conflict('会话已关闭')
      run('UPDATE sessions SET base_version = ?, draft = NULL, updated_at = ? WHERE id = ?', work(s.work_id).head, now(), sid)
    },
    discard(sid: string) {
      run("UPDATE sessions SET status = 'discarded', updated_at = ? WHERE id = ? AND status = 'open'", now(), sid)
    },

    // ---------- 试玩存档 ----------
    createSave(workId: string, label: string, version: number, sessionId: string | null, doc: WorldDoc, state: unknown, byAgent = false, mode: SaveMode = 'test') {
      const id = newId('save')
      run('INSERT INTO saves (id, work_id, label, version, session_id, doc, state, created_at, updated_at, by_agent, mode) VALUES (?,?,?,?,?,?,?,?,?,?,?)', id, workId, label, version, sessionId, JSON.stringify(doc), JSON.stringify(state), now(), now(), byAgent ? 1 : 0, mode)
      return id
    },
    save(id: string) {
      const r = one<{ id: string; work_id: string; label: string; version: number; session_id: string | null; doc: string; state: string; created_at: string; by_agent: number; mode: SaveMode }>('SELECT * FROM saves WHERE id = ?', id)
      if (!r) throw new NotFound(`存档 ${id} 不存在`)
      const doc = loadDoc(r.doc)
      // 旧存档的调查员数值是固定字段：换成规则包的变量
      return { ...r, doc, state: migrateState(doc, JSON.parse(r.state)) }
    },
    /** 场景动作、换页面：改存档状态，同时改最后一回合的快照（重新生成下一回合时从这里开始，动作不会丢） */
    setState(saveId: string, state: unknown) {
      tx(() => {
        run('UPDATE saves SET state = ?, updated_at = ? WHERE id = ?', JSON.stringify(state), now(), saveId)
        run('UPDATE turns SET state = ? WHERE save_id = ? AND idx = (SELECT MAX(idx) FROM turns WHERE save_id = ?) AND state IS NOT NULL', JSON.stringify(state), saveId, saveId)
      })
    },
    logAction(saveId: string, e: { afterTurn: number; page: string | null; element: string | null; action: string; ok: boolean; detail: unknown }) {
      run('INSERT INTO action_log (save_id, after_turn, page, element, action, ok, detail, created_at) VALUES (?,?,?,?,?,?,?,?)', saveId, e.afterTurn, e.page, e.element, e.action, e.ok ? 1 : 0, JSON.stringify(e.detail), now())
    },
    actionLog(saveId: string) {
      return (db.prepare('SELECT * FROM action_log WHERE save_id = ? ORDER BY id').all(saveId) as { id: number; after_turn: number; page: string | null; element: string | null; action: string; ok: number; detail: string; created_at: string }[]).map((r) => ({
        id: r.id,
        afterTurn: r.after_turn,
        page: r.page,
        element: r.element,
        action: r.action,
        ok: !!r.ok,
        detail: JSON.parse(r.detail) as unknown,
        at: r.created_at,
      }))
    },
    putBlob(data: Uint8Array, mime: string): string {
      const hash = createHash('sha256').update(data).digest('hex').slice(0, 32)
      run('INSERT OR IGNORE INTO blobs (hash, mime, data, created_at) VALUES (?,?,?,?)', hash, mime, data, now())
      return hash
    },
    blob(hash: string): { mime: string; data: Uint8Array } | null {
      const r = one<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM blobs WHERE hash = ?', hash)
      return r ? { mime: r.mime, data: new Uint8Array(r.data) } : null
    },
    recap(saveId: string): { text: string; upto: number } | null {
      const r = one<{ recap: string | null }>('SELECT recap FROM saves WHERE id = ?', saveId)
      return r?.recap ? JSON.parse(r.recap) : null
    },
    npcRecaps(saveId: string): Record<string, { text: string; upto: number }> {
      const r = one<{ npc_recaps: string | null }>('SELECT npc_recaps FROM saves WHERE id = ?', saveId)
      return r?.npc_recaps ? JSON.parse(r.npc_recaps) : {}
    },
    setNpcRecaps(saveId: string, recaps: Record<string, { text: string; upto: number }>) {
      run('UPDATE saves SET npc_recaps = ? WHERE id = ?', Object.keys(recaps).length ? JSON.stringify(recaps) : null, saveId)
    },
    setRecap(saveId: string, recap: { text: string; upto: number } | null) {
      run('UPDATE saves SET recap = ? WHERE id = ?', recap ? JSON.stringify(recap) : null, saveId)
    },
    saves: (workId: string) => all<{ id: string; label: string; version: number; session_id: string | null; mode: SaveMode; created_at: string; updated_at: string }>('SELECT id, label, version, session_id, mode, created_at, updated_at FROM saves WHERE work_id = ? AND by_agent = 0 ORDER BY updated_at DESC', workId),
    /** 首页「继续」：这个作品最近一局没结束的游玩存档 */
    lastPlay: (workId: string) => one<{ id: string; label: string; version: number; updated_at: string }>("SELECT id, label, version, updated_at FROM saves WHERE work_id = ? AND mode = 'play' AND by_agent = 0 AND json_extract(state, '$.ended') IS NULL ORDER BY updated_at DESC LIMIT 1", workId) ?? null,
    appendTurn(saveId: string, t: TurnInput, state: unknown) {
      return tx(() => insertTurn(saveId, t, state))
    },
    /** 重新生成：把最后一回合挪进归档，写入新的这一回合（同一个 idx） */
    replaceLastTurn(saveId: string, idx: number, t: TurnInput, state: unknown) {
      return tx(() => {
        const n = one<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE save_id = ?', saveId)?.n ?? 0
        if (n - 1 !== idx) throw new Conflict('只能重新生成最后一回合')
        archiveFrom(saveId, idx, 'regenerate')
        return insertTurn(saveId, t, state)
      })
    },
    /** 回到第 idx 回合结束时：之后的回合归档，存档状态换成那一回合的快照 */
    rewind(saveId: string, idx: number) {
      return tx(() => {
        const t = one<{ state: string | null }>('SELECT state FROM turns WHERE save_id = ? AND idx = ?', saveId, idx)
        if (!t) throw new NotFound(`第 ${idx} 回合不存在`)
        if (!t.state) throw new Conflict('这一回合是旧存档，没有状态快照，无法回到这里')
        archiveFrom(saveId, idx + 1, 'rewind')
        run('UPDATE saves SET state = ?, updated_at = ? WHERE id = ?', t.state, now(), saveId)
      })
    },
    /** 改 KP 的叙述：只改文字，不动状态 */
    editTurn(saveId: string, idx: number, narration: string, parts: unknown) {
      const r = run('UPDATE turns SET narration = ?, parts = ?, edited = 1 WHERE save_id = ? AND idx = ?', narration, JSON.stringify(parts), saveId, idx)
      if (!r.changes) throw new NotFound(`第 ${idx} 回合不存在`)
    },
    turns: (saveId: string) =>
      all<{ idx: number; player: string | null; input: string; narration: string; events: string; calls: string; context: string | null; created_at: string; state: string | null; parts: string | null; edited: number }>('SELECT * FROM turns WHERE save_id = ? ORDER BY idx', saveId).map((t) => ({
        ...t,
        events: JSON.parse(t.events) as unknown[],
        calls: JSON.parse(t.calls) as unknown[],
        context: t.context ? JSON.parse(t.context) : null,
        state: t.state ? (JSON.parse(t.state) as unknown) : null,
        parts: t.parts ? (JSON.parse(t.parts) as unknown[]) : null,
        edited: !!t.edited,
      })),
  }
}
