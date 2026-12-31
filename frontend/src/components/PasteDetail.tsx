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
import { fetchPasteDetail, updateTriage, applyTriageToIdentical, acceptTriageSuggestion, dismissTriageSuggestion, fetchTriageHistory, undoTriageEvent, undoTriageBatch, fetchRelatedPastes, fetchIndicatorPastes, fetchIndicatorStatus, triageSelected } from '../hooks/usePastes'
import type { TriageEvent, RelatedResult } from '../hooks/usePastes'
import {
  extractSearchTerms,
  formatSize,
  highlightSearchHtml,
  renderMarkdown,
  splitHighlighted,
} from '../lib/utils'
import { lockScroll } from '../lib/scrollLock'
import type { PivotChip } from '../lib/pivots'
import { MAX_INDICATOR_CHIPS, pivotKey } from '../lib/pivots'
import { hasCapability } from '../lib/permissions'
import PivotTray from './PivotTray'
import Button from '../ui/Button'
import IconButton from '../ui/IconButton'
import Spinner from '../ui/Spinner'
import LoadingState from '../ui/LoadingState'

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
const MAX_HIGHLIGHT_HTML = 1500000  // above this the span markup costs more than it is worth
const INDICATOR_VALUE_MAX = 512   // must match backend/database.py
const PREVIEW_COUNT = 3

type DetailTab = 'content' | 'findings' | 'triage'
type TriageSavingAction = 'save' | 'reset' | 'next' | 'leave' | 'accept' | 'dismiss'

interface Secret { type: string; line: number; match: string }
interface PasteDetailData {
  id: string; filename: string; source: string; content: string
  content_type: string; size: number; has_passwords: boolean
  has_secrets: boolean; secrets_detail: Secret[] | null; first_seen: string
  secrets_detail_truncated?: number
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
  search_terms?: string[]
}
interface PasteNavigation {
  position: number
  total: number
  previousId: string | null
  nextId: string | null
  inList?: boolean
  returnId?: string | null
}
interface Props {
  id: string
  role?: string
  onClose: () => void
  onTriageSaved?: () => void
  onOpenPaste?: (id: string) => void
  navigation?: PasteNavigation | null
  searchQuery?: string
  pivotTray: PivotChip[]
  onAddPivot: (chip: PivotChip) => void
  onRemovePivot: (key: string) => void
  onApplyPivots: () => void
  onClearPivots: () => void
}

