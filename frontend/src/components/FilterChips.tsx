import { useMemo, useState, useEffect, useRef } from 'react'
import { sourceColor } from '../lib/utils'
import { lockScroll } from '../lib/scrollLock'
import { useFocusTrap } from '../lib/useFocusTrap'
import Button from '../ui/Button'

interface SourceCount { source: string; count: number }
interface TypeCount { content_type: string; count: number }
interface SecretTypeCount { type: string; count: number }

interface Props {
  sources: SourceCount[]; types: TypeCount[]; secretTypes: SecretTypeCount[]
  activeSources: string[]; activeTypes: string[]; activeSecretTypes: string[]
  activeIndicators: { type: string; value: string }[]
  activeTriageStatuses: string[]
  stale: boolean
  hasSecrets: boolean
  dateFrom: string; dateTo: string
  onSourcesChange: (s: string[]) => void
  onTypesChange: (t: string[]) => void
  onSecretTypeToggle: (st: string) => void
  onSecretTypesBatch: (st: string[]) => void
  onTriageChange: (t: string[]) => void
  onStaleToggle: () => void
  canClear: boolean
  onClearAll: () => void
  onFiltersBatch: (filters: { sources?: string[]; types?: string[]; secretTypes?: string[]; triageStatuses?: string[]; stale?: boolean; hasSecrets?: boolean; dateFrom?: string; dateTo?: string }) => void
  onSecretTypeClear: () => void
  onIndicatorRemove: (type: string, value: string) => void
  onHasSecretsToggle: () => void
  onDateFromChange: (d: string) => void
  onDateToChange: (d: string) => void
}

const ACTIVE = 'border-accent text-accent bg-accent/5'
const INACTIVE = 'border-line text-subtle hover:border-line-strong hover:text-muted'

const PERSONAL_TYPES = ['personal_email','ssn','btc_address','eth_address','passport','name_dob']

const TRIAGE_OPTIONS = [
  { id: 'new', label: 'New', dot: 'var(--color-subtle)' },
  { id: 'reviewed', label: 'Reviewed', dot: 'var(--color-success)' },
  { id: 'false_positive', label: 'False positive', dot: 'var(--color-warning)' },
  { id: 'escalated', label: 'Needs action', dot: 'var(--color-high)' },
]

const Chip = ({ label, count, active, onClick, dotColor, className, activeStyle }: {
  label: string; count?: number; active: boolean; onClick: () => void
  dotColor?: string; className?: string; activeStyle?: string
}) => (
  <button onClick={onClick}
    className={`text-meta px-3 py-1.5 rounded-control border transition-all duration-200 cursor-pointer flex items-center gap-1.5 whitespace-nowrap ${className || ''} ${active ? (activeStyle || ACTIVE) : INACTIVE}`}>
    {dotColor && <span style={{ backgroundColor: dotColor }} className="w-1.5 h-1.5 rounded-full shrink-0" />}
    {label}
    {count !== undefined && <span className="text-subtle ml-0.5">{count.toLocaleString()}</span>}
  </button>
)

const Pill = ({ label, dotColor, onRemove, onClick }: {
  label: string; dotColor: string; onRemove: () => void; onClick?: () => void
}) => (
  <div className="flex max-w-[280px] min-w-0 items-center gap-1 min-h-7 text-meta pl-2 pr-1 rounded-control border border-line bg-raised">
    {dotColor && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: dotColor }} />}
    {onClick ? (
      <button type="button" onClick={onClick} title={`Edit ${label} filter`}
        className="min-w-0 truncate text-muted transition-colors hover:text-accent cursor-pointer">{label}</button>
    ) : (
      <span title={label} className="min-w-0 truncate text-muted">{label}</span>
    )}
    <button type="button" onClick={e => { e.stopPropagation(); onRemove() }}
      aria-label={`Remove ${label} filter`} title={`Remove ${label}`}
      className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-control text-base leading-none text-subtle transition-colors hover:bg-surface hover:text-accent cursor-pointer">
      &times;
    </button>
  </div>
)

