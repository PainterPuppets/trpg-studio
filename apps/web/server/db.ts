// 持久化：作品版本（不可变）、提案、助手对话、试玩存档与回合记录。
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { evaluateOps, ScenarioDoc } from '@trpg/schema'
import type { ProposalEvaluation } from '@trpg/schema'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS works (
  id TEXT PRIMARY KEY, title TEXT NOT NULL, head INTEGER NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS versions (
  work_id TEXT NOT NULL REFERENCES works(id), version INTEGER NOT NULL, parent INTEGER,
  doc TEXT NOT NULL, author TEXT NOT NULL, message TEXT NOT NULL, ops TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (work_id, version)
);
-- 旧版本不可变：数据库层面禁止修改和删除
CREATE TRIGGER IF NOT EXISTS versions_no_update BEFORE UPDATE ON versions BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
CREATE TRIGGER IF NOT EXISTS versions_no_delete BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'versions are immutable'); END;
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id), base_version INTEGER NOT NULL,
  ops TEXT NOT NULL, rationale TEXT NOT NULL, author TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending','accepted','rejected','stale')),
  evaluation TEXT NOT NULL, result_version INTEGER, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
  proposal_id TEXT, trace TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS saves (
  id TEXT PRIMARY KEY, work_id TEXT NOT NULL REFERENCES works(id), version INTEGER NOT NULL,
  snapshot_hash TEXT NOT NULL, seed TEXT NOT NULL, state TEXT NOT NULL, status TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  FOREIGN KEY (work_id, version) REFERENCES versions(work_id, version)
);
-- 回合记录：idx 0 = 开局事件；之后每条 = step 的输入（玩家输入 + KP 命令 + 叙述）与产生的事件
CREATE TABLE IF NOT EXISTS turns (
  save_id TEXT NOT NULL REFERENCES saves(id), idx INTEGER NOT NULL, input TEXT, events TEXT NOT NULL,
  PRIMARY KEY (save_id, idx)
);
`

export class StaleVersion extends Error {
  constructor(public head: number) {
    super(`baseVersion 已过期，当前版本是 ${head}`)
  }
}
export class InvalidOps extends Error {
  constructor(public evaluation: ProposalEvaluation) {
    super(evaluation.blocking.map((d) => d.message).join('；'))
  }
}

const now = () => new Date().toISOString()
const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().slice(0, 8)}`

export type Db = ReturnType<typeof openDb>

