// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { createContext, useContext } from 'react'
import { useAuthStore } from '../../../../store/useStore'
import { LIVE } from './source'

/**
 * Who may do what.
 * Mock mode: a prototype switch with two roles — User does the day-to-day work (operate, approve bank
 * setup, decide exceptions, reply to banks); Admin can also use the admin tools (A2A resend).
 * Live mode: the signed-in user's active role (GET /auth/me). Product owners, product managers and
 * admins operate; the exception chain is Product Owner then Risk (admin may act for either);
 * everyone else reads only.
 */
export const RoleContext = createContext({ role: 'user', setRole: () => {} })
export const ROLE_KEY = 'cert_preview_role'
/** Roles saved by the older four-role prototype read as User. */
export const normaliseRole = (r) => (r === 'admin' ? 'admin' : 'user')

const OPERATORS = new Set(['product_owner', 'product_manager', 'admin'])
const WAIVER_STEP = { pending_po: ['product_owner', 'admin'], pending_risk: ['risk_reviewer', 'admin'] }

export function useRole() {
  const { role, setRole } = useContext(RoleContext)
  const user = useAuthStore(s => s.user)
  if (LIVE) {
    const r = user?.active_role || user?.role || ''
    return {
      role: r,
      setRole,
      isAdmin: r === 'admin',
      canDecideWaiver: (stage) => (WAIVER_STEP[stage] || []).includes(r),
      canOperate: OPERATORS.has(r),
      who: user?.full_name || user?.username || 'You',
    }
  }
  return {
    role,
    setRole,
    isAdmin: role === 'admin',
    canDecideWaiver: () => true,
    canOperate: true,
    who: role === 'admin' ? 'Admin' : 'A. User',
  }
}
