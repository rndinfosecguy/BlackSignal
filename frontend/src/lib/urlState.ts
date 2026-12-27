export interface UrlIndicator {
  type: string
  value: string
}

export interface UrlState {
  tab: string
  query: string
  sources: string[]
  types: string[]
  secretTypes: string[]
  indicators: UrlIndicator[]
  triageStatuses: string[]
  stale: boolean
  sort: string
  hasSecrets: boolean
  groupBy: string
  dateFrom: string
  dateTo: string
  page: number
  paste: string | null
}

const TABS = new Set(['dashboard', 'pastes', 'reports', 'activity', 'config'])
const TRIAGE_STATUSES = new Set(['new', 'reviewed', 'false_positive', 'escalated'])
const SORTS = new Set(['priority', 'duplicates'])
const GROUPS = new Set(['source', 'content_type'])
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const DEFAULT_URL_STATE: UrlState = {
  tab: 'dashboard',
  query: '',
  sources: [],
  types: [],
  secretTypes: [],
  indicators: [],
  triageStatuses: [],
  stale: false,
  sort: '',
  hasSecrets: false,
  groupBy: '',
  dateFrom: '',
  dateTo: '',
  page: 1,
  paste: null,
}

function parseBool(value: string | null): boolean {
  return value === '1' || value === 'true'
}

function parseDate(value: string | null): string {
  const v = (value || '').trim()
  return DATE_RE.test(v) ? v : ''
}

function uniqueStrings(params: URLSearchParams, name: string, allowed?: Set<string>): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const raw of params.getAll(name)) {
    const value = raw.trim()
    if (!value || (allowed && !allowed.has(value)) || seen.has(value)) continue
    seen.add(value)
    out.push(value)
  }
  return out
}

export function parseUrlState(search: string): UrlState {
  const params = new URLSearchParams(search)
  const tabRaw = params.get('tab') || ''
  const tab = TABS.has(tabRaw) ? tabRaw : DEFAULT_URL_STATE.tab

  const indicatorTypes = params.getAll('indicator_type')
  const indicatorValues = params.getAll('indicator_value')
  const indicators: UrlIndicator[] = []
  const seenIndicators = new Set<string>()
  for (let i = 0; i < Math.min(indicatorTypes.length, indicatorValues.length); i++) {
    const type = indicatorTypes[i].trim()
    const value = indicatorValues[i]
    if (!type || !value) continue
    const key = `${type}\u0000${value}`
    if (seenIndicators.has(key)) continue
    seenIndicators.add(key)
    indicators.push({ type, value })
  }

  const sortRaw = params.get('sort') || ''
  const groupRaw = params.get('group_by') || ''
  const groupBy = GROUPS.has(groupRaw) ? groupRaw : ''
  const pageRaw = Number.parseInt(params.get('page') || '1', 10)
  const parsedPage = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1
  const page = groupBy ? 1 : parsedPage
  const pasteRaw = (params.get('paste') || '').trim()

  return {
    tab,
    query: params.get('q') || '',
    sources: uniqueStrings(params, 'source'),
    types: uniqueStrings(params, 'content_type'),
    secretTypes: uniqueStrings(params, 'secret_type'),
    indicators,
    triageStatuses: uniqueStrings(params, 'triage_status', TRIAGE_STATUSES),
    stale: parseBool(params.get('stale')),
    sort: SORTS.has(sortRaw) ? sortRaw : '',
    hasSecrets: parseBool(params.get('has_secrets')),
    groupBy,
    dateFrom: parseDate(params.get('date_from')),
    dateTo: parseDate(params.get('date_to')),
    page,
    paste: pasteRaw || null,
  }
}

export function buildUrlSearch(state: UrlState): string {
  const params = new URLSearchParams()
  if (state.tab && state.tab !== 'dashboard') params.set('tab', state.tab)
  if (state.query) params.set('q', state.query)
  state.sources.forEach(value => params.append('source', value))
  state.types.forEach(value => params.append('content_type', value))
  state.secretTypes.forEach(value => params.append('secret_type', value))
  state.indicators.forEach(indicator => {
    params.append('indicator_type', indicator.type)
    params.append('indicator_value', indicator.value)
  })
  state.triageStatuses.forEach(value => params.append('triage_status', value))
  if (state.stale) params.set('stale', 'true')
  if (state.sort && SORTS.has(state.sort)) params.set('sort', state.sort)
  if (state.hasSecrets) params.set('has_secrets', 'true')
  if (state.groupBy && GROUPS.has(state.groupBy)) params.set('group_by', state.groupBy)
  if (state.dateFrom && DATE_RE.test(state.dateFrom)) params.set('date_from', state.dateFrom)
  if (state.dateTo && DATE_RE.test(state.dateTo)) params.set('date_to', state.dateTo)
  if (!state.groupBy && state.page > 1) params.set('page', String(state.page))
  if (state.paste) params.set('paste', state.paste)
  const qs = params.toString()
  return qs ? `?${qs}` : ''
}

export function sameFilterUrlState(a: UrlState, b: UrlState): boolean {
  return a.query === b.query
    && JSON.stringify(a.sources) === JSON.stringify(b.sources)
    && JSON.stringify(a.types) === JSON.stringify(b.types)
    && JSON.stringify(a.secretTypes) === JSON.stringify(b.secretTypes)
    && JSON.stringify(a.indicators) === JSON.stringify(b.indicators)
    && JSON.stringify(a.triageStatuses) === JSON.stringify(b.triageStatuses)
    && a.stale === b.stale
    && a.sort === b.sort
    && a.hasSecrets === b.hasSecrets
    && a.groupBy === b.groupBy
    && a.dateFrom === b.dateFrom
    && a.dateTo === b.dateTo
    && a.page === b.page
}
