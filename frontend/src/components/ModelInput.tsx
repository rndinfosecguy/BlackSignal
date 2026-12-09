import { useMemo, useRef, useState } from 'react'

export interface ModelOption {
  id: string
  label: string
}

interface Props {
  id: string
  value: string
  onChange: (value: string) => void
  options: ModelOption[]
  placeholder?: string
}

/**
 * Text input with a model suggestion list anchored to the field. The native
 * <datalist> popup is browser-controlled and renders in the wrong place in
 * the settings panel, so this uses a small combobox instead.
 */
export default function ModelInput({ id, value, onChange, options, placeholder }: Props) {
  const [open, setOpen] = useState(false)
  const [filtering, setFiltering] = useState(false)
  const [active, setActive] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)
  const listId = `${id}-options`

  const filtered = useMemo(() => {
    if (!filtering) return options
    const query = value.trim().toLowerCase()
    if (!query) return options
    return options.filter(option =>
      option.id.toLowerCase().includes(query)
      || option.label.toLowerCase().includes(query),
    )
  }, [filtering, options, value])

  const choose = (option: ModelOption) => {
    onChange(option.id)
    setOpen(false)
    setFiltering(false)
    setActive(-1)
    inputRef.current?.focus()
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setOpen(true)
      setActive(index => Math.min(index + 1, filtered.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActive(index => Math.max(index - 1, 0))
    } else if (e.key === 'Enter' && open && active >= 0 && filtered[active]) {
      e.preventDefault()
      choose(filtered[active])
    } else if (e.key === 'Escape') {
      setOpen(false)
      setActive(-1)
    }
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        id={id}
        type="text"
        value={value}
        onChange={e => {
          onChange(e.target.value)
          setOpen(true)
          setFiltering(true)
          setActive(-1)
        }}
        onFocus={() => {
          setOpen(true)
          setFiltering(false)
          setActive(-1)
        }}
        onBlur={() => {
          setOpen(false)
          setActive(-1)
        }}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${id}-option-${active}` : undefined}
        className="w-full rounded-control border border-line bg-bg py-2 pl-3 pr-8 font-mono text-meta text-ink outline-none transition-colors placeholder:text-subtle focus:border-accent"
      />
      <button
        type="button"
        aria-label="Show model suggestions"
        tabIndex={-1}
        onPointerDown={e => e.preventDefault()}
        onClick={() => {
          setOpen(current => !current)
          setFiltering(false)
          setActive(-1)
          inputRef.current?.focus()
        }}
        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-subtle transition-colors hover:text-ink cursor-pointer"
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open && filtered.length > 0 && (
        <div id={listId} role="listbox"
          className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-control border border-line bg-surface p-1 shadow-2xl">
          {filtered.map((option, index) => (
            <button
              key={option.id}
              id={`${id}-option-${index}`}
              type="button"
              role="option"
              aria-selected={option.id === value}
              onPointerDown={e => e.preventDefault()}
              onClick={() => choose(option)}
              onMouseEnter={() => setActive(index)}
              className={`flex w-full flex-col items-start gap-0.5 rounded-control px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                index === active ? 'bg-raised' : 'hover:bg-raised'
              }`}
            >
              <span className="text-meta text-ink">{option.label}</span>
              <span className="font-mono text-label text-subtle">{option.id}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
