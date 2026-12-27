import type { ButtonHTMLAttributes, ReactNode } from 'react'

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'
type Size = 'sm' | 'md'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  size?: Size
  icon?: ReactNode
}

const base =
  'inline-flex items-center justify-center gap-1.5 rounded-control font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer'

const variants: Record<Variant, string> = {
  primary: 'bg-accent text-bg hover:bg-accent/90',
  secondary: 'border border-line bg-surface text-ink hover:border-line-strong hover:bg-raised',
  ghost: 'text-muted hover:bg-raised hover:text-ink',
  danger: 'border border-accent/40 text-accent hover:border-accent hover:bg-accent/10',
}

const sizes: Record<Size, string> = {
  sm: 'h-9 px-2.5 text-meta sm:h-7',
  md: 'h-10 px-3 text-body sm:h-8',
}

export default function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button type={type} className={`${base} ${variants[variant]} ${sizes[size]} ${className}`} {...rest}>
      {icon}
      {children}
    </button>
  )
}
