import { useEffect, useRef, useState } from 'react'

/**
 * Show a loading indicator only when a request takes long enough to notice,
 * and keep it visible long enough that it does not flash.
 */
export function useDelayedLoading(
  loading: boolean,
  delay = 150,
  minDuration = 300,
): boolean {
  const [visible, setVisible] = useState(false)
  const shownAt = useRef(0)
  const delayTimer = useRef<ReturnType<typeof setTimeout>>()
  const hideTimer = useRef<ReturnType<typeof setTimeout>>()

  useEffect(() => {
    clearTimeout(delayTimer.current)
    clearTimeout(hideTimer.current)

    if (loading) {
      if (visible) return
      delayTimer.current = setTimeout(() => {
        shownAt.current = Date.now()
        setVisible(true)
      }, delay)
    } else if (visible) {
      const elapsed = Date.now() - shownAt.current
      const remaining = Math.max(0, minDuration - elapsed)
      hideTimer.current = setTimeout(() => setVisible(false), remaining)
    }

    return () => {
      clearTimeout(delayTimer.current)
      clearTimeout(hideTimer.current)
    }
  }, [loading, visible, delay, minDuration])

  return visible
}