const TRIAGE_OPTIONS = [
  { id: 'new', label: 'New', color: 'var(--color-subtle)' },
  { id: 'reviewed', label: 'Reviewed', color: 'var(--color-success)' },
  { id: 'false_positive', label: 'False positive', color: 'var(--color-warning)' },
  { id: 'escalated', label: 'Needs action', color: 'var(--color-high)' },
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

function PinIcon({ size = 12, filled = false }: { size?: number; filled?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="2" strokeLinecap="round"
      strokeLinejoin="round" aria-hidden="true">
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
    </svg>
  )
}

function scrollMarkIntoView(container: HTMLElement, mark: HTMLElement) {
  const containerRect = container.getBoundingClientRect()
  const markRect = mark.getBoundingClientRect()
  const targetTop = container.scrollTop
    + (markRect.top - containerRect.top)
    - (container.clientHeight - markRect.height) / 2
  container.scrollTop = Math.max(0, targetTop)

  const gutter = mark.closest('code')?.previousElementSibling
  const gutterWidth = gutter instanceof HTMLElement
    ? gutter.getBoundingClientRect().width
    : 0
  const markCenter = markRect.left - containerRect.left + markRect.width / 2
  const visibleCenter = (container.clientWidth + gutterWidth) / 2
  const maxScrollLeft = Math.max(0, container.scrollWidth - container.clientWidth)
  const targetLeft = Math.min(
    maxScrollLeft,
    Math.max(0, container.scrollLeft + markCenter - visibleCenter),
  )
  container.scrollLeft = targetLeft
}

export default function PasteDetail({
  id, role = 'viewer', onClose, onTriageSaved, onOpenPaste, navigation = null, searchQuery = '',
  pivotTray, onAddPivot, onRemovePivot, onApplyPivots, onClearPivots,
}: Props) {
  const canTriage = hasCapability(role, 'triage_single')
  const canRunLlm = hasCapability(role, 'run_llm')
  const canExport = hasCapability(role, 'export_data')
  const canUndoBatch = hasCapability(role, 'undo_batch')
  const [paste, setPaste] = useState<PasteDetailData | null>(null)
  const [loading, setLoading] = useState(true)
  const [fetchError, setFetchError] = useState(false)
  const [copied, setCopied] = useState(false)
  const [toastMessage, setToastMessage] = useState<string | null>(null)
  const toastTimerRef = useRef<number | null>(null)
  const [mobileTab, setMobileTab] = useState<DetailTab>('content')
  const fetchReqId = useRef(0)
  const modalRef = useRef<HTMLDivElement | null>(null)

  // Related copies and indicator pivot state.
  const [related, setRelated] = useState<RelatedResult | null>(null)
  const [relatedLoading, setRelatedLoading] = useState(false)
  const [relatedMoreLoading, setRelatedMoreLoading] = useState(false)
  const [relatedError, setRelatedError] = useState<string | null>(null)
  const [relatedExpanded, setRelatedExpanded] = useState(false)
  const [relatedTab, setRelatedTab] = useState<'identical' | 'value'>('identical')
  const [secretsExpanded, setSecretsExpanded] = useState(false)
  const [indicatorReady, setIndicatorReady] = useState(true)
  const [pivot, setPivot] = useState<{ type: string; value: string } | null>(null)
  const [pivotData, setPivotData] = useState<RelatedResult | null>(null)
  const [pivotLoading, setPivotLoading] = useState(false)
  const [pivotError, setPivotError] = useState<string | null>(null)
  const [pivotMoreError, setPivotMoreError] = useState<string | null>(null)
  const [pivotExpanded, setPivotExpanded] = useState(false)
  const [matchCount, setMatchCount] = useState(0)
  const [activeMatch, setActiveMatch] = useState(0)
  const contentScrollRef = useRef<HTMLDivElement | null>(null)
  const pivotReqId = useRef(0)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [bulkStatus, setBulkStatus] = useState('reviewed')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [exportBusy, setExportBusy] = useState(false)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)
  const [bulkError, setBulkError] = useState<string | null>(null)
  const [bulkBatchId, setBulkBatchId] = useState<string | null>(null)
  const [bulkBatchIds, setBulkBatchIds] = useState<string[]>([])
  const [bulkUndoBusy, setBulkUndoBusy] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  // Triage state
  const [triageStatus, setTriageStatus] = useState('new')
  const [triageNote, setTriageNote] = useState('')
  const [savingAction, setSavingAction] = useState<TriageSavingAction | null>(null)
  const triageSaving = savingAction !== null
  const [triageMsg, setTriageMsg] = useState<string | null>(null)
  const [applyToIdentical, setApplyToIdentical] = useState(true)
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
  const llmAbortRef = useRef<AbortController | null>(null)
  const [leaveRequest, setLeaveRequest] = useState<{ action: () => void } | null>(null)
  const [leaveError, setLeaveError] = useState<string | null>(null)
  const triageDirty = !!paste &&
    (triageStatus !== (paste.triage_status || 'new') ||
     triageNote !== (paste.triage_note || ''))

  useEffect(() => {
    const reqId = ++fetchReqId.current
    setLoading(true)
    setFetchError(false)
    setLlmResponse(null)
    setLlmError(null)

    // Fetch paste detail and, when permitted, LLM config in parallel
    const llmConfigPromise = canRunLlm
      ? fetch('/api/llm/config').then(r => r.ok ? r.json() : { configured: false }).then(d => Boolean(d.configured)).catch(() => false)
      : Promise.resolve(false)
    Promise.all([
      fetchPasteDetail<PasteDetailData>(id, searchQuery),
      llmConfigPromise,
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
  }, [id, reloadKey, searchQuery, canRunLlm])

  const relatedCount = paste?.id === id ? (paste.duplicate_count || 0) : 0

  useEffect(() => {
    setMobileTab('content')
    setSecretsExpanded(false)
    setApplyToIdentical(true)
    setRelatedTab('identical')
    setSelectedIds(new Set())
    setBulkMsg(null)
    setBulkError(null)
    setBulkBatchId(null)
    setBulkBatchIds([])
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
    setPivotMoreError(null)
    setPivotExpanded(false)
    setSelectedIds(new Set())
    setBulkMsg(null)
    setBulkError(null)
    setBulkBatchId(null)
    setBulkBatchIds([])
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

  // Keep keyboard focus inside the modal and restore it on close.
  useEffect(() => {
    const el = modalRef.current
    if (!el) return
    const previous = document.activeElement as HTMLElement | null
    el.focus()
    const selector =
      'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const items = Array.from(el.querySelectorAll<HTMLElement>(selector))
        .filter(item => item.offsetParent !== null)
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      if (document.activeElement === el) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    el.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('keydown', onKey)
      previous?.focus?.()
    }
  }, [])

  // Lock background scrolling while the modal is open.
  useEffect(() => lockScroll(), [])

  // Drop the in-flight analysis request when the modal unmounts.
  useEffect(() => () => llmAbortRef.current?.abort(), [])

  const requestLeave = (action: () => void) => {
    if (llmLoading || triageDirty) {
      setLeaveError(null)
      setLeaveRequest({ action })
      return
    }
    action()
  }

  const cancelLeave = () => {
    if (triageSaving) return
    setLeaveRequest(null)
    setLeaveError(null)
  }

  const discardAndLeave = () => {
    if (!leaveRequest || triageSaving) return
    const action = leaveRequest.action
    if (llmLoading) llmAbortRef.current?.abort()
    setLeaveRequest(null)
    setLeaveError(null)
    action()
  }

  const requestOpenPaste = (pasteId: string | null | undefined) => {
    if (!pasteId || triageSaving || !onOpenPaste) return
    const open = onOpenPaste
    requestLeave(() => open(pasteId))
  }

  // If the analysis finishes or fails while the warning is open and there is
  // no unsaved triage work, dismiss it.
  useEffect(() => {
    if (!llmLoading && !triageDirty) {
      setLeaveRequest(null)
      setLeaveError(null)
    }
  }, [llmLoading, triageDirty])

  // Warn on refresh or tab close while triage changes are unsaved.
  useEffect(() => {
    if (!triageDirty) return
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [triageDirty])

  // Closing, navigating away or applying the tray goes through one guard.
  const handleCloseRequest = () => requestLeave(onClose)

  // Auto-grow the note composer.
  useEffect(() => {
    const el = noteRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`
  }, [triageNote, paste])

  // Close the modal (or dismiss the leave warning) on Escape.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (leaveRequest) {
        cancelLeave()
        return
      }
      requestLeave(onClose)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose, leaveRequest, llmLoading, triageDirty, triageSaving])

  // J / K move to the next / previous paste in the loaded list.
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (leaveRequest || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return
      const key = e.key.toLowerCase()
      if (key !== 'j' && key !== 'k') return
      const target = e.target
      if (target instanceof HTMLElement &&
          (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' ||
           target.tagName === 'SELECT' || target.isContentEditable)) return
      if (!navigation || navigation.inList === false) return
      const targetId = key === 'j' ? navigation.nextId : navigation.previousId
      if (!targetId) return
      e.preventDefault()
      requestOpenPaste(targetId)
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [navigation, leaveRequest, llmLoading, triageDirty, triageSaving, onOpenPaste])

  const showToast = (message: string) => {
    setToastMessage(message)
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null)
      toastTimerRef.current = null
    }, 2500)
  }

  useEffect(() => () => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
  }, [])

  useEffect(() => {
    setToastMessage(null)
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
      toastTimerRef.current = null
    }
  }, [id])

  const handleCopy = () => {
    if (!paste) return
    if (!navigator.clipboard?.writeText) {
      showToast('Could not copy paste content')
      return
    }
    navigator.clipboard.writeText(paste.content).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 2000)
    }).catch(() => {
      showToast('Could not copy paste content')
    })
  }

  const handleCopyId = () => {
    if (!paste) return
    if (!navigator.clipboard?.writeText) {
      showToast('Could not copy paste ID')
      return
    }
    const pasteId = paste.filename || paste.id
    navigator.clipboard.writeText(pasteId).then(() => {
      showToast('Paste ID copied')
    }).catch(() => {
      showToast('Could not copy paste ID')
    })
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
    setRelatedTab('value')
    setPivotData(null)
    setPivotError(null)
    setPivotMoreError(null)
    setPivotExpanded(false)
    setSelectedIds(new Set())
    setBulkMsg(null)
    setBulkError(null)
    setBulkBatchId(null)
    setBulkBatchIds([])
    setPivotLoading(true)
    fetchIndicatorPastes(indicatorType, value, 1)
      .then(d => {
        if (pivotReqId.current !== reqId) return
        if (d) setPivotData(d)
        else setPivotError('Failed to load indicator matches')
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
    setPivotMoreError(null)
    setPivotLoading(true)
    fetchIndicatorPastes(pivot.type, pivot.value, nextPage)
      .then(d => {
        if (pivotReqId.current !== reqId) return
        if (!d) {
          setPivotMoreError('Failed to load more matches')
          return
        }
        setPivotData(prev => prev ? {
          ...d,
          results: [...prev.results, ...d.results],
        } : d)
      })
      .catch(e => {
        if (pivotReqId.current === reqId) {
          setPivotMoreError(e instanceof Error ? e.message : 'Failed to load more matches')
        }
      })
      .finally(() => {
        if (pivotReqId.current === reqId) setPivotLoading(false)
      })
  }

  const isPinned = (chip: PivotChip) =>
    pivotTray.some(c => pivotKey(c) === pivotKey(chip))

  const togglePivot = (chip: PivotChip) => {
    if (isPinned(chip)) onRemovePivot(pivotKey(chip))
    else onAddPivot(chip)
  }

  const toggleSelected = (pasteId: string) => {
    if (!selectedIds.has(pasteId) && selectedIds.size >= 200) {
      setBulkError('Select at most 200 pastes')
      return
    }
    setSelectedIds(prev => {
      const next = new Set(prev)
      if (next.has(pasteId)) next.delete(pasteId)
      else next.add(pasteId)
      return next
    })
    setBulkMsg(null)
    setBulkError(null)
  }

  const clearSelected = () => {
    setSelectedIds(new Set())
    setBulkMsg(null)
    setBulkError(null)
    setBulkBatchId(null)
    setBulkBatchIds([])
  }

  const applySelected = async () => {
    const ids = Array.from(selectedIds)
    if (!ids.length || bulkBusy) return
    setBulkBusy(true)
    setBulkMsg(null)
    setBulkError(null)
    setBulkBatchId(null)
    try {
      const res = await triageSelected(ids, bulkStatus)
      setBulkMsg(`Updated ${res.updated} of ${res.processed} selected paste${res.processed === 1 ? '' : 's'}.`)
      setBulkBatchId(res.batch_id)
      setBulkBatchIds(ids)
      if (ids.includes(id)) {
        setTriageStatus(bulkStatus)
        setTriageNote('')
      }
      setSelectedIds(new Set())
      onTriageSaved?.()
    } catch (e: unknown) {
      setBulkError(e instanceof Error ? e.message : 'Failed to update selected pastes')
    } finally {
      setBulkBusy(false)
    }
  }

  const undoSelectedBatch = async () => {
    if (!bulkBatchId || bulkUndoBusy) return
    setBulkUndoBusy(true)
    setBulkError(null)
    try {
      const res = await undoTriageBatch(bulkBatchId)
      setBulkMsg(`Undid ${res.undone} paste${res.undone === 1 ? '' : 's'} from this batch.`)
      if (bulkBatchIds.includes(id)) setReloadKey(v => v + 1)
      setBulkBatchId(null)
      setBulkBatchIds([])
      onTriageSaved?.()
    } catch (e: unknown) {
      setBulkError(e instanceof Error ? e.message : 'Failed to undo this batch')
    } finally {
      setBulkUndoBusy(false)
    }
  }

  const exportSelected = async () => {
    const ids = Array.from(selectedIds)
    if (!ids.length || exportBusy) return
    setExportBusy(true)
    setBulkMsg(null)
    setBulkError(null)
    try {
      const params = ids.map(pasteId => `ids=${encodeURIComponent(pasteId)}`).join('&')
      const res = await fetch(`/api/pastes/export?format=json&${params}`)
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const detail = body && typeof body === 'object'
          ? (body as { detail?: unknown }).detail
          : undefined
        throw new Error(
          typeof detail === 'string' && detail ? detail : `HTTP ${res.status}`,
        )
      }
      const blob = await res.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'blacksignal-selection.json'
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)
      setBulkMsg(`Exported ${ids.length} selected paste${ids.length === 1 ? '' : 's'}.`)
    } catch (e: unknown) {
      setBulkError(e instanceof Error ? e.message : 'Failed to export selected pastes')
    } finally {
      setExportBusy(false)
    }
  }

  const openRelatedPaste = (pasteId: string) => {
    requestOpenPaste(pasteId)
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
    const p = await fetchPasteDetail<PasteDetailData>(id, searchQuery)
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

  const performSave = async (
    reset: boolean,
    applyAll: boolean,
    action: 'save' | 'reset' | 'next' | 'leave',
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!paste || triageSaving) return { ok: false, error: 'Save already in progress' }
    const status = reset ? 'new' : triageStatus
    const note = reset ? '' : triageNote
    setSavingAction(action)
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
      return { ok: true }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : 'Save failed'
      setTriageMsg(message)
      return { ok: false, error: message }
    } finally {
      setSavingAction(null)
    }
  }

  const handleSaveClick = () => {
    if (!paste || triageSaving) return
    const applyAll = applyToIdentical && (paste.duplicate_count || 0) > 0
    void performSave(false, applyAll, 'save')
  }

  const saveAndLeave = async () => {
    if (!leaveRequest || !triageDirty || triageSaving) return
    setLeaveError(null)
    const action = leaveRequest.action
    const applyAll = applyToIdentical && (paste?.duplicate_count || 0) > 0
    const result = await performSave(false, applyAll, 'leave')
    if (!result.ok) {
      setLeaveError(result.error || 'Save failed')
      return
    }
    if (llmLoading) llmAbortRef.current?.abort()
    setLeaveRequest(null)
    setLeaveError(null)
    action()
  }

  const handleSaveAndNext = async () => {
    if (!paste || triageSaving || !triageDirty || !navigation || navigation.inList === false) return
    const nextId = navigation.nextId
    const open = onOpenPaste
    const applyAll = applyToIdentical && (paste.duplicate_count || 0) > 0
    const result = await performSave(false, applyAll, 'next')
    if (!result.ok) return
    if (!nextId || !open) return
    if (llmLoading) llmAbortRef.current?.abort()
    setLeaveRequest(null)
    setLeaveError(null)
    open(nextId)
  }

  const handleAcceptSuggestion = async () => {
    if (!paste || triageSaving) return
    setSavingAction('accept')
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
      setSavingAction(null)
    }
  }

  const handleDismissSuggestion = async () => {
    if (!paste || triageSaving) return
    setSavingAction('dismiss')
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
      setSavingAction(null)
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
  const unsavedChanges: { label: string; value: string }[] = []
  if (paste) {
    if (triageStatus !== (paste.triage_status || 'new')) {
      unsavedChanges.push({
        label: 'Status',
        value: `${savedTriage.label} → ${currentTriage.label}`,
      })
    }
    const savedNote = paste.triage_note || ''
    if (triageNote !== savedNote) {
      unsavedChanges.push({
        label: 'Note',
        value: !savedNote ? 'added' : !triageNote ? 'cleared' : 'edited',
      })
    }
  }
  const relatedTotal = related?.total ?? relatedCount
  const canExpandRelated = relatedTotal > PREVIEW_COUNT
  const relatedVisible = related
    ? (relatedExpanded ? related.results : related.results.slice(0, PREVIEW_COUNT))
    : []
  const secrets = paste?.secrets_detail || []
  const secretsTotal = secrets.length
  const canExpandSecrets = secretsTotal > PREVIEW_COUNT
  const secretsVisible = secretsExpanded ? secrets : secrets.slice(0, PREVIEW_COUNT)
  const pivotTotal = pivotData?.total ?? 0
  const canExpandPivot = pivotTotal > PREVIEW_COUNT
  const pivotVisible = pivotData
    ? (pivotExpanded ? pivotData.results : pivotData.results.slice(0, PREVIEW_COUNT))
    : []
  const hasRelated = relatedTotal > 0 || relatedLoading || !!relatedError
  const hasPivot = !!pivot || pivotLoading || !!pivotError || !!pivotData
  const showInvestigation = hasRelated || hasPivot
  const investigationTab: 'identical' | 'value' = hasRelated
    ? (hasPivot ? relatedTab : 'identical')
    : 'value'
  const sourcePinned = !!paste && isPinned({ kind: 'source', value: paste.source })
  const contentTypePinned = !!paste && isPinned({ kind: 'content_type', value: paste.content_type })
  const indicatorLimitReached =
    pivotTray.filter(c => c.kind === 'indicator').length >= MAX_INDICATOR_CHIPS

  const renderInvestigationRow = (
    r: RelatedResult['results'][number],
    selectable: boolean,
  ) => (
    <div key={r.id} className="flex items-start gap-2">
      {selectable && (
        <input
          type="checkbox"
          checked={selectedIds.has(r.id)}
          onChange={() => toggleSelected(r.id)}
          aria-label={`Select ${r.filename}`}
          className="mt-2 h-3.5 w-3.5 shrink-0 cursor-pointer"
          style={{ accentColor: 'var(--color-accent)' }}
        />
      )}
      <button onClick={() => openRelatedPaste(r.id)}
        className="min-w-0 flex-1 text-left rounded-control border border-line bg-bg px-2.5 py-1.5 transition-colors hover:border-line-strong cursor-pointer">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="text-label text-ink">{r.source}</span>
            <span className="truncate text-label text-subtle"
              style={{ fontFamily: 'var(--font-mono)' }}>{r.filename}</span>
          </div>
          <span className="shrink-0 text-label text-subtle">
            {r.first_seen ? r.first_seen.slice(0, 10) : ''}
          </span>
        </div>
      </button>
    </div>
  )

  const findingsCount = secretsTotal + relatedTotal
  const suggestion = paste?.triage_suggestion ? {
    label: paste.triage_suggestion === 'false_positive' ? 'False positive'
      : paste.triage_suggestion === 'escalated' ? 'Needs action' : 'Reviewed',
    color: paste.triage_suggestion === 'false_positive' ? 'var(--color-warning)'
      : paste.triage_suggestion === 'escalated' ? 'var(--color-high)' : 'var(--color-success)',
    pct: Math.round((paste.triage_suggestion_confidence ?? 0) * 100),
  } : null
  const canReset = triageStatus !== 'new' || triageNote !== ''

  const highlighted = useMemo(() => {
    if (!paste) return ''
    const txt = paste.content || ''
    const input = txt.length > RENDER_CHAR_LIMIT ? txt.slice(0, RENDER_CHAR_LIMIT) : txt
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const lang = TYPE_LANG_MAP[paste.content_type]
    if (!lang) return esc(input)
    try {
      const html = hljs.highlight(input, { language: lang }).value
      // Minified JSON and similar inputs expand to megabytes of span markup.
      // A single code node with that much HTML takes seconds to lay out, so
      // keep the text readable and drop the colour for those pastes.
      return html.length > MAX_HIGHLIGHT_HTML ? esc(input) : html
    } catch {
      return esc(input)
    }
  }, [paste])

  const clientSearchTerms = useMemo(
    () => extractSearchTerms(searchQuery),
    [searchQuery],
  )
  const searchTerms = useMemo(() => {
    if (paste && Array.isArray(paste.search_terms)) return paste.search_terms
    return clientSearchTerms
  }, [paste, clientSearchTerms])

  const highlightedLines = useMemo(() => {
    if (!highlighted) return []
    const lines = splitHighlighted(highlighted)
    if (!searchTerms.length) return lines
    return lines.map(line => highlightSearchHtml(line, searchTerms))
  }, [highlighted, searchTerms])

  // Enforce the line cap while rendering. `isTruncated` below explains it.
  const visibleLines = useMemo(
    () => highlightedLines.slice(0, RENDER_LINE_LIMIT),
    [highlightedLines],
  )

  const searchMatchLines = useMemo(() => {
    const matches = new Set<number>()
    if (!searchTerms.length) return matches
    visibleLines.forEach((lineHtml, index) => {
      if (lineHtml.includes('<mark class="search-highlight">')) {
        matches.add(index + 1)
      }
    })
    return matches
  }, [visibleLines, searchTerms])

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

  // Build the rendered rows once per paste. Without this every keystroke in
  // the triage note would rebuild thousands of line elements.
  const contentLines = useMemo(
    () => visibleLines.map((lineHtml, i) => {
      const isSearchLine = searchMatchLines.has(i + 1)
      return (
        <div key={i} className="flex items-start pr-4">
          <div
            className="sticky left-0 z-10 flex shrink-0 self-stretch bg-bg"
            style={{ paddingLeft: '1rem', paddingRight: '0.75rem' }}
          >
            <code
              className="hljs block shrink-0 select-none text-right"
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 13,
                lineHeight: 1.7,
                color: isSearchLine ? 'var(--color-warning)' : 'var(--color-subtle)',
                paddingRight: '0.75rem',
                borderRight: '1px solid var(--color-line)',
                ...(isSearchLine ? { backgroundColor: 'rgba(217,164,65,0.12)' } : {}),
                ...(secretLines.has(i + 1) ? { borderLeft: '2px solid rgba(255,0,77,0.5)' } : {}),
              }}
            >{i + 1}</code>
          </div>
          <code
            className="hljs block whitespace-pre shrink-0"
            style={{ fontFamily: 'var(--font-mono)', fontSize: 13, lineHeight: 1.7 }}
            dangerouslySetInnerHTML={{ __html: lineHtml || ' ' }}
          />
        </div>
      )
    }),
    [visibleLines, secretLines, searchMatchLines],
  )

  useEffect(() => {
    const container = contentScrollRef.current
    if (!container) {
      setMatchCount(0)
      setActiveMatch(0)
      return
    }
    const marks = Array.from(
      container.querySelectorAll<HTMLElement>('mark.search-highlight'),
    )
    setMatchCount(marks.length)
    if (!marks.length) {
      setActiveMatch(0)
      return
    }
    marks.forEach((mark, index) => mark.classList.toggle('active', index === 0))
    setActiveMatch(0)
    scrollMarkIntoView(container, marks[0])
  }, [highlightedLines, loading])

  const moveMatch = (delta: number) => {
    const container = contentScrollRef.current
    if (!container) return
    const marks = Array.from(
      container.querySelectorAll<HTMLElement>('mark.search-highlight'),
    )
    if (!marks.length) return
    const current = marks.findIndex(mark => mark.classList.contains('active'))
    const next = current < 0
      ? (delta > 0 ? 0 : marks.length - 1)
      : (current + delta + marks.length) % marks.length
    marks.forEach((mark, index) => mark.classList.toggle('active', index === next))
    setActiveMatch(next)
    scrollMarkIntoView(container, marks[next])
  }

  const llmResponseHtml = useMemo(
    () => llmResponse ? renderMarkdown(llmResponse) : null,
    [llmResponse],
  )

  return (
    <div onClick={handleCloseRequest} role="dialog" aria-modal="true" aria-label="Paste detail"
      className="fixed inset-0 z-50 flex items-center justify-center bg-bg/70 overflow-y-hidden p-0 xl:p-4">
      <div ref={modalRef} tabIndex={-1} onClick={e => e.stopPropagation()} className="relative flex h-[100dvh] max-h-none w-full flex-col overflow-hidden border-0 bg-bg focus:outline-none focus-visible:outline-none xl:h-[92vh] xl:max-h-[92vh] xl:max-w-7xl xl:rounded-modal xl:border xl:border-line">
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-line p-4">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span className="text-body-lg text-ink font-medium">{paste?.source || 'Paste Detail'}</span>
              {paste && (
                <button
                  onClick={() => togglePivot({ kind: 'source', value: paste.source })}
                  title={sourcePinned
                    ? 'Remove this source from the investigation tray'
                    : 'Pin this source to the investigation tray'}
                  aria-label={sourcePinned
                    ? 'Remove this source from the investigation tray'
                    : 'Pin this source to the investigation tray'}
                  aria-pressed={sourcePinned}
                  className={`flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer ${
                    sourcePinned
                      ? 'bg-accent/10 text-accent'
                      : 'text-subtle hover:bg-raised hover:text-ink'
                  }`}
                >
                  <PinIcon size={11} filled={sourcePinned} />
                </button>
              )}
            </span>
            <span className="inline-flex items-center gap-1 whitespace-nowrap">
              <span className="text-meta text-subtle">{paste?.content_type}</span>
              {paste && (
                <button
                  onClick={() => togglePivot({ kind: 'content_type', value: paste.content_type })}
                  title={contentTypePinned
                    ? 'Remove this content type from the investigation tray'
                    : 'Pin this content type to the investigation tray'}
                  aria-label={contentTypePinned
                    ? 'Remove this content type from the investigation tray'
                    : 'Pin this content type to the investigation tray'}
                  aria-pressed={contentTypePinned}
                  className={`flex h-5 w-5 items-center justify-center rounded transition-colors cursor-pointer ${
                    contentTypePinned
                      ? 'bg-accent/10 text-accent'
                      : 'text-subtle hover:bg-raised hover:text-ink'
                  }`}
                >
                  <PinIcon size={11} filled={contentTypePinned} />
                </button>
              )}
            </span>
            {paste ? (
              <button
                type="button"
                onClick={handleCopyId}
                title={`Copy paste ID: ${paste.filename || paste.id}`}
                aria-label={`Copy paste ID ${paste.filename || paste.id}`}
                className="-mx-1 inline-flex min-h-9 max-w-[220px] items-center truncate rounded-control px-1 py-0.5 text-meta text-subtle transition-colors hover:bg-raised hover:text-ink cursor-pointer sm:min-h-0"
                style={{ fontFamily: 'var(--font-mono)' }}
              >
                {paste.filename || paste.id}
              </button>
            ) : null}
            {paste?.triage_status && (
              <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-label whitespace-nowrap"
                style={{
                  color: savedTriage.color,
                  borderColor: `${savedTriage.color}44`,
                  backgroundColor: `${savedTriage.color}12`,
                }}>
                <TriageIcon id={savedTriage.id} size={10} />
                {savedTriage.label}
              </span>
            )}
            <span className="text-label text-subtle whitespace-nowrap">Indexed: {paste?.first_seen?.slice(0, 10)}</span>
            <span className="text-label text-subtle whitespace-nowrap">{formatSize(paste?.size || 0)}</span>
            {paste?.content && paste.content.length > SCAN_LIMIT && !paste.fully_scanned && (
              <span className="text-label px-1.5 py-0.5 rounded bg-warning/10 text-warning/80 whitespace-nowrap"
                title="Only first defined chars were scanned. Line numbers and detected secrets beyond this limit may be incorrect.">
                partial scan
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {navigation && (
              <div className="flex items-center gap-1" role="group" aria-label="Paste navigation">
                {navigation.inList === false ? (
                  <>
                    <span className="inline-flex items-center whitespace-nowrap rounded-full border border-line bg-surface px-2 py-0.5 text-label text-muted"
                      title="This paste is a related copy and is not part of the loaded list">
                      Related copy
                    </span>
                    {navigation.returnId && (
                      <Button variant="ghost" size="sm"
                        onClick={() => requestOpenPaste(navigation.returnId)}
                        disabled={triageSaving}
                        title={`Return to paste ${navigation.position} of ${navigation.total} in the loaded list`}>
                        Back to list
                      </Button>
                    )}
                  </>
                ) : (
                  <>
                    <span className="px-1 text-label text-subtle tabular-nums whitespace-nowrap"
                      title="Position on this loaded page only; use Pastes pagination for other pages">
                      {navigation.position} of {navigation.total} on this page
                    </span>
                    <IconButton
                      label={navigation.previousId ? 'Previous paste (K)' : 'Start of loaded page'}
                      onClick={() => requestOpenPaste(navigation.previousId)}
                      disabled={!navigation.previousId || triageSaving}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m15 18-6-6 6-6" />
                      </svg>
                    </IconButton>
                    <IconButton
                      label={navigation.nextId ? 'Next paste (J)' : 'End of loaded page'}
                      onClick={() => requestOpenPaste(navigation.nextId)}
                      disabled={!navigation.nextId || triageSaving}>
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="m9 18 6-6-6-6" />
                      </svg>
                    </IconButton>
                  </>
                )}
              </div>
            )}
            {canRunLlm && (
              <Button variant="secondary" size="sm"
                onClick={handleLlmSummarize}
                disabled={llmLoading || !llmConfigured}
                title={!llmConfigured ? 'Ask an administrator to configure an OpenRouter API key' : 'Analyze this paste with LLM'}>
                {llmLoading ? (
                  <>
                    <Spinner size={12} />
                    Analyzing...
                  </>
                ) : llmResponse ? 'Analyze again' : 'Analyze with LLM'}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={handleDownload}>Download</Button>
            <IconButton label="Close paste detail" onClick={handleCloseRequest}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M18 6 6 18M6 6l12 12" />
              </svg>
            </IconButton>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1 border-b border-line px-3 pt-2 xl:hidden">
          {([
            { id: 'content', label: 'Content' },
            { id: 'findings', label: findingsCount ? `Findings (${findingsCount})` : 'Findings' },
            { id: 'triage', label: 'Triage' },
          ] as const).map(t => (
            <button key={t.id} onClick={() => setMobileTab(t.id)}
              className={`rounded-t-md border-b-2 px-3 py-2 text-meta transition-colors cursor-pointer ${
                mobileTab === t.id
                  ? 'border-accent text-ink'
                  : 'border-transparent text-subtle hover:text-ink'
              }`}>
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
          <div className={`${mobileTab === 'content' ? 'hidden' : 'flex'} min-h-0 flex-1 flex-col overflow-y-auto border-line xl:order-2 xl:flex xl:w-[40%] xl:min-w-[400px] xl:max-w-[520px] xl:flex-none xl:shrink-0 xl:border-l`}>
            <div className={`${mobileTab === 'triage' ? 'block' : 'hidden'} xl:block`}>
        {paste && (
          <div className="border-b border-line bg-surface p-4"
            style={{ borderLeft: `2px solid ${currentTriage.color}` }}>
            {changedSinceTriage && (
              <div className="mb-3 flex items-center gap-2 rounded-panel border border-warning/25 bg-warning/[0.08] px-3 py-2 text-label text-warning/90">
                <TriageIcon id="escalated" size={13} />
                Content changed since this review
              </div>
            )}
            {paste.triage_auto && paste.triage_source ? (
              <div className="mb-3 flex items-center gap-2 rounded-panel border border-info/20 bg-info/5 px-3 py-2 text-label text-info/80">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />
                </svg>
                <span>
                  {(paste.triage_source || '').startsWith('llm:')
                    ? 'Auto-applied by LLM'
                    : 'Auto-applied from identical'}
                </span>
                <code className="rounded bg-info/10 px-1.5 py-0.5 text-label">{paste.triage_source}</code>
              </div>
            ) : null}

            {suggestion && (
              <div className="mb-3 rounded-panel border p-3"
                style={{ borderColor: `${suggestion.color}33`, backgroundColor: `${suggestion.color}0d` }}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-label text-muted">
                    LLM suggests{' '}
                    <span className="font-medium" style={{ color: suggestion.color }}>{suggestion.label}</span>
                    <span className="text-subtle"> · {suggestion.pct}%</span>
                  </div>
                  {canTriage && (
                    <div className="flex items-center gap-2">
                      <button onClick={handleAcceptSuggestion} disabled={triageSaving}
                        className="rounded-control border border-success/40 px-2.5 py-1 text-label text-success transition-all hover:bg-success/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                        Accept
                      </button>
                      <button onClick={handleDismissSuggestion} disabled={triageSaving}
                        className="rounded-control px-2 py-1 text-label text-subtle transition-colors hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                        Dismiss
                      </button>
                    </div>
                  )}
                </div>
                {paste.triage_suggestion_reason && (
                  <div className="mt-1 text-label leading-relaxed text-subtle">{paste.triage_suggestion_reason}</div>
                )}
              </div>
            )}

            <div className="mb-2 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full"
                  style={{ backgroundColor: currentTriage.color }} />
                <span className="text-label font-medium tracking-[0.08em] text-subtle">TRIAGE</span>
              </div>
              <div className="flex min-w-0 items-center justify-end gap-2">
                {triageDirty && (
                  <span role="status" aria-live="polite"
                    className="inline-flex shrink-0 items-center gap-1 rounded-full border border-warning/30 bg-warning/[0.08] px-1.5 py-0.5 text-label text-warning/90 whitespace-nowrap">
                    <span className="h-1 w-1 rounded-full bg-warning" />
                    Unsaved changes
                  </span>
                )}
                <div className="truncate text-label text-subtle">
                  {paste.triage_status && paste.triage_status !== 'new' && paste.triage_reviewer
                    ? `${paste.triage_reviewer} · ${paste.triage_updated_at ? new Date(paste.triage_updated_at).toLocaleString() : 'just now'}`
                    : 'Not reviewed'}
                </div>
              </div>
            </div>

            <div role="radiogroup" aria-label="Triage status"
              className="grid grid-cols-2 gap-1 rounded-panel border border-line bg-surface p-1">
              {TRIAGE_OPTIONS.map(opt => {
                const active = triageStatus === opt.id
                return (
                  <button key={opt.id} role="radio" aria-checked={active}
                    disabled={!canTriage}
                    onClick={() => { if (canTriage) setTriageStatus(opt.id) }}
                    className={`flex items-center justify-center gap-1.5 rounded-panel border px-2 py-2 text-label font-medium transition-all duration-150 ${
                      canTriage ? 'cursor-pointer' : 'cursor-default'
                    } ${
                      active
                        ? ''
                        : 'border-transparent text-subtle hover:bg-raised hover:text-muted'
                    }`}
                    style={active ? {
                      color: opt.color,
                      borderColor: `${opt.color}55`,
                      backgroundColor: `${opt.color}14`,
                    } : undefined}>
                    <TriageIcon id={opt.id} size={13} />
                    <span>{opt.label}</span>
                  </button>
                )
              })}
            </div>

            <div className="mt-3">
              <div className="mb-1 flex items-center justify-between">
                <span className="text-label tracking-[0.08em] text-subtle">NOTE</span>
                {triageNote.length >= 1800 && (
                  <span className="text-label text-subtle">{triageNote.length}/2000</span>
                )}
              </div>
              <textarea
                ref={noteRef}
                value={triageNote}
                onChange={e => setTriageNote(e.target.value)}
                maxLength={2000}
                rows={1}
                readOnly={!canTriage}
                placeholder={canTriage ? 'Add a note' : 'No note'}
                style={{ colorScheme: 'dark' }}
                className={`w-full resize-none overflow-y-auto rounded-panel border border-line bg-surface px-3 py-2 text-meta leading-relaxed text-ink outline-none transition-colors placeholder:text-subtle focus:border-accent ${canTriage ? '' : 'cursor-default opacity-80'}`}
              />
            </div>

            {canTriage && paste && (paste.duplicate_count || 0) > 0 && (
              <label className="mt-2.5 flex items-start gap-2 text-label text-muted cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyToIdentical}
                  onChange={e => setApplyToIdentical(e.target.checked)}
                  disabled={triageSaving}
                  className="mt-0.5 accent-accent"
                />
                <span>
                  Apply this decision to all{' '}
                  {((paste.duplicate_count || 0) + 1).toLocaleString()} identical copies when saving
                </span>
              </label>
            )}

            <div className="mt-2.5 flex items-center justify-between gap-3">
              <div className="min-h-[26px] flex items-center">
                {triageMsg && <span role="status" aria-live="polite" className="text-label text-muted">{triageMsg}</span>}
              </div>

              <div className="flex items-center gap-2">
                {canTriage ? (
                  <>
                    <Button variant="ghost" size="sm" onClick={() => void performSave(true, false, 'reset')}
                      disabled={triageSaving || !canReset}
                      style={savingAction === 'reset' ? { opacity: 1 } : undefined}>
                      {savingAction === 'reset' ? 'Resetting...' : 'Reset'}
                    </Button>
                    <Button variant="primary" size="sm" onClick={handleSaveClick}
                      disabled={triageSaving || !triageDirty}
                      style={savingAction === 'save' ? { opacity: 1 } : undefined}>
                      {savingAction === 'save' ? (
                        <><Spinner size={11} className="border-t-bg border-r-bg/60" /> Saving...</>
                      ) : 'Save'}
                    </Button>
                    {navigation && navigation.inList !== false && (
                      <Button variant="secondary" size="sm" onClick={() => void handleSaveAndNext()}
                        disabled={triageSaving || !triageDirty}
                        style={savingAction === 'next' ? { opacity: 1 } : undefined}>
                        {savingAction === 'next' ? (
                          <><Spinner size={11} /> Saving...</>
                        ) : 'Save and next'}
                      </Button>
                    )}
                  </>
                ) : (
                  <span className="text-label text-subtle">Read-only access</span>
                )}
              </div>
            </div>

            {undoBatchId && (
              <div className="mt-2.5 flex items-center justify-between gap-3 rounded-control border border-info/25 bg-info/5 px-2.5 py-1.5">
                <span className="text-label text-info/90">Applied to identical pastes.</span>
                <div className="flex items-center gap-2">
                  {canUndoBatch ? (
                    <button onClick={handleUndoBatch} disabled={undoBusy === 'batch'}
                      className="inline-flex min-h-9 items-center rounded border border-info/40 px-2 py-0.5 text-label text-info transition-all hover:bg-info/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer sm:min-h-0">
                      {undoBusy === 'batch' ? 'Undoing...' : 'Undo'}
                    </button>
                  ) : (
                    <span className="text-label text-subtle">Batch undo requires an Admin</span>
                  )}
                  <button onClick={() => { setUndoBatchId(null); setTriageMsg(null) }}
                    className="text-label text-subtle transition-colors hover:text-ink cursor-pointer">
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            <div className="mt-3 border-t border-line pt-2.5">
              <button onClick={toggleHistory}
                className="flex items-center gap-1.5 text-label tracking-[0.08em] text-subtle transition-colors hover:text-muted cursor-pointer">
                <span>{historyOpen ? '▾' : '▸'}</span>
                HISTORY
              </button>
              {historyOpen && (
                <div className="mt-2 max-h-52 space-y-1.5 overflow-y-auto pr-1">
                  {historyLoading ? (
                    <div className="text-label text-subtle">Loading history...</div>
                  ) : history.length === 0 ? (
                    <div className="text-label text-subtle">No triage changes recorded yet.</div>
                  ) : history.map(ev => {
                    const oldOpt = triageOption(ev.old_status)
                    const newOpt = triageOption(ev.new_status)
                    return (
                      <div key={ev.id}
                        className={`rounded-control border border-line bg-bg px-2.5 py-2 ${ev.undone ? 'opacity-60' : ''}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 text-label text-subtle">
                            <span className="text-muted">{EVENT_SOURCE_LABELS[ev.source] || ev.source}</span>
                            <span className="text-subtle">·</span>
                            <span>{new Date(ev.created_at).toLocaleString()}</span>
                            {ev.actor && <span>· {ev.actor}</span>}
                            {ev.historical && (
                              <span className="rounded bg-raised px-1 py-0.5 text-label text-warning"
                                title="This event predates the current paste row or index generation.">historical</span>
                            )}
                            {ev.undone && (
                              <span className="rounded bg-accent/10 px-1 py-0.5 text-label text-accent/80">undone</span>
                            )}
                          </div>
                          {ev.undoable && canTriage && (
                            <button onClick={() => handleUndoEvent(ev.id)} disabled={undoBusy === ev.id}
                              className="inline-flex min-h-9 items-center rounded border border-accent/30 px-1.5 py-0.5 text-label text-accent/90 transition-all hover:bg-accent/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer sm:min-h-0">
                              {undoBusy === ev.id ? '...' : 'Undo'}
                            </button>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-label">
                          <span style={{ color: oldOpt.color }}>{oldOpt.label}</span>
                          <span className="text-subtle">→</span>
                          <span style={{ color: newOpt.color }}>{newOpt.label}</span>
                          {ev.new_note && ev.new_note !== ev.old_note && (
                            <span className="truncate text-subtle" title={ev.new_note}>· {ev.new_note}</span>
                          )}
                          {ev.source === 'auto_identical' && ev.new_source && (
                            <span className="text-subtle">· from {ev.new_source}</span>
                          )}
                        </div>
                        {ev.content_changed && (
                          <div className="mt-1 text-label text-warning/80">Content changed since this decision.</div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              {historyMsg && <div className="mt-1 text-label text-muted">{historyMsg}</div>}
            </div>
          </div>
        )}

            </div>
            <div className={`${mobileTab === 'findings' ? 'block' : 'hidden'} xl:block`}>
        {pivotTray.length > 0 && (
          <div className="border-b border-line bg-surface p-3">
            <PivotTray
              chips={pivotTray}
              onRemove={onRemovePivot}
              onClear={onClearPivots}
              onApply={() => requestLeave(onApplyPivots)}
              onViewIndicator={handlePivot}
            />
          </div>
        )}
        {paste?.secrets_detail_truncated ? (
          <div className="border-b border-line bg-surface p-4">
            <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle">
              Detections
            </div>
            <p className="mt-2 text-meta leading-relaxed text-muted">
              Detection details for this paste are very large and are being
              compacted in the background. Reload in a moment to see the findings.
            </p>
          </div>
        ) : null}
        {secretsTotal > 0 && (
          <div className="border-b border-line bg-surface p-4">
            <button type="button" onClick={() => setSecretsExpanded(v => !v)}
              disabled={!canExpandSecrets}
              aria-expanded={secretsExpanded}
              aria-controls="detected-secrets-list"
              className={`flex w-full items-center justify-between gap-2 text-left ${
                canExpandSecrets ? 'cursor-pointer' : 'cursor-default'
              }`}>
              <span className="flex items-center gap-1.5 text-label font-medium uppercase tracking-[0.08em] text-subtle">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                {secretsTotal} secret{secretsTotal === 1 ? '' : 's'} detected
              </span>
              {canExpandSecrets && (
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                  strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
                  className={`text-subtle transition-transform ${secretsExpanded ? 'rotate-180' : ''}`}>
                  <path d="m6 9 6 6 6-6" />
                </svg>
              )}
            </button>
            <div id="detected-secrets-list" className="mt-2 space-y-0.5">
              {secretsVisible.map((s, i) => {
                const pivotable = !!s.match && s.match.length <= INDICATOR_VALUE_MAX
                const typePinned = isPinned({ kind: 'secret_type', value: s.type })
                const valueChip: PivotChip = { kind: 'indicator', type: s.type, value: s.match }
                const valuePinned = pivotable && isPinned(valueChip)
                return (
                  <div key={i}
                    className="grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-start gap-2 rounded px-1 py-1.5 text-meta leading-relaxed text-subtle transition-colors hover:bg-raised">
                    <span className="whitespace-nowrap text-accent">ln {s.line}</span>
                    <span className="flex max-w-[160px] items-center gap-0.5">
                      <span className="truncate whitespace-nowrap text-warning" title={s.type}>[{s.type}]</span>
                      <button onClick={() => togglePivot({ kind: 'secret_type', value: s.type })}
                        title={typePinned
                          ? 'Remove this secret type from the investigation tray'
                          : 'Pin this secret type to the investigation tray'}
                        aria-label={typePinned
                          ? 'Remove this secret type from the investigation tray'
                          : 'Pin this secret type to the investigation tray'}
                        aria-pressed={typePinned}
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition-colors cursor-pointer ${
                          typePinned
                            ? 'bg-warning/10 text-warning'
                            : 'text-subtle hover:bg-warning/10 hover:text-warning'
                        }`}>
                        <PinIcon size={11} filled={typePinned} />
                      </button>
                    </span>
                    <span className="break-all text-subtle"
                      style={{ fontFamily: 'var(--font-mono)' }}>{s.match}</span>
                    <span className="flex items-center gap-0.5">
                      <button onClick={() => togglePivot(valueChip)}
                        disabled={!pivotable || (!valuePinned && indicatorLimitReached)}
                        title={!pivotable
                          ? 'Value is too long to pivot'
                          : !valuePinned && indicatorLimitReached
                            ? `At most ${MAX_INDICATOR_CHIPS} indicator values can be pinned`
                            : valuePinned
                              ? 'Remove this value from the investigation tray'
                              : 'Pin this value to the investigation tray'}
                        aria-label={valuePinned
                          ? 'Remove this value from the investigation tray'
                          : 'Pin this value to the investigation tray'}
                        aria-pressed={valuePinned}
                        className={`flex h-9 w-9 items-center justify-center rounded-control transition-colors disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer sm:h-7 sm:w-7 ${
                          valuePinned
                            ? 'bg-warning/10 text-warning'
                            : 'text-subtle hover:bg-warning/10 hover:text-warning'
                        }`}>
                        <PinIcon size={13} filled={valuePinned} />
                      </button>
                      <button onClick={() => handlePivot(s.type, s.match)} disabled={!pivotable}
                        title={pivotable
                          ? 'Find other pastes with this exact value'
                          : 'Value is too long to pivot'}
                        aria-label="Find other pastes with this value"
                        className="flex h-9 w-9 items-center justify-center rounded-control text-subtle transition-colors hover:bg-info/10 hover:text-info disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer sm:h-7 sm:w-7">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <circle cx="11" cy="11" r="7" />
                          <path d="m21 21-4.3-4.3" />
                        </svg>
                      </button>
                    </span>
                  </div>
                )
              })}
            </div>
            {canExpandSecrets && (
              <button onClick={() => setSecretsExpanded(v => !v)}
                className="mt-2 w-full rounded-control border border-line px-2 py-1 text-label text-subtle transition-colors hover:text-ink cursor-pointer">
                {secretsExpanded ? 'Show fewer' : 'Show all'}
              </button>
            )}
          </div>
        )}

            {showInvestigation && (
              <div className="border-b border-line bg-surface p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 rounded-panel border border-line bg-bg p-0.5">
                    {hasRelated && (
                      <button onClick={() => setRelatedTab('identical')}
                        className={`rounded-control px-2 py-1 text-label transition-colors ${investigationTab === 'identical' ? 'bg-raised text-ink' : 'text-subtle hover:text-ink'}`}>
                        Identical copies{relatedTotal ? ` (${relatedTotal})` : ''}
                      </button>
                    )}
                    {hasPivot && (
                      <button onClick={() => setRelatedTab('value')}
                        className={`rounded-control px-2 py-1 text-label transition-colors ${investigationTab === 'value' ? 'bg-raised text-ink' : 'text-subtle hover:text-ink'}`}>
                        Same value{pivotTotal ? ` (${pivotTotal})` : ''}
                      </button>
                    )}
                  </div>
                </div>

                {investigationTab === 'value' && pivot && (
                  <div className="mt-2 flex flex-wrap items-center gap-1.5 text-label">
                    <span className="text-warning">[{pivot.type}]</span>
                    <code className="break-all text-info"
                      style={{ fontFamily: 'var(--font-mono)' }}>{pivot.value}</code>
                  </div>
                )}
                {investigationTab === 'value' && !indicatorReady && (
                  <div className="mt-2 rounded border border-warning/25 bg-warning/[0.06] px-2.5 py-1.5 text-label text-warning/90">
                    The indicator index is still building. Results may be incomplete.
                  </div>
                )}
                {investigationTab === 'value' && (
                  pivotLoading && !pivotData ? (
                    <div className="mt-2 text-label text-subtle">Searching...</div>
                  ) : pivotError ? (
                    <div className="mt-2 text-label text-accent">{pivotError}</div>
                  ) : pivotData ? (
                    <div className="mt-2 text-label text-muted">
                      {(pivotData.total ?? 0).toLocaleString()}{' '}
                      {(pivotData.total ?? 0) === 1 ? 'paste contains' : 'pastes contain'}{' '}
                      this value
                    </div>
                  ) : null
                )}

                {canTriage && (investigationTab === 'value' || selectedIds.size > 0 || !!bulkMsg || !!bulkError) && (
                <div className="mt-2 rounded-control border border-line bg-bg px-2 py-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`text-label ${selectedIds.size > 0 ? 'font-medium text-ink' : 'text-subtle'}`}>
                      {selectedIds.size > 0
                        ? `${selectedIds.size} selected`
                        : 'Select rows to triage or export'}
                    </span>
                    <div className="ml-auto flex flex-wrap items-center gap-1.5">
                      <select
                        value={bulkStatus}
                        onChange={e => setBulkStatus(e.target.value)}
                        disabled={selectedIds.size === 0}
                        aria-label="Triage status for selected pastes"
                        className="h-7 rounded-control border border-line bg-surface px-2 text-label text-ink disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {TRIAGE_OPTIONS.map(o => (
                          <option key={o.id} value={o.id}>{o.label}</option>
                        ))}
                      </select>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={applySelected}
                        disabled={selectedIds.size === 0 || bulkBusy}
                      >
                        {bulkBusy ? 'Applying...' : 'Apply'}
                      </Button>
                      {canExport && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={exportSelected}
                          disabled={selectedIds.size === 0 || exportBusy}
                        >
                          {exportBusy ? 'Exporting...' : 'Export'}
                        </Button>
                      )}
                      <button
                        onClick={clearSelected}
                        disabled={selectedIds.size === 0 && !bulkMsg && !bulkError}
                        className="rounded-control px-1.5 py-1 text-label text-subtle transition-colors hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  {bulkMsg && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-label text-success">
                      <span>{bulkMsg}</span>
                      {bulkBatchId && canUndoBatch && (
                        <button
                          onClick={undoSelectedBatch}
                          disabled={bulkUndoBusy}
                          className="rounded-control border border-line px-2 py-0.5 text-label text-subtle transition-colors hover:text-ink disabled:opacity-40 cursor-pointer"
                        >
                          {bulkUndoBusy ? 'Undoing...' : 'Undo this batch'}
                        </button>
                      )}
                    </div>
                  )}
                  {bulkError && (
                    <div className="mt-1 text-label text-accent">{bulkError}</div>
                  )}
                </div>
                )}

                {investigationTab === 'value' ? (
                  <div className="mt-2">
                    {!pivotData ? null : (
                      <>
                        {(pivotData.total ?? 0) === 0 ? (
                          <div className="text-label text-subtle">
                            No matches yet{indicatorReady ? '.' : ' in the built portion of the index.'}
                          </div>
                        ) : (
                          <div className="space-y-1">
                            {pivotVisible.map(r => renderInvestigationRow(r, canTriage || canExport))}
                          </div>
                        )}
                        {pivotMoreError && (
                          <div className="mt-2 text-label text-accent">{pivotMoreError}</div>
                        )}
                        {pivotExpanded && pivotData && pivotData.page < pivotData.total_pages && (
                          <button onClick={handlePivotMore} disabled={pivotLoading}
                            className="mt-2 w-full rounded-control border border-line px-2 py-1 text-label text-subtle transition-colors hover:text-ink disabled:opacity-40 cursor-pointer">
                            {pivotLoading ? 'Loading...' : 'Load more'}
                          </button>
                        )}
                        {canExpandPivot && (
                          <button onClick={() => setPivotExpanded(v => !v)}
                            className="mt-2 w-full rounded-control border border-line px-2 py-1 text-label text-subtle transition-colors hover:text-ink cursor-pointer">
                            {pivotExpanded ? 'Show fewer' : 'Show all'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                ) : (
                  <div className="mt-2">
                    {relatedLoading ? (
                      <div className="text-label text-subtle">Loading related copies...</div>
                    ) : relatedError ? (
                      <div className="text-label text-accent">{relatedError}</div>
                    ) : !related ? (
                      <div className="text-label text-subtle">Related copies could not be loaded.</div>
                    ) : (
                      <>
                        <div className="space-y-1">
                          {relatedVisible.map(r => renderInvestigationRow(r, false))}
                        </div>
                        {relatedExpanded && related.page < related.total_pages && (
                          <button onClick={handleRelatedMore} disabled={relatedMoreLoading}
                            className="mt-2 w-full rounded-control border border-line px-2 py-1 text-label text-subtle transition-colors hover:text-ink disabled:opacity-40 cursor-pointer">
                            {relatedMoreLoading ? 'Loading...' : 'Load more'}
                          </button>
                        )}
                        {canExpandRelated && (
                          <button onClick={() => setRelatedExpanded(v => !v)}
                            className="mt-2 w-full rounded-control border border-line px-2 py-1 text-label text-subtle transition-colors hover:text-ink cursor-pointer">
                            {relatedExpanded ? 'Show fewer' : 'Show all'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
            </div>


          </div>

          <div className={`${mobileTab === 'content' ? 'flex' : 'hidden'} min-h-0 min-w-0 flex-1 flex-col xl:order-1 xl:flex`}>
            <div className="flex shrink-0 items-center justify-between border-b border-line px-4 py-2">
              <div className="text-label tracking-[0.08em] text-subtle">CONTENT</div>
              <div className="flex items-center gap-1.5">
                {searchTerms.length > 0 && (
                  <div className="flex items-center gap-1 pr-1.5 border-r border-line" aria-live="polite">
                    {matchCount > 0 ? (
                      <>
                        <span className="text-label text-subtle tabular-nums whitespace-nowrap"
                          title="Search matches in the visible content">
                          Match {activeMatch + 1} of {matchCount}
                        </span>
                        <button onClick={() => moveMatch(-1)}
                          title="Previous match"
                          aria-label="Previous match"
                          className="flex h-9 w-9 items-center justify-center rounded-control border border-line text-subtle transition-colors hover:border-line-strong hover:text-ink cursor-pointer sm:h-7 sm:w-7">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="m18 15-6-6-6 6" />
                          </svg>
                        </button>
                        <button onClick={() => moveMatch(1)}
                          title="Next match"
                          aria-label="Next match"
                          className="flex h-9 w-9 items-center justify-center rounded-control border border-line text-subtle transition-colors hover:border-line-strong hover:text-ink cursor-pointer sm:h-7 sm:w-7">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                        </button>
                      </>
                    ) : (
                      <span className="text-label text-subtle whitespace-nowrap"
                        title="No matches in the visible content. The paste may be truncated.">
                        No matches
                      </span>
                    )}
                  </div>
                )}
                <button onClick={handleCopy}
                  title={copied ? 'Copied' : 'Copy paste content'}
                  aria-label={copied ? 'Copied' : 'Copy paste content'}
                  className={`flex h-9 w-9 items-center justify-center rounded-control border transition-colors cursor-pointer sm:h-7 sm:w-7 ${
                    copied
                      ? 'border-info/50 text-info'
                      : 'border-line text-subtle hover:border-info hover:text-info'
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
        <div ref={contentScrollRef}
          className="flex-1 min-h-0 overflow-y-auto overflow-x-auto pt-4 pb-4" style={{ colorScheme: 'dark' }}>
          {loading ? (
            <LoadingState label="Loading paste..." />
          ) : fetchError ? (
            <div className="flex items-center justify-center h-32">
              <div className="text-center">
                <div className="text-accent text-body-lg mb-1">Failed to load paste</div>
                <div className="text-subtle text-meta">{id.slice(0, 24)}...</div>
              </div>
            </div>
          ) : (
            <>
            {llmLoading && (
              <div className="mx-4 bg-surface border border-line rounded-panel p-4 mb-3">
                <div className="flex items-center gap-3 text-meta text-subtle">
                  <span className="inline-block w-4 h-4 rounded-full border-2 border-transparent border-t-accent border-r-accent/60 animate-spin" />
                  Contacting LLM for analysis...
                </div>
              </div>
            )}
            {llmError && !llmLoading && (
              <div className="mx-4 bg-surface border border-line rounded-panel p-3 mb-3">
                <div className="text-meta text-accent">LLM Error: {llmError}</div>
              </div>
            )}
            {llmResponseHtml && (
              <div className="mx-4 bg-surface border border-line rounded-panel p-4 mb-3">
                <div className="flex items-center justify-between mb-2">
                  <div className="text-body font-medium text-ink">LLM analysis</div>
                  <Button variant="ghost" size="sm" onClick={handleDownloadSummary}>
                    Download summary
                  </Button>
                </div>
                {paste && paste.size > SCAN_LIMIT && (
                  <div className="text-meta text-warning/80 px-3 py-2 mb-3 bg-surface rounded-control"
                    style={{ borderLeft: '3px solid #d9a441' }}>
                    Only the first 200 KB of content were analyzed by the LLM. The full paste may contain additional data beyond this limit.
                  </div>
                )}
                <div className="text-body-lg leading-relaxed" dangerouslySetInnerHTML={{ __html: llmResponseHtml }} />
              </div>
            )}
            {paste && (
              <div className="flex-1 min-w-0">
                {isTruncated && (
                  <div className="mx-4 text-meta text-warning/80 px-3 py-2 mb-2 bg-surface rounded-control">
                    File is large - only first 2,000 lines or 200KB are shown.
                    Use the Download button to view the full content.
                  </div>
                )}
                <div className="w-max min-w-full">{contentLines}</div>
              </div>
            )}
            </>
          )}
        </div>

          </div>
        </div>

        {toastMessage && (
          <div role="status" aria-live="polite"
            className="fixed bottom-4 right-4 z-[60] rounded-panel border border-line bg-raised px-3 py-2 text-meta text-ink shadow-2xl">
            {toastMessage}
          </div>
        )}

        {leaveRequest && (
          <div className="absolute inset-0 z-30 flex items-center justify-center rounded-modal bg-bg/75 p-6"
            onClick={cancelLeave}>
            <div role="dialog" aria-modal="true" aria-labelledby="leave-paste-title"
              onClick={e => e.stopPropagation()}
              className="w-full max-w-sm rounded-modal border border-line-strong bg-raised p-5 shadow-2xl">
              <div id="leave-paste-title" className="text-body-lg font-medium text-accent">
                {triageDirty && llmLoading
                  ? 'Leave with unsaved changes?'
                  : triageDirty
                    ? 'Discard unsaved triage changes?'
                    : 'Close while analyzing?'}
              </div>
              <p className="mt-1.5 text-meta leading-relaxed text-muted">
                {triageDirty && llmLoading
                  ? 'This paste has unsaved triage changes, and the LLM analysis is still running. Leaving now will discard both.'
                  : triageDirty
                    ? 'This paste has unsaved triage changes. Leaving now will discard your decisions and note.'
                    : 'The LLM analysis is still running. Closing this paste will discard the result when it finishes.'}
              </p>
              {triageDirty && unsavedChanges.length > 0 && (
                <div className="mt-3 rounded-panel border border-line bg-surface px-3 py-2">
                  <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle">
                    Unsaved changes
                  </div>
                  <ul className="mt-1.5 space-y-1 text-meta text-muted">
                    {unsavedChanges.map(change => (
                      <li key={change.label} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-warning" />
                        <span>
                          <span className="text-subtle">{change.label}:</span>{' '}
                          <span className="text-ink">{change.value}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {leaveError && (
                <div role="alert" className="mt-2 text-meta text-accent">{leaveError}</div>
              )}
              <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
                <button autoFocus onClick={cancelLeave} disabled={triageSaving}
                  className="rounded-control px-2.5 py-1.5 text-meta text-subtle transition-colors hover:text-ink disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                  {llmLoading && !triageDirty ? 'Keep analyzing' : 'Keep editing'}
                </button>
                <button onClick={discardAndLeave} disabled={triageSaving}
                  className="rounded-control border border-accent px-3 py-1.5 text-meta text-accent transition-all hover:bg-accent/10 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                  {triageDirty ? 'Discard' : 'Close anyway'}
                </button>
                {triageDirty && (
                  <button onClick={() => void saveAndLeave()} disabled={triageSaving}
                    style={savingAction === 'leave' ? { opacity: 1 } : undefined}
                    className="inline-flex items-center gap-1.5 rounded-control bg-accent px-3 py-1.5 text-meta text-bg transition-all hover:bg-accent/90 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
                    {savingAction === 'leave' ? (
                      <><Spinner size={11} className="border-t-bg border-r-bg/60" /> Saving...</>
                    ) : 'Save and continue'}
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}