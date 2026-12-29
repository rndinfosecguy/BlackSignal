import { memo } from 'react'
import { sourceColor, formatSize, highlightSearchText } from '../lib/utils'

interface Props {
  id: string; filename: string; source: string; content_type: string; size: number
  has_passwords: boolean; has_secrets: boolean; secret_types: string[]; snippet: string; snippet_terms?: string[]
  first_seen: string
  triage_status?: string; triage_note?: string; triage_auto?: number
  triage_suggestion?: string; triage_suggestion_confidence?: number; triage_suggestion_reason?: string
  duplicate_count?: number
  onClick: (id: string) => void
}

const SOURCE_NAMES: Record<string, string> = {
  github:   'GitHub',
  pastebin: 'Pastebin',
  dpaste:   'Dpaste',
  pastesio: 'Pastes.io',
}

const TRIAGE_BADGES: Record<string, { label: string; color: string }> = {
  reviewed:       { label: 'Reviewed', color: 'var(--color-success)' },
  false_positive: { label: 'False positive', color: 'var(--color-warning)' },
  escalated:      { label: 'Needs action', color: 'var(--color-high)' },
}

export default memo(function PasteCard(props: Props) {
  const { id, filename, source, content_type, size, has_passwords, has_secrets, secret_types, snippet, snippet_terms, first_seen, triage_status, triage_note, triage_auto, triage_suggestion, triage_suggestion_confidence, triage_suggestion_reason, duplicate_count, onClick } = props
  const secretTypes = (secret_types || []).slice(0, 3)
  const hiddenSecretTypes = (secret_types || []).slice(3)
  const badge = TRIAGE_BADGES[triage_status || ''] || null
  const suggestion = triage_suggestion ? {
    label: triage_suggestion === 'false_positive' ? 'FP'
      : triage_suggestion === 'escalated' ? 'Action' : 'Reviewed',
    color: triage_suggestion === 'false_positive' ? 'var(--color-warning)'
      : triage_suggestion === 'escalated' ? 'var(--color-high)' : 'var(--color-success)',
    pct: Math.round((triage_suggestion_confidence ?? 0) * 100),
  } : null

  // Format first_seen to a short readable date
  const indexedDate = first_seen ? first_seen.slice(0, 10) : ''

  return (
    <div
      onClick={() => onClick(id)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick(id)
        }
      }}
      role="button"
      tabIndex={0}
      aria-label={`Open ${filename}`}
      className="bg-surface border border-line rounded-panel p-4 cursor-pointer hover:border-line-strong hover:bg-raised focus-visible:bg-raised transition-colors min-w-0 overflow-hidden"
    >
      <div className="flex items-center justify-between mb-2 gap-2 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <span style={{ backgroundColor: sourceColor(source) }} className="w-2 h-2 rounded-full shrink-0" />
          <div className="min-w-0">
            <div className="text-body font-medium text-ink">{SOURCE_NAMES[source] || source}</div>
            <div className="text-label text-subtle mt-0.5 truncate" style={{ fontFamily: 'var(--font-mono)' }}>{filename}</div>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          {badge && (
            <span className="text-label px-1.5 py-0.5 rounded border whitespace-nowrap"
              style={{ color: badge.color, borderColor: `color-mix(in srgb, ${badge.color} 35%, transparent)`, backgroundColor: `color-mix(in srgb, ${badge.color} 8%, transparent)` }}>
              {badge.label}
            </span>
          )}
          {triage_auto ? (
            <span className="text-label text-info" title="Auto-applied from identical paste">auto</span>
          ) : null}
          {duplicate_count && duplicate_count > 0 ? (
            <span className="text-label text-subtle" title={`${(duplicate_count + 1).toLocaleString()} pastes with identical content`}>
              &times;{(duplicate_count + 1).toLocaleString()}
            </span>
          ) : null}
          {triage_note && triage_note.length > 0 && (
            <span className="text-label text-subtle" title={triage_note}>&#9998;</span>
          )}
          <span className="text-meta text-subtle">{formatSize(size)}</span>
        </div>
      </div>

      <div className="text-body text-muted line-clamp-2 break-words leading-relaxed mb-0" style={{ fontFamily: 'var(--font-mono)' }}>
        {snippet && snippet_terms && snippet_terms.length > 0 ? (
          <span dangerouslySetInnerHTML={{ __html: highlightSearchText(snippet, snippet_terms) }} />
        ) : snippet}
      </div>

      <div className="mt-2 flex items-end justify-between gap-2 min-w-0">
        <div className="flex flex-wrap gap-1 min-w-0">
          {suggestion && (
            <span className="text-label px-1.5 py-0.5 rounded border whitespace-nowrap"
              style={{ color: suggestion.color, borderColor: `color-mix(in srgb, ${suggestion.color} 35%, transparent)`, backgroundColor: `color-mix(in srgb, ${suggestion.color} 8%, transparent)` }}
              title={`LLM suggests ${suggestion.label === 'FP' ? 'false positive' : suggestion.label.toLowerCase()} (${suggestion.pct}%)${triage_suggestion_reason ? ` - ${triage_suggestion_reason}` : ''}`}>
              LLM {suggestion.label} {suggestion.pct}%
            </span>
          )}
          {secretTypes.map(t => (
            <span key={t} className="text-label px-1.5 py-0.5 rounded bg-critical/5 text-critical/80 break-all">{t}</span>
          ))}
          {hiddenSecretTypes.length > 0 && (
            <span className="text-label px-1.5 py-0.5 rounded bg-raised text-subtle"
              title={hiddenSecretTypes.join(', ')}>
              +{hiddenSecretTypes.length}
            </span>
          )}
        </div>
        {indexedDate && (
          <span className="text-label text-subtle shrink-0">Indexed: {indexedDate}</span>
        )}
      </div>
    </div>
  )
})