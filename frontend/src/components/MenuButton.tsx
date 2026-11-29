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

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen(v => !v)} disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} title={title}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[#242424] bg-[#151515] px-2.5 text-xs transition-colors hover:border-[#3a3a3a] hover:bg-[#191919] disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer">
        {icon && <span className="text-[#666666]">{icon}</span>}
        <span className="text-[10px] uppercase tracking-wider text-[#555555]">{label}</span>
        {value && (
          <span className="font-medium" style={accent ? { color: accent } : { color: '#c8c8c8' }}>
            {value}
          </span>
        )}
        {busy && (
          <span className="inline-block h-3 w-3 rounded-full border-2 border-transparent border-t-[#00e5ff] border-r-[#00e5ff]/60 animate-spin" />
        )}
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
          className={`text-[#555555] transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div role="menu"
          className={`absolute top-full z-20 mt-1.5 w-64 rounded-lg border border-[#2a2a2a] bg-[#161616] p-1 shadow-2xl ${
            align === 'left' ? 'left-0' : 'right-0'
          }`}>
          {items.map(item => {
            const common = 'flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left transition-colors'
            const state = item.disabled
              ? 'opacity-40 cursor-not-allowed'
              : 'hover:bg-[#202020] cursor-pointer'
            const text = item.active ? 'text-[#e8e8e8]' : 'text-[#a0a0a0]'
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
                  <span className={`block text-xs ${text}`}>{item.label}</span>
                  {item.description && (
                    <span className="mt-0.5 block text-[10px] leading-relaxed text-[#555555]">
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
