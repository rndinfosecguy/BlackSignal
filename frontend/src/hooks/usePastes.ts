import { useState, useEffect, useCallback, useRef } from 'react'
import type { LlmUsageTotals } from '../lib/utils'

const API_BASE = '/api'

export interface FilterState {
  q?: string
  sources?: string[]
  types?: string[]
  secretTypes?: string[]
  indicators?: { type: string; value: string }[]
  triageStatuses?: string[]
  stale?: boolean
  sort?: string
  hasSecrets?: boolean
  page?: number
  groupBy?: string
  dateFrom?: string
  dateTo?: string
}

interface SecretTypeCount { type: string; count: number }
interface SourceCount { source: string; count: number }
interface TypeCount { content_type: string; count: number }
interface Stats {
  total: number; with_secrets: number; with_passwords: number; sources: number
  unreviewed?: number; reviewed?: number; false_positive?: number; escalated?: number
  unreviewed_all?: number; reviewed_all?: number; false_positive_all?: number; escalated_all?: number
  total_all?: number
}
export interface PasteResult {
  id: string; filename: string; source: string; content_type: string; size: number
  has_passwords: boolean; has_secrets: boolean
  secret_types: string[]
  secrets_detail: { type: string; line: number; match: string }[] | null
  first_seen: string; snippet: string; snippet_terms?: string[]
  triage_status?: string
  triage_note?: string
  triage_reviewer?: string
  triage_updated_at?: string | null
  triage_auto?: number
  triage_source?: string
  triage_suggestion?: string
  triage_suggestion_confidence?: number
  triage_suggestion_reason?: string
  duplicate_count?: number
  modified_at?: string | null
}
interface SearchResult { total: number; page: number; per_page: number; total_pages: number; results: PasteResult[] }
interface GroupedResult {
  total: number
  matched_total?: number
  group_by: string
  groups: { key: string; total: number; results: PasteResult[] }[]
}

interface IndexStatus {
  running: boolean
  current: number
  total: number
  phase: string
}

const defaultIndexStatus: IndexStatus = { running: false, current: 0, total: 0, phase: '' }

function queryString(state: FilterState): string {
  const qp = new URLSearchParams()
  if (state.q) qp.set('q', state.q)
  if (state.sources) state.sources.forEach(s => qp.append('source', s))
  if (state.types) state.types.forEach(t => qp.append('content_type', t))
  if (state.secretTypes) state.secretTypes.forEach(st => qp.append('secret_type', st))
  if (state.indicators) state.indicators.forEach(ind => {
    qp.append('indicator_type', ind.type)
    qp.append('indicator_value', ind.value)
  })
  if (state.triageStatuses) state.triageStatuses.forEach(ts => qp.append('triage_status', ts))
  if (state.stale) qp.set('stale', 'true')
  if (state.sort) qp.set('sort', state.sort)
  if (state.hasSecrets) qp.set('has_secrets', 'true')
  if (state.groupBy) qp.set('group_by', state.groupBy)
  if (state.dateFrom) qp.set('date_from', state.dateFrom)
  if (state.dateTo) qp.set('date_to', state.dateTo)
  return qp.toString()
}

async function fetchJson<T>(path: string, timeoutMs = 20000): Promise<T | null> {
  // A request that never settles would stall the index-status polling loop and
  // leave the UI waiting forever. Abort it and let the caller retry.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const r = await fetch(path, { signal: controller.signal })
    if (!r.ok) return null
    return await r.json() as T
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

async function readJsonResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    const detail = data && typeof data === 'object'
      ? (data as { detail?: unknown }).detail
      : undefined
    throw new Error(
      typeof detail === 'string' && detail ? detail : `HTTP ${res.status}`,
    )
  }
  return await res.json() as T
}

