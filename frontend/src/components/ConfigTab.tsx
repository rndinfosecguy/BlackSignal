import { useEffect, useRef, useState } from 'react'
import { lockScroll } from '../lib/scrollLock'
import { useFocusTrap } from '../lib/useFocusTrap'
import { usageCostLabel, formatUsd, formatTokens } from '../lib/utils'
import type { LlmUsageTotals } from '../lib/utils'
import ModelInput from './ModelInput'
import LoadingState from '../ui/LoadingState'
import UsersTab from './UsersTab'
import AdminAuditTab from './AdminAuditTab'

const MODEL_OPTIONS = [
  { id: 'deepseek/deepseek-v4.1-flash-1017', label: 'DeepSeek V4.1 Flash' },
  { id: 'z-ai/glm-5.3-flash', label: 'GLM 5.3 Flash' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5' },
  { id: 'openai/gpt-5-nano', label: 'GPT-5 Nano' },
  { id: 'meta-llama/llama-3.3-70b-instruct', label: 'Llama 3.3 70B' },
]

interface DbStats {
  db_size_bytes: number
  paste_count: number
  raw_pastes_size_bytes: number
  raw_files_total: number
  indexable_files_count: number
  triage_events_count?: number
  triage_audit_retention_days?: number
  admin_audit_events_count?: number
  admin_audit_retention_days?: number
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
  const color = low ? 'var(--color-accent)' : warn ? 'var(--color-warning)' : 'var(--color-success)'
  const inodesLow = disk.inodes_total > 0 && disk.inodes_free < 1000

  return (
    <div title={hint}>
      <div className="flex items-baseline justify-between mb-1.5">
        <div className="text-meta text-subtle">{label}</div>
        <div className="text-label" style={{ color: low || inodesLow ? 'var(--color-accent)' : warn ? 'var(--color-warning)' : 'var(--color-subtle)' }}>
          {disk.free_percent.toFixed(1)}% free
        </div>
      </div>
      <div className="h-1.5 rounded-full bg-line overflow-hidden">
        <div className="h-full rounded-full transition-all" style={{ width: `${usedPct}%`, backgroundColor: color }} />
      </div>
      <div className="mt-1.5 flex flex-wrap justify-between gap-x-3 gap-y-1 text-label text-subtle">
        <span>
          <span className="text-ink">{formatBytes(disk.free_bytes)}</span> free of {formatBytes(disk.total_bytes)}
        </span>
        {disk.inodes_total > 0 && (
          <span className={inodesLow ? 'text-accent' : undefined}>
            {disk.inodes_free.toLocaleString()} inodes free
          </span>
        )}
      </div>
      {(low || inodesLow) && (
        <div className="mt-1 text-label text-accent">
          {low ? 'Low disk space - reindexing or writes may fail.' : 'Low inode space - creating files may fail.'}
        </div>
      )}
      {warn && (
        <div className="mt-1 text-label text-warning/80">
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
  fast_purge?: boolean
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

type SettingsTab = 'maintenance' | 'storage' | 'llm' | 'users' | 'audit'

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
      <div className="text-meta text-subtle mb-1">{label}</div>
      <div className={`text-body ${cost.partial ? 'text-warning' : 'text-ink'}`} title={cost.title}>
        {cost.text}
      </div>
      <div className="text-label text-subtle mt-0.5">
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
      <div className="text-label text-subtle uppercase tracking-[0.08em] mb-2">{title}</div>
      <div className="space-y-1">
        {rows.map(row => {
          const cost = usageCostLabel(row)
          return (
            <div key={row.name} className="grid grid-cols-[1fr_auto_auto_auto] items-baseline gap-3 text-meta">
              <span className="text-ink truncate" title={label(row.name)}>{label(row.name)}</span>
              <span className="text-subtle text-right tabular-nums">{row.calls}</span>
              <span className="text-subtle text-right tabular-nums">{formatTokens(row.total_tokens)}</span>
              <span className={`text-right tabular-nums ${cost.partial ? 'text-warning' : 'text-success'}`} title={cost.title}>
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
  onFastPurgeStarted?: () => void
}

export default function ConfigTab({ onReindex, onFastPurgeStarted, currentUsername = '' }: Props & { currentUsername?: string }) {
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('maintenance')
  const reindexModalRef = useRef<HTMLDivElement | null>(null)
  const [dbStats, setDbStats] = useState<DbStats | null>(null)
  const [indexerInfo, setIndexerInfo] = useState<IndexerInfo | null>(null)
  const [lastReindex, setLastReindex] = useState<LastReindex | null>(null)
  const [keyPreview, setKeyPreview] = useState('')
  const [reportModel, setReportModel] = useState('')
  const [triageModel, setTriageModel] = useState('')
  const [modelsMsg, setModelsMsg] = useState<string | null>(null)
  const [savingModels, setSavingModels] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<string | null>(null)
  const [confirmRemove, setConfirmRemove] = useState(false)
  const [confirmReindex, setConfirmReindex] = useState<string | null>(null)
  const [confirmFastPurge, setConfirmFastPurge] = useState(false)
  const [fastPurgeInput, setFastPurgeInput] = useState('')
  const [fastPurgeError, setFastPurgeError] = useState<string | null>(null)
  const [fastPurging, setFastPurging] = useState(false)
  const fastPurgeRef = useRef<HTMLDivElement | null>(null)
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
  const [adminRetentionInput, setAdminRetentionInput] = useState('0')
  const [adminRetentionMsg, setAdminRetentionMsg] = useState<string | null>(null)
  const [savingAdminRetention, setSavingAdminRetention] = useState(false)

  useEffect(() => {
    fetch('/api/db-stats')
      .then(r => r.json())
      .then((d: DbStats) => {
        setDbStats(d)
        setRetentionInput(String(d.triage_audit_retention_days ?? 0))
        setAdminRetentionInput(String(d.admin_audit_retention_days ?? 0))
      })
      .catch(() => {})
    fetch('/api/llm/key')
      .then(r => r.json())
      .then(d => setKeyPreview(d.key_preview || ''))
      .catch(() => {})
    fetch('/api/llm/config')
      .then(r => r.json())
      .then(d => {
        setReportModel(d.report_model || '')
        setTriageModel(d.triage_model || '')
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

  // Indexer state changes at runtime (reindex runs, interval changes) - keep the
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

  useFocusTrap(reindexModalRef, !!confirmReindex)
  useFocusTrap(fastPurgeRef, confirmFastPurge)

  // Lock background scrolling while the reindex confirmation is open.
  useEffect(() => {
    if (!confirmReindex) return
    return lockScroll()
  }, [confirmReindex])

  useEffect(() => {
    if (!confirmFastPurge) return
    return lockScroll()
  }, [confirmFastPurge])

  const handleFastPurge = async () => {
    if (fastPurgeInput !== 'PURGE' || fastPurging) return
    setFastPurging(true)
    setFastPurgeError(null)
    try {
      const res = await fetch('/api/purge/fast', { method: 'POST' })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        setFastPurgeError(body.detail || `Request failed (HTTP ${res.status})`)
        setFastPurging(false)
        return
      }
      // The backend exits and restarts. Hand control to the app-level
      // countdown, which reloads the page when the backend answers.
      onFastPurgeStarted?.()
    } catch {
      setFastPurgeError('The backend did not accept the request')
      setFastPurging(false)
    }
  }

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

  const handleSaveModels = async () => {
    if (savingModels) return
    setSavingModels(true)
    setModelsMsg(null)
    try {
      const res = await fetch('/api/llm/models', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          report_model: reportModel.trim(),
          triage_model: triageModel.trim(),
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.detail || 'Save failed')
      setReportModel(data.report_model || '')
      setTriageModel(data.triage_model || '')
      setModelsMsg('Saved')
      setTimeout(() => setModelsMsg(null), 3000)
    } catch (e: unknown) {
      setModelsMsg(e instanceof Error ? e.message : 'Failed to save models')
    } finally {
      setSavingModels(false)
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

  const handleSaveAdminRetention = async () => {
    const days = parseInt(adminRetentionInput, 10)
    if (!Number.isFinite(days) || days < 0) {
      setAdminRetentionMsg('Enter 0 to keep forever, or a positive number of days.')
      return
    }
    setSavingAdminRetention(true)
    setAdminRetentionMsg(null)
    try {
      const res = await fetch('/api/admin/audit/retention', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ retention_days: days }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.detail || 'Failed to save retention')
      setDbStats(prev => prev ? {
        ...prev,
        admin_audit_events_count: data.events,
        admin_audit_retention_days: data.retention_days,
      } : prev)
      setAdminRetentionInput(String(data.retention_days))
      setAdminRetentionMsg(data.pruned > 0
        ? `Saved. Pruned ${data.pruned} old event${data.pruned === 1 ? '' : 's'}.`
        : 'Saved.')
      setTimeout(() => setAdminRetentionMsg(null), 4000)
    } catch (e: unknown) {
      setAdminRetentionMsg(e instanceof Error ? e.message : 'Failed to save retention')
    } finally {
      setSavingAdminRetention(false)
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

  const settingsTabs: { id: SettingsTab; label: string }[] = [
    { id: 'maintenance', label: 'Maintenance' },
    { id: 'storage', label: 'Storage' },
    { id: 'llm', label: 'LLM' },
    { id: 'users', label: 'Users' },
    { id: 'audit', label: 'Audit' },
  ]

  const handleSettingsTabKey = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(e.key)) return
    e.preventDefault()
    let next = index
    if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') next = (index - 1 + settingsTabs.length) % settingsTabs.length
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (index + 1) % settingsTabs.length
    if (e.key === 'Home') next = 0
    if (e.key === 'End') next = settingsTabs.length - 1
    setSettingsTab(settingsTabs[next].id)
    const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[next]?.focus()
  }

  return (
    <>
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[180px_minmax(0,1fr)]">
        <nav role="tablist" aria-label="Settings"
          className="flex gap-1 overflow-x-auto rounded-panel border border-line bg-surface p-1 lg:sticky lg:top-4 lg:flex-col lg:self-start lg:overflow-visible">
          {settingsTabs.map((tab, index) => {
            const active = settingsTab === tab.id
            return (
              <button key={tab.id} role="tab" aria-selected={active} tabIndex={active ? 0 : -1}
                onClick={() => setSettingsTab(tab.id)}
                onKeyDown={e => handleSettingsTabKey(e, index)}
                className={`flex shrink-0 items-center gap-2 rounded-control px-3 py-2 text-left text-meta transition-colors cursor-pointer ${
                  active ? 'bg-raised text-ink' : 'text-muted hover:bg-raised hover:text-ink'
                }`}>
                <span className={`h-1.5 w-1.5 rounded-full ${active ? 'bg-accent' : 'bg-transparent'}`} />
                {tab.label}
              </button>
            )
          })}
        </nav>

        <div role="tabpanel" aria-label={settingsTabs.find(t => t.id === settingsTab)?.label || 'Settings'}
          className="min-w-0">
          {settingsTab === 'maintenance' && (
            <div className="divide-y divide-line rounded-panel border border-line bg-surface">
      {/* Indexing section */}
      <div className="p-4 lg:p-5">
        <div className="text-label font-medium mb-4 uppercase tracking-[0.08em] text-subtle">
          Indexing
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div>
            <div className="text-meta text-subtle mb-1">Auto-index interval</div>
            {editingInterval ? (
              <div className="space-y-1">
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min={1}
                    step="0.5"
                    value={intervalValue}
                    onChange={e => setIntervalValue(e.target.value)}
                    className="w-20 bg-bg border border-line rounded-control px-2 py-1 text-meta text-ink outline-none focus:border-accent transition-colors"
                  />
                  <span className="text-meta text-subtle">hours</span>
                </div>
                <div className="flex items-center gap-1.5 mt-1">
                  <button onClick={handleSaveInterval}
                    className="min-h-7 text-label px-2 py-1 rounded-control border border-accent/40 text-accent hover:bg-accent/10 transition-all cursor-pointer">
                    Save
                  </button>
                  <button onClick={handleCancelInterval}
                    className="min-h-7 text-label px-2 py-1 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
                {intervalError && <div className="text-meta text-accent">{intervalError}</div>}
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-body text-ink">
                  {indexerInfo ? fmtInterval(indexerInfo.interval_seconds) : '...'}
                </span>
                <button onClick={handleEditInterval}
                  className="min-h-7 text-label px-1.5 py-0.5 rounded border border-line text-subtle hover:text-accent hover:border-accent transition-all cursor-pointer">
                  Edit
                </button>
              </div>
            )}
          </div>
          <div>
            <div className="text-meta text-subtle mb-1">Next auto index</div>
            <div className="text-body text-ink">
              {indexerInfo ? fmtNextRun(indexerInfo.next_run) : '...'}
            </div>
          </div>
          <div>
            <div className="text-meta text-subtle mb-1">Last result</div>
            <div className="text-body text-ink">
              {lastReindex ? (
                <span>
                  <span className="text-info">{lastReindex.indexed}</span> new,{' '}
                  <span className="text-accent">{lastReindex.deleted}</span> deleted
                  {lastReindex.skipped > 0 && <span>, <span className="text-warning">{lastReindex.skipped}</span> skipped</span>}
                </span>
              ) : (
                <span className="text-subtle">Not yet indexed</span>
              )}
            </div>
          </div>
          <div>
            <div className="text-meta text-subtle mb-1"
              title="Files discovered under raw_pastes during the last successful index run. Includes files skipped as too small (<32 bytes), so it can be higher than the number of pastes in the database.">
              Files scanned (last run)
            </div>
            <div className="text-body text-ink">
              {lastReindex ? lastReindex.total.toLocaleString() : '...'}
              {lastReindex?.finished_at && (
                <span className="text-label text-subtle ml-1.5" title={lastReindex.finished_at}>
                  &middot; {fmtAgo(lastReindex.finished_at)}
                </span>
              )}
            </div>
          </div>
        </div>
        {lastReindex?.last_error && (
          <div className="text-meta text-accent mt-3 truncate"
            title={lastReindex.last_error}>
            Last index run failed{lastReindex.last_error_at ? ` (${fmtAgo(lastReindex.last_error_at)})` : ''}: {lastReindex.last_error}
          </div>
        )}
      </div>

      {/* Reindex section */}
      <div className="p-4 lg:p-5">
        <div className="text-label font-medium mb-4 uppercase tracking-[0.08em] text-subtle">
          Reindex
        </div>
        <div className="space-y-3">
          <div onClick={() => handleReindex('standard')}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                handleReindex('standard')
              }
            }}
            role="button"
            tabIndex={0}
            aria-label="Start standard reindex"
            className="flex items-center justify-between p-4 rounded-panel border border-line cursor-pointer hover:bg-info/5 focus-visible:bg-info/5 transition-all">
            <div>
              <div className="text-body font-medium text-info">Standard reindex</div>
              <div className="text-meta text-subtle mt-1">200K limit per file - quick, respects size limits</div>
            </div>
            <span className="text-info text-lg">▶</span>
          </div>

          <details className="border border-line rounded-panel p-4 open:border-warning">
            <summary className="text-body font-medium text-warning cursor-pointer">Comprehensive reindex</summary>
            <div className="mt-3 text-meta text-subtle leading-relaxed">
              Disables the file size limit and scans the full content of every paste.
              The additional detections depend on your data - pastes with many large files
              will benefit more. It can take significantly longer; for large datasets it
              could take hours.
            </div>
            <button onClick={() => handleReindex('comprehensive')}
              className="w-full mt-3 text-body px-4 py-2 rounded-control border border-warning text-warning hover:bg-warning/5 transition-all cursor-pointer">
              Start comprehensive reindex
            </button>
          </details>

          <details className="border border-line rounded-panel p-4">
            <summary className="text-body font-medium text-accent cursor-pointer">Purge & reindex</summary>
            <div className="mt-3 text-meta text-accent/80 leading-relaxed">
              Permanently deletes all indexed data from the database and starts a
              fresh reindex from scratch. This cannot be undone. Only use this if
              you want to completely rebuild the index.
            </div>
            <button onClick={() => handleReindex('purge')}
              className="w-full mt-3 text-body px-4 py-2 rounded-control border border-accent text-accent hover:bg-accent/5 transition-all cursor-pointer">
              Execute purge
            </button>
          </details>

          {indexerInfo?.fast_purge && (
            <details className="border border-line rounded-panel p-4">
              <summary className="text-body font-medium text-accent cursor-pointer">
                Fast purge (large databases)
              </summary>
              <div className="mt-3 text-meta text-accent/80 leading-relaxed">
                Deletes the database file and restarts the backend, then reindexes
                from scratch. This avoids the table-drop traversal that can take
                minutes on multi-gigabyte databases. The app is unavailable for a
                few seconds. Settings, reports, accounts and audit history are kept.
              </div>
              <button onClick={() => {
                  setFastPurgeInput('')
                  setFastPurgeError(null)
                  setConfirmFastPurge(true)
                }}
                className="w-full mt-3 text-body px-4 py-2 rounded-control border border-accent text-accent hover:bg-accent/5 transition-all cursor-pointer">
                Fast purge and restart
              </button>
            </details>
          )}
        </div>
      </div>

            </div>
          )}
          {settingsTab === 'storage' && (
            <div className="divide-y divide-line rounded-panel border border-line bg-surface">
      {/* Database section */}
      <div className="p-4 lg:p-5">
        <div className="text-label font-medium mb-4 uppercase tracking-[0.08em] text-subtle">
          Database
        </div>
        {dbStats ? (
          <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
            <div>
              <div className="text-meta text-subtle mb-1">Database file size</div>
              <div className="text-body text-ink">{fmt(dbStats.db_size_bytes)}</div>
            </div>
            <div>
              <div className="text-meta text-subtle mb-1">Indexed pastes</div>
              <div className="text-body text-ink">{dbStats.paste_count.toLocaleString()}</div>
            </div>
            <div>
              <div className="text-meta text-subtle mb-1">Raw pastes size</div>
              <div className="text-body text-ink">{fmt(dbStats.raw_pastes_size_bytes)}</div>
            </div>
            <div>
              <div className="text-meta text-subtle mb-1"
                title="Regular files directly inside each source folder - the files the indexer will scan.">
                Indexable files
              </div>
              <div className="text-body text-ink">{dbStats.indexable_files_count.toLocaleString()}</div>
              {lastReindex && typeof lastReindex.total === 'number' && (() => {
                const delta = dbStats.indexable_files_count - lastReindex.total
                if (delta === 0) return null
                return (
                  <div className={`text-label mt-0.5 ${delta > 0 ? 'text-warning' : 'text-subtle'}`}
                    title="Difference between the live file count and the last index run's scan count.">
                    {delta > 0 ? '+' : ''}{delta.toLocaleString()} since last run
                  </div>
                )
              })()}
            </div>
            <div>
              <div className="text-meta text-subtle mb-1"
                title="All files under raw_pastes, recursively - including nested folders and files outside source folders, which the indexer ignores.">
                Files on disk (recursive)
              </div>
              <div className="text-body text-ink">{dbStats.raw_files_total.toLocaleString()}</div>
            </div>
          </div>
          {dbStats.raw_files_total > dbStats.indexable_files_count && (
            <div className="text-meta text-warning/80 mt-3"
              title="Files nested in subfolders or placed directly in raw_pastes/ are not indexed. Only files directly inside a source folder are scanned.">
              {(dbStats.raw_files_total - dbStats.indexable_files_count).toLocaleString()} file(s) won't be indexed (nested or outside source folders)
            </div>
          )}
          {(dbStats.data_disk || dbStats.temp_disk) && (
            <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 border-t border-line pt-4">
              <DiskMeter label="Data volume" hint="Filesystem behind the database and report archive."
                disk={dbStats.data_disk} />
              <DiskMeter label="Container temp" hint="Filesystem used for SQLite temporary sort files."
                disk={dbStats.temp_disk} />
            </div>
          )}
          <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-4 border-t border-line pt-4">
            <div>
              <div className="text-meta text-subtle mb-1"
                title="Audit rows are kept when a paste is deleted or purged, and labelled historical in Triage Activity.">
                Triage audit events
              </div>
              <div className="text-body text-ink">
                {(dbStats.triage_events_count ?? 0).toLocaleString()}
              </div>
              <div className="text-label text-subtle mt-1">
                Historical events survive paste deletion and purge.
              </div>
            </div>
            <div>
              <div className="text-meta text-subtle mb-1"
                title="Administrative and security actions. These rows also survive fast and offline purge.">
                Admin audit events
              </div>
              <div className="text-body text-ink">
                {(dbStats.admin_audit_events_count ?? 0).toLocaleString()}
              </div>
              <div className="text-label text-subtle mt-1">
                Includes user, LLM, settings and purge actions.
              </div>
            </div>
            <div>
              <div className="text-meta text-subtle mb-1">Triage audit retention</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={retentionInput}
                  onChange={e => setRetentionInput(e.target.value)}
                  className="w-24 bg-bg border border-line rounded-control px-2 py-1 text-meta text-ink outline-none focus:border-accent transition-colors"
                />
                <span className="text-meta text-subtle">days</span>
                <button onClick={handleSaveRetention} disabled={savingRetention}
                  className="min-h-7 text-label px-2.5 py-1 rounded-control border border-info/40 text-info hover:bg-info/10 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                  {savingRetention ? 'Saving...' : 'Save'}
                </button>
              </div>
              <div className="text-label text-subtle mt-1">
                0 keeps events forever. Pruning runs after index runs.
              </div>
              {retentionMsg && <div className="text-label text-success mt-1">{retentionMsg}</div>}
            </div>
            <div>
              <div className="text-meta text-subtle mb-1">Admin audit retention</div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={0}
                  step={1}
                  value={adminRetentionInput}
                  onChange={e => setAdminRetentionInput(e.target.value)}
                  className="w-24 bg-bg border border-line rounded-control px-2 py-1 text-meta text-ink outline-none focus:border-accent transition-colors"
                />
                <span className="text-meta text-subtle">days</span>
                <button onClick={handleSaveAdminRetention} disabled={savingAdminRetention}
                  className="min-h-7 text-label px-2.5 py-1 rounded-control border border-info/40 text-info hover:bg-info/10 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                  {savingAdminRetention ? 'Saving...' : 'Save'}
                </button>
              </div>
              <div className="text-label text-subtle mt-1">
                0 keeps events forever. Default is 0. Pruning runs after index runs.
              </div>
              {adminRetentionMsg && <div className="text-label text-success mt-1">{adminRetentionMsg}</div>}
            </div>
          </div>
          </>
        ) : (
          <LoadingState inline label="Loading storage stats..." />
        )}
      </div>

            </div>
          )}
          {settingsTab === 'llm' && (
            <div className="divide-y divide-line rounded-panel border border-line bg-surface">
      {/* OpenRouter API Key section */}
      <div className="p-4 lg:p-5">
        <div className="text-label font-medium mb-4 uppercase tracking-[0.08em] text-subtle">
          OpenRouter API Key
        </div>

        {editing ? (
          <div className="space-y-3">
            <div>
              <label className="text-meta text-subtle block mb-1">API Key</label>
              <div className="flex items-center gap-2">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={editValue}
                  onChange={e => setEditValue(e.target.value)}
                  placeholder="sk-or-v1-..."
                  className="flex-1 bg-bg border border-line rounded-control px-3 py-2 text-meta text-ink outline-none focus:border-accent transition-colors"
                />
                <button onClick={() => setShowKey(!showKey)}
                  className="text-label px-2 py-1.5 rounded-control border border-line text-subtle hover:text-info hover:border-info transition-all cursor-pointer">
                  {showKey ? 'Hide' : 'Show'}
                </button>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleSave} disabled={saving || !editValue.trim()}
                className="min-h-7 text-meta px-4 py-1.5 rounded-control border border-info/40 text-info hover:bg-info/10 hover:border-info transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                {saving ? 'Saving...' : 'Save'}
              </button>
              <button onClick={handleCancel}
                className="min-h-7 text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                Cancel
              </button>
            </div>
            {saveMsg && (
              <div className={`text-meta ${saveMsg.includes('success') ? 'text-success' : 'text-accent'}`}>
                {saveMsg}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <div>
              <span className="text-meta text-subtle block mb-1">Current key</span>
              {keyPreview ? (
                <span className="text-body text-ink font-mono">{keyPreview}</span>
              ) : (
                <span className="text-body text-subtle italic">Not configured</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button onClick={handleEdit}
                className="min-h-7 text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-info hover:border-info transition-all cursor-pointer">
                {keyPreview ? 'Change' : 'Set Key'}
              </button>
              {keyPreview && !confirmRemove && (
                <button onClick={handleRemove}
                  className="min-h-7 text-meta px-4 py-1.5 rounded-control border border-accent/40 text-accent hover:bg-accent/10 hover:border-accent transition-all cursor-pointer">
                  Remove
                </button>
              )}
              {keyPreview && confirmRemove && (
                <span className="flex items-center gap-2">
                  <span className="text-meta text-accent">Remove key?</span>
                  <button onClick={handleRemove}
                    className="min-h-7 text-meta px-3 py-1 rounded-control bg-accent/20 border border-accent text-accent hover:bg-accent/30 transition-all cursor-pointer">
                    Yes
                  </button>
                  <button onClick={() => setConfirmRemove(false)}
                    className="text-meta px-3 py-1 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                    No
                  </button>
                </span>
              )}
            </div>
            {saveMsg && (
              <div className="text-meta text-success">{saveMsg}</div>
            )}
          </div>
        )}
      </div>

      {/* Models section */}
      <div className="p-4 lg:p-5">
        <div className="text-label font-medium mb-4 uppercase tracking-[0.08em] text-subtle">
          Models
        </div>
        <div className="space-y-3">
          <div>
            <label htmlFor="report-model" className="text-meta text-subtle block mb-1">
              Report and single-paste analysis
            </label>
            <ModelInput
              id="report-model"
              value={reportModel}
              onChange={setReportModel}
              options={MODEL_OPTIONS}
              placeholder="deepseek/deepseek-v4.1-flash-1017"
            />
          </div>
          <div>
            <label htmlFor="triage-model" className="text-meta text-subtle block mb-1">
              Triage suggestions
            </label>
            <ModelInput
              id="triage-model"
              value={triageModel}
              onChange={setTriageModel}
              options={MODEL_OPTIONS}
              placeholder="deepseek/deepseek-v4.1-flash-1017"
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={handleSaveModels}
              disabled={savingModels || !reportModel.trim() || !triageModel.trim()}
              className="min-h-7 text-meta px-4 py-1.5 rounded-control border border-info/40 text-info transition-all hover:border-info hover:bg-info/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
              {savingModels ? 'Saving...' : 'Save models'}
            </button>
            <span className="text-label text-subtle">
              Triage uses reasoning off; reports use low reasoning.
            </span>
          </div>
          {modelsMsg && (
            <div className={`text-meta ${modelsMsg === 'Saved' ? 'text-success' : 'text-accent'}`}>
              {modelsMsg}
            </div>
          )}
        </div>
      </div>

      {/* LLM usage section */}
      <div className="p-4 lg:p-5">
        <div className="flex items-center justify-between mb-4 gap-3">
          <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle">
            LLM usage
          </div>
          <div className="flex items-center gap-1">
            {[7, 30, 90].map(days => (
              <button key={days} onClick={() => setUsageDays(days)}
                className={`text-label px-2 py-1 rounded border transition-all cursor-pointer ${
                  usageDays === days
                    ? 'border-info text-info'
                    : 'border-line text-subtle hover:text-muted'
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
              <div className="text-label text-warning/80"
                title="Costs come only from OpenRouter's usage.cost; they are never estimated.">
                {usage.totals.all.unknown_cost_calls.toLocaleString()} call(s) did not return a cost.
                Known totals are lower bounds.
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-8 gap-y-5 border-t border-line pt-4">
              <UsageTable title={`By feature (${usage.window_days}d)`}
                rows={usage.features}
                label={name => FEATURE_LABELS[name] || name} />
              <UsageTable title={`By model (${usage.window_days}d)`}
                rows={usage.models}
                label={name => name || 'unknown'} />
            </div>

            <div className="border-t border-line pt-4">
              <div className="text-label text-subtle uppercase tracking-[0.08em] mb-2">
                Monthly budget warning
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-meta text-subtle">$</span>
                <input
                  type="number"
                  min={0}
                  step="0.01"
                  value={budgetInput}
                  onChange={e => setBudgetInput(e.target.value)}
                  placeholder="No limit"
                  className="w-28 bg-bg border border-line rounded-control px-2 py-1 text-meta text-ink outline-none focus:border-accent transition-colors"
                />
                <button onClick={handleSaveBudget} disabled={savingBudget}
                  className="min-h-7 text-label px-2.5 py-1 rounded-control border border-warning/40 text-warning hover:bg-warning/10 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                  {savingBudget ? 'Saving...' : 'Save'}
                </button>
                <span className="text-label text-subtle">
                  Tracked this month: {formatUsd(usage.budget.month_cost_usd)}
                  {usage.budget.monthly_budget_usd
                    ? ` of $${usage.budget.monthly_budget_usd.toFixed(2)} (${usage.budget.percent}%)`
                    : ''}
                </span>
              </div>
              {budgetMsg && <div className="text-label text-success mt-1.5">{budgetMsg}</div>}
              {usage.budget.warn && (
                <div className="text-label text-warning mt-1.5">
                  Monthly tracked spend is at {usage.budget.percent}% of the warning threshold.
                  {usage.budget.month_unknown_cost_calls > 0 && ' Some calls did not report a cost, so spend may be higher.'}
                  {' '}Runs are never blocked.
                </div>
              )}
              <div className="text-label text-subtle mt-1">
                Warning only. Leave blank to disable.
              </div>
            </div>

            <div className="border-t border-line pt-4">
              <div className="text-label text-subtle uppercase tracking-[0.08em] mb-2">
                Recent runs
              </div>
              {usage.runs.length === 0 ? (
                <div className="text-meta text-subtle">No LLM runs in this period.</div>
              ) : (
                <div className="space-y-1">
                  {usage.runs.slice(0, 10).map(run => {
                    const cost = usageCostLabel(run)
                    return (
                      <div key={`${run.run_id}-${run.feature}`}
                        className="flex items-baseline gap-3 text-meta">
                        <span className="text-subtle whitespace-nowrap">
                          {new Date(run.started_at).toLocaleString()}
                        </span>
                        <span className="text-ink flex-1 truncate">
                          {FEATURE_LABELS[run.feature] || run.feature}
                        </span>
                        <span className="text-subtle tabular-nums">{run.calls} calls</span>
                        <span className="text-subtle tabular-nums">{formatTokens(run.total_tokens)}</span>
                        <span className={`tabular-nums ${cost.partial ? 'text-warning' : 'text-success'}`} title={cost.title}>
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
          <LoadingState inline label="Loading LLM usage..." />
        )}
      </div>            </div>
          )}
          {settingsTab === 'users' && <UsersTab currentUsername={currentUsername} />}
          {settingsTab === 'audit' && <AdminAuditTab />}
        </div>
      </div>

      {/* Reindex confirmation modal */}
      {confirmReindex && (
        <div onClick={() => setConfirmReindex(null)}
          className="fixed inset-0 z-40 flex items-center justify-center bg-bg/70 p-4">
          <div ref={reindexModalRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Reindex confirmation"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-modal border border-line bg-surface p-6 text-center focus:outline-none focus-visible:outline-none">
            {(() => {
              const mode = confirmReindex
              const accent = mode === 'purge' ? 'var(--color-accent)' : mode === 'comprehensive' ? 'var(--color-warning)' : 'var(--color-info)'
              const title = mode === 'purge' ? 'Purge all data?' : mode === 'comprehensive' ? 'Comprehensive reindex?' : 'Standard reindex?'
              const desc = mode === 'purge'
                ? 'All indexed data will be permanently deleted. A fresh reindex will start from scratch.'
                : mode === 'comprehensive'
                  ? 'All large files will be re-scanned without size limits. This may take a long time.'
                  : 'Only new paste files will be indexed. Already indexed files are skipped.'
              return (
                <>
                <div className="text-body font-medium mb-3" style={{ color: accent }}>{title}</div>
                <div className="text-meta text-subtle mb-5">{desc}</div>
                <div className="flex items-center gap-3 justify-center">
                  <button onClick={() => triggerReindex(mode)}
                    className="text-body px-5 py-2 rounded-control transition-all cursor-pointer"
                    style={{ border: `1px solid ${accent}`, color: accent, backgroundColor: 'transparent' }}>
                    Yes, start reindex
                  </button>
                  <button onClick={() => setConfirmReindex(null)}
                    className="text-meta px-4 py-1.5 rounded-control border border-line text-subtle hover:text-ink transition-all cursor-pointer">
                    Cancel
                  </button>
                </div>
                </>
              )
            })()}
          </div>
        </div>
      )}

      {/* Fast purge confirmation modal */}
      {confirmFastPurge && (
        <div onClick={() => { if (!fastPurging) setConfirmFastPurge(false) }}
          className="fixed inset-0 z-40 flex items-center justify-center bg-bg/70 p-4">
          <div ref={fastPurgeRef} tabIndex={-1} role="dialog" aria-modal="true"
            aria-label="Fast purge confirmation"
            onClick={e => e.stopPropagation()}
            className="w-full max-w-sm rounded-modal border border-line bg-surface p-6 focus:outline-none focus-visible:outline-none">
            <div className="text-body font-medium mb-3" style={{ color: 'var(--color-accent)' }}>
              Fast purge and restart?
            </div>
            <div className="text-meta text-subtle mb-4 leading-relaxed">
              This deletes the database file and restarts the backend. The app is
              unavailable for a few seconds, then reindexes from scratch. Settings,
              reports, accounts and audit history are kept. Type{' '}
              <span className="font-medium text-ink">PURGE</span> to confirm.
            </div>
            <input
              value={fastPurgeInput}
              onChange={e => setFastPurgeInput(e.target.value)}
              disabled={fastPurging}
              autoFocus
              placeholder="PURGE"
              aria-label="Type PURGE to confirm"
              className="w-full rounded-control border border-line bg-bg px-3 py-2 text-body text-ink outline-none transition-colors focus:border-accent disabled:opacity-60"
            />
            {fastPurgeError && (
              <div role="alert" className="mt-2 text-label text-accent">{fastPurgeError}</div>
            )}
            <div className="mt-4 flex items-center justify-end gap-2">
              <button onClick={() => setConfirmFastPurge(false)} disabled={fastPurging}
                className="rounded-control px-2.5 py-1.5 text-meta text-subtle transition-colors hover:text-ink disabled:opacity-40 cursor-pointer">
                Cancel
              </button>
              <button onClick={handleFastPurge}
                disabled={fastPurgeInput !== 'PURGE' || fastPurging}
                className="min-h-7 rounded-control bg-accent px-3.5 py-1.5 text-meta font-medium text-bg transition-all hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                {fastPurging ? 'Restarting...' : 'Delete and restart'}
              </button>
            </div>
          </div>
        </div>
      )}

    </>
  )
}