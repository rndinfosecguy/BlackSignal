import StatsDashboard from './StatsDashboard'
import TriageInsights from './TriageInsights'
import { Panel, SectionHeader } from '../ui/Panel'
import { sourceColor, formatPercent } from '../lib/utils'

interface DashboardStats {
  total: number
  with_secrets: number
  with_passwords: number
  sources: number
  total_all?: number
  with_secrets_all?: number
  with_passwords_all?: number
  sources_all?: number
  unreviewed?: number
  reviewed?: number
  false_positive?: number
  escalated?: number
  unreviewed_all?: number
  reviewed_all?: number
  false_positive_all?: number
  escalated_all?: number
}

interface SourceCount { source: string; count: number }
interface TypeCount { content_type: string; count: number }
interface SecretTypeCount { type: string; count: number }

interface DashboardProps {
  stats: DashboardStats
  sources: SourceCount[]
  types: TypeCount[]
  secretTypes: SecretTypeCount[]
  onSelectSource: (source: string) => void
  onSelectContentType: (type: string) => void
  onSelectSecretType: (type: string) => void
  onSelectTriageStatus: (status: string) => void
}

const PERSONAL_TYPES = ['personal_email', 'ssn', 'btc_address', 'eth_address', 'passport', 'name_dob']
const STATUS_COLORS = {
  reviewed: 'var(--color-success)',
  false_positive: 'var(--color-warning)',
  escalated: 'var(--color-accent)',
  new: 'var(--color-subtle)',
}

function DistributionList({
  rows,
  total,
  labelWidth,
  onSelect,
  color,
}: {
  rows: { key: string; label: string; count: number; dot?: string }[]
  total: number
  labelWidth: string
  onSelect: (key: string) => void
  color: string
}) {
  if (rows.length === 0) {
    return <div className="py-2 text-meta text-subtle">No data</div>
  }
  return (
    <div className="space-y-0.5">
      {rows.map(row => {
        const pct = total > 0 ? (row.count / total) * 100 : 0
        const pctLabel = formatPercent(row.count, total)
        return (
          <button key={row.key} onClick={() => onSelect(row.key)}
            title={`${row.label}: ${row.count.toLocaleString()} (${pctLabel})`}
            className="group flex w-full items-center gap-2 rounded-control px-1 py-1 text-left transition-colors hover:bg-raised cursor-pointer">
            <span className={`${labelWidth} flex shrink-0 items-center gap-1.5 truncate text-meta text-muted`}>
              {row.dot && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: row.dot }} />}
              <span className="truncate">{row.label}</span>
            </span>
            <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-line">
              <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: color }} />
            </span>
            <span className="w-12 shrink-0 text-right text-meta text-subtle tabular-nums">{row.count.toLocaleString()}</span>
            <span className="w-10 shrink-0 text-right text-label text-subtle tabular-nums">{pctLabel}</span>
          </button>
        )
      })}
    </div>
  )
}

