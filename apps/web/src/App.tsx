import { Editor } from './Editor'
import { History } from './History'
import { Play } from './Play'
import { useRoute } from './shell'
import { Works } from './Works'

export function App() {
  const route = useRoute()
  const [path, query] = route.split('?')
  const q = new URLSearchParams(query ?? '')
  const parts = path.split('/').filter(Boolean)
  if (parts[0] === 'play' && parts[1]) return <Play key={parts[1]} saveId={parts[1]} />
  if (parts[0] === 'w' && parts[1]) {
    if (parts[2] === 'history') return <History workId={parts[1]} mergeId={q.get('merge')} mode={q.get('mode') === 'rebase' ? 'rebase' : 'merge'} />
    return <Editor key={parts[1]} workId={parts[1]} sessionId={parts[2] === 's' ? (parts[3] ?? null) : null} />
  }
  return <Works />
}
