// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useState } from 'react'
import { UserCog } from 'lucide-react'
import { RoleContext, ROLE_KEY, useRole, normaliseRole } from './role'
import { ROLES } from './previewApi'

export function RoleProvider({ children }) {
  const [role, setRoleState] = useState(() => normaliseRole(localStorage.getItem(ROLE_KEY)))
  const setRole = (r) => { localStorage.setItem(ROLE_KEY, r); setRoleState(r) }
  return <RoleContext.Provider value={{ role, setRole }}>{children}</RoleContext.Provider>
}

export function RoleSwitcher() {
  const { role, setRole } = useRole()
  return (
    <label title="Prototype only — switch role to see what each person can do" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)' }}>
      <UserCog size={14} /> Viewing as
      <select aria-label="Viewing as role" value={role} onChange={e => setRole(e.target.value)} style={{ padding: '4px 8px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}>
        {ROLES.map(r => <option key={r.key} value={r.key}>{r.label}</option>)}
      </select>
    </label>
  )
}
