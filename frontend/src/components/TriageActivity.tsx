import { useEffect, useRef, useState } from 'react'
import { fetchTriageActivity, fetchTriageHistory, undoTriageEvent } from '../hooks/usePastes'
import type { TriageEvent } from '../hooks/usePastes'
import Button from '../ui/Button'
import EmptyState from '../ui/EmptyState'

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  reset: 'Reset',
  identical: 'All identical',
  auto_identical: 'Auto from identical',
  llm_accept: 'LLM accepted',
  auto_llm: 'Auto from LLM',
  undo: 'Undo',
  bulk: 'Bulk triage',
}

const FILTER_GROUPS = [
  {
    label: 'User actions',
    options: [
      { id: 'manual', label: 'Manual save', description: 'A single paste was triaged manually.' },
      { id: 'reset', label: 'Reset to New', description: 'A paste was set back to New.' },
      { id: 'identical', label: 'Applied to all identical', description: 'One decision was applied to every identical paste.' },
      { id: 'bulk', label: 'Bulk triage', description: 'A filtered result set was triaged in one batch.' },
      { id: 'llm_accept', label: 'LLM suggestion accepted', description: 'A stored LLM suggestion was accepted for one paste.' },
      { id: 'undo', label: 'Undo', description: 'A previous triage change was restored.' },
    ],
  },
  {
    label: 'Automatic',
    options: [
      { id: 'auto_identical', label: 'Auto-copied from identical', description: 'A new duplicate inherited an existing decision during indexing.' },
      { id: 'auto_llm', label: 'LLM auto-applied', description: 'The auto-apply prompt applied a selected LLM suggestion category.' },
    ],
  },
]

const FILTER_DESCRIPTIONS: Record<string, string> = Object.fromEntries(
  FILTER_GROUPS.flatMap(group => group.options.map(option => [option.id, option.description])),
)

const STATUS: Record<string, { label: string; color: string }> = {
  new: { label: 'New', color: '#8a8a8a' },
  reviewed: { label: 'Reviewed', color: '#3ecf7a' },
  false_positive: { label: 'False positive', color: '#d9a441' },
  escalated: { label: 'Needs action', color: '#ff004d' },
}

function statusOf(id?: string | null) {
  return STATUS[id || 'new'] || STATUS.new
}

interface EventCardProps {
  ev: TriageEvent
  grouped: boolean
  groupCount?: number
  expanded?: boolean
  nested?: boolean
  hideUndo?: boolean
  filtered?: boolean
  undoBusy: number | null
  onUndo: (eventId: number, pasteId: string) => void
  onToggleHistory?: (pasteId: string) => void
  onOpenPaste?: (id: string) => void
}

