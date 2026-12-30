import { useCallback, useEffect, useState } from 'react'
import Button from '../ui/Button'
import LoadingState from '../ui/LoadingState'

interface AuditEvent {
  id: number
  created_at: string
  actor_user_id?: number | null
  actor: string
  action: string
  target_type: string
  target_id: string
  metadata: Record<string, unknown>
}

function fmtTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function fmtMetadata(meta: Record<string, unknown>): string {
  const entries = Object.entries(meta || {})
  if (!entries.length) return '--'
  return entries.map(([key, value]) => {
    const rendered = typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : String(value)
    return `${key}=${rendered}`
  }).join(', ')
}

export default function AdminAuditTab() {
  const [events, setEvents] = useState<AuditEvent[]>([])
  const [total, setTotal] = useState<number | null>(null)
  const [nextBeforeId, setNextBeforeId] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [moreLoading, setMoreLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/audit?limit=100')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
      setEvents(data.events || [])
      setTotal(typeof data.total === 'number' ? data.total : null)
      setNextBeforeId(typeof data.next_before_id === 'number' ? data.next_before_id : null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load audit log')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const loadMore = async () => {
    if (nextBeforeId === null || moreLoading) return
    setMoreLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/admin/audit?limit=100&before_id=${nextBeforeId}`)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
      setEvents(prev => {
        const seen = new Set(prev.map(e => e.id))
        return [...prev, ...(data.events || []).filter((e: AuditEvent) => !seen.has(e.id))]
      })
      setNextBeforeId(typeof data.next_before_id === 'number' ? data.next_before_id : null)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load more audit events')
    } finally {
      setMoreLoading(false)
    }
  }

  return (
    <div className="rounded-panel border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-4 lg:p-5">
        <div>
          <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle">Admin audit</div>
          <p className="mt-1 text-meta text-muted">
            Administrative and security events. Sensitive values are redacted.
            {total !== null && <> {total.toLocaleString()} total event{total === 1 ? '' : 's'}.</>}
          </p>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void load()} disabled={loading}>
          Refresh
        </Button>
      </div>

      {error && (
        <div role="alert" className="border-b border-line px-4 py-3 text-meta text-critical lg:px-5">
          {error}
        </div>
      )}

      <div className="p-4 lg:p-5">
        {loading && events.length === 0 ? (
          <LoadingState inline label="Loading audit events..." />
        ) : events.length === 0 ? (
          <div className="py-8 text-center text-meta text-subtle">No admin or security events recorded yet.</div>
        ) : (
          <div className="overflow-x-auto rounded-panel border border-line">
            <table className="w-full min-w-[860px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-label uppercase tracking-[0.08em] text-subtle">
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Actor</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                  <th className="px-3 py-2 font-medium">Target</th>
                  <th className="px-3 py-2 font-medium">Details</th>
                </tr>
              </thead>
              <tbody>
                {events.map(event => (
                  <tr key={event.id} className="border-b border-line align-top last:border-0 hover:bg-raised">
                    <td className="whitespace-nowrap px-3 py-2.5 text-meta text-subtle">{fmtTime(event.created_at)}</td>
                    <td className="px-3 py-2.5 text-meta text-muted">
                      {event.actor}
                      {event.actor_user_id != null && (
                        <span className="ml-1 text-label text-subtle">#{event.actor_user_id}</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-meta text-ink"
                      style={{ fontFamily: 'var(--font-mono)' }}>{event.action}</td>
                    <td className="px-3 py-2.5 text-meta text-muted">
                      {event.target_type ? `${event.target_type}:${event.target_id}` : (event.target_id || '--')}
                    </td>
                    <td className="max-w-[420px] break-words px-3 py-2.5 text-label leading-relaxed text-subtle">
                      {fmtMetadata(event.metadata)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {nextBeforeId !== null && (
          <div className="flex justify-center pt-4">
            <Button variant="secondary" size="sm" onClick={() => void loadMore()} disabled={moreLoading}>
              {moreLoading ? 'Loading...' : 'Load more'}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}
