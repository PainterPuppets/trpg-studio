import type * as Gen from './ir.gen'

// The generated types mark defaulted fields optional; the parser always fills them.
export type Source = Required<Gen.Source>
export type Json = string | number | boolean | null | Json[] | { [k: string]: Json }
export type Entity = Required<Omit<Gen.Entity, 'source' | 'meta' | 'extra'>> & {
  source: Source
  meta: Record<string, Json>
  extra: Record<string, Json>
}
export type Edge = Required<Omit<Gen.Edge, 'source'>> & { source: Source }
export type Diagnostic = Required<Gen.Diagnostic>
export type Severity = Diagnostic['severity']
export type EdgeType = Edge['type']
export type EntityKind = Entity['kind']

export interface IR {
  ir_version: string
  module: string | null
  entities: Entity[]
  edges: Edge[]
  diagnostics: Diagnostic[]
}

export const IR_VERSION = '0.5'

/** A module as files: POSIX paths relative to the module root → text. */
export type ModuleFiles = Map<string, string>

export function emptyEntity(init: Pick<Entity, 'id' | 'kind' | 'title' | 'file' | 'source'> & Partial<Entity>): Entity {
  return {
    node_type: null,
    start: false,
    finale: false,
    known: false,
    proactive: false,
    dead_end: false,
    parent: null,
    adjacent: [],
    tags: [],
    triggers: [],
    changes: [],
    endings: [],
    container: null,
    reveal: [],
    tier: null,
    bonus: false,
    key: false,
    false: false,
    time: null,
    track: null,
    body: '',
    player_text: '',
    gm_text: '',
    meta: {},
    extra: {},
    ...init,
  }
}
