interface Stats {
  total: number; with_secrets: number; with_passwords: number; sources: number
  total_all?: number; with_secrets_all?: number; with_passwords_all?: number; sources_all?: number
}
interface Props { stats: Stats | null }

export default function StatsDashboard({ stats }: Props) {
  if (!stats) return null

  const fmt = (v: number | null) => v != null ? v.toLocaleString() : '0'

  const cards = [
    {
      label: 'Total pastes',
      value: fmt(stats.total),
      total: stats.total_all !== undefined ? fmt(stats.total_all) : null,
      accent: 'text-ink',
    },
    {
      label: 'Affected',
      value: fmt(stats.with_secrets),
      total: stats.with_secrets_all !== undefined ? fmt(stats.with_secrets_all) : null,
      accent: 'text-critical',
    },
    {
      label: 'Email:password',
      value: fmt(stats.with_passwords),
      total: stats.with_passwords_all !== undefined ? fmt(stats.with_passwords_all) : null,
      accent: 'text-critical',
    },
    {
      label: 'Sources',
      value: fmt(stats.sources),
      total: stats.sources_all !== undefined ? fmt(stats.sources_all) : null,
      accent: 'text-info',
    },
  ]

  const isFiltered = stats.total !== stats.total_all

  return (
    <div className="flex-1">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
      {cards.map(card => (
        <div key={card.label} className="text-center border-b border-line pb-2">
          <div className={`text-metric font-semibold tabular-nums ${card.accent}`}>
            {card.value}
            {isFiltered && card.total !== null && (
              <span className="text-subtle text-meta font-normal"> / {card.total}</span>
            )}
          </div>
          <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle mt-1">{card.label}</div>
        </div>
      ))}
    </div>
    </div>
  )
}