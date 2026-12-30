import { useEffect, useRef, useState } from 'react'
import { renderMarkdown } from '../lib/utils'
import { lockScroll } from '../lib/scrollLock'
import { useFocusTrap } from '../lib/useFocusTrap'
import Button from '../ui/Button'
import EmptyState from '../ui/EmptyState'
import IconButton from '../ui/IconButton'
import LoadingState from '../ui/LoadingState'
import { hasCapability } from '../lib/permissions'

interface ReportMeta {
  id: string
  type: 'single' | 'batch'
  created_at: string
  title: string
  paste_count?: number
  risk_level?: string
  risk_score?: number
  created_by?: string
}

interface ReportDetail {
  meta: ReportMeta
  markdown: string
}

const RISK_STYLES: Record<string, string> = {
  critical: 'bg-accent/15 text-accent border border-accent/40',
  high: 'bg-high/15 text-high border border-high/40',
  medium: 'bg-warning/15 text-warning border border-warning/40',
  low: 'bg-success/10 text-success border border-success/40',
}
const NO_RATING_STYLE = 'bg-raised text-subtle border border-line'

function riskLabel(meta: ReportMeta): { text: string; style: string } {
  const level = (meta.risk_level || '').toLowerCase()
  if (!level || !(level in RISK_STYLES)) {
    return { text: 'No rating', style: NO_RATING_STYLE }
  }
  const label = level.charAt(0).toUpperCase() + level.slice(1)
  const score = typeof meta.risk_score === 'number' ? ` · ${meta.risk_score}` : ''
  return { text: `${label}${score}`, style: RISK_STYLES[level] }
}