export default function Dashboard({
  stats,
  sources,
  types,
  secretTypes,
  onSelectSource,
  onSelectContentType,
  onSelectSecretType,
  onSelectTriageStatus,
}: DashboardProps) {
  const total = stats.total_all ?? stats.total ?? 0
  const reviewed = stats.reviewed_all ?? stats.reviewed ?? 0
  const falsePositive = stats.false_positive_all ?? stats.false_positive ?? 0
  const escalated = stats.escalated_all ?? stats.escalated ?? 0
  const unreviewed = stats.unreviewed_all ?? stats.unreviewed ?? 0
  const done = reviewed + falsePositive + escalated
  const progressLabel = formatPercent(done, total)

  const statuses = [
    { id: 'new', label: 'Needs triage', value: unreviewed, color: STATUS_COLORS.new },
    { id: 'reviewed', label: 'Reviewed', value: reviewed, color: STATUS_COLORS.reviewed },
    { id: 'false_positive', label: 'False positive', value: falsePositive, color: STATUS_COLORS.false_positive },
    { id: 'escalated', label: 'Needs action', value: escalated, color: STATUS_COLORS.escalated },
  ]

  const activeSecretTypes = secretTypes.filter(st => st.count > 0)
  const personalSecretTypes = activeSecretTypes.filter(st => PERSONAL_TYPES.includes(st.type))
  const technicalSecretTypes = activeSecretTypes.filter(st => !PERSONAL_TYPES.includes(st.type))
  const personalCount = personalSecretTypes.reduce((sum, st) => sum + st.count, 0)
  const technicalCount = technicalSecretTypes.reduce((sum, st) => sum + st.count, 0)
  const totalDetections = personalCount + technicalCount
  const topTechnical = [...technicalSecretTypes].sort((a, b) => b.count - a.count).slice(0, 8)
  const topPersonal = [...personalSecretTypes].sort((a, b) => b.count - a.count).slice(0, 8)
  const topSources = [...sources].filter(s => s.count > 0).sort((a, b) => b.count - a.count).slice(0, 10)
  const topTypes = [...types].filter(t => t.count > 0).sort((a, b) => b.count - a.count).slice(0, 10)

  return (
    <div className="space-y-5">
      <StatsDashboard stats={stats} />

      <Panel>
        <div className="p-4 lg:p-5">
          <SectionHeader title="Triage status" />

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {statuses.map(status => (
              <button key={status.id} onClick={() => onSelectTriageStatus(status.id)}
                className="rounded-control border border-line px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-raised cursor-pointer">
                <div className="flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: status.color }} />
                  <span className="text-title font-semibold tabular-nums text-ink">{status.value.toLocaleString()}</span>
                </div>
                <div className="mt-0.5 text-label text-subtle">{status.label}</div>
              </button>
            ))}
          </div>

          <div className="mt-4">
            <div className="mb-1 flex items-center justify-between text-meta text-subtle tabular-nums">
              <span>{done.toLocaleString()} of {total.toLocaleString()} triaged</span>
              <span>{progressLabel}</span>
            </div>
            <div className="flex h-2 overflow-hidden rounded-full bg-line" role="img"
              aria-label={`Triage progress, ${progressLabel} triaged`}>
              {statuses.filter(s => s.id !== 'new').map(status => {
                const share = total > 0 ? (status.value / total) * 100 : 0
                if (share <= 0) return null
                return <span key={status.id} className="h-full" style={{ width: `${share}%`, backgroundColor: status.color }} />
              })}
            </div>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label text-subtle">
              {statuses.map(status => (
                <span key={status.id} className="inline-flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: status.color }} />
                  {status.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Panel className="h-full">
            <div className="p-4 lg:p-5">
              <SectionHeader title="Coverage" description="Where pastes come from and what they contain." />
              <div className="mt-4 grid grid-cols-1 gap-5 xl:grid-cols-2">
                <div>
                  <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">Sources</div>
                  <DistributionList rows={topSources.map(s => ({ key: s.source, label: s.source, count: s.count, dot: sourceColor(s.source) }))}
                    total={total} labelWidth="w-24" onSelect={onSelectSource} color="var(--color-info)" />
                </div>
                <div>
                  <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">Content types</div>
                  <DistributionList rows={topTypes.map(t => ({ key: t.content_type, label: t.content_type, count: t.count }))}
                    total={total} labelWidth="w-24" onSelect={onSelectContentType} color="var(--color-info)" />
                </div>
              </div>
            </div>
          </Panel>
        </div>

        <div className="lg:col-span-5">
          <Panel className="h-full">
            <div className="p-4 lg:p-5">
              <SectionHeader title="Detection profile" description="What kind of critical information and how many were identified." />
              <div className="mt-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
                {[
                  { label: 'Hits', value: totalDetections },
                  { label: 'Technical', value: technicalCount },
                  { label: 'Personal', value: personalCount },
                  { label: 'Types', value: activeSecretTypes.length },
                ].map(metric => (
                  <div key={metric.label} className="rounded-control border border-line px-2.5 py-2">
                    <div className="text-title font-semibold tabular-nums text-ink">{metric.value.toLocaleString()}</div>
                    <div className="text-label text-subtle">{metric.label}</div>
                  </div>
                ))}
              </div>

              <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-1">
                <div>
                  <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">Technical</div>
                  <DistributionList rows={topTechnical.map(st => ({ key: st.type, label: st.type, count: st.count }))}
                    total={technicalCount || 1} labelWidth="w-24" onSelect={onSelectSecretType} color="var(--color-info)" />
                </div>
                <div>
                  <div className="mb-2 text-label uppercase tracking-[0.08em] text-subtle">Personal</div>
                  <DistributionList rows={topPersonal.map(st => ({ key: st.type, label: st.type, count: st.count }))}
                    total={personalCount || 1} labelWidth="w-24" onSelect={onSelectSecretType} color="var(--color-warning)" />
                </div>
              </div>
            </div>
          </Panel>
        </div>
      </div>

      <TriageInsights onSelectSource={onSelectSource} onSelectType={onSelectSecretType} />
    </div>
  )
}
