import { useEffect, useState, useMemo, useRef } from 'react'
import hljs from 'highlight.js/lib/core'
import json from 'highlight.js/lib/languages/json'
import xml from 'highlight.js/lib/languages/xml'
import python from 'highlight.js/lib/languages/python'
import javascript from 'highlight.js/lib/languages/javascript'
import css from 'highlight.js/lib/languages/css'
import sql from 'highlight.js/lib/languages/sql'
import bash from 'highlight.js/lib/languages/bash'
import php from 'highlight.js/lib/languages/php'
import java from 'highlight.js/lib/languages/java'
import c from 'highlight.js/lib/languages/c'
import markdown_h from 'highlight.js/lib/languages/markdown'
import { fetchPasteDetail, updateTriage, applyTriageToIdentical, acceptTriageSuggestion, dismissTriageSuggestion, fetchTriageHistory, undoTriageEvent, undoTriageBatch, fetchRelatedPastes, fetchIndicatorPastes, fetchIndicatorStatus } from '../hooks/usePastes'
import type { TriageEvent, RelatedResult } from '../hooks/usePastes'
import { formatSize, splitHighlighted, renderMarkdown } from '../lib/utils'
import { lockScroll } from '../lib/scrollLock'

hljs.registerLanguage('json', json)
hljs.registerLanguage('xml', xml)
hljs.registerLanguage('python', python)
hljs.registerLanguage('javascript', javascript)
hljs.registerLanguage('css', css)
hljs.registerLanguage('sql', sql)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('php', php)
hljs.registerLanguage('java', java)
hljs.registerLanguage('c', c)
hljs.registerLanguage('markdown', markdown_h)

const TYPE_LANG_MAP: Record<string, string> = {
  json: 'json', html: 'xml', xml: 'xml', python: 'python',
  javascript: 'javascript', shell: 'bash', php: 'php', java: 'java',
  c: 'c', markdown: 'markdown', csv: 'bash', sql: 'sql', css: 'css',
}

const SCAN_LIMIT = 200000  // must match backend/detector.py scan_content() default
const RENDER_LINE_LIMIT = 2000    // cap rendered lines to prevent browser freeze
const RENDER_CHAR_LIMIT = 200000  // cap rendered chars to prevent browser freeze (matches backend scan limit)
const INDICATOR_VALUE_MAX = 512   // must match backend/database.py
const PREVIEW_COUNT = 3

type DetailTab = 'content' | 'findings' | 'triage'

interface Secret { type: string; line: number; match: string }
interface PasteDetailData {
  id: string; filename: string; source: string; content: string
  content_type: string; size: number; has_passwords: boolean
  has_secrets: boolean; secrets_detail: Secret[] | null; first_seen: string
  fully_scanned: boolean
  modified_at?: string | null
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
}
interface Props { id: string; onClose: () => void; onTriageSaved?: () => void; onOpenPaste?: (id: string) => void }

const TRIAGE_OPTIONS = [
  { id: 'new', label: 'New', color: '#8a8a8a' },
  { id: 'reviewed', label: 'Reviewed', color: '#00ff41' },
  { id: 'false_positive', label: 'False positive', color: '#ffd700' },
  { id: 'escalated', label: 'Needs action', color: '#ff004d' },
]

const EVENT_SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  reset: 'Reset',
  identical: 'All identical',
  auto_identical: 'Auto from identical',
  llm_accept: 'LLM accepted',
  auto_llm: 'Auto from LLM',
  undo: 'Undo',
}

function triageOption(id?: string | null) {
  return TRIAGE_OPTIONS.find(o => o.id === (id || 'new')) || TRIAGE_OPTIONS[0]
}

function TriageIcon({ id, size = 14 }: { id: string; size?: number }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const, 'aria-hidden': true,
  }
  if (id === 'reviewed') {
    return <svg {...common}><path d="M20 6 9 17l-5-5" /></svg>
  }
  if (id === 'false_positive') {
    return <svg {...common}><path d="M18 6 6 18M6 6l12 12" /></svg>
  }
  if (id === 'escalated') {
    return <svg {...common}><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></svg>
  }
  return <svg {...common}><circle cx="12" cy="12" r="9" /></svg>
}

