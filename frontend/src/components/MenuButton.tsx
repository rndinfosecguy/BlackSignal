import { useEffect, useRef, useState, type ReactNode } from 'react'

export interface MenuItem {
  key: string
  label: string
  description?: string
  icon?: ReactNode
  active?: boolean
  disabled?: boolean
  href?: string
  onClick?: () => void
}

interface Props {
  label: string
  value?: string
  icon?: ReactNode
  accent?: string
  items: MenuItem[]
  disabled?: boolean
  title?: string
  busy?: boolean
  align?: 'left' | 'right'
}

export default function MenuButton({
  label, value, icon, accent, items, disabled, title, busy, align = 'right',
}: Props) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuRef = useRef<HTMLDivElement | null>(null)
  const focusLastRef = useRef(false)

  const getMenuItems = () => Array.from(
    menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]') ?? [],
  ).filter(el => !el.hasAttribute('disabled') && el.getAttribute('aria-disabled') !== 'true')

  useEffect(() => {
    if (!open) return
    const items = getMenuItems()
    const active = items.find(el => el.getAttribute('aria-checked') === 'true')
    const initial = focusLastRef.current ? items[items.length - 1] : (active ?? items[0])
    initial?.focus()
    focusLastRef.current = false
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    if (open) {
      const items = getMenuItems()
      const target = e.key === 'ArrowUp' ? items[items.length - 1] : items[0]
      target?.focus()
    } else {
      focusLastRef.current = e.key === 'ArrowUp'
      setOpen(true)
    }
  }

  const handleMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const items = getMenuItems()
    if (!items.length) return
    if (e.key === 'Tab') {
      setOpen(false)
      return
    }
    const current = items.indexOf(document.activeElement as HTMLElement)
    let next = current
    if (e.key === 'ArrowDown') next = (current + 1) % items.length
    else if (e.key === 'ArrowUp') next = (current - 1 + items.length) % items.length
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = items.length - 1
    else return
    e.preventDefault()
    items[next]?.focus()
  }

  return (
    <div className="relative" ref={ref}>
      <button ref={triggerRef} type="button" onClick={() => setOpen(v => !v)} disabled={disabled}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="menu" aria-expanded={open} title={title}
        className="inline-flex h-8 items-center gap-1.5 rounded-control border border-line bg-surface px-2.5 text-body transition-colors hover:border-line-strong hover:bg-raised disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer">
        {icon && <span className="text-subtle">{icon}</span>}
        <span className="text-label uppercase tracking-[0.08em] text-subtle">{label}</span>
        {value && (
          <span className="font-medium" style={accent ? { color: accent } : { color: 'var(--color-ink)' }}>
            {value}
          </span>
        )}
        {busy && (
          <span className="inline-block h-3 w-3 rounded-full border-2 border-transparent border-t-info border-r-info/60 animate-spin" />
        )}
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
          className={`text-subtle transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div ref={menuRef} role="menu" onKeyDown={handleMenuKeyDown}
          className={`absolute top-full z-20 mt-1.5 w-64 rounded-panel border border-line bg-raised p-1 shadow-lg ${
            align === 'left' ? 'left-0' : 'right-0'
          }`}>
          {items.map(item => {
            const common = 'flex w-full items-start gap-2 rounded-control px-2.5 py-2 text-left transition-colors'
            const state = item.disabled
              ? 'opacity-40 cursor-not-allowed'
              : 'hover:bg-surface cursor-pointer'
            const text = item.active ? 'text-ink' : 'text-muted'
            const content = (
              <>
                <span className="mt-0.5 w-4 shrink-0 text-center">
                  {item.icon}
                  {!item.icon && item.active && (
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                      strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M20 6 9 17l-5-5" />
                    </svg>
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-body ${text}`}>{item.label}</span>
                  {item.description && (
                    <span className="mt-0.5 block text-label leading-relaxed text-subtle">
                      {item.description}
                    </span>
                  )}
                </span>
              </>
            )

            if (item.href) {
              return (
                <a key={item.key} role="menuitem" href={item.href} download
                  onClick={() => setOpen(false)}
                  className={`${common} ${state} ${text} no-underline`}>
                  {content}
                </a>
              )
            }
            return (
              <button key={item.key}
                role={item.active !== undefined ? 'menuitemradio' : 'menuitem'}
                aria-checked={item.active}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false)
                  item.onClick?.()
                }}
                className={`${common} ${state} ${text}`}>
                {content}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}