export default function ReportArchive({ role = 'viewer' }: { role?: string }) {
  const canDelete = hasCapability(role, 'delete_reports')
  const [reports, setReports] = useState<ReportMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [viewing, setViewing] = useState<ReportDetail | null>(null)
  const viewerRef = useRef<HTMLDivElement | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  const [confirmPurgeAll, setConfirmPurgeAll] = useState(false)
  const [purging, setPurging] = useState(false)

  const load = () => {
    setLoading(true)
    fetch('/api/reports')
      .then(r => r.json())
      .then(d => { setReports(d.reports || []); setError(null) })
      .catch(() => setError('Failed to load reports'))
      .finally(() => setLoading(false))
  }

  useEffect(() => { load() }, [])

  useFocusTrap(viewerRef, !!viewing)

  // Lock background scrolling while the report viewer is open.
  useEffect(() => {
    if (!viewing) return
    return lockScroll()
  }, [viewing])

  const handleView = async (id: string) => {
    try {
      const res = await fetch(`/api/reports/${encodeURIComponent(id)}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setViewing(await res.json())
    } catch {
      setError('Failed to open report')
    }
  }

  const handleDelete = async (id: string) => {
    try {
      await fetch(`/api/reports/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch {
      /* ignore — refresh below reflects reality */
    }
    setConfirmDelete(null)
    load()
  }

  const handlePurgeAll = async () => {
    setPurging(true)
    try {
      const res = await fetch('/api/reports', { method: 'DELETE' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      setError(null)
    } catch {
      setError('Failed to purge reports')
    } finally {
      setPurging(false)
      setConfirmPurgeAll(false)
      load()
    }
  }

  // Escape closes the purge confirmation.
  useEffect(() => {
    if (!confirmPurgeAll) return
    const h = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !purging) setConfirmPurgeAll(false)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [confirmPurgeAll, purging])

  const fmtDate = (iso: string): string => {
    const d = new Date(iso)
    return isNaN(d.getTime()) ? iso : d.toLocaleString()
  }

  const downloadHref = (id: string) => `/api/reports/${encodeURIComponent(id)}/download`

  return (
    <div className="space-y-4">
      {reports.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="text-meta text-subtle tabular-nums">
            {reports.length.toLocaleString()} archived report{reports.length === 1 ? '' : 's'}
          </div>
          {canDelete && (
            <Button variant="danger" size="sm" onClick={() => setConfirmPurgeAll(true)}>
              Purge all reports
            </Button>
          )}
        </div>
      )}

      {loading ? (
        <LoadingState label="Loading reports..." />
      ) : error ? (
        <div className="flex h-32 items-center justify-center text-meta text-accent">{error}</div>
      ) : reports.length === 0 ? (
        <EmptyState
          title="No reports yet"
          description="Archived LLM reports will appear here after a report run completes."
        />
      ) : (
        <div className="overflow-x-auto rounded-panel border border-line bg-surface">
          <table className="w-full min-w-[820px] border-collapse text-left">
            <thead>
              <tr className="border-b border-line text-label uppercase tracking-[0.08em] text-subtle">
                <th className="px-4 py-2 font-medium">Report</th>
                <th className="px-3 py-2 font-medium">Type</th>
                <th className="px-3 py-2 font-medium">Risk</th>
                <th className="px-3 py-2 text-right font-medium">Pastes</th>
                <th className="px-3 py-2 font-medium">Created</th>
                <th className="px-3 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {reports.map(r => {
                const risk = riskLabel(r)
                return (
                  <tr key={r.id} className="border-b border-line last:border-0 hover:bg-raised">
                    <td className="px-4 py-3">
                      <div className="max-w-[420px] truncate text-body text-ink"
                        style={{ fontFamily: 'var(--font-mono)' }} title={r.title}>
                        {r.title}
                      </div>
                      {r.created_by && (
                        <div className="mt-0.5 text-label text-subtle">
                          by {r.created_by}
                        </div>
                      )}
                    </td>
                    <td className="px-3 py-3 text-label text-subtle">{r.type === 'batch' ? 'Batch' : 'Single'}</td>
                    <td className="px-3 py-3">
                      <span className={`text-label px-1.5 py-0.5 rounded whitespace-nowrap ${risk.style}`}
                        title={r.risk_level
                          ? `Risk: ${r.risk_level} (score ${r.risk_score ?? '?'}/100) · scale 0-24 Low, 25-49 Medium, 50-74 High, 75-100 Critical`
                          : 'No risk rating available for this report'}>
                        {risk.text}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right text-label text-subtle tabular-nums">
                      {r.type === 'batch' && typeof r.paste_count === 'number'
                        ? r.paste_count.toLocaleString()
                        : '--'}
                    </td>
                    <td className="px-3 py-3 text-label text-subtle whitespace-nowrap">{fmtDate(r.created_at)}</td>
                    <td className="px-3 py-3">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button variant="ghost" size="sm" onClick={() => handleView(r.id)}>View</Button>
                        <a href={downloadHref(r.id)} download
                          className="inline-flex h-7 items-center rounded-control px-2.5 text-meta text-muted transition-colors hover:bg-raised hover:text-ink no-underline">
                          Download
                        </a>
                        {canDelete && (
                          confirmDelete === r.id ? (
                            <>
                              <Button variant="danger" size="sm" onClick={() => handleDelete(r.id)}>Yes</Button>
                              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(null)}>No</Button>
                            </>
                          ) : (
                            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(r.id)}>Delete</Button>
                          )
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {canDelete && confirmPurgeAll && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 p-4"
          onClick={() => { if (!purging) setConfirmPurgeAll(false) }}>
          <div role="dialog" aria-modal="true" aria-labelledby="purge-reports-title"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-modal border border-line-strong bg-raised p-5 shadow-2xl">
            <div id="purge-reports-title" className="text-body font-medium text-ink">
              Purge all reports?
            </div>
            <p className="mt-1.5 text-meta leading-relaxed text-muted">
              This permanently deletes all {reports.length.toLocaleString()} archived report{reports.length === 1 ? '' : 's'} and
              their files. This cannot be undone.
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button onClick={() => setConfirmPurgeAll(false)} disabled={purging}
                className="rounded-control px-2.5 py-1.5 text-meta text-subtle transition-colors hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                Cancel
              </button>
              <button onClick={handlePurgeAll} disabled={purging}
                className="rounded-control bg-accent px-3.5 py-1.5 text-meta font-medium text-bg transition-all hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                {purging ? 'Purging...' : 'Purge all'}
              </button>
            </div>
          </div>
        </div>
      )}

      {viewing && (
        <div onClick={() => setViewing(null)} role="dialog" aria-modal="true" aria-label="Report viewer"
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 overflow-y-hidden p-4">
          <div ref={viewerRef} tabIndex={-1} onClick={e => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-modal border border-line bg-bg focus:outline-none focus-visible:outline-none">
            <div className="flex items-center justify-between p-4 border-b border-line">
              <div className="min-w-0">
                <div className="text-body-lg text-ink font-medium truncate"
                  style={{ fontFamily: 'var(--font-mono)' }}>
                  {viewing.meta.title}
                </div>
                <div className="text-meta text-subtle mt-0.5">
                  {viewing.meta.type === 'batch' ? 'Batch report' : 'Single-paste analysis'} &middot;{' '}
                  {fmtDate(viewing.meta.created_at)}
                  {viewing.meta.created_by && <> &middot; by {viewing.meta.created_by}</>}
                </div>
              </div>
              <div className="flex items-center gap-2.5">
                <a href={downloadHref(viewing.meta.id)} download
                  className="inline-flex h-7 items-center rounded-control px-2.5 text-meta text-muted transition-colors hover:bg-raised hover:text-ink no-underline">
                  Download
                </a>
                <IconButton label="Close report" onClick={() => setViewing(null)}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </IconButton>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 py-4">
              <div className="text-body-lg leading-relaxed"
                dangerouslySetInnerHTML={{ __html: renderMarkdown(viewing.markdown) }} />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}