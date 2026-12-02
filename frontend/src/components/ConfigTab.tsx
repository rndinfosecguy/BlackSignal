import { useEffect, useState } from 'react'
import { lockScroll } from '../lib/scrollLock'
import { usageCostLabel, formatUsd, formatTokens } from '../lib/utils'
import type { LlmUsageTotals } from '../lib/utils'
import { fetchAutoApplySettings, saveAutoApplySettings } from '../hooks/usePastes'
import type { AutoApplySettings } from '../hooks/usePastes'

interface DbStats {
  db_size_bytes: number
  paste_count: number
  raw_pastes_size_bytes: number
  raw_files_total: number
  indexable_files_count: number
  triage_events_count?: number
  triage_audit_retention_days?: number
  data_disk?: DiskStats
  temp_disk?: DiskStats
}

interface DiskStats {
  total_bytes: number
  free_bytes: number
  used_bytes: number
  free_percent: number
  inodes_total: number
  inodes_free: number
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
}

function DiskMeter({ label, hint, disk }: { label: string; hint: string; disk?: DiskStats }) {
  if (!disk || !disk.total_bytes) return null
  const usedPct = Math.min(100, Math.max(0, ((disk.total_bytes - disk.free_bytes) / disk.total_bytes) * 100))
  const low = disk.free_percent < 5 || disk.free_bytes < 1_000_000_000
  const warn = !low && disk.free_percent < 15
  const color = low ? '#ff004d' : warn ? '#ffd700' : '#00ff41'
  const inodesLow = disk.inodes_total > 0 && disk.inodes_free < 1000

  return (
    <div title={hint}>
      <div className="flex items-baseline justify-between mb-1.5">
        <div className="text-xs text-[#555555]">{label}</div>
        <div className="text-[10px]" style={{ color: low || inodesLow ? '#ff004d' : warn ? '#ffd700' : '#666666' }}>
          {disk.free_percent.toFixed(1)}% free
        </div>
      </div>
      <div className="h-1.5 rounded-full bg-[#222222] overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${usedPct}%`, backgroundColor: color }} />
      </div>
      <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 gap-y-1 text-[11px] text-[#777777]">
        <span>
          <span className="text-[#c8c8c8]">{formatBytes(disk.free_bytes)}</span> free of {formatBytes(disk.total_bytes)}
        </span>
        {disk.inodes_total > 0 && (
          <span className={inodesLow ? 'text-[#ff004d]' : undefined}>
            {disk.inodes_free.toLocaleString()} inodes free
          </span>
        )}
      </div>
      {(low || inodesLow) && (
        <div className="mt-1 text-[10px] text-[#ff004d]">
          {low ? 'Low disk space - reindexing or writes may fail.' : 'Low inode space - creating files may fail.'}
        </div>
      )}
      {warn && (
        <div className="mt-1 text-[10px] text-[#ffd700]/80">
          Disk space is getting low.
        </div>
      )}
    </div>
  )
}

interface IndexerInfo {
  interval_seconds: number
  next_run: string | null
  running: boolean
}

interface UsageGroup extends LlmUsageTotals {
  name: string
}

interface UsageRun {
  run_id: string
  feature: string
  started_at: string
  finished_at: string
  calls: number
  total_tokens: number
  cost_usd: number
  unknown_cost_calls: number
  cached_calls: number
  cost_complete: boolean
}

interface LlmBudget {
  monthly_budget_usd: number | null
  month_cost_usd: number
  month_unknown_cost_calls: number
  percent: number
  warn: boolean
  over: boolean
}

interface LlmUsageSummary {
  window_days: number
  totals: {
    today: LlmUsageTotals
    days_7: LlmUsageTotals
    days_30: LlmUsageTotals
    all: LlmUsageTotals
    month: LlmUsageTotals
  }
  features: UsageGroup[]
  models: UsageGroup[]
  daily: { date: string; calls: number; total_tokens: number; cost_usd: number; unknown_cost_calls: number }[]
  runs: UsageRun[]
  budget: LlmBudget
}

const FEATURE_LABELS: Record<string, string> = {
  triage: 'Triage suggestions',
  report: 'Batch reports',
  summarize: 'Single analyses',
}

interface LastReindex {
  indexed: number
  deleted: number
  skipped: number
  total: number
  finished_at?: string
  duration_seconds?: number
  last_attempt_at?: string
  last_error?: string | null
  last_error_at?: string
}

function UsageTotal({ label, usage }: { label: string; usage: LlmUsageTotals }) {
  const cost = usageCostLabel(usage)
  return (
    <div>
      <div className="text-xs text-[#555555] mb-1">{label}</div>
      <div className={`text-sm ${cost.partial ? 'text-[#ffd700]' : 'text-[#e8e8e8]'}`} title={cost.title}>
        {cost.text}
      </div>
      <div className="text-[10px] text-[#666666] mt-0.5">
        {usage.calls > 0 ? `${formatTokens(usage.total_tokens)} tokens · ${usage.calls} call${usage.calls === 1 ? '' : 's'}` : 'No calls'}
      </div>
    </div>
  )
}

function UsageTable({ title, rows, label }: {
  title: string
  rows: UsageGroup[]
  label: (name: string) => string
}) {
  if (rows.length === 0) return null
  return (
    <div>
      <div className="text-[11px] text-[#666666] uppercase tracking-wider mb-2">{title}</div>
      <div className="space-y-1">
        {rows.map(row => {
          const cost = usageCostLabel(row)
          return (
            <div key={row.name} className="grid grid-cols-[1fr_auto_auto_auto] items-baseline gap-3 text-xs">
              <span className="text-[#c8c8c8] truncate" title={label(row.name)}>{label(row.name)}</span>
              <span className="text-[#555555] text-right tabular-nums">{row.calls}</span>
              <span className="text-[#777777] text-right tabular-nums">{formatTokens(row.total_tokens)}</span>
              <span className={`text-right tabular-nums ${cost.partial ? 'text-[#ffd700]' : 'text-[#00ff41]'}`} title={cost.title}>
                {cost.text}
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

interface Props {
  onReindex: (mode: string) => void
}

export default function ConfigTab({ onReindex }: Props) {
  const [dbStats, setDbStats] = useState<DbStats | null>(null)
  const [indexerInfo, setIndexerInfo] = useState<IndexerInfo | null>(null)
  const [lastReindex, setLastReindex] = useState<LastReindex | null>(null)
  const [keyPreview, setKeyPreview] = useState('')
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmReindex, setConfirmReindex] = useState<string | null>(null)
  const [editingInterval, setEditingInterval] = useState(false)
  const [intervalValue, setIntervalValue] = useState('')
  const [intervalError, setIntervalError] = useState<string | null>(null)
  const [usage, setUsage] = useState<LlmUsageSummary | null>(null)
  const [usageDays, setUsageDays] = useState(30)
  const [budgetInput, setBudgetInput] = useState('')
  const [budgetMsg, setBudgetMsg] = useState<string | null>(null)
  const [savingBudget, setSavingBudget] = useState(false)
  const [retentionInput, setRetentionInput] = useState('0')
  const [retentionMsg, setRetentionMsg] = useState<string | null>(null)
  const [savingRetention, setSavingRetention] = useState(false)
  const [autoMode, setAutoMode] = useState<AutoApplySettings['mode']>('off')
  const [autoMinConf, setAutoMinConf] = useState('0.90')
  const [autoMax, setAutoMax] = useState('100')
  const [autoMsg, setAutoMsg] = useState<string | null>(null)
  const [savingAuto, setSavingAuto] = useState(false)

  useEffect(() => {
    fetch('/api/db-stats')
      .then(r => r.json())
      .then((d: DbStats) => {
        setDbStats(d)
        setRetentionInput(String(d.triage_audit_retention_days ?? 0))
      })
      .catch(() => {})
    fetch('/api/llm/key')
      .then(r => r.json())
      .then(d => setKeyPreview(d.key_preview || ''))
      .catch(() => {})
    fetchAutoApplySettings()
      .then(d => {
        if (!d) return
        setAutoMode(d.mode)
        setAutoMinConf(d.min_confidence.toFixed(2))
        setAutoMax(String(d.max_per_run))
      })
      .catch(() => {})
  }, [])

  // Tracked LLM usage (Config-only). Refetched when the range changes.
  useEffect(() => {
    let cancelled = false
    fetch(`/api/llm/usage?days=${usageDays}`)
      .then(r => r.json())
      .then((d: LlmUsageSummary) => {
        if (cancelled) return
        setUsage(d)
        setBudgetInput(d.budget?.monthly_budget_usd ? String(d.budget.monthly_budget_usd) : '')
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [usageDays])

  // Indexer state changes at runtime (reindex runs, interval changes) — keep the
  // in-memory endpoints fresh while this tab is open instead of a one-shot read.
  useEffect(() => {
    let cancelled = false
    const loadIndexer = () => {
      fetch('/api/indexer-info')
        .then(r => r.json())
        .then(d => { if (!cancelled) setIndexerInfo(d) })
        .catch(() => {})
      fetch('/api/last-reindex')
        .then(r => r.json())
        .then(d => { if (!cancelled) setLastReindex(Object.keys(d).length > 0 ? d : null) })
        .catch(() => {})
    }
    loadIndexer()
    const interval = setInterval(loadIndexer, 15000)
    return () => { cancelled = true; clearInterval(interval) }
  }, [])

  // Lock background scrolling while the reindex confirmation is open.
  useEffect(() => {
    if (!confirmReindex) return
    return lockScroll()
  }, [confirmReindex])

  const handleEdit = () => {
    setEditValue('')
    setShowKey(false)
    setSaveMsg(null)
    setEditing(true)
  }

  const handleCancel = () => {
    setEditing(false)
    setEditValue('')
    setSaveMsg(null)
  }

  const handleSave = async () => {
    if (!editValue.trim()) return
    setSaving(true)
    setSaveMsg(null)
    try {
      const res = await fetch('/api/llm/key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: editValue.trim() }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Save failed')
      const previewRes = await fetch('/api/llm/key')
      const previewData = await previewRes.json()
      setKeyPreview(previewData.key_preview || '')
      setEditing(false)
      setSaveMsg('Key saved successfully.')
      setTimeout(() => setSaveMsg(null), 3000)
    } catch (e: unknown) {
      setSaveMsg(e instanceof Error ? e.message : 'Failed to save key')
    } finally {
      setSaving(false)
    }
  }

  const handleRemove = async () => {
    if (!confirmRemove) {
      setConfirmRemove(true)
      return
    }
    setConfirmRemove(false)
    setSaving(true)
    setSaveMsg(null)
    try {
      const res = await fetch('/api/llm/key', { method: 'DELETE' })
      if (!res.ok) throw new Error('Remove failed')
      setKeyPreview('')
      setSaveMsg('Key removed.')
      setTimeout(() => setSaveMsg(null), 3000)
    } catch (e: unknown) {
      setSaveMsg(e instanceof Error ? e.message : 'Failed to remove key')
    } finally {
      setSaving(false)
    }
  }

  const handleReindex = (mode: string) => {
    setConfirmReindex(mode)
  }

  const handleEditInterval = () => {
    if (indexerInfo) {
      setIntervalValue(String(indexerInfo.interval_seconds / 3600))
    }
    setIntervalError(null)
    setEditingInterval(true)
  }

  const handleCancelInterval = () => {
    setEditingInterval(false)
    setIntervalValue('')
    setIntervalError(null)
  }

  const handleSaveInterval = async () => {
    const val = parseFloat(intervalValue)
    if (isNaN(val) || val < 1) {
      setIntervalError('Minimum 1 hour')
      return
    }
    const seconds = Math.round(val * 3600)
    setIntervalError(null)
    try {
      const res = await fetch('/api/indexer-info', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ interval_seconds: seconds }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to update interval')
      setIndexerInfo(data)
      setEditingInterval(false)
    } catch (e: unknown) {
      setIntervalError(e instanceof Error ? e.message : 'Failed to update interval')
    }
  }

  const triggerReindex = (mode: string) => {
    setConfirmReindex(null)
    onReindex(mode)
  }

  const handleSaveBudget = async () => {
    const trimmed = budgetInput.trim()
    const value = trimmed === '' ? null : parseFloat(trimmed)
    if (value !== null && (isNaN(value) || value < 0)) {
      setBudgetMsg('Enter a positive amount, or leave it blank to disable.')
      return
    }
    setSavingBudget(true)
    setBudgetMsg(null)
    try {
      const res = await fetch('/api/llm/budget', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ monthly_budget_usd: value }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to save budget')
      setBudgetMsg(value ? 'Budget warning saved.' : 'Budget warning disabled.')
      const refreshed = await fetch(`/api/llm/usage?days=${usageDays}`).then(r => r.json())
      setUsage(refreshed)
      setTimeout(() => setBudgetMsg(null), 3000)
    } catch (e: unknown) {
      setBudgetMsg(e instanceof Error ? e.message : 'Failed to save budget')
    } finally {
      setSavingBudget(false)
    }
  }

  const handleSaveRetention = async () => {
    const days = parseInt(retentionInput, 10)
    if (!Number.isFinite(days) || days < 0) {
      setRetentionMsg('Enter 0 to keep forever, or a positive number of days.')
      return
    }
    setSavingRetention(true)
    setRetentionMsg(null)
    try {
      const res = await fetch('/api/triage/audit/retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retention_days: days }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to save retention')
      setDbStats(prev => prev ? {
        ...prev,
        triage_events_count: data.events,
        triage_audit_retention_days: data.retention_days,
      } : prev)
      setRetentionInput(String(data.retention_days))
      setRetentionMsg(data.pruned > 0
        ? `Saved. Pruned ${data.pruned} old event${data.pruned === 1 ? '' : 's'}.`
        : 'Saved.')
      setTimeout(() => setRetentionMsg(null), 4000)
    } catch (e: unknown) {
      setRetentionMsg(e instanceof Error ? e.message : 'Failed to save retention')
    } finally {
      setSavingRetention(false)
    }
  }

  const handleSaveAutoApply = async () => {
    const confidence = parseFloat(autoMinConf)
    const maxGroups = parseInt(autoMax, 10)
    if (isNaN(confidence) || confidence < 0 || confidence > 1) {
      setAutoMsg('Confidence must be between 0 and 1.')
      return
    }
    if (isNaN(maxGroups) || maxGroups < 1 || maxGroups > 500) {
      setAutoMsg('Max groups must be between 1 and 500.')
      return
    }
    setSavingAuto(true)
    setAutoMsg(null)
    try {
      const saved = await saveAutoApplySettings({
        mode: autoMode,
        min_confidence: confidence,
        max_per_run: maxGroups,
      })
      setAutoMode(saved.mode)
      setAutoMinConf(saved.min_confidence.toFixed(2))
      setAutoMax(String(saved.max_per_run))
      setAutoMsg('Saved.')
      setTimeout(() => setAutoMsg(null), 3000)
    } catch (e: unknown) {
      setAutoMsg(e instanceof Error ? e.message : 'Failed to save auto-apply settings')
    } finally {
      setSavingAuto(false)
    }
  }

  const fmt = (bytes: number): string => {
    if (bytes <= 0) return '0 B'
    const units = ['B', 'KB', 'MB', 'GB']
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)))
    return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
  }

  const fmtInterval = (secs: number): string => {
    if (secs < 60) return `${secs}s`
    if (secs < 3600) return `${Math.round(secs / 60)}m`
    if (secs % 3600 === 0) return `${secs / 3600}h`
    return `${(secs / 3600).toFixed(1)}h`
  }

  const fmtAgo = (iso?: string): string => {
    if (!iso) return ''
    const t = new Date(iso).getTime()
    if (isNaN(t)) return ''
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000))
    if (mins < 1) return 'just now'
    if (mins < 60) return `${mins}m ago`
    const hours = Math.floor(mins / 60)
    if (hours < 24) return `${hours}h ago`
    return `${Math.floor(hours / 24)}d ago`
  }

  const fmtNextRun = (iso: string | null): string => {
    if (!iso) return 'Unknown'
    const d = new Date(iso)
    const now = new Date()
    const diff = d.getTime() - now.getTime()
    if (diff < 0) return 'Any moment now'
    const mins = Math.round(diff / 60000)
    if (mins < 1) return 'Any moment now'
    if (mins < 60) return `In ${mins}m`
    const hours = Math.floor(mins / 60)
    const rem = mins % 60
    return rem > 0 ? `In ${hours}h ${rem}m` : `In ${hours}h`
  }

  return (
    <div className="space-y-5">
      {/* Indexing section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="text-xs text-[#888888] font-medium mb-4 uppercase tracking-wider">
          Indexing
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-xs text-[#555555] mb-1">Auto-index interval</div>
            {editingInterval ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    step="0.5"
                    value={intervalValue}
                    onChange={e => setIntervalValue(e.target.value)}
                    className="w-20 bg-[#0d0d0d] border border-[#222222] rounded-md px-2 py-1 text-xs text-[#e8e8e8] outline-none focus:border-[#ff004d] transition-colors"
                  />
                  <span className="text-xs text-[#555555]">hours</span>
                </div>
                <div className="flex items-center gap-1.5 mt-1">
                  <button onClick={handleSaveInterval}
                    className="text-[11px] px-2 py-1 rounded-md border border-[#ff004d]/40 text-[#ff004d] hover:bg-[#ff004d]/10 transition-all cursor-pointer">
                    Save
                  </button>
                  <button onClick={handleCancelInterval}
                    className="text-[11px] px-2 py-1 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
                {intervalError && <div className="text-xs text-[#ff004d]">{intervalError}</div>}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-sm text-[#e8e8e8]">
                  {indexerInfo ? fmtInterval(indexerInfo.interval_seconds) : '...'}
                </span>
                <button onClick={handleEditInterval}
                  className="text-[10px] px-1.5 py-0.5 rounded border border-[#222222] text-[#555555] hover:text-[#ff004d] hover:border-[#ff004d] transition-all cursor-pointer">
                  Edit
                </button>
              </div>
            )}
          </div>
          <div>
            <div className="text-xs text-[#555555] mb-1">Next auto index</div>
            <div className="text-sm text-[#e8e8e8]">
              {indexerInfo ? fmtNextRun(indexerInfo.next_run) : '...'}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#555555] mb-1">Last result</div>
            <div className="text-sm text-[#e8e8e8]">
              {lastReindex ? (
                <span>
                  <span className="text-[#00e5ff]">{lastReindex.indexed}</span> new,{' '}
                  <span className="text-[#ff004d]">{lastReindex.deleted}</span> deleted
                  {lastReindex.skipped > 0 && <span>, <span className="text-[#ffd700]">{lastReindex.skipped}</span> skipped</span>}
                </span>
              ) : (
                <span className="text-[#555555]">Not yet indexed</span>
              )}
            </div>
          </div>
          <div>
            <div className="text-xs text-[#555555] mb-1"
              title="Files discovered under raw_pastes during the last successful index run. Includes files skipped as too small (<32 bytes), so it can be higher than the number of pastes in the database.">
              Files scanned (last run)
            </div>
            <div className="text-sm text-[#e8e8e8]">
              {lastReindex ? lastReindex.total.toLocaleString() : '...'}
              {lastReindex?.finished_at && (
                <span className="text-[10px] text-[#666666] ml-1.5" title={lastReindex.finished_at}>
                  &middot; {fmtAgo(lastReindex.finished_at)}
                </span>
              )}
            </div>
          </div>
        </div>
        {lastReindex?.last_error && (
          <div className="text-xs text-[#ff004d] mt-3 truncate"
            title={lastReindex.last_error}>
            Last index run failed{lastReindex.last_error_at ? ` (${fmtAgo(lastReindex.last_error_at)})` : ''}: {lastReindex.last_error}
          </div>
        )}
      </div>

      {/* Reindex section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="text-xs text-[#888888] font-medium mb-4 uppercase tracking-wider">
          Reindex
        </div>
        <div className="space-y-3">
          <div onClick={() => handleReindex('standard')}
            className="flex items-center justify-between p-4 rounded-lg border border-[#222222] cursor-pointer hover:bg-[#00e5ff]/5 transition-all">
            <div>
              <div className="text-sm font-medium text-[#00e5ff]">Standard reindex</div>
              <div className="text-xs text-[#555555] mt-1">200K limit per file — quick, respects size limits</div>
            </div>
            <span className="text-[#00e5ff] text-lg">▶</span>
          </div>

          <details className="border border-[#222222] rounded-lg p-4 open:border-[#ffd700]">
            <summary className="text-sm font-medium text-[#ffd700] cursor-pointer">Comprehensive reindex</summary>
            <div className="mt-3 text-xs text-[#777777] leading-relaxed">
              Disables the file size limit and scans the full content of every paste.
              The additional detections depend on your data — pastes with many large files
              will benefit more. It can take significantly longer; for large datasets it
              could take hours.
            </div>
            <button onClick={() => handleReindex('comprehensive')}
              className="w-full mt-3 text-sm px-4 py-2 rounded-md border border-[#ffd700] text-[#ffd700] hover:bg-[#ffd700]/5 transition-all cursor-pointer">
              Start comprehensive reindex
            </button>
          </details>

          <details className="border border-[#222222] rounded-lg p-4">
            <summary className="text-sm font-medium text-[#ff004d] cursor-pointer">Purge & reindex</summary>
            <div className="mt-3 text-xs text-[#ff004d]/80 leading-relaxed">
              Permanently deletes all indexed data from the database and starts a
              fresh reindex from scratch. This cannot be undone. Only use this if
              you want to completely rebuild the index.
            </div>
            <button onClick={() => handleReindex('purge')}
              className="w-full mt-3 text-sm px-4 py-2 rounded-md border border-[#ff004d] text-[#ff004d] hover:bg-[#ff004d]/5 transition-all cursor-pointer">
              Execute purge
            </button>
          </details>
        </div>
      </div>

      {/* Reindex confirmation modal */}
      {confirmReindex && (
        <div onClick={() => setConfirmReindex(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm p-4">
          <div onClick={e => e.stopPropagation()}
            className="bg-[#131313] border border-[#222222] rounded-xl w-full max-w-sm p-6 text-center">
            {(() => {
              const mode = confirmReindex
              const accent = mode === 'purge' ? '#ff004d' : mode === 'comprehensive' ? '#ffd700' : '#00e5ff'
              const title = mode === 'purge' ? 'Purge all data?' : mode === 'comprehensive' ? 'Comprehensive reindex?' : 'Standard reindex?'
              const desc = mode === 'purge'
                ? 'All indexed data will be permanently deleted. A fresh reindex will start from scratch.'
                : mode === 'comprehensive'
                  ? 'All large files will be re-scanned without size limits. This may take a long time.'
                  : 'Only new paste files will be indexed. Already indexed files are skipped.'
              return (
                <>
                <div className="text-sm font-medium mb-3" style={{ color: accent }}>{title}</div>
                <div className="text-xs text-[#555555] mb-5">{desc}</div>
                <div className="flex items-center gap-3 justify-center">
                  <button onClick={() => triggerReindex(mode)}
                    className="text-sm px-5 py-2 rounded-md transition-all cursor-pointer"
                    style={{ border: `1px solid ${accent}`, color: accent, backgroundColor: 'transparent' }}>
                    Yes, start reindex
                  </button>
                  <button onClick={() => setConfirmReindex(null)}
                    className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
                </>
              )
            })()}
          </div>
        </div>
      )}

      {/* Database section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="text-xs text-[#888888] font-medium mb-4 uppercase tracking-wider">
          Database
        </div>
        {dbStats ? (
          <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            <div>
              <div className="text-xs text-[#555555] mb-1">Database file size</div>
              <div className="text-sm text-[#e8e8e8]">{fmt(dbStats.db_size_bytes)}</div>
            </div>
            <div>
              <div className="text-xs text-[#555555] mb-1">Indexed pastes</div>
              <div className="text-sm text-[#e8e8e8]">{dbStats.paste_count.toLocaleString()}</div>
            </div>
            <div>
              <div className="text-xs text-[#555555] mb-1">Raw pastes size</div>
              <div className="text-sm text-[#e8e8e8]">{fmt(dbStats.raw_pastes_size_bytes)}</div>
            </div>
            <div>
              <div className="text-xs text-[#555555] mb-1"
                title="Regular files directly inside each source folder — the files the indexer will scan.">
                Indexable files
              </div>
              <div className="text-sm text-[#e8e8e8]">{dbStats.indexable_files_count.toLocaleString()}</div>
              {lastReindex && typeof lastReindex.total === 'number' && (() => {
                const delta = dbStats.indexable_files_count - lastReindex.total
                if (delta === 0) return null
                return (
                  <div className={`text-[10px] mt-0.5 ${delta > 0 ? 'text-[#ffd700]' : 'text-[#777777]'}`}
                    title="Difference between the live file count and the last index run's scan count.">
                    {delta > 0 ? '+' : ''}{delta.toLocaleString()} since last run
                  </div>
                )
              })()}
            </div>
            <div>
              <div className="text-xs text-[#555555] mb-1"
                title="All files under raw_pastes, recursively — including nested folders and files outside source folders, which the indexer ignores.">
                Files on disk (recursive)
              </div>
              <div className="text-sm text-[#e8e8e8]">{dbStats.raw_files_total.toLocaleString()}</div>
            </div>
          </div>
          {dbStats.raw_files_total > dbStats.indexable_files_count && (
            <div className="text-xs text-[#ffd700]/80 mt-3"
              title="Files nested in subfolders or placed directly in raw_pastes/ are not indexed. Only files directly inside a source folder are scanned.">
              {(dbStats.raw_files_total - dbStats.indexable_files_count).toLocaleString()} file(s) won't be indexed (nested or outside source folders)
            </div>
          )}
          {(dbStats.data_disk || dbStats.temp_disk) && (
            <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 border-t border-[#222222] pt-4">
              <DiskMeter label="Data volume" hint="Filesystem behind the database and report archive."
                disk={dbStats.data_disk} />
              <DiskMeter label="Container temp" hint="Filesystem used for SQLite temporary sort files."
                disk={dbStats.temp_disk} />
            </div>
          )}
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 border-t border-[#222222] pt-4">
            <div>
              <div className="text-xs text-[#555555] mb-1"
                title="Audit rows are kept when a paste is deleted or purged, and labelled historical in Triage Activity.">
                Triage audit events
              </div>
              <div className="text-sm text-[#e8e8e8]">
                {(dbStats.triage_events_count ?? 0).toLocaleString()}
              </div>
              <div className="text-[10px] text-[#555555] mt-1">
                Historical events survive paste deletion and purge.
              </div>
            </div>
            <div>
              <div className="text-xs text-[#555555] mb-1">Audit retention</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={retentionInput}
                  onChange={e => setRetentionInput(e.target.value)}
                  className="w-24 bg-[#0d0d0d] border border-[#222222] rounded-md px-2 py-1 text-xs text-[#e8e8e8] outline-none focus:border-[#00e5ff] transition-colors"
                />
                <span className="text-xs text-[#555555]">days</span>
                <button onClick={handleSaveRetention} disabled={savingRetention}
                  className="text-[11px] px-2.5 py-1 rounded-md border border-[#00e5ff]/40 text-[#00e5ff] hover:bg-[#00e5ff]/10 transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  {savingRetention ? 'Saving...' : 'Save'}
                </button>
              </div>
              <div className="text-[10px] text-[#555555] mt-1">
                0 keeps events forever. Pruning runs after index runs.
              </div>
              {retentionMsg && <div className="text-[11px] text-[#00ff41] mt-1">{retentionMsg}</div>}
            </div>
          </div>
          </>
        ) : (
          <div className="text-xs text-[#555555]">Loading...</div>
        )}
      </div>

      {/* OpenRouter API Key section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="text-xs text-[#888888] font-medium mb-4 uppercase tracking-wider">
          OpenRouter API Key
        </div>

        {editing ? (
          <div className="space-y-3">
            <div>
              <label className="text-xs text-[#555555] block mb-1">API Key</label>
              <div className="flex items-center gap-2">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={editValue}
                  onChange={e => setEditValue(e.target.value)}
                  placeholder="sk-or-v1-..."
                  className="flex-1 bg-[#0d0d0d] border border-[#222222] rounded-md px-3 py-2 text-xs text-[#e8e8e8] outline-none focus:border-[#00e5ff] transition-colors"
                />
                <button onClick={() => setShowKey(!showKey)}
                  className="text-[11px] px-2 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#00e5ff] hover:border-[#00e5ff] transition-all cursor-pointer">
                  {showKey ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleSave} disabled={saving || !editValue.trim()}
                className="text-xs px-4 py-1.5 rounded-md border border-[#00e5ff]/40 text-[#00e5ff] hover:bg-[#00e5ff]/10 hover:border-[#00e5ff] transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button onClick={handleCancel}
                className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                Cancel
              </button>
            </div>
            {saveMsg && (
              <div className={`text-xs ${saveMsg.includes('success') ? 'text-[#00ff41]' : 'text-[#ff004d]'}`}>
                {saveMsg}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <span className="text-xs text-[#555555] block mb-1">Current key</span>
              {keyPreview ? (
                <span className="text-sm text-[#e8e8e8] font-mono">{keyPreview}</span>
              ) : (
                <span className="text-sm text-[#555555] italic">Not configured</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleEdit}
                className="text-xs px-4 py-1.5 rounded-md border border-[#222222] text-[#666666] hover:text-[#00e5ff] hover:border-[#00e5ff] transition-all cursor-pointer">
                {keyPreview ? 'Change' : 'Set Key'}
              </button>
              {keyPreview && !confirmRemove && (
                <button onClick={handleRemove}
                  className="text-xs px-4 py-1.5 rounded-md border border-[#ff004d]/40 text-[#ff004d] hover:bg-[#ff004d]/10 hover:border-[#ff004d] transition-all cursor-pointer">
                  Remove
                </button>
              )}
              {keyPreview && confirmRemove && (
                <span className="flex items-center gap-2">
                  <span className="text-xs text-[#ff004d]">Remove key?</span>
                  <button onClick={handleRemove}
                    className="text-xs px-3 py-1 rounded-md bg-[#ff004d]/20 border border-[#ff004d] text-[#ff004d] hover:bg-[#ff004d]/30 transition-all cursor-pointer">
                    Yes
                  </button>
                  <button onClick={() => setConfirmRemove(false)}
                    className="text-xs px-3 py-1 rounded-md border border-[#222222] text-[#555555] hover:text-[#666666] transition-all cursor-pointer">
                    No
                  </button>
                </span>
              )}
            </div>
            {saveMsg && (
              <div className="text-xs text-[#00ff41]">{saveMsg}</div>
            )}
          </div>
        )}
      </div>

      {/* LLM auto-apply section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="text-xs text-[#888888] font-medium mb-4 uppercase tracking-wider">
          LLM auto-apply
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div>
            <label className="text-xs text-[#555555] block mb-1">Mode</label>
            <select
              value={autoMode}
              onChange={e => setAutoMode(e.target.value as AutoApplySettings['mode'])}
              style={{ colorScheme: 'dark' }}
              className="w-full rounded-md border border-[#222222] bg-[#0d0d0d] px-2 py-1.5 text-xs text-[#e8e8e8] outline-none focus:border-[#ff004d]"
            >
              <option value="off">Off</option>
              <option value="confirm">Ask after run</option>
              <option value="auto">Apply automatically</option>
            </select>
          </div>
          <div>
            <label className="text-xs text-[#555555] block mb-1">Min confidence</label>
            <input
              type="number"
              min={0}
              max={1}
              step="0.05"
              value={autoMinConf}
              onChange={e => setAutoMinConf(e.target.value)}
              className="w-full bg-[#0d0d0d] border border-[#222222] rounded-md px-2 py-1.5 text-xs text-[#e8e8e8] outline-none focus:border-[#ff004d] transition-colors"
            />
          </div>
          <div>
            <label className="text-xs text-[#555555] block mb-1">Max content groups per run</label>
            <input
              type="number"
              min={1}
              max={500}
              step={1}
              value={autoMax}
              onChange={e => setAutoMax(e.target.value)}
              className="w-full bg-[#0d0d0d] border border-[#222222] rounded-md px-2 py-1.5 text-xs text-[#e8e8e8] outline-none focus:border-[#ff004d] transition-colors"
            />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button onClick={handleSaveAutoApply} disabled={savingAuto}
            className="text-xs px-4 py-1.5 rounded-md border border-[#ff004d]/40 text-[#ff004d] hover:bg-[#ff004d]/10 transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
            {savingAuto ? 'Saving...' : 'Save'}
          </button>
          {autoMsg && (
            <span className={`text-[11px] ${autoMsg === 'Saved.' ? 'text-[#00ff41]' : 'text-[#ff004d]'}`}>
              {autoMsg}
            </span>
          )}
        </div>
        <div className="mt-3 text-[10px] leading-relaxed text-[#666666]">
          Applies only high-confidence <span className="text-[#ffd700]">false positive</span> suggestions.
        </div>
      </div>

      {/* LLM usage section */}
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-5">
        <div className="flex items-center justify-between mb-4 gap-3">
          <div className="text-xs text-[#888888] font-medium uppercase tracking-wider">
            LLM usage
          </div>
          <div className="flex items-center gap-1">
            {[7, 30, 90].map(days => (
              <button key={days} onClick={() => setUsageDays(days)}
                className={`text-[10px] px-2 py-1 rounded border transition-all cursor-pointer ${
                  usageDays === days
                    ? 'border-[#00e5ff] text-[#00e5ff]'
                    : 'border-[#222222] text-[#555555] hover:text-[#888888]'
                }`}>
                {days}d
              </button>
            ))}
          </div>
        </div>

        {usage ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
              <UsageTotal label="Today" usage={usage.totals.today} />
              <UsageTotal label="7 days" usage={usage.totals.days_7} />
              <UsageTotal label="30 days" usage={usage.totals.days_30} />
              <UsageTotal label="All time" usage={usage.totals.all} />
            </div>

            {usage.totals.all.unknown_cost_calls > 0 && (
              <div className="text-[11px] text-[#ffd700]/80"
                title="Costs come only from OpenRouter's usage.cost; they are never estimated.">
                {usage.totals.all.unknown_cost_calls.toLocaleString()} call(s) did not return a cost.
                Known totals are lower bounds.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5 border-t border-[#222222] pt-4">
              <UsageTable title={`By feature (${usage.window_days}d)`}
                rows={usage.features}
                label={name => FEATURE_LABELS[name] || name} />
              <UsageTable title={`By model (${usage.window_days}d)`}
                rows={usage.models}
                label={name => name || 'unknown'} />
            </div>

            <div className="border-t border-[#222222] pt-4">
              <div className="text-[11px] text-[#666666] uppercase tracking-wider mb-2">
                Monthly budget warning
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-[#555555]">$</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={budgetInput}
                  onChange={e => setBudgetInput(e.target.value)}
                  placeholder="No limit"
                  className="w-28 bg-[#0d0d0d] border border-[#222222] rounded-md px-2 py-1 text-xs text-[#e8e8e8] outline-none focus:border-[#ffd700] transition-colors"
                />
                <button onClick={handleSaveBudget} disabled={savingBudget}
                  className="text-[11px] px-2.5 py-1 rounded-md border border-[#ffd700]/40 text-[#ffd700] hover:bg-[#ffd700]/10 transition-all disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  {savingBudget ? 'Saving...' : 'Save'}
                </button>
                <span className="text-[11px] text-[#666666]">
                  Tracked this month: {formatUsd(usage.budget.month_cost_usd)}
                  {usage.budget.monthly_budget_usd
                    ? ` of $${usage.budget.monthly_budget_usd.toFixed(2)} (${usage.budget.percent}%)`
                    : ''}
                </span>
              </div>
              {budgetMsg && <div className="text-[11px] text-[#00ff41] mt-1.5">{budgetMsg}</div>}
              {usage.budget.warn && (
                <div className="text-[11px] text-[#ffd700] mt-1.5">
                  Monthly tracked spend is at {usage.budget.percent}% of the warning threshold.
                  {usage.budget.month_unknown_cost_calls > 0 && ' Some calls did not report a cost, so spend may be higher.'}
                  {' '}Runs are never blocked.
                </div>
              )}
              <div className="text-[10px] text-[#555555] mt-1">
                Warning only. Leave blank to disable.
              </div>
            </div>

            <div className="border-t border-[#222222] pt-4">
              <div className="text-[11px] text-[#666666] uppercase tracking-wider mb-2">
                Recent runs
              </div>
              {usage.runs.length === 0 ? (
                <div className="text-xs text-[#555555]">No LLM runs in this period.</div>
              ) : (
                <div className="space-y-1">
                  {usage.runs.slice(0, 10).map(run => {
                    const cost = usageCostLabel(run)
                    return (
                      <div key={`${run.run_id}-${run.feature}`}
                        className="flex items-baseline gap-3 text-xs">
                        <span className="text-[#555555] whitespace-nowrap">
                          {new Date(run.started_at).toLocaleString()}
                        </span>
                        <span className="text-[#c8c8c8] flex-1 truncate">
                          {FEATURE_LABELS[run.feature] || run.feature}
                        </span>
                        <span className="text-[#555555] tabular-nums">{run.calls} calls</span>
                        <span className="text-[#777777] tabular-nums">{formatTokens(run.total_tokens)}</span>
                        <span className={`tabular-nums ${cost.partial ? 'text-[#ffd700]' : 'text-[#00ff41]'}`} title={cost.title}>
                          {cost.text}
                        </span>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="text-xs text-[#555555]">Loading...</div>
        )}
      </div>
    </div>
  )
}