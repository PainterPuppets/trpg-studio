// 长文本的词级 diff：中文按字、英文和数字按词切分，LCS 对齐后标出增删。
import type { ReactNode } from 'react'

const tokenize = (s: string) => s.match(/[A-Za-z0-9_]+|\s+|./gsu) ?? []

export function diffTokens(a: string, b: string): { op: '=' | '-' | '+'; text: string }[] {
  const x = tokenize(a)
  const y = tokenize(b)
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

export function TextDiff({ before, after }: { before: unknown; after: unknown }): ReactNode {
  const parts = diffTokens(show(before), show(after))
  return (
    <div className="diff">
      {parts.map((p, i) => (p.op === '=' ? <span key={i}>{p.text}</span> : p.op === '-' ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>))}
    </div>
  )
}

export const FIELD_LABEL: Record<string, string> = {
  public: '玩家可见',
  kp: '仅 KP',
  name: '名称',
  title: '身份',
  location: '所在地点',
  exits: '出口',
  at: '位置',
  steps: '步骤',
  keys: '触发词',
  always: '常驻',
  visibility: '可见性',
  content: '内容',
  premise: '前情（玩家可见）',
  opening: '开场叙述',
  startLocation: '开局地点',
  startActive: '开局激活',
  map: '地图位置',
  '*': '整个实体',
}