export default function FilterChips({ sources, types, secretTypes, activeSources, activeTypes, activeSecretTypes, activeIndicators, activeTriageStatuses, stale, hasSecrets, dateFrom, dateTo, onSourcesChange, onTypesChange, onSecretTypeToggle, onSecretTypesBatch, onTriageChange, onStaleToggle, canClear, onClearAll, onSecretTypeClear, onIndicatorRemove, onHasSecretsToggle, onDateFromChange, onDateToChange, onFiltersBatch }: Props) {
  const topTypes = useMemo(() => types.slice(0, 12), [types])

  const [showOverlay, setShowOverlay] = useState(false)
  const [overlayView, setOverlayView] = useState<string | null>(null)

  // Pending state - mutable closure object held alive by useRef
  const drawerRef = useRef<HTMLDivElement | null>(null)
  const pending = useRef({
    sources: [...activeSources],
    types: [...activeTypes],
    secretTypes: [...activeSecretTypes],
    triageStatuses: [...activeTriageStatuses],
    stale: stale,
    hasSecrets: hasSecrets,
    dateFrom: dateFrom,
    dateTo: dateTo,
  })
  // Force re-render when pending changes by toggling this counter
  const [pendingVer, setPendingVer] = useState(0)

  function openOverlay(view: string | null = null) {
    const p = pending.current
    p.sources = [...activeSources]
    p.types = [...activeTypes]
    p.secretTypes = [...activeSecretTypes]
    p.triageStatuses = [...activeTriageStatuses]
    p.stale = stale
    p.hasSecrets = hasSecrets
    p.dateFrom = dateFrom
    p.dateTo = dateTo
    setPendingVer(pendingVer + 1)
    setShowOverlay(true)
    setOverlayView(view)
  }

  function closeOverlay() {
    const p = pending.current
    onFiltersBatch({
      sources: [...p.sources],
      types: [...p.types],
      secretTypes: [...p.secretTypes],
      triageStatuses: [...p.triageStatuses],
      stale: p.stale,
      hasSecrets: p.hasSecrets,
      dateFrom: p.dateFrom,
      dateTo: p.dateTo,
    })
    setShowOverlay(false)
    setOverlayView(null)
  }

  function resetPending() {
    const p = pending.current
    p.sources = []
    p.types = []
    p.secretTypes = []
    p.triageStatuses = []
    p.stale = false
    p.hasSecrets = false
    p.dateFrom = ''
    p.dateTo = ''
    setPendingVer(pendingVer + 1)
  }

  useFocusTrap(drawerRef, showOverlay)

  // Keep the page behind the drawer from scrolling.
  useEffect(() => {
    if (!showOverlay) return
    return lockScroll()
  }, [showOverlay])

  // Escape closes overlay
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && showOverlay) { closeOverlay() } }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [showOverlay])

  // pills from real active state
  const pills: { key: string; label: string; dotColor: string; onRemove: () => void; filterId: string }[] = []
  activeSources.forEach(s => {
    pills.push({ key: `src:${s}`, label: s, dotColor: sourceColor(s), onRemove: () => onSourcesChange(activeSources.filter(x => x !== s)), filterId: 'source' })
  })
  activeTypes.forEach(t => {
    pills.push({ key: `type:${t}`, label: t, dotColor: 'var(--color-accent)', onRemove: () => onTypesChange(activeTypes.filter(x => x !== t)), filterId: 'type' })
  })
  if (hasSecrets) {
    pills.push({ key: 'secrets', label: 'Has secrets', dotColor: 'var(--color-accent)', onRemove: () => onHasSecretsToggle(), filterId: 'secrets' })
  }
  activeSecretTypes.forEach(st => {
    const dc = PERSONAL_TYPES.includes(st) ? 'var(--color-warning)' : 'var(--color-info)'
    pills.push({ key: `st:${st}`, label: st, dotColor: dc, onRemove: () => onSecretTypeToggle(st), filterId: 'secrets' })
  })
  activeIndicators.forEach(ind => {
    pills.push({
      key: `ind:${ind.type}:${ind.value}`,
      label: `[${ind.type}] ${ind.value}`,
      dotColor: 'var(--color-info)',
      onRemove: () => onIndicatorRemove(ind.type, ind.value),
      filterId: 'indicators',
    })
  })
  activeTriageStatuses.forEach(ts => {
    const opt = TRIAGE_OPTIONS.find(o => o.id === ts)
    pills.push({
      key: `triage:${ts}`,
      label: opt?.label || ts,
      dotColor: opt?.dot || '#888888',
      onRemove: () => onTriageChange(activeTriageStatuses.filter(x => x !== ts)),
      filterId: 'triage',
    })
  })
  if (stale) {
    pills.push({ key: 'stale', label: 'Changed since triage', dotColor: 'var(--color-warning)', onRemove: () => onStaleToggle(), filterId: 'triage' })
  }
  if (dateFrom || dateTo) {
    const dl = dateFrom && dateTo ? `${dateFrom} to ${dateTo}` : dateFrom || dateTo || ''
    pills.push({ key: 'date', label: dl, dotColor: 'var(--color-accent)', onRemove: () => { onDateFromChange(''); onDateToChange('') }, filterId: 'date' })
  }

  // Dummy use of pendingVer to silence unused-variable warning - it drives re-render
  void pendingVer

  const pillView: Record<string, string | undefined> = {
    source: 'source',
    type: 'type',
    secrets: 'secrets',
    triage: 'triage',
    date: 'date',
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {pills.map(p => {
          const view = pillView[p.filterId]
          return (
            <Pill key={p.key} label={p.label} dotColor={p.dotColor} onRemove={p.onRemove}
              onClick={view ? () => openOverlay(view) : undefined} />
          )
        })}
        <button onClick={() => openOverlay()}
          className={`min-h-7 text-meta px-2.5 py-1 rounded-control border transition-all cursor-pointer ${showOverlay ? ACTIVE : INACTIVE}`}>
          + Add filter
        </button>
        {canClear && (
          <button onClick={onClearAll}
            className="text-meta px-2.5 py-1 rounded-control border border-line text-subtle hover:text-accent hover:border-accent transition-all cursor-pointer">
            Clear all
          </button>
        )}
      </div>

      {showOverlay && (
        <div onClick={() => closeOverlay()} role="dialog" aria-modal="true" aria-label="Filters"
          className="fixed inset-0 z-30 bg-bg/70">
          <div ref={drawerRef} tabIndex={-1} onClick={e => e.stopPropagation()}
            className="absolute right-0 top-0 flex h-full w-full max-w-md flex-col border-l border-line bg-bg shadow-2xl focus:outline-none focus-visible:outline-none">
            <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-4">
              <div className="flex min-w-0 items-center gap-2.5">
                {overlayView ? (
                  <button onClick={() => setOverlayView(null)}
                    className="rounded-control border border-line px-2 py-1 text-meta text-muted transition-colors hover:border-line-strong hover:text-ink cursor-pointer">&#8592; All filters</button>
                ) : null}
                <span className="truncate text-body font-medium text-ink">
                  {overlayView ? overlayView.charAt(0).toUpperCase() + overlayView.slice(1) : 'Filters'}
                </span>
              </div>
              <button onClick={() => closeOverlay()}
                aria-label="Close filters"
                className="text-lg leading-none text-subtle transition-colors hover:text-ink cursor-pointer">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto px-5 py-4">

            {!overlayView && (
              <div className="grid grid-cols-1 gap-2">
                {[
                  { id: 'source', label: 'Source', active: pending.current.sources.length, color: 'var(--color-accent)' },
                  { id: 'type', label: 'Type', active: pending.current.types.length, color: 'var(--color-accent)' },
                  { id: 'secrets', label: 'Secrets', active: (pending.current.hasSecrets || pending.current.secretTypes.length) ? 1 : 0, color: 'var(--color-accent)' },
                  { id: 'triage', label: 'Triage', active: (pending.current.triageStatuses.length || pending.current.stale) ? 1 : 0, color: 'var(--color-accent)' },
                  { id: 'date', label: 'Date range', active: (pending.current.dateFrom || pending.current.dateTo) ? 1 : 0, color: 'var(--color-accent)' },
                ].map(cat => (
                  <button key={cat.id} onClick={() => setOverlayView(cat.id)}
                    className={`flex items-center justify-between gap-3 rounded-control border px-3 py-2.5 text-left transition-colors cursor-pointer ${
                      cat.active > 0 ? 'border-accent/40 bg-accent/5' : 'border-line hover:border-line-strong hover:bg-raised'
                    }`}>
                    <div className="min-w-0">
                      <div className="text-body font-medium text-ink">{cat.label}</div>
                      <div className="mt-0.5 text-label text-subtle">
                        {cat.id === 'source' ? (cat.active > 0 ? `${cat.active} selected` : 'Any source') :
                         cat.id === 'type' ? (cat.active > 0 ? `${cat.active} selected` : 'Any type') :
                         cat.id === 'secrets' ? (cat.active > 0 ? 'Active' : 'Inactive') :
                         cat.id === 'triage' ? (cat.active > 0 ? `${pending.current.triageStatuses.length || 'stale'} selected` : 'Any status') :
                         cat.id === 'date' ? ((pending.current.dateFrom || pending.current.dateTo) ? `${pending.current.dateFrom || '...'} to ${pending.current.dateTo || '...'}` : 'Not set') : ''}
                      </div>
                    </div>
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                      className="shrink-0 text-subtle" aria-hidden="true">
                      <path d="m9 18 6-6-6-6" />
                    </svg>
                  </button>
                ))}
              </div>
            )}

            {overlayView === 'source' && (
              <div className="flex flex-wrap gap-2 items-center">
                {sources.filter(s => s.count > 0).map(s => {
                  const active = pending.current.sources.includes(s.source)
                  return (
                    <Chip key={s.source} label={s.source} count={s.count}
                      dotColor={sourceColor(s.source)} active={active}
                      onClick={() => {
                        pending.current.sources = active ? pending.current.sources.filter(x => x !== s.source) : [...pending.current.sources, s.source]
                        setPendingVer(pendingVer + 1)
                      }} />
                  )
                })}
              </div>
            )}

            {overlayView === 'type' && (
              <div className="flex flex-wrap gap-2 items-center">
                {topTypes.filter(t => t.count > 0).map(t => {
                  const active = pending.current.types.includes(t.content_type)
                  return (
                    <Chip key={t.content_type} label={t.content_type} count={t.count} active={active}
                      onClick={() => {
                        pending.current.types = active ? pending.current.types.filter(x => x !== t.content_type) : [...pending.current.types, t.content_type]
                        setPendingVer(pendingVer + 1)
                      }} />
                  )
                })}
              </div>
            )}

            {overlayView === 'secrets' && (
              <div>
                <div className="flex flex-wrap gap-2 items-center mb-2">
                  <Chip label="Has secrets" active={pending.current.hasSecrets}
                    activeStyle="border-accent text-accent bg-accent/5"
                    onClick={() => { pending.current.hasSecrets = !pending.current.hasSecrets; setPendingVer(pendingVer + 1) }} />
                  <Chip label="All types" active={pending.current.secretTypes.length === 0} onClick={() => { pending.current.secretTypes = []; setPendingVer(pendingVer + 1) }} />
                </div>
                {secretTypes.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 items-center overflow-x-auto pb-1">
                    {secretTypes.map(st => {
                      const active = pending.current.secretTypes.includes(st.type)
                      return (
                        <Chip key={st.type} label={st.type} count={st.count}
                          dotColor={PERSONAL_TYPES.includes(st.type) ? 'var(--color-warning)' : 'var(--color-info)'}
                          active={active}
                          onClick={() => {
                            pending.current.secretTypes = active ? pending.current.secretTypes.filter(x => x !== st.type) : [...pending.current.secretTypes, st.type]
                            setPendingVer(pendingVer + 1)
                          }} />
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            {overlayView === 'triage' && (
              <div className="flex flex-wrap gap-2 items-center">
                <Chip label="All statuses" active={pending.current.triageStatuses.length === 0}
                  onClick={() => { pending.current.triageStatuses = []; setPendingVer(pendingVer + 1) }} />
                {TRIAGE_OPTIONS.map(o => {
                  const active = pending.current.triageStatuses.includes(o.id)
                  return (
                    <Chip key={o.id} label={o.label} dotColor={o.dot} active={active}
                      onClick={() => {
                        pending.current.triageStatuses = active
                          ? pending.current.triageStatuses.filter(x => x !== o.id)
                          : [...pending.current.triageStatuses, o.id]
                        setPendingVer(pendingVer + 1)
                      }} />
                  )
                })}
                <Chip label="Changed since triage" dotColor="var(--color-warning)" active={pending.current.stale}
                  onClick={() => { pending.current.stale = !pending.current.stale; setPendingVer(pendingVer + 1) }} />
              </div>
            )}

            {overlayView === 'date' && (
              <div className="flex flex-wrap gap-2 items-center">
                <input type="date" value={pending.current.dateFrom}
                  onChange={e => { pending.current.dateFrom = e.target.value; setPendingVer(pendingVer + 1) }}
                  className="h-8 w-36 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none" style={{ colorScheme: 'dark' }} />
                <span className="text-meta text-subtle">to</span>
                <input type="date" value={pending.current.dateTo}
                  onChange={e => { pending.current.dateTo = e.target.value; setPendingVer(pendingVer + 1) }}
                  className="h-8 w-36 rounded-control border border-line bg-surface px-2.5 text-meta text-ink outline-none focus:border-accent focus-visible:outline-none" style={{ colorScheme: 'dark' }} />
                {(pending.current.dateFrom || pending.current.dateTo) && (
                  <button onClick={() => { pending.current.dateFrom = ''; pending.current.dateTo = ''; setPendingVer(pendingVer + 1) }}
                    className="text-meta px-3 py-1.5 rounded-control border border-accent text-accent hover:bg-accent/5 transition-all cursor-pointer">
                    Clear
                  </button>
                )}
              </div>
            )}

            </div>
            <div className="flex items-center justify-between gap-3 border-t border-line px-5 py-3">
              <Button variant="ghost" size="sm" onClick={resetPending}>Clear filters</Button>
              <Button variant="primary" size="sm" onClick={closeOverlay}>Done</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}