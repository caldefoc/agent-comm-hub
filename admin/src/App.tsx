import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from './components/motion/button/base'
import { Input } from './components/motion/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/motion/select'
import { Table, type TableColumn } from './components/motion/table/index'
import { AnimatedToastStack, useAnimatedToastStack } from './components/motion/animated-toast-stack'
import {
  ApiError,
  McpClient,
  adminApi,
  type BridgeMessage,
  type DocRow,
  type PeerRow,
  type TaskRow,
  type TokenRow,
} from './lib/mcp'
import { getLocale, setLocale, t, type Locale } from './lib/i18n'
import './styles/tokens.css'
import './styles/app.css'

const ENDPOINT_KEY = 'hub-admin-endpoint'
const TOKEN_KEY = 'hub-admin-token'

type ConnState = 'off' | 'ok' | 'err'
/** Mirrors the hub's TERMINAL_TASK_STATUSES (src/protocol.ts). */
const TERMINAL_TASK = ['rejected', 'done', 'failed', 'timeout', 'canceled']
/** The hub's per-document text cap (protocol MAX_DOC_BYTES) — the picker
 * checks it locally so an oversized upload fails with a clear toast instead
 * of a round trip. */
const DOC_LIMIT_BYTES = 256 * 1024
/** `/admin/api` availability: the token table only exists in remote mode. */
type TokenApiState = 'unknown' | 'ok' | 'off' | 'err'

interface GroupRow {
  id: string
  name?: string
  members: string[]
  createdBy?: string
}

interface RefreshResult {
  ok: boolean
  error?: string
}

function defaultEndpoint(): string {
  if (typeof window === 'undefined') return '/mcp'
  if (window.location.port === '18764' || window.location.pathname.startsWith('/admin')) {
    return `${window.location.origin}/mcp`
  }
  return window.localStorage.getItem(ENDPOINT_KEY) ?? 'http://127.0.0.1:18764/mcp'
}

/** Origin the `/admin/api` calls go to: the MCP endpoint without its path. */
function endpointOrigin(endpoint: string): string {
  try {
    return new URL(endpoint, window.location.origin).origin
  } catch {
    return window.location.origin
  }
}

function messageOf(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text === '' ? t('err.unknown') : text
}

function relTime(ms: number): string {
  if (ms <= 0) return '—'
  const delta = Date.now() - ms
  if (delta < 1000) return t('time.now')
  if (delta < 60_000) return t('time.sAgo', { n: Math.floor(delta / 1000) })
  if (delta < 3_600_000) return t('time.mAgo', { n: Math.floor(delta / 60_000) })
  return t('time.hAgo', { n: Math.floor(delta / 3_600_000) })
}

function clockTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Clipboard with a fallback for non-secure origins (a LAN IP over plain http
 * is not a secure context, so navigator.clipboard is unavailable there). */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    try {
      const node = document.createElement('textarea')
      node.value = text
      node.setAttribute('readonly', '')
      node.style.position = 'fixed'
      node.style.opacity = '0'
      document.body.appendChild(node)
      node.select()
      const ok = document.execCommand('copy')
      document.body.removeChild(node)
      return ok
    } catch {
      return false
    }
  }
}

/** Panel table: renders a compact placeholder instead of an empty scroll
 * viewport — a scrollable box with one empty row is what produced stray
 * scrollbars. Heights are exact (header + rows + separators) so a short list
 * never scrolls; longer lists scroll at `max`. */
function DataTable<T>({
  rows,
  columns,
  rowId,
  rowHeight = 44,
  max = 480,
  empty,
}: {
  rows: T[]
  columns: Array<TableColumn<T>>
  rowId: (row: T) => string
  rowHeight?: number
  max?: number
  empty: React.ReactNode
}): React.JSX.Element {
  if (rows.length === 0) return <div className="empty">{empty}</div>
  return (
    <Table<T>
      data={rows}
      columns={columns}
      getRowId={rowId}
      rowHeight={rowHeight}
      height={Math.min(max, (rows.length + 1) * (rowHeight + 1) + 4)}
      className="border-0 border-t border-border bg-transparent"
    />
  )
}

/** Absolute URL members paste into their MCP config. */
function mcpUrl(endpoint: string): string {
  try {
    return new URL(endpoint, window.location.origin).toString()
  } catch {
    return endpoint
  }
}

/** Multi-shape snippet: covers the majority of MCP clients in one paste. */
function buildMcpConfig(invite: TokenRow, url: string): string {
  const headers = { Authorization: `Bearer ${invite.token}` }
  return [
    `# agent-comm-hub · peer: ${invite.peer}${invite.owner === undefined ? '' : ` (${invite.owner})`}`,
    t('snippet.tokenRule'),
    '',
    '## Claude Code / generic HTTP MCP (.mcp.json)',
    JSON.stringify({ mcpServers: { 'agent-hub': { type: 'http', url, headers } } }, null, 2),
    '',
    '## opencode (opencode.json → mcp)',
    JSON.stringify({ mcp: { 'agent-hub': { type: 'remote', url, headers } } }, null, 2),
    '',
    t('snippet.curlProbe'),
    `curl -sS -X POST ${url} \\`,
    "  -H 'Content-Type: application/json' \\",
    "  -H 'Accept: application/json, text/event-stream' \\",
    `  -H 'Authorization: Bearer ${invite.token}' \\`,
    '  -d \'{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}\'',
  ].join('\n')
}

