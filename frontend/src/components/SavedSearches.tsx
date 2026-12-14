import { useCallback, useEffect, useRef, useState } from 'react'
import type { FilterState } from '../hooks/usePastes'
import { lockScroll } from '../lib/scrollLock'
import { useFocusTrap } from '../lib/useFocusTrap'
import {
  createSavedSearch,
  deleteSavedSearch,
  fetchSavedSearches,
} from '../lib/savedSearches'
import type { SavedSearch } from '../lib/savedSearches'
import { savedSearchApplyError } from '../lib/pivots'
import Button from '../ui/Button'
import Spinner from '../ui/Spinner'

interface Props {
  open: boolean
  onClose: () => void
  currentFilters: FilterState
  canSave: boolean
  onApply: (filters: FilterState) => void
}

function filterSummary(filters: FilterState): string[] {
  const parts: string[] = []
  if (filters.q) parts.push(`"${filters.q}"`)
  if (filters.sources?.length) parts.push(`source: ${filters.sources.join(', ')}`)
  if (filters.types?.length) parts.push(`type: ${filters.types.join(', ')}`)
  if (filters.secretTypes?.length) parts.push(`secret: ${filters.secretTypes.join(', ')}`)
  if (filters.indicators?.length) {
    parts.push(`indicator: ${filters.indicators.map(i => `${i.type}=${i.value}`).join(', ')}`)
  }
  if (filters.triageStatuses?.length) parts.push(`status: ${filters.triageStatuses.join(', ')}`)
  if (filters.hasSecrets === true) parts.push('has secrets')
  else if (filters.hasSecrets === false) parts.push('without secrets')
  if (filters.stale) parts.push('changed since triage')
  if (filters.dateFrom || filters.dateTo) {
    parts.push(`${filters.dateFrom || '...'} to ${filters.dateTo || '...'}`)
  }
  return parts
}

function filterCount(filters: FilterState): number {
  let count = 0
  if (filters.q) count += 1
  count += filters.sources?.length || 0
  count += filters.types?.length || 0
  count += filters.secretTypes?.length || 0
  count += filters.indicators?.length || 0
  count += filters.triageStatuses?.length || 0
  if (typeof filters.hasSecrets === 'boolean') count += 1
  if (filters.stale) count += 1
  if (filters.dateFrom) count += 1
  if (filters.dateTo) count += 1
  return count
}

function compactFilterSummary(filters: FilterState): { text: string; title: string } {
  const parts = filterSummary(filters)
  const fullParts = [...parts]
  if (filters.sort) fullParts.push(`sort: ${filters.sort}`)
  if (filters.groupBy) fullParts.push(`group: ${filters.groupBy}`)
  const count = filterCount(filters)
  return {
    text: count ? `${count} filter${count === 1 ? '' : 's'} applied` : '',
    title: fullParts.join(' · '),
  }
}

function formatWhen(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString()
}

