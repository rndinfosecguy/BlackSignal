import Spinner from './Spinner'

export default function LoadingState({
  label = 'Loading...',
  inline = false,
  className = '',
}: {
  label?: string
  inline?: boolean
  className?: string
}) {
  return (
    <div className={`${inline
      ? 'inline-flex items-center gap-2 text-meta text-subtle'
      : 'flex h-32 items-center justify-center gap-2 text-meta text-subtle'
    } ${className}`}>
      <Spinner size={inline ? 12 : 14} />
      <span>{label}</span>
    </div>
  )
}
