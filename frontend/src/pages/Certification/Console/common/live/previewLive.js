// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live implementation of ../previewApi. Same names, arguments and return shapes as ../mock/previewApi.js.
 * Reads come from /api/cert-console (backend/app/services/cert_console_certs.py).
 *
 * Live: the certification list, each certification's header, its attempts, and starting an attempt.
 * Not connected yet: test cases, transactions, A2A traffic per certification, reports and activity.
 * Those return empty here (NOT_CONNECTED), so a live certification never shows sample rows.
 */
import api from './http'

const enc = encodeURIComponent
const get = (url, params) => api.get(`/cert-console${url}`, { params }).then(r => r.data)
const post = (url, body) => api.post(`/cert-console${url}`, body).then(r => r.data)
const cert = (id) => `/certs/${enc(id)}`

// ── Certifications, attempts ────────────────────────────────────────────────
export const listCerts = (f = {}) => get('/certs', f)
export const certOrgIds = (f = {}) => get('/certs', { ...f, idsOnly: true })
export const getCert = (cflowId) => get(cert(cflowId))
export const listRuns = (cflowId) => get(`${cert(cflowId)}/runs`)
export const startCertification = (cflowId) => post(`${cert(cflowId)}/start`, {})
export const rerunCert = (cflowId, reason, _by, mode) => post(`${cert(cflowId)}/rerun`, { reason, mode })

// ── Dashboard ───────────────────────────────────────────────────────────────
export const getStatusBoard = (f = {}) => get('/board', f)
// Every kind is returned for everyone (as in the mock); `role` is not sent.
export const listAttention = (f = {}) => get('/attention', { ...f, role: undefined })

// ── Partners and changes ────────────────────────────────────────────────────
export const listBanks = (f = {}) => get('/banks', f)
export const bankOrgIds = (f = {}) => get('/banks', { ...f, idsOnly: true })
export const getBank = (orgId) => get(`/banks/${enc(orgId)}`)
export const getCr = (crId) => get(`/crs/${enc(crId)}`)
export async function searchBanks({ q = '', limit = 20 } = {}) {
  const r = await listBanks(q ? { q, pageSize: limit } : { needs: true, sort: 'attention', pageSize: limit })
  return { items: r.items, total: r.total }
}
export async function searchCrs({ q = '', limit = 20 } = {}) {
  const rows = await get('/crs', { q })
  return { items: rows.slice(0, limit), total: rows.length }
}
export async function searchAll({ q = '' } = {}) {
  if (!q.trim()) return { banks: [], crs: [], certs: [], txn: null }
  const [banks, crs, certs] = await Promise.all([searchBanks({ q, limit: 5 }), searchCrs({ q, limit: 5 }), listCerts({ q, pageSize: 5 })])
  return { banks: banks.items, crs: crs.items, certs: certs.items, txn: null }
}

// ── Not connected yet ───────────────────────────────────────────────────────
export const NOT_CONNECTED = true
const none = (pageSize = 25) => Promise.resolve({ items: [], total: 0, page: 1, pageSize })
export const listCases = () => none(100)
export const listGroups = () => Promise.resolve([])
export const listTxns = () => none()
export const listHops = () => none()
export const listA2ALogs = () => Promise.resolve({ items: [], total: 0, page: 1, pageSize: 25,
  stats: { total: 0, inbound: 0, outbound: 0, failed: 0 }, counts: { all: 0, txn: 0, control: 0 }, taskTypes: [] })
export const listActivity = () => Promise.resolve({ items: [], nextCursor: null })
export const listReports = () => Promise.resolve({ reports: [], signoff: { ready: false, blocked: false, sentAt: null } })
export const getConversation = () => Promise.resolve({ items: [], config: null })
export const resolveBlock = () => Promise.reject(new Error('Resolve the blocker in the partner’s conversation (Messages).'))

/** Resend one logged A2A message (admin only on the backend). */
export const resendA2ALog = (_cflowId, id) => api.post(`/admin/a2a-logs/${enc(id)}/resend`).then(() => ({ ok: true }))