function EventCard({
  ev, grouped, groupCount = 1, expanded = false, nested = false,
  hideUndo = false, filtered = false, undoBusy, onUndo, onToggleHistory, onOpenPaste,
}: EventCardProps) {
  const oldOpt = statusOf(ev.old_status)
  const newOpt = statusOf(ev.new_status)
  const canExpand = grouped && groupCount > 1 && !nested

  return (
    <div className={`${nested
      ? 'rounded-control border border-line bg-bg px-3 py-2'
      : 'px-4 py-3'
    } ${ev.undone ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-label text-subtle">
          <span className="text-muted">{SOURCE_LABELS[ev.source] || ev.source}</span>
          {!nested && (
            ev.historical ? (
              <span className="max-w-[320px] truncate text-body text-ink"
                style={{ fontFamily: 'var(--font-mono)' }}
                title={ev.paste_label || ev.paste_id}>
                {ev.paste_label || ev.paste_id}
              </span>
            ) : (
              <button onClick={() => onOpenPaste?.(ev.paste_id)}
                className="max-w-[320px] truncate text-left text-body text-ink transition-colors hover:text-info cursor-pointer"
                style={{ fontFamily: 'var(--font-mono)' }}
                title={ev.paste_label || ev.paste_id}>
                {ev.paste_label || ev.paste_id}
              </button>
            )
          )}
          {!nested && ev.historical && (
            <span className="text-warning"
              title="This event predates the current paste row or index generation. It is kept as historical audit data.">
              historical
            </span>
          )}
          {canExpand && (
            <span className="text-subtle">
              {groupCount} {filtered ? 'matching changes' : 'changes'}
            </span>
          )}
          <span>{new Date(ev.created_at).toLocaleString()}</span>
          {ev.actor && <span>· {ev.actor}</span>}
          {ev.undone && <span className="text-subtle">undone</span>}
        </div>
        <div className="flex items-center gap-2">
          {canExpand && (
            <Button variant="ghost" size="sm" onClick={() => onToggleHistory?.(ev.paste_id)}>
              {expanded ? 'Hide history' : 'History'}
            </Button>
          )}
          {ev.undoable && !hideUndo && (
            <Button variant="danger" size="sm" onClick={() => onUndo(ev.id, ev.paste_id)}
              disabled={undoBusy === ev.id}>
              {undoBusy === ev.id ? 'Undoing...' : 'Undo'}
            </Button>
          )}
        </div>
      </div>
      <div className={`${nested ? 'mt-1' : 'mt-1.5'} flex flex-wrap items-center gap-1.5 text-meta`}>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: oldOpt.color }} />
          <span className="text-muted">{oldOpt.label}</span>
        </span>
        <span className="text-subtle">→</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: newOpt.color }} />
          <span className="text-ink">{newOpt.label}</span>
        </span>
        {ev.new_note && ev.new_note !== ev.old_note && (
          <span className="truncate text-subtle" title={ev.new_note}>· {ev.new_note}</span>
        )}
        {ev.source === 'auto_identical' && ev.new_source && (
          <span className="text-subtle">· auto from {ev.new_source}</span>
        )}
      </div>
      {ev.content_changed && (
        <div className="mt-1 text-label text-warning">Content changed since this decision.</div>
      )}
    </div>
  )
}

interface Props {
  onOpenPaste?: (id: string) => void
}

export default function TriageActivity({ onOpenPaste }: Props) {
  const [events, setEvents] = useState<TriageEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [total, setTotal] = useState<number | null>(null)
  const [nextCursor, setNextCursor] = useState<number | null>(null)
  const [snapshotId, setSnapshotId] = useState<number | null>(null)
  const [moreLoading, setMoreLoading] = useState(false)
  const [moreError, setMoreError] = useState<string | null>(null)
  const activityReqId = useRef(0)
  const [source, setSource] = useState('')
  const [grouped, setGrouped] = useState(true)
  const [windowDays, setWindowDays] = useState(90)
  const [undoBusy, setUndoBusy] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [historyById, setHistoryById] = useState<Record<string, TriageEvent[]>>({})
  const [historyLoading, setHistoryLoading] = useState<string | null>(null)

  const load = async (silent = false) => {
    const reqId = ++activityReqId.current
    if (!silent) setLoading(true)
    setError(null)
    setMoreError(null)
    setMoreLoading(false)
    try {
      const page = await fetchTriageActivity(
        100, source || undefined, grouped ? 'paste' : 'event', windowDays,
      )
      if (reqId !== activityReqId.current) return
      setEvents(page.events)
      setTotal(page.total)
      setNextCursor(page.next_before_id)
      setSnapshotId(page.snapshot_id)
    } catch {
      if (reqId !== activityReqId.current) return
      setError('Failed to load triage activity')
    } finally {
      if (reqId === activityReqId.current && !silent) setLoading(false)
    }
  }

  const loadMore = async () => {
    if (moreLoading || nextCursor === null) return
    const reqId = activityReqId.current
    setMoreLoading(true)
    setMoreError(null)
    try {
      const page = await fetchTriageActivity(
        100, source || undefined, grouped ? 'paste' : 'event', windowDays,
        nextCursor, snapshotId,
      )
      if (reqId !== activityReqId.current) return
      setEvents(prev => {
        const seen = new Set(prev.map(ev => grouped ? ev.paste_id : ev.id))
        return [
          ...prev,
          ...page.events.filter(ev => !seen.has(grouped ? ev.paste_id : ev.id)),
        ]
      })
      if (page.total !== null) setTotal(page.total)
      setNextCursor(page.next_before_id)
      if (page.snapshot_id !== null) setSnapshotId(page.snapshot_id)
    } catch {
      if (reqId !== activityReqId.current) return
      setMoreError('Failed to load more triage activity')
    } finally {
      if (reqId === activityReqId.current) setMoreLoading(false)
    }
  }

  useEffect(() => {
    setExpanded(null)
    void load()
  }, [source, grouped, windowDays])

  const toggleHistory = async (pasteId: string) => {
    if (expanded === pasteId) {
      setExpanded(null)
      return
    }
    setExpanded(pasteId)
    if (historyById[pasteId]) return
    setHistoryLoading(pasteId)
    setMsg(null)
    try {
      const rows = await fetchTriageHistory(pasteId, 1000)
      setHistoryById(prev => ({ ...prev, [pasteId]: rows }))
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Failed to load history')
    } finally {
      setHistoryLoading(null)
    }
  }

  const reloadHistory = async (pasteId: string) => {
    if (expanded !== pasteId) {
      setHistoryById(prev => {
        const next = { ...prev }
        delete next[pasteId]
        return next
      })
      return
    }
    setHistoryLoading(pasteId)
    try {
      const rows = await fetchTriageHistory(pasteId, 1000)
      setHistoryById(prev => ({ ...prev, [pasteId]: rows }))
    } catch {
      /* the feed refresh below is enough */
    } finally {
      setHistoryLoading(null)
    }
  }

  const handleUndo = async (eventId: number, pasteId: string) => {
    setUndoBusy(eventId)
    setMsg(null)
    try {
      const res = await undoTriageEvent(eventId)
      setMsg(res.content_changed
        ? 'Change undone. Content changed since that decision.'
        : 'Change undone.')
      load(true)
      await reloadHistory(pasteId)
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Undo failed')
    } finally {
      setUndoBusy(null)
    }
  }

  const totalCount = total ?? events.length
  const moreAvailable = nextCursor !== null &&
    (total === null || events.length < totalCount)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-meta text-subtle">
          {loading
            ? 'Loading activity...'
            : `Showing ${events.length.toLocaleString()} of ${totalCount.toLocaleString()} ${grouped ? 'paste' : 'event'}${totalCount === 1 ? '' : 's'} with triage activity ${windowDays === 0 ? 'of all time' : `in the last ${windowDays} days`}`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-control border border-line p-0.5">
            <button onClick={() => setGrouped(true)}
              className={`rounded px-2 py-1 text-label transition-all cursor-pointer ${
                grouped ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
              }`}>
              One row per paste
            </button>
            <button onClick={() => setGrouped(false)}
              className={`rounded px-2 py-1 text-label transition-all cursor-pointer ${
                !grouped ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
              }`}>
              Every event
            </button>
          </div>
          <select
            value={windowDays}
            onChange={e => setWindowDays(Number(e.target.value))}
            style={{ colorScheme: 'dark' }}
            className="h-8 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none"
          >
            <option value={7}>Last 7 days</option>
            <option value={30}>Last 30 days</option>
            <option value={90}>Last 90 days</option>
            <option value={365}>Last year</option>
            <option value={0}>All time</option>
          </select>
          <select
            value={source}
            onChange={e => setSource(e.target.value)}
            style={{ colorScheme: 'dark' }}
            className="h-8 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none"
          >
            <option value="">All sources</option>
            {FILTER_GROUPS.map(group => (
              <optgroup key={group.label} label={group.label}>
                {group.options.map(option => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
          <Button variant="ghost" size="sm" onClick={() => void load()}>Refresh</Button>
        </div>
      </div>

      <div className="text-label text-subtle">
        {source
          ? FILTER_DESCRIPTIONS[source] || source
          : 'Every triage change, including automatic and LLM events.'}
      </div>

      {msg && <div className="text-label text-muted">{msg}</div>}

      {loading ? (
        <div className="flex h-32 items-center justify-center text-subtle">Loading...</div>
      ) : error ? (
        <div className="flex h-32 items-center justify-center text-meta text-accent">{error}</div>
      ) : events.length === 0 ? (
        <EmptyState
          title="No triage activity yet"
          description="Manual decisions and automatic triage events will appear here."
        />
      ) : (
        <>
        <div className="divide-y divide-line rounded-panel border border-line bg-surface">
          {events.map(ev => {
            const groupCount = ev.event_count ?? 1
            const isExpanded = grouped && expanded === ev.paste_id
            return (
              <div key={grouped ? `group-${ev.paste_id}` : `event-${ev.id}`}>
                <EventCard
                  ev={ev}
                  grouped={grouped}
                  groupCount={groupCount}
                  expanded={isExpanded}
                  filtered={!!source}
                  undoBusy={undoBusy}
                  onUndo={handleUndo}
                  onToggleHistory={toggleHistory}
                  onOpenPaste={onOpenPaste}
                />
                {isExpanded && (
                  <div className="ml-2 mt-2 space-y-1 border-l border-line pb-3 pl-3">
                    {historyLoading === ev.paste_id ? (
                      <div className="py-1 text-label text-subtle">Loading history...</div>
                    ) : (historyById[ev.paste_id] || []).map(h => (
                      <EventCard
                        key={h.id}
                        ev={h}
                        grouped={false}
                        nested
                        hideUndo={h.id === ev.id}
                        undoBusy={undoBusy}
                        onUndo={handleUndo}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {moreAvailable && (
          <div className="flex flex-col items-center gap-2 pt-1">
            <Button variant="secondary" size="sm" onClick={() => void loadMore()}
              disabled={moreLoading}>
              {moreLoading ? 'Loading...' : 'Load more'}
            </Button>
            {moreError && (
              <div role="alert" className="text-label text-accent">{moreError}</div>
            )}
          </div>
        )}
        </>
      )}
    </div>
  )
}