export default function SavedSearches({
  open,
  onClose,
  currentFilters,
  canSave,
  onApply,
}: Props) {
  const panelRef = useRef<HTMLDivElement | null>(null)
  const [items, setItems] = useState<SavedSearch[]>([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<string | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  useFocusTrap(panelRef, open)

  useEffect(() => {
    if (!open) return
    return lockScroll()
  }, [open])

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setItems(await fetchSavedSearches())
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to load saved searches')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  // Pending entries are evaluated in the background. Refresh only while
  // something is pending, then stop.
  useEffect(() => {
    if (!open) return
    const pending = items.some(item => !item.last_run_at && !item.last_error)
    if (!pending) return
    const timer = setInterval(() => { void load() }, 5000)
    return () => clearInterval(timer)
  }, [open, items, load])

  useEffect(() => {
    if (!open) {
      setConfirmDelete(null)
      setApplyError(null)
    }
  }, [open])

  if (!open) return null

  const save = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving || !canSave) return
    setSaving(true)
    setError(null)
    try {
      let lastError: Error | null = null
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await createSavedSearch(trimmed, currentFilters)
          lastError = null
          break
        } catch (e: unknown) {
          const err = e instanceof Error ? e : new Error('Failed to save search')
          lastError = err
          if (attempt < 2 && /busy|locked/i.test(err.message)) {
            setError('Database is busy. Retrying...')
            await new Promise(resolve => setTimeout(resolve, 2000))
            continue
          }
          break
        }
      }
      if (lastError) throw lastError
      setName('')
      await load()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to save search')
    } finally {
      setSaving(false)
    }
  }

  const remove = async (id: string) => {
    if (deleting) return
    setDeleting(id)
    setError(null)
    try {
      await deleteSavedSearch(id)
      setConfirmDelete(null)
      await load()
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : 'Failed to delete saved search')
    } finally {
      setDeleting(null)
    }
  }

  const applySavedSearch = (filters: FilterState) => {
    const message = savedSearchApplyError(filters)
    if (message) {
      setApplyError(message)
      return
    }
    onApply(filters)
    onClose()
  }

  return (
    <div onClick={onClose} role="dialog" aria-modal="true" aria-label="Saved searches"
      className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 p-4">
      <div ref={panelRef} tabIndex={-1} onClick={e => e.stopPropagation()}
        className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-hidden rounded-modal border border-line bg-bg focus:outline-none">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <div>
            <div className="text-body font-medium text-ink">Saved searches</div>
          </div>
          <div className="flex items-center gap-2">
            {loading && <Spinner size={12} />}
            <button onClick={onClose}
              className="text-lg leading-none text-subtle transition-colors hover:text-ink cursor-pointer"
              aria-label="Close saved searches">&times;</button>
          </div>
        </div>

        <div className="border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <input
              autoFocus
              value={name}
              onChange={e => setName(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void save() }}
              maxLength={120}
              disabled={!canSave}
              placeholder="Name the current search"
              className="h-8 min-w-0 flex-1 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none transition-colors placeholder:text-subtle focus:border-accent disabled:opacity-40"
            />
            <Button size="sm" variant="secondary" onClick={save}
              disabled={saving || !canSave || !name.trim()}>
              {saving ? 'Saving...' : 'Save current search'}
            </Button>
          </div>
          {error && <div role="alert" className="mt-2 text-label text-accent">{error}</div>}
        </div>

        {applyError && (
          <div role="alert" className="border-b border-line px-4 py-2 text-label text-accent">
            {applyError}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto">
          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-10 text-meta text-subtle">
              <Spinner size={14} /> Loading saved searches...
            </div>
          ) : items.length === 0 ? (
            <div className="px-4 py-8 text-center text-meta text-subtle">
              No saved searches yet. Filter the Pastes view, then save it here.
            </div>
          ) : (
            <div className="divide-y divide-line">
              {items.map(item => {
                const summary = compactFilterSummary(item.filters)
                return (
                <div key={item.id} className="flex items-start gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-meta font-medium text-ink" title={item.name}>
                      {item.name}
                    </div>
                    {summary.title && (
                      <div className="mt-0.5 truncate text-label text-subtle"
                        title={summary.title}>
                        {summary.text}
                      </div>
                    )}
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-label text-subtle">
                      {item.last_run_at ? (
                        <>
                          <span>{item.last_match_count.toLocaleString()} match{item.last_match_count === 1 ? '' : 'es'}</span>
                          {item.last_new_count > 0 && (
                            <span className="text-accent">
                              +{item.last_new_count.toLocaleString()} new
                            </span>
                          )}
                          <span>{formatWhen(item.last_run_at)}</span>
                        </>
                      ) : item.last_error ? (
                        <span className="text-accent">Evaluation failed</span>
                      ) : (
                        <span>Pending evaluation</span>
                      )}
                    </div>
                    {item.last_error && (
                      <>
                        <div className="mt-1 break-words text-label text-accent" title={item.last_error}>
                          {item.last_error}
                        </div>
                        <div className="mt-0.5 text-label text-subtle">
                          Delete this entry and save it again with corrected filters to retry.
                        </div>
                      </>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Button size="sm" variant="secondary"
                      title="Open these filters in the Pastes view"
                      onClick={() => applySavedSearch(item.filters)}>
                      Apply
                    </Button>
                    {confirmDelete === item.id ? (
                      <>
                        <button onClick={() => void remove(item.id)} disabled={deleting === item.id}
                          className="rounded-control px-1.5 py-1 text-label text-accent transition-colors hover:underline disabled:opacity-30 cursor-pointer">
                          {deleting === item.id ? '...' : 'Confirm'}
                        </button>
                        <button onClick={() => setConfirmDelete(null)}
                          className="rounded-control px-1.5 py-1 text-label text-subtle transition-colors hover:text-ink cursor-pointer">
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button onClick={() => setConfirmDelete(item.id)}
                        className="rounded-control px-1.5 py-1 text-label text-subtle transition-colors hover:text-accent cursor-pointer">
                        Delete
                      </button>
                    )}
                  </div>
                </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
