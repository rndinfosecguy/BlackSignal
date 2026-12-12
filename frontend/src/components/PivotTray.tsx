import type { PivotChip } from '../lib/pivots'
import { pivotKey, pivotLabel } from '../lib/pivots'
import Button from '../ui/Button'

interface Props {
  chips: PivotChip[]
  onRemove: (key: string) => void
  onClear?: () => void
  onApply?: () => void
  onViewIndicator?: (type: string, value: string) => void
}

function chipText(chip: PivotChip) {
  if (chip.kind === 'source') {
    return <>Source: <span className="text-ink">{chip.value}</span></>
  }
  if (chip.kind === 'content_type') {
    return <>Type: <span className="text-ink">{chip.value}</span></>
  }
  if (chip.kind === 'secret_type') {
    return <>Secret: <span className="text-warning">{chip.value}</span></>
  }
  return (
    <>
      <span className="text-warning">[{chip.type}]</span>{' '}
      <span className="text-info" style={{ fontFamily: 'var(--font-mono)' }}>
        {chip.value}
      </span>
    </>
  )
}

export default function PivotTray({
  chips,
  onRemove,
  onClear,
  onApply,
  onViewIndicator,
}: Props) {
  if (chips.length === 0) return null
  const canApply = chips.length > 0

  return (
    <div className="rounded-panel border border-line bg-surface px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-label font-medium uppercase tracking-[0.08em] text-subtle">
          Investigation tray ({chips.length})
        </span>
        <div className="flex items-center gap-1.5">
          {onClear && (
            <button
              onClick={onClear}
              className="rounded-control px-1.5 py-1 text-label text-subtle transition-colors hover:text-ink cursor-pointer"
            >
              Clear
            </button>
          )}
          {onApply && canApply && (
            <Button variant="secondary" size="sm" onClick={onApply}>
              Apply to search
            </Button>
          )}
        </div>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {chips.map(chip => {
          const key = pivotKey(chip)
          const label = pivotLabel(chip)
          return (
            <span
              key={key}
              title={label}
              className="inline-flex max-w-[260px] items-center gap-1 rounded-control border border-line bg-bg px-2 py-1 text-label text-subtle"
            >
              <span className="min-w-0 truncate">{chipText(chip)}</span>
              {chip.kind === 'indicator' && onViewIndicator && (
                <button
                  onClick={() => onViewIndicator(chip.type, chip.value)}
                  className="shrink-0 rounded px-1 text-label text-info transition-colors hover:bg-info/10 cursor-pointer"
                  title="View matches for this value"
                >
                  View
                </button>
              )}
              <button
                onClick={() => onRemove(key)}
                className="shrink-0 rounded px-1 text-subtle transition-colors hover:bg-raised hover:text-ink cursor-pointer"
                aria-label={`Remove ${label}`}
                title="Remove from tray"
              >
                &times;
              </button>
            </span>
          )
        })}
      </div>
    </div>
  )
}
