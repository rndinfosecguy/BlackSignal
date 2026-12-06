import { useState, useCallback, useEffect, useRef } from 'react'
import { sourceColor, renderMarkdown, usageCostLabel, formatUsd, formatTokens } from './lib/utils'
import type { LlmUsageTotals } from './lib/utils'
import { checkSession, logout } from './lib/auth'
import { lockScroll } from './lib/scrollLock'
import SearchBar from './components/SearchBar'
import FilterChips from './components/FilterChips'
import PasteCard from './components/PasteCard'
import PasteDetail from './components/PasteDetail'
import StatsDashboard from './components/StatsDashboard'
import Pagination from './components/Pagination'
import ConfigTab from './components/ConfigTab'
import ReportArchive from './components/ReportArchive'
import TriageActivity from './components/TriageActivity'
import TriageInsights from './components/TriageInsights'
import LoginScreen from './components/LoginScreen'
import MenuButton from './components/MenuButton'
import { usePastes, startTriage, fetchTriageProgress, cancelTriageRun, applyTriageAuto, previewTriageAuto } from './hooks/usePastes'
import type { FilterState, TriageRunProgress } from './hooks/usePastes'

type Overrides = Partial<FilterState>

const AUTO_CATEGORIES = [
  { id: 'false_positive', label: 'False positive', color: '#ffd700' },
  { id: 'reviewed', label: 'Reviewed', color: '#00ff41' },
  { id: 'escalated', label: 'Needs action', color: '#ff004d' },
]

type AuthState = 'checking' | 'authenticated' | 'unauthenticated'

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
}

export default function App() {
  const [authState, setAuthState] = useState<AuthState>('checking')
  const [username, setUsername] = useState('')

  useEffect(() => {
    let cancelled = false
    checkSession().then(s => {
      if (cancelled) return
      setUsername(s.username || '')
      setAuthState(s.authenticated ? 'authenticated' : 'unauthenticated')
    })
    const onExpired = () => setAuthState('unauthenticated')
    window.addEventListener('bs-auth-expired', onExpired)
    return () => {
      cancelled = true
      window.removeEventListener('bs-auth-expired', onExpired)
    }
  }, [])

  if (authState === 'checking') {
    return (
      <div className="min-h-screen bg-[#0d0d0d] flex items-center justify-center">
        <div className="w-8 h-8 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin" />
      </div>
    )
  }

  if (authState === 'unauthenticated') {
    return (
      <LoginScreen
        onLogin={user => {
          setUsername(user)
          setAuthState('authenticated')
        }}
      />
    )
  }

  return (
    <MainApp
      username={username}
      onLogout={async () => {
        await logout()
        setUsername('')
        setAuthState('unauthenticated')
      }}
    />
  )
}

interface MainAppProps {
  username: string
  onLogout: () => void
}