export function usePastes(initialFilters: FilterState = {}) {
  const [pastes, setPastes] = useState<PasteResult[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(initialFilters.page || 1)
  const [totalPages, setTotalPages] = useState(1)
  const [loading, setLoading] = useState(false)
  const [sources, setSources] = useState<SourceCount[]>([])
  const [types, setTypes] = useState<TypeCount[]>([])
  const [secretTypes, setSecretTypes] = useState<SecretTypeCount[]>([])
  const [dashboardSources, setDashboardSources] = useState<SourceCount[] | null>(null)
  const [dashboardTypes, setDashboardTypes] = useState<TypeCount[] | null>(null)
  const [dashboardSecretTypes, setDashboardSecretTypes] = useState<SecretTypeCount[] | null>(null)
  const [dashboardStats, setDashboardStats] = useState<Stats | null>(null)
  const [version, setVersion] = useState('')
  const [lastReindexResult, setLastReindexResult] = useState<{indexed: number; deleted: number; total: number; skipped: number} | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [indexStatus, setIndexStatus] = useState<IndexStatus>(defaultIndexStatus)
  const [groupedData, setGroupedData] = useState<GroupedResult | null>(null)

  const pastesReqId = useRef(0)
  const sourcesReqId = useRef(0)
  const typesReqId = useRef(0)
  const secretTypesReqId = useRef(0)
  const runningRef = useRef(false)
  const reindexTriggeredRef = useRef(false)
  // Last applied filter state, so background refreshes (e.g. after an index
  // run) keep the active filters instead of silently resetting the counters.
  const lastFilterRef = useRef<FilterState>({ page: 1, ...initialFilters })

  const fetchPastes = useCallback(async (state: FilterState) => {
    const reqId = ++pastesReqId.current
    setLoading(true)
    setError(null)
    setGroupedData(null)  // clear any stale grouped data
    const qs = queryString(state)
    const url = `${API_BASE}/pastes?${qs}${qs ? '&' : ''}page=${state.page || 1}&per_page=50`
    try {
      const res = await fetch(url)
      const data = await readJsonResponse<SearchResult>(res)
      if (pastesReqId.current !== reqId) return
      setPastes(data.results)
      setTotal(data.total)
      setPage(data.page)
      setTotalPages(data.total_pages)
    } catch (e: unknown) {
      if (pastesReqId.current !== reqId) return
      setError(e instanceof Error ? e.message : 'Failed to fetch pastes')
    } finally {
      if (pastesReqId.current === reqId) setLoading(false)
    }
  }, [])

  const fetchDashboardData = useCallback(async () => {
    const [s, t, st, statsData] = await Promise.all([
      fetchJson<SourceCount[]>(`${API_BASE}/sources`),
      fetchJson<TypeCount[]>(`${API_BASE}/types`),
      fetchJson<SecretTypeCount[]>(`${API_BASE}/secret-types`),
      fetchJson<Stats>(`${API_BASE}/stats`),
    ])
    if (s) setDashboardSources(s)
    if (t) setDashboardTypes(t)
    if (st) setDashboardSecretTypes(st)
    if (statsData) setDashboardStats(statsData)
  }, [])

  const fetchGroupedPastes = useCallback(async (state: FilterState) => {
    const reqId = ++pastesReqId.current
    setLoading(true)
    setError(null)
    setGroupedData(null)
    const qs = queryString(state)
    const url = `${API_BASE}/pastes?${qs}`
    try {
      const res = await fetch(url)
      const data = await readJsonResponse<GroupedResult>(res)
      if (pastesReqId.current !== reqId) return
      setGroupedData(data)
      setTotal(data.total)
    } catch (e: unknown) {
      if (pastesReqId.current !== reqId) return
      setError(e instanceof Error ? e.message : 'Failed to fetch pastes')
    } finally {
      if (pastesReqId.current === reqId) setLoading(false)
    }
  }, [])

  const applyFilters = useCallback((state: FilterState) => {
    if (runningRef.current) return
    lastFilterRef.current = state
    if (state.groupBy) {
      fetchGroupedPastes(state)
    } else {
      fetchPastes(state)
    }
  }, [fetchPastes, fetchGroupedPastes])

  // Refresh the current view even if the index-status poll has not caught up.
  // Used after triage/auto-apply so suggestion badges disappear immediately.
  const refreshPastes = useCallback(() => {
    const state = lastFilterRef.current
    if (state.groupBy) {
      fetchGroupedPastes(state)
    } else {
      fetchPastes(state)
    }
  }, [fetchPastes, fetchGroupedPastes])

  const fetchSources = useCallback(async (typeFilter?: string[]) => {
    const reqId = ++sourcesReqId.current
    const qs = typeFilter && typeFilter.length > 0 ? `?content_type=${encodeURIComponent(typeFilter[0])}` : ''
    const data = await fetchJson<SourceCount[]>(`${API_BASE}/sources${qs}`)
    if (data && sourcesReqId.current === reqId) setSources(data)
  }, [])

  const fetchTypes = useCallback(async (sourceFilter?: string[]) => {
    const reqId = ++typesReqId.current
    const qs = sourceFilter && sourceFilter.length > 0 ? `?source=${encodeURIComponent(sourceFilter[0])}` : ''
    const data = await fetchJson<TypeCount[]>(`${API_BASE}/types${qs}`)
    if (data && typesReqId.current === reqId) setTypes(data)
  }, [])

  const fetchSecretTypes = useCallback(async (sourceFilter?: string[], typeFilter?: string[]) => {
    const reqId = ++secretTypesReqId.current
    const params: string[] = []
    if (sourceFilter && sourceFilter.length > 0) params.push(`source=${encodeURIComponent(sourceFilter[0])}`)
    if (typeFilter && typeFilter.length > 0) params.push(`content_type=${encodeURIComponent(typeFilter[0])}`)
    const qs = params.length > 0 ? `?${params.join('&')}` : ''
    const data = await fetchJson<SecretTypeCount[]>(`${API_BASE}/secret-types${qs}`)
    if (data && secretTypesReqId.current === reqId) setSecretTypes(data)
  }, [])

  // Poll index status adaptively: every 3s while indexing or before the first
  // successful load (so a restart shows the overlay promptly), then every 60s
  // once idle. A fixed 60s interval meant one failed poll after a restart
  // delayed the loading screen by a full minute.
  useEffect(() => {
    let cancelled = false
    let timeout: ReturnType<typeof setTimeout>
    let dataLoaded = false
    let wasRunning = false

    const poll = async () => {
      const data = await fetchJson<IndexStatus>(`${API_BASE}/index-status`)
      if (!cancelled && data) {
        // If a manual reindex was triggered since the last poll, force wasRunning
        // to true so we detect completion even if the poll missed the running window.
        if (reindexTriggeredRef.current) {
          reindexTriggeredRef.current = false
          wasRunning = true
        }
        const justFinished = wasRunning && !data.running
        wasRunning = data.running
        setIndexStatus(data)
        runningRef.current = data.running
        // Fetch initial data only once the indexer is idle
        if (!data.running && !dataLoaded) {
          dataLoaded = true
          const current = lastFilterRef.current
          const [v] = await Promise.all([
            fetchJson<{ version: string }>(`${API_BASE}/version`),
            fetchSources(current.types),
            fetchTypes(current.sources),
            fetchSecretTypes(current.sources, current.types),
          ])
          if (!cancelled) {
            if (v) setVersion(v.version)
            if (current.groupBy) {
              fetchGroupedPastes(current)
            } else {
              fetchPastes({ ...current, page: current.page || 1 })
            }
          }
        }
        // Index just completed - refresh data and show result
        if (justFinished && dataLoaded) {
          const current = lastFilterRef.current
          if (current.groupBy) {
            fetchGroupedPastes(current)
          } else {
            fetchPastes({ ...current, page: 1 })
          }
          Promise.all([
            fetchSources(current.types),
            fetchTypes(current.sources),
            fetchSecretTypes(current.sources, current.types),
            fetchJson<{ version: string }>(`${API_BASE}/version`),
            fetchJson<{indexed:number;deleted:number;total:number;skipped:number}>(`${API_BASE}/last-reindex`),
          ]).then(([, , , v, last]) => {
            if (!cancelled) {
              if (v) setVersion(v.version)
              if (last) setLastReindexResult(last)
            }
          })
        }
      }
      if (!cancelled) {
        // Fast retry while indexing, before the first load, or when the request
        // failed (data is null) - e.g. the backend was still starting up.
        const fast = !dataLoaded || !data || data.running || wasRunning
        timeout = setTimeout(poll, fast ? 3000 : 60000)
      }
    }

    poll()

    return () => {
      cancelled = true
      if (timeout) clearTimeout(timeout)
    }
  }, [fetchPastes, fetchGroupedPastes, fetchSources, fetchTypes, fetchSecretTypes])

  const triggerReindex = useCallback(async (mode: string = 'standard') => {
    reindexTriggeredRef.current = true
    setIndexStatus({ running: true, current: 0, total: 0, phase: 'indexing' })
    runningRef.current = true
    fetch(`${API_BASE}/reindex?mode=${mode}`, { method: 'POST' }).catch(() => {})
    // Immediate status poll so the overlay shows real progress right away
    const status = await fetchJson<IndexStatus>(`${API_BASE}/index-status`)
    if (status && status.running) {
      setIndexStatus(status)
      runningRef.current = true
    }
  }, [])

  return {
    pastes, total, page, totalPages, loading, error,
    sources, types, secretTypes, indexStatus, version,
    lastReindexResult, groupedData,
    dashboardSources, dashboardTypes, dashboardSecretTypes, dashboardStats,
    applyFilters, refreshPastes, fetchDashboardData,
    triggerReindex, fetchSources, fetchTypes, fetchSecretTypes,
  }
}

export async function fetchPasteDetail<T = PasteResult>(
  id: string,
  query = '',
): Promise<T | null> {
  const qs = query.trim() ? `?q=${encodeURIComponent(query)}` : ''
  return fetchJson<T>(`${API_BASE}/pastes/${encodeURIComponent(id)}${qs}`)
}

export interface RelatedPaste {
  id: string
  filename: string
  source: string
  first_seen: string
}

export interface RelatedResult {
  total: number
  page: number
  per_page: number
  total_pages: number
  results: RelatedPaste[]
}

export async function fetchRelatedPastes(
  id: string,
  page = 1,
  perPage = 50,
): Promise<RelatedResult | null> {
  return fetchJson<RelatedResult>(
    `${API_BASE}/pastes/${encodeURIComponent(id)}/related?page=${page}&per_page=${perPage}`,
  )
}

export async function fetchIndicatorPastes(
  indicatorType: string,
  value: string,
  page = 1,
  perPage = 50,
): Promise<RelatedResult | null> {
  const qp = new URLSearchParams({
    type: indicatorType,
    value,
    page: String(page),
    per_page: String(perPage),
  })
  return fetchJson<RelatedResult>(`${API_BASE}/indicators/pastes?${qp.toString()}`)
}

export async function fetchIndicatorStatus(): Promise<{ ready: boolean } | null> {
  return fetchJson<{ ready: boolean }>(`${API_BASE}/indicators/status`)
}

export interface TriageState {
  triage_status: string
  triage_note: string
  triage_reviewer: string
  triage_updated_at: string | null
}

export async function updateTriage(
  id: string,
  payload: { status?: string; note?: string },
): Promise<TriageState> {
  const res = await fetch(`${API_BASE}/pastes/${encodeURIComponent(id)}/triage`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data as TriageState
}

export async function triageSelected(
  ids: string[],
  status: string,
): Promise<{ updated: number; processed: number; batch_id: string }> {
  const res = await fetch(`${API_BASE}/triage/selected`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids, status }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data as { updated: number; processed: number; batch_id: string }
}

export async function applyTriageToIdentical(
  id: string,
  payload: { status: string; note?: string },
): Promise<{ updated: number; batch_id?: string }> {
  const res = await fetch(`${API_BASE}/pastes/${encodeURIComponent(id)}/triage/identical`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data as { updated: number; batch_id?: string }
}

export interface TriageEvent {
  id: number
  paste_id: string
  paste_source: string
  paste_filename: string
  paste_label: string
  content_hash: string
  batch_id: string
  source: string
  old_status: string | null
  new_status: string | null
  old_note: string | null
  new_note: string | null
  old_reviewer: string | null
  new_reviewer: string | null
  old_updated_at: string | null
  new_updated_at: string | null
  old_auto: boolean
  new_auto: boolean
  old_source: string
  new_source: string
  actor: string
  created_at: string
  undone: boolean
  historical: boolean
  undoable: boolean
  content_changed: boolean
  event_count?: number
  first_at?: string
  last_at?: string
  paste_count?: number
  actor_count?: number
  old_status_count?: number
  new_status_count?: number
  active_event_count?: number
}

export async function fetchTriageHistory(id: string, limit = 100): Promise<TriageEvent[]> {
  const res = await fetch(
    `${API_BASE}/pastes/${encodeURIComponent(id)}/triage/history?limit=${limit}`,
  )
  const data = await readJsonResponse<{ events?: TriageEvent[] }>(res)
  return data.events || []
}

export interface TriageBatchEventsPage {
  events: TriageEvent[]
  next_before_id: number | null
}

export async function fetchTriageBatchEvents(
  batchId: string,
  limit = 100,
  beforeId?: number | null,
): Promise<TriageBatchEventsPage> {
  const qp = new URLSearchParams({ limit: String(limit) })
  if (beforeId !== undefined && beforeId !== null) {
    qp.set('before_id', String(beforeId))
  }
  const res = await fetch(
    `${API_BASE}/triage/batches/${encodeURIComponent(batchId)}/events?${qp.toString()}`,
  )
  const data = await readJsonResponse<{
    events?: TriageEvent[]
    next_before_id?: number | null
  }>(res)
  return {
    events: data.events || [],
    next_before_id: typeof data.next_before_id === 'number'
      ? data.next_before_id
      : null,
  }
}

export interface TriageActivityPage {
  events: TriageEvent[]
  total: number | null
  next_before_id: number | null
  snapshot_id: number | null
}

export async function fetchTriageActivity(
  limit = 100,
  source?: string,
  groupBy: 'run' | 'paste' | 'event' = 'paste',
  sinceDays = 90,
  beforeId?: number | null,
  snapshotId?: number | null,
): Promise<TriageActivityPage> {
  const qp = new URLSearchParams({
    limit: String(limit),
    group_by: groupBy,
    since_days: String(sinceDays),
  })
  if (source) qp.set('source', source)
  if (beforeId !== undefined && beforeId !== null) {
    qp.set('before_id', String(beforeId))
  }
  if (snapshotId !== undefined && snapshotId !== null) {
    qp.set('snapshot_id', String(snapshotId))
  }
  const res = await fetch(`${API_BASE}/triage/activity?${qp.toString()}`)
  const data = await readJsonResponse<{
    events?: TriageEvent[]
    total?: number | null
    next_before_id?: number | null
    snapshot_id?: number | null
  }>(res)
  return {
    events: data.events || [],
    total: typeof data.total === 'number' ? data.total : null,
    next_before_id: typeof data.next_before_id === 'number'
      ? data.next_before_id
      : null,
    snapshot_id: typeof data.snapshot_id === 'number'
      ? data.snapshot_id
      : null,
  }
}

export async function undoTriageEvent(eventId: number): Promise<{
  event_id: number
  paste_id: string
  restored: TriageState
  content_changed: boolean
}> {
  const res = await fetch(`${API_BASE}/triage/events/${eventId}/undo`, { method: 'POST' })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data
}

export async function undoTriageBatch(batchId: string): Promise<{
  batch_id: string
  undone: number
  skipped: number
  content_changed: number
}> {
  const res = await fetch(
    `${API_BASE}/triage/batches/${encodeURIComponent(batchId)}/undo`,
    { method: 'POST' },
  )
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data
}
export interface TriageRunProgress {
  running: boolean
  current: number
  total: number
  phase: string
  error?: string | null
  cancelled?: boolean
  cached?: number
  suggested?: number
  run_id?: string | null
  usage?: LlmUsageTotals | null
  auto_preview?: {
    categories: Record<string, { groups: number; pastes: number }>
  } | null
  auto_min_confidence?: number
  auto_max_groups?: number
  auto_applied_groups?: number
  auto_applied_pastes?: number
  auto_applied_categories?: string[]
  auto_batch_id?: string | null
  auto_run_id?: string | null
}

export async function applyTriageAuto(
  runId: string,
  categories: string[],
  minConfidence: number,
): Promise<{
  applied_groups: number
  applied_pastes: number
  skipped_groups: number
  candidate_groups: number
  candidate_pastes: number
  conflicts: number
  categories: string[]
  batch_id: string | null
  paste_ids: string[]
}> {
  const res = await fetch(`${API_BASE}/llm/triage/auto-apply`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      run_id: runId,
      categories,
      min_confidence: minConfidence,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data
}

export async function previewTriageAuto(
  runId: string,
  categories: string[],
  minConfidence: number,
): Promise<{
  categories: Record<string, { groups: number; pastes: number }>
  selected: { groups: number; pastes: number; conflicts: number }
}> {
  const res = await fetch(`${API_BASE}/llm/triage/auto-preview`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      run_id: runId,
      categories,
      min_confidence: minConfidence,
    }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data
}

export async function startTriage(
  state: FilterState,
  limit = 100,
): Promise<{ status: string; total: number }> {
  const qs = queryString(state)
  const res = await fetch(`${API_BASE}/llm/triage?${qs ? `${qs}&` : ''}limit=${limit}`, {
    method: 'POST',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data as { status: string; total: number }
}

export async function fetchTriageProgress(): Promise<TriageRunProgress | null> {
  return fetchJson<TriageRunProgress>(`${API_BASE}/llm/triage-status`)
}

export async function cancelTriageRun(): Promise<void> {
  await fetch(`${API_BASE}/llm/triage-cancel`, { method: 'POST' })
}

export async function acceptTriageSuggestion(id: string): Promise<TriageState> {
  const res = await fetch(`${API_BASE}/pastes/${encodeURIComponent(id)}/triage/suggestion/accept`, {
    method: 'POST',
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.detail || `HTTP ${res.status}`)
  return data as TriageState
}

export async function dismissTriageSuggestion(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/pastes/${encodeURIComponent(id)}/triage/suggestion`, {
    method: 'DELETE',
  })
  // Already gone (e.g. cleared by a manual triage) is not an error.
  if (res.status === 404) return
  if (!res.ok) {
    const data = await res.json().catch(() => ({}))
    throw new Error(data.detail || `HTTP ${res.status}`)
  }
}
