import { useCallback, useEffect, useState } from 'react'
import Button from '../ui/Button'
import LoadingState from '../ui/LoadingState'
import { roleLabel } from '../lib/permissions'

interface UserRow {
  id: number
  username: string
  role: string
  active: boolean
  must_change_password: boolean
  created_at: string
  updated_at: string
  last_login_at?: string | null
}

function fmtDate(iso?: string | null): string {
  if (!iso) return 'Never'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

async function apiJson(url: string, init?: RequestInit): Promise<{ ok: boolean; data: any }> {
  const res = await fetch(url, init)
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, data }
}

export default function UsersTab({ currentUsername = '' }: { currentUsername?: string }) {
  const [users, setUsers] = useState<UserRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [createName, setCreateName] = useState('')
  const [createRole, setCreateRole] = useState('viewer')
  const [createPassword, setCreatePassword] = useState('')
  const [creating, setCreating] = useState(false)
  const [busyId, setBusyId] = useState<number | null>(null)
  const [resetId, setResetId] = useState<number | null>(null)
  const [resetPassword, setResetPassword] = useState('')
  const [resetting, setResetting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    const { ok, data } = await apiJson('/api/users')
    if (!ok) {
      setError(data.detail || 'Failed to load users')
    } else {
      setUsers(data.users || [])
      setError(null)
    }
    setLoading(false)
  }, [])

  useEffect(() => { void load() }, [load])

  const createUser = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creating) return
    setCreating(true)
    setError(null)
    setSuccess(null)
    const { ok, data } = await apiJson('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: createName.trim(),
        role: createRole,
        password: createPassword,
      }),
    })
    if (!ok) {
      setError(data.detail || 'Failed to create user')
      setCreating(false)
      return
    }
    setUsers(prev => [...prev, data.user].sort((a, b) => a.username.localeCompare(b.username)))
    setSuccess(`Created ${data.user.username}. They must change the temporary password on first login.`)
    setCreateName('')
    setCreateRole('viewer')
    setCreatePassword('')
    setCreating(false)
  }

  const patchUser = async (user: UserRow, patch: { role?: string; active?: boolean }) => {
    setBusyId(user.id)
    setError(null)
    setSuccess(null)
    const { ok, data } = await apiJson(`/api/users/${user.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    if (!ok) {
      setError(data.detail || 'Failed to update user')
    } else {
      setUsers(prev => prev.map(u => u.id === user.id ? data.user : u))
      setSuccess(`Updated ${data.user.username}.`)
    }
    setBusyId(null)
  }

  const resetUserPassword = async (e: React.FormEvent, user: UserRow) => {
    e.preventDefault()
    if (resetting) return
    setResetting(true)
    setError(null)
    setSuccess(null)
    const { ok, data } = await apiJson(`/api/users/${user.id}/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: resetPassword }),
    })
    if (!ok) {
      setError(data.detail || 'Failed to reset password')
    } else {
      setSuccess(`Password reset for ${user.username}. Existing sessions were invalidated; they must change it on next login.`)
      setResetId(null)
      setResetPassword('')
      setUsers(prev => prev.map(u => u.id === user.id ? { ...u, must_change_password: true } : u))
    }
    setResetting(false)
  }

  return (
    <div className="rounded-panel border border-line bg-surface">
      <div className="border-b border-line p-4 lg:p-5">
        <div className="text-label font-medium uppercase tracking-[0.08em] text-subtle">Users</div>
        <p className="mt-1 text-meta text-muted">
          Manage accounts and roles. New accounts and password resets require a password change at next sign-in.
        </p>
      </div>

      <form onSubmit={createUser} className="border-b border-line p-4 lg:p-5">
        <div className="text-label font-medium mb-3 uppercase tracking-[0.08em] text-subtle">Create user</div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_150px_minmax(0,1fr)_auto] lg:items-end">
          <label className="block">
            <span className="mb-1 block text-meta text-muted">Username</span>
            <input value={createName} onChange={e => setCreateName(e.target.value)}
              autoComplete="off" placeholder="analyst1"
              className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none focus:border-accent" />
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-muted">Role</span>
            <select value={createRole} onChange={e => setCreateRole(e.target.value)}
              style={{ colorScheme: 'dark' }}
              className="h-8 w-full rounded-control border border-line bg-bg px-2 text-body text-ink outline-none focus:border-accent">
              <option value="viewer">Viewer</option>
              <option value="analyst">Analyst</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-meta text-muted">Temporary password</span>
            <input type="password" value={createPassword} onChange={e => setCreatePassword(e.target.value)}
              autoComplete="new-password" placeholder="At least 12 characters"
              className="h-8 w-full rounded-control border border-line bg-bg px-3 text-body text-ink outline-none focus:border-accent" />
          </label>
          <Button type="submit" variant="primary" size="sm"
            disabled={creating || !createName.trim() || createPassword.length < 12}>
            {creating ? 'Creating...' : 'Create user'}
          </Button>
        </div>
      </form>

      {(error || success) && (
        <div className="border-b border-line px-4 py-3 lg:px-5">
          {error && <div role="alert" className="text-meta text-critical">{error}</div>}
          {success && <div role="status" className="text-meta text-success">{success}</div>}
        </div>
      )}

      <div className="p-4 lg:p-5">
        {loading ? (
          <LoadingState inline label="Loading users..." />
        ) : (
          <div className="overflow-x-auto rounded-panel border border-line">
            <table className="w-full min-w-[760px] border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-label uppercase tracking-[0.08em] text-subtle">
                  <th className="px-3 py-2 font-medium">User</th>
                  <th className="px-3 py-2 font-medium">Role</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium">Last login</th>
                  <th className="px-3 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map(user => {
                  const isSelf = user.username === currentUsername
                  return (
                    <UserRowView key={user.id}
                      user={user}
                      isSelf={isSelf}
                      busy={busyId === user.id}
                      resetting={resetId === user.id}
                      resetPassword={resetPassword}
                      setResetPassword={setResetPassword}
                      resetBusy={resetting}
                      onRoleChange={role => void patchUser(user, { role })}
                      onToggleActive={() => void patchUser(user, { active: !user.active })}
                      onStartReset={() => { setResetId(user.id); setResetPassword(''); setError(null); setSuccess(null) }}
                      onCancelReset={() => { setResetId(null); setResetPassword('') }}
                      onSubmitReset={e => void resetUserPassword(e, user)}
                    />
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

function UserRowView({
  user, isSelf, busy, resetting, resetPassword, setResetPassword, resetBusy,
  onRoleChange, onToggleActive, onStartReset, onCancelReset, onSubmitReset,
}: {
  user: UserRow
  isSelf: boolean
  busy: boolean
  resetting: boolean
  resetPassword: string
  setResetPassword: (v: string) => void
  resetBusy: boolean
  onRoleChange: (role: string) => void
  onToggleActive: () => void
  onStartReset: () => void
  onCancelReset: () => void
  onSubmitReset: (e: React.FormEvent) => void
}) {
  return (
    <>
      <tr className="border-b border-line last:border-0 hover:bg-raised">
        <td className="px-3 py-2.5 align-middle">
          <span className="text-body text-ink">{user.username}</span>
          {isSelf && <span className="ml-2 rounded bg-raised px-1.5 py-0.5 text-label text-subtle">You</span>}
          {user.must_change_password && user.active && (
            <span className="ml-2 text-label text-warning">must change password</span>
          )}
        </td>
        <td className="px-3 py-2.5 align-middle">
          <select value={user.role} disabled={busy || isSelf}
            onChange={e => onRoleChange(e.target.value)}
            aria-label={`Role for ${user.username}`}
            style={{ colorScheme: 'dark' }}
            className="h-7 rounded-control border border-line bg-bg px-2 text-meta text-ink outline-none focus:border-accent disabled:cursor-not-allowed disabled:opacity-50">
            <option value="viewer">Viewer</option>
            <option value="analyst">Analyst</option>
            <option value="admin">Admin</option>
          </select>
        </td>
        <td className="px-3 py-2.5 align-middle">
          <span className={`text-label ${user.active ? 'text-success' : 'text-subtle'}`}>
            {user.active ? 'Active' : 'Disabled'}
          </span>
        </td>
        <td className="px-3 py-2.5 align-middle text-meta text-subtle">{fmtDate(user.last_login_at)}</td>
        <td className="px-3 py-2.5 text-right align-middle">
          <div className="flex items-center justify-end gap-2">
            <Button variant="ghost" size="sm" onClick={onStartReset}
              disabled={busy || resetBusy || isSelf}
              title={isSelf ? 'Use Change password in the account menu' : 'Set a temporary password'}>
              Reset password
            </Button>
            <Button variant={user.active ? 'danger' : 'secondary'} size="sm"
              onClick={onToggleActive}
              disabled={busy || isSelf}
              title={isSelf ? 'You cannot disable your own account' : undefined}>
              {busy ? 'Saving...' : user.active ? 'Disable' : 'Enable'}
            </Button>
          </div>
        </td>
      </tr>
      {resetting && (
        <tr className="border-b border-line bg-bg last:border-0">
          <td colSpan={5} className="px-3 py-3">
            <form onSubmit={onSubmitReset} className="flex flex-wrap items-center gap-2">
              <span className="text-meta text-muted">Temporary password for {user.username}</span>
              <input type="password" value={resetPassword} onChange={e => setResetPassword(e.target.value)}
                autoComplete="new-password" placeholder="At least 12 characters"
                className="h-8 w-64 rounded-control border border-line bg-surface px-3 text-body text-ink outline-none focus:border-accent" />
              <Button type="submit" variant="primary" size="sm"
                disabled={resetBusy || resetPassword.length < 12}>
                {resetBusy ? 'Resetting...' : 'Set password'}
              </Button>
              <Button variant="ghost" size="sm" onClick={onCancelReset} disabled={resetBusy}>Cancel</Button>
            </form>
          </td>
        </tr>
      )}
    </>
  )
}
