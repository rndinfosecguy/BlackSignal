export type UserRole = 'viewer' | 'analyst' | 'admin'

const ROLE_CAPABILITIES: Record<UserRole, ReadonlySet<string>> = {
  viewer: new Set([
    'view_data', 'view_reports', 'manage_own_saved_searches', 'change_own_password',
  ]),
  analyst: new Set([
    'view_data', 'view_reports', 'manage_own_saved_searches', 'change_own_password',
    'export_data', 'triage_single', 'triage_identical', 'triage_selected',
    'undo_single', 'run_llm',
  ]),
  admin: new Set([
    'view_data', 'view_reports', 'manage_own_saved_searches', 'change_own_password',
    'export_data', 'triage_single', 'triage_identical', 'triage_selected',
    'undo_single', 'run_llm', 'bulk_triage', 'undo_batch', 'delete_reports',
    'configure_llm', 'manage_settings', 'reindex', 'purge', 'manage_users',
    'view_admin_audit',
  ]),
}

export function hasCapability(role: string | null | undefined, capability: string): boolean {
  if (!role) return false
  return ROLE_CAPABILITIES[role as UserRole]?.has(capability) ?? false
}

export function roleLabel(role: string | null | undefined): string {
  if (role === 'admin') return 'Admin'
  if (role === 'analyst') return 'Analyst'
  if (role === 'viewer') return 'Viewer'
  return 'Unknown'
}