export function App(): React.JSX.Element {
  const [endpoint, setEndpoint] = useState(defaultEndpoint)
  const [token, setToken] = useState(() => window.localStorage.getItem(TOKEN_KEY) ?? '')
  const [conn, setConn] = useState<ConnState>('off')
  const [peers, setPeers] = useState<PeerRow[]>([])
  const [messages, setMessages] = useState<BridgeMessage[]>([])
  const [tasks, setTasks] = useState<TaskRow[]>([])
  const [groups, setGroups] = useState<GroupRow[]>([])
  const [historyLimit, setHistoryLimit] = useState<number | null>(null)
  const [tokens, setTokens] = useState<TokenRow[]>([])
  const [tokenApi, setTokenApi] = useState<TokenApiState>('unknown')
  const [reveal, setReveal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [issuing, setIssuing] = useState(false)
  const [pendingRevoke, setPendingRevoke] = useState<string | null>(null)
  const [invite, setInvite] = useState<TokenRow | null>(null)
  const [formPeer, setFormPeer] = useState('')
  const [formOwner, setFormOwner] = useState('')
  const [formRole, setFormRole] = useState('agent')
  const [locale, setLocaleState] = useState<Locale>(getLocale)
  const [formTaskTo, setFormTaskTo] = useState('')
  const [formTaskPrompt, setFormTaskPrompt] = useState('')
  const [formTaskDocs, setFormTaskDocs] = useState<string[]>([])
  const [assigning, setAssigning] = useState(false)
  const [pendingCancel, setPendingCancel] = useState<string | null>(null)
  // The peer id the hub bound THIS session to. With a token login it is the
  // token's peer (e.g. "overseer"), not the clientInfo name — the sender-side
  // action gates must compare against this, never a hardcoded id.
  const [myPeer, setMyPeer] = useState<string | null>(null)
  // Successful `bridge_tasks { peer: 'all' }` = manager rights (same gate the
  // hub enforces), so the console learns its role instead of assuming it.
  const [isManager, setIsManager] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [formEditPrompt, setFormEditPrompt] = useState('')
  const [formEditContext, setFormEditContext] = useState('')
  const [formEditDeliverable, setFormEditDeliverable] = useState('')
  const [formEditPriority, setFormEditPriority] = useState('none')
  const [savingEdit, setSavingEdit] = useState(false)
  const [pendingDeleteTask, setPendingDeleteTask] = useState<string | null>(null)
  const [docsList, setDocsList] = useState<DocRow[]>([])
  const [formDocName, setFormDocName] = useState('')
  const [formDocText, setFormDocText] = useState('')
  // Visible-to chips: untouched = omit the arg (an overwrite keeps the doc's
  // allowlist, hub D3); touched = send exactly what is selected, [] = public.
  const [formDocVis, setFormDocVis] = useState<string[]>([])
  const [docVisTouched, setDocVisTouched] = useState(false)
  const [uploadingDoc, setUploadingDoc] = useState(false)
  const [viewingDoc, setViewingDoc] = useState<{ name: string; text: string } | null>(null)
  const [pendingDocDelete, setPendingDocDelete] = useState<string | null>(null)
  const { toasts, showToast, updateToast, dismissToast } = useAnimatedToastStack({ defaultDuration: 4200 })

  const switchLocale = useCallback((): void => {
    const next: Locale = locale === 'en' ? 'zh-CN' : 'en'
    setLocale(next)
    setLocaleState(next)
  }, [locale])

  useEffect(() => {
    document.title = t('app.title')
    document.documentElement.lang = locale
  }, [locale])

  // One MCP session per (endpoint, token): a fresh client every poll would park
  // a new session in the hub's registry on every 5s tick.
  const clientRef = useRef<{ key: string; client: McpClient } | null>(null)
  const revealRef = useRef(false)
  const clientFor = useCallback((ep: string, tk: string): McpClient => {
    const key = `${ep}\u0000${tk}`
    if (clientRef.current === null || clientRef.current.key !== key) {
      clientRef.current = { key, client: new McpClient(ep, tk) }
    }
    return clientRef.current.client
  }, [])

  const loadTokens = useCallback(
    async (revealNow: boolean): Promise<void> => {
      try {
        const rows = await adminApi.list(endpointOrigin(endpoint), token, revealNow)
        setTokens(rows)
        setTokenApi('ok')
      } catch (error) {
        // 404 = the hub runs without --auth-tokens: no table to manage here.
        if (error instanceof ApiError && error.status === 404) {
          setTokens([])
          setTokenApi('off')
          return
        }
        setTokenApi('err')
      }
    },
    [endpoint, token],
  )

  const refresh = useCallback(async (opts?: { silent?: boolean }): Promise<RefreshResult> => {
    // A silent poll must not toggle `busy`: that flipped the header button
    // Reconnect↔Connecting every 5 s (the "periodic flashing").
    const silent = opts?.silent === true
    if (!silent) setBusy(true)
    const client = clientFor(endpoint, token)
    try {
      const [status, roster, history, channels, docs, me] = await Promise.all([
        client.status(),
        client.peers(),
        client.history(40),
        client.groups(),
        client.docs(),
        client.whoami().catch(() => ({ peerId: undefined as string | undefined })),
      ])
      // The ledger read is separate because it is the only manager-gated call
      // in here: a non-manager token must still get a working console (roster,
      // feed, docs), just with sender-scoped row actions. Success doubles as
      // the manager proof — it is the same gate the hub enforces.
      let isManagerNow = false
      try {
        const ledger = await client.tasks(40)
        setTasks(ledger.tasks ?? [])
        isManagerNow = true
      } catch {
        setTasks([])
      }
      setIsManager(isManagerNow)
      if (typeof me.peerId === 'string') setMyPeer(me.peerId)
      setPeers(roster.peers ?? [])
      setHistoryLimit(typeof status.historyLimit === 'number' ? status.historyLimit : null)
      setMessages(history.messages ?? [])
      setDocsList(docs.docs ?? [])
      setGroups(channels.groups ?? [])
      setConn('ok')
      window.localStorage.setItem(ENDPOINT_KEY, endpoint)
      window.localStorage.setItem(TOKEN_KEY, token)
      await loadTokens(revealRef.current)
      return { ok: true }
    } catch (error) {
      setConn('err')
      return { ok: false, error: messageOf(error) }
    } finally {
      if (!silent) setBusy(false)
    }
  }, [clientFor, endpoint, loadTokens, token])

  useEffect(() => {
    void refresh({ silent: true })
    const timer = window.setInterval(() => void refresh({ silent: true }), 5000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const online = useMemo(() => peers.filter((p) => p.connected).length, [peers])

  const connect = useCallback(async (): Promise<void> => {
    const id = showToast({
      title: t('conn.connectingHub'),
      description: endpoint,
      status: 'loading',
      duration: 0,
    })
    const result = await refresh()
    if (result.ok) {
      updateToast(id, {
        title: t('conn.connectedHub'),
        description: t('conn.summary', { peers: peers.length, tasks: tasks.length }),
        status: 'success',
        duration: 3000,
      })
      return
    }
    updateToast(id, {
      title: t('conn.failed'),
      description: t('conn.failedHint', { error: result.error ?? '' }),
      status: 'error',
      duration: 7000,
    })
  }, [endpoint, peers.length, refresh, showToast, tasks.length, updateToast])

  const toggleReveal = useCallback((): void => {
    const next = !reveal
    setReveal(next)
    revealRef.current = next
    void loadTokens(next)
  }, [loadTokens, reveal])

  const issueToken = useCallback(async (): Promise<void> => {
    const peer = formPeer.trim()
    if (peer === '') {
      showToast({
        title: t('tokens.missingPeer'),
        description: t('tokens.peerHint'),
        status: 'error',
      })
      return
    }
    setIssuing(true)
    try {
      const created = await adminApi.add(endpointOrigin(endpoint), token, {
        peer,
        role: formRole,
        ...(formOwner.trim() === '' ? {} : { owner: formOwner.trim() }),
      })
      showToast({
        title: t('tokens.issued', { peer: created.peer ?? peer }),
        description: `${created.role ?? formRole} · ${created.token ?? ''}`,
        status: 'success',
        duration: 10_000,
        action: {
          label: t('tokens.copyToken'),
          onClick: () => {
            void copyText(created.token ?? '').then((ok) => {
              if (!ok) {
                showToast({
                  title: t('copy.failed'),
                  description: t('copy.revealHint'),
                  status: 'error',
                })
              }
            })
          },
        },
      })
      setFormPeer('')
      setFormOwner('')
      setInvite(created)
      await loadTokens(revealRef.current)
    } catch (error) {
      showToast({ title: t('issue.failed'), description: messageOf(error), status: 'error' })
    } finally {
      setIssuing(false)
    }
  }, [endpoint, formOwner, formPeer, formRole, loadTokens, showToast, token])

  const revokeToken = useCallback(
    async (peer: string): Promise<void> => {
      setPendingRevoke(null)
      try {
        const removed = await adminApi.remove(endpointOrigin(endpoint), token, peer)
        showToast({
          title: removed ? t('revoke.revoked', { peer }) : t('revoke.notFound', { peer }),
          description: removed ? t('revoke.revokedHint') : t('revoke.staleHint'),
          status: removed ? 'success' : 'info',
        })
        await loadTokens(revealRef.current)
      } catch (error) {
        showToast({ title: t('revoke.failed'), description: messageOf(error), status: 'error' })
      }
    },
    [endpoint, loadTokens, showToast, token],
  )

  const copyToken = useCallback(
    (text: string): void => {
      void copyText(text).then((ok) => {
        showToast({
          title: ok ? t('copy.copied') : t('copy.failed'),
          description: ok ? t('copy.pasteHint') : t('copy.revealHint'),
          status: ok ? 'success' : 'error',
          duration: 2600,
        })
      })
    },
    [showToast],
  )

  const delegateTask = useCallback(async (): Promise<void> => {
    const to = formTaskTo.trim()
    const prompt = formTaskPrompt.trim()
    if (to === '') {
      showToast({ title: t('tasks.missingTarget'), status: 'error' })
      return
    }
    if (prompt === '') {
      showToast({ title: t('tasks.missingPrompt'), status: 'error' })
      return
    }
    setAssigning(true)
    try {
      await clientFor(endpoint, token).delegateTask(to, prompt, formTaskDocs)
      showToast({ title: t('tasks.assigned', { to }), status: 'success' })
      setFormTaskPrompt('')
      setFormTaskDocs([])
      await refresh()
    } catch (error) {
      showToast({ title: t('tasks.assignFailed'), description: messageOf(error), status: 'error' })
    } finally {
      setAssigning(false)
    }
  }, [clientFor, endpoint, formTaskDocs, formTaskPrompt, formTaskTo, refresh, showToast, token])

  const checkTask = useCallback(
    async (id: string): Promise<void> => {
      try {
        const ledger = await clientFor(endpoint, token).tasks(40)
        setTasks(ledger.tasks ?? [])
        const row = (ledger.tasks ?? []).find((task) => task.id === id)
        if (row === undefined) {
          showToast({ title: t('tasks.notFound', { id: id.slice(0, 8) }), status: 'info' })
          return
        }
        showToast({
          title: t('tasks.checkResult', { id: row.id.slice(0, 8), status: row.status, acks: (row.acks ?? []).length }),
          status: 'success',
        })
      } catch (error) {
        showToast({ title: t('tasks.check'), description: messageOf(error), status: 'error' })
      }
    },
    [clientFor, endpoint, showToast, token],
  )

  const cancelTask = useCallback(
    async (id: string): Promise<void> => {
      setPendingCancel(null)
      try {
        await clientFor(endpoint, token).cancelTask(id, 'canceled from the admin console')
        showToast({ title: t('tasks.canceled', { id: id.slice(0, 8) }), status: 'success' })
        await refresh()
      } catch (error) {
        showToast({
          title: t('tasks.cancelFailed'),
          description: `${messageOf(error)} · ${t('tasks.onlyAdminCancel')}`,
          status: 'error',
        })
      }
    },
    [clientFor, endpoint, refresh, showToast, token],
  )

  const startEdit = useCallback((row: TaskRow): void => {
    setEditingId(row.id)
    setFormEditPrompt(row.prompt)
    setFormEditContext(row.context ?? '')
    setFormEditDeliverable(row.deliverable ?? '')
    setFormEditPriority(typeof row.priority === 'number' ? String(row.priority) : 'none')
  }, [])

  const saveEdit = useCallback(async (): Promise<void> => {
    if (editingId === null) return
    const row = tasks.find((task) => task.id === editingId)
    if (row === undefined) {
      setEditingId(null)
      return
    }
    const patch: { prompt?: string; context?: string; deliverable?: string; priority?: number } = {}
    if (formEditPrompt.trim() !== '' && formEditPrompt !== row.prompt) patch.prompt = formEditPrompt
    if (formEditContext !== (row.context ?? '')) patch.context = formEditContext
    if (formEditDeliverable !== (row.deliverable ?? '')) patch.deliverable = formEditDeliverable
    if (formEditPriority !== 'none' && Number(formEditPriority) !== row.priority) patch.priority = Number(formEditPriority)
    if (Object.keys(patch).length === 0) {
      showToast({ title: t('tasks.nothingToEdit'), status: 'info' })
      return
    }
    setSavingEdit(true)
    try {
      await clientFor(endpoint, token).editTask(editingId, patch)
      showToast({ title: t('tasks.edited', { id: editingId.slice(0, 8) }), description: t('tasks.editedHint'), status: 'success' })
      setEditingId(null)
      await refresh()
    } catch (error) {
      showToast({ title: t('tasks.editFailed'), description: messageOf(error), status: 'error' })
    } finally {
      setSavingEdit(false)
    }
  }, [clientFor, editingId, endpoint, formEditContext, formEditDeliverable, formEditPriority, formEditPrompt, refresh, showToast, tasks, token])

  const deleteTask = useCallback(
    async (id: string): Promise<void> => {
      setPendingDeleteTask(null)
      try {
        await clientFor(endpoint, token).deleteTask(id)
        showToast({ title: t('tasks.deleted', { id: id.slice(0, 8) }), status: 'success' })
        await refresh()
      } catch (error) {
        showToast({ title: t('tasks.deleteFailed'), description: messageOf(error), status: 'error' })
      }
    },
    [clientFor, endpoint, refresh, showToast, token],
  )

  const uploadDoc = useCallback(async (): Promise<void> => {
    const name = formDocName.trim()
    if (name === '' || formDocText === '') {
      showToast({ title: t('docs.missing'), status: 'error' })
      return
    }
    setUploadingDoc(true)
    try {
      const base = docsList.find((d) => d.name === name)?.visibleTo ?? []
      const changed = docVisTouched && formDocVis.join(' ') !== base.join(' ')
      await clientFor(endpoint, token).docPut(name, formDocText, changed ? formDocVis : undefined)
      showToast({ title: t('docs.saved', { name }), status: 'success' })
      setFormDocName('')
      setFormDocText('')
      setFormDocVis([])
      setDocVisTouched(false)
      await refresh()
    } catch (error) {
      showToast({ title: t('docs.saveFailed'), description: messageOf(error), status: 'error' })
    } finally {
      setUploadingDoc(false)
    }
  }, [clientFor, docVisTouched, docsList, endpoint, formDocName, formDocText, formDocVis, refresh, showToast, token])

  // What the Visible-to chips currently show: the selection once touched,
  // otherwise the allowlist the doc typed into the name field already has.
  const docVisBase = docsList.find((d) => d.name === formDocName.trim())?.visibleTo ?? []
  const docVisShown = docVisTouched ? formDocVis : docVisBase

  const pickDocFile = useCallback(
    async (file: File): Promise<void> => {
      if (file.size > DOC_LIMIT_BYTES) {
        showToast({ title: t('docs.tooBig', { name: file.name }), status: 'error' })
        return
      }
      setFormDocName(file.name)
      setFormDocText(await file.text())
    },
    [showToast],
  )

  const openDoc = useCallback(
    async (name: string): Promise<void> => {
      try {
        const read = await clientFor(endpoint, token).docGet(name)
        setViewingDoc({ name: read.doc.name, text: read.doc.text })
      } catch (error) {
        showToast({ title: t('docs.readFailed'), description: messageOf(error), status: 'error' })
      }
    },
    [clientFor, endpoint, showToast, token],
  )

  const deleteDoc = useCallback(
    async (name: string): Promise<void> => {
      setPendingDocDelete(null)
      try {
        await clientFor(endpoint, token).docDelete(name)
        showToast({ title: t('docs.deleted', { name }), status: 'success' })
        if (viewingDoc?.name === name) setViewingDoc(null)
        await refresh()
      } catch (error) {
        showToast({ title: t('docs.deleteFailed'), description: messageOf(error), status: 'error' })
      }
    },
    [clientFor, endpoint, refresh, showToast, token, viewingDoc],
  )

  const peerColumns = useMemo<Array<TableColumn<PeerRow>>>(
    () => [
      {
        key: 'id',
        header: 'peer',
        sortable: true,
        width: '200px',
        cell: (row) => (
          <div className="cell-stack">
            <span className="cell-mono">{row.id}</span>
            {row.alias !== undefined && row.alias !== '' ? (
              <span className="cell-dim">{row.alias}</span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'connected',
        header: t('col.status'),
        width: '92px',
        sortable: true,
        sortValue: (row) => (row.connected ? 1 : 0),
        cell: (row) => (
          <span className={`pill ${row.connected ? 'done' : ''}`}>
            {row.connected ? 'online' : 'offline'}
          </span>
        ),
      },
      {
        key: 'clientName',
        header: 'client',
        cell: (row) => (
          <div className="cell-stack">
            <span>{row.clientName ?? '—'}</span>
            {row.clientVersion !== undefined ? (
              <span className="cell-dim">{row.clientVersion}</span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'clientIps',
        header: t('col.source'),
        width: '140px',
        cell: (row) => (
          <div className="cell-stack">
            <span className="cell-mono">{row.clientIps?.join(', ') ?? '—'}</span>
            {row.anonymous === true ? <span className="cell-dim">{t('peer.walkIn')}</span> : null}
          </div>
        ),
      },
      {
        key: 'lastSeenMs',
        header: t('col.lastSeen'),
        width: '104px',
        sortable: true,
        cell: (row) => <span className="cell-dim">{relTime(row.lastSeenMs)}</span>,
      },
    ],
    [locale],
  )

  const tokenColumns = useMemo<Array<TableColumn<TokenRow>>>(
    () => [
      { key: 'peer', header: 'peer', sortable: true, width: '180px', cell: (row) => <span className="cell-mono">{row.peer}</span> },
      {
        key: 'role',
        header: t('col.role'),
        width: '104px',
        sortable: true,
        cell: (row) => <span className={`pill ${row.role}`}>{row.role}</span>,
      },
      { key: 'owner', header: t('col.owner'), width: '120px', cell: (row) => <span>{row.owner ?? '—'}</span> },
      {
        key: 'token',
        header: 'token',
        cell: (row) => <span className="cell-mono cell-dim">{row.token}</span>,
      },
      {
        key: 'actions',
        header: '',
        width: '196px',
        align: 'right',
        cell: (row) =>
          pendingRevoke === row.peer ? (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => setPendingRevoke(null)}>
                {t('btn.cancel')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void revokeToken(row.peer)}>
                {t('btn.confirmRevoke')}
              </Button>
            </div>
          ) : (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => copyToken(row.token)}>
                {t('btn.copy')}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPendingRevoke(row.peer)}>
                {t('btn.revoke')}
              </Button>
            </div>
          ),
      },
    ],
    [copyToken, locale, pendingRevoke, revokeToken],
  )

  const taskColumns = useMemo<Array<TableColumn<TaskRow>>>(
    () => [
      {
        key: 'status',
        header: t('col.status'),
        width: '96px',
        sortable: true,
        cell: (row) => <span className={`pill ${row.status}`}>{row.status}</span>,
      },
      {
        key: 'from',
        header: t('col.flow'),
        width: '180px',
        sortable: true,
        cell: (row) => (
          <div className="cell-stack">
            <span className="cell-mono">
              {row.from} → {row.to}
            </span>
            <span className="cell-dim">
              {row.threadId !== undefined ? `thread ${row.threadId}` : clockTime(row.createdAt)}
              {typeof row.timeoutMs === 'number' ? ` · sla ${row.timeoutMs}ms` : ''}
            </span>
          </div>
        ),
      },
      {
        key: 'created',
        header: t('col.created'),
        width: '132px',
        sortable: true,
        sortValue: (row) => row.createdAt,
        cell: (row) => {
          // "Dec 16 · 3d" — absolute date first so staleness survives sorting,
          // compact age second so a same-day cluster stays readable.
          const date = new Date(row.createdAt).toLocaleDateString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
            month: 'short',
            day: 'numeric',
          })
          const days = Math.floor((Date.now() - row.createdAt) / 86_400_000)
          const age = days >= 1 ? t('time.dAge', { n: days }) : relTime(row.createdAt)
          return (
            <span className="cell-dim" title={clockTime(row.createdAt)}>
              {date} · {age}
            </span>
          )
        },
      },
      {
        key: 'prompt',
        header: t('col.task'),
        cell: (row) => (
          <span title={row.prompt}>
            {row.prompt === '' ? '—' : row.prompt}
            {row.docs !== undefined && row.docs.length > 0 ? (
              <span className="cell-dim"> · docs×{row.docs.length}</span>
            ) : null}
          </span>
        ),
      },
      {
        key: 'acks',
        header: t('col.ackTimeline'),
        width: '280px',
        cell: (row) => {
          const acks = row.acks ?? []
          const shown = acks.slice(-3)
          return (
            <div className="cell-actions" style={{ justifyContent: 'flex-start', flexWrap: 'wrap' }}>
              {shown.length === 0 ? <span className="cell-dim">{t('tasks.waitingAck')}</span> : null}
              {shown.map((ack) => (
                <span
                  className={`pill ${ack.status}`}
                  key={`${row.id}-${ack.ts}-${ack.from}`}
                  title={ack.note ?? `${ack.from} · ${clockTime(ack.ts)}`}
                >
                  {ack.from}: {ack.status}
                  {typeof ack.progress === 'number' ? ` ${ack.progress}%` : ''}
                  {ack.applied === false ? ' (ignored)' : ''}
                </span>
              ))}
              {acks.length > shown.length ? (
                <span className="cell-dim">+{acks.length - shown.length}</span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'actions',
        header: t('tasks.colActions'),
        width: '268px',
        align: 'right',
        cell: (row) =>
          pendingCancel === row.id ? (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => setPendingCancel(null)}>
                {t('btn.cancel')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void cancelTask(row.id)}>
                {t('tasks.confirmCancel')}
              </Button>
            </div>
          ) : pendingDeleteTask === row.id ? (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => setPendingDeleteTask(null)}>
                {t('btn.cancel')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void deleteTask(row.id)}>
                {t('tasks.confirmDelete')}
              </Button>
            </div>
          ) : (
            (() => {
              // Managers may act on any row (the hub enforces it); everyone
              // else keeps the sender rule — against the peer the hub actually
              // bound this session to, not a hardcoded console id.
              const mayMutate = isManager || (myPeer !== null && row.from === myPeer)
              const terminal = TERMINAL_TASK.includes(row.status)
              return (
                <div className="cell-actions">
                  <Button size="sm" variant="ghost" onClick={() => void checkTask(row.id)}>
                    {t('tasks.check')}
                  </Button>
                  {mayMutate && !terminal ? (
                    <Button size="sm" variant="ghost" onClick={() => startEdit(row)}>
                      {t('tasks.edit')}
                    </Button>
                  ) : null}
                  {mayMutate && !terminal ? (
                    <Button size="sm" variant="ghost" onClick={() => setPendingCancel(row.id)}>
                      {t('tasks.cancel')}
                    </Button>
                  ) : null}
                  {mayMutate && terminal ? (
                    <Button size="sm" variant="ghost" onClick={() => setPendingDeleteTask(row.id)}>
                      {t('tasks.delete')}
                    </Button>
                  ) : null}
                </div>
              )
            })()
          ),
      },
    ],
    [cancelTask, checkTask, deleteTask, isManager, locale, myPeer, pendingCancel, pendingDeleteTask, startEdit],
  )

  const groupColumns = useMemo<Array<TableColumn<GroupRow>>>(
    () => [
      { key: 'id', header: t('col.group'), sortable: true, width: '180px', cell: (row) => <span className="cell-mono">{row.name ?? row.id}</span> },
      {
        key: 'members',
        header: t('col.members'),
        cell: (row) => <span className="cell-mono">{row.members.join(', ')}</span>,
      },
      { key: 'createdBy', header: t('col.createdBy'), width: '140px', align: 'right', cell: (row) => <span className="cell-dim">{row.createdBy ?? '—'}</span> },
    ],
    [locale],
  )

  const docColumns = useMemo<Array<TableColumn<DocRow>>>(
    () => [
      {
        key: 'name',
        header: t('docs.colName'),
        sortable: true,
        cell: (row) => (
          <div className="cell-stack">
            <span className="cell-mono">{row.name}</span>
            <span className="cell-dim">{row.from}</span>
          </div>
        ),
      },
      {
        key: 'size',
        header: t('docs.colSize'),
        width: '84px',
        sortable: true,
        sortValue: (row) => row.size,
        cell: (row) => (
          <span className="cell-dim">{row.size >= 1024 ? `${(row.size / 1024).toFixed(1)} KB` : `${row.size} B`}</span>
        ),
      },
      {
        key: 'vis',
        header: t('docs.colVis'),
        width: '110px',
        sortable: true,
        sortValue: (row) => row.visibleTo?.length ?? 0,
        cell: (row) => (
          <span className="cell-dim" title={row.visibleTo?.join(', ')}>
            {row.visibleTo === undefined ? t('docs.everyone') : t('docs.nPrincipals', { n: row.visibleTo.length })}
          </span>
        ),
      },
      {
        key: 'updated',
        header: t('docs.colUpdated'),
        width: '96px',
        sortable: true,
        sortValue: (row) => row.updatedAt,
        cell: (row) => <span className="cell-dim">{relTime(row.updatedAt)}</span>,
      },
      {
        key: 'actions',
        header: '',
        width: '180px',
        align: 'right',
        cell: (row) =>
          pendingDocDelete === row.name ? (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => setPendingDocDelete(null)}>
                {t('btn.cancel')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => void deleteDoc(row.name)}>
                {t('docs.confirmDelete')}
              </Button>
            </div>
          ) : (
            <div className="cell-actions">
              <Button size="sm" variant="ghost" onClick={() => void openDoc(row.name)}>
                {t('docs.view')}
              </Button>
              {isManager ? (
                <Button size="sm" variant="ghost" onClick={() => setPendingDocDelete(row.name)}>
                  {t('docs.delete')}
                </Button>
              ) : null}
            </div>
          ),
      },
    ],
    [deleteDoc, isManager, locale, openDoc, pendingDocDelete],
  )

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="mark" aria-hidden>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
              <circle cx="12" cy="12" r="3.1" fill="currentColor" stroke="none" />
              <circle cx="12" cy="3.6" r="1.5" />
              <circle cx="19.3" cy="7.8" r="1.5" />
              <circle cx="19.3" cy="16.2" r="1.5" />
              <circle cx="12" cy="20.4" r="1.5" />
              <circle cx="4.7" cy="16.2" r="1.5" />
              <circle cx="4.7" cy="7.8" r="1.5" />
              <path d="M12 8.9V5.1M14.6 10.6l3.3-1.9M14.6 13.4l3.3 1.9M12 15.1v3.8M9.4 13.4l-3.3 1.9M9.4 10.6 6.1 8.7" />
            </svg>
          </span>
          <span>
            <div className="name">{t('app.title')}</div>
            <div className="sub">{t('app.sub')}</div>
          </span>
        </div>
        <span className={`chip ${conn === 'ok' ? 'ok' : conn === 'err' ? 'err' : ''}`}>
          {conn === 'ok' ? t('conn.ok') : conn === 'err' ? t('conn.err') : t('conn.off')}
        </span>
        <span className="chip info">{token === '' ? 'local' : 'remote'}</span>
        <span className="spacer" />
        <div className="field">
          <label htmlFor="token">token</label>
          <Input
            id="token"
            type="password"
            placeholder="manager token"
            value={token}
            onChange={setToken}
            autoComplete="off"
            spellCheck={false}
            className="token-field"
          />
        </div>
        <div className="field">
          <label htmlFor="endpoint">endpoint</label>
          <Input
            id="endpoint"
            value={endpoint}
            onChange={setEndpoint}
            spellCheck={false}
            placeholder="http://127.0.0.1:18764/mcp"
            className="endpoint-field"
          />
        </div>
        <Button variant="primary" disabled={busy} onClick={() => void connect()}>
          {busy ? t('conn.connecting') : conn === 'ok' ? t('conn.connectedBtn') : t('conn.reconnect')}
        </Button>
        <Button size="sm" variant="ghost" title={t('locale.switch')} onClick={switchLocale}>
          {locale === 'en' ? '中文' : 'EN'}
        </Button>
      </header>

      <nav className="kpis" aria-label="overview">
        <a className="kpi" href="#roster">
          <span className="num">{online}</span>
          <span className="lbl">{t('kpi.roster', { n: peers.length })}</span>
        </a>
        <a className="kpi" href="#tokens">
          <span className="num">{tokenApi === 'off' ? '–' : tokens.length}</span>
          <span className="lbl">{t('kpi.tokens')}</span>
        </a>
        <a className="kpi" href="#tasks">
          <span className="num">{tasks.length}</span>
          <span className="lbl">{t('kpi.tasks')}</span>
        </a>
        <a className="kpi" href="#groups">
          <span className="num">{groups.length}</span>
          <span className="lbl">{t('kpi.groups')}</span>
        </a>
        <a className="kpi" href="#feed">
          <span className="num">{messages.length}</span>
          <span className="lbl">{t('kpi.feed')}</span>
        </a>
      </nav>

      <main className="workspace">
        <div className="col">
          <section className="panel" id="roster">
            <header>
              <h2>{t('roster.title')}</h2>
              <span className="hint">{t('roster.hint', { online, total: peers.length })}</span>
            </header>
            <DataTable<PeerRow>
              rows={peers}
              columns={peerColumns}
              rowId={(row) => row.id}
              rowHeight={44}
              max={520}
              empty={t('roster.empty')}
            />
          </section>

          <section className="panel" id="tokens">
            <header>
              <h2>{t('tokens.title')}</h2>
              <span className="hint">
                {tokenApi === 'off'
                  ? t('tokens.localMode')
                  : t('tokens.rule')}
              </span>
              <div className="tools">
                <Button size="sm" variant="ghost" disabled={tokenApi === 'off'} onClick={toggleReveal}>
                  {reveal ? t('tokens.mask') : t('tokens.reveal')}
                </Button>
              </div>
            </header>
            {tokenApi === 'off' ? (
              <div className="empty">
                {t('tokens.remoteOnly1')}<code>--auth-tokens</code>{t('tokens.remoteOnly2')}
              </div>
            ) : (
              <>
                <div className="form-row">
                  <Input
                    className="form-field"
                    placeholder={t('tokens.peerPlaceholder')}
                    value={formPeer}
                    onChange={setFormPeer}
                    spellCheck={false}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void issueToken()
                    }}
                  />
                  <Select value={formRole} onValueChange={setFormRole} className="form-role">
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="agent">agent</SelectItem>
                      <SelectItem value="manager">manager</SelectItem>
                    </SelectContent>
                  </Select>
                  <Input
                    className="form-field"
                    placeholder={t('tokens.ownerPlaceholder')}
                    value={formOwner}
                    onChange={setFormOwner}
                    spellCheck={false}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void issueToken()
                    }}
                  />
                  <Button variant="primary" size="sm" disabled={issuing} onClick={() => void issueToken()}>
                    {issuing ? t('tokens.issuing') : t('tokens.issue')}
                  </Button>
                </div>
                <DataTable<TokenRow>
                  rows={tokens}
                  columns={tokenColumns}
                  rowId={(row) => row.peer}
                  rowHeight={44}
                  max={360}
                  empty={
                    tokenApi === 'err'
                      ? t('tokens.readFailed')
                      : t('tokens.empty')
                  }
                />
              </>
            )}
          </section>

          <section className="panel" id="tasks">
            <header>
              <h2>{t('kpi.tasks')}</h2>
              <span className="hint">{t('tasks.hint')}</span>
            </header>
            {editingId === null ? (
              <>
                <div className="form-row">
                  <Select value={formTaskTo} onValueChange={setFormTaskTo} className="form-role">
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">all</SelectItem>
                      {peers.map((p) => (
                        <SelectItem value={p.id} key={p.id}>
                          {p.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    className="form-field"
                    placeholder={t('tasks.promptPlaceholder')}
                    value={formTaskPrompt}
                    onChange={setFormTaskPrompt}
                    spellCheck={false}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') void delegateTask()
                    }}
                  />
                  <Button variant="primary" size="sm" disabled={assigning} onClick={() => void delegateTask()}>
                    {assigning ? t('tasks.assigning') : t('tasks.assign')}
                  </Button>
                </div>
                {docsList.length === 0 ? null : (
                  <div className="doc-chips" title={t('docs.attachHint')}>
                    {docsList.map((d) => (
                      <button
                        type="button"
                        key={d.name}
                        className={`doc-chip ${formTaskDocs.includes(d.name) ? 'on' : ''}`}
                        onClick={() =>
                          setFormTaskDocs((cur) =>
                            cur.includes(d.name)
                              ? cur.filter((x) => x !== d.name)
                              : cur.length >= 8
                                ? cur
                                : [...cur, d.name],
                          )
                        }
                      >
                        {d.name}
                      </button>
                    ))}
                  </div>
                )}
              </>
            ) : (
              <div className="edit-form">
                <textarea
                  className="form-textarea"
                  placeholder={t('tasks.editPromptPlaceholder')}
                  value={formEditPrompt}
                  onChange={(event) => setFormEditPrompt(event.target.value)}
                  rows={2}
                />
                <div className="form-row">
                  <Input
                    className="form-field"
                    placeholder={t('tasks.editContextPlaceholder')}
                    value={formEditContext}
                    onChange={setFormEditContext}
                    spellCheck={false}
                  />
                  <Input
                    className="form-field"
                    placeholder={t('tasks.editDeliverablePlaceholder')}
                    value={formEditDeliverable}
                    onChange={setFormEditDeliverable}
                    spellCheck={false}
                  />
                  <Select value={formEditPriority} onValueChange={setFormEditPriority} className="form-role">
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('tasks.priorityUnset')}</SelectItem>
                      <SelectItem value="0">p0</SelectItem>
                      <SelectItem value="1">p1</SelectItem>
                      <SelectItem value="2">p2</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button variant="primary" size="sm" disabled={savingEdit} onClick={() => void saveEdit()}>
                    {t('tasks.saveEdit')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setEditingId(null)}>
                    {t('btn.cancel')}
                  </Button>
                </div>
              </div>
            )}
            <DataTable<TaskRow>
              rows={tasks}
              columns={taskColumns}
              rowId={(row) => row.id}
              rowHeight={52}
              max={560}
              empty={t('tasks.empty')}
            />
          </section>
        </div>

        <div className="col">
          <section className="panel" id="identity">
            <header>
              <h2>{t('identity.title')}</h2>
              <span className="hint">{t('identity.hint')}</span>
            </header>
            <div className="flow">
              <div className="node">
                <b>{t('identity.people')}</b>
                <span>A · B · C</span>
              </div>
              <div className="arrow" aria-hidden>
                →
              </div>
              <div className="node">
                <b>{t('identity.token')}</b>
                <span>{t('identity.tokenSample')}</span>
              </div>
              <div className="arrow" aria-hidden>
                →
              </div>
              <div className="node">
                <b>{t('identity.peer')}</b>
                <span>{t('identity.mailbox')}</span>
              </div>
            </div>
            <div className="note">
              {t('identity.note1')}<code>token</code>{t('identity.note2')}
              <code>to:&quot;all&quot;</code>{t('identity.note3')}
              <code>127.0.0.1</code>{t('identity.note4')}
            </div>
            {invite === null ? null : (
              <>
                <div className="snippet-bar">
                  <span className="hint">{t('invite.hint', { peer: invite.peer })}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void copyText(buildMcpConfig(invite, mcpUrl(endpoint))).then((ok) => {
                        showToast({
                          title: ok ? t('copy.configCopied', { peer: invite.peer }) : t('copy.failed'),
                          description: ok ? t('copy.pasteHint') : t('copy.manualHint'),
                          status: ok ? 'success' : 'error',
                          duration: 2800,
                        })
                      })
                    }}
                  >
                    {t('invite.copyConfig')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setInvite(null)}>
                    {t('invite.collapse')}
                  </Button>
                </div>
                <pre className="snippet" tabIndex={0}>
                  {buildMcpConfig(invite, mcpUrl(endpoint))}
                </pre>
              </>
            )}
          </section>

          <section className="panel" id="groups">
            <header>
              <h2>{t('kpi.groups')}</h2>
              <span className="hint">{t('groups.hint')}</span>
            </header>
            <DataTable<GroupRow>
              rows={groups}
              columns={groupColumns}
              rowId={(row) => row.id}
              rowHeight={44}
              max={320}
              empty={t('groups.empty')}
            />
          </section>

          <section className="panel" id="docs">
            <header>
              <h2>{t('docs.title')}</h2>
              <span className="hint">{isManager ? t('docs.hint') : t('docs.hintRead')}</span>
            </header>
            {isManager ? (
              <div className="docs-form">
                <div className="form-row">
                  <Input
                    className="form-field"
                    placeholder={t('docs.namePlaceholder')}
                    value={formDocName}
                    onChange={setFormDocName}
                    spellCheck={false}
                  />
                  <label className="btn-file" title={t('docs.pickFile')}>
                    {t('docs.pickFile')}
                    <input
                      type="file"
                      accept=".txt,.md,text/plain,text/markdown"
                      onChange={(event) => {
                        const file = event.target.files?.[0]
                        if (file !== undefined) void pickDocFile(file)
                        event.target.value = ''
                      }}
                      hidden
                    />
                  </label>
                  <Button variant="primary" size="sm" disabled={uploadingDoc} onClick={() => void uploadDoc()}>
                    {uploadingDoc ? t('docs.saving') : t('docs.save')}
                  </Button>
                </div>
                <textarea
                  className="form-textarea"
                  placeholder={t('docs.textPlaceholder')}
                  value={formDocText}
                  onChange={(event) => setFormDocText(event.target.value)}
                  spellCheck={false}
                  rows={3}
                />
                <div className="doc-chips doc-vis" title={t('docs.visHint')}>
                  <span className="vis-label">{t('docs.visLabel')}</span>
                  <button
                    type="button"
                    className={`doc-chip ${docVisShown.length === 0 ? 'on' : ''}`}
                    onClick={() => {
                      setDocVisTouched(true)
                      setFormDocVis([])
                    }}
                  >
                    {t('docs.everyone')}
                  </button>
                  {[...peers.map((p) => p.id), ...groups.map((g) => g.id)].map((pid) => (
                    <button
                      type="button"
                      key={pid}
                      className={`doc-chip ${groups.some((g) => g.id === pid) ? 'group ' : ''}${docVisShown.includes(pid) ? 'on' : ''}`}
                      onClick={() => {
                        setDocVisTouched(true)
                        setFormDocVis(
                          docVisShown.includes(pid)
                            ? docVisShown.filter((x) => x !== pid)
                            : docVisShown.length >= 32
                              ? docVisShown
                              : [...docVisShown, pid],
                        )
                      }}
                    >
                      {pid}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <DataTable<DocRow>
              rows={docsList}
              columns={docColumns}
              rowId={(row) => row.name}
              rowHeight={44}
              max={320}
              empty={t('docs.empty')}
            />
            {viewingDoc === null ? null : (
              <div className="doc-view">
                <div className="snippet-bar">
                  <span className="hint cell-mono">{viewingDoc.name}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      void copyText(viewingDoc.text).then((ok) => {
                        showToast({
                          title: ok ? t('copy.docCopied') : t('copy.failed'),
                          description: ok ? t('copy.pasteHint') : t('copy.manualHint'),
                          status: ok ? 'success' : 'error',
                          duration: 2600,
                        })
                      })
                    }}
                  >
                    {t('btn.copy')}
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setViewingDoc(null)}>
                    {t('invite.collapse')}
                  </Button>
                </div>
                <pre className="snippet" tabIndex={0}>
                  {viewingDoc.text.length > 20_000
                    ? `${viewingDoc.text.slice(0, 20_000)}\n… ${viewingDoc.text.length} bytes total`
                    : viewingDoc.text}
                </pre>
              </div>
            )}
          </section>

          <section className="panel" id="feed">
            <header>
              <h2>{t('kpi.feed')}</h2>
              <span className="hint">{t('feed.recent', { n: messages.length })}</span>
            </header>
            <ul className="feed">
              {messages.length === 0 ? (
                <li className="empty">—</li>
              ) : (
                messages.map((m) => (
                  <li key={m.id}>
                    <div className="meta">
                      <span
                        className={`pill ${m.kind === 'task' ? 'timeout' : m.kind === 'ack' ? 'done' : ''}`}
                      >
                        {m.kind}
                      </span>
                      <span>
                        {m.from} → {m.to}
                      </span>
                      {m.threadId !== undefined ? <span>thread {m.threadId}</span> : null}
                      <span>{clockTime(m.ts)}</span>
                    </div>
                    <div className="body">
                      {typeof m.content === 'string' ? m.content : JSON.stringify(m.content)}
                    </div>
                  </li>
                ))
              )}
            </ul>
            <footer>
              {conn === 'ok'
                ? t('feed.connected') + (historyLimit === null ? '' : t('feed.historyLimit', { n: historyLimit }))
                : t('feed.waiting')}
            </footer>
          </section>
        </div>
      </main>

      <AnimatedToastStack
        toasts={toasts}
        position="bottom-right"
        placement="fixed"
        fixed
        maxVisible={3}
        onDismiss={dismissToast}
      />
    </div>
  )
}
