import { useCallback, useEffect, useRef, useState } from 'react'
import { lockScroll } from '../lib/scrollLock'
import { useFocusTrap } from '../lib/useFocusTrap'
import Button from '../ui/Button'
import Spinner from '../ui/Spinner'

export interface BulkTriageFilters {
  q: string
  source: string[]
  content_type: string[]
  has_secrets: boolean | null
  secret_type: string[]
  indicator_type: string[]
  indicator_value: string[]
  triage_status: string[]
  stale: boolean
  date_from: string | null
  date_to: string | null
}

interface BulkJob {
  running: boolean
  current: number
  total: number
  updated: number
  batch_id: string
  status: string
  note: string
  error: string | null
  cancelled: boolean
  started_at?: number | null
  finished_at?: number | null
}

interface Props {
  open: boolean
  onClose: () => void
  filters: BulkTriageFilters
  matched: number
  indexing: boolean
  onApplied: () => void
}

const STATUS_OPTIONS = [
  { id: 'reviewed', label: 'Reviewed', color: 'var(--color-success)' },
  { id: 'false_positive', label: 'False positive', color: 'var(--color-warning)' },
  { id: 'escalated', label: 'Needs action', color: 'var(--color-high)' },
  { id: 'new', label: 'Reset to new', color: 'var(--color-subtle)' },
]

const STATUS_LABELS: Record<string, string> = {
  reviewed: 'Reviewed',
  false_positive: 'False positive',
  escalated: 'Needs action',
  new: 'New',
}

const CONFIRM_WORD = 'TRIAGE'
const CONFIRM_THRESHOLD = 1000
const TOAST_SECONDS = 10

function summarizeJob(job: BulkJob) {
  const noun = job.total === 1 ? 'paste' : 'pastes'
  const updatedNoun = job.updated === 1 ? 'paste' : 'pastes'
  const statusLabel = STATUS_LABELS[job.status] || job.status
  const marked = job.status === 'new'
    ? `Reset ${job.updated.toLocaleString()} ${updatedNoun} to New`
    : `Marked ${job.updated.toLocaleString()} ${updatedNoun} as ${statusLabel}`

  if (job.error) {
    return {
      headline: 'Bulk triage failed',
      detail: job.error,
      toast: `Bulk triage failed: ${job.error}`,
    }
  }
  if (job.total === 0) {
    return {
      headline: 'No pastes matched',
      detail: 'No pastes matched the filters.',
      toast: 'Bulk triage: no pastes matched.',
    }
  }
  if (job.updated === 0) {
    return {
      headline: job.cancelled ? 'Stopped' : 'No changes were needed',
      detail: job.cancelled
        ? `Stopped after ${job.current.toLocaleString()} of ${job.total.toLocaleString()} matching ${noun}. No changes were applied.`
        : `All ${job.total.toLocaleString()} matching ${noun} already ${job.status === 'new' ? 'were New' : 'had this decision'}.`,
      toast: job.cancelled
        ? 'Bulk triage stopped. No changes were applied.'
        : 'Bulk triage: no changes were needed.',
    }
  }
  return {
    headline: marked,
    detail: job.cancelled
      ? `Stopped after ${job.current.toLocaleString()} of ${job.total.toLocaleString()} matching ${noun}. Applied changes are kept.`
      : `${job.updated.toLocaleString()} of ${job.total.toLocaleString()} matching ${noun} updated.`,
    toast: `${marked}${job.cancelled ? ' (stopped)' : ''}.`,
  }
}

