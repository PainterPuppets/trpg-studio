// Port of src/quest_graph/parser.py. Pure: takes files, never touches the filesystem.
// Keep in sync with the Python parser; `parity.test.ts` compares their output.
import { parse as parseYaml, YAMLParseError } from 'yaml'

import { emptyEntity, IR_VERSION } from './ir'
import type { Diagnostic, Edge, EdgeType, Entity, IR, Json, ModuleFiles, Severity } from './ir'
import * as reg from './registry'
import { isPySpace, pyStrip } from './registry'

const LINK_RE = /\[\[([^\]|#]+?)\s*(?:\|[^\]]*)?\]\]/g
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*$/
const BLOCK_HEAD_RE = /^(?<type>[^：:{}]+?)\s*[：:]\s*(?<title>.*?)\s*\{#(?<id>[^}]*)\}\s*$/
const BLOCK_PREFIX_RE = /^(?<type>[^：:{}]+?)\s*[：:]/
const KV_RE = /^[-*+]\s+(?<key>[^：:\s][^：:]*?)\s*[：:]\s*(?<val>.*)$/
const ITEM_RE = /^[-*+]\s+(?<text>.*)$/
const FENCE_RE = /^\s*(```|~~~)/
const ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const SPLIT_IDS_RE = /[,，、\s]+/
const SEMANTIC_EDGES = new Set<EdgeType>(['leads', 'next', 'supports', 'refutes', 'adjacent', 'contains', 'subject', 'at', 'cast', 'member_of', 'involves', 'scene'])

// allowed target kinds for each semantic edge (`at` depends on the source)
const EXPECTED: Partial<Record<EdgeType, string[]>> = {
  leads: ['node'],
  next: ['node'],
  adjacent: ['node'],
  supports: ['revelation'],
  refutes: ['revelation'],
  subject: ['place', 'character', 'faction'],
  cast: ['character', 'faction'],
  member_of: ['faction'],
  involves: ['place', 'character', 'faction', 'item'],
  scene: ['node'],
}
function expectedKinds(type: EdgeType, srcKind: string): string[] | null {
  if (type === 'at') return srcKind === 'item' ? ['place', 'character'] : ['place']
  return EXPECTED[type] ?? null
}

/** Python str.splitlines(): splits on every line boundary and drops a trailing empty line. */
const LINE_BREAK = new RegExp('\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029]')
const TRAILING_BREAK = new RegExp('(\\r\\n|[\\n\\r\\v\\f\\x1c\\x1d\\x1e\\x85\\u2028\\u2029])$')

export function splitlines(text: string): string[] {
  if (!text) return []
  const parts = text.split(LINE_BREAK)
  if (parts.length && parts[parts.length - 1] === '' && TRAILING_BREAK.test(text)) parts.pop()
  return parts
}

/** Python str(v) for YAML scalars. */
function pyStr(v: unknown): string {
  if (v === null || v === undefined) return 'None'
  if (v === true) return 'True'
  if (v === false) return 'False'
  if (v instanceof Date) return isoDate(v)
  return String(v)
}
function isoDate(d: Date): string {
  const iso = d.toISOString()
  return iso.endsWith('T00:00:00.000Z') ? iso.slice(0, 10) : iso
}
function normalizeYaml(v: unknown): unknown {
  if (v instanceof Date) return isoDate(v)
  if (Array.isArray(v)) return v.map(normalizeYaml)
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, normalizeYaml(x)]))
  return v
}

/** Python Path ordering: compare path segments, not whole strings. */
function comparePaths(a: string, b: string): number {
  const pa = a.split('/')
  const pb = b.split('/')
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1
  }
  return pa.length - pb.length
}

const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
const basename = (p: string) => p.slice(p.lastIndexOf('/') + 1)

interface Block {
  entity: Entity
  phase: 'kv' | 'body'
  kvStarted: boolean
  player: string[]
  gm: string[]
  body: string[]
}

class Parser {
  ir: IR = { ir_version: IR_VERSION, module: null, entities: [], edges: [], diagnostics: [] }
  ids = new Map<string, Entity>()
  indexDirs = new Map<string, string>() // dir -> node id of its index.md
  placeIndexDirs = new Map<string, string>() // dir -> place id of its index.md
  fileEntities: [string, Entity, boolean][] = []

  constructor(private files: ModuleFiles) {}

  diag(severity: Severity, code: string, message: string, file: string | null = null, line: number | null = null, entity: string | null = null) {
    this.ir.diagnostics.push({ severity, code, message, file, line, entity } as Diagnostic)
  }

  register(ent: Entity): boolean {
    if (!ID_RE.test(ent.id)) this.diag('error', 'bad-id', `id '${ent.id}' 只能用小写字母、数字和连字符`, ent.file, ent.source.line_start, ent.id)
    const other = this.ids.get(ent.id)
    if (other) {
      this.diag('error', 'duplicate-id', `id '${ent.id}' 重复，已在 ${other.file}:${other.source.line_start} 定义`, ent.file, ent.source.line_start, ent.id)
      return false
    }
    this.ids.set(ent.id, ent)
    this.ir.entities.push(ent)
    return true
  }

  edge(type: EdgeType, src: string, dst: string, file: string, a: number, b?: number) {
    this.ir.edges.push({ type, src, dst, source: { file, line_start: a, line_end: b ?? a } } as Edge)
  }

  mentions(text: string, src: string, file: string, line: number) {
    for (const m of text.matchAll(LINK_RE)) this.edge('mentions', src, pyStrip(m[1]), file, line)
  }

  collectFiles(): string[] {
    return [...this.files.keys()]
      .filter((p) => p.endsWith('.md') && !p.split('/').some((part) => part.startsWith('.') || part.startsWith('_')))
      .sort(comparePaths)
  }

  parse(): IR {
    for (const path of this.collectFiles()) this.parseFile(path)
    this.resolveContainment()
    this.resolveLinks()
    const modules = this.ir.entities.filter((e) => e.kind === 'module')
    if (!modules.length) this.diag('error', 'no-module', '没有找到 type: module 的 module.md')
    else for (const m of modules.slice(1)) this.diag('error', 'multiple-modules', '一个模组只能有一个 module 文件', m.file, 1, m.id)
    if (modules.length) this.ir.module = modules[0].id
    return this.ir
  }

  parseFile(rel: string) {
    const lines = splitlines(this.files.get(rel) ?? '')
    if (!lines.length || pyStrip(lines[0]) !== '---') {
      if (!rel.split('/').includes('handouts')) this.diag('warning', 'no-frontmatter', '文件没有 frontmatter，已忽略', rel, 1)
      return
    }
    let end: number | null = null
    for (let i = 1; i < lines.length; i++) if (pyStrip(lines[i]) === '---') { end = i; break }
    if (end === null) {
      this.diag('error', 'unclosed-frontmatter', 'frontmatter 没有闭合的 ---', rel, 1)
      return
    }
    let fm: unknown
    try {
      fm = parseYaml(lines.slice(1, end).join('\n'), { version: '1.1', uniqueKeys: false })
    } catch (exc) {
      this.diag('error', 'bad-yaml', `frontmatter 无法解析：${exc instanceof YAMLParseError ? exc.message : String(exc)}`, rel, 1)
      return
    }
    fm = normalizeYaml(fm ?? {})
    if (!fm || typeof fm !== 'object' || Array.isArray(fm)) {
      // PyYAML returns a falsy scalar as {} via `or {}`; a truthy scalar is an error
      this.diag('error', 'bad-yaml', 'frontmatter 必须是键值对', rel, 1)
      return
    }
    const f = fm as Record<string, unknown>
    const get = (k: string, d: unknown = undefined) => (k in f ? f[k] : d)

    const ftype = pyStrip(pyStr(get('type', '')))
    if (!reg.FILE_TYPES.has(ftype)) {
      this.diag('error', 'unknown-type', `未知的 type '${ftype}'，可选：${[...reg.FILE_TYPES].sort().join(', ')}`, rel, 1)
      return
    }
    const fid = pyStrip(pyStr(get('id', '')))
    const rawTitle = get('title', '')
    const title = pyStrip(pyStr(rawTitle || ''))
    if (!fid) {
      this.diag('error', 'missing-field', 'frontmatter 缺少 id', rel, 1)
      return
    }
    if (!title) this.diag('error', 'missing-field', 'frontmatter 缺少 title', rel, 1, fid)
    if (ftype === 'module' && basename(rel) !== 'module.md') this.diag('warning', 'module-filename', 'type: module 的文件应该叫 module.md', rel, 1, fid)

    const kind = reg.NODE_TYPES.has(ftype) ? 'node' : (ftype as Entity['kind'])
    const ent = emptyEntity({
      id: fid,
      kind,
      title: title || fid,
      node_type: kind === 'node' ? ftype : null,
      file: rel,
      source: { file: rel, line_start: 1, line_end: lines.length },
    })
    const allowed = new Set(reg.FRONTMATTER_KEYS.common)
    if (kind === 'node') reg.FRONTMATTER_KEYS.node.forEach((k) => allowed.add(k))
    if (kind === 'module') reg.FRONTMATTER_KEYS.module.forEach((k) => allowed.add(k))
    if (reg.WORLD_TYPES.has(kind)) reg.FRONTMATTER_KEYS[kind as 'place' | 'character' | 'faction' | 'item'].forEach((k) => allowed.add(k))
    for (const [k, v] of Object.entries(f)) {
      if (!allowed.has(k)) {
        ent.extra[k] = v as Json
        this.diag('warning', 'unknown-key', `未知的 frontmatter 键 '${k}'（已保留到 extra）`, rel, 1, fid)
      }
    }
    if (kind === 'node') {
      for (const flag of ['start', 'finale', 'known', 'proactive', 'dead_end'] as const) ent[flag] = this.fmBool(get(flag), flag, rel, fid)
      if (get('parent')) ent.parent = pyStrip(pyStr(get('parent')))
      ent.adjacent = fmList(get('adjacent'))
      const time = get('time')
      if (time !== undefined && time !== null && pyStrip(pyStr(time))) ent.time = pyStrip(pyStr(time))
    }
    if (kind === 'place' && get('parent')) ent.parent = pyStrip(pyStr(get('parent')))
    if (kind === 'module') ent.meta = Object.fromEntries(reg.FRONTMATTER_KEYS.module.filter((k) => k in f).map((k) => [k, f[k] as Json]))
    ent.tags = fmList(get('tags'))

    if (!this.register(ent)) return
    this.fileEntities.push([rel, ent, ent.parent !== null])
    if (basename(rel) === 'index.md' && kind === 'node') this.indexDirs.set(dirname(rel), fid)
    if (basename(rel) === 'index.md' && kind === 'place') this.placeIndexDirs.set(dirname(rel), fid)
    for (const t of ent.adjacent) this.edge('adjacent', fid, t, rel, 1)
    // optional links into the world layer
    for (const [key, etype] of [['next', 'next'], ['subject', 'subject'], ['at', 'at'], ['cast', 'cast'], ['factions', 'member_of']] as const) {
      if (allowed.has(key) && key in f) for (const t of fmList(get(key))) this.edge(etype, fid, t, rel, 1)
    }

    this.parseBody(ent, lines, end + 1)
  }

  fmBool(v: unknown, name: string, file: string, eid: string): boolean {
    if (v === undefined || v === null || typeof v === 'boolean') return Boolean(v)
    const s = pyStrip(pyStr(v)).toLowerCase()
    if (reg.TRUE_WORDS.has(s)) return true
    if (reg.FALSE_WORDS.has(s)) return false
    this.diag('warning', 'bad-bool', `'${name}' 应该是 true/false，得到 '${pyStr(v)}'`, file, 1, eid)
    return false
  }

  parseBody(fent: Entity, lines: string[], start: number) {
    const rel = fent.file
    let block: Block | null = null
    let section: 'triggers' | 'changes' | 'endings' | null = null
    let inFence = false
    const filePlayer: string[] = []
    const fileGm: string[] = []
    const fileBody: string[] = []

    const closeBlock = (lastLine: number) => {
      if (!block) return
      const e = block.entity
      e.source.line_end = Math.max(e.source.line_start, lastLine)
      e.player_text = pyStrip(block.player.join('\n'))
      e.gm_text = pyStrip(block.gm.join('\n'))
      e.body = pyStrip(block.body.join('\n'))
      this.validateBlock(e, fent)
      block = null
    }
    const appendText = (raw: string) => (block ? block.gm : fileGm).push(raw)

    for (let idx = start; idx < lines.length; idx++) {
      const lineno = idx + 1
      const raw = lines[idx]
      if (FENCE_RE.test(raw) || inFence) {
        if (FENCE_RE.test(raw)) inFence = !inFence
        appendText(raw)
        ;(block ? block.body : fileBody).push(raw)
        continue
      }

      const hm = HEADING_RE.exec(raw)
      if (hm) {
        const level = hm[1].length
        const htext = hm[2]
        section = null
        if (block && level <= 3) closeBlock(lineno - 1)
        const bm = BLOCK_HEAD_RE.exec(htext)
        const pm = bm ? null : BLOCK_PREFIX_RE.exec(htext)
        if (bm) {
          const btypeRaw = pyStrip(bm.groups!.type)
          const btype = reg.BLOCK_TYPES[btypeRaw] ?? reg.BLOCK_TYPES[btypeRaw.toLowerCase()]
          if (!btype) {
            this.diag('warning', 'unknown-block', `未知的实体块类型 '${btypeRaw}'，按叙述处理`, rel, lineno)
          } else if (level !== 3) {
            this.diag('warning', 'block-level', '实体块必须是三级标题（###），按叙述处理', rel, lineno)
          } else {
            const id = pyStrip(bm.groups!.id)
            const ent = emptyEntity({
              id,
              kind: btype,
              title: pyStrip(bm.groups!.title) || id,
              file: rel,
              source: { file: rel, line_start: lineno, line_end: lineno },
              container: fent.id,
            })
            if (this.register(ent)) block = { entity: ent, phase: 'kv', kvStarted: false, player: [], gm: [], body: [] }
            continue
          }
        } else if (pm && (reg.BLOCK_TYPES[pyStrip(pm.groups!.type)] ?? reg.BLOCK_TYPES[pyStrip(pm.groups!.type).toLowerCase()])) {
          this.diag('error', 'block-missing-id', `看起来是实体块但缺少 {#id}：'${pyStrip(htext)}'，整块按叙述处理，其中的键不会生效`, rel, lineno)
        } else if (level === 2 && pyStrip(htext).toLowerCase() in reg.SECTIONS) {
          section = reg.SECTIONS[pyStrip(htext).toLowerCase()]
          if (fent.kind !== 'node') this.diag('warning', 'section-outside-node', `'## ${pyStrip(htext)}' 只在节点文件里有意义`, rel, lineno, fent.id)
          continue
        }
        appendText(raw)
        ;(block ? (block as Block).body : fileBody).push(raw)
        this.mentions(raw, block ? (block as Block).entity.id : fent.id, rel, lineno)
        continue
      }

      if (block) {
        this.blockLine(block, raw, lineno)
        continue
      }

      if (section) {
        const stripped = pyStrip(raw)
        const im = ITEM_RE.exec(raw)
        const items = fent[section]
        if (im) items.push(pyStrip(im.groups!.text))
        else if (stripped && items.length && isPySpace(raw.slice(0, 1))) items[items.length - 1] += ' ' + stripped
        else if (stripped) {
          fileGm.push(raw)
          fileBody.push(raw)
        }
        this.mentions(raw, fent.id, rel, lineno)
        continue
      }

      const lstripped = raw.replace(/^\s+/, '')
      if (lstripped.startsWith('>')) filePlayer.push(pyStrip(lstripped.slice(1)))
      else fileGm.push(raw)
      fileBody.push(raw)
      this.mentions(raw, fent.id, rel, lineno)
    }

    closeBlock(lines.length)
    fent.player_text = pyStrip(filePlayer.join('\n'))
    fent.gm_text = pyStrip(fileGm.join('\n'))
    fent.body = pyStrip(fileBody.join('\n').replace(/\n{3,}/g, '\n\n'))
  }

  blockLine(block: Block, raw: string, lineno: number) {
    const e = block.entity
    const stripped = pyStrip(raw)
    if (block.phase === 'kv') {
      const kv = isPySpace(raw.slice(0, 1)) ? null : KV_RE.exec(stripped)
      if (kv) {
        block.kvStarted = true
        this.setKey(e, kv.groups!.key, kv.groups!.val, lineno)
        return
      }
      if (!stripped && !block.kvStarted) return
      block.phase = 'body'
      if (!stripped) return
    }
    block.body.push(raw)
    const kv = KV_RE.exec(stripped)
    if (kv && reg.lookupKey(e.kind as reg.BlockType, kv.groups!.key)) {
      this.diag('warning', 'key-after-body', `键 '${pyStrip(kv.groups!.key)}' 出现在键值列表结束之后，没有生效（键值列表必须紧跟标题、中间不能有空行）`, e.file, lineno, e.id)
    }
    if (stripped.startsWith('>')) block.player.push(pyStrip(stripped.slice(1)))
    else block.gm.push(raw)
    this.mentions(raw, e.id, e.file, lineno)
  }

  setKey(e: Entity, key: string, rawVal: string, lineno: number) {
    const rel = e.file
    const found = reg.lookupKey(e.kind as reg.BlockType, key)
    if (!found) {
      e.extra[pyStrip(key)] = pyStrip(rawVal)
      this.diag('warning', 'unknown-key', `${e.kind} 块里未知的键 '${pyStrip(key)}'（已保留到 extra）`, rel, lineno, e.id)
      return
    }
    const [canon, vkind] = found
    const val = pyStrip(rawVal)
    if (vkind === 'links') {
      let ids = [...val.matchAll(LINK_RE)].map((m) => pyStrip(m[1]))
      if (!ids.length && val) ids = val.split(SPLIT_IDS_RE).filter(Boolean)
      for (const t of ids) this.edge(canon as EdgeType, e.id, t, rel, lineno)
    } else if (vkind === 'list') {
      e.reveal.push(...val.split(/[；;]/).map(pyStrip).filter(Boolean))
    } else if (vkind === 'bool') {
      const s = val.toLowerCase()
      let b: boolean
      if (reg.TRUE_WORDS.has(s)) b = true
      else if (reg.FALSE_WORDS.has(s)) b = false
      else {
        this.diag('warning', 'bad-bool', `'${pyStrip(key)}' 应该是 是/否，得到 '${val}'`, rel, lineno, e.id)
        return
      }
      ;(e as unknown as Record<string, boolean>)[canon] = b
    } else if (vkind === 'tier') {
      const t = reg.TIERS[val] ?? reg.TIERS[val.toLowerCase()]
      if (t === undefined) this.diag('warning', 'bad-tier', `'显露' 只能是 即知/可察/调查，得到 '${val}'`, rel, lineno, e.id)
      else e.tier = t
    } else if (vkind === 'track') {
      const t = reg.TRACKS[val.toLowerCase()]
      if (t === undefined) this.diag('warning', 'bad-track', `'轨道' 只能是 背景/PC，得到 '${val}'`, rel, lineno, e.id)
      else e.track = t
    } else if (vkind === 'text') {
      if (canon === 'time' && val) e.time = val
    }
  }

  validateBlock(e: Entity, fent: Entity) {
    const rel = e.file
    const line = e.source.line_start
    if (e.kind === 'clue') {
      if (fent.kind !== 'node') this.diag('warning', 'clue-outside-node', '线索应该定义在发现它的节点文件里', rel, line, e.id)
      this.edge('found_in', e.id, fent.id, rel, line)
      const has = this.ir.edges.some((ed) => ed.src === e.id && (ed.type === 'leads' || ed.type === 'supports' || ed.type === 'refutes'))
      if (!has) this.diag('warning', 'clue-no-effect', '线索没有 指向/支持/否定，它只是氛围，应写成叙述', rel, line, e.id)
      if (e.tier === null) e.tier = 'investigate'
    } else if (e.kind === 'revelation') {
      if (fent.kind !== 'module') this.diag('warning', 'revelation-outside-module', '揭示应该定义在 module.md 里', rel, line, e.id)
    } else if (e.kind === 'entry') {
      if (fent.kind !== 'timeline') this.diag('warning', 'entry-outside-timeline', '条目应该写在 type: timeline 的文件里', rel, line, e.id)
      if (e.track === null) e.track = 'background'
    }
  }

  resolveContainment() {
    for (const [rel, ent, explicit] of this.fileEntities) {
      if (ent.kind !== 'node' && ent.kind !== 'place') continue
      const indexDirs = ent.kind === 'node' ? this.indexDirs : this.placeIndexDirs
      if (explicit) {
        this.edge('contains', ent.parent!, ent.id, ent.file, 1)
        continue
      }
      let d: string
      if (basename(rel) === 'index.md') {
        if (dirname(rel) === '') continue
        d = dirname(dirname(rel))
      } else d = dirname(rel)
      for (;;) {
        const owner = indexDirs.get(d)
        if (owner !== undefined && owner !== ent.id) {
          ent.parent = owner
          this.edge('contains', owner, ent.id, ent.file, 1)
          break
        }
        if (d === '') break
        d = dirname(d)
      }
    }
  }

  resolveLinks() {
    const kept: Edge[] = []
    for (const ed of this.ir.edges) {
      if (ed.type === 'found_in') {
        kept.push(ed)
        continue
      }
      const targetId = ed.type === 'contains' ? ed.src : ed.dst
      const target = this.ids.get(targetId)
      if (!target) {
        const sev = SEMANTIC_EDGES.has(ed.type) ? 'error' : 'warning'
        this.diag(sev, 'broken-link', `链接 [[${targetId}]] 指向不存在的 id（${ed.type}）`, ed.source.file, ed.source.line_start, ed.src)
        continue
      }
      let exp: string[] | null
      if (ed.type === 'contains') {
        // parent and child must be in the same layer: node in node, place in place
        const child = this.ids.get(ed.dst)!
        exp = child.kind === 'node' || child.kind === 'place' ? [child.kind] : ['node']
      } else exp = expectedKinds(ed.type, this.ids.get(ed.src)?.kind ?? '')
      if (exp) {
        const check = target
        if (!exp.includes(check.kind)) {
          this.diag(
            'error',
            'wrong-target',
            `${ed.type} 的目标必须是 ${[...exp].sort().join('/')}，[[${check.id}]] 是 ${check.kind}`,
            ed.source.file,
            ed.source.line_start,
            ed.type !== 'contains' ? ed.dst : ed.src,
          )
          continue
        }
      }
      kept.push(ed)
    }
    this.ir.edges = kept
  }
}

function fmList(v: unknown): string[] {
  if (v === undefined || v === null) return []
  // `key: [[id]]` is YAML for a list inside a list: flatten so wiki-style links work
  const items = Array.isArray(v) ? (v as unknown[]).flat(Infinity) : pyStr(v).split(SPLIT_IDS_RE)
  const out: string[] = []
  for (const x of items) {
    let s = pyStrip(pyStr(x))
    const m = new RegExp(`^${LINK_RE.source}$`).exec(s)
    if (m) s = pyStrip(m[1])
    if (s) out.push(s)
  }
  return out
}

export function parseModule(files: ModuleFiles): IR {
  return new Parser(files).parse()
}
