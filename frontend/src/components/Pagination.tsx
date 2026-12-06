interface Props { page: number; totalPages: number; total: number; onChange: (p: number) => void }

export default function Pagination({ page, totalPages, total, onChange }: Props) {
  if (totalPages <= 1) return null

  const pages: (number | string)[] = []
  const range = 2
  for (let i = 1; i <= totalPages; i++) {
    if (i === 1 || i === totalPages || (i >= page - range && i <= page + range)) {
      pages.push(i)
    } else if (pages[pages.length - 1] !== '...') {
      pages.push('...')
    }
  }

  return (
    <div className="flex items-center justify-between mt-4">
      <div className="text-meta text-subtle tabular-nums">{total.toLocaleString()} results &middot; Page {page} of {totalPages}</div>
      <div className="flex items-center gap-1.5">
        <button onClick={() => onChange(page - 1)} disabled={page <= 1} aria-label="Previous page"
          className="text-body px-2 py-1 rounded-control border border-line text-muted hover:text-ink hover:border-line-strong transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
          &larr;
        </button>
        {pages.map((p, i) =>
          typeof p === 'number' ? (
            <button key={i} onClick={() => onChange(p)} aria-label={`Page ${p}`} aria-current={p === page ? 'page' : undefined}
              className={`text-body px-2.5 py-1 rounded-control transition-colors cursor-pointer ${
                p === page ? 'text-accent border border-accent bg-accent/5' : 'text-muted hover:text-ink'
              }`}>
              {p}
            </button>
          ) : <span key={i} className="text-subtle text-meta">&hellip;</span>
        )}
        <button onClick={() => onChange(page + 1)} disabled={page >= totalPages} aria-label="Next page"
          className="text-body px-2 py-1 rounded-control border border-line text-muted hover:text-ink hover:border-line-strong transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
          &rarr;
        </button>
      </div>
    </div>
  )
}