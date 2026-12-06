// 长文本的词级 diff：中文按字、英文和数字按词切分，LCS 对齐后标出增删。
import type { ReactNode } from 'react'

const tokenize = (s: string) => s.match(/[A-Za-z0-9_]+|\s+|./gsu) ?? []
/** 代码这类多行文本按行比：按字比的话，插入的几行会和后面的行错位对齐，看起来像删掉了 */
const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? []
const isCode = (a: string, b: string) => a.split('\n').length > 8 || b.split('\n').length > 8

export function diffTokens(a: string, b: string): { op: '=' | '-' | '+'; text: string }[] {
  const split = isCode(a, b) ? lines : tokenize
  const x = split(a)
  const y = split(b)
  // 去掉公共前后缀，减少 LCS 规模
  let pre = 0
  while (pre < x.length && pre < y.length && x[pre] === y[pre]) pre++
  let suf = 0
  while (suf < x.length - pre && suf < y.length - pre && x[x.length - 1 - suf] === y[y.length - 1 - suf]) suf++
  const xm = x.slice(pre, x.length - suf)
  const ym = y.slice(pre, y.length - suf)
  const out: { op: '=' | '-' | '+'; text: string }[] = []
  const push = (op: '=' | '-' | '+', text: string) => {
    if (!text) return
    const last = out.at(-1)
    if (last && last.op === op) last.text += text
    else out.push({ op, text })
  }
  push('=', x.slice(0, pre).join(''))
  if (xm.length * ym.length > 400_000) {
    push('-', xm.join(''))
    push('+', ym.join(''))
  } else {
    const n = xm.length
    const m = ym.length
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = xm[i] === ym[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (xm[i] === ym[j]) {
        push('=', xm[i])
        i++
        j++
      } else if (dp[i + 1][j] >= dp[i][j + 1]) push('-', xm[i++])
      else push('+', ym[j++])
    }
    while (i < n) push('-', xm[i++])
    while (j < m) push('+', ym[j++])
  }
  push('=', x.slice(x.length - suf).join(''))
  return out
}

const show = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : JSON.stringify(v, null, 1))

/** 没变的长段（页面 HTML 常见）折叠成「… N 行未变 …」，只留改动前后各两行 */
function Same({ text, first, last }: { text: string; first: boolean; last: boolean }) {
  const lines = text.split('\n')
  const keep = 2
  if (lines.length <= keep * 2 + 2) return <span>{text}</span>
  const head = first ? '' : lines.slice(0, keep + 1).join('\n')
  const tail = last ? '' : lines.slice(-keep - 1).join('\n')
  const hidden = lines.length - (first ? 0 : keep + 1) - (last ? 0 : keep + 1)
  return (
    <>
      {head && <span>{head}</span>}
      <span className="diff-fold">{`${head ? '\n' : ''}… ${hidden} 行未变 …${tail ? '\n' : ''}`}</span>
      {tail && <span>{tail}</span>}
    </>
  )
}

export function TextDiff({ before, after }: { before: unknown; after: unknown }): ReactNode {
  const parts = diffTokens(show(before), show(after))
  return (
    <div className="diff">
      {parts.map((p, i) => (p.op === '=' ? <Same key={i} text={p.text} first={i === 0} last={i === parts.length - 1} /> : p.op === '-' ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>))}
    </div>
  )
}

/** 字段的显示名：同名字段在不同类型里意思不同时按类型区分（物品的 at 是位置，触发器的 at 是时间） */
export const fieldLabel = (field: string, kind?: string) => (kind === 'triggers' ? ({ at: '到点时间', once: '只触发一次', every: '每天重复', when: '条件' } as Record<string, string>)[field] : undefined) ?? (kind === 'scripts' && field === 'host' ? '主持人能调用' : undefined) ?? (kind === 'pages' && field === 'minutes' ? '每条消息过去几分钟' : undefined) ?? FIELD_LABEL[field] ?? field
export const FIELD_LABEL: Record<string, string> = {
  public: '玩家可见',
  kp: '仅主持人',
  name: '名称',
  title: '身份',
  location: '所在地点',
  place: '所属地点',
  by: '谁能做',
  params: '参数',
  manual: '只能玩家亲手点',
  exits: '出口',
  at: '位置',
  steps: '步骤',
  keys: '触发词',
  always: '常驻',
  visibility: '可见性',
  content: '内容',
  premise: '前情（玩家可见）',
  cover: '封面',
  party: '一局几名角色',
  opening: '开场叙述',
  startLocation: '开局地点',
  startActive: '开局激活',
  map: '地图位置',
  html: '页面 HTML',
  description: '说明',
  kind: '类型',
  npc: '对话对象',
  start: '开局页面',
  when: '条件',
  scan: '匹配范围',
  effects: '效果',
  once: '只能做一次',
  prompt: '生图提示词',
  alt: '画面描述',
  hash: '图片',
  '*': '整个实体',
}