export default function BulkTriage({
  open,
  onClose,
  filters,
  matched,
  indexing,
  onApplied,
}: Props) {
  const modalRef = useRef<HTMLDivElement | null>(null)
  const appliedRef = useRef('')
  const watchedRef = useRef<string | null>(null)
  const openRef = useRef(open)
  openRef.current = open
  const onAppliedRef = useRef(onApplied)
  onAppliedRef.current = onApplied

  const [status, setStatus] = useState('reviewed')
  const [note, setNote] = useState('')
  const [confirmText, setConfirmText] = useState('')
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [job, setJob] = useState<BulkJob | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [toastDismissed, setToastDismissed] = useState(false)
  const [toastCountdown, setToastCountdown] = useState(TOAST_SECONDS)

  useFocusTrap(modalRef, open)

  useEffect(() => {
    if (!open) return
    return lockScroll()
  }, [open])

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/triage/bulk/status', { cache: 'no-store' })
      if (!res.ok) return
      const data: BulkJob = await res.json()
      // The default status payload has no batch id and is not running. Treat it
      // as "no job" instead of rendering a fake completed run.
      if (!data.running && !data.batch_id) {
        setJob(null)
        return
      }
      const finishedRecently = !data.finished_at
        || (Date.now() / 1000 - data.finished_at) < 600
      if (!data.running && !finishedRecently) {
        setJob(null)
        return
      }
      if (data.running && openRef.current) {
        // The user is watching this run; show its summary when it finishes.
        watchedRef.current = data.batch_id
      }
      setJob(data)
      if (!data.running && appliedRef.current !== data.batch_id) {
        appliedRef.current = data.batch_id
        if (data.updated > 0) onAppliedRef.current()
        setToastDismissed(false)
      }
    } catch {
      // Keep the last known state while the backend is unavailable.
    }
  }, [])

  useEffect(() => { void loadStatus() }, [loadStatus])

  useEffect(() => {
    if (!open) return
    // Opening the panel starts a fresh view. Only a run started here, or one
    // already running when opened, should show its completion summary.
    watchedRef.current = null
    void loadStatus()
  }, [open, loadStatus])

  useEffect(() => {
    if (!job?.running) return
    const timer = setInterval(() => { void loadStatus() }, 1000)
    return () => clearInterval(timer)
  }, [job?.running, loadStatus])

  // The completion toast is temporary. Show a countdown and dismiss it when
  // the countdown reaches zero. The result remains in Triage Activity.
  const toastVisible = !open && !!job && !job.running && !!job.batch_id
    && !toastDismissed

  const closePanel = () => {
    // Keep the dialog open while the start request is in flight so the user
    // sees the pending state and cannot accidentally start a hidden run.
    if (starting) return
    // Closing after reading the summary should not raise the completion toast.
    // The toast is for runs that finish after the panel was closed.
    if (job && !job.running && job.batch_id) {
      setToastDismissed(true)
    }
    onClose()
  }

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePanel()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, closePanel])

  useEffect(() => {
    if (!toastVisible || !job?.batch_id) return
    const started = Date.now()
    setToastCountdown(TOAST_SECONDS)
    const timer = setInterval(() => {
      const remaining = Math.max(
        0,
        TOAST_SECONDS - Math.floor((Date.now() - started) / 1000),
      )
      setToastCountdown(remaining)
      if (remaining === 0) {
        clearInterval(timer)
        setToastDismissed(true)
      }
    }, 250)
    return () => clearInterval(timer)
  }, [toastVisible, job?.batch_id])

  const start = async () => {
    if (starting || indexing || matched === 0) return
    if (matched >= CONFIRM_THRESHOLD
        && confirmText.trim().toUpperCase() !== CONFIRM_WORD) return
    setStarting(true)
    setError(null)
    try {
      const res = await fetch('/api/triage/bulk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status, note, filters }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(body.detail || `Request failed (HTTP ${res.status})`)
        return
      }
      const data = await res.json()
      setJob({
        running: true,
        current: 0,
        total: data.total ?? matched,
        updated: 0,
        batch_id: data.batch_id,
        status,
        note,
        error: null,
        cancelled: false,
      })
      watchedRef.current = data.batch_id
      setConfirmText('')
    } catch {
      setError('The backend did not accept the request')
    } finally {
      setStarting(false)
    }
  }

  const cancel = async () => {
    try {
      await fetch('/api/triage/bulk/cancel', { method: 'POST' })
    } catch {
      // The progress poll will show the final state.
    }
  }

  const undo = async () => {
    if (!job?.batch_id || undoing) return
    setUndoing(true)
    setError(null)
    try {
      const res = await fetch(
        `/api/triage/batches/${encodeURIComponent(job.batch_id)}/undo`,
        { method: 'POST' },
      )
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setError(body.detail || `Undo failed (HTTP ${res.status})`)
        return
      }
      setJob(null)
      setToastDismissed(true)
      appliedRef.current = ''
      onAppliedRef.current()
    } catch {
      setError('The backend did not accept the undo request')
    } finally {
      setUndoing(false)
    }
  }

  const chooseStatus = (id: string) => {
    if (starting) return
    setStatus(id)
    if (id === 'new') setNote('')
  }

  const progressPct = job && job.total > 0
    ? Math.min(100, Math.round((job.current / job.total) * 100))
    : 0
  const requiresTypedConfirm = matched >= CONFIRM_THRESHOLD
  const canStart = !starting && !indexing && matched > 0 &&
    (!requiresTypedConfirm || confirmText.trim().toUpperCase() === CONFIRM_WORD)
  const summary = job ? summarizeJob(job) : null

  return (
    <>
      {open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 p-4"
          onClick={() => { if (!job?.running) closePanel() }}
        >
          <div
            ref={modalRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            aria-label="Bulk triage"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-lg rounded-modal border border-line bg-surface p-5 focus:outline-none focus-visible:outline-none"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="text-body-lg font-medium text-ink">Bulk triage</div>
                <div className="mt-1 text-meta text-subtle">
                  Applies to every paste matching the current filters, not just this page.
                </div>
              </div>
              <button
                onClick={closePanel}
                disabled={starting}
                aria-label="Close bulk triage"
                className="text-lg leading-none text-subtle transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
              >
                &times;
              </button>
            </div>

            {job?.running ? (
              <div className="mt-5">
                <div className="flex items-center justify-between text-meta text-muted">
                  <span>Triaging filtered results...</span>
                  <span className="tabular-nums">
                    {job.current.toLocaleString()} / {job.total.toLocaleString()}
                  </span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-raised">
                  <div
                    className="h-full rounded-full bg-accent transition-all duration-500"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <div className="mt-2 flex items-center justify-between text-label text-subtle">
                  <span>{job.updated.toLocaleString()} updated</span>
                  <span>{progressPct}%</span>
                </div>
                <p className="mt-3 text-label leading-relaxed text-subtle">
                  You can close this panel; the run continues in the background.
                </p>
                <div className="mt-4 flex items-center justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={closePanel}>
                    Close
                  </Button>
                  <Button variant="danger" size="sm" onClick={cancel}>
                    Stop after current batch
                  </Button>
                </div>
              </div>
            ) : job && job.batch_id && watchedRef.current === job.batch_id ? (
              <div className="mt-5">
                <div className={`text-body ${job.error ? 'text-accent' : 'text-ink'}`}>
                  {summary?.headline}
                </div>
                <p className={`mt-1 text-meta leading-relaxed ${job.error ? 'text-accent' : 'text-subtle'}`}>
                  {summary?.detail}
                </p>
                {error && (
                  <p role="alert" className="mt-2 text-label text-accent">{error}</p>
                )}
                <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                  {!job.error && job.updated > 0 && (
                    <Button variant="secondary" size="sm" onClick={undo} disabled={undoing}>
                      {undoing ? 'Undoing...' : 'Undo this batch'}
                    </Button>
                  )}
                  <Button variant="primary" size="sm" onClick={closePanel}>
                    Close
                  </Button>
                </div>
              </div>
            ) : (
              <div className="mt-5">
                <div className="rounded-control border border-line bg-bg px-3 py-2 text-meta text-muted">
                  <span className="font-medium text-ink">{matched.toLocaleString()}</span>{' '}
                  paste{matched === 1 ? '' : 's'} match the current filters.
                </div>

                <div className="mt-4">
                  <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">
                    Decision
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {STATUS_OPTIONS.map(option => {
                      const active = status === option.id
                      return (
                        <button
                          key={option.id}
                          type="button"
                          onClick={() => chooseStatus(option.id)}
                          disabled={starting}
                          className={`rounded-panel border px-3 py-2 text-label font-medium transition-all disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer ${
                            active ? '' : 'border-transparent text-subtle hover:bg-raised hover:text-muted'
                          }`}
                          style={active ? {
                            color: option.color,
                            borderColor: `${option.color}55`,
                            backgroundColor: `${option.color}14`,
                          } : undefined}
                        >
                          {option.label}
                        </button>
                      )
                    })}
                  </div>
                </div>

                <div className="mt-4">
                  <div className="mb-1 text-label uppercase tracking-[0.08em] text-subtle">
                    Note
                  </div>
                  <textarea
                    value={note}
                    onChange={e => setNote(e.target.value)}
                    maxLength={2000}
                    rows={2}
                    disabled={status === 'new' || starting}
                    placeholder={status === 'new' ? 'Reset clears the note' : 'Optional note applied to every selected paste'}
                    style={{ colorScheme: 'dark' }}
                    className="w-full resize-y rounded-panel border border-line bg-bg px-3 py-2 text-meta leading-relaxed text-ink outline-none transition-colors placeholder:text-subtle focus:border-accent disabled:opacity-50"
                  />
                </div>

                <p className="mt-3 text-label leading-relaxed text-subtle">
                  Existing decisions in the matching set will be replaced. Each changed paste
                  is recorded in Triage Activity under one batch, so the run can be undone.
                </p>

                {indexing && (
                  <p className="mt-2 text-label text-warning">
                    Bulk triage is unavailable while indexing.
                  </p>
                )}

                {requiresTypedConfirm && (
                  <div className="mt-4">
                    <label className="mb-1 block text-label text-subtle">
                      Type <span className="font-medium text-ink">{CONFIRM_WORD}</span> to confirm
                    </label>
                    <input
                      value={confirmText}
                      onChange={e => setConfirmText(e.target.value)}
                      placeholder={CONFIRM_WORD}
                      aria-label={`Type ${CONFIRM_WORD} to confirm`}
                      disabled={starting}
                      className="w-full rounded-control border border-line bg-bg px-3 py-2 text-meta text-ink outline-none transition-colors focus:border-accent disabled:opacity-50"
                    />
                  </div>
                )}

                {error && (
                  <p role="alert" className="mt-2 text-label text-accent">{error}</p>
                )}

                {starting && (
                  <div role="status" aria-live="polite"
                    className="mt-4 flex items-start gap-2 rounded-control border border-info/25 bg-info/5 px-3 py-2 text-label leading-relaxed text-info/90">
                    <Spinner size={14} className="mt-0.5 shrink-0" />
                    <span>
                      Preparing bulk triage for {matched.toLocaleString()} paste{matched === 1 ? '' : 's'}...
                      Counting matches and creating the batch. Progress will appear when the run starts.
                    </span>
                  </div>
                )}

                <div className="mt-4 flex items-center justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={closePanel} disabled={starting}>
                    Cancel
                  </Button>
                  <Button variant="primary" size="sm" onClick={start}
                    disabled={!canStart} aria-busy={starting}>
                    {starting ? (
                      <>
                        <Spinner size={12} /> Starting...
                      </>
                    ) : `Apply to ${matched.toLocaleString()} pastes`}
                  </Button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {toastVisible && (
        <div className="fixed bottom-4 right-4 z-50 w-80 rounded-panel border border-line bg-surface p-3 shadow-2xl">
          <div className="text-meta text-ink">
            {summary?.toast}
          </div>
          {error && (
            <div role="alert" className="mt-1 text-label text-accent">{error}</div>
          )}
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-line"
            role="progressbar" aria-label="Auto-dismiss countdown"
            aria-valuemin={0} aria-valuemax={TOAST_SECONDS} aria-valuenow={toastCountdown}>
            <div
              className="h-full rounded-full bg-subtle transition-[width] duration-200 ease-linear"
              style={{ width: `${(toastCountdown / TOAST_SECONDS) * 100}%` }}
            />
          </div>
          <div className="mt-1 flex items-center justify-between text-label text-subtle">
            <span>Undo available</span>
            <span className="tabular-nums">Dismissing in {toastCountdown}s</span>
          </div>
          <div className="mt-2 flex items-center justify-end gap-2">
            {!job.error && job.updated > 0 && (
              <Button variant="secondary" size="sm" onClick={undo} disabled={undoing}>
                {undoing ? 'Undoing...' : 'Undo'}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={() => setToastDismissed(true)}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
