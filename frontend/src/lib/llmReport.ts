import type { UrlIndicator } from './urlState'

export interface LlmReportFilterInput {
  query: string
  sources: string[]
  types: string[]
  secretTypes: string[]
  indicators: UrlIndicator[]
  triageStatuses: string[]
  staleOnly: boolean
  hasSecrets: boolean
  dateFrom: string
  dateTo: string
}

/** Build the query string shared by the LLM report start request. */
export function buildLlmReportSearch(filters: LlmReportFilterInput): string {
  const params: string[] = []
  if (filters.query) params.push(`q=${encodeURIComponent(filters.query)}`)
  filters.sources.forEach(source => params.push(`source=${encodeURIComponent(source)}`))
  filters.types.forEach(type => params.push(`content_type=${encodeURIComponent(type)}`))
  filters.secretTypes.forEach(type => params.push(`secret_type=${encodeURIComponent(type)}`))
  filters.indicators.forEach(indicator => {
    params.push(`indicator_type=${encodeURIComponent(indicator.type)}`)
    params.push(`indicator_value=${encodeURIComponent(indicator.value)}`)
  })
  filters.triageStatuses.forEach(status => params.push(`triage_status=${encodeURIComponent(status)}`))
  if (filters.staleOnly) params.push('stale=true')
  if (filters.hasSecrets) params.push('has_secrets=true')
  if (filters.dateFrom) params.push(`date_from=${encodeURIComponent(filters.dateFrom)}`)
  if (filters.dateTo) params.push(`date_to=${encodeURIComponent(filters.dateTo)}`)
  return params.length > 0 ? `?${params.join('&')}` : ''
}
