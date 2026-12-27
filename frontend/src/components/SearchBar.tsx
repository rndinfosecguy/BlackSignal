import { useState, useCallback, useRef, useEffect } from 'react'
import IconButton from '../ui/IconButton'

interface Props {
  /** Active search term from the parent (persists across tab switches). */
  value: string
  onSearch: (q: string) => void
  /** Changes on browser history navigation so focused inputs resync. */
  syncToken?: number
}

export default function SearchBar({ value, onSearch, syncToken = 0 }: Props) {
  const [text, setText] = useState(value)
  const timerRef = useRef<ReturnType<typeof setTimeout>>()
  const inputRef = useRef<HTMLInputElement>(null)
  const syncTokenRef = useRef(syncToken)

  useEffect(() => {
    if (inputRef.current) inputRef.current.focus()
  }, [])

  // The component is unmounted when switching tabs; initialise from the parent
  // term and re-sync when it changes externally. Skip while the user is typing
  // so a debounced echo never overwrites newer input, unless history navigation
  // explicitly requested a sync.
  useEffect(() => {
    const tokenChanged = syncTokenRef.current !== syncToken
    syncTokenRef.current = syncToken
    if ((tokenChanged || document.activeElement !== inputRef.current) && text !== value) {
      setText(value)
    }
  }, [value, text, syncToken])

  // Do not let a pending debounce run after leaving the Pastes tab.
  useEffect(() => () => clearTimeout(timerRef.current), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      if (document.querySelector('[aria-modal="true"]')) return
      const target = e.target as HTMLElement | null
      if (target && (
        target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable
      )) return
      e.preventDefault()
      inputRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value
    setText(v)
    clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => onSearch(v), 300)
  }, [onSearch])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      clearTimeout(timerRef.current)
      onSearch(text)
    }
  }, [onSearch, text])

  const handleClear = () => {
    clearTimeout(timerRef.current)
    setText('')
    onSearch('')
    inputRef.current?.focus()
  }

  return (
    <div className="relative">
      <div className="flex items-center rounded-control border border-line bg-surface px-4 py-2.5 transition-colors focus-within:border-accent">
        <input
          ref={inputRef}
          type="search"
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          placeholder="Search pastes..."
          aria-label="Search pastes"
          className="flex-1 bg-transparent border-none outline-none focus-visible:outline-none text-ink text-body-lg placeholder:text-subtle"
        />
        {text ? (
          <IconButton label="Clear search" onClick={handleClear} className="ml-2">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </IconButton>
        ) : (
          <kbd className="ml-2 hidden rounded-control border border-line bg-raised px-1.5 py-0.5 text-label text-subtle sm:inline">
            /
          </kbd>
        )}
      </div>
    </div>
  )
}
