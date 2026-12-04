import { useEffect, useState } from 'react'
import { sourceColor } from '../lib/utils'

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
  untriaged: '#888888',
  reviewed: '#00ff41',
  false_positive: '#ffd700',
  escalated: '#ff004d',
}

function MiniBar({ segments, total }: {
  segments: { label: string; value: number; color: string }[]
  total: number
}) {
  if (total <= 0) {
    return <div className="h-1.5 rounded-full bg-[#222222]" />
  }
  return (
    <div className="flex h-1.5 overflow-hidden rounded-full bg-[#222222]">
      {segments.map(segment => {
        const share = (segment.value / total) * 100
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
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div className="bg-[#131313] border border-[#222222] rounded-lg p-4 text-xs text-[#ff004d]">
          Failed to load triage insights
        </div>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
        <div className="bg-[#131313] border border-[#222222] rounded-lg p-4 text-xs text-[#555555]">
          Loading triage insights...
        </div>
      </div>
    )
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
      <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
        <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">
          Triage by Source
        </div>
        {data.sources.length === 0 ? (
          <div className="text-xs text-[#555555]">No pastes indexed</div>
        ) : data.sources.map(s => {
          const segments = [
            { label: 'Reviewed', value: s.reviewed, color: COLORS.reviewed },
            { label: 'False positive', value: s.false_positive, color: COLORS.false_positive },
            { label: 'Needs action', value: s.escalated, color: COLORS.escalated },
            { label: 'Needs triage', value: s.untriaged, color: COLORS.untriaged },
          ]
          return (
            <button key={s.source} onClick={() => onSelectSource?.(s.source)}
              className="mb-2 flex w-full items-center gap-2 rounded px-1 py-0.5 text-left transition-colors hover:bg-[#181818] cursor-pointer"
              title={`${s.source}: ${s.total.toLocaleString()} total, ${s.reviewed.toLocaleString()} reviewed, ${s.false_positive.toLocaleString()} false positive, ${s.escalated.toLocaleString()} needs action, ${s.untriaged.toLocaleString()} needs triage`}>
              <span className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: sourceColor(s.source) }} />
              <span className="w-24 shrink-0 truncate text-xs text-[#777777]">{s.source}</span>
              <div className="min-w-0 flex-1">
                <MiniBar segments={segments} total={s.total} />
              </div>
              <span className="w-16 shrink-0 text-right text-xs text-[#555555]">
                {s.untriaged.toLocaleString()} new
              </span>
            </button>
          )
        })}
      </div>

      <div className="bg-[#131313] border border-[#222222] rounded-lg p-4">
        <div className="text-xs text-[#888888] font-medium mb-3 uppercase tracking-wider">
          Detection Outcomes
        </div>
        {data.types.length === 0 ? (
          <div className="text-xs text-[#555555]">No triaged detections yet</div>
        ) : data.types.map(item => {
          const segments = [
            { label: 'Reviewed', value: item.reviewed, color: COLORS.reviewed },
            { label: 'False positive', value: item.false_positive, color: COLORS.false_positive },
            { label: 'Needs action', value: item.escalated, color: COLORS.escalated },
          ]
          return (
            <button key={item.type} onClick={() => onSelectType?.(item.type)}
              className="mb-2 flex w-full items-center gap-2 rounded px-1 py-0.5 text-left transition-colors hover:bg-[#181818] cursor-pointer"
              title={`${item.type}: ${item.total.toLocaleString()} triaged pastes, ${item.reviewed.toLocaleString()} reviewed, ${item.false_positive.toLocaleString()} false positive, ${item.escalated.toLocaleString()} needs action`}>
              <span className="h-2 w-2 shrink-0 rounded-full bg-[#555555]" />
              <span className="w-32 shrink-0 truncate text-xs text-[#777777]">{item.type}</span>
              <div className="min-w-0 flex-1">
                <MiniBar segments={segments} total={item.total} />
              </div>
              <span className="w-16 shrink-0 text-right text-xs text-[#555555]">
                {item.total.toLocaleString()}
              </span>
            </button>
          )
        })}
      </div>
    </div>
  )
}
