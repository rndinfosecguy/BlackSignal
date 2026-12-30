import { useEffect, useState } from 'react'
import { changePassword } from '../lib/auth'
import { lockScroll } from '../lib/scrollLock'
import Button from '../ui/Button'

interface Props {
  open: boolean
  forced?: boolean
  onClose: () => void
  onChanged: () => void
}

export default function ChangePasswordModal({
  open, forced = false, onClose, onChanged,
}: Props) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    setCurrent('')
    setNext('')
    setConfirm('')
    setError(null)
    setBusy(false)
  }, [open])

  useEffect(() => {
    if (!open) return
    return lockScroll()
  }, [open])

  useEffect(() => {
    if (!open || forced) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, forced, busy, onClose])

  if (!open) return null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy) return
    if (next.length < 12) {
      setError('Password must be at least 12 characters')
      return
    }
    if (next !== confirm) {
      setError('Passwords do not match')
      return
    }
    setBusy(true)
    setError(null)
    const res = await changePassword(current, next)
    if (!res.ok) {
      setError(res.error || 'Password change failed')
      setBusy(false)
      return
    }
    setBusy(false)
    onChanged()
    if (!forced) onClose()
  }

  return (
    <div onClick={() => { if (!forced && !busy) onClose() }}
      className="fixed inset-0 z-[80] flex items-center justify-center bg-bg/70 p-4">
      <div role="dialog" aria-modal="true" aria-labelledby="change-password-title"
        onClick={e => e.stopPropagation()}
        className="w-full max-w-sm rounded-modal border border-line-strong bg-surface p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="change-password-title" className="text-heading font-semibold text-ink">
              {forced ? 'Change temporary password' : 'Change password'}
            </h2>
            {forced && (
              <p className="mt-1 text-meta text-subtle">
                Choose a new password before continuing.
              </p>
            )}
          </div>
          {!forced && (
            <button type="button" onClick={onClose} disabled={busy}
              aria-label="Close change password"
              className="text-lg leading-none text-subtle transition-colors hover:text-ink disabled:opacity-40 cursor-pointer">
              &times;
            </button>
          )}
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3">
          <label className="block">
            <span className="mb-1 block text-meta text-muted">Current password</span>
            <input type="password" autoFocus autoComplete="current-password"
              value={current} onChange={e => setCurrent(e.target.value)}
              className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none focus:border-accent" />
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-muted">New password</span>
            <input type="password" autoComplete="new-password"
              value={next} onChange={e => setNext(e.target.value)}
              className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none focus:border-accent" />
            <span className="mt-1 block text-label text-subtle">At least 12 characters</span>
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-muted">Confirm new password</span>
            <input type="password" autoComplete="new-password"
              value={confirm} onChange={e => setConfirm(e.target.value)}
              className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none focus:border-accent" />
          </label>
          {error && <div role="alert" className="text-meta text-accent">{error}</div>}
          <div className="flex items-center justify-end gap-2 pt-1">
            {!forced && (
              <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
            )}
            <Button type="submit" variant="primary" size="sm"
              disabled={busy || !current || !next || !confirm}>
              {busy ? 'Saving...' : 'Change password'}
            </Button>
          </div>
        </form>
      </div>
    </div>
  )
}
