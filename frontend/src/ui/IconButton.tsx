import type { ButtonHTMLAttributes, ReactNode } from 'react'

type Tone = 'default' | 'accent' | 'danger'
type Size = 'sm' | 'md'

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  label: string
  size?: Size
  tone?: Tone
  children: ReactNode
}

const tones: Record<Tone, string> = {
  default: 'text-muted hover:bg-raised hover:text-ink',
  accent: 'text-accent hover:bg-accent/10',
  danger: 'text-accent hover:bg-accent/10',
}

const sizes: Record<Size, string> = {
  sm: 'h-9 w-9 sm:h-7 sm:w-7',
  md: 'h-10 w-10 sm:h-8 sm:w-8',
}

export default function IconButton({
  label,
  size = 'sm',
  tone = 'default',
  children,
  className = '',
  type = 'button',
  ...rest
}: IconButtonProps) {
  return (
    <button
      type={type}
      aria-label={label}
      title={label}
      className={`inline-flex items-center justify-center rounded-control transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer ${tones[tone]} ${sizes[size]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}
