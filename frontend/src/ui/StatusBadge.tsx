import type { ReactNode } from 'react'

type Tone = 'neutral' | 'success' | 'warning' | 'critical' | 'high' | 'info'

const tones: Record<Tone, string> = {
  neutral: 'border-line bg-raised text-muted',
  success: 'border-success/30 bg-success/10 text-success',
  warning: 'border-warning/30 bg-warning/10 text-warning',
  critical: 'border-critical/30 bg-critical/10 text-critical',
  high: 'border-high/30 bg-high/10 text-high',
  info: 'border-info/30 bg-info/10 text-info',
}

export default function StatusBadge({
  tone = 'neutral',
  children,
  className = '',
}: {
  tone?: Tone
  children: ReactNode
  className?: string
}) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-label font-medium ${tones[tone]} ${className}`}>
      {children}
    </span>
  )
}
