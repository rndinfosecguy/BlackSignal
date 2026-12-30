import { useState, useCallback, useEffect, useRef } from 'react'
import { sourceColor, renderMarkdown, usageCostLabel, formatUsd, formatTokens } from './lib/utils'
import type { LlmUsageTotals } from './lib/utils'
import { checkSession, logout } from './lib/auth'
import { lockScroll } from './lib/scrollLock'
import SearchBar from './components/SearchBar'
import FilterChips from './components/FilterChips'
import PasteCard from './components/PasteCard'
import PasteRow from './components/PasteRow'
import PasteDetail from './components/PasteDetail'
import PivotTray from './components/PivotTray'
import Dashboard from './components/Dashboard'
import Pagination from './components/Pagination'
import ConfigTab from './components/ConfigTab'
import ReportArchive from './components/ReportArchive'
import TriageActivity from './components/TriageActivity'
import BulkTriage from './components/BulkTriage'
import SavedSearches from './components/SavedSearches'
import LoginScreen from './components/LoginScreen'
import ChangePasswordModal from './components/ChangePasswordModal'
import MenuButton from './components/MenuButton'
import AppHeader from './components/AppHeader'
import Button from './ui/Button'
import EmptyState from './ui/EmptyState'
import Spinner from './ui/Spinner'
import LoadingState from './ui/LoadingState'
import { useDelayedLoading } from './lib/useDelayedLoading'
import type { PivotChip } from './lib/pivots'
import { MAX_INDICATOR_CHIPS, pivotKey } from './lib/pivots'
import { hasCapability } from './lib/permissions'
import { usePastes, startTriage, fetchTriageProgress, cancelTriageRun, applyTriageAuto, previewTriageAuto } from './hooks/usePastes'
import { buildUrlSearch, parseUrlState, sameFilterUrlState } from './lib/urlState'
import type { UrlState } from './lib/urlState'
import type { FilterState, TriageRunProgress } from './hooks/usePastes'

type Overrides = Partial<FilterState>

const AUTO_CATEGORIES = [
  { id: 'false_positive', label: 'False positive', color: 'var(--color-warning)' },
  { id: 'reviewed', label: 'Reviewed', color: 'var(--color-success)' },
  { id: 'escalated', label: 'Needs action', color: 'var(--color-high)' },
]

type AuthState = 'checking' | 'authenticated' | 'unauthenticated'

// Fast purge deletes the database and restarts the backend. Give Docker time
// to bring it back before reloading the page.
const FAST_PURGE_RELOAD_SECONDS = 15

const Icons = {
  group: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <rect x="14" y="14" width="7" height="7" rx="1" />
    </svg>
  ),
  sort: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 6h10M4 12h7M4 18h4" />
      <path d="m17 14 3 3 3-3" transform="translate(-2 0)" />
    </svg>
  ),
  download: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v12" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 21h14" />
    </svg>
  ),
  sparkles: (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3v4M12 17v4M3 12h4M17 12h4" />
      <path d="m5.6 5.6 2.8 2.8M15.6 15.6l2.8 2.8M18.4 5.6l-2.8 2.8M8.4 15.6l-2.8 2.8" />
    </svg>
  ),
  bolt: (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M13 2 4 14h7l-1 8 9-12h-7l1-8z" />
    </svg>
  ),
  saved: (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 3h12v18l-6-4-6 4V3z" />
    </svg>
  ),
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>('checking')
  const [username, setUsername] = useState('')
  const [role, setRole] = useState('')
  const [mustChangePassword, setMustChangePassword] = useState(false)
  const [setupRequired, setSetupRequired] = useState(false)

  useEffect(() => {
    let cancelled = false
    checkSession().then(s => {
      if (cancelled) return
      setUsername(s.username || '')
      setRole(s.role || '')
      setMustChangePassword(Boolean(s.must_change_password))
      setSetupRequired(Boolean(s.setup_required))
      setAuthState(s.authenticated ? 'authenticated' : 'unauthenticated')
    })
    const onExpired = () => {
      setRole('')
      setMustChangePassword(false)
      setAuthState('unauthenticated')
    }
    window.addEventListener('bs-auth-expired', onExpired)
    return () => {
      cancelled = true
      window.removeEventListener('bs-auth-expired', onExpired)
    }
  }, [])

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-transparent border-t-accent border-r-accent/60 animate-spin" />
      </div>
    )
  }

  if (authState === 'unauthenticated') {
    return (
      <LoginScreen
        setupRequired={setupRequired}
        onLogin={(user, userRole, forceChange) => {
          setUsername(user)
          setRole(userRole)
          setMustChangePassword(forceChange)
          setSetupRequired(false)
          setAuthState('authenticated')
        }}
      />
    )
  }

  if (mustChangePassword) {
    return (
      <ChangePasswordModal
        open
        forced
        onClose={() => {}}
        onChanged={() => setMustChangePassword(false)}
      />
    )
  }

  return (
    <MainApp
      username={username}
      role={role}
      onLogout={async () => {
        await logout()
        setUsername('')
        setRole('')
        setMustChangePassword(false)
        setAuthState('unauthenticated')
      }}
    />
  )
}

interface MainAppProps {
  username: string
  role: string
  onLogout: () => void
}

