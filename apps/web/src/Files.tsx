// 作品的文件夹：导出 zip、导入文件夹或 zip（作为主线新版本，或新建作品）。错误按文件和行号列出来。
import { useState } from 'react'

import { navigate } from './shell'

interface FileIssue {
  level: 'error' | 'warn'
  path: string
  line?: number
  message: string
}

const TEXT = /\.(md|json|txt|ya?ml)$/i

async function readFolder(list: FileList): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  for (const f of Array.from(list)) {
    const p = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
    if (TEXT.test(p)) out[p] = await f.text()
  }
  return out
}

export function FilesDialog({ workId, head, onClose, onImported }: { workId: string; head: number; onClose: () => void; onImported: () => void }) {
  const [target, setTarget] = useState<'version' | 'new'>('version')
  const [busy, setBusy] = useState(false)
  const [issues, setIssues] = useState<FileIssue[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const upload = async (body: BodyInit, type: string) => {
    setBusy(true)
    setErr(null)
    setIssues(null)
    setDone(null)
    try {
      const url = target === 'new' ? '/api/works/import' : `/api/works/${workId}/import?base=${head}`
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': type }, body })
      const j = (await r.json().catch(() => ({}))) as { error?: string; issues?: FileIssue[]; id?: string; version?: number }
      if (!r.ok) {
        setErr(j.error ?? `HTTP ${r.status}`)
        if (j.issues) setIssues(j.issues)
        return
      }
      const warns = (j.issues ?? []).filter((i) => i.level === 'warn')
      if (warns.length) setIssues(warns)
      if (target === 'new' && j.id) {
        navigate(`/w/${j.id}`)
        onClose()
        return
      }
      setDone(`已导入为 v${j.version}`)
      onImported()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal panel" style={{ width: 'min(680px, 94vw)' }} role="dialog" aria-label="导入导出" onClick={(e) => e.stopPropagation()}>
        <h2>作品文件夹</h2>
        <p className="dim" style={{ margin: 0, lineHeight: 1.7, fontSize: 13 }}>
          每个版本都存成一个文件夹：<span className="mono">module.md</span>、<span className="mono">world/places/</span>、<span className="mono">world/characters/</span>、<span className="mono">world/items/</span>、<span className="mono">quests/</span>、<span className="mono">lore/</span>、<span className="mono">investigators/</span>。每个文件开头写
          <span className="mono"> type</span> 和 <span className="mono">id</span>，正文分「## 玩家可见」和「## 仅 KP」。<span className="mono">reference/</span> 和以 _ 开头的文件会原样保留。
        </p>

        <span className="label">导出</span>
        <div className="row">
          <a className="btn" href={`/api/works/${workId}/export.zip`} download>
            ⬇ 下载 v{head} 的 zip
          </a>
        </div>

        <span className="label">导入</span>
        <div className="row" role="radiogroup" aria-label="导入到">
          <label className="row" style={{ gap: 6 }}>
            <input type="radio" checked={target === 'version'} onChange={() => setTarget('version')} /> 作为主线新版本（v{head + 1}）
          </label>
          <label className="row" style={{ gap: 6 }}>
            <input type="radio" checked={target === 'new'} onChange={() => setTarget('new')} /> 新建一个作品
          </label>
        </div>
        <div className="row">
          <label className={`btn${busy ? ' disabled' : ''}`}>
            选择文件夹…
            <input
              type="file"
              hidden
              disabled={busy}
              webkitdirectory=""
              onChange={async (e) => {
                if (e.target.files?.length) await upload(JSON.stringify({ files: await readFolder(e.target.files) }), 'application/json')
                e.target.value = ''
              }}
            />
          </label>
          <label className={`btn${busy ? ' disabled' : ''}`}>
            选择 zip…
            <input
              type="file"
              hidden
              accept=".zip,application/zip"
              disabled={busy}
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (f) await upload(f, 'application/zip')
                e.target.value = ''
              }}
            />
          </label>
          {busy && <span className="dim">导入中…</span>}
          {done && <span style={{ color: 'var(--teal)' }}>{done}</span>}
        </div>
        {err && <p style={{ color: 'var(--red)', margin: 0 }}>{err}</p>}
        {issues && issues.length > 0 && (
          <div className="field" aria-label="导入问题" style={{ maxHeight: 260, overflow: 'auto' }}>
            {issues.map((i, k) => (
              <span key={k} style={{ fontSize: 13 }}>
                <span className={`chip ${i.level === 'error' ? 'red' : ''}`}>{i.level === 'error' ? '错误' : '提醒'}</span>{' '}
                <span className="mono">
                  {i.path}
                  {i.line ? `:${i.line}` : ''}
                </span>{' '}
                {i.message}
              </span>
            ))}
          </div>
        )}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn" type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}
