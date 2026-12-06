import type { InputHTMLAttributes } from 'react'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  hint?: string
  error?: string
  mono?: boolean
}

export default function Input({
  label,
  hint,
  error,
  mono = false,
  className = '',
  id,
  ...rest
}: InputProps) {
  const inputId = id || (label ? `field-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}` : undefined)
  return (
    <label className="block">
      {label && (
        <span className="mb-1 block text-meta text-muted">{label}</span>
      )}
      <input
        id={inputId}
        className={`h-8 w-full rounded-control border bg-bg px-2.5 text-body text-ink outline-none placeholder:text-subtle transition-colors focus:border-accent focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50 ${
          error ? 'border-accent' : 'border-line'
        } ${mono ? 'font-mono' : ''} ${className}`}
        {...rest}
      />
      {error ? (
        <span className="mt-1 block text-label text-accent">{error}</span>
      ) : hint ? (
        <span className="mt-1 block text-label text-subtle">{hint}</span>
      ) : null}
    </label>
  )
}