function MainApp({ username, role, onLogout }: MainAppProps) {
  const canRunLlm = hasCapability(role, 'run_llm')
  const canExport = hasCapability(role, 'export_data')
  const canBulkTriage = hasCapability(role, 'bulk_triage')
  const canManageSettings = hasCapability(role, 'manage_settings')
  const [initialUrl] = useState<UrlState>(() => parseUrlState(window.location.search))
  const [initialFilters] = useState<FilterState>(() => ({
    q: initialUrl.query || undefined,
    sources: initialUrl.sources.length ? initialUrl.sources : undefined,
    types: initialUrl.types.length ? initialUrl.types : undefined,
    secretTypes: initialUrl.secretTypes.length ? initialUrl.secretTypes : undefined,
    indicators: initialUrl.indicators.length ? initialUrl.indicators : undefined,
    triageStatuses: initialUrl.triageStatuses.length ? initialUrl.triageStatuses : undefined,
    stale: initialUrl.stale || undefined,
    sort: initialUrl.sort || undefined,
    hasSecrets: initialUrl.hasSecrets || undefined,
    groupBy: initialUrl.groupBy || undefined,
    dateFrom: initialUrl.dateFrom || undefined,
    dateTo: initialUrl.dateTo || undefined,
    page: initialUrl.page,
  }))
  const {
    pastes, total, page, totalPages, loading, error,
    sources, types, secretTypes, indexStatus, version,
    lastReindexResult, groupedData,
    dashboardSources, dashboardTypes, dashboardSecretTypes, dashboardStats,
    applyFilters, refreshPastes, fetchDashboardData,
    triggerReindex, fetchSources, fetchTypes, fetchSecretTypes,
  } = usePastes(initialFilters)

  const showSearchLoading = useDelayedLoading(loading)

  const [query, setQuery] = useState(initialUrl.query)
  const [activeSources, setActiveSources] = useState<string[]>(initialUrl.sources)
  const [activeTypes, setActiveTypes] = useState<string[]>(initialUrl.types)
  const [activeSecretTypes, setActiveSecretTypes] = useState<string[]>(initialUrl.secretTypes)
  const [activeIndicators, setActiveIndicators] = useState<{ type: string; value: string }[]>(initialUrl.indicators)
  const [activeTriageStatuses, setActiveTriageStatuses] = useState<string[]>(initialUrl.triageStatuses)
  const [staleOnly, setStaleOnly] = useState(initialUrl.stale)
  const [sortBy, setSortBy] = useState(initialUrl.sort)
  const [viewMode, setViewMode] = useState<'cards' | 'list'>(() => {
    try {
      return localStorage.getItem('bs-paste-view') === 'list' ? 'list' : 'cards'
    } catch {
      return 'cards'
    }
  })
  const [hasSecrets, setHasSecrets] = useState(initialUrl.hasSecrets)
  const [groupBy, setGroupBy] = useState(initialUrl.groupBy)
  const [detailId, setDetailId] = useState<string | null>(initialUrl.paste)
  const [detailNav, setDetailNav] = useState<{ ids: string[]; index: number } | null>(null)
  const [pivotTray, setPivotTray] = useState<PivotChip[]>([])
  const [savedOpen, setSavedOpen] = useState(false)
  const [dateFrom, setDateFrom] = useState(initialUrl.dateFrom)
  const [dateTo, setDateTo] = useState(initialUrl.dateTo)
  const [urlSyncTick, setUrlSyncTick] = useState(0)

  // Computed filter state flags (used before the dashboard section)
  const [currentTab, setCurrentTab] = useState(
    initialUrl.tab === 'config' && !canManageSettings ? 'dashboard' : initialUrl.tab,
  )
  const [reindexToast, setReindexToast] = useState<string | null>(null)
  const [restartCountdown, setRestartCountdown] = useState<number | null>(null)
  const [bulkTriageOpen, setBulkTriageOpen] = useState(false)
  const [llmReportRunning, setLlmReportRunning] = useState(false)
  const [llmReportProgress, setLlmReportProgress] = useState<{ current: number; total: number; phase?: string; usage?: LlmUsageTotals | null } | null>(null)
  const [llmReportResult, setLlmReportResult] = useState<string | null>(null)
  const [llmReportUsage, setLlmReportUsage] = useState<LlmUsageTotals | null>(null)
  const [llmReportError, setLlmReportError] = useState<string | null>(null)
  const [llmBudget, setLlmBudget] = useState<{
    monthly_budget_usd: number | null
    month_cost_usd: number
    month_unknown_cost_calls: number
    percent: number
    warn: boolean
    over: boolean
  } | null>(null)
  const [showLlmReport, setShowLlmReport] = useState(false)
  const [llmConfigured, setLlmConfigured] = useState(false)
  const [confirmLlmCancel, setConfirmLlmCancel] = useState(false)
  const [confirmTriage, setConfirmTriage] = useState(false)
  const [confirmTriageCancel, setConfirmTriageCancel] = useState(false)
  const [showTriageModal, setShowTriageModal] = useState(false)
  const [triageStarting, setTriageStarting] = useState(false)
  const [triageRunning, setTriageRunning] = useState(false)
  const [triageProgress, setTriageProgress] = useState<TriageRunProgress | null>(null)
  const [triageError, setTriageError] = useState<string | null>(null)
  const [autoApplyBusy, setAutoApplyBusy] = useState(false)
  const [autoApplyMsg, setAutoApplyMsg] = useState<string | null>(null)
  const [autoApplyError, setAutoApplyError] = useState<string | null>(null)
  const [autoCategories, setAutoCategories] = useState<Record<string, boolean>>({
    false_positive: true, reviewed: false, escalated: false,
  })
  const [autoMinConfidence, setAutoMinConfidence] = useState('0.90')
  const [autoSkipped, setAutoSkipped] = useState(false)
  const [autoPreviewData, setAutoPreviewData] = useState<Record<string, { groups: number; pastes: number }> | null>(null)
  const [autoSelectedPreview, setAutoSelectedPreview] = useState<{ groups: number; pastes: number; conflicts: number } | null>(null)
  const [autoPreviewLoading, setAutoPreviewLoading] = useState(false)
  const [autoPreviewError, setAutoPreviewError] = useState<string | null>(null)
  const [changePasswordOpen, setChangePasswordOpen] = useState(false)
  const [permissionDenied, setPermissionDenied] = useState(false)
  const permissionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reportPollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const autoPreviewReqId = useRef(0)
  const needsTriagePrevSort = useRef('')

  // Watch for new reindex results — show a toast until dismissed
  useEffect(() => {
    if (!lastReindexResult) return
    const parts: string[] = []
    if (lastReindexResult.indexed > 0) parts.push(`${lastReindexResult.indexed.toLocaleString()} new`)
    if (lastReindexResult.deleted > 0) parts.push(`${lastReindexResult.deleted.toLocaleString()} deleted`)
    if (lastReindexResult.skipped > 0) parts.push(`${lastReindexResult.skipped.toLocaleString()} skipped`)
    if (parts.length === 0) parts.push('no changes')
    setReindexToast(`Reindex complete: ${parts.join(', ')}`)
  }, [lastReindexResult])

  const refreshLlmBudget = async () => {
    if (!hasCapability(role, 'configure_llm')) return
    try {
      const res = await fetch('/api/llm/usage?days=7')
      const data = await res.json()
      if (data?.budget) setLlmBudget(data.budget)
    } catch {
      /* budget warning is informational only */
    }
  }

  // Fetch LLM config status only for roles allowed to use LLM features.
  useEffect(() => {
    if (!canRunLlm) {
      setLlmConfigured(false)
      setLlmBudget(null)
      return
    }
    let cancelled = false
    fetch('/api/llm/config')
      .then(r => r.ok ? r.json() : { configured: false })
      .then(d => { if (!cancelled) setLlmConfigured(Boolean(d.configured)) })
      .catch(() => { if (!cancelled) setLlmConfigured(false) })
    if (hasCapability(role, 'configure_llm')) void refreshLlmBudget()
    return () => { cancelled = true }
  }, [role, canRunLlm])

  useEffect(() => {
    const onDenied = () => {
      setPermissionDenied(true)
      if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current)
      permissionTimerRef.current = setTimeout(() => setPermissionDenied(false), 5000)
    }
    window.addEventListener('bs-permission-denied', onDenied)
    return () => {
      window.removeEventListener('bs-permission-denied', onDenied)
      if (permissionTimerRef.current) clearTimeout(permissionTimerRef.current)
    }
  }, [])

  // The Dashboard always shows global totals, regardless of paste filters.
  useEffect(() => {
    if (currentTab === 'dashboard' && !indexStatus.running) {
      void fetchDashboardData()
    }
  }, [currentTab, indexStatus.running, fetchDashboardData])

  useEffect(() => {
    if (!showLlmReport) return
    return lockScroll()
  }, [showLlmReport])

  // Lock the page behind the triage dialogs. Reference counted, so it can
  // stack with the report modal and the triage progress window.
  useEffect(() => {
    if (!(confirmTriage || showTriageModal || confirmTriageCancel || confirmLlmCancel)) return
    return lockScroll()
  }, [confirmTriage, showTriageModal, confirmTriageCancel, confirmLlmCancel])

  const applyAll = useCallback((overrides: Overrides) => {
    const nextQuery = overrides.q !== undefined ? overrides.q : query
    const nextSources = overrides.sources !== undefined ? overrides.sources : activeSources
    const nextTypes = overrides.types !== undefined ? overrides.types : activeTypes
    const nextSecretTypes = overrides.secretTypes !== undefined ? overrides.secretTypes : activeSecretTypes
    const nextIndicators = overrides.indicators !== undefined ? overrides.indicators : activeIndicators
    const nextTriageStatuses = overrides.triageStatuses !== undefined ? overrides.triageStatuses : activeTriageStatuses
    const nextStale = overrides.stale !== undefined ? overrides.stale : staleOnly
    const nextSort = overrides.sort !== undefined ? overrides.sort : sortBy
    const nextHasSecrets = overrides.hasSecrets !== undefined ? overrides.hasSecrets : hasSecrets
    const nextGroupBy = overrides.groupBy !== undefined ? overrides.groupBy : groupBy
    const nextDateFrom = overrides.dateFrom !== undefined ? overrides.dateFrom : dateFrom
    const nextDateTo = overrides.dateTo !== undefined ? overrides.dateTo : dateTo

    const filterChanged =
      overrides.q !== undefined ||
      overrides.sources !== undefined ||
      overrides.types !== undefined ||
      overrides.secretTypes !== undefined ||
      overrides.indicators !== undefined ||
      overrides.triageStatuses !== undefined ||
      overrides.stale !== undefined ||
      overrides.sort !== undefined ||
      overrides.hasSecrets !== undefined ||
      overrides.groupBy !== undefined ||
      overrides.dateFrom !== undefined ||
      overrides.dateTo !== undefined

    applyFilters({
      q: nextQuery,
      sources: nextSources,
      types: nextTypes,
      secretTypes: nextSecretTypes,
      indicators: nextIndicators,
      triageStatuses: nextTriageStatuses,
      stale: nextStale,
      sort: nextSort,
      hasSecrets: nextHasSecrets,
      groupBy: nextGroupBy,
      dateFrom: nextDateFrom,
      dateTo: nextDateTo,
      page: overrides.page !== undefined
        ? overrides.page
        : (filterChanged ? 1 : page),
    })
    if (nextGroupBy !== groupBy) setGroupBy(nextGroupBy)

    // Re-fetch filtered counts when source or type filter changes
    if (overrides.sources !== undefined || overrides.types !== undefined) {
      const hasSource = nextSources.length > 0
      const hasType = nextTypes.length > 0
      if (hasSource || hasType) {
        fetchTypes(nextSources)
        fetchSources(nextTypes)
        fetchSecretTypes(hasSource ? nextSources : undefined, hasType ? nextTypes : undefined)
      } else {
        fetchTypes()
        fetchSources()
        fetchSecretTypes()
      }
    }
  }, [applyFilters, fetchSources, fetchTypes, fetchSecretTypes, query, activeSources, activeTypes, activeSecretTypes, activeIndicators, activeTriageStatuses, staleOnly, sortBy, hasSecrets, groupBy, dateFrom, dateTo, page])

  const urlState: UrlState = {
    tab: currentTab,
    query,
    sources: activeSources,
    types: activeTypes,
    secretTypes: activeSecretTypes,
    indicators: activeIndicators,
    triageStatuses: activeTriageStatuses,
    stale: staleOnly,
    sort: sortBy,
    hasSecrets,
    groupBy,
    dateFrom,
    dateTo,
    page,
    paste: detailId,
  }
  const urlStateRef = useRef<UrlState>(urlState)
  urlStateRef.current = urlState
  const urlSearch = buildUrlSearch(urlState)
  const urlReadyRef = useRef(false)
  const suppressUrlPushRef = useRef(false)
  const restoreNavFromUrlRef = useRef(initialUrl.tab === 'pastes' && !!initialUrl.paste)

  useEffect(() => {
    const onPopState = () => {
      const next = parseUrlState(window.location.search)
      suppressUrlPushRef.current = true
      const current = urlStateRef.current
      setQuery(next.query)
      setActiveSources(next.sources)
      setActiveTypes(next.types)
      setActiveSecretTypes(next.secretTypes)
      setActiveIndicators(next.indicators)
      setActiveTriageStatuses(next.triageStatuses)
      setStaleOnly(next.stale)
      setSortBy(next.sort)
      setHasSecrets(next.hasSecrets)
      setGroupBy(next.groupBy)
      setDateFrom(next.dateFrom)
      setDateTo(next.dateTo)
      setCurrentTab(next.tab === 'config' && !canManageSettings ? 'dashboard' : next.tab)
      setDetailId(next.paste)
      setDetailNav(null)
      restoreNavFromUrlRef.current = next.tab === 'pastes' && !!next.paste
      if (restoreNavFromUrlRef.current) setUrlSyncTick(v => v + 1)
      if (!sameFilterUrlState(current, next)) {
        applyAll({
          q: next.query,
          sources: next.sources,
          types: next.types,
          secretTypes: next.secretTypes,
          indicators: next.indicators,
          triageStatuses: next.triageStatuses,
          stale: next.stale,
          sort: next.sort,
          hasSecrets: next.hasSecrets,
          groupBy: next.groupBy,
          dateFrom: next.dateFrom,
          dateTo: next.dateTo,
          page: next.page,
        })
      }
      setUrlSyncTick(v => v + 1)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [applyAll, canManageSettings])

  useEffect(() => {
    const nextUrl = window.location.pathname + urlSearch
    const currentUrl = window.location.pathname + window.location.search
    if (!urlReadyRef.current) {
      urlReadyRef.current = true
      window.history.replaceState(null, '', nextUrl)
      return
    }
    if (suppressUrlPushRef.current) {
      if (!loading) {
        suppressUrlPushRef.current = false
        if (nextUrl !== currentUrl) window.history.replaceState(null, '', nextUrl)
      }
      return
    }
    if (loading) return
    if (nextUrl === currentUrl) return
    window.history.pushState(null, '', nextUrl)
  }, [urlSearch, loading, urlSyncTick, page])

  useEffect(() => {
    if (!restoreNavFromUrlRef.current || !detailId || loading) return
    if (groupBy) {
      if (!groupedData) return
      const ids = groupedData.groups.flatMap(g => g.results.map(p => p.id))
      const index = ids.indexOf(detailId)
      if (index >= 0) setDetailNav({ ids, index })
      restoreNavFromUrlRef.current = false
    } else {
      if (pastes.length === 0 && !error) return
      const ids = pastes.map(p => p.id)
      const index = ids.indexOf(detailId)
      if (index >= 0) setDetailNav({ ids, index })
      restoreNavFromUrlRef.current = false
    }
  }, [detailId, loading, pastes, groupedData, groupBy, currentTab, urlSyncTick, error])

  const handleSearch = useCallback((q: string) => {
    setQuery(q)
    applyAll({ q })
  }, [applyAll])

  const handleFiltersBatch = useCallback((filters: { sources?: string[]; types?: string[]; secretTypes?: string[]; triageStatuses?: string[]; stale?: boolean; hasSecrets?: boolean; dateFrom?: string; dateTo?: string }) => {
    if (filters.sources !== undefined) setActiveSources(filters.sources)
    if (filters.types !== undefined) setActiveTypes(filters.types)
    if (filters.secretTypes !== undefined) setActiveSecretTypes(filters.secretTypes)
    if (filters.triageStatuses !== undefined) setActiveTriageStatuses(filters.triageStatuses)
    if (filters.stale !== undefined) setStaleOnly(filters.stale)
    if (filters.hasSecrets !== undefined) setHasSecrets(filters.hasSecrets)
    if (filters.dateFrom !== undefined) setDateFrom(filters.dateFrom)
    if (filters.dateTo !== undefined) setDateTo(filters.dateTo)
    applyAll({
      sources: filters.sources !== undefined ? filters.sources : activeSources,
      types: filters.types !== undefined ? filters.types : activeTypes,
      secretTypes: filters.secretTypes !== undefined ? filters.secretTypes : activeSecretTypes,
      triageStatuses: filters.triageStatuses !== undefined ? filters.triageStatuses : activeTriageStatuses,
      stale: filters.stale !== undefined ? filters.stale : staleOnly,
      hasSecrets: filters.hasSecrets !== undefined ? filters.hasSecrets : hasSecrets,
      dateFrom: filters.dateFrom !== undefined ? filters.dateFrom : dateFrom,
      dateTo: filters.dateTo !== undefined ? filters.dateTo : dateTo,
    })
  }, [applyAll, activeSources, activeTypes, activeSecretTypes, activeTriageStatuses, staleOnly, hasSecrets, dateFrom, dateTo])

  const handleSecretTypeToggle = useCallback((st: string) => {
    const next = activeSecretTypes.includes(st)
      ? activeSecretTypes.filter(x => x !== st)
      : [...activeSecretTypes, st]
    setActiveSecretTypes(next)
    applyAll({ secretTypes: next })
  }, [applyAll, activeSecretTypes])

  const handleSecretTypesBatch = useCallback((next: string[]) => {
    setActiveSecretTypes(next)
    applyAll({ secretTypes: next })
  }, [applyAll])

  const addPivot = useCallback((chip: PivotChip) => {
    setPivotTray(prev => {
      if (prev.some(c => pivotKey(c) === pivotKey(chip))) return prev
      if (
        chip.kind === 'indicator' &&
        prev.filter(c => c.kind === 'indicator').length >= MAX_INDICATOR_CHIPS
      ) {
        return prev
      }
      return [...prev, chip]
    })
  }, [])

  const removePivot = useCallback((key: string) => {
    setPivotTray(prev => prev.filter(c => pivotKey(c) !== key))
  }, [])

  const clearPivots = useCallback(() => setPivotTray([]), [])

  const handleIndicatorRemove = useCallback((type: string, value: string) => {
    const next = activeIndicators.filter(i => !(i.type === type && i.value === value))
    setActiveIndicators(next)
    applyAll({ indicators: next })
  }, [applyAll, activeIndicators])

  const savedFilters: FilterState = {
    q: query || undefined,
    sources: activeSources.length ? activeSources : undefined,
    types: activeTypes.length ? activeTypes : undefined,
    secretTypes: activeSecretTypes.length ? activeSecretTypes : undefined,
    indicators: activeIndicators.length ? activeIndicators : undefined,
    triageStatuses: activeTriageStatuses.length ? activeTriageStatuses : undefined,
    stale: staleOnly || undefined,
    sort: sortBy || undefined,
    hasSecrets: hasSecrets || undefined,
    groupBy: groupBy || undefined,
    dateFrom: dateFrom || undefined,
    dateTo: dateTo || undefined,
  }

  const handleApplySavedSearch = useCallback((filters: FilterState) => {
    const nextQuery = filters.q || ''
    const nextSources = filters.sources || []
    const nextTypes = filters.types || []
    const nextSecretTypes = filters.secretTypes || []
    const nextIndicators = filters.indicators || []
    const nextTriageStatuses = filters.triageStatuses || []
    const nextStale = Boolean(filters.stale)
    const nextHasSecrets = Boolean(filters.hasSecrets)
    const nextSort = filters.sort || ''
    const nextGroupBy = filters.groupBy || ''
    const nextDateFrom = filters.dateFrom || ''
    const nextDateTo = filters.dateTo || ''

    setQuery(nextQuery)
    setActiveSources(nextSources)
    setActiveTypes(nextTypes)
    setActiveSecretTypes(nextSecretTypes)
    setActiveIndicators(nextIndicators)
    setActiveTriageStatuses(nextTriageStatuses)
    setStaleOnly(nextStale)
    setHasSecrets(nextHasSecrets)
    setSortBy(nextSort)
    setGroupBy(nextGroupBy)
    setDateFrom(nextDateFrom)
    setDateTo(nextDateTo)
    setCurrentTab('pastes')
    applyAll({
      q: nextQuery,
      sources: nextSources,
      types: nextTypes,
      secretTypes: nextSecretTypes,
      indicators: nextIndicators,
      triageStatuses: nextTriageStatuses,
      stale: nextStale,
      hasSecrets: nextHasSecrets,
      sort: nextSort,
      groupBy: nextGroupBy,
      dateFrom: nextDateFrom,
      dateTo: nextDateTo,
    })
  }, [applyAll])

  const applyPivotTray = useCallback(() => {
    const sources = Array.from(new Set(
      pivotTray.flatMap(c => c.kind === 'source' ? [c.value] : []),
    ))
    const types = Array.from(new Set(
      pivotTray.flatMap(c => c.kind === 'content_type' ? [c.value] : []),
    ))
    const secretTypes = Array.from(new Set(
      pivotTray.flatMap(c => c.kind === 'secret_type' ? [c.value] : []),
    ))
    const indicatorChips = pivotTray.filter(c => c.kind === 'indicator')
    if (!sources.length && !types.length && !secretTypes.length && !indicatorChips.length) return

    const nextSources = Array.from(new Set([...activeSources, ...sources]))
    const nextTypes = Array.from(new Set([...activeTypes, ...types]))
    const nextSecretTypes = Array.from(new Set([...activeSecretTypes, ...secretTypes]))
    const nextIndicators = [...activeIndicators]
    for (const chip of indicatorChips) {
      if (!nextIndicators.some(i => i.type === chip.type && i.value === chip.value)) {
        nextIndicators.push({ type: chip.type, value: chip.value })
      }
    }
    setActiveSources(nextSources)
    setActiveTypes(nextTypes)
    setActiveSecretTypes(nextSecretTypes)
    setActiveIndicators(nextIndicators)
    setCurrentTab('pastes')
    setDetailId(null)
    setDetailNav(null)
    setPivotTray([])
    applyAll({
      sources: nextSources,
      types: nextTypes,
      secretTypes: nextSecretTypes,
      indicators: nextIndicators,
    })
  }, [pivotTray, activeSources, activeTypes, activeSecretTypes, activeIndicators, applyAll])

  const handleSecretTypeClear = useCallback(() => {
    setActiveSecretTypes([])
    applyAll({ secretTypes: [] })
  }, [applyAll])

  const handleHasSecretsToggle = useCallback(() => {
    const next = !hasSecrets
    setHasSecrets(next)
    applyAll({ hasSecrets: next })
  }, [applyAll, hasSecrets])

  const handleTriageChange = useCallback((next: string[]) => {
    setActiveTriageStatuses(next)
    applyAll({ triageStatuses: next })
  }, [applyAll])

  const handleStaleToggle = useCallback(() => {
    const next = !staleOnly
    setStaleOnly(next)
    applyAll({ stale: next })
  }, [applyAll, staleOnly])

  const hasActiveFilters = Boolean(
    query || activeSources.length || activeTypes.length || activeSecretTypes.length ||
    activeIndicators.length ||
    activeTriageStatuses.length || staleOnly || hasSecrets || dateFrom || dateTo
  )

  const handleClearAllFilters = useCallback(() => {
    setQuery('')
    setActiveSources([])
    setActiveTypes([])
    setActiveSecretTypes([])
    setActiveIndicators([])
    setActiveTriageStatuses([])
    setStaleOnly(false)
    setHasSecrets(false)
    setDateFrom('')
    setDateTo('')
    applyAll({
      q: '', sources: [], types: [], secretTypes: [],
      indicators: [],
      triageStatuses: [], stale: false, hasSecrets: false,
      dateFrom: '', dateTo: '',
    })
  }, [applyAll])

  const handleSortChange = useCallback((next: string) => {
    setSortBy(next)
    applyAll({ sort: next })
  }, [applyAll])

  const handleViewMode = (mode: 'cards' | 'list') => {
    setViewMode(mode)
    try {
      localStorage.setItem('bs-paste-view', mode)
    } catch {
      /* storage may be unavailable */
    }
  }

  const activeNeedsTriage = activeTriageStatuses.length === 1 && activeTriageStatuses[0] === 'new'

  const toggleNeedsTriage = useCallback(() => {
    if (activeNeedsTriage) {
      const prevSort = needsTriagePrevSort.current
      setActiveTriageStatuses([])
      setSortBy(prevSort)
      applyAll({ triageStatuses: [], sort: prevSort })
    } else {
      needsTriagePrevSort.current = sortBy
      setActiveTriageStatuses(['new'])
      setSortBy('priority')
      applyAll({ triageStatuses: ['new'], sort: 'priority' })
    }
  }, [applyAll, activeNeedsTriage, sortBy])

  const handlePageChange = useCallback((p: number) => {
    applyAll({ page: p })
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }, [applyAll])

  const closeDetail = useCallback(() => {
    restoreNavFromUrlRef.current = false
    setDetailId(null)
    setDetailNav(null)
  }, [])

  const openPasteFromList = useCallback((pasteId: string) => {
    restoreNavFromUrlRef.current = false
    const ids = groupedData
      ? groupedData.groups.flatMap(g => g.results.map(p => p.id))
      : pastes.map(p => p.id)
    const index = ids.indexOf(pasteId)
    setDetailNav(index >= 0 ? { ids, index } : null)
    setDetailId(pasteId)
  }, [groupedData, pastes])

  const openPasteFromActivity = useCallback((pasteId: string) => {
    restoreNavFromUrlRef.current = false
    setDetailNav(null)
    setDetailId(pasteId)
  }, [])

  const openRelatedFromDetail = useCallback((pasteId: string) => {
    restoreNavFromUrlRef.current = false
    setDetailNav(prev => {
      if (!prev) return prev
      const index = prev.ids.indexOf(pasteId)
      return index >= 0 ? { ids: prev.ids, index } : prev
    })
    setDetailId(pasteId)
  }, [])

  const handleLlmReport = async () => {
    if (llmReportRunning) return
    // Re-check config in case the user updated it in the Settings tab
    try {
      const cfgRes = await fetch('/api/llm/config')
      const cfgData = await cfgRes.json()
      if (!cfgData.configured) {
        setLlmConfigured(false)
        return
      }
      setLlmConfigured(true)
    } catch {
      setLlmConfigured(false)
      return
    }
    setLlmReportResult(null)
    setLlmReportUsage(null)
    setLlmReportError(null)
    setLlmReportRunning(true)
    setLlmReportProgress(null)
    setShowLlmReport(true)

    // Build the same query string as the export links
    const params: string[] = []
    if (query) params.push(`q=${encodeURIComponent(query)}`)
    activeSources.forEach(s => params.push(`source=${encodeURIComponent(s)}`))
    activeTypes.forEach(t => params.push(`content_type=${encodeURIComponent(t)}`))
    activeSecretTypes.forEach(st => params.push(`secret_type=${encodeURIComponent(st)}`))
    activeTriageStatuses.forEach(ts => params.push(`triage_status=${encodeURIComponent(ts)}`))
    if (staleOnly) params.push('stale=true')
    if (hasSecrets) params.push('has_secrets=true')
    if (dateFrom) params.push(`date_from=${encodeURIComponent(dateFrom)}`)
    if (dateTo) params.push(`date_to=${encodeURIComponent(dateTo)}`)

    try {
      const res = await fetch(`/api/llm/report${params.length > 0 ? '?' + params.join('&') : ''}`, { method: 'POST' })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
      if (data.status === 'done') {
        setLlmReportResult(data.report)
        setLlmReportRunning(false)
        return
      }
      setLlmReportProgress({ current: 0, total: data.total, phase: 'analyzing' })

      // Poll for completion
      const poll = setInterval(async () => {
        try {
          const pr = await fetch('/api/llm/report-status')
          const pd = await pr.json()
          if (pd.running) {
            setLlmReportProgress({
              current: pd.current || 0,
              total: pd.total || 0,
              phase: pd.phase,
              usage: pd.usage ?? null,
            })
          } else {
            clearInterval(poll)
            setLlmReportRunning(false)
            setLlmReportUsage(pd.usage ?? null)
            if (pd.final_report) {
              setLlmReportResult(pd.final_report)
            } else if (pd.error) {
              setLlmReportError(pd.error)
            } else {
              setLlmReportError('Report generation failed')
            }
          }
        } catch {
          clearInterval(poll)
          setLlmReportRunning(false)
          setLlmReportError('Failed to poll report status')
        }
      }, 3000)
      reportPollRef.current = poll
    } catch (e: unknown) {
      setLlmReportError(e instanceof Error ? e.message : 'Failed to start report')
      setLlmReportRunning(false)
    }
  }

  const handleCloseLlmReport = () => {
    // If the report is still running without result, ask for confirmation
    if (llmReportRunning && llmReportResult === null && llmReportError === null) {
      setConfirmLlmCancel(true)
      return
    }
    if (reportPollRef.current) {
      clearInterval(reportPollRef.current)
      reportPollRef.current = null
    }
    setShowLlmReport(false)
    setLlmReportRunning(false)
  }

  const handleDownloadReport = () => {
    if (!llmReportResult) return
    // Download the ZIP bundle (report.md at root + per-paste analyses in pastes/)
    const a = document.createElement('a')
    a.href = '/api/llm/report-download'
    a.download = 'blacksignal-llm-report.zip'
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
  }

  const exportHref = (format: 'csv' | 'json') => {
    const parts: string[] = [`format=${format}`]
    if (query) parts.push(`q=${encodeURIComponent(query)}`)
    activeSources.forEach(s => parts.push(`source=${encodeURIComponent(s)}`))
    activeTypes.forEach(t => parts.push(`content_type=${encodeURIComponent(t)}`))
    if (hasSecrets) parts.push('has_secrets=true')
    activeSecretTypes.forEach(st => parts.push(`secret_type=${encodeURIComponent(st)}`))
    activeIndicators.forEach(ind => {
      parts.push(`indicator_type=${encodeURIComponent(ind.type)}`)
      parts.push(`indicator_value=${encodeURIComponent(ind.value)}`)
    })
    activeTriageStatuses.forEach(ts => parts.push(`triage_status=${encodeURIComponent(ts)}`))
    if (staleOnly) parts.push('stale=true')
    if (dateFrom) parts.push(`date_from=${encodeURIComponent(dateFrom)}`)
    if (dateTo) parts.push(`date_to=${encodeURIComponent(dateTo)}`)
    return `/api/pastes/export?${parts.join('&')}`
  }

  const handleStartTriage = async () => {
    setConfirmTriage(false)
    setTriageError(null)
    setTriageProgress(null)
    setAutoApplyMsg(null)
    setAutoApplyError(null)
    setAutoCategories({ false_positive: true, reviewed: false, escalated: false })
    setAutoSkipped(false)
    setAutoPreviewData(null)
    setAutoSelectedPreview(null)
    setAutoPreviewError(null)
    setTriageStarting(true)
    setShowTriageModal(true)
    try {
      const res = await startTriage({
        q: query,
        sources: activeSources,
        types: activeTypes,
        secretTypes: activeSecretTypes.length ? activeSecretTypes : undefined,
        indicators: activeIndicators.length ? activeIndicators : undefined,
        triageStatuses: activeTriageStatuses.length ? activeTriageStatuses : undefined,
        stale: staleOnly || undefined,
        hasSecrets,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      }, 100)
      setTriageStarting(false)
      if (res.total === 0) {
        setTriageError('No pastes matched the current filters.')
        return
      }
      setTriageProgress({ running: true, current: 0, total: res.total, phase: 'analyzing' })
      setTriageRunning(true)
    } catch (e: unknown) {
      setTriageStarting(false)
      setTriageError(e instanceof Error ? e.message : 'Failed to start LLM triage')
    }
  }

  const handleCloseTriageModal = () => {
    if (triageStarting) return
    if (triageRunning) {
      setConfirmTriageCancel(true)
      return
    }
    setShowTriageModal(false)
  }

  const handleCancelTriage = async () => {
    await cancelTriageRun()
    setConfirmTriageCancel(false)
    setTriageStarting(false)
    setTriageRunning(false)
    setShowTriageModal(false)
  }

  const handleApplyAuto = async () => {
    const runId = triageProgress?.auto_run_id || triageProgress?.run_id
    const categories = AUTO_CATEGORIES
      .filter(category => autoCategories[category.id])
      .map(category => category.id)
    const confidence = parseFloat(autoMinConfidence)
    if (!runId || autoApplyBusy) return
    if (categories.length === 0) {
      setAutoApplyError('Select at least one category.')
      return
    }
    if (isNaN(confidence) || confidence < 0 || confidence > 1) {
      setAutoApplyError('Confidence must be between 0 and 1.')
      return
    }
    setAutoApplyBusy(true)
    setAutoApplyError(null)
    setAutoApplyMsg(null)
    try {
      const res = await applyTriageAuto(runId, categories, confidence)
      setTriageProgress(prev => prev ? {
        ...prev,
        auto_applied_groups: res.applied_groups,
        auto_applied_pastes: res.applied_pastes,
        auto_applied_categories: res.categories,
        auto_batch_id: res.batch_id,
      } : prev)
      setAutoApplyMsg(
        `Applied ${res.applied_pastes} paste${res.applied_pastes === 1 ? '' : 's'}`
        + (res.conflicts > 0 ? `, skipped ${res.conflicts} conflicting group${res.conflicts === 1 ? '' : 's'}` : '')
        + (res.skipped_groups > 0 ? `, skipped ${res.skipped_groups} group${res.skipped_groups === 1 ? '' : 's'}` : ''),
      )
      refreshPastes()
    } catch (e: unknown) {
      setAutoApplyError(e instanceof Error ? e.message : 'Auto-apply failed')
    } finally {
      setAutoApplyBusy(false)
    }
  }

  const handleSkipAuto = () => {
    setAutoSkipped(true)
    setAutoApplyError(null)
    setAutoApplyMsg(null)
  }

  // Poll the triage run and refresh the list when it finishes.
  useEffect(() => {
    if (!triageRunning) return
    let cancelled = false
    const poll = async () => {
      const st = await fetchTriageProgress()
      if (cancelled || !st) return
      setTriageProgress(st)
      if (!st.running) {
        setTriageRunning(false)
        if (st.error) setTriageError(st.error)
        refreshPastes()
      }
    }
    poll()
    const id = setInterval(poll, 2000)
    return () => {
      cancelled = true
      clearInterval(id)
    }
  }, [triageRunning])

  useEffect(() => {
    if (typeof triageProgress?.auto_min_confidence === 'number') {
      setAutoMinConfidence(triageProgress.auto_min_confidence.toFixed(2))
    }
    setAutoPreviewData(triageProgress?.auto_preview?.categories ?? null)
    setAutoSelectedPreview(null)
    setAutoPreviewError(null)
  }, [triageProgress?.run_id])

  useEffect(() => {
    const reqId = ++autoPreviewReqId.current
    const runId = triageProgress?.auto_run_id || triageProgress?.run_id
    if (!runId || !triageProgress?.auto_preview || autoSkipped) {
      setAutoPreviewLoading(false)
      return
    }
    const categories = AUTO_CATEGORIES
      .filter(category => autoCategories[category.id])
      .map(category => category.id)
    const confidence = parseFloat(autoMinConfidence)
    if (isNaN(confidence) || confidence < 0 || confidence > 1) {
      setAutoSelectedPreview(null)
      setAutoPreviewLoading(false)
      return
    }
    setAutoPreviewLoading(true)
    setAutoPreviewError(null)
    const timer = setTimeout(async () => {
      try {
        const res = await previewTriageAuto(runId, categories, confidence)
        if (autoPreviewReqId.current !== reqId) return
        setAutoPreviewData(res.categories)
        setAutoSelectedPreview(res.selected)
      } catch (e: unknown) {
        if (autoPreviewReqId.current !== reqId) return
        setAutoPreviewError(e instanceof Error ? e.message : 'Preview failed')
        setAutoSelectedPreview(null)
      } finally {
        if (autoPreviewReqId.current === reqId) setAutoPreviewLoading(false)
      }
    }, 250)
    return () => clearTimeout(timer)
  }, [
    triageProgress?.auto_run_id,
    triageProgress?.run_id,
    triageProgress?.auto_preview,
    autoCategories.false_positive,
    autoCategories.reviewed,
    autoCategories.escalated,
    autoMinConfidence,
    autoSkipped,
  ])

  const autoPreview = autoPreviewData ?? triageProgress?.auto_preview?.categories ?? {}
  const autoSelected = AUTO_CATEGORIES.filter(category => autoCategories[category.id])
  const autoSelectedPastes = autoSelectedPreview?.pastes ?? 0
  const autoHasCandidates = AUTO_CATEGORIES.some(
    category => (autoPreview[category.id]?.pastes ?? 0) > 0,
  )

  const indexing = indexStatus.running

  // Fast purge countdown. When it reaches zero, wait for the backend to answer
  // and then reload. The overlay is rendered before the indexing overlay so the
  // countdown stays visible even after the new instance starts indexing.
  useEffect(() => {
    if (restartCountdown === null) return
    if (restartCountdown > 0) {
      const timer = setTimeout(
        () => setRestartCountdown(n => (n === null ? null : n - 1)),
        1000,
      )
      return () => clearTimeout(timer)
    }
    let cancelled = false
    const waitForBackend = async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      try {
        const res = await fetch('/api/version', {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (res.ok) {
          if (!cancelled) window.location.reload()
          return
        }
      } catch {
        // Backend still restarting.
      } finally {
        clearTimeout(timer)
      }
      if (!cancelled) setTimeout(waitForBackend, 2000)
    }
    waitForBackend()
    return () => { cancelled = true }
  }, [restartCountdown])

  const progressPct = indexStatus.total > 0
    ? Math.round((indexStatus.current / indexStatus.total) * 100)
    : 0
  const buildingIndexes = indexStatus.phase.startsWith('building')
  const buildingIndexName = buildingIndexes
    && indexStatus.phase !== 'building indexes'
    ? indexStatus.phase.replace(/^building /, '')
    : ''
  const indexProgressText = buildingIndexes
    ? indexStatus.total > 0
      ? `${indexStatus.current.toLocaleString()} of ${indexStatus.total.toLocaleString()} indexes`
      : 'Starting...'
    : indexStatus.total > 0
      ? `${indexStatus.current.toLocaleString()} / ${indexStatus.total.toLocaleString()} (${progressPct}%)`
      : 'Scanning files...'

  // Dashboard computed values. The Dashboard is intentionally filter-independent.
  const dashStats = dashboardStats
  const dashSources = dashboardSources ?? []
  const dashTypes = dashboardTypes ?? []
  const dashSecretTypes = dashboardSecretTypes ?? []
  const matchedCount = groupedData?.matched_total ?? total
  const detailInList = !!detailNav && !!detailId &&
    detailNav.ids[detailNav.index] === detailId
  const detailNavigation = detailNav ? {
    position: detailNav.index + 1,
    total: detailNav.ids.length,
    previousId: detailNav.index > 0 ? detailNav.ids[detailNav.index - 1] : null,
    nextId: detailNav.index < detailNav.ids.length - 1 ? detailNav.ids[detailNav.index + 1] : null,
    inList: detailInList,
    returnId: detailInList ? null : (detailNav.ids[detailNav.index] ?? null),
  } : null

  const handleTabChange = (tab: string) => {
    if (tab === 'config' && !canManageSettings) return
    if (tab === 'pastes' && canRunLlm) {
      fetch('/api/llm/config')
        .then(r => r.ok ? r.json() : { configured: false })
        .then(d => setLlmConfigured(Boolean(d.configured)))
        .catch(() => {})
    }
    setCurrentTab(tab)
  }

  const handleSelectSource = (source: string) => {
    setActiveSources([source])
    applyAll({ sources: [source] })
    setCurrentTab('pastes')
  }

  const handleSelectContentType = (type: string) => {
    setActiveTypes([type])
    applyAll({ types: [type] })
    setCurrentTab('pastes')
  }

  const handleSelectSecretType = (type: string) => {
    setActiveSecretTypes([type])
    applyAll({ secretTypes: [type] })
    setCurrentTab('pastes')
  }

  const handleSelectTriageStatus = (status: string) => {
    setActiveTriageStatuses([status])
    applyAll({ triageStatuses: [status] })
    setCurrentTab('pastes')
  }

  const handleSelectAllPastes = () => {
    handleClearAllFilters()
    setCurrentTab('pastes')
  }

  const handleSelectWithSecrets = () => {
    setHasSecrets(true)
    applyAll({ hasSecrets: true })
    setCurrentTab('pastes')
  }

  return (
    <div className="min-h-screen bg-bg">
      <a href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-control focus:bg-accent focus:px-3 focus:py-2 focus:text-bg">
        Skip to content
      </a>
      {permissionDenied && (
        <div role="alert"
          className="fixed right-4 top-4 z-[100] rounded-panel border border-critical/40 bg-surface px-4 py-2.5 text-meta text-critical shadow-lg">
          You do not have permission to perform that action.
        </div>
      )}
      {restartCountdown !== null ? (
        /* Fast purge restart overlay. Rendered before the indexing overlay so
           the countdown stays visible when the new instance starts indexing. */
        <div className="min-h-screen flex flex-col items-center justify-center px-6">
          <img src="/bs_logo.png" alt="BlackSignal" className="h-24 mb-8 opacity-60" />
          <div className="w-full max-w-md">
            <div className="flex justify-between text-body text-subtle mb-2">
              <span>Purging and restarting...</span>
              <span>
                {restartCountdown > 0
                  ? `Reloading in ${restartCountdown}s`
                  : 'Waiting for the backend...'}
              </span>
            </div>
            <div className="w-full h-2 bg-raised rounded-full overflow-hidden">
              <div
                className="h-full bg-accent rounded-full transition-all duration-1000 ease-linear"
                style={{
                  width: `${restartCountdown > 0
                    ? Math.round(((FAST_PURGE_RELOAD_SECONDS - restartCountdown) / FAST_PURGE_RELOAD_SECONDS) * 100)
                    : 100}%`,
                }}
              />
            </div>
            <p className="text-meta text-subtle text-center mt-3">
              The database is being recreated. This page reloads automatically
              when the backend is ready.
            </p>
          </div>
        </div>
      ) : indexing ? (
        /* Full-screen indexing overlay whenever the indexer is active */
        <div className="min-h-screen flex flex-col items-center justify-center px-6">
          <img src="/bs_logo.png" alt="BlackSignal" className="h-24 mb-8 opacity-60" />
          <div className="w-full max-w-md">
            <div className="flex justify-between text-body text-subtle mb-2">
              <span>{buildingIndexes ? 'Building search indexes...' : 'Indexing pastes...'}</span>
              <span>{indexProgressText}</span>
            </div>
            <div className="w-full h-2 bg-raised rounded-full overflow-hidden">
              <div
                className={`h-full bg-accent rounded-full transition-all duration-500 ease-out ${buildingIndexes ? 'animate-pulse' : ''}`}
                style={{ width: `${indexStatus.total > 0 ? progressPct : 5}%` }}
              />
            </div>
            <p className="text-meta text-subtle text-center mt-3">
              {buildingIndexes
                ? `File indexing is complete.${buildingIndexName ? ` Now building ${buildingIndexName}.` : ''} The UI will appear when ready.`
                : 'Indexing in progress. The UI will appear automatically when ready'}
            </p>
          </div>
        </div>
      ) : (
        <>
          <AppHeader
            currentTab={currentTab}
            onTabChange={handleTabChange}
            username={username}
            role={role}
            onChangePassword={() => setChangePasswordOpen(true)}
            onLogout={onLogout}
          />
          <main id="main-content" className="mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
          {reindexToast && (
            <div className="mb-4 bg-surface border border-line rounded-panel px-4 py-3 flex items-center gap-3"
              style={{ borderLeft: '3px solid #4cc9d9' }}>
              <div className="flex-1 text-meta text-muted">{reindexToast}</div>
              <button onClick={() => setReindexToast(null)} className="text-subtle hover:text-accent text-body transition-all leading-none cursor-pointer">&times;</button>
            </div>
          )}

          {currentTab === 'pastes' && (
            <>
            <div className="mb-6 space-y-4">
              <SearchBar value={query} onSearch={handleSearch} syncToken={urlSyncTick} />
              {pivotTray.length > 0 && (
                <PivotTray
                  chips={pivotTray}
                  onRemove={removePivot}
                  onClear={clearPivots}
                  onApply={applyPivotTray}
                />
              )}
              <FilterChips
                sources={sources}
                types={types}
                secretTypes={secretTypes}
                activeSources={activeSources}
                activeTypes={activeTypes}
                activeSecretTypes={activeSecretTypes}
                activeIndicators={activeIndicators}
                activeTriageStatuses={activeTriageStatuses}
                stale={staleOnly}
                hasSecrets={hasSecrets}
                dateFrom={dateFrom}
                dateTo={dateTo}
                onSourcesChange={(s) => { setActiveSources(s); applyAll({ sources: s }) }}
                onTypesChange={(t) => { setActiveTypes(t); applyAll({ types: t }) }}
                onSecretTypeToggle={handleSecretTypeToggle}
                onSecretTypesBatch={handleSecretTypesBatch}
                onTriageChange={handleTriageChange}
                onStaleToggle={handleStaleToggle}
                canClear={hasActiveFilters}
                onClearAll={handleClearAllFilters}
                onFiltersBatch={handleFiltersBatch}
                onSecretTypeClear={handleSecretTypeClear}
                onIndicatorRemove={handleIndicatorRemove}
                onHasSecretsToggle={handleHasSecretsToggle}
                onDateFromChange={(d) => { setDateFrom(d); applyAll({ dateFrom: d }) }}
                onDateToChange={(d) => { setDateTo(d); applyAll({ dateTo: d }) }}
              />
            </div>

            <div className="space-y-3">
              {showSearchLoading && (
                <div className="h-0.5 overflow-hidden rounded-full bg-line"
                  role="progressbar" aria-label="Updating results">
                  <div className="search-progress-bar h-full w-1/3 rounded-full bg-accent" />
                </div>
              )}
              {/* Display controls, workflow filter and actions */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-panel border border-line bg-surface px-3 py-2">
                <div className="flex flex-wrap items-center gap-2">
                  <MenuButton
                    label="Group"
                    value={groupBy === 'source' ? 'Source' : groupBy === 'content_type' ? 'Content type' : 'None'}
                    icon={Icons.group}
                    align="left"
                    items={[
                      { key: 'none', label: 'None', active: !groupBy, onClick: () => { setGroupBy(''); applyAll({ groupBy: '' }) } },
                      { key: 'source', label: 'Source', active: groupBy === 'source', onClick: () => { setGroupBy('source'); applyAll({ groupBy: 'source' }) } },
                      { key: 'type', label: 'Content type', active: groupBy === 'content_type', onClick: () => { setGroupBy('content_type'); applyAll({ groupBy: 'content_type' }) } },
                    ]}
                  />
                  <MenuButton
                    label="Sort"
                    value={sortBy === 'priority' ? 'Priority' : sortBy === 'duplicates' ? 'Most duplicates' : 'Newest'}
                    icon={Icons.sort}
                    align="left"
                    items={[
                      { key: 'newest', label: 'Newest', active: sortBy !== 'priority' && sortBy !== 'duplicates', onClick: () => handleSortChange('') },
                      { key: 'priority', label: 'Priority', active: sortBy === 'priority', onClick: () => handleSortChange('priority') },
                      { key: 'duplicates', label: 'Most duplicates', active: sortBy === 'duplicates', onClick: () => handleSortChange('duplicates') },
                    ]}
                  />
                  <button onClick={toggleNeedsTriage}
                    title="Show unreviewed pastes, priority-sorted"
                    className={`inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-meta transition-colors cursor-pointer ${
                      activeNeedsTriage
                        ? 'border-warning/60 bg-warning/10 text-warning'
                        : 'border-line bg-surface text-muted hover:border-line-strong hover:bg-raised hover:text-ink'
                    }`}>
                    {Icons.bolt}
                    Needs triage
                  </button>
                  <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />
                  {!groupBy && (
                    <div className="inline-flex h-8 items-center rounded-control border border-line bg-surface p-0.5">
                      {(['cards', 'list'] as const).map(mode => (
                        <button key={mode} onClick={() => handleViewMode(mode)}
                          className={`rounded-[3px] px-2.5 py-1 text-label transition-colors cursor-pointer ${
                            viewMode === mode ? 'bg-raised text-ink' : 'text-muted hover:text-ink'
                          }`}>
                          {mode === 'cards' ? 'Cards' : 'List'}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {showSearchLoading ? (
                    <span role="status" aria-live="polite"
                      className="inline-flex items-center gap-1.5 text-meta text-accent">
                      <Spinner size={12} />
                      {query ? 'Searching...' : 'Updating results...'}
                    </span>
                  ) : (
                    <span className="text-meta text-subtle tabular-nums">
                      {total.toLocaleString()} results
                    </span>
                  )}
                  <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-line" />
                  <button onClick={() => setSavedOpen(true)}
                    title="Open saved searches and save the current filters"
                    className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-meta text-muted transition-colors hover:border-line-strong hover:bg-raised hover:text-ink cursor-pointer">
                    {Icons.saved}
                    Saved searches
                  </button>
                  {canBulkTriage && (
                    <button onClick={() => setBulkTriageOpen(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-meta text-muted transition-colors hover:border-line-strong hover:bg-raised hover:text-ink cursor-pointer">
                      Bulk triage
                    </button>
                  )}
                  {canRunLlm && <MenuButton
                    label="AI"
                    value={llmReportRunning
                      ? 'Report...'
                      : (triageStarting || triageRunning)
                        ? `Triage ${triageProgress?.current ?? 0}/${triageProgress?.total ?? 0}`
                        : undefined}
                    icon={Icons.sparkles}
                    accent="var(--color-info)"
                    busy={llmReportRunning || triageStarting || triageRunning}
                    disabled={!llmConfigured}
                    title={!llmConfigured ? 'Add an OpenRouter API key in the Settings tab to enable' : 'LLM actions'}
                    items={[
                      {
                        key: 'report',
                        label: llmReportRunning ? 'Generating report...' : 'LLM Report',
                        description: 'Batch analysis of the filtered pastes',
                        disabled: llmReportRunning,
                        onClick: handleLlmReport,
                      },
                      {
                        key: 'triage',
                        label: (triageStarting || triageRunning)
                          ? `Triaging ${triageProgress?.current ?? 0}/${triageProgress?.total ?? 0}`
                          : 'Triage suggestions',
                        description: 'Suggest a status for each paste',
                        disabled: triageStarting || triageRunning,
                        onClick: () => { refreshLlmBudget(); setConfirmTriage(true) },
                      },
                    ]}
                  />}
                  {canExport && <MenuButton
                    label="Export"
                    icon={Icons.download}
                    items={[
                      { key: 'csv', label: 'CSV', description: 'Spreadsheet-friendly export', href: exportHref('csv') },
                      { key: 'json', label: 'JSON', description: 'Full structured export', href: exportHref('json') },
                    ]}
                  />}
                </div>
              </div>

              <div
                aria-busy={showSearchLoading}
                className={`transition-opacity duration-150 ${showSearchLoading ? 'opacity-70' : 'opacity-100'}`}
              >
              {loading && pastes.length === 0 && groupedData === null ? (
                <LoadingState label="Loading pastes..." />
              ) : error ? (
                <div className="flex items-center justify-center h-32"><span className="text-accent">Error: {error}</span></div>
              ) : groupedData ? (
                <div className="space-y-4">
                  {groupedData.groups.map(g => (
                    <details key={g.key} className="bg-surface border border-line rounded-panel p-3">
                      <summary className="text-meta font-medium cursor-pointer flex items-center gap-2"
                        style={{ color: groupBy === 'source' ? sourceColor(g.key) : '#4cc9d9' }}>
                        <span>{g.key}</span>
                        <span className="text-subtle">({g.total.toLocaleString()})</span>
                      </summary>
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {g.results.map(p => <PasteCard key={`${p.source}:${p.id}`} {...p} onClick={openPasteFromList} />)}
                      </div>
                      {g.total > g.results.length && (
                        <button onClick={() => {
                          if (groupBy === 'source') { setActiveSources([g.key]); applyAll({ sources: [g.key] }) }
                          else { setActiveTypes([g.key]); applyAll({ types: [g.key] }) }
                        }}
                          className="w-full mt-2 text-meta px-3 py-1.5 rounded-control border border-line text-subtle hover:text-ink hover:border-line-strong transition-all cursor-pointer">
                          View all {g.total.toLocaleString()} results
                        </button>
                      )}
                    </details>
                  ))}
                </div>
              ) : pastes.length === 0 ? (
                <EmptyState
                  title="No pastes match these filters."
                  description={hasActiveFilters
                    ? 'Adjust the search or remove a filter to see more results.'
                    : 'Index a source folder to populate the workspace.'}
                  action={hasActiveFilters
                    ? <Button variant="secondary" size="sm" onClick={handleClearAllFilters}>Clear filters</Button>
                    : undefined}
                />
              ) : viewMode === 'list' ? (
                <div className="overflow-x-auto rounded-panel border border-line bg-surface">
                  <table className="w-full min-w-[900px] border-collapse text-left">
                    <thead>
                      <tr className="border-b border-line text-label uppercase tracking-[0.08em] text-subtle">
                        <th className="px-3 py-2 font-medium">Source</th>
                        <th className="px-3 py-2 font-medium">Filename</th>
                        <th className="px-3 py-2 font-medium">Snippet</th>
                        <th className="px-3 py-2 font-medium">Findings</th>
                        <th className="px-3 py-2 font-medium">Triage</th>
                        <th className="px-3 py-2 text-right font-medium">Size</th>
                        <th className="px-3 py-2 text-right font-medium">Indexed</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pastes.map(p => (
                        <PasteRow key={`${p.source}:${p.id}`}
                          id={p.id}
                          filename={p.filename}
                          source={p.source}
                          size={p.size}
                          secret_types={p.secret_types}
                          snippet={p.snippet}
                          snippet_terms={p.snippet_terms}
                          first_seen={p.first_seen}
                          triage_status={p.triage_status}
                          duplicate_count={p.duplicate_count}
                          onClick={openPasteFromList}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {pastes.map(p => <PasteCard key={`${p.source}:${p.id}`} {...p} onClick={openPasteFromList} />)}
                </div>
              )}
              </div>
            </div>

            {!groupedData && <Pagination page={page} totalPages={totalPages} total={total} onChange={handlePageChange} />}
            </>
          )}

          {currentTab === 'dashboard' && !dashStats && (
            <LoadingState label="Loading dashboard..." />
          )}

          {currentTab === 'dashboard' && dashStats && (
            <Dashboard
              stats={dashStats}
              sources={dashSources}
              types={dashTypes}
              secretTypes={dashSecretTypes}
              onSelectAll={handleSelectAllPastes}
              onSelectWithSecrets={handleSelectWithSecrets}
              onSelectSource={handleSelectSource}
              onSelectContentType={handleSelectContentType}
              onSelectSecretType={handleSelectSecretType}
              onSelectTriageStatus={handleSelectTriageStatus}
            />
          )}

          {currentTab === 'reports' && <ReportArchive role={role} />}
          {currentTab === 'activity' && <TriageActivity role={role} onOpenPaste={openPasteFromActivity} />}
          {currentTab === 'config' && (
            canManageSettings ? (
              <ConfigTab
                currentUsername={username}
                onReindex={triggerReindex}
                onFastPurgeStarted={() => setRestartCountdown(FAST_PURGE_RELOAD_SECONDS)}
              />
            ) : (
              <div className="flex h-40 items-center justify-center rounded-panel border border-line bg-surface text-meta text-subtle">
                You do not have permission to view Settings.
              </div>
            )
          )}
          </main>
          <footer className="mx-auto max-w-7xl px-4 pb-6 sm:px-6 lg:px-8">
            <div className="flex flex-wrap items-center gap-4 border-t border-line pt-5 text-meta text-subtle">
              <span>BlackSignal &middot; Paste Intelligence System</span>
              <span>|</span>
              <span>FOR RESEARCH ONLY</span>
              {version && <><span>|</span><span>{version}</span></>}
            </div>
          </footer>
        </>
      )}

      {detailId && <PasteDetail
        id={detailId}
        role={role}
        navigation={detailNavigation}
        onClose={closeDetail}
        onTriageSaved={() => applyAll({})}
        onOpenPaste={openRelatedFromDetail}
        searchQuery={query}
        pivotTray={pivotTray}
        onAddPivot={addPivot}
        onRemovePivot={removePivot}
        onApplyPivots={applyPivotTray}
        onClearPivots={clearPivots}
      />}

      <SavedSearches
        open={savedOpen}
        onClose={() => setSavedOpen(false)}
        currentFilters={savedFilters}
        canSave={hasActiveFilters}
        onApply={handleApplySavedSearch}
      />

      {canBulkTriage && (
        <BulkTriage
          open={bulkTriageOpen}
          onClose={() => setBulkTriageOpen(false)}
          filters={{
            q: query,
            source: activeSources,
            content_type: activeTypes,
            has_secrets: hasSecrets ? true : null,
            secret_type: activeSecretTypes,
            indicator_type: activeIndicators.map(i => i.type),
            indicator_value: activeIndicators.map(i => i.value),
            triage_status: activeTriageStatuses,
            stale: staleOnly,
            date_from: dateFrom || null,
            date_to: dateTo || null,
          }}
          matched={matchedCount}
          indexing={indexing}
          onApplied={() => applyAll({})}
        />
      )}

      {confirmTriage && (
        <div onClick={() => setConfirmTriage(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-surface border border-line rounded-modal w-full max-w-sm p-6 text-center">
            <div className="text-body font-medium mb-3" style={{ color: 'var(--color-accent)' }}>Run LLM triage?</div>
            <div className="text-meta text-subtle mb-5 leading-relaxed">
              The LLM will suggest a triage decision for up to{' '}
              {Math.min(matchedCount, 100).toLocaleString()} pastes matching the current filters.
              Suggestions are not applied automatically. This uses OpenRouter credits.
            </div>
            {llmBudget?.warn && (
              <div className="text-label text-warning mb-4 leading-relaxed">
                Monthly tracked LLM spend is {formatUsd(llmBudget.month_cost_usd)}
                {llmBudget.monthly_budget_usd
                  ? ` of $${llmBudget.monthly_budget_usd.toFixed(2)} (${llmBudget.percent}%)`
                  : ''}.
                This warning does not block the run.
                {(llmBudget.month_unknown_cost_calls ?? 0) > 0 && (
                  <> Some calls did not report a cost, so spend may be higher.</>
                )}
              </div>
            )}
            <div className="flex items-center gap-3 justify-center">
              <button onClick={() => setConfirmTriage(false)}
                className="text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                Cancel
              </button>
              <button onClick={handleStartTriage}
                className="text-meta px-4 py-1.5 rounded-control border border-accent text-accent hover:bg-accent/10 transition-all cursor-pointer">
                Start
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LLM Report cancel confirmation */}
      {confirmLlmCancel && (
        <div onClick={() => setConfirmLlmCancel(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-surface border border-line rounded-modal w-full max-w-sm p-6 text-center">
            <div className="text-body font-medium mb-3" style={{ color: 'var(--color-accent)' }}>Cancel report generation?</div>
            <div className="text-meta text-subtle mb-5">
              The LLM report is still generating. Closing will cancel the analysis and you will lose progress.
            </div>
            <div className="flex items-center gap-3 justify-center">
              <button onClick={() => {
                // Tell the backend to cancel
                fetch('/api/llm/report-cancel', { method: 'POST' }).catch(() => {})
                setConfirmLlmCancel(false)
                if (reportPollRef.current) {
                  clearInterval(reportPollRef.current)
                  reportPollRef.current = null
                }
                setShowLlmReport(false)
                setLlmReportRunning(false)
              }}
                className="text-body px-5 py-2 rounded-control transition-all cursor-pointer"
                style={{ border: '1px solid var(--color-accent)', color: 'var(--color-accent)', backgroundColor: 'transparent' }}>
                Yes, cancel
              </button>
              <button onClick={() => setConfirmLlmCancel(false)}
                className="text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LLM Report modal */}
      {showTriageModal && (
        <div onClick={handleCloseTriageModal}
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 overflow-y-hidden p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-bg border border-line rounded-modal w-full max-w-lg max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-line">
              <div className="text-body text-ink font-medium">
                {(triageStarting || triageRunning) ? 'Generating triage suggestions...' : 'LLM Triage'}
              </div>
              <button onClick={handleCloseTriageModal}
                className="text-subtle hover:text-accent text-lg transition-all leading-none cursor-pointer">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4">
              {(triageStarting || triageRunning) && (
                <div className="py-8 text-center">
                  <div className="inline-block w-8 h-8 rounded-full border-2 border-transparent border-t-accent border-r-accent/60 animate-spin mb-3" />
                  <div className="text-body text-subtle mb-2">
                    {triageStarting || triageProgress?.phase !== 'analyzing'
                      ? 'Preparing triage run...'
                      : 'Analyzing pastes with LLM...'}
                  </div>
                  {triageProgress && (
                    <div className="text-meta text-subtle">
                      {triageProgress.current} / {triageProgress.total} pastes
                    </div>
                  )}
                  {triageProgress && triageProgress.total > 0 && (
                    <div className="w-64 h-1.5 bg-raised rounded-full overflow-hidden mt-3 mx-auto">
                      <div className="h-full bg-accent rounded-full transition-all duration-500"
                        style={{ width: `${Math.round(triageProgress.current / triageProgress.total * 100)}%` }} />
                    </div>
                  )}
                  {triageProgress && ((triageProgress.suggested ?? 0) > 0 || (triageProgress.cached ?? 0) > 0) && (
                    <div className="text-label text-subtle mt-2">
                      {triageProgress.suggested ?? 0} new · {triageProgress.cached ?? 0} cached
                    </div>
                  )}
                  <button onClick={handleCloseTriageModal}
                    className="mt-5 text-meta px-3 py-1.5 rounded-control border border-line text-subtle hover:text-accent hover:border-accent transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
              )}
              {!triageRunning && triageError && (
                <div className="py-8 text-center">
                  <div className="text-body text-accent mb-1">Triage failed</div>
                  <div className="text-meta text-subtle">{triageError}</div>
                  <button onClick={() => setShowTriageModal(false)}
                    className="mt-4 text-meta px-3 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                    Close
                  </button>
                </div>
              )}
              {!triageStarting && !triageRunning && !triageError && triageProgress && (
                <div className="py-8 text-center">
                  <div className="text-body text-ink mb-2">
                    {triageProgress.cancelled ? 'Triage cancelled' : 'Triage complete'}
                  </div>
                  <div className="text-meta text-subtle">
                    {triageProgress.suggested ?? 0} new suggestion{(triageProgress.suggested ?? 0) === 1 ? '' : 's'}
                    {' · '}
                    {triageProgress.cached ?? 0} reused from cache
                  </div>
                  {triageProgress.usage && triageProgress.usage.calls > 0 && (() => {
                    const cost = usageCostLabel(triageProgress.usage)
                    return (
                      <div className="text-label text-subtle mt-2" title={cost.title}>
                        Cost: <span className={cost.partial ? 'text-warning' : 'text-success'}>{cost.text}</span>
                        {' · '}{formatTokens(triageProgress.usage.total_tokens)} tokens
                        {(triageProgress.usage.cached_calls ?? 0) > 0 && (
                          <> · {triageProgress.usage.cached_calls} cached ($0.00)</>
                        )}
                      </div>
                    )
                  })()}
                  {!triageProgress.cancelled
                    && triageProgress.auto_preview
                    && !autoSkipped
                    && (
                      <div className="mx-auto mt-3 max-w-sm rounded-panel border border-accent/25 bg-accent/5 px-3 py-2.5 text-left">
                        {(triageProgress.auto_applied_pastes ?? 0) > 0 ? (
                          <>
                            <div className="text-label text-ink">
                              Applied to {(triageProgress.auto_applied_pastes ?? 0).toLocaleString()} paste
                              {(triageProgress.auto_applied_pastes ?? 0) === 1 ? '' : 's'}
                              {(triageProgress.auto_applied_groups ?? 0) > 0 && (
                                <span className="text-subtle"> · {triageProgress.auto_applied_groups} content group
                                  {(triageProgress.auto_applied_groups ?? 0) === 1 ? '' : 's'}</span>
                              )}
                            </div>
                            <div className="mt-1 text-label text-subtle">
                              Existing decisions, including escalations, were left untouched.
                            </div>
                            <div className="mt-1 text-label text-subtle">
                              Undo individual changes from the Triage Activity tab.
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-label text-ink">Auto-apply suggestions?</div>
                            <div className="mt-2 space-y-1">
                              {AUTO_CATEGORIES.map(category => {
                                const counts = autoPreview[category.id] || { groups: 0, pastes: 0 }
                                return (
                                  <label key={category.id} className="flex items-center gap-2 text-label cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={!!autoCategories[category.id]}
                                      onChange={e => setAutoCategories(prev => ({
                                        ...prev, [category.id]: e.target.checked,
                                      }))}
                                      className="accent-accent"
                                    />
                                    <span style={{ color: category.color }}>{category.label}</span>
                                    <span className="text-subtle">
                                      {counts.groups.toLocaleString()} content group{counts.groups === 1 ? '' : 's'}
                                      {' · '}
                                      {counts.pastes.toLocaleString()} paste{counts.pastes === 1 ? '' : 's'}
                                    </span>
                                  </label>
                                )
                              })}
                            </div>
                            <div className="mt-2 flex items-center gap-2 text-label text-subtle">
                              <span>Min confidence</span>
                              <input
                                type="number"
                                min={0}
                                max={1}
                                step="0.05"
                                value={autoMinConfidence}
                                onChange={e => setAutoMinConfidence(e.target.value)}
                                className="w-16 rounded border border-line bg-bg px-1.5 py-0.5 text-label text-ink outline-none focus:border-accent"
                              />
                            </div>
                            <div className="mt-1 text-label text-subtle">
                              A content group is all pastes with identical content. Applying a group
                              updates every untriaged paste in it. Up to {triageProgress.auto_max_groups ?? 100}
                              {' '}content groups per apply.
                            </div>
                            <div className="mt-1 text-label text-subtle">
                              {autoPreviewLoading
                                ? 'Recounting candidates...'
                                : autoSelectedPreview
                                  ? (
                                    <>
                                      Will apply to {autoSelectedPreview.pastes.toLocaleString()} paste
                                      {autoSelectedPreview.pastes === 1 ? '' : 's'} across{' '}
                                      {autoSelectedPreview.groups.toLocaleString()} identical-content group
                                      {autoSelectedPreview.groups === 1 ? '' : 's'}.
                                      {autoSelectedPreview.conflicts > 0 && (
                                        <> {autoSelectedPreview.conflicts} content group
                                          {autoSelectedPreview.conflicts === 1 ? ' has' : 's have'} mixed
                                          categories and will be skipped.</>
                                      )}
                                    </>
                                  )
                                  : 'Select a category to see eligible candidates.'}
                            </div>
                            {!autoHasCandidates && (
                              <div className="mt-1 text-label text-subtle">
                                No auto-apply candidates for this run.
                              </div>
                            )}
                            {autoPreviewError && (
                              <div className="mt-1 text-label text-accent">{autoPreviewError}</div>
                            )}
                            <div className="mt-2 flex items-center gap-2">
                              <button onClick={handleApplyAuto}
                                disabled={autoApplyBusy || autoPreviewLoading || autoSelected.length === 0 || autoSelectedPastes === 0}
                                className="rounded-control bg-accent px-3 py-1 text-label font-medium text-bg transition-all hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                                {autoApplyBusy ? 'Applying...' : autoPreviewLoading ? 'Checking...' : 'Apply selected'}
                              </button>
                              <button onClick={handleSkipAuto} disabled={autoApplyBusy}
                                className="rounded-control border border-line px-2.5 py-1 text-label text-subtle transition-all hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                                Skip
                              </button>
                            </div>
                          </>
                        )}
                        {autoApplyMsg && <div className="mt-1.5 text-label text-success">{autoApplyMsg}</div>}
                        {autoApplyError && <div className="mt-1.5 text-label text-accent">{autoApplyError}</div>}
                      </div>
                  )}
                  <button onClick={() => setShowTriageModal(false)}
                    className="mt-5 text-meta px-4 py-1.5 rounded-control border border-accent/40 text-accent hover:bg-accent/10 transition-all cursor-pointer">
                    Close
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {confirmTriageCancel && (
        <div onClick={() => setConfirmTriageCancel(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-surface border border-line rounded-modal w-full max-w-sm p-6 text-center">
            <div className="text-body font-medium mb-3" style={{ color: 'var(--color-accent)' }}>Cancel LLM triage?</div>
            <div className="text-meta text-subtle mb-5">
              Suggestions are still generating. Closing will cancel the run; suggestions already created are kept.
            </div>
            <div className="flex items-center gap-3 justify-center">
              <button onClick={handleCancelTriage}
                className="text-body px-5 py-2 rounded-control transition-all cursor-pointer"
                style={{ border: '1px solid var(--color-accent)', color: 'var(--color-accent)', backgroundColor: 'transparent' }}>
                Yes, cancel
              </button>
              <button onClick={() => setConfirmTriageCancel(false)}
                className="text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {showLlmReport && (
        <div onClick={handleCloseLlmReport}
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 overflow-y-hidden p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-bg border border-line rounded-modal w-full max-w-4xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-line">
              <div className="text-body text-ink font-medium">
                {llmReportRunning ? 'Generating LLM Report...' : 'LLM Security Report'}
              </div>
              <div className="flex items-center gap-2.5">
                {llmReportResult && (
                  <button onClick={handleDownloadReport}
                    className="text-meta px-3 py-1.5 rounded-control border border-line text-subtle hover:text-accent hover:border-accent transition-all cursor-pointer">
                    Download Report
                  </button>
                )}
                <button onClick={handleCloseLlmReport}
                  className="text-subtle hover:text-accent text-lg transition-all leading-none cursor-pointer">&times;</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4">
              {llmReportRunning && (
                <div className="py-8 text-center">
                  <div className="inline-block w-8 h-8 rounded-full border-2 border-transparent border-t-accent border-r-accent/60 animate-spin mb-3" />
                  <div className="text-body text-subtle mb-2">
                    {llmReportProgress?.phase === 'aggregating'
                      ? 'Synthesizing final report...'
                      : 'Analyzing pastes with LLM...'}
                  </div>
                  {llmReportProgress && (
                    <div className="text-meta text-subtle">
                      {llmReportProgress.current} / {llmReportProgress.total} pastes analyzed
                    </div>
                  )}
                  {llmReportProgress && llmReportProgress.total > 0 && (
                    <div className="w-64 h-1.5 bg-raised rounded-full overflow-hidden mt-3 mx-auto">
                      <div className="h-full bg-accent rounded-full transition-all duration-500"
                        style={{ width: `${Math.round(llmReportProgress.current / llmReportProgress.total * 100)}%` }} />
                    </div>
                  )}
                </div>
              )}
              {llmReportError && !llmReportRunning && (
                <div className="py-8 text-center">
                  <div className="text-body text-accent mb-1">Report failed</div>
                  <div className="text-meta text-subtle">{llmReportError}</div>
                  <button onClick={handleCloseLlmReport}
                    className="mt-4 text-meta px-3 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                    Close
                  </button>
                </div>
              )}
              {llmReportResult && llmReportUsage && llmReportUsage.calls > 0 && (() => {
                const cost = usageCostLabel(llmReportUsage)
                return (
                  <div className="pt-3 text-label text-subtle" title={cost.title}>
                    Report cost: <span className={cost.partial ? 'text-warning' : 'text-success'}>{cost.text}</span>
                    {' · '}{formatTokens(llmReportUsage.total_tokens)} tokens
                    {(llmReportUsage.unknown_cost_calls ?? 0) > 0 && (
                      <> · {llmReportUsage.unknown_cost_calls} call(s) without cost</>
                    )}
                  </div>
                )
              })()}
              {llmReportResult && (
                <div className="py-4">
                  <div className="text-body leading-relaxed" dangerouslySetInnerHTML={{ __html: renderMarkdown(llmReportResult) }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <ChangePasswordModal
        open={changePasswordOpen}
        onClose={() => setChangePasswordOpen(false)}
        onChanged={() => { /* session cookie was refreshed by the endpoint */ }}
      />
    </div>
  )
}