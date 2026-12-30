import { useEffect, useRef, useState } from 'react'
import { fetchTriageActivity, fetchTriageHistory, fetchTriageBatchEvents, undoTriageEvent, undoTriageBatch } from '../hooks/usePastes'
import type { TriageEvent } from '../hooks/usePastes'
import Button from '../ui/Button'
import EmptyState from '../ui/EmptyState'
import LoadingState from '../ui/LoadingState'
import { hasCapability } from '../lib/permissions'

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

const BATCH_EVENTS_PAGE_SIZE = 100

const STATUS: Record<string, { label: string; color: string }> = {
  new: { label: 'New', color: 'var(--color-subtle)' },
  reviewed: { label: 'Reviewed', color: 'var(--color-success)' },
  false_positive: { label: 'False positive', color: 'var(--color-warning)' },
  escalated: { label: 'Needs action', color: 'var(--color-high)' },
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
  showPaste?: boolean
  hideUndo?: boolean
  filtered?: boolean
  undoBusy: number | null
  canUndo?: boolean
  onUndo: (eventId: number, pasteId: string) => void
  onToggleHistory?: (pasteId: string) => void
  onOpenPaste?: (id: string) => void
}

function EventCard({
  ev, grouped, groupCount = 1, expanded = false, nested = false,
  showPaste = false, hideUndo = false, filtered = false, undoBusy, canUndo = true, onUndo,
  onToggleHistory, onOpenPaste,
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
          {(!nested || showPaste) && (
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
          {(!nested || showPaste) && ev.historical && (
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
          {ev.undoable && !hideUndo && canUndo && (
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


function runTimeRange(ev: TriageEvent): string {
  const start = ev.first_at || ev.created_at
  const end = ev.last_at || ev.created_at
  const startText = new Date(start).toLocaleString()
  const endText = new Date(end).toLocaleString()
  return startText === endText ? startText : `${startText} – ${endText}`
}

interface RunCardProps {
  ev: TriageEvent
  expanded: boolean
  events: TriageEvent[]
  eventsLoading: boolean
  eventsHasMore: boolean
  eventsMoreLoading: boolean
  eventsMoreError: string | null
  undoBusy: boolean
  canUndoBatch?: boolean
  onToggle: (batchId: string) => void
  onLoadMore: (batchId: string) => void
  onUndo: (batchId: string) => void
  onOpenPaste?: (id: string) => void
}

function RunCard({
  ev, expanded, events, eventsLoading, eventsHasMore, eventsMoreLoading,
  eventsMoreError, undoBusy, canUndoBatch = false, onToggle, onLoadMore, onUndo, onOpenPaste,
}: RunCardProps) {
  const batchId = ev.batch_id
  const pasteCount = ev.paste_count ?? 1
  const eventCount = ev.event_count ?? 1
  const actorCount = ev.actor_count ?? 1
  const activeCount = ev.active_event_count ?? 0
  const allUndone = activeCount === 0
  const newMixed = (ev.new_status_count ?? 1) > 1
  const oldMixed = (ev.old_status_count ?? 1) > 1
  const oldOpt = statusOf(ev.old_status)
  const newOpt = statusOf(ev.new_status)
  const countText = pasteCount === eventCount
    ? `${pasteCount.toLocaleString()} paste${pasteCount === 1 ? '' : 's'}`
    : `${pasteCount.toLocaleString()} paste${pasteCount === 1 ? '' : 's'} · ${eventCount.toLocaleString()} event${eventCount === 1 ? '' : 's'}`

  return (
    <div className={`${allUndone ? 'opacity-60' : ''} px-4 py-3`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-label text-subtle">
          <span className="text-muted">{SOURCE_LABELS[ev.source] || ev.source}</span>
          <span className="rounded bg-raised px-1.5 py-0.5 text-label text-subtle"
            style={{ fontFamily: 'var(--font-mono)' }} title={`Batch ${batchId}`}>
            batch {batchId.slice(0, 8)}
          </span>
          <span className="text-body text-ink" title={`${pasteCount.toLocaleString()} pastes, ${eventCount.toLocaleString()} events`}>
            {countText}
          </span>
          <span>{runTimeRange(ev)}</span>
          {ev.actor && (
            <span title={actorCount > 1 ? `${actorCount.toLocaleString()} actors` : ev.actor}>
              · {ev.actor}{actorCount > 1 ? ` +${(actorCount - 1).toLocaleString()} more` : ''}
            </span>
          )}
          {allUndone && <span className="text-subtle">undone</span>}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => onToggle(batchId)}>
            {expanded ? 'Hide events' : 'Show events'}
          </Button>
          {activeCount > 0 && canUndoBatch && (
            <Button variant="danger" size="sm" onClick={() => onUndo(batchId)}
              disabled={undoBusy}>
              {undoBusy ? 'Undoing...' : 'Undo'}
            </Button>
          )}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-meta">
        {newMixed ? (
          <span className="text-muted">Multiple outcomes across {eventCount.toLocaleString()} events</span>
        ) : (
          <>
            {oldMixed ? (
              <span className="text-muted">Mixed previous statuses</span>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: oldOpt.color }} />
                <span className="text-muted">{oldOpt.label}</span>
              </span>
            )}
            <span className="text-subtle">→</span>
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: newOpt.color }} />
              <span className="text-ink">{newOpt.label}</span>
            </span>
          </>
        )}
        {ev.new_note && ev.new_note !== ev.old_note && (
          <span className="truncate text-subtle" title={ev.new_note}>· {ev.new_note}</span>
        )}
      </div>
      {expanded && (
        <div className="ml-2 mt-2 space-y-1 border-l border-line pb-3 pl-3">
          {eventsLoading ? (
            <LoadingState inline label="Loading events..." className="py-1" />
          ) : events.length === 0 ? (
            <div className="py-1 text-label text-subtle">No events found.</div>
          ) : events.map(h => (
            <EventCard
              key={h.id}
              ev={h}
              grouped={false}
              nested
              showPaste
              hideUndo
              undoBusy={0}
              onUndo={() => {}}
              onOpenPaste={onOpenPaste}
            />
          ))}
          {!eventsLoading && events.length > 0 && (
            eventCount > events.length || eventsHasMore || eventsMoreError
          ) && (
            <div className="flex flex-col items-start gap-2 pt-1">
              {eventCount > events.length && (
                <div className="text-label text-subtle">
                  Showing {events.length.toLocaleString()} of {eventCount.toLocaleString()} events.
                </div>
              )}
              {eventsHasMore && (
                <Button variant="secondary" size="sm"
                  onClick={() => onLoadMore(batchId)}
                  disabled={eventsMoreLoading}>
                  {eventsMoreLoading ? 'Loading...' : 'Load more events'}
                </Button>
              )}
              {eventsMoreError && (
                <div role="alert" className="text-label text-accent">
                  {eventsMoreError}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

interface Props {
  role?: string
  onOpenPaste?: (id: string) => void
}

interface BatchPageState {
  nextBeforeId: number | null
  loadingMore: boolean
  error: string | null
}

export default function TriageActivity({ role = 'viewer', onOpenPaste }: Props) {
  const canUndoEvents = hasCapability(role, 'undo_single')
  const canUndoBatch = hasCapability(role, 'undo_batch')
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
  const [view, setView] = useState<'run' | 'paste' | 'event'>('run')
  const [loadedView, setLoadedView] = useState<'run' | 'paste' | 'event'>('run')
  const [windowDays, setWindowDays] = useState(90)
  const [undoBusy, setUndoBusy] = useState<number | null>(null)
  const [undoBatchBusy, setUndoBatchBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [historyById, setHistoryById] = useState<Record<string, TriageEvent[]>>({})
  const [batchPages, setBatchPages] = useState<Record<string, BatchPageState>>({})
  const [historyLoading, setHistoryLoading] = useState<string | null>(null)

  const apiGroupBy = view === 'paste' ? 'paste' : view === 'event' ? 'event' : 'run'

  const load = async (silent = false) => {
    const reqId = ++activityReqId.current
    const requestedView = view
    if (!silent) setLoading(true)
    setError(null)
    setMoreError(null)
    setMoreLoading(false)
    try {
      const page = await fetchTriageActivity(
        100, source || undefined, apiGroupBy, windowDays,
      )
      if (reqId !== activityReqId.current) return
      setEvents(page.events)
      setLoadedView(requestedView)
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

  const activityKey = (ev: TriageEvent) => {
    if (loadedView === 'paste') return `paste:${ev.paste_id}`
    if (loadedView === 'run' && ev.batch_id) return `batch:${ev.batch_id}`
    return `event:${ev.id}`
  }

  const loadMore = async () => {
    if (loading || moreLoading || nextCursor === null) return
    const reqId = activityReqId.current
    setMoreLoading(true)
    setMoreError(null)
    try {
      const page = await fetchTriageActivity(
        100, source || undefined, apiGroupBy, windowDays,
        nextCursor, snapshotId,
      )
      if (reqId !== activityReqId.current) return
      setEvents(prev => {
        const seen = new Set(prev.map(activityKey))
        return [
          ...prev,
          ...page.events.filter(ev => !seen.has(activityKey(ev))),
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
  }, [source, view, windowDays])

  const toggleExpanded = async (
    key: string,
    loader: () => Promise<TriageEvent[]>,
    errorFallback: string,
  ) => {
    if (expanded === key) {
      setExpanded(null)
      return
    }
    setExpanded(key)
    if (historyById[key]) return
    setHistoryLoading(key)
    setMsg(null)
    try {
      const rows = await loader()
      setHistoryById(prev => ({ ...prev, [key]: rows }))
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : errorFallback)
    } finally {
      setHistoryLoading(null)
    }
  }

  const togglePasteHistory = (pasteId: string) => {
    const key = `paste:${pasteId}`
    void toggleExpanded(
      key,
      () => fetchTriageHistory(pasteId, 1000),
      'Failed to load history',
    )
  }

  const loadBatchEvents = async (batchId: string) => {
    const key = `batch:${batchId}`
    setHistoryLoading(key)
    setMsg(null)
    try {
      const page = await fetchTriageBatchEvents(batchId, BATCH_EVENTS_PAGE_SIZE)
      setHistoryById(prev => ({ ...prev, [key]: page.events }))
      setBatchPages(prev => ({
        ...prev,
        [key]: {
          nextBeforeId: page.next_before_id,
          loadingMore: false,
          error: null,
        },
      }))
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Failed to load batch events')
    } finally {
      setHistoryLoading(null)
    }
  }

  const toggleBatchEvents = (batchId: string) => {
    const key = `batch:${batchId}`
    if (expanded === key) {
      setExpanded(null)
      return
    }
    setExpanded(key)
    if (historyById[key]) return
    void loadBatchEvents(batchId)
  }

  const loadMoreBatchEvents = async (batchId: string) => {
    const key = `batch:${batchId}`
    const current = batchPages[key]
    if (!current || current.nextBeforeId === null || current.loadingMore) return
    setBatchPages(prev => prev[key] ? {
      ...prev,
      [key]: { ...prev[key], loadingMore: true, error: null },
    } : prev)
    try {
      const page = await fetchTriageBatchEvents(
        batchId, BATCH_EVENTS_PAGE_SIZE, current.nextBeforeId,
      )
      setHistoryById(prev => {
        const existing = prev[key] || []
        const seen = new Set(existing.map(ev => ev.id))
        return {
          ...prev,
          [key]: [
            ...existing,
            ...page.events.filter(ev => !seen.has(ev.id)),
          ],
        }
      })
      setBatchPages(prev => prev[key] ? {
        ...prev,
        [key]: {
          nextBeforeId: page.next_before_id,
          loadingMore: false,
          error: null,
        },
      } : prev)
    } catch (e: unknown) {
      setBatchPages(prev => prev[key] ? {
        ...prev,
        [key]: {
          ...prev[key],
          loadingMore: false,
          error: e instanceof Error ? e.message : 'Failed to load more batch events',
        },
      } : prev)
    }
  }

  const reloadExpanded = async (
    key: string,
    loader: () => Promise<TriageEvent[]>,
  ) => {
    if (expanded !== key) {
      setHistoryById(prev => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      return
    }
    setHistoryLoading(key)
    try {
      const rows = await loader()
      setHistoryById(prev => ({ ...prev, [key]: rows }))
    } catch {
      /* the feed refresh below is enough */
    } finally {
      setHistoryLoading(null)
    }
  }

  const reloadBatchEvents = async (batchId: string) => {
    const key = `batch:${batchId}`
    if (expanded !== key) {
      setHistoryById(prev => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      setBatchPages(prev => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
      return
    }
    setHistoryLoading(key)
    try {
      const page = await fetchTriageBatchEvents(batchId, BATCH_EVENTS_PAGE_SIZE)
      setHistoryById(prev => ({ ...prev, [key]: page.events }))
      setBatchPages(prev => ({
        ...prev,
        [key]: {
          nextBeforeId: page.next_before_id,
          loadingMore: false,
          error: null,
        },
      }))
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
      await load(true)
      await reloadExpanded(
        `paste:${pasteId}`,
        () => fetchTriageHistory(pasteId, 1000),
      )
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Undo failed')
    } finally {
      setUndoBusy(null)
    }
  }

  const handleUndoBatch = async (batchId: string) => {
    setUndoBatchBusy(batchId)
    setMsg(null)
    try {
      const res = await undoTriageBatch(batchId)
      setMsg(
        `Undid ${res.undone} change${res.undone === 1 ? '' : 's'}`
        + (res.skipped > 0 ? `, skipped ${res.skipped}` : '')
        + (res.content_changed > 0 ? ', content changed since review' : ''),
      )
      await load(true)
      await reloadBatchEvents(batchId)
    } catch (e: unknown) {
      setMsg(e instanceof Error ? e.message : 'Undo failed')
    } finally {
      setUndoBatchBusy(null)
    }
  }

  const totalCount = total ?? events.length
  const moreAvailable = nextCursor !== null &&
    (total === null || events.length < totalCount)
  const windowText = windowDays === 0
    ? 'of all time'
    : `in the last ${windowDays} days`
  const noun = view === 'run'
    ? (totalCount === 1 ? 'activity entry' : 'activity entries')
    : `${view === 'paste' ? 'paste' : 'event'}${totalCount === 1 ? '' : 's'}`
  const summary = view === 'run'
    ? `Showing ${events.length.toLocaleString()} of ${totalCount.toLocaleString()} ${noun} ${windowText}`
    : `Showing ${events.length.toLocaleString()} of ${totalCount.toLocaleString()} ${noun} with triage activity ${windowText}`

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-meta text-subtle">
          {loading
            ? (events.length > 0 ? 'Updating activity...' : 'Loading activity...')
            : error ? 'Activity unavailable' : summary}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-control border border-line p-0.5" role="group" aria-label="Activity view">
            {([
              { id: 'run', label: 'Runs', title: 'Collapse batch operations into one row' },
              { id: 'paste', label: 'One row per paste', title: 'Latest event per paste' },
              { id: 'event', label: 'Every event', title: 'One row per event' },
            ] as const).map(option => (
              <button key={option.id} onClick={() => setView(option.id)}
                title={option.title}
                className={`inline-flex min-h-9 items-center rounded px-2 py-1 text-label transition-all cursor-pointer sm:min-h-0 ${
                  view === option.id ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
                }`}>
                {option.label}
              </button>
            ))}
          </div>
          <select
            value={windowDays}
            onChange={e => setWindowDays(Number(e.target.value))}
            style={{ colorScheme: 'dark' }}
            className="h-9 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none sm:h-8"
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
            className="h-9 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none sm:h-8"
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

      {loading && events.length === 0 ? (
        <LoadingState label="Loading activity..." />
      ) : error ? (
        <div className="flex h-32 items-center justify-center text-meta text-accent">{error}</div>
      ) : events.length === 0 ? (
        <EmptyState
          title="No triage activity yet"
          description="Manual decisions, batch runs, and automatic triage events will appear here."
        />
      ) : (
        <>
        <div
          className={`divide-y divide-line rounded-panel border border-line bg-surface transition-opacity ${
            loading ? 'pointer-events-none opacity-50' : ''
          }`}
          aria-busy={loading}
        >
          {loadedView === 'run' ? events.map(ev => {
            const key = activityKey(ev)
            if (ev.batch_id) {
              return (
                <div key={key}>
                  <RunCard
                    ev={ev}
                    expanded={expanded === key}
                    events={historyById[key] || []}
                    eventsLoading={historyLoading === key}
                    eventsHasMore={batchPages[key]?.nextBeforeId != null}
                    eventsMoreLoading={batchPages[key]?.loadingMore ?? false}
                    eventsMoreError={batchPages[key]?.error ?? null}
                    undoBusy={undoBatchBusy === ev.batch_id}
                    canUndoBatch={canUndoBatch}
                    onToggle={batchId => toggleBatchEvents(batchId)}
                    onLoadMore={batchId => void loadMoreBatchEvents(batchId)}
                    onUndo={batchId => void handleUndoBatch(batchId)}
                    onOpenPaste={onOpenPaste}
                  />
                </div>
              )
            }
            return (
              <div key={key}>
                <EventCard
                  ev={ev}
                  grouped={false}
                  undoBusy={undoBusy}
                  canUndo={canUndoEvents}
                  onUndo={handleUndo}
                  onOpenPaste={onOpenPaste}
                />
              </div>
            )
          }) : events.map(ev => {
            const groupCount = ev.event_count ?? 1
            const isPasteView = loadedView === 'paste'
            const expandKey = `paste:${ev.paste_id}`
            const isExpanded = isPasteView && expanded === expandKey
            return (
              <div key={isPasteView ? `group-${ev.paste_id}` : `event-${ev.id}`}>
                <EventCard
                  ev={ev}
                  grouped={isPasteView}
                  groupCount={groupCount}
                  expanded={isExpanded}
                  filtered={!!source}
                  undoBusy={undoBusy}
                  canUndo={canUndoEvents}
                  onUndo={handleUndo}
                  onToggleHistory={togglePasteHistory}
                  onOpenPaste={onOpenPaste}
                />
                {isExpanded && (
                  <div className="ml-2 mt-2 space-y-1 border-l border-line pb-3 pl-3">
                    {historyLoading === expandKey ? (
                      <LoadingState inline label="Loading history..." className="py-1" />
                    ) : (historyById[expandKey] || []).map(h => (
                      <EventCard
                        key={h.id}
                        ev={h}
                        grouped={false}
                        nested
                        hideUndo={h.id === ev.id}
                        undoBusy={undoBusy}
                        canUndo={canUndoEvents}
                        onUndo={handleUndo}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        {!loading && moreAvailable && (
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
