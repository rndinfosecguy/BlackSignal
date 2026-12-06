import type { ReactNode } from 'react'

export default function EmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-12 text-center">
      <div className="text-body-lg font-medium text-ink">{title}</div>
      {description && <div className="max-w-sm text-meta text-muted">{description}</div>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  )
}
