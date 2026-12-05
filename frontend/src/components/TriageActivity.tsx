import { useEffect, useState } from 'react'
import { fetchTriageActivity, fetchTriageHistory, undoTriageEvent } from '../hooks/usePastes'
import type { TriageEvent } from '../hooks/usePastes'

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  reset: 'Reset',
  identical: 'All identical',
  auto_identical: 'Auto from identical',
  llm_accept: 'LLM accepted',
  auto_llm: 'Auto from LLM',
  undo: 'Undo',
}

const FILTER_GROUPS = [
  {
    label: 'User actions',
    options: [
      { id: 'manual', label: 'Manual save', description: 'A single paste was triaged manually.' },
      { id: 'reset', label: 'Reset to New', description: 'A paste was set back to New.' },
      { id: 'identical', label: 'Applied to all identical', description: 'One decision was applied to every identical paste.' },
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
  reviewed: { label: 'Reviewed', color: '#00ff41' },
  false_positive: { label: 'False positive', color: '#ffd700' },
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
    <div className={`rounded-lg border border-[#222222] bg-[#131313] ${
      nested ? 'px-3 py-2' : 'px-4 py-3'
    } ${ev.undone ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#666666]">
          <span className="rounded bg-[#1a1a1a] px-1.5 py-0.5 text-[10px] text-[#999999]">
            {SOURCE_LABELS[ev.source] || ev.source}
          </span>
          {!nested && (
            ev.historical ? (
              <span className="max-w-[320px] truncate text-[#c8c8c8]"
                style={{ fontFamily: 'var(--font-mono)' }}
                title={ev.paste_label || ev.paste_id}>
                {ev.paste_label || ev.paste_id}
              </span>
            ) : (
              <button onClick={() => onOpenPaste?.(ev.paste_id)}
                className="max-w-[320px] truncate text-left text-[#c8c8c8] transition-colors hover:text-[#00e5ff] cursor-pointer"
                style={{ fontFamily: 'var(--font-mono)' }}
                title={ev.paste_label || ev.paste_id}>
                {ev.paste_label || ev.paste_id}
              </button>
            )
          )}
          {!nested && ev.historical && (
            <span className="rounded bg-[#ffd700]/10 px-1.5 py-0.5 text-[10px] text-[#ffd700]"
              title="This event predates the current paste row or index generation. It is kept as historical audit data.">
              historical
            </span>
          )}
          {canExpand && (
            <span className="rounded bg-[#1a1a1a] px-1.5 py-0.5 text-[10px] text-[#888888]">
              {groupCount} {filtered ? 'matching changes' : 'changes'}
            </span>
          )}
          <span>{new Date(ev.created_at).toLocaleString()}</span>
          {ev.actor && <span>· {ev.actor}</span>}
          {ev.undone && (
            <span className="rounded bg-[#ff004d]/10 px-1.5 py-0.5 text-[10px] text-[#ff004d]/80">undone</span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {canExpand && (
            <button onClick={() => onToggleHistory?.(ev.paste_id)}
              className="rounded-md border border-[#222222] px-2.5 py-1 text-[10px] text-[#888888] transition-all hover:border-[#00e5ff] hover:text-[#00e5ff] cursor-pointer">
              {expanded ? 'Hide history' : 'History'}
            </button>
          )}
          {ev.undoable && !hideUndo && (
            <button onClick={() => onUndo(ev.id, ev.paste_id)} disabled={undoBusy === ev.id}
              className="rounded-md border border-[#ff004d]/30 px-2.5 py-1 text-[10px] text-[#ff004d]/90 transition-all hover:bg-[#ff004d]/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
              {undoBusy === ev.id ? 'Undoing...' : 'Undo'}
            </button>
          )}
        </div>
      </div>
      <div className={`${nested ? 'mt-1' : 'mt-1.5'} flex flex-wrap items-center gap-1.5 text-xs`}>
        <span style={{ color: oldOpt.color }}>{oldOpt.label}</span>
        <span className="text-[#3a3a3a]">→</span>
        <span style={{ color: newOpt.color }}>{newOpt.label}</span>
        {ev.new_note && ev.new_note !== ev.old_note && (
          <span className="truncate text-[#777777]" title={ev.new_note}>· {ev.new_note}</span>
        )}
        {ev.source === 'auto_identical' && ev.new_source && (
          <span className="text-[#555555]">· auto from {ev.new_source}</span>
        )}
      </div>
      {ev.content_changed && (
        <div className="mt-1 text-[10px] text-[#ffd700]/80">Content changed since this decision.</div>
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
  const [source, setSource] = useState('')
  const [grouped, setGrouped] = useState(true)
  const [windowDays, setWindowDays] = useState(90)
  const [undoBusy, setUndoBusy] = useState<number | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [historyById, setHistoryById] = useState<Record<string, TriageEvent[]>>({})
  const [historyLoading, setHistoryLoading] = useState<string | null>(null)

  const load = (silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    fetchTriageActivity(
      100, source || undefined, grouped ? 'paste' : 'event', windowDays,
    )
      .then(setEvents)
      .catch(() => setError('Failed to load triage activity'))
      .finally(() => { if (!silent) setLoading(false) })
  }

  useEffect(() => {
    setExpanded(null)
    load()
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-[#888888]">
          {loading
            ? 'Loading activity...'
            : `${events.length.toLocaleString()} ${grouped ? 'paste' : 'event'}${events.length === 1 ? '' : 's'} with triage activity ${windowDays === 0 ? 'of all time' : `in the last ${windowDays} days`}`}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-md border border-[#222222] p-0.5">
            <button onClick={() => setGrouped(true)}
              className={`rounded px-2 py-1 text-[10px] transition-all cursor-pointer ${
                grouped ? 'bg-[#ff004d]/15 text-[#ff004d]' : 'text-[#555555] hover:text-[#888888]'
              }`}>
              One row per paste
            </button>
            <button onClick={() => setGrouped(false)}
              className={`rounded px-2 py-1 text-[10px] transition-all cursor-pointer ${
                !grouped ? 'bg-[#ff004d]/15 text-[#ff004d]' : 'text-[#555555] hover:text-[#888888]'
              }`}>
              Every event
            </button>
          </div>
          <select
            value={windowDays}
            onChange={e => setWindowDays(Number(e.target.value))}
            style={{ colorScheme: 'dark' }}
            className="rounded-md border border-[#222222] bg-[#0d0d0d] px-2 py-1 text-xs text-[#888888] outline-none focus:border-[#ff004d]"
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
            className="rounded-md border border-[#222222] bg-[#0d0d0d] px-2 py-1 text-xs text-[#888888] outline-none focus:border-[#ff004d]"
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
          <button onClick={() => load()}
            className="rounded-md border border-[#222222] px-3 py-1.5 text-xs text-[#666666] transition-all hover:text-[#ff004d] hover:border-[#ff004d] cursor-pointer">
            Refresh
          </button>
        </div>
      </div>

      <div className="text-[10px] text-[#666666]">
        {source
          ? FILTER_DESCRIPTIONS[source] || source
          : 'Every triage change, including automatic and LLM events.'}
      </div>

      {msg && <div className="text-[11px] text-[#888888]">{msg}</div>}

      {loading ? (
        <div className="flex h-32 items-center justify-center text-[#555555]">Loading...</div>
      ) : error ? (
        <div className="flex h-32 items-center justify-center text-sm text-[#ff004d]">{error}</div>
      ) : events.length === 0 ? (
        <div className="flex h-32 items-center justify-center text-sm text-[#555555]">
          No triage activity yet
        </div>
      ) : (
        <div className="space-y-1.5">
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
                  <div className="ml-2 mt-1 space-y-1 border-l border-[#222222] pl-3">
                    {historyLoading === ev.paste_id ? (
                      <div className="py-1 text-[10px] text-[#555555]">Loading history...</div>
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
      )}
    </div>
  )
}
