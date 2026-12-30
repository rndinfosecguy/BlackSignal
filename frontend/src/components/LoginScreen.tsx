import { useState } from 'react'
import { login } from '../lib/auth'
import Button from '../ui/Button'

interface Props {
  setupRequired?: boolean
  onLogin: (username: string, role: string, mustChangePassword: boolean) => void
}

export default function LoginScreen({ setupRequired = false, onLogin }: Props) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (busy || !username.trim() || !password) return
    setBusy(true)
    setError(null)
    const res = await login(username.trim(), password)
    if (res.ok) {
      onLogin(
        res.username || username.trim(),
        res.role || '',
        Boolean(res.must_change_password),
      )
    } else {
      setError(res.error || 'Login failed')
      setBusy(false)
    }
  }

  return (
    <div className="min-h-screen bg-bg flex flex-col items-center justify-center px-6">
      <img src="/bs_logo.png" alt="BlackSignal" className="h-20 mb-8 brightness-125" />

      <form onSubmit={submit}
        className="w-full max-w-sm rounded-panel border border-line bg-surface p-6 space-y-4">
        <div>
          <div className="text-heading font-semibold text-ink">Sign in</div>
          <div className="text-meta text-subtle mt-0.5">BlackSignal &middot; Paste Intelligence System</div>
        </div>

        {setupRequired && (
          <div role="status"
            className="rounded-control border border-warning/30 bg-warning/5 px-3 py-2 text-label leading-relaxed text-warning">
            No administrator account exists yet. From the host, run{' '}
            <code>docker compose exec app python3 manage.py create-admin --username admin</code>,
            then refresh this page.
          </div>
        )}

        <div>
          <label htmlFor="username" className="mb-1 block text-meta text-muted">Username</label>
          <input
            id="username"
            autoFocus
            autoComplete="username"
            value={username}
            onChange={e => setUsername(e.target.value)}
            className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none transition-colors focus:border-accent focus-visible:outline-none"
          />
        </div>

        <div>
          <label htmlFor="password" className="mb-1 block text-meta text-muted">Password</label>
          <div className="relative">
            <input
              id="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete="current-password"
              value={password}
              onChange={e => setPassword(e.target.value)}
              className="h-8 w-full rounded-control border border-line bg-bg px-3 pr-14 text-body text-ink outline-none transition-colors focus:border-accent focus-visible:outline-none"
            />
            <button type="button" onClick={() => setShowPassword(!showPassword)}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-meta text-muted transition-colors hover:text-ink cursor-pointer">
              {showPassword ? 'Hide' : 'Show'}
            </button>
          </div>
        </div>

        {error && <div role="alert" className="text-meta text-accent">{error}</div>}

        <Button type="submit" variant="primary" className="w-full"
          disabled={busy || !username.trim() || !password}>
          {busy ? 'Signing in...' : 'Sign in'}
        </Button>
      </form>
    </div>
  )
}