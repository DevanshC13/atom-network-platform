// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live implementation of the ../rolloutApi functions. Same names, arguments and return shapes as
 * ../mock/rolloutApi.js. Reads come from /api/cert-console (backend/app/api/cert_console.py,
 * services/cert_console_partners.py and cert_console_rollout.py); actions reuse the existing
 * change endpoints.
 */
import api from './http'

const enc = encodeURIComponent
const get = (url, params) => api.get(url, { params }).then(r => r.data)
const post = (url, body, params) => api.post(url, body, { params }).then(r => r.data)
const ro = (crId, path = '') => `/cert-console/rollouts/${enc(crId)}${path}`

// ── Index, header, Partners tab, Dashboard ──────────────────────────────────
export const listRollouts = (opts = {}) => get('/cert-console/rollouts', opts)
export const getRollout = (crId) => get(ro(crId))
export const listRolloutPartners = (crId, opts = {}) => get(ro(crId, '/partners'), opts)
export const rolloutNeeds = ({ cr } = {}) => get('/cert-console/rollouts/needs', cr ? { cr } : {})

export async function continueRound(crId) {
  await post(`/changes/${enc(crId)}/negotiate/advance-round`)
  return getRollout(crId)
}

// ── Negotiation and Kit tabs ────────────────────────────────────────────────

export const listRequests = (crId) => get(ro(crId, '/requests'))
export const getKitOverview = (crId) => get(ro(crId, '/kit'))
export const getDecisions = (crId) => get(ro(crId, '/decisions'))

export async function closeRound(crId) {
  await post(ro(crId, '/close'))
  return getRollout(crId)
}
export const removePartner = (crId, bankId) => post(ro(crId, `/partners/${enc(bankId)}/remove`))

/** verdict: accept | modify | reject | answer | resolve — the key says which endpoint (see cert_console.py). */
export async function decideRequest(crId, key, verdict, note) {
  await post(ro(crId, '/decide'), { key, verdict, note: note ?? null })
  return { ok: true }
}
export const answerQuestion = (crId, key, text) => decideRequest(crId, key, 'answer', text)

// ── Negotiation › Rules (brd_requirements) ──────────────────────────────────
// tolerance_config holds one of these keys; the UI edits a single number.
const TOL_UNIT = { date_shift_days: 'days', percent_change: '%', absolute_delta: '' }
const tolKey = new Map() // rule id → its tolerance key, so updateRule can write the same one back

function toRule(r) {
  const cfg = r.tolerance_config || {}
  // An optional rule always has a tolerance to edit; one never set starts at 0 %.
  const key = Object.keys(TOL_UNIT).find(k => k in cfg) || (r.is_mandatory ? null : 'percent_change')
  if (key) tolKey.set(r.id, key)
  return {
    id: r.id, text: r.label, mandatory: !!r.is_mandatory, why: r.ai_rationale || r.description || null,
    source: r.source === 'ai' ? 'From the BRD' : 'Added by you',
    ...(key ? { unit: TOL_UNIT[key], tol: Number(cfg[key]) || 0 } : {}),
  }
}
export async function getRules(crId) {
  const [rows, st] = await Promise.all([get(`/changes/${enc(crId)}/brd-requirements`), get(`/changes/${enc(crId)}/negotiate/status`)])
  return { rules: rows.map(toRule), editable: !(st.frozen || st.is_finalized) }
}
export async function updateRule(crId, id, patch) {
  const body = {}
  if ('mandatory' in patch) body.is_mandatory = !!patch.mandatory
  if ('tol' in patch && tolKey.has(id)) body.tolerance_config = { [tolKey.get(id)]: Math.max(0, Number(patch.tol) || 0) }
  await api.put(`/changes/${enc(crId)}/brd-requirements/${enc(id)}`, body)
  return { ok: true }
}
export async function deleteRule(crId, id) {
  await api.delete(`/changes/${enc(crId)}/brd-requirements/${enc(id)}`)
  return { ok: true }
}
export async function addRule(crId, text) {
  await post(`/changes/${enc(crId)}/brd-requirements`, { label: text.trim(), is_mandatory: true })
  return { ok: true }
}
export async function generateRules(crId) {
  const r = await post(`/changes/${enc(crId)}/brd-requirements/generate`)
  return { added: r.created?.length || 0 }
}

