// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live implementation of ../previewApi. Same names, arguments and return shapes as ../mock/previewApi.js.
 * Reads come from /api/cert-console (backend/app/services/cert_console_certs.py).
 *
 * Live: certifications, attempts, cases, AI checks, accepted exceptions, transactions, A2A traffic,
 * reports, sign-off and activity. Not connected: Txn-over-A2A hops (precert only) and the bank's setup
 * approval (applied automatically). Those return empty, so a live certification never shows sample rows.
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
// Cases, AI checks and accepted exceptions (backend/app/api/cert_console_cases.py).
export const listCases = (cflowId, f = {}) => get(`${cert(cflowId)}/cases`, f)
export const listGroups = (cflowId, f = {}) => get(`${cert(cflowId)}/groups`, f)
export const getCaseEvidence = (cflowId, caseName, round) => get(`${cert(cflowId)}/cases/${enc(caseName)}/evidence`, { round })
export const decideTriage = (cflowId, caseName, round, { decision, verdict, reason }) =>
  post(`${cert(cflowId)}/cases/${enc(caseName)}/triage`, { round: round ? Number(round) : null, decision, verdict, reason })
export const decideTriageBulk = (cflowId, round, { preview = false } = {}) => preview
  ? get(`${cert(cflowId)}/triage/confirm-all`, { round })
  : post(`${cert(cflowId)}/triage/confirm-all`, { round: round ? Number(round) : null })
export const requestWaiver = (cflowId, caseName, round, reason) =>
  post(`${cert(cflowId)}/cases/${enc(caseName)}/waiver`, { round: round ? Number(round) : null, reason })
export const decideWaiver = (cflowId, caseName, _round, { decision, reason }) =>
  post(`${cert(cflowId)}/cases/${enc(caseName)}/waiver/decide`, { decision: decision === 'reject' ? 'reject' : 'approve', reason: reason || null })
// Transactions, A2A traffic, activity, reports and sign-off (backend/app/api/cert_console_cases.py).
export const listTxns = (cflowId, f = {}) => get(`${cert(cflowId)}/txns`, f)
// Txn-over-A2A hops are recorded by the precert switch only; the simulator pack has none.
export const listHops = () => none()
export const listA2ALogs = (cflowId, f = {}) => get(`${cert(cflowId)}/a2a`, f)
export const listActivity = (f = {}) => get('/activity', f)
export const listReports = (cflowId) => get(`${cert(cflowId)}/reports`)
export const getReport = (kind, cflowId, pack, round) => get(`${cert(cflowId)}/reports/${enc(kind)}`, { pack, round })
export async function downloadSignoff(cflowId) {
  const r = await api.get(`/cert-console${cert(cflowId)}/signoff.docx`, { responseType: 'blob' })
  const name = /filename="([^"]+)"/.exec(r.headers['content-disposition'] || '')?.[1] || 'signoff.docx'
  const a = document.createElement('a')
  a.href = URL.createObjectURL(r.data)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}
/** Sign-off = approve for production (admin). The partner was sent the sign-off when the attempt certified. */
export function sendSignoff(cflowId) {
  const [crId, partnerId] = String(cflowId).split(':')
  return api.post(`/changes/${enc(crId)}/partners/${enc(partnerId)}/approve-for-production`, { reason: 'Signed off in the certification console' })
    .then(() => ({ ok: true }))
}
// The setup approval (cert_config_submission) is applied automatically in live: no config to decide.
export const getConversation = () => Promise.resolve({ items: [], config: null })
export const resolveBlock = (cflowId, _by, reason) => post(`${cert(cflowId)}/unblock`, { reason })
// Test-case library: the published cert workbooks of your changes.
export const listTestCases = (f = {}) => get('/testcases', f)
export const getTestCase = (name) => get(`/testcases/${enc(name)}`)
export const listGroupOptions = () => get('/testcases/groups')

/** Resend one logged A2A message (admin only on the backend). */
export const resendA2ALog = (_cflowId, id) => api.post(`/admin/a2a-logs/${enc(id)}/resend`).then(() => ({ ok: true }))