export default function PasteDetail({ id, onClose, onTriageSaved, onOpenPaste }: Props) {
  const [paste, setPaste] = useState<PasteDetailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState(false)
  const [copied, setCopied] = useState(false)
  const [mobileTab, setMobileTab] = useState<DetailTab>('content')
  const fetchReqId = useRef(0)

  // Related copies and indicator pivot state.
  const [related, setRelated] = useState<RelatedResult | null>(null)
  const [relatedLoading, setRelatedLoading] = useState(false)
  const [relatedMoreLoading, setRelatedMoreLoading] = useState(false)
  const [relatedError, setRelatedError] = useState<string | null>(null)
  const [relatedExpanded, setRelatedExpanded] = useState(false)
  const [secretsExpanded, setSecretsExpanded] = useState(false)
  const [indicatorReady, setIndicatorReady] = useState(true)
  const [pivot, setPivot] = useState<{ type: string; value: string } | null>(null)
  const [pivotData, setPivotData] = useState<RelatedResult | null>(null)
  const [pivotLoading, setPivotLoading] = useState(false)
  const [pivotError, setPivotError] = useState<string | null>(null)
  const pivotReqId = useRef(0)
  const pivotRef = useRef<HTMLDivElement | null>(null)

  // Triage state
  const [triageStatus, setTriageStatus] = useState('new')
  const [triageNote, setTriageNote] = useState('')
  const [triageSaving, setTriageSaving] = useState(false)
  const [triageMsg, setTriageMsg] = useState<string | null>(null)
  const [confirmSaveOpen, setConfirmSaveOpen] = useState(false)
  const [undoBatchId, setUndoBatchId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<TriageEvent[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyMsg, setHistoryMsg] = useState<string | null>(null)
  const [undoBusy, setUndoBusy] = useState<number | 'batch' | null>(null)
  const noteRef = useRef<HTMLTextAreaElement | null>(null)

  // LLM state
  const [llmConfigured, setLlmConfigured] = useState(false)
  const [llmLoading, setLlmLoading] = useState(false)
  const [llmResponse, setLlmResponse] = useState<string | null>(null)
  const [llmError, setLlmError] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const llmAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const reqId = ++fetchReqId.current
    setLoading(true)
    setFetchError(false)
    setLlmResponse(null)
    setLlmError(null)

    // Fetch paste detail and LLM config in parallel
    Promise.all([
      fetchPasteDetail<PasteDetailData>(id),
      fetch('/api/llm/config').then(r => r.json()).then(d => d.configured).catch(() => false),
    ]).then(([p, configured]) => {
      if (fetchReqId.current !== reqId) return
      setPaste(p)
      setLlmConfigured(configured)
      setLoading(false)
      if (!p) setFetchError(true)
      setTriageStatus(p?.triage_status || 'new')
      setTriageNote(p?.triage_note || '')
      setTriageMsg(null)
    }).catch(() => {
      if (fetchReqId.current !== reqId) return
      setLoading(false)
      setFetchError(true)
    })
  }, [id])

  const relatedCount = paste?.id === id ? (paste.duplicate_count || 0) : 0

  useEffect(() => {
    setMobileTab('content')
    setSecretsExpanded(false)
  }, [id])

  useEffect(() => {
    let cancelled = false
    setRelated(null)
    setRelatedError(null)
    setRelatedLoading(false)
    setRelatedMoreLoading(false)
    setRelatedExpanded(false)
    pivotReqId.current += 1
    setPivot(null)
    setPivotData(null)
    setPivotError(null)
    if (!relatedCount) return
    setRelatedLoading(true)
    fetchRelatedPastes(id)
      .then(d => {
        if (!cancelled) setRelated(d)
      })
      .catch(e => {
        if (!cancelled) setRelatedError(e instanceof Error ? e.message : 'Failed to load related copies')
      })
      .finally(() => {
        if (!cancelled) setRelatedLoading(false)
      })
    return () => { cancelled = true }
  }, [id, relatedCount])

  useEffect(() => {
    fetchIndicatorStatus()
      .then(s => {
        if (s) setIndicatorReady(!!s.ready)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (pivot) {
      pivotRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [pivot])

  // Lock background scrolling while the modal is open.
  useEffect(() => lockScroll(), [])

  // Drop the in-flight analysis request when the modal unmounts.
  useEffect(() => () => llmAbortRef.current?.abort(), [])

  // If the analysis finishes or fails while the warning is open, dismiss it.
  useEffect(() => {
    if (!llmLoading) setConfirmClose(false)
  }, [llmLoading])

  // Closing while a single-paste analysis is running discards the result.
  const handleCloseRequest = () => {
    if (llmLoading) {
      setConfirmClose(true)
      return
    }
    onClose()
  }

  // Auto-grow the note composer.
  useEffect(() => {
    const el = noteRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [triageNote, paste])

  // Close the save-confirmation popup on Escape; otherwise close the modal.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (confirmSaveOpen) { setConfirmSaveOpen(false); return }
      if (confirmClose) { setConfirmClose(false); return }
      if (llmLoading) { setConfirmClose(true); return }
      onClose()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose, confirmSaveOpen, confirmClose, llmLoading])

  const handleCopy = () => {
    if (!paste) return
    navigator.clipboard.writeText(paste.content).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 2000)
    }).catch(() => {})
  }

  const handleDownload = () => {
    if (!paste) return
    const blob = new Blob([paste.content], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${paste.source}_${paste.filename || paste.id}.txt`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const handleLlmSummarize = async () => {
    if (llmLoading || !paste) return
    const controller = new AbortController()
    llmAbortRef.current = controller
    setLlmLoading(true)
    setLlmError(null)
    setLlmResponse(null)
    try {
      const res = await fetch(`/api/llm/summarize/${encodeURIComponent(id)}`, {
        method: 'POST',
        signal: controller.signal,
      })
      const data = await res.json()
      if (!res.ok) {
        throw new Error(data.detail || `HTTP ${res.status}`)
      }
      setLlmResponse(data.summary)
    } catch (e: unknown) {
      if (e instanceof DOMException && e.name === 'AbortError') return
      setLlmError(e instanceof Error ? e.message : 'Summarization failed')
    } finally {
      if (llmAbortRef.current === controller) llmAbortRef.current = null
      setLlmLoading(false)
    }
  }

  const handleDownloadSummary = () => {
    if (!llmResponse) return
    const blob = new Blob([llmResponse], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${paste?.source ?? 'paste'}_${paste?.filename || paste?.id || id}_summary.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
  }

  const handlePivot = (indicatorType: string, value: string) => {
    if (!value || value.length > INDICATOR_VALUE_MAX) return
    const reqId = ++pivotReqId.current
    setPivot({ type: indicatorType, value })
    setPivotData(null)
    setPivotError(null)
    setPivotLoading(true)
    fetchIndicatorPastes(indicatorType, value, 1)
      .then(d => {
        if (pivotReqId.current === reqId) setPivotData(d)
      })
      .catch(e => {
        if (pivotReqId.current === reqId) {
          setPivotError(e instanceof Error ? e.message : 'Failed to load indicator matches')
        }
      })
      .finally(() => {
        if (pivotReqId.current === reqId) setPivotLoading(false)
      })
  }

  const handlePivotMore = () => {
    if (!pivot || !pivotData || pivotData.page >= pivotData.total_pages) return
    const reqId = ++pivotReqId.current
    const nextPage = pivotData.page + 1
    setPivotLoading(true)
    fetchIndicatorPastes(pivot.type, pivot.value, nextPage)
      .then(d => {
        if (pivotReqId.current !== reqId || !d) return
        setPivotData(prev => prev ? {
          ...d,
          results: [...prev.results, ...d.results],
        } : d)
      })
      .catch(e => {
        if (pivotReqId.current === reqId) {
          setPivotError(e instanceof Error ? e.message : 'Failed to load more matches')
        }
      })
      .finally(() => {
        if (pivotReqId.current === reqId) setPivotLoading(false)
      })
  }

  const openRelatedPaste = (pasteId: string) => {
    if (onOpenPaste) onOpenPaste(pasteId)
  }

  const handleRelatedMore = () => {
    if (!related || related.page >= related.total_pages || relatedMoreLoading) return
    const nextPage = related.page + 1
    setRelatedMoreLoading(true)
    fetchRelatedPastes(id, nextPage)
      .then(d => {
        if (!d) return
        setRelated(prev => prev ? {
          ...d,
          results: [...prev.results, ...d.results],
        } : d)
      })
      .catch(e => {
        setRelatedError(e instanceof Error ? e.message : 'Failed to load more copies')
      })
      .finally(() => setRelatedMoreLoading(false))
  }

  const loadHistory = async () => {
    setHistoryLoading(true)
    setHistoryMsg(null)
    try {
      setHistory(await fetchTriageHistory(id))
    } catch (e: unknown) {
      setHistoryMsg(e instanceof Error ? e.message : 'Failed to load history')
    } finally {
      setHistoryLoading(false)
    }
  }

  const toggleHistory = () => {
    const next = !historyOpen
    setHistoryOpen(next)
    if (next) void loadHistory()
  }

  const refreshPaste = async () => {
    const p = await fetchPasteDetail<PasteDetailData>(id)
    if (!p) return
    setPaste(p)
    setTriageStatus(p.triage_status || 'new')
    setTriageNote(p.triage_note || '')
  }

  const handleUndoEvent = async (eventId: number) => {
    setUndoBusy(eventId)
    setHistoryMsg(null)
    try {
      const res = await undoTriageEvent(eventId)
      await refreshPaste()
      if (historyOpen) await loadHistory()
      setHistoryMsg(res.content_changed
        ? 'Undone. Content changed since that decision.'
        : 'Change undone.')
      onTriageSaved?.()
    } catch (e: unknown) {
      setHistoryMsg(e instanceof Error ? e.message : 'Undo failed')
    } finally {
      setUndoBusy(null)
    }
  }

  const handleUndoBatch = async () => {
    if (!undoBatchId) return
    setUndoBusy('batch')
    try {
      const res = await undoTriageBatch(undoBatchId)
      setUndoBatchId(null)
      await refreshPaste()
      if (historyOpen) await loadHistory()
      setTriageMsg(
        `Undid ${res.undone} change${res.undone === 1 ? '' : 's'}`
        + (res.skipped > 0 ? `, skipped ${res.skipped}` : '')
        + (res.content_changed > 0 ? ', content changed since review' : ''),
      )
      onTriageSaved?.()
      setTimeout(() => setTriageMsg(null), 3000)
    } catch (e: unknown) {
      setTriageMsg(e instanceof Error ? e.message : 'Undo failed')
    } finally {
      setUndoBusy(null)
    }
  }

  const performSave = async (reset: boolean, applyAll: boolean) => {
    if (!paste || triageSaving) return
    const status = reset ? 'new' : triageStatus
    const note = reset ? '' : triageNote
    setConfirmSaveOpen(false)
    setTriageSaving(true)
    setTriageMsg(null)
    setUndoBatchId(null)
    try {
      if (applyAll) {
        const res = await applyTriageToIdentical(id, { status, note })
        setPaste(prev => (prev ? {
          ...prev, triage_status: status, triage_note: note,
          triage_auto: 0, triage_source: '',
          triage_suggestion: undefined,
          triage_suggestion_confidence: undefined,
          triage_suggestion_reason: undefined,
        } : prev))
        setTriageStatus(status)
        setTriageNote(note)
        setTriageMsg(`Applied to ${res.updated} copies`)
        setUndoBatchId(res.batch_id || null)
      } else {
        const updated = await updateTriage(id, { status, note })
        setPaste(prev => (prev ? {
          ...prev, ...updated,
          triage_suggestion: undefined,
          triage_suggestion_confidence: undefined,
          triage_suggestion_reason: undefined,
        } : prev))
        setTriageStatus(updated.triage_status)
        setTriageNote(updated.triage_note)
        setTriageMsg(reset ? 'Reset to new' : 'Saved')
        setTimeout(() => setTriageMsg(null), 3000)
      }
      if (historyOpen) void loadHistory()
      onTriageSaved?.()
    } catch (e: unknown) {
      setTriageMsg(e instanceof Error ? e.message : 'Save failed')
    } finally {
      setTriageSaving(false)
    }
  }

  const handleSaveClick = () => {
    if (!paste || triageSaving) return
    if (paste.duplicate_count && paste.duplicate_count > 0) {
      setConfirmSaveOpen(true)
    } else {
      performSave(false, false)
    }
  }

  const handleAcceptSuggestion = async () => {
    if (!paste || triageSaving) return
    setTriageSaving(true)
    setTriageMsg(null)
    setUndoBatchId(null)
    try {
      const updated = await acceptTriageSuggestion(id)
      setPaste(prev => (prev ? {
        ...prev, ...updated,
        triage_suggestion: undefined,
        triage_suggestion_confidence: undefined,
        triage_suggestion_reason: undefined,
      } : prev))
      setTriageStatus(updated.triage_status)
      setTriageNote(updated.triage_note)
      setTriageMsg('Suggestion accepted')
      if (historyOpen) void loadHistory()
      onTriageSaved?.()
    } catch (e: unknown) {
      setTriageMsg(e instanceof Error ? e.message : 'Failed to accept suggestion')
    } finally {
      setTriageSaving(false)
    }
  }

  const handleDismissSuggestion = async () => {
    if (!paste || triageSaving) return
    setTriageSaving(true)
    setTriageMsg(null)
    try {
      await dismissTriageSuggestion(id)
      setPaste(prev => (prev ? {
        ...prev,
        triage_suggestion: undefined,
        triage_suggestion_confidence: undefined,
        triage_suggestion_reason: undefined,
      } : prev))
      setTriageMsg('Suggestion dismissed')
      onTriageSaved?.()
    } catch (e: unknown) {
      setTriageMsg(e instanceof Error ? e.message : 'Failed to dismiss suggestion')
    } finally {
      setTriageSaving(false)
    }
  }

  // modified_at is stored as epoch seconds; triage_updated_at is ISO-8601.
  const changedSinceTriage = (() => {
    if (!paste?.triage_updated_at || !paste?.modified_at) return false
    const raw = paste.modified_at
    const modMs = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw)
    const triMs = Date.parse(paste.triage_updated_at)
    return Number.isFinite(modMs) && Number.isFinite(triMs) && modMs > triMs
  })()

  const currentTriage = TRIAGE_OPTIONS.find(o => o.id === triageStatus) || TRIAGE_OPTIONS[0]
  const savedTriage = TRIAGE_OPTIONS.find(o => o.id === (paste?.triage_status || 'new')) || TRIAGE_OPTIONS[0]
  const relatedTotal = related?.total ?? relatedCount
  const canExpandRelated = relatedTotal > PREVIEW_COUNT
  const relatedVisible = related
    ? (relatedExpanded ? related.results : related.results.slice(0, PREVIEW_COUNT))
    : []
  const secrets = paste?.secrets_detail || []
  const secretsTotal = secrets.length
  const canExpandSecrets = secretsTotal > PREVIEW_COUNT
  const secretsVisible = secretsExpanded ? secrets : secrets.slice(0, PREVIEW_COUNT)
  const findingsCount = secretsTotal + relatedTotal
  const suggestion = paste?.triage_suggestion ? {
    label: paste.triage_suggestion === 'false_positive' ? 'False positive'
      : paste.triage_suggestion === 'escalated' ? 'Needs action' : 'Reviewed',
    color: paste.triage_suggestion === 'false_positive' ? '#ffd700'
      : paste.triage_suggestion === 'escalated' ? '#ff004d' : '#00ff41',
    pct: Math.round((paste.triage_suggestion_confidence ?? 0) * 100),
  } : null
  const triageDirty = !!paste &&
    (triageStatus !== (paste.triage_status || 'new') ||
     triageNote !== (paste.triage_note || ''))
  const canReset = triageStatus !== 'new' || triageNote !== ''

  const highlighted = useMemo(() => {
    if (!paste) return ''
    const lang = TYPE_LANG_MAP[paste.content_type] || 'plaintext'
    const txt = paste.content || ''
    const isLong = txt.length > RENDER_CHAR_LIMIT
    const input = isLong ? txt.slice(0, RENDER_CHAR_LIMIT) : txt
    try {
      return hljs.highlight(input, { language: lang }).value
    } catch {
      const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      return esc(input)
    }
  }, [paste])

  const highlightedLines = useMemo(
    () => (highlighted ? splitHighlighted(highlighted) : []),
    [highlighted],
  )

  const isTruncated = useMemo(() => {
    if (!paste) return false
    const lineCount = paste.content?.split('\n')?.length || 0
    const charCount = paste.content?.length || 0
    return lineCount > RENDER_LINE_LIMIT || charCount > RENDER_CHAR_LIMIT
  }, [paste])

  // Set of line numbers that have detected secrets (for inline highlighting).
  const secretLines = useMemo(() => {
    const s = new Set<number>()
    if (paste?.secrets_detail) paste.secrets_detail.forEach(d => s.add(d.line))
    return s
  }, [paste])

  const llmResponseHtml = useMemo(
    () => llmResponse ? renderMarkdown(llmResponse) : null,
    [llmResponse],
  )

  return (
    <div onClick={handleCloseRequest} className="fixed inset-0 z-50 flex items-center justify-center bg-[#0d0d0d]/70 backdrop-blur-sm overflow-y-hidden p-0 xl:p-4">
      <div onClick={e => e.stopPropagation()} className="relative flex h-[100dvh] max-h-none w-full flex-col overflow-hidden border-0 bg-[#0d0d0d] xl:h-[92vh] xl:max-h-[92vh] xl:max-w-7xl xl:rounded-xl xl:border xl:border-[#222222]">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[#222222] p-4">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm text-[#e8e8e8] font-medium whitespace-nowrap">{paste?.source || 'Paste Detail'}</span>
            <span className="text-xs text-[#666666] whitespace-nowrap">{paste?.content_type}</span>
            <span className="text-xs text-[#555555] truncate max-w-[200px]" style={{ fontFamily: 'var(--font-mono)' }} title={paste?.filename}>{paste?.filename}</span>
            {paste?.triage_status && (
              <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] whitespace-nowrap"
                style={{
                  color: savedTriage.color,
                  borderColor: `${savedTriage.color}44`,
                  backgroundColor: `${savedTriage.color}12`,
                }}>
                <TriageIcon id={savedTriage.id} size={10} />
                {savedTriage.label}
              </span>
            )}
            <span className="text-[10px] text-[#444444] whitespace-nowrap">Indexed: {paste?.first_seen?.slice(0, 10)}</span>
            <span className="text-[10px] text-[#444444] whitespace-nowrap">{formatSize(paste?.size || 0)}</span>
            {paste?.content && paste.content.length > SCAN_LIMIT && !paste.fully_scanned && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#ffd700]/10 text-[#ffd700]/80 whitespace-nowrap"
                title="Only first defined chars were scanned. Line numbers and detected secrets beyond this limit may be incorrect.">
                partial scan
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            {/* LLM Summarize button */}
            <button onClick={handleLlmSummarize} disabled={llmLoading || !llmConfigured}
              className="text-xs px-3 py-1.5 rounded-md border border-[#ff004d]/40 text-[#ff004d] hover:bg-[#ff004d]/10 hover:border-[#ff004d] transition-all disabled:opacity-30 disabled:cursor-not-allowed"
              title={!llmConfigured ? 'Add an OpenRouter API key in the Config tab to enable' : 'Analyze this paste with LLM'}>
              {llmLoading ? (
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-3 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin" />
                  Analyzing...
                </span>
              ) : llmResponse ? 'Analyze Again' : 'Analyze with LLM'}
            </button>
            <button onClick={handleDownload}
              className="text-xs px-3 py-1.5 rounded-md border border-[#222222] text-[#666666] hover:text-[#00e5ff] hover:border-[#00e5ff] transition-all">
              Download
            </button>
            <button onClick={handleCloseRequest} className="text-[#666666] hover:text-[#ff004d] text-lg transition-all leading-none">&times;</button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 border-b border-[#222222] px-3 pt-2 xl:hidden">
          {([
            { id: 'content', label: 'Content' },
            { id: 'findings', label: findingsCount ? `Findings (${findingsCount})` : 'Findings' },
            { id: 'triage', label: 'Triage' },
          ] as const).map(t => (
            <button key={t.id} onClick={() => setMobileTab(t.id)}
              className={`rounded-t-md border-b-2 px-3 py-2 text-xs transition-colors cursor-pointer ${
                mobileTab === t.id
                  ? 'border-[#ff004d] text-[#ff004d]'
                  : 'border-transparent text-[#666666] hover:text-[#aaaaaa]'
              }`}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
          <div className={`${mobileTab === 'content' ? 'hidden' : 'flex'} min-h-0 flex-1 flex-col overflow-y-auto border-[#222222] xl:order-2 xl:flex xl:w-[40%] xl:min-w-[400px] xl:max-w-[520px] xl:flex-none xl:shrink-0 xl:border-l`}>
            <div className={`${mobileTab === 'triage' ? 'block' : 'hidden'} xl:block`}>
        {paste && (
          <div className="border-b border-[#222222] p-4"
            style={{
              background: 'linear-gradient(180deg, #121212 0%, #0d0d0d 100%)',
              boxShadow: `inset 2px 0 0 ${currentTriage.color}`,
            }}>
            {changedSinceTriage && (
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-[#ffd700]/25 bg-[#ffd700]/[0.08] px-3 py-2 text-[11px] text-[#ffd700]/90">
                <TriageIcon id="escalated" size={13} />
                Content changed since this review
              </div>
            )}
            {paste.triage_auto && paste.triage_source ? (
              <div className="mb-3 flex items-center gap-2 rounded-lg border border-[#00e5ff]/20 bg-[#00e5ff]/5 px-3 py-2 text-[11px] text-[#00e5ff]/80">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
                </svg>
                <span>
                  {(paste.triage_source || '').startsWith('llm:')
                    ? 'Auto-applied by LLM'
                    : 'Auto-applied from identical'}
                </span>
                <code className="rounded bg-[#00e5ff]/10 px-1.5 py-0.5 text-[10px]">{paste.triage_source}</code>
              </div>
            ) : null}

            {suggestion && (
              <div className="mb-3 rounded-lg border p-3"
                style={{ borderColor: `${suggestion.color}33`, backgroundColor: `${suggestion.color}0d` }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] text-[#999999]">
                    LLM suggests{' '}
                    <span className="font-medium" style={{ color: suggestion.color }}>{suggestion.label}</span>
                    <span className="text-[#666666]"> · {suggestion.pct}%</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button onClick={handleAcceptSuggestion} disabled={triageSaving}
                      className="rounded-md border border-[#00ff41]/40 px-2.5 py-1 text-[11px] text-[#00ff41] transition-all hover:bg-[#00ff41]/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                      Accept
                    </button>
                    <button onClick={handleDismissSuggestion} disabled={triageSaving}
                      className="rounded-md px-2 py-1 text-[11px] text-[#666666] transition-colors hover:text-[#bbbbbb] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                      Dismiss
                    </button>
                  </div>
                </div>
                {paste.triage_suggestion_reason && (
                  <div className="mt-1 text-[11px] leading-relaxed text-[#777777]">{paste.triage_suggestion_reason}</div>
                )}
              </div>
            )}

            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: currentTriage.color, boxShadow: `0 0 8px ${currentTriage.color}99` }} />
                <span className="text-[10px] font-medium tracking-[0.18em] text-[#777777]">TRIAGE</span>
              </div>
              <div className="truncate text-[11px] text-[#666666]">
                {paste.triage_status && paste.triage_status !== 'new' && paste.triage_reviewer
                  ? `${paste.triage_reviewer} · ${paste.triage_updated_at ? new Date(paste.triage_updated_at).toLocaleString() : 'just now'}`
                  : 'Not reviewed'}
              </div>
            </div>

            <div role="radiogroup" aria-label="Triage status"
              className="grid grid-cols-2 gap-1 rounded-xl border border-[#222222] bg-[#090909] p-1">
              {TRIAGE_OPTIONS.map(opt => {
                const active = triageStatus === opt.id
                return (
                  <button key={opt.id} role="radio" aria-checked={active}
                    onClick={() => setTriageStatus(opt.id)}
                    className={`flex items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[11px] font-medium transition-all duration-150 cursor-pointer ${
                      active
                        ? ''
                        : 'border-transparent text-[#6b6b6b] hover:bg-[#151515] hover:text-[#a0a0a0]'
                    }`}
                    style={active ? {
                      color: opt.color,
                      borderColor: `${opt.color}55`,
                      backgroundColor: `${opt.color}14`,
                      boxShadow: `inset 0 0 0 1px ${opt.color}22`,
                    } : undefined}>
                    <TriageIcon id={opt.id} size={13} />
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>

            <div className="mt-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[10px] tracking-[0.14em] text-[#666666]">NOTE</span>
                {triageNote.length >= 1800 && (
                  <span className="text-[10px] text-[#666666]">{triageNote.length}/2000</span>
                )}
              </div>
              <textarea
                ref={noteRef}
                value={triageNote}
                onChange={e => setTriageNote(e.target.value)}
                maxLength={2000}
                rows={1}
                placeholder="Add a note"
                style={{ colorScheme: 'dark' }}
                className="w-full resize-none overflow-y-auto rounded-lg border border-[#222222] bg-[#0a0a0a] px-3 py-2 text-xs leading-relaxed text-[#e8e8e8] outline-none transition-colors placeholder:text-[#4a4a4a] focus:border-[#ff004d]/60"
              />
            </div>

            <div className="mt-2.5 flex items-center justify-between gap-3">
              <div className="min-h-[26px] flex items-center">
                {triageMsg && <span className="text-[11px] text-[#888888]">{triageMsg}</span>}
              </div>

              <div className="flex items-center gap-2">
                <button onClick={() => performSave(true, false)} disabled={triageSaving || !canReset}
                  className="rounded-md px-2.5 py-1.5 text-[11px] text-[#666666] transition-colors hover:text-[#bbbbbb] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  Reset
                </button>
                <button onClick={handleSaveClick} disabled={triageSaving || !triageDirty}
                  className="rounded-md bg-[#ff004d] px-3.5 py-1.5 text-[11px] font-medium text-[#0d0d0d] shadow-[0_0_18px_rgba(255,0,77,0.14)] transition-all hover:bg-[#ff1a5e] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  {triageSaving ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>

            {undoBatchId && (
              <div className="mt-2.5 flex items-center justify-between gap-3 rounded-md border border-[#00e5ff]/25 bg-[#00e5ff]/5 px-2.5 py-1.5">
                <span className="text-[10px] text-[#00e5ff]/90">Applied to identical pastes.</span>
                <div className="flex items-center gap-2">
                  <button onClick={handleUndoBatch} disabled={undoBusy === 'batch'}
                    className="rounded border border-[#00e5ff]/40 px-2 py-0.5 text-[10px] text-[#00e5ff] transition-all hover:bg-[#00e5ff]/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                    {undoBusy === 'batch' ? 'Undoing...' : 'Undo'}
                  </button>
                  <button onClick={() => { setUndoBatchId(null); setTriageMsg(null) }}
                    className="text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className="mt-3 border-t border-[#222222] pt-2.5">
              <button onClick={toggleHistory}
                className="flex items-center gap-1.5 text-[10px] tracking-[0.14em] text-[#666666] transition-colors hover:text-[#999999] cursor-pointer">
                <span>{historyOpen ? '▾' : '▸'}</span>
                HISTORY
              </button>
              {historyOpen && (
                <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto pr-1">
                  {historyLoading ? (
                    <div className="text-[10px] text-[#555555]">Loading history...</div>
                  ) : history.length === 0 ? (
                    <div className="text-[10px] text-[#555555]">No triage changes recorded yet.</div>
                  ) : history.map(ev => {
                    const oldOpt = triageOption(ev.old_status)
                    const newOpt = triageOption(ev.new_status)
                    return (
                      <div key={ev.id}
                        className={`rounded-md border border-[#1e1e1e] bg-[#0a0a0a] px-2.5 py-2 ${ev.undone ? 'opacity-60' : ''}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-[#666666]">
                            <span className="text-[#999999]">{EVENT_SOURCE_LABELS[ev.source] || ev.source}</span>
                            <span className="text-[#3a3a3a]">·</span>
                            <span>{new Date(ev.created_at).toLocaleString()}</span>
                            {ev.actor && <span>· {ev.actor}</span>}
                            {ev.historical && (
                              <span className="rounded bg-[#1a1a1a] px-1 py-0.5 text-[9px] text-[#ffd700]"
                                title="This event predates the current paste row or index generation.">historical</span>
                            )}
                            {ev.undone && (
                              <span className="rounded bg-[#ff004d]/10 px-1 py-0.5 text-[9px] text-[#ff004d]/80">undone</span>
                            )}
                          </div>
                          {ev.undoable && (
                            <button onClick={() => handleUndoEvent(ev.id)} disabled={undoBusy === ev.id}
                              className="rounded border border-[#ff004d]/30 px-1.5 py-0.5 text-[9px] text-[#ff004d]/90 transition-all hover:bg-[#ff004d]/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                              {undoBusy === ev.id ? '...' : 'Undo'}
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          <span style={{ color: oldOpt.color }}>{oldOpt.label}</span>
                          <span className="text-[#3a3a3a]">→</span>
                          <span style={{ color: newOpt.color }}>{newOpt.label}</span>
                          {ev.new_note && ev.new_note !== ev.old_note && (
                            <span className="truncate text-[#666666]" title={ev.new_note}>· {ev.new_note}</span>
                          )}
                          {ev.source === 'auto_identical' && ev.new_source && (
                            <span className="text-[#555555]">· from {ev.new_source}</span>
                          )}
                        </div>
                        {ev.content_changed && (
                          <div className="mt-1 text-[10px] text-[#ffd700]/80">Content changed since this decision.</div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              {historyMsg && <div className="mt-1 text-[10px] text-[#888888]">{historyMsg}</div>}
            </div>
          </div>
        )}

            </div>
            <div className={`${mobileTab === 'findings' ? 'block' : 'hidden'} xl:block`}>
        {secretsTotal > 0 && (
          <div className="border-b border-[#222222] bg-[#0d0d0d] p-4">
            <button type="button" onClick={() => setSecretsExpanded(v => !v)}
              disabled={!canExpandSecrets}
              aria-expanded={secretsExpanded}
              aria-controls="detected-secrets-list"
              className={`flex w-full items-center justify-between gap-2 text-left ${
                canExpandSecrets ? 'cursor-pointer' : 'cursor-default'
              }`}>
              <span className="text-xs font-medium text-[#ff004d]">
                {secretsTotal} secret{secretsTotal === 1 ? '' : 's'} detected
              </span>
              {canExpandSecrets && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                  className={`text-[#666666] transition-transform ${secretsExpanded ? 'rotate-180' : ''}`}>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              )}
            </button>
            <div id="detected-secrets-list" className="mt-2 space-y-0.5">
              {secretsVisible.map((s, i) => {
                const pivotable = !!s.match && s.match.length <= INDICATOR_VALUE_MAX
                return (
                  <div key={i}
                    className="grid grid-cols-[auto_auto_minmax(0,1fr)_28px] items-start gap-2 rounded px-1 py-1.5 text-xs leading-relaxed text-[#777777] transition-colors hover:bg-[#151515]">
                    <span className="whitespace-nowrap text-[#ff004d]">ln {s.line}</span>
                    <span className="max-w-[140px] truncate whitespace-nowrap text-[#ffd700]" title={s.type}>[{s.type}]</span>
                    <span className="break-all text-[#555555]"
                      style={{ fontFamily: 'var(--font-mono)' }}>{s.match}</span>
                    <button onClick={() => handlePivot(s.type, s.match)} disabled={!pivotable}
                      title={pivotable
                        ? 'Find other pastes with this exact value'
                        : 'Value is too long to pivot'}
                      aria-label="Find other pastes with this value"
                      className="flex h-7 w-7 items-center justify-center rounded-md text-[#555555] transition-colors hover:bg-[#00e5ff]/10 hover:text-[#00e5ff] disabled:cursor-not-allowed disabled:opacity-30 cursor-pointer">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" />
                        <path d="m21 21-4.3-4.3" />
                      </svg>
                    </button>
                  </div>
                )
              })}
            </div>
            {canExpandSecrets && (
              <button onClick={() => setSecretsExpanded(v => !v)}
                className="mt-2 w-full rounded-md border border-[#222222] px-2 py-1 text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                {secretsExpanded ? 'Show fewer' : 'Show all'}
              </button>
            )}
          </div>
        )}

            {paste && (relatedCount > 0 || relatedLoading || relatedError || (related && related.total > 0)) && (
              <div className="border-b border-[#222222] bg-[#0d0d0d] p-4">
                <button type="button" onClick={() => setRelatedExpanded(v => !v)}
                  disabled={!canExpandRelated}
                  aria-expanded={relatedExpanded}
                  aria-controls="related-copies-list"
                  className={`flex w-full items-center justify-between gap-2 text-left ${
                    canExpandRelated ? 'cursor-pointer' : 'cursor-default'
                  }`}>
                  <span className="text-[10px] tracking-[0.14em] text-[#666666]">
                    RELATED COPIES {related
                      ? `(${related.total})`
                      : relatedTotal > 0
                        ? `(${relatedTotal}${relatedTotal >= 100 ? '+' : ''})`
                        : ''}
                  </span>
                  <span className="flex items-center gap-2">
                    {relatedExpanded && related && related.results.length < related.total && (
                      <span className="text-[10px] text-[#555555]">
                        Loaded {related.results.length} of {related.total}
                      </span>
                    )}
                    {canExpandRelated && (
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                        className={`text-[#666666] transition-transform ${relatedExpanded ? 'rotate-180' : ''}`}>
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    )}
                  </span>
                </button>
                <div id="related-copies-list" className="mt-2">
                  {relatedLoading ? (
                    <div className="text-[11px] text-[#555555]">Loading related copies...</div>
                  ) : relatedError ? (
                    <div className="text-[11px] text-[#ff004d]">{relatedError}</div>
                  ) : !related ? (
                    <div className="text-[11px] text-[#555555]">Related copies could not be loaded.</div>
                  ) : (
                    <>
                      <div className="space-y-1">
                        {relatedVisible.map(r => (
                          <button key={r.id} onClick={() => openRelatedPaste(r.id)}
                            className="w-full text-left rounded-md border border-[#1e1e1e] bg-[#0a0a0a] px-2.5 py-1.5 transition-colors hover:border-[#333333] cursor-pointer">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="text-[11px] text-[#e8e8e8]">{r.source}</span>
                                <span className="truncate text-[10px] text-[#666666]"
                                  style={{ fontFamily: 'var(--font-mono)' }}>{r.filename}</span>
                              </div>
                              <span className="shrink-0 text-[10px] text-[#444444]">
                                {r.first_seen ? r.first_seen.slice(0, 10) : ''}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                      {relatedExpanded && related.page < related.total_pages && (
                        <button onClick={handleRelatedMore} disabled={relatedMoreLoading}
                          className="mt-2 w-full rounded-md border border-[#222222] px-2 py-1 text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] disabled:opacity-30 cursor-pointer">
                          {relatedMoreLoading ? 'Loading...' : 'Load more'}
                        </button>
                      )}
                      {canExpandRelated && (
                        <button onClick={() => setRelatedExpanded(v => !v)}
                          className="mt-2 w-full rounded-md border border-[#222222] px-2 py-1 text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                          {relatedExpanded ? 'Show fewer' : 'Show all'}
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {pivot && (
              <div ref={pivotRef} className="bg-[#0a0a0a] p-4 border-b border-[#222222]">
                <div className="mb-2 flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-[10px] tracking-[0.14em] text-[#666666]">INDICATOR PIVOT</div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-[#ffd700]">[{pivot.type}]</span>
                      <code className="break-all text-[#00e5ff]"
                        style={{ fontFamily: 'var(--font-mono)' }}>{pivot.value}</code>
                    </div>
                  </div>
                  <button onClick={() => { setPivot(null); setPivotData(null); setPivotError(null) }}
                    className="shrink-0 rounded border border-[#222222] px-2 py-0.5 text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                    Close
                  </button>
                </div>
                {!indicatorReady && (
                  <div className="mb-2 rounded border border-[#ffd700]/25 bg-[#ffd700]/[0.06] px-2.5 py-1.5 text-[10px] text-[#ffd700]/90">
                    The indicator index is still building. Results may be incomplete.
                  </div>
                )}
                {pivotLoading && !pivotData ? (
                  <div className="text-[11px] text-[#555555]">Searching...</div>
                ) : pivotError || !pivotData ? (
                  <div className="text-[11px] text-[#ff004d]">
                    {pivotError || 'Failed to load indicator matches'}
                  </div>
                ) : (
                  <>
                    <div className="mb-2 text-[11px] text-[#888888]">
                      {(pivotData?.total ?? 0).toLocaleString()} paste{(pivotData?.total ?? 0) === 1 ? '' : 's'} contain this value
                    </div>
                    {(pivotData?.total ?? 0) === 0 ? (
                      <div className="text-[11px] text-[#555555]">
                        No matches yet{indicatorReady ? '.' : ' in the built portion of the index.'}
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {pivotData?.results.map(r => (
                          <button key={r.id} onClick={() => openRelatedPaste(r.id)}
                            className="w-full text-left rounded-md border border-[#1e1e1e] bg-[#0d0d0d] px-2.5 py-1.5 transition-colors hover:border-[#333333] cursor-pointer">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex min-w-0 items-center gap-2">
                                <span className="text-[11px] text-[#e8e8e8]">{r.source}</span>
                                <span className="truncate text-[10px] text-[#666666]"
                                  style={{ fontFamily: 'var(--font-mono)' }}>{r.filename}</span>
                              </div>
                              <span className="shrink-0 text-[10px] text-[#444444]">
                                {r.first_seen ? r.first_seen.slice(0, 10) : ''}
                              </span>
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                    {pivotData && pivotData.page < pivotData.total_pages && (
                      <button onClick={handlePivotMore} disabled={pivotLoading}
                        className="mt-2 w-full rounded-md border border-[#222222] px-2 py-1 text-[10px] text-[#666666] transition-colors hover:text-[#bbbbbb] disabled:opacity-30 cursor-pointer">
                        {pivotLoading ? 'Loading...' : 'Load more'}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}

            </div>


          </div>

          <div className={`${mobileTab === 'content' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-1 flex-col xl:order-1 xl:flex`}>
            <div className="flex shrink-0 items-center justify-between border-b border-[#222222] px-4 py-2">
              <div className="text-[10px] tracking-[0.14em] text-[#666666]">CONTENT</div>
              <div className="flex items-center gap-1.5">
                <button onClick={handleCopy}
                  title={copied ? 'Copied' : 'Copy paste content'}
                  aria-label={copied ? 'Copied' : 'Copy paste content'}
                  className={`flex h-7 w-7 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                    copied
                      ? 'border-[#00e5ff]/50 text-[#00e5ff]'
                      : 'border-[#222222] text-[#666666] hover:border-[#00e5ff] hover:text-[#00e5ff]'
                  }`}>
                  {copied ? (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  ) : (
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="9" y="9" width="12" height="12" rx="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
        <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto px-4 pt-4 pb-4" style={{ colorScheme: 'dark' }}>
          {loading ? (
            <div className="flex items-center justify-center h-32 text-[#555555]">Loading...</div>
          ) : fetchError ? (
            <div className="flex items-center justify-center h-32">
              <div className="text-center">
                <div className="text-[#ff004d] text-sm mb-1">Failed to load paste</div>
                <div className="text-[#555555] text-xs">{id.slice(0, 24)}...</div>
              </div>
            </div>
          ) : (
            <>
            {llmLoading && (
              <div className="bg-[#0a0a0a] border border-[#222222] rounded-lg p-4 mb-3">
                <div className="flex items-center gap-3 text-xs text-[#555555]">
                  <span className="inline-block w-4 h-4 rounded-full border-2 border-transparent border-t-[#ff004d] border-r-[#ff004d]/60 animate-spin" />
                  Contacting LLM for analysis...
                </div>
              </div>
            )}
            {llmError && !llmLoading && (
              <div className="bg-[#0a0a0a] border border-[#222222] rounded-lg p-3 mb-3">
                <div className="text-xs text-[#ff004d]">LLM Error: {llmError}</div>
              </div>
            )}
            {llmResponseHtml && (
              <div className="bg-[#0a0a0a] border border-[#222222] rounded-lg p-4 mb-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="text-xs text-[#ff004d] font-medium">LLM Analysis</div>
                  <button onClick={handleDownloadSummary}
                    className="text-[11px] px-2.5 py-1.5 rounded-md border border-[#222222] text-[#666666] hover:text-[#ff004d] hover:border-[#ff004d] transition-all cursor-pointer">
                    Download Summary
                  </button>
                </div>
                {paste && paste.size > SCAN_LIMIT && (
                  <div className="text-xs text-[#ffd700]/80 px-3 py-2 mb-3 bg-[#131313] rounded-md"
                    style={{ borderLeft: '3px solid #ffd700' }}>
                    Only the first 200 KB of content were analyzed by the LLM. The full paste may contain additional data beyond this limit.
                  </div>
                )}
                <div className="text-sm leading-relaxed" dangerouslySetInnerHTML={{ __html: llmResponseHtml }} />
              </div>
            )}
            {paste && (
              <div className="flex-1 min-w-0">
                {isTruncated && (
                  <div className="text-xs text-[#ffd700]/80 px-3 py-2 mb-2 bg-[#131313] rounded-md">
                    File is large - only first 2,000 lines or 200KB are shown.
                    Use the Download button to view the full content.
                  </div>
                )}
                {highlightedLines.map((lineHtml, i) => (
                  <div key={i} className="flex items-start">
                    <code
                      className="hljs block shrink-0 select-none text-right"
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 13,
                        lineHeight: 1.7,
                        color: '#555555',
                        paddingRight: '0.75rem',
                        marginRight: '0.75rem',
                        borderRight: '1px solid #222222',
                        ...(secretLines.has(i + 1) ? { borderLeft: '2px solid rgba(255,0,77,0.5)' } : {}),
                      }}
                    >{i + 1}</code>
                    <code
                      className="hljs block whitespace-pre flex-1 min-w-0"
                      style={{ fontFamily: 'var(--font-mono)', fontSize: 13, lineHeight: 1.7 }}
                      dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
                    />
                  </div>
                ))}
              </div>
            )}
            </>
          )}
        </div>

          </div>
        </div>

        {confirmSaveOpen && (
          <div className="absolute inset-0 z-20 flex items-center justify-center rounded-xl bg-[#0d0d0d]/75 p-6 backdrop-blur-sm"
            onClick={() => setConfirmSaveOpen(false)}>
            <div role="dialog" aria-modal="true" aria-labelledby="triage-confirm-title"
              onClick={e => e.stopPropagation()}
              className="w-full max-w-sm rounded-xl border border-[#2a2a2a] bg-[#141414] p-5 shadow-2xl">
              <div id="triage-confirm-title" className="text-sm font-medium text-[#e8e8e8]">
                Apply to identical pastes?
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#888888]">
                This paste has {paste?.duplicate_count && paste.duplicate_count >= 100
                  ? '100+'
                  : paste?.duplicate_count || 0} identical {(paste?.duplicate_count || 0) === 1 ? 'copy' : 'copies'} in the index.
                Apply this decision only here, or to all {paste?.duplicate_count && paste.duplicate_count >= 100
                  ? 'of them'
                  : `${(paste?.duplicate_count || 0) + 1} copies`}?
              </p>
              <div className="mt-4 flex items-center justify-end gap-2">
                <button onClick={() => setConfirmSaveOpen(false)}
                  className="rounded-md px-2.5 py-1.5 text-xs text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                  Cancel
                </button>
                <button onClick={() => performSave(false, true)} disabled={triageSaving}
                  className="rounded-md border border-[#ff004d]/40 px-3 py-1.5 text-xs text-[#ff004d] transition-all hover:bg-[#ff004d]/10 disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  All {paste?.duplicate_count && paste.duplicate_count >= 100
                    ? 'copies'
                    : `${(paste?.duplicate_count || 0) + 1} copies`}
                </button>
                <button onClick={() => performSave(false, false)} disabled={triageSaving}
                  className="rounded-md bg-[#ff004d] px-3.5 py-1.5 text-xs font-medium text-[#0d0d0d] transition-all hover:bg-[#ff1a5e] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
                  Just this paste
                </button>
              </div>
            </div>
          </div>
        )}
        {confirmClose && (
          <div className="absolute inset-0 z-30 flex items-center justify-center rounded-xl bg-[#0d0d0d]/75 p-6 backdrop-blur-sm"
            onClick={() => setConfirmClose(false)}>
            <div role="dialog" aria-modal="true" aria-labelledby="close-analyzing-title"
              onClick={e => e.stopPropagation()}
              className="w-full max-w-sm rounded-xl border border-[#2a2a2a] bg-[#141414] p-5 shadow-2xl">
              <div id="close-analyzing-title" className="text-sm font-medium text-[#ff004d]">
                Close while analyzing?
              </div>
              <p className="mt-1.5 text-xs leading-relaxed text-[#888888]">
                The LLM analysis is still running. Closing this paste will discard the result
                when it finishes.
              </p>
              <div className="mt-4 flex items-center justify-end gap-2">
                <button onClick={() => setConfirmClose(false)}
                  className="rounded-md px-2.5 py-1.5 text-xs text-[#666666] transition-colors hover:text-[#bbbbbb] cursor-pointer">
                  Keep analyzing
                </button>
                <button onClick={() => { llmAbortRef.current?.abort(); onClose() }}
                  className="rounded-md border border-[#ff004d] px-3 py-1.5 text-xs text-[#ff004d] transition-all hover:bg-[#ff004d]/10 cursor-pointer">
                  Close anyway
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}