// ── Communicate: send the kit ───────────────────────────────────────────────
// ship-kit is synchronous, so the "job" the UI polls is complete as soon as it exists.
const JOBS = new Map()
let jobSeq = 0
// 'delivered' is the only success; 'delivery_failed' (transport / auth / server error) and
// 'pending' (no endpoint configured) mean it never arrived.
const delivered = (x) => (typeof x.delivered === 'boolean' ? x.delivered : String(x.delivery_status || '').toLowerCase() === 'delivered')
const failReason = (x) => ({ delivery_failed: 'Delivery failed', pending: 'Partner has no endpoint configured', no_channel: 'Partner has no endpoint configured' }[x.delivery_status] || x.error || x.delivery_status || 'Not delivered')

export async function startShip(crId, { partnerIds, version, docTypes }) {
  if (!partnerIds?.length || !docTypes?.length) throw new Error('Pick at least one item and one partner.')
  const r = await getRollout(crId)
  const v = Number(version) || r.version
  let res
  if (v > r.version) {
    // Creates the version and sends it to the chosen partners and items only; the rest stay on their version.
    res = await post(`/changes/${enc(crId)}/negotiate/new-version-and-ship`, { partner_ids: partnerIds, include_doc_types: docTypes })
  } else {
    res = await post(`/changes/${enc(crId)}/phase-c/ship-kit`, { partner_ids: partnerIds, negotiation_version: v, include_doc_types: docTypes })
  }
  const results = res.results || []
  const failed = results.filter(x => !delivered(x))
    .map(x => ({ partnerId: x.partner_id, name: x.partner_name, orgId: '', status: 'failed', reason: failReason(x) }))
  // ship-kit leaves a missing or inactive partner out of `results` (counted only in partners_skipped);
  // new-version-and-ship also names the ones it held back and why.
  const why = Object.fromEntries((res.skipped || []).map(x => [x.partner_id, x.reason]))
  const got = new Set(results.map(x => x.partner_id))
  const skipped = partnerIds.filter(pid => !got.has(pid))
  skipped.forEach(pid => failed.push({ partnerId: pid, name: `Partner ${pid.slice(0, 8)}`, orgId: '', status: 'failed',
    reason: why[pid] === 'in_certification' ? 'In certification — kit version is locked' : 'Partner not active, skipped' }))
  const total = results.length + skipped.length
  const id = `ship-${++jobSeq}`
  JOBS.set(id, { jobId: id, total, processed: total, done: true, version: res.negotiation_version || v, sent: results.filter(delivered).length, failed })
  return { jobId: id, total: partnerIds.length }
}

export async function getShipJob(jobId) {
  const j = JOBS.get(jobId)
  if (!j) throw new Error('Unknown send')
  return j
}

// ── Communicate: items and partners ─────────────────────────────────────────
export const getShipManifest = (crId, version) =>
  get(ro(crId, '/manifest'), version ? { version } : {})
    .then(m => ({ ...m, items: (m.items || []).map(x => ({ ...x, size_bytes: x.override?.size_bytes ?? null })) }))

// The partner directory as seen from one change. mode: page | ids | counts | picked | resolve | summary.
const dir = (crId, mode, body) => post(ro(crId, '/directory'), body, { mode })

export async function searchPartners({ q = '', crId, limit = 20 } = {}) {
  if (!String(q).trim()) return { items: [], total: 0 }
  const r = await dir(crId, 'page', { q, show: 'all', pageSize: Math.min(limit, 20) })
  return { items: r.items, total: r.total }
}
export const browsePartners = (crId, opts = {}) => dir(crId, 'page', opts)
export const matchingPartnerIds = (crId, opts = {}) => dir(crId, 'ids', opts)
export const directoryCounts = (crId, { version, q, type } = {}) => dir(crId, 'counts', { version, q, type })
export const resolvePartnerList = (crId, text) =>
  dir(crId, 'resolve', { tokens: String(text || '').split(/[\n,;\t]+/).map(t => t.trim()).filter(Boolean) })
export const selectionSummary = (crId, ids, version) => dir(crId, 'summary', { ids, version })
export const pickedPartners = (crId, ids, { group = '', q = '', page, pageSize = 20 } = {}) =>
  dir(crId, 'picked', { ids, group, q, page, pageSize })
