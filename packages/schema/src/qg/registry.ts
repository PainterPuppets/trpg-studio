// Port of src/quest_graph/registry.py. Keep the two in sync; the parity test guards it.

export const NODE_TYPES = new Set(['location', 'person', 'organization', 'event', 'activity'])
export const WORLD_TYPES = new Set(['place', 'character', 'faction', 'item'])
export const FILE_TYPES = new Set([...NODE_TYPES, ...WORLD_TYPES, 'module', 'timeline', 'reference'])

export type BlockType = 'clue' | 'revelation' | 'entry'
export const BLOCK_TYPES: Record<string, BlockType> = {
  线索: 'clue',
  clue: 'clue',
  揭示: 'revelation',
  revelation: 'revelation',
  条目: 'entry',
  entry: 'entry',
}

type ValueKind = 'links' | 'list' | 'bool' | 'tier' | 'text' | 'track'
export const BLOCK_KEYS: Record<BlockType, Record<string, [ValueKind, string[]]>> = {
  clue: {
    leads: ['links', ['指向', 'leads']],
    supports: ['links', ['支持', 'supports']],
    refutes: ['links', ['否定', 'refutes']],
    reveal: ['list', ['获取', 'reveal']],
    tier: ['tier', ['显露', 'tier']],
    bonus: ['bool', ['额外', 'bonus']],
    involves: ['links', ['涉及', 'involves']],
  },
  revelation: {
    key: ['bool', ['关键', 'key']],
    false: ['bool', ['虚假', 'false']],
  },
  entry: {
    time: ['text', ['时间', 'time']],
    at: ['links', ['地点', 'at', 'where']],
    cast: ['links', ['人物', 'cast', 'who']],
    scene: ['links', ['节点', 'scene', 'node']],
    track: ['track', ['轨道', 'track']],
  },
}

export const TRACKS: Record<string, string> = { 背景: 'background', background: 'background', pc: 'pc', 影响pc: 'pc', '影响 pc': 'pc' }

export const TIERS: Record<string, string> = {
  即知: 'immediate',
  immediate: 'immediate',
  可察: 'noticeable',
  noticeable: 'noticeable',
  调查: 'investigate',
  investigate: 'investigate',
}

export const SECTIONS: Record<string, 'triggers' | 'changes' | 'endings'> = {
  触发: 'triggers',
  triggers: 'triggers',
  变化: 'changes',
  changes: 'changes',
  结局: 'endings',
  endings: 'endings',
}

export const FRONTMATTER_KEYS = {
  common: ['id', 'type', 'title', 'tags'],
  node: ['start', 'finale', 'known', 'proactive', 'dead_end', 'parent', 'adjacent', 'subject', 'at', 'cast', 'time', 'next'],
  place: ['parent'],
  character: ['at', 'factions'],
  faction: ['at'],
  item: ['at'],
  // order matches nothing in particular; meta is compared as an object
  module: ['system', 'players', 'length', 'language', 'era', 'author'],
}

export const TRUE_WORDS = new Set(['是', 'true', 'yes', 'y', '1', '对'])
export const FALSE_WORDS = new Set(['否', 'false', 'no', 'n', '0', '不'])

export function lookupKey(blockType: BlockType, raw: string): [string, ValueKind] | null {
  const k = pyStrip(raw).toLowerCase()
  for (const [canon, [kind, aliases]] of Object.entries(BLOCK_KEYS[blockType])) {
    if (aliases.some((a) => a.toLowerCase() === k)) return [canon, kind]
  }
  return null
}

// Python's str.strip() / isspace() whitespace set (differs from JS trim on \ufeff and \x1c-\x1f).
const PY_WS =
  ' \t\n\r\x0b\x0c\x1c\x1d\x1e\x1f\x85\xa0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000'
export const isPySpace = (ch: string) => ch.length > 0 && PY_WS.includes(ch)
export function pyStrip(s: string): string {
  let a = 0
  let b = s.length
  while (a < b && PY_WS.includes(s[a])) a++
  while (b > a && PY_WS.includes(s[b - 1])) b--
  return s.slice(a, b)
}
