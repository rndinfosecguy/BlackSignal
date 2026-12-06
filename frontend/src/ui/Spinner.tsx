export default function Spinner({
  size = 16,
  className = '',
}: {
  size?: number
  className?: string
}) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={`inline-block animate-spin rounded-full border-2 border-transparent border-t-accent border-r-accent/60 ${className}`}
      style={{ width: size, height: size }}
    />
  )
}
