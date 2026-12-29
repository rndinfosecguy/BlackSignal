import { useEffect, useRef, useState } from 'react'
import Button from '../ui/Button'

interface AppHeaderProps {
  currentTab: string
  onTabChange: (tab: string) => void
  username: string
  onLogout: () => void
}

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'pastes', label: 'Pastes' },
  { id: 'reports', label: 'Reports' },
  { id: 'activity', label: 'Activity' },
  { id: 'config', label: 'Settings' },
]

function UserMenu({ username, onLogout }: { username: string; onLogout: () => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)

  const focusTrigger = () => {
    ref.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.focus()
  }

  useEffect(() => {
    if (!open) return
    ref.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false)
        focusTrigger()
      }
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
      <Button variant="ghost" size="sm" onClick={() => setOpen(v => !v)}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            setOpen(true)
          }
        }}
        aria-haspopup="menu" aria-expanded={open} title="Account">
        <span className="max-w-[140px] truncate">{username || 'Account'}</span>
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
          className={`text-subtle transition-transform ${open ? 'rotate-180' : ''}`} aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </Button>
      {open && (
        <div role="menu" onKeyDown={e => { if (e.key === 'Tab') setOpen(false) }}
          className="absolute right-0 top-full z-30 mt-1.5 w-56 rounded-panel border border-line bg-raised p-1 shadow-lg">
          <div className="px-2.5 py-2 text-label text-subtle">
            Signed in as <span className="text-ink">{username || 'unknown'}</span>
          </div>
          <button role="menuitem" onClick={() => { setOpen(false); onLogout() }}
            className="flex w-full items-center rounded-control px-2.5 py-2 text-left text-body text-muted transition-colors hover:bg-surface hover:text-ink cursor-pointer">
            Sign out
          </button>
        </div>
      )}
    </div>
  )
}

export default function AppHeader({
  currentTab, onTabChange, username, onLogout,
}: AppHeaderProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End']
    if (!keys.includes(e.key)) return
    e.preventDefault()
    let next = index
    if (e.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
    if (e.key === 'ArrowRight') next = (index + 1) % TABS.length
    if (e.key === 'Home') next = 0
    if (e.key === 'End') next = TABS.length - 1
    onTabChange(TABS[next].id)
    const buttons = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')
    buttons?.[next]?.focus()
  }

  return (
    <header className="border-b border-line bg-bg">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3 py-1.5">
          <img src="/bs_logo.png" alt="BlackSignal" className="h-[52px] shrink-0 brightness-125" />
          <div className="ml-auto flex items-center gap-3">
            <UserMenu username={username} onLogout={onLogout} />
          </div>
        </div>
        <div className="relative">
          <nav role="tablist" aria-label="Primary"
            className="-mb-px flex gap-1 overflow-x-auto scroll-px-4 pr-8 sm:pr-0">
            {TABS.map((tab, index) => {
              const active = currentTab === tab.id
              return (
                <button key={tab.id} role="tab" aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => onTabChange(tab.id)}
                  onKeyDown={e => handleKeyDown(e, index)}
                  className={`min-h-9 shrink-0 snap-start border-b-2 px-3 py-2 text-body transition-colors cursor-pointer sm:min-h-0 ${
                    active
                      ? 'border-accent text-ink'
                      : 'border-transparent text-muted hover:text-ink'
                  }`}>
                  {tab.label}
                </button>
              )
            })}
          </nav>
          <div aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-bg via-bg/80 to-transparent sm:hidden" />
        </div>
      </div>
    </header>
  )
}