function MainApp({ username, onLogout }: MainAppProps) {
  const {
    pastes, total, page, totalPages, loading, error,
    sources, types, secretTypes, stats, indexStatus, version,
    lastReindexResult, groupedData,
    dashboardSources, dashboardTypes, dashboardSecretTypes, dashboardStats,
    applyFilters, refreshPastes, fetchDashboardData, fetchStats,
    triggerReindex, fetchSources, fetchTypes, fetchSecretTypes,
  } = usePastes()

  const [query, setQuery] = useState('')
  const [activeSources, setActiveSources] = useState<string[]>([])
  const [activeTypes, setActiveTypes] = useState<string[]>([])
  const [activeSecretTypes, setActiveSecretTypes] = useState<string[]>([])
  const [activeTriageStatuses, setActiveTriageStatuses] = useState<string[]>([])
  const [staleOnly, setStaleOnly] = useState(false)
  const [sortBy, setSortBy] = useState('')
  const [hasSecrets, setHasSecrets] = useState(false)
  const [groupBy, setGroupBy] = useState('')
  const [detailId, setDetailId] = useState<string | null>(null)
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')

  // Computed filter state flags (used before the dashboard section)
  const [currentTab, setCurrentTab] = useState('dashboard')
  const [reindexToast, setReindexToast] = useState<string | null>(null)
  const [showLoadingOverlay, setShowLoadingOverlay] = useState(false)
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
    try {
      const res = await fetch('/api/llm/usage?days=7')
      const data = await res.json()
      if (data?.budget) setLlmBudget(data.budget)
    } catch {
      /* budget warning is informational only */
    }
  }

  // Fetch LLM config status for the report button
  useEffect(() => {
    fetch('/api/llm/config')
      .then(r => r.json())
      .then(d => setLlmConfigured(d.configured))
      .catch(() => setLlmConfigured(false))
    refreshLlmBudget()
  }, [])

  // The Dashboard always shows global totals, regardless of paste filters.
  useEffect(() => {
    if (currentTab === 'dashboard' && !indexStatus.running) {
      void fetchDashboardData()
    }
  }, [currentTab, indexStatus.running, fetchDashboardData])

  // Show loading overlay when filters take > 1 second
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    if (loading) {
      timer = setTimeout(() => setShowLoadingOverlay(true), 1000)
    } else {
      setShowLoadingOverlay(false)
    }
    return () => { if (timer) clearTimeout(timer) }
  }, [loading])

  // Prevent background scrolling while an overlay/modal is open.
  useEffect(() => {
    if (!showLoadingOverlay) return
    return lockScroll()
  }, [showLoadingOverlay])

  useEffect(() => {
    if (!showLlmReport) return
    return lockScroll()
  }, [showLlmReport])

  const applyAll = useCallback((overrides: Overrides) => {
    const nextQuery = overrides.q !== undefined ? overrides.q : query
    const nextSources = overrides.sources !== undefined ? overrides.sources : activeSources
    const nextTypes = overrides.types !== undefined ? overrides.types : activeTypes
    const nextSecretTypes = overrides.secretTypes !== undefined ? overrides.secretTypes : activeSecretTypes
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
      triageStatuses: nextTriageStatuses,
      stale: nextStale,
      sort: nextSort,
      hasSecrets: nextHasSecrets,
      groupBy: nextGroupBy,
      dateFrom: nextDateFrom,
      dateTo: nextDateTo,
      page: filterChanged ? 1 : (overrides.page ?? page),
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
  }, [applyFilters, fetchSources, fetchTypes, fetchSecretTypes, query, activeSources, activeTypes, activeSecretTypes, activeTriageStatuses, staleOnly, sortBy, hasSecrets, groupBy, dateFrom, dateTo, page])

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
    activeTriageStatuses.length || staleOnly || hasSecrets || dateFrom || dateTo
  )

  const handleClearAllFilters = useCallback(() => {
    setQuery('')
    setActiveSources([])
    setActiveTypes([])
    setActiveSecretTypes([])
    setActiveTriageStatuses([])
    setStaleOnly(false)
    setHasSecrets(false)
    setDateFrom('')
    setDateTo('')
    applyAll({
      q: '', sources: [], types: [], secretTypes: [],
      triageStatuses: [], stale: false, hasSecrets: false,
      dateFrom: '', dateTo: '',
    })
  }, [applyAll])

  const handleSortChange = useCallback((next: string) => {
    setSortBy(next)
    applyAll({ sort: next })
  }, [applyAll])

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

  const handleLlmReport = async () => {
    if (llmReportRunning) return
    // Re-check config in case the user updated it in the Config tab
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

  const progressPct = indexStatus.total > 0
    ? Math.round((indexStatus.current / indexStatus.total) * 100)
    : 0

  // Dashboard computed values. The Dashboard is intentionally filter-independent.
  const dashStats = dashboardStats
  const dashSources = dashboardSources ?? []
  const dashTypes = dashboardTypes ?? []
  const dashSecretTypes = dashboardSecretTypes ?? []
  const totalDetections = dashSecretTypes.reduce((sum: number, st: any) => sum + (st.count || 0), 0)
  const personalTypes = ['personal_email','ssn','btc_address','eth_address','passport','name_dob']
  const personalSecretCount = dashSecretTypes
    .filter((st: any) => personalTypes.includes(st.type))
    .reduce((sum: number, st: any) => sum + (st.count || 0), 0)
  const technicalSecretCount = dashSecretTypes
    .filter((st: any) => !personalTypes.includes(st.type))
    .reduce((sum: number, st: any) => sum + (st.count || 0), 0)
  const personalSecretTypes = dashSecretTypes.filter((st: any) => personalTypes.includes(st.type))
  const technicalSecretTypes = dashSecretTypes.filter((st: any) => !personalTypes.includes(st.type))
  const topTechnicalType = technicalSecretTypes
    .filter(st => st.count > 0)
    .sort((a: any, b: any) => b.count - a.count)[0]
  const topPersonalType = personalSecretTypes
    .filter(st => st.count > 0)
    .sort((a: any, b: any) => b.count - a.count)[0]

  return (
    <div className="min-h-screen bg-[#0d0d0d]">
      {indexing ? (
        /* Full-screen indexing overlay whenever the indexer is active */
        <div className="min-h-screen flex flex-col items-center justify-center px-6">
          <img src="/bs_logo.png" alt="BlackSignal" className="h-24 mb-8 opacity-60" />
          <div className="w-full max-w-md">
            <div className="flex justify-between text-[13px] text-[#555555] mb-2">
              <span>Indexing pastes...</span>
              <span>
                {indexStatus.current > 0
                  ? `${indexStatus.current.toLocaleString()} / ${indexStatus.total.toLocaleString()} (${progressPct}%)`
                  : indexStatus.total > 0
                    ? `0 / ${indexStatus.total.toLocaleString()} (0%)`
                    : 'Scanning files...'}
              </span>
            </div>
            <div className="w-full h-2 bg-[#1a1a1a] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#ff004d] rounded-full transition-all duration-500 ease-out"
                style={{ width: `${indexStatus.total > 0 ? progressPct : 5}%` }}
              />
            </div>
            <p className="text-[12px] text-[#444444] text-center mt-3">
              Indexing in progress — the UI will appear automatically when ready
            </p>
          </div>
        </div>
      ) : (
        <div className="max-w-5xl mx-auto px-6 py-6">
          <header className="mb-6">
            <div className="flex items-center gap-6">
              <img src="/bs_logo.png" alt="BlackSignal" className="h-16 shrink-0" />
              <StatsDashboard stats={stats} />
            </div>
          </header>

          <div className="flex items-center gap-0 mb-5 border-b border-[#222222]">
            <button onClick={() => { setCurrentTab('dashboard') }}
              className={`text-sm px-4 py-2 ${currentTab === 'dashboard' ? 'text-[#ff004d] border-b-2 border-[#ff004d]' : 'text-[#555555] hover:text-[#777777]'} transition-all cursor-pointer`}>
              Dashboard
            </button>
            <button onClick={() => {
                fetchStats({ q: query, sources: activeSources, types: activeTypes, secretTypes: activeSecretTypes.length > 0 ? activeSecretTypes : undefined, triageStatuses: activeTriageStatuses.length > 0 ? activeTriageStatuses : undefined, stale: staleOnly || undefined, hasSecrets, dateFrom, dateTo })
                fetch('/api/llm/config').then(r => r.json()).then(d => setLlmConfigured(d.configured)).catch(() => {})
                setCurrentTab('pastes')
              }}
              className={`text-sm px-4 py-2 ${currentTab === 'pastes' ? 'text-[#ff004d] border-b-2 border-[#ff004d]' : 'text-[#555555] hover:text-[#777777]'} transition-all cursor-pointer`}>
              Pastes
            </button>
            <button onClick={() => setCurrentTab('reports')}
              className={`text-sm px-4 py-2 ${currentTab === 'reports' ? 'text-[#ff004d] border-b-2 border-[#ff004d]' : 'text-[#555555] hover:text-[#777777]'} transition-all cursor-pointer`}>
              Report Archive
            </button>
            <button onClick={() => setCurrentTab('activity')}
              className={`text-sm px-4 py-2 ${currentTab === 'activity' ? 'text-[#ff004d] border-b-2 border-[#ff004d]' : 'text-[#555555] hover:text-[#777777]'} transition-all cursor-pointer`}>
              Triage Activity
            </button>
            <button onClick={() => setCurrentTab('config')}
              className={`text-sm px-4 py-2 ${currentTab === 'config' ? 'text-[#ff004d] border-b-2 border-[#ff004d]' : 'text-[#555555] hover:text-[#777777]'} transition-all cursor-pointer`}>
              Config
            </button>
          </div>

          {reindexToast && (
            <div className="mb-4 bg-[#131313] border border-[#222222] rounded-lg px-4 py-3 shadow-lg flex items-center gap-3"
              style={{ borderLeft: '3px solid #00e5ff' }}>
              <div className="flex-1 text-xs text-[#888888]">{reindexToast}</div>
              <button onClick={() => setReindexToast(null)} className="text-[#666666] hover:text-[#ff004d] text-sm transition-all leading-none cursor-pointer">&times;</button>
            </div>
          )}

          {currentTab === 'pastes' && (
            <>
            <div className="mb-6 space-y-4">
              <SearchBar value={query} onSearch={handleSearch} loading={loading} />
              <FilterChips
                sources={sources}
                types={types}
                secretTypes={secretTypes}
                activeSources={activeSources}
                activeTypes={activeTypes}
                activeSecretTypes={activeSecretTypes}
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
                onHasSecretsToggle={handleHasSecretsToggle}
                onDateFromChange={(d) => { setDateFrom(d); applyAll({ dateFrom: d }) }}
                onDateToChange={(d) => { setDateTo(d); applyAll({ dateTo: d }) }}
              />
            </div>

            <div className="space-y-3">
              {/* View + action toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#1e1e1e] bg-[#101010] px-3 py-2">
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
                    className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors cursor-pointer ${
                      activeNeedsTriage
                        ? 'border-[#ffd700]/60 bg-[#ffd700]/10 text-[#ffd700]'
                        : 'border-[#242424] bg-[#151515] text-[#7a7a7a] hover:border-[#3a3a3a] hover:text-[#d0d0d0]'
                    }`}>
                    {Icons.bolt}
                    Needs triage
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <MenuButton
                    label="AI"
                    value={llmReportRunning
                      ? 'Report...'
                      : (triageStarting || triageRunning)
                        ? `Triage ${triageProgress?.current ?? 0}/${triageProgress?.total ?? 0}`
                        : undefined}
                    icon={Icons.sparkles}
                    accent="#00e5ff"
                    busy={llmReportRunning || triageStarting || triageRunning}
                    disabled={!llmConfigured}
                    title={!llmConfigured ? 'Add an OpenRouter API key in the Config tab to enable' : 'LLM actions'}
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
                  />
                  <MenuButton
                    label="Export"
                    icon={Icons.download}
                    items={[
                      { key: 'csv', label: 'CSV', description: 'Spreadsheet-friendly export', href: exportHref('csv') },
                      { key: 'json', label: 'JSON', description: 'Full structured export', href: exportHref('json') },
                    ]}
                  />
                </div>
              </div>

              {/* Loading overlay with liquid glass effect */}
              {showLoadingOverlay && (
                <div className="fixed inset-0 z-30 flex items-center justify-center bg-[#0d0d0d]/40"
                  style={{ backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)' }}>
                  <div className="relative flex flex-col items-center gap-4">
                    {/* Spinner */}
                    <div className="w-10 h-10 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin"
                      style={{ animation: 'spin 0.8s linear infinite' }} />
                    <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
                    <div className="text-xs text-[#555555]">Loading...</div>
                  </div>
                </div>
              )}

              {loading && pastes.length === 0 && groupedData === null ? (
                <div className="flex items-center justify-center h-32 text-[#555555]">Loading pastes...</div>
              ) : error ? (
                <div className="flex items-center justify-center h-32"><span className="text-[#ff004d]">Error: {error}</span></div>
              ) : groupedData ? (
                <div className="space-y-4">
                  {groupedData.groups.map(g => (
                    <details key={g.key} className="bg-[#131313] border border-[#222222] rounded-lg p-3">
                      <summary className="text-xs font-medium cursor-pointer flex items-center gap-2"
                        style={{ color: groupBy === 'source' ? sourceColor(g.key) : '#00e5ff' }}>
                        <span>{g.key}</span>
                        <span className="text-[#555555]">({g.total.toLocaleString()})</span>
                      </summary>
                      <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {g.results.map(p => <PasteCard key={`${p.source}:${p.id}`} {...p} onClick={setDetailId} />)}
                      </div>
                      {g.total > g.results.length && (
                        <button onClick={() => {
                          if (groupBy === 'source') { setActiveSources([g.key]); applyAll({ sources: [g.key] }) }
                          else { setActiveTypes([g.key]); applyAll({ types: [g.key] }) }
                        }}
                          className="w-full mt-2 text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#777777] hover:border-[#444444] transition-all cursor-pointer">
                          View all {g.total.toLocaleString()} results
                        </button>
                      )}
                    </details>
                  ))}
                </div>
              ) : pastes.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-[#555555]">No results found</div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {pastes.map(p => <PasteCard key={`${p.source}:${p.id}`} {...p} onClick={setDetailId} />)}
                </div>
              )}
            </div>

            {!groupedData && <Pagination page={page} totalPages={totalPages} total={total} onChange={handlePageChange} />}
            </>
          )}

          {currentTab === 'dashboard' && !dashStats && (
            <div className="flex h-32 items-center justify-center text-[#555555]">
              Loading dashboard...
            </div>
          )}

          {currentTab === 'dashboard' && dashStats && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-5">
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-5 text-center">
                  <div className="text-xs text-[#888888] mb-2">Detection hits</div>
                  <div className="text-2xl font-semibold text-[#ff004d]">{totalDetections.toLocaleString()}</div>
                  <div className="text-[11px] text-[#555555] mt-1">
                    in {dashStats.with_secrets.toLocaleString()} affected pastes
                  </div>
                </div>
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-5 text-center">
                  <div className="text-xs text-[#888888] mb-2">Technical</div>
                  <div className="text-2xl font-semibold text-[#00e5ff]">{technicalSecretCount.toLocaleString()}</div>
                  <div className="text-[11px] text-[#555555] mt-1">
                    {topTechnicalType?.type || '—'}: {topTechnicalType?.count.toLocaleString() || '0'}
                  </div>
                </div>
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-5 text-center">
                  <div className="text-xs text-[#888888] mb-2">Personal</div>
                  <div className="text-2xl font-semibold text-[#ffd700]">{personalSecretCount.toLocaleString()}</div>
                  <div className="text-[11px] text-[#555555] mt-1">
                    {topPersonalType?.type || '—'}: {topPersonalType?.count.toLocaleString() || '0'}
                  </div>
                </div>
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-5 text-center">
                  <div className="text-xs text-[#888888] mb-2">Detection types</div>
                  <div className="text-2xl font-semibold text-[#555555]">{dashSecretTypes.filter((st: any) => st.count > 0).length.toLocaleString()}</div>
                  <div className="text-[11px] text-[#555555] mt-1">
                    different categories
                  </div>
                </div>
              </div>

              <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
                <div className="text-xs text-[#888888] font-medium uppercase tracking-wider mb-3">Triage progress</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {[
                    { id: 'reviewed', label: 'Reviewed', value: dashStats.reviewed_all ?? dashStats.reviewed, color: '#00ff41' },
                    { id: 'false_positive', label: 'False positive', value: dashStats.false_positive_all ?? dashStats.false_positive, color: '#ffd700' },
                    { id: 'escalated', label: 'Needs action', value: dashStats.escalated_all ?? dashStats.escalated, color: '#ff004d' },
                    { id: 'new', label: 'Needs triage', value: dashStats.unreviewed_all ?? dashStats.unreviewed, color: '#888888' },
                  ].map(t => (
                    <button key={t.id}
                      onClick={() => { setActiveTriageStatuses([t.id]); applyAll({ triageStatuses: [t.id] }); setCurrentTab('pastes') }}
                      className="text-left rounded-md border border-[#222222] px-3 py-2 hover:border-[#444444] hover:bg-[#181818] transition-all cursor-pointer">
                      <div className="text-lg font-semibold" style={{ color: t.color }}>{(t.value ?? 0).toLocaleString()}</div>
                      <div className="text-[10px] text-[#666666]">{t.label}</div>
                    </button>
                  ))}
                </div>
                {(() => {
                  const total = dashStats.total_all ?? 0
                  const done = total > 0 ? Math.max(0, total - (dashStats.unreviewed_all ?? 0)) : 0
                  const pct = total > 0 ? Math.round((done / total) * 100) : 0
                  const segments = [
                    { id: 'reviewed', label: 'Reviewed', value: dashStats.reviewed_all ?? dashStats.reviewed ?? 0, color: '#00ff41' },
                    { id: 'false_positive', label: 'False positive', value: dashStats.false_positive_all ?? dashStats.false_positive ?? 0, color: '#ffd700' },
                    { id: 'escalated', label: 'Needs action', value: dashStats.escalated_all ?? dashStats.escalated ?? 0, color: '#ff004d' },
                    { id: 'new', label: 'Needs triage', value: dashStats.unreviewed_all ?? dashStats.unreviewed ?? 0, color: '#888888' },
                  ]
                  const aria = segments
                    .map(s => `${s.label}: ${s.value.toLocaleString()}`)
                    .join(', ')
                  return (
                    <div className="mt-3">
                      <div className="flex items-center justify-between text-[10px] text-[#555555] mb-1">
                        <span>{done.toLocaleString()} of {total.toLocaleString()} triaged</span>
                        <span>{pct}%</span>
                      </div>
                      <div className="flex h-1.5 rounded-full bg-[#222222] overflow-hidden"
                        role="img"
                        aria-label={`Triage progress, ${pct}% triaged. ${aria}`}>
                        {segments.map(s => {
                          const share = total > 0 ? (s.value / total) * 100 : 0
                          if (share <= 0) return null
                          return (
                            <div key={s.id}
                              className="h-full transition-all"
                              style={{ width: `${share}%`, backgroundColor: s.color }}
                              title={`${s.label}: ${s.value.toLocaleString()} (${Math.round(share)}%)`} />
                          )
                        })}
                      </div>
                    </div>
                  )
                })()}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
                  <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">Sources</div>
                  {dashSources.filter(s => s.count > 0).slice(0, 10).map(s => {
                    const pct = dashStats.total_all && dashStats.total_all > 0 ? (s.count / dashStats.total_all * 100) : 0
                    return (
                      <div key={s.source} className="flex items-center gap-2 mb-1.5">
                        <span style={{ backgroundColor: sourceColor(s.source) }} className="w-2 h-2 rounded-full shrink-0" />
                        <span className="text-xs text-[#777777]">{s.source}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-[#222222] overflow-hidden">
                          <div className="h-full bg-[#00e5ff] rounded-full" style={{ width: `${pct}%`, maxWidth: '100%' }} />
                        </div>
                        <span className="text-xs text-[#555555]">{s.count.toLocaleString()}</span>
                      </div>
                    )
                  })}
                </div>

                <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
                  <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">Content Types</div>
                  {dashTypes.filter(t => t.count > 0).slice(0, 10).map(t => {
                    const pct = dashStats.total_all && dashStats.total_all > 0 ? (t.count / dashStats.total_all * 100) : 0
                    return (
                      <div key={t.content_type} className="flex items-center gap-2 mb-1.5">
                        <span className="w-2 h-2 rounded-full bg-[#555555]" />
                        <span className="text-xs text-[#777777]">{t.content_type}</span>
                        <div className="flex-1 h-1.5 rounded-full bg-[#222222] overflow-hidden">
                          <div className="h-full bg-[#00ff41] rounded-full" style={{ width: `${pct}%`, maxWidth: '100%' }} />
                        </div>
                        <span className="text-xs text-[#555555]">{t.count.toLocaleString()}</span>
                      </div>
                    )
                  })}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
                  <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">Technical Detections</div>
                  {(() => {
                    const withCounts = technicalSecretTypes.filter((st: any) => st.count > 0)
                    const td = withCounts.reduce((s: number, st: any) => s + (st.count || 0), 0)
                    return withCounts.length > 0 ? withCounts.slice(0, 15).map((st: any) => {
                      const pct = td > 0 ? st.count / td * 100 : 0
                      return (
                        <div key={st.type} className="flex items-center gap-2 mb-1.5">
                          <span className="w-2 h-2 rounded-full bg-[#00e5ff]" />
                          <span className="text-xs text-[#777777]">{st.type}</span>
                          <div className="flex-1 h-1.5 rounded-full bg-[#222222] overflow-hidden">
                            <div className="h-full bg-[#00e5ff] rounded-full" style={{ width: `${pct}%`, maxWidth: '100%' }} />
                          </div>
                          <span className="text-xs text-[#555555]">{st.count.toLocaleString()}</span>
                        </div>
                      )
                    }) : <div className="text-xs text-[#555555]">No technical detections</div>
                  })()}
                </div>
                <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
                  <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">Personal Detections</div>
                  {(() => {
                    const withCounts = personalSecretTypes.filter((st: any) => st.count > 0)
                    const pd = withCounts.reduce((s: number, st: any) => s + (st.count || 0), 0)
                    return withCounts.length > 0 ? withCounts.slice(0, 15).map((st: any) => {
                      const pct = pd > 0 ? st.count / pd * 100 : 0
                      return (
                        <div key={st.type} className="flex items-center gap-2 mb-1.5">
                          <span className="w-2 h-2 rounded-full bg-[#ffd700]" />
                          <span className="text-xs text-[#777777]">{st.type}</span>
                          <div className="flex-1 h-1.5 rounded-full bg-[#222222] overflow-hidden">
                            <div className="h-full bg-[#ffd700] rounded-full" style={{ width: `${pct}%`, maxWidth: '100%' }} />
                          </div>
                          <span className="text-xs text-[#555555]">{st.count.toLocaleString()}</span>
                        </div>
                      )
                    }) : <div className="text-xs text-[#555555]">No personal data detected</div>
                  })()}
                </div>
              </div>

              <TriageInsights
                onSelectSource={source => {
                  setActiveSources([source])
                  applyAll({ sources: [source] })
                  setCurrentTab('pastes')
                }}
                onSelectType={type => {
                  setActiveSecretTypes([type])
                  applyAll({ secretTypes: [type] })
                  setCurrentTab('pastes')
                }}
              />
            </div>
          )}

          {currentTab === 'reports' && <ReportArchive />}
          {currentTab === 'activity' && <TriageActivity onOpenPaste={setDetailId} />}
          {currentTab === 'config' && <ConfigTab onReindex={triggerReindex} />}
          <footer className="mt-10 pt-5 border-t border-[#1a1a1a] flex items-center justify-between gap-4">
            <div className="flex items-center gap-4 text-[12px] text-[#444444]">
              <span>BlackSignal &middot; Paste Intelligence System</span>
              <span className="text-[#555555]">|</span>
              <span className="text-[#555555]">FOR RESEARCH ONLY</span>
              {version && <><span className="text-[#555555]">|</span><span>{version}</span></>}
            </div>
            <div className="flex items-center gap-3 text-[12px]">
              {username && <span className="text-[#555555]">{username}</span>}
              <button onClick={onLogout}
                className="text-[#555555] hover:text-[#ff004d] transition-all cursor-pointer">
                Sign out
              </button>
            </div>
          </footer>
        </div>
      )}

      {detailId && <PasteDetail id={detailId} onClose={() => setDetailId(null)} onTriageSaved={() => applyAll({})} onOpenPaste={setDetailId} />}

      {confirmTriage && (
        <div onClick={() => setConfirmTriage(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#131313] border border-[#222222] rounded-xl w-full max-w-sm p-6 text-center">
            <div className="text-sm font-medium mb-3" style={{ color: '#ff004d' }}>Run LLM triage?</div>
            <div className="text-xs text-[#555555] mb-5 leading-relaxed">
              The LLM will suggest a triage decision for up to{' '}
              {Math.min(stats?.total ?? 100, 100).toLocaleString()} pastes matching the current filters.
              Suggestions are not applied automatically. This uses OpenRouter credits.
            </div>
            {llmBudget?.warn && (
              <div className="text-[11px] text-[#ffd700] mb-4 leading-relaxed">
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
                className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                Cancel
              </button>
              <button onClick={handleStartTriage}
                className="text-xs px-4 py-1.5 rounded-md border border-[#ff004d] text-[#ff004d] hover:bg-[#ff004d]/10 transition-all cursor-pointer">
                Start
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LLM Report cancel confirmation */}
      {confirmLlmCancel && (
        <div onClick={() => setConfirmLlmCancel(false)}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#131313] border border-[#222222] rounded-xl w-full max-w-sm p-6 text-center">
            <div className="text-sm font-medium mb-3" style={{ color: '#ff004d' }}>Cancel report generation?</div>
            <div className="text-xs text-[#555555] mb-5">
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
                className="text-sm px-5 py-2 rounded-md transition-all cursor-pointer"
                style={{ border: '1px solid #ff004d', color: '#ff004d', backgroundColor: 'transparent' }}>
                Yes, cancel
              </button>
              <button onClick={() => setConfirmLlmCancel(false)}
                className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* LLM Report modal */}
      {showTriageModal && (
        <div onClick={handleCloseTriageModal}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm overflow-y-hidden p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#0d0d0d] border border-[#222222] rounded-xl w-full max-w-lg max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-[#222222]">
              <div className="text-sm text-[#e8e8e8] font-medium">
                {(triageStarting || triageRunning) ? 'Generating triage suggestions...' : 'LLM Triage'}
              </div>
              <button onClick={handleCloseTriageModal}
                className="text-[#666666] hover:text-[#ff004d] text-lg transition-all leading-none cursor-pointer">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4">
              {(triageStarting || triageRunning) && (
                <div className="py-8 text-center">
                  <div className="inline-block w-8 h-8 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin mb-3" />
                  <div className="text-sm text-[#555555] mb-2">
                    {triageStarting || triageProgress?.phase !== 'analyzing'
                      ? 'Preparing triage run...'
                      : 'Analyzing pastes with LLM...'}
                  </div>
                  {triageProgress && (
                    <div className="text-xs text-[#444444]">
                      {triageProgress.current} / {triageProgress.total} pastes
                    </div>
                  )}
                  {triageProgress && triageProgress.total > 0 && (
                    <div className="w-64 h-1.5 bg-[#1a1a1a] rounded-full overflow-hidden mt-3 mx-auto">
                      <div className="h-full bg-[#ff004d] rounded-full transition-all duration-500"
                        style={{ width: `${Math.round(triageProgress.current / triageProgress.total * 100)}%` }} />
                    </div>
                  )}
                  {triageProgress && ((triageProgress.suggested ?? 0) > 0 || (triageProgress.cached ?? 0) > 0) && (
                    <div className="text-[11px] text-[#555555] mt-2">
                      {triageProgress.suggested ?? 0} new · {triageProgress.cached ?? 0} cached
                    </div>
                  )}
                  <button onClick={handleCloseTriageModal}
                    className="mt-5 text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#ff004d] hover:border-[#ff004d] transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
              )}
              {!triageRunning && triageError && (
                <div className="py-8 text-center">
                  <div className="text-sm text-[#ff004d] mb-1">Triage failed</div>
                  <div className="text-xs text-[#555555]">{triageError}</div>
                  <button onClick={() => setShowTriageModal(false)}
                    className="mt-4 text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                    Close
                  </button>
                </div>
              )}
              {!triageStarting && !triageRunning && !triageError && triageProgress && (
                <div className="py-8 text-center">
                  <div className="text-sm text-[#e8e8e8] mb-2">
                    {triageProgress.cancelled ? 'Triage cancelled' : 'Triage complete'}
                  </div>
                  <div className="text-xs text-[#555555]">
                    {triageProgress.suggested ?? 0} new suggestion{(triageProgress.suggested ?? 0) === 1 ? '' : 's'}
                    {' · '}
                    {triageProgress.cached ?? 0} reused from cache
                  </div>
                  {triageProgress.usage && triageProgress.usage.calls > 0 && (() => {
                    const cost = usageCostLabel(triageProgress.usage)
                    return (
                      <div className="text-[11px] text-[#666666] mt-2" title={cost.title}>
                        Cost: <span className={cost.partial ? 'text-[#ffd700]' : 'text-[#00ff41]'}>{cost.text}</span>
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
                      <div className="mx-auto mt-3 max-w-sm rounded-lg border border-[#ff004d]/25 bg-[#ff004d]/5 px-3 py-2.5 text-left">
                        {(triageProgress.auto_applied_pastes ?? 0) > 0 ? (
                          <>
                            <div className="text-[11px] text-[#e8e8e8]">
                              Applied to {(triageProgress.auto_applied_pastes ?? 0).toLocaleString()} paste
                              {(triageProgress.auto_applied_pastes ?? 0) === 1 ? '' : 's'}
                              {(triageProgress.auto_applied_groups ?? 0) > 0 && (
                                <span className="text-[#666666]"> · {triageProgress.auto_applied_groups} content group
                                  {(triageProgress.auto_applied_groups ?? 0) === 1 ? '' : 's'}</span>
                              )}
                            </div>
                            <div className="mt-1 text-[10px] text-[#777777]">
                              Existing decisions, including escalations, were left untouched.
                            </div>
                            <div className="mt-1 text-[10px] text-[#777777]">
                              Undo individual changes from the Triage Activity tab.
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="text-[11px] text-[#e8e8e8]">Auto-apply suggestions?</div>
                            <div className="mt-2 space-y-1">
                              {AUTO_CATEGORIES.map(category => {
                                const counts = autoPreview[category.id] || { groups: 0, pastes: 0 }
                                return (
                                  <label key={category.id} className="flex items-center gap-2 text-[11px] cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={!!autoCategories[category.id]}
                                      onChange={e => setAutoCategories(prev => ({
                                        ...prev, [category.id]: e.target.checked,
                                      }))}
                                      className="accent-[#ff004d]"
                                    />
                                    <span style={{ color: category.color }}>{category.label}</span>
                                    <span className="text-[#666666]">
                                      {counts.groups.toLocaleString()} content group{counts.groups === 1 ? '' : 's'}
                                      {' · '}
                                      {counts.pastes.toLocaleString()} paste{counts.pastes === 1 ? '' : 's'}
                                    </span>
                                  </label>
                                )
                              })}
                            </div>
                            <div className="mt-2 flex items-center gap-2 text-[10px] text-[#777777]">
                              <span>Min confidence</span>
                              <input
                                type="number"
                                min={0}
                                max={1}
                                step="0.05"
                                value={autoMinConfidence}
                                onChange={e => setAutoMinConfidence(e.target.value)}
                                className="w-16 rounded border border-[#222222] bg-[#0d0d0d] px-1.5 py-0.5 text-[10px] text-[#e8e8e8] outline-none focus:border-[#ff004d]"
                              />
                            </div>
                            <div className="mt-1 text-[10px] text-[#777777]">
                              A content group is all pastes with identical content. Applying a group
                              updates every untriaged paste in it. Up to {triageProgress.auto_max_groups ?? 100}
                              {' '}content groups per apply.
                            </div>
                            <div className="mt-1 text-[10px] text-[#777777]">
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
                              <div className="mt-1 text-[10px] text-[#777777]">
                                No auto-apply candidates for this run.
                              </div>
                            )}
                            {autoPreviewError && (
                              <div className="mt-1 text-[10px] text-[#ff004d]">{autoPreviewError}</div>
                            )}
                            <div className="mt-2 flex items-center gap-2">
                              <button onClick={handleApplyAuto}
                                disabled={autoApplyBusy || autoPreviewLoading || autoSelected.length === 0 || autoSelectedPastes === 0}
                                className="rounded-md bg-[#ff004d] px-3 py-1 text-[10px] font-medium text-[#0d0d0d] transition-all hover:bg-[#ff1a5e] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                                {autoApplyBusy ? 'Applying...' : autoPreviewLoading ? 'Checking...' : 'Apply selected'}
                              </button>
                              <button onClick={handleSkipAuto} disabled={autoApplyBusy}
                                className="rounded-md border border-[#222222] px-2.5 py-1 text-[10px] text-[#666666] transition-all hover:text-[#bbbbbb] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                                Skip
                              </button>
                            </div>
                          </>
                        )}
                        {autoApplyMsg && <div className="mt-1.5 text-[10px] text-[#00ff41]">{autoApplyMsg}</div>}
                        {autoApplyError && <div className="mt-1.5 text-[10px] text-[#ff004d]">{autoApplyError}</div>}
                      </div>
                  )}
                  <button onClick={() => setShowTriageModal(false)}
                    className="mt-5 text-xs px-4 py-1.5 rounded-md border border-[#ff004d]/40 text-[#ff004d] hover:bg-[#ff004d]/10 transition-all cursor-pointer">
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
          className="fixed inset-0 z-[60] flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#131313] border border-[#222222] rounded-xl w-full max-w-sm p-6 text-center">
            <div className="text-sm font-medium mb-3" style={{ color: '#ff004d' }}>Cancel LLM triage?</div>
            <div className="text-xs text-[#555555] mb-5">
              Suggestions are still generating. Closing will cancel the run; suggestions already created are kept.
            </div>
            <div className="flex items-center gap-3 justify-center">
              <button onClick={handleCancelTriage}
                className="text-sm px-5 py-2 rounded-md transition-all cursor-pointer"
                style={{ border: '1px solid #ff004d', color: '#ff004d', backgroundColor: 'transparent' }}>
                Yes, cancel
              </button>
              <button onClick={() => setConfirmTriageCancel(false)}
                className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {showLlmReport && (
        <div onClick={handleCloseLlmReport}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm overflow-y-hidden p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#0d0d0d] border border-[#222222] rounded-xl w-full max-w-4xl max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-[#222222]">
              <div className="text-sm text-[#e8e8e8] font-medium">
                {llmReportRunning ? 'Generating LLM Report...' : 'LLM Security Report'}
              </div>
              <div className="flex items-center gap-2.5">
                {llmReportResult && (
                  <button onClick={handleDownloadReport}
                    className="text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#666666] hover:text-[#ff004d] hover:border-[#ff004d] transition-all cursor-pointer">
                    Download Report
                  </button>
                )}
                <button onClick={handleCloseLlmReport}
                  className="text-[#666666] hover:text-[#ff004d] text-lg transition-all leading-none cursor-pointer">&times;</button>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-4 pb-4">
              {llmReportRunning && (
                <div className="py-8 text-center">
                  <div className="inline-block w-8 h-8 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin mb-3" />
                  <div className="text-sm text-[#555555] mb-2">
                    {llmReportProgress?.phase === 'aggregating'
                      ? 'Synthesizing final report...'
                      : 'Analyzing pastes with LLM...'}
                  </div>
                  {llmReportProgress && (
                    <div className="text-xs text-[#444444]">
                      {llmReportProgress.current} / {llmReportProgress.total} pastes analyzed
                    </div>
                  )}
                  {llmReportProgress && llmReportProgress.total > 0 && (
                    <div className="w-64 h-1.5 bg-[#1a1a1a] rounded-full overflow-hidden mt-3 mx-auto">
                      <div className="h-full bg-[#ff004d] rounded-full transition-all duration-500"
                        style={{ width: `${Math.round(llmReportProgress.current / llmReportProgress.total * 100)}%` }} />
                    </div>
                  )}
                </div>
              )}
              {llmReportError && !llmReportRunning && (
                <div className="py-8 text-center">
                  <div className="text-sm text-[#ff004d] mb-1">Report failed</div>
                  <div className="text-xs text-[#555555]">{llmReportError}</div>
                  <button onClick={handleCloseLlmReport}
                    className="mt-4 text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                    Close
                  </button>
                </div>
              )}
              {llmReportResult && llmReportUsage && llmReportUsage.calls > 0 && (() => {
                const cost = usageCostLabel(llmReportUsage)
                return (
                  <div className="pt-3 text-[11px] text-[#666666]" title={cost.title}>
                    Report cost: <span className={cost.partial ? 'text-[#ffd700]' : 'text-[#00ff41]'}>{cost.text}</span>
                    {' · '}{formatTokens(llmReportUsage.total_tokens)} tokens
                    {(llmReportUsage.unknown_cost_calls ?? 0) > 0 && (
                      <> · {llmReportUsage.unknown_cost_calls} call(s) without cost</>
                    )}
                  </div>
                )
              })()}
              {llmReportResult && (
                <div className="py-4">
                  <div className="text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: renderMarkdown(llmReportResult) }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}