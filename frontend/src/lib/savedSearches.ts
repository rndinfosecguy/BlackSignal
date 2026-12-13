import type { FilterState } from '../hooks/usePastes'

const API_BASE = '/api'

export interface SavedSearch {
  id: string
  name: string
  filters: FilterState
  created_by: string
  created_at: string
  last_run_at: string | null
  last_attempt_at?: string | null
  last_match_count: number
  last_new_count: number
  last_error: string | null
}

async function readJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data as { detail?: string }).detail || `HTTP ${res.status}`)
  }
  return data as T
}

export async function fetchSavedSearches(): Promise<SavedSearch[]> {
  const res = await fetch(`${API_BASE}/saved-searches`)
  return readJson<SavedSearch[]>(res)
}

export async function createSavedSearch(
  name: string,
  filters: FilterState,
): Promise<SavedSearch> {
  const res = await fetch(`${API_BASE}/saved-searches`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, filters }),
  })
  return readJson<SavedSearch>(res)
}

export async function updateSavedSearch(
  id: string,
  payload: { name?: string; filters?: FilterState },
): Promise<SavedSearch> {
  const res = await fetch(`${API_BASE}/saved-searches/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return readJson<SavedSearch>(res)
}

export async function deleteSavedSearch(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/saved-searches/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  await readJson<{ ok: boolean }>(res)
}