export function openDb(file = process.env.TRPG_DB ?? path.resolve(import.meta.dirname, '../../../data/trpg.db')) {
  if (file !== ':memory:') mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
  db.exec(SCHEMA)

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
  const one = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as T | undefined
  const all = <T>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).all(...args) as T[]
  const run = (sql: string, ...args: (string | number | null)[]) => db.prepare(sql).run(...args)

  const repo = {
    raw: db,
    listWorks: () => all<{ id: string; title: string; head: number; created_at: string }>('SELECT * FROM works ORDER BY created_at DESC'),
    getWork: (id: string) => one<{ id: string; title: string; head: number; created_at: string }>('SELECT * FROM works WHERE id = ?', id),

    createWork(doc: ScenarioDoc, message: string): string {
      const id = newId('w')
      const parsed = ScenarioDoc.parse(doc)
      tx(() => {
        run('INSERT INTO works (id, title, head, created_at) VALUES (?, ?, 1, ?)', id, parsed.meta.title, now())
        run('INSERT INTO versions (work_id, version, parent, doc, author, message, ops, created_at) VALUES (?, 1, NULL, ?, ?, ?, NULL, ?)', id, JSON.stringify(parsed), 'system', message, now())
      })
      return id
    },

    getVersion(workId: string, version: number) {
      const r = one<{ version: number; parent: number | null; doc: string; author: string; message: string; ops: string | null; created_at: string }>(
        'SELECT version, parent, doc, author, message, ops, created_at FROM versions WHERE work_id = ? AND version = ?',
        workId,
        version,
      )
      return r && { ...r, doc: ScenarioDoc.parse(JSON.parse(r.doc)), ops: r.ops ? (JSON.parse(r.ops) as unknown[]) : null }
    },
    head(workId: string) {
      const w = repo.getWork(workId)
      if (!w) throw new Error(`作品 ${workId} 不存在`)
      return { version: w.head, doc: repo.getVersion(workId, w.head)!.doc }
    },
    listVersions: (workId: string) =>
      all<{ version: number; parent: number | null; author: string; message: string; created_at: string }>(
        'SELECT version, parent, author, message, created_at FROM versions WHERE work_id = ? ORDER BY version DESC',
        workId,
      ),

    /** 乐观锁提交：在一个事务里检查 head、校验、写入新版本。编辑器手动编辑和接受 AI 提案都走这里。 */
    commit(workId: string, baseVersion: number, ops: unknown[], author: string, message: string): { version: number; evaluation: ProposalEvaluation } {
      return tx(() => {
        const w = repo.getWork(workId)
        if (!w) throw new Error(`作品 ${workId} 不存在`)
        if (w.head !== baseVersion) throw new StaleVersion(w.head)
        const base = repo.getVersion(workId, w.head)!.doc
        const ev = evaluateOps(base, ops)
        if (!ev.ok) throw new InvalidOps(ev)
        const version = w.head + 1
        run('INSERT INTO versions (work_id, version, parent, doc, author, message, ops, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', workId, version, w.head, JSON.stringify(ev.doc), author, message, JSON.stringify(ops), now())
        run('UPDATE works SET head = ?, title = ? WHERE id = ?', version, ev.doc!.meta.title, workId)
        return { version, evaluation: ev }
      })
    },

    saveProposal(workId: string, base: number, ops: unknown[], rationale: string, author: string, ev: ProposalEvaluation): string {
      const id = newId('p')
      run(
        'INSERT INTO proposals (id, work_id, base_version, ops, rationale, author, status, evaluation, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id,
        workId,
        base,
        JSON.stringify(ops),
        rationale,
        author,
        'pending',
        JSON.stringify({ ...ev, doc: undefined }),
        now(),
      )
      return id
    },
    getProposal(id: string) {
      const r = one<{ id: string; work_id: string; base_version: number; ops: string; rationale: string; author: string; status: string; evaluation: string; result_version: number | null; created_at: string }>('SELECT * FROM proposals WHERE id = ?', id)
      return r && { ...r, ops: JSON.parse(r.ops) as unknown[], evaluation: JSON.parse(r.evaluation) as Omit<ProposalEvaluation, 'doc'> }
    },
    listProposals: (workId: string) => all<{ id: string }>('SELECT id FROM proposals WHERE work_id = ? ORDER BY created_at DESC', workId).map((r) => repo.getProposal(r.id)!),
    setProposal: (id: string, status: string, resultVersion: number | null = null) => run('UPDATE proposals SET status = ?, result_version = ? WHERE id = ?', status, resultVersion, id),

    addChat: (workId: string, role: string, content: string, proposalId: string | null = null, trace: unknown = null) =>
      run('INSERT INTO chat (work_id, role, content, proposal_id, trace, created_at) VALUES (?, ?, ?, ?, ?, ?)', workId, role, content, proposalId, trace ? JSON.stringify(trace) : null, now()),
    listChat: (workId: string) => all<{ id: number; role: string; content: string; proposal_id: string | null; created_at: string }>('SELECT id, role, content, proposal_id, created_at FROM chat WHERE work_id = ? ORDER BY id', workId),

    createSave(workId: string, version: number, hash: string, seed: string, state: unknown, events: unknown): string {
      const id = newId('s')
      tx(() => {
        run('INSERT INTO saves (id, work_id, version, snapshot_hash, seed, state, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, workId, version, hash, seed, JSON.stringify(state), 'playing', now(), now())
        run('INSERT INTO turns (save_id, idx, input, events) VALUES (?, 0, NULL, ?)', id, JSON.stringify(events))
      })
      return id
    },
    getSave(id: string) {
      const r = one<{ id: string; work_id: string; version: number; snapshot_hash: string; seed: string; state: string; status: string; created_at: string; updated_at: string }>('SELECT * FROM saves WHERE id = ?', id)
      return r && { ...r, state: JSON.parse(r.state) }
    },
    listSaves: (workId: string) =>
      all<{ id: string; version: number; status: string; created_at: string; updated_at: string; turns: number }>(
        'SELECT s.id, s.version, s.status, s.created_at, s.updated_at, (SELECT COUNT(*) - 1 FROM turns t WHERE t.save_id = s.id) AS turns FROM saves s WHERE work_id = ? ORDER BY updated_at DESC',
        workId,
      ),
    appendTurn(saveId: string, input: unknown, events: unknown, state: { status: string }) {
      tx(() => {
        const n = one<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE save_id = ?', saveId)!.n
        run('INSERT INTO turns (save_id, idx, input, events) VALUES (?, ?, ?, ?)', saveId, n, JSON.stringify(input), JSON.stringify(events))
        run('UPDATE saves SET state = ?, status = ?, updated_at = ? WHERE id = ?', JSON.stringify(state), state.status, now(), saveId)
      })
    },
    listTurns: (saveId: string) => all<{ idx: number; input: string | null; events: string }>('SELECT idx, input, events FROM turns WHERE save_id = ? ORDER BY idx', saveId).map((t) => ({ idx: t.idx, input: t.input ? JSON.parse(t.input) : null, events: JSON.parse(t.events) as unknown[] })),
  }
  return repo
}
