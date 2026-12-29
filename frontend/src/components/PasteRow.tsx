import { memo } from 'react'
import { sourceColor, formatSize, highlightSearchText } from '../lib/utils'
import StatusBadge from '../ui/StatusBadge'

interface PasteRowProps {
  id: string
  filename: string
  source: string
  size: number
  secret_types: string[]
  snippet: string
  snippet_terms?: string[]
  first_seen: string
  triage_status?: string
  duplicate_count?: number
  onClick: (id: string) => void
}

const TRIAGE: Record<string, { label: string; tone: 'neutral' | 'success' | 'warning' | 'critical' | 'high' }> = {
  new: { label: 'New', tone: 'neutral' },
  reviewed: { label: 'Reviewed', tone: 'success' },
  false_positive: { label: 'False positive', tone: 'warning' },
  escalated: { label: 'Needs action', tone: 'high' },
}

export default memo(function PasteRow({
  id, filename, source, size, secret_types, snippet, snippet_terms, first_seen,
  triage_status, duplicate_count, onClick,
}: PasteRowProps) {
  const status = TRIAGE[triage_status || 'new'] || TRIAGE.new
  const types = secret_types || []
  const shownTypes = types.slice(0, 2)
  const extraTypes = types.length - shownTypes.length

  return (
    <tr
      onClick={() => onClick(id)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onClick(id)
        }
      }}
      tabIndex={0}
      aria-label={`Open ${filename}`}
      className="cursor-pointer border-b border-line transition-colors last:border-0 hover:bg-raised focus-visible:bg-raised"
    >
      <td className="px-3 py-2 align-middle">
        <span className="flex min-w-0 items-center gap-2">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: sourceColor(source) }} />
          <span className="truncate text-meta text-muted">{source}</span>
        </span>
      </td>
      <td className="px-3 py-2 align-middle">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="max-w-[220px] truncate text-body text-ink" style={{ fontFamily: 'var(--font-mono)' }}>{filename}</span>
          {duplicate_count && duplicate_count > 0 ? (
            <span className="shrink-0 text-label text-subtle" title={`${(duplicate_count + 1).toLocaleString()} identical pastes`}>
              &times;{(duplicate_count + 1).toLocaleString()}
            </span>
          ) : null}
        </span>
      </td>
      <td className="px-3 py-2 align-middle">
        <span className="block max-w-[420px] truncate text-meta text-muted" style={{ fontFamily: 'var(--font-mono)' }}>
          {snippet && snippet_terms && snippet_terms.length > 0 ? (
            <span dangerouslySetInnerHTML={{ __html: highlightSearchText(snippet, snippet_terms) }} />
          ) : (snippet || '--')}
        </span>
      </td>
      <td className="px-3 py-2 align-middle">
        {shownTypes.length > 0 ? (
          <span className="flex flex-wrap items-center gap-1">
            {shownTypes.map(type => (
              <span key={type} className="rounded bg-accent/5 px-1.5 py-0.5 text-label text-accent/80">{type}</span>
            ))}
            {extraTypes > 0 && <span className="text-label text-subtle">+{extraTypes}</span>}
          </span>
        ) : (
          <span className="text-label text-subtle">--</span>
        )}
      </td>
      <td className="px-3 py-2 align-middle">
        <StatusBadge tone={status.tone}>{status.label}</StatusBadge>
      </td>
      <td className="px-3 py-2 text-right align-middle text-label text-subtle tabular-nums whitespace-nowrap">{formatSize(size)}</td>
      <td className="px-3 py-2 text-right align-middle text-label text-subtle tabular-nums whitespace-nowrap">
        {first_seen ? first_seen.slice(0, 10) : ''}
      </td>
    </tr>
  )
})
