import { useEffect, useState } from 'react'
import { sourceColor } from '../lib/utils'
import { Panel, SectionHeader } from '../ui/Panel'
import LoadingState from '../ui/LoadingState'

interface SourceInsight {
  source: string
  total: number
  untriaged: number
  reviewed: number
  false_positive: number
  escalated: number
}

interface TypeInsight {
  type: string
  total: number
  reviewed: number
  false_positive: number
  escalated: number
}

interface Insights {
  sources: SourceInsight[]
  types: TypeInsight[]
}

const COLORS = {
  untriaged: 'var(--color-subtle)',
  reviewed: 'var(--color-success)',
  false_positive: 'var(--color-warning)',
  escalated: 'var(--color-high)',
}

function MiniBar({ segments, total, scaleTotal }: {
  segments: { label: string; value: number; color: string }[]
  total: number
  scaleTotal: number
}) {
  if (total <= 0 || scaleTotal <= 0) {
    return <div className="h-1.5 rounded-full bg-line" />
  }
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full bg-line">
      {segments.map(segment => {
        const share = (segment.value / scaleTotal) * 100
        if (share <= 0) return null
        return (
          <div key={segment.label}
            className="h-full"
            style={{ width: `${share}%`, backgroundColor: segment.color }}
            title={`${segment.label}: ${segment.value.toLocaleString()}`} />
        )
      })}
    </div>
  )
}

interface Props {
  onSelectSource?: (source: string) => void
  onSelectType?: (type: string) => void
}

export default function TriageInsights({ onSelectSource, onSelectType }: Props) {
  const [data, setData] = useState<Insights | null>(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetch('/api/triage/insights')
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return r.json()
      })
      .then((d: Insights) => {
        if (!cancelled) setData(d)
      })
      .catch(() => {
        if (!cancelled) setError(true)
      })
    return () => { cancelled = true }
  }, [])

  if (error) {
    return (
      <Panel>
        <div className="p-4 lg:p-5">
          <SectionHeader title="Triage outcomes" description="Decisions by source and detection type." />
          <div className="mt-4 text-meta text-accent">Failed to load triage insights.</div>
        </div>
      </Panel>
    )
  }

  if (!data) {
    return (
      <Panel>
        <div className="p-4 lg:p-5">
          <SectionHeader title="Triage outcomes" description="Decisions by source and detection type." />
          <div className="mt-4"><LoadingState inline label="Loading triage insights..." /></div>
        </div>
      </Panel>
    )
  }

  const maxSourceTotal = Math.max(0, ...data.sources.map(s => s.total))
  const maxTypeTotal = Math.max(0, ...data.types.map(item => item.total))

  return (
    <Panel>
      <div className="p-4 lg:p-5">
        <SectionHeader title="Triage outcomes" description="Decisions by source and detection type." />
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-label text-subtle">
          {[
            { label: 'Reviewed', color: COLORS.reviewed },
            { label: 'False positive', color: COLORS.false_positive },
            { label: 'Needs action', color: COLORS.escalated },
            { label: 'Needs triage', color: COLORS.untriaged },
          ].map(item => (
            <span key={item.label} className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div>
            <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">By source</div>
            {data.sources.length === 0 ? (
              <div className="text-meta text-subtle">No pastes indexed</div>
            ) : data.sources.map(s => {
              const segments = [
                { label: 'Reviewed', value: s.reviewed, color: COLORS.reviewed },
                { label: 'False positive', value: s.false_positive, color: COLORS.false_positive },
                { label: 'Needs action', value: s.escalated, color: COLORS.escalated },
                { label: 'Needs triage', value: s.untriaged, color: COLORS.untriaged },
              ]
              return (
                <button key={s.source} onClick={() => onSelectSource?.(s.source)}
                  className="mb-1 flex w-full items-center gap-2 rounded-control px-1 py-1 text-left transition-colors hover:bg-raised cursor-pointer"
                  title={`${s.source}: ${s.total.toLocaleString()} total, ${s.reviewed.toLocaleString()} reviewed, ${s.false_positive.toLocaleString()} false positive, ${s.escalated.toLocaleString()} needs action, ${s.untriaged.toLocaleString()} needs triage`}>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: sourceColor(s.source) }} />
                  <span className="w-24 shrink-0 truncate text-meta text-muted">{s.source}</span>
                  <span className="min-w-0 flex-1"><MiniBar segments={segments} total={s.total} scaleTotal={maxSourceTotal} /></span>
                  <span className="w-12 shrink-0 text-right text-meta text-subtle tabular-nums">{s.total.toLocaleString()}</span>
                </button>
              )
            })}
          </div>

          <div>
            <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">By detection type</div>
            {data.types.length === 0 ? (
              <div className="text-meta text-subtle">No triaged detections yet</div>
            ) : data.types.map(item => {
              const segments = [
                { label: 'Reviewed', value: item.reviewed, color: COLORS.reviewed },
                { label: 'False positive', value: item.false_positive, color: COLORS.false_positive },
                { label: 'Needs action', value: item.escalated, color: COLORS.escalated },
              ]
              return (
                <button key={item.type} onClick={() => onSelectType?.(item.type)}
                  className="mb-1 flex w-full items-center gap-2 rounded-control px-1 py-1 text-left transition-colors hover:bg-raised cursor-pointer"
                  title={`${item.type}: ${item.total.toLocaleString()} triaged pastes, ${item.reviewed.toLocaleString()} reviewed, ${item.false_positive.toLocaleString()} false positive, ${item.escalated.toLocaleString()} needs action`}>
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-subtle" />
                  <span className="w-36 shrink-0 truncate text-meta text-muted">{item.type}</span>
                  <span className="min-w-0 flex-1"><MiniBar segments={segments} total={item.total} scaleTotal={maxTypeTotal} /></span>
                  <span className="w-12 shrink-0 text-right text-meta text-subtle tabular-nums">{item.total.toLocaleString()}</span>
                </button>
              )
            })}
          </div>
        </div>
      </div>
    </Panel>
  )
}
