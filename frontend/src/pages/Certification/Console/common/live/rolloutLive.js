// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live implementation of the ../rolloutApi functions that existing endpoints can serve today.
 * Same names, arguments and return shapes as ../mock/rolloutApi.js.
 *
 * The rollout index, header and Partners tab are composed in the browser from three existing
 * reads (/changes, /negotiate/status, /changes/{id}/partners). That is an interim measure: it
 * costs two requests per change, and the fields those reads cannot answer (feedback-window
 * deadline, round number, partners behind on version, unanswered questions) come back as
 * neutral values rather than guesses. A console read endpoint replaces it later.
 */
import api from './http'
import { STAGE, PRE_CERT } from '../mock/rolloutApi'

const enc = encodeURIComponent
const get = (url, params) => api.get(url, { params }).then(r => r.data)
const post = (url, body, params) => api.post(url, body, { params }).then(r => r.data)

const pageOf = (rows, page = 1, pageSize = 20) => {
  const p = Math.max(1, Number(page) || 1)
  const size = Math.min(100, Number(pageSize) || 20)
  return { items: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, pageSize: size }
}
const norm = (s) => String(s || '').toLowerCase()

// ── Index, header, Partners tab ─────────────────────────────────────────────
async function changeFacts(change) {
  const id = change.id
  const [st, assigned] = await Promise.all([
    get(`/changes/${enc(id)}/negotiate/status`),
    get(`/changes/${enc(id)}/partners`),
  ])
  const live = assigned.filter(p => p.status !== 'withdrawn')
  const pre = live.filter(p => PRE_CERT.includes(p.status))
  const shipped = live.some(p => p.status !== 'assigned')
  const stage = st.frozen || st.is_finalized ? 'frozen' : st.open_rounds > 0 ? 'round_open' : shipped ? 'round_closed' : 'not_shipped'
  const blocked = pre.filter(p => p.blocked).length
  // An estimate: clusters group counter-proposals, but a partner's chat question gets a cluster
  // too, so this can over-count. getRollout replaces it with the exact counts.
  const requests = st.pending_clusters || st.open_counter_proposals || 0
  return {
    summary: withCounts({
      crId: id, title: change.title || 'Untitled change', releasedAt: change.updated_at || change.created_at,
      version: st.negotiation_version || 1, stage, stageLabel: STAGE[stage].label,
      hoursLeft: null, evalPassed: null,
      partners: live.length, inRollout: pre.length, inCertification: live.length - pre.length,
      blocked, round: null, maxRounds: null, behind: 0, pending: 0, lastShipAt: null,
    }, requests, 0),
    assigned: live,
  }
}

function withCounts(s, requests, questions) {
  const live = s.stage !== 'frozen'
  const need = s.blocked ? { kind: 'blocked', text: `${s.blocked} blocked` }
    : s.stage === 'round_closed' ? { kind: 'ship', text: 'Send next version or continue' }
    : requests && live ? { kind: 'decide', text: `Decide ${requests} request${requests === 1 ? '' : 's'}` }
    : questions && live ? { kind: 'questions', text: `Answer ${questions} partner message${questions === 1 ? '' : 's'}` }
    : s.stage === 'not_shipped' && s.partners ? { kind: 'send', text: 'Send the kit' }
    : null
  return { ...s, requests, questions, need, needsYou: !!need }
}

const getChange = (crId) => get(`/changes/${enc(crId)}`)

export async function listRollouts({ q = '', stage = '', needs = '', page, pageSize = 20 } = {}) {
  const res = await get('/changes', { limit: 200 })
  const n = norm(q).trim()
  const changes = (res.items || []).filter(c => !n || norm(c.title).includes(n))
  let rows = (await Promise.all(changes.map(c => changeFacts(c).then(f => f.summary)))).filter(s => s.partners > 0 || s.stage !== 'not_shipped')
  if (stage) rows = rows.filter(s => s.stage === stage)
  if (needs) rows = rows.filter(s => s.need?.kind === needs || (needs === 'requests' && s.need?.kind === 'decide'))
  const needRank = { blocked: 0, ship: 1, decide: 2, questions: 3, send: 4 }
  const rank = { not_shipped: 0, round_closed: 1, round_open: 2, frozen: 3 }
  const nr = (s) => (s.need ? needRank[s.need.kind] : 9)
  rows.sort((a, b) => nr(a) - nr(b) || rank[a.stage] - rank[b.stage] || a.title.localeCompare(b.title))
  return pageOf(rows, page, pageSize)
}

export async function getRollout(crId) {
  const [{ summary }, reqs] = await Promise.all([changeFacts(await getChange(crId)), listRequests(crId)])
  const count = (...kinds) => reqs.open.filter(x => kinds.includes(x.kind)).length
  return withCounts(summary, count('shared', 'single'), count('question'))
}

export async function listRolloutPartners(crId, { q = '', status = '', page, pageSize = 20 } = {}) {
  const { summary, assigned } = await changeFacts(await getChange(crId))
  const n = norm(q).trim()
  let rows = assigned.filter(p => PRE_CERT.includes(p.status)).map(p => ({
    bankId: p.partner_id, name: p.name, orgId: '', type: 'bank', status: p.status,
    onVersion: p.status === 'assigned' ? null : summary.version, responded: false,
    blocked: p.blocked ? (p.blocked_reason || 'Blocked') : null,
    requests: [], questions: [], openRequests: (p.open_counters_count || 0) + (p.open_blockers_count || 0),
    hasCert: true, behind: false,
  }))
  if (n) rows = rows.filter(x => norm(x.name).includes(n))
  if (status === 'blocked') rows = rows.filter(x => x.blocked)
  else if (status === 'requests') rows = rows.filter(x => x.openRequests)
  else if (status === 'behind') rows = []
  else if (status) rows = rows.filter(x => x.status === status)
  const sev = (x) => (x.blocked ? 4 : 0) + (x.openRequests ? 2 : 0)
  rows.sort((a, b) => sev(b) - sev(a) || PRE_CERT.indexOf(a.status) - PRE_CERT.indexOf(b.status) || a.name.localeCompare(b.name))
  return pageOf(rows, page, pageSize)
}

export async function continueRound(crId) {
  await post(`/changes/${enc(crId)}/negotiate/advance-round`)
  return getRollout(crId)
}

// ── Negotiation and Kit tabs (/api/cert-console, backend/app/api/cert_console.py) ──
const ro = (crId, path) => `/cert-console/rollouts/${enc(crId)}${path}`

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
  const key = Object.keys(TOL_UNIT).find(k => k in cfg)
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
    // A new version goes to every partner on the change (new-version-and-ship has no partner filter).
    res = await post(`/changes/${enc(crId)}/negotiate/new-version-and-ship`)
  } else {
    res = await post(`/changes/${enc(crId)}/phase-c/ship-kit`, { partner_ids: partnerIds, negotiation_version: v, include_doc_types: docTypes })
  }
  const results = res.results || []
  const failed = results.filter(x => !delivered(x))
    .map(x => ({ partnerId: x.partner_id, name: x.partner_name, orgId: '', status: 'failed', reason: failReason(x) }))
  // ship-kit leaves a missing or inactive partner out of `results` (counted only in partners_skipped).
  const got = new Set(results.map(x => x.partner_id))
  const skipped = v <= r.version ? partnerIds.filter(pid => !got.has(pid)) : []
  skipped.forEach(pid => failed.push({ partnerId: pid, name: `Partner ${pid.slice(0, 8)}`, orgId: '', status: 'failed', reason: 'Partner not active, skipped' }))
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
export async function getShipManifest(crId, version) {
  const [m, r] = await Promise.all([get(`/changes/${enc(crId)}/artifacts/ship-manifest`), getRollout(crId)])
  const v = Number(version) || r.version
  return { version: v, latest: r.version, items: (m.items || []).map(x => ({ ...x, size_bytes: x.override?.size_bytes ?? null })), whatChanged: null, evalPassed: null }
}

// The registry list is admin-only; a non-admin sees an empty directory and the request's own error.
async function directory(crId) {
  const [all, assigned] = await Promise.all([get('/admin/partners'), get(`/changes/${enc(crId)}/partners`)])
  const on = new Map(assigned.map(a => [a.partner_id, a]))
  const version = (await get(`/changes/${enc(crId)}/negotiate/status`)).negotiation_version || 1
  const rows = all.filter(p => p.status === 'active').map(p => {
    const a = on.get(p.id)
    return {
      id: p.id, name: p.name, orgId: p.cert_agent_partner_id || '', type: 'bank', status: p.status,
      assigned: !!a && a.status !== 'withdrawn', withdrawn: a?.status === 'withdrawn',
      onVersion: a && a.status !== 'assigned' && a.status !== 'withdrawn' ? version : null,
    }
  }).sort((a, b) => a.name.localeCompare(b.name))
  return { rows, version }
}
function filterDir({ rows, version }, { q = '', type = '', show = 'new', version: v, ids = [] } = {}) {
  const want = show === 'selected' ? new Set(ids) : null
  const n = norm(q).trim()
  const ver = Number(v) || version
  return rows.filter(p => (!type || p.type === type) && (!n || norm(p.name).includes(n) || norm(p.orgId).includes(n)))
    .filter(p => {
      if (want) return want.has(p.id)
      if (show === 'new') return !p.assigned && !p.withdrawn
      if (show === 'assigned') return p.assigned
      if (show === 'behind') return p.assigned && p.onVersion !== ver
      return true
    })
}

export async function searchPartners({ q = '', crId, limit = 20 } = {}) {
  if (!norm(q).trim()) return { items: [], total: 0 }
  const rows = filterDir(await directory(crId), { q, show: 'all' })
  return { items: rows.slice(0, Math.min(limit, 20)), total: rows.length }
}
export async function browsePartners(crId, opts = {}) {
  return pageOf(filterDir(await directory(crId), opts), opts.page, opts.pageSize)
}
export async function matchingPartnerIds(crId, opts = {}) {
  return filterDir(await directory(crId), opts).filter(p => !p.withdrawn).map(p => p.id)
}
export async function directoryCounts(crId, { version, q, type } = {}) {
  const d = await directory(crId)
  const base = { version, q, type }
  return Object.fromEntries(['new', 'behind', 'assigned', 'all'].map(show => [show, filterDir(d, { ...base, show }).length]))
}
export async function resolvePartnerList(crId, text) {
  const { rows } = await directory(crId)
  const tokens = String(text || '').split(/[\n,;\t]+/).map(s => s.trim()).filter(Boolean)
  const matched = []; const excluded = []
  tokens.forEach(t => {
    const p = rows.find(x => (x.orgId && norm(x.orgId) === norm(t)) || norm(x.name) === norm(t))
    if (!p) excluded.push({ id: `nf:${t}`, name: t, orgId: '', reason: 'Not found among active partners' })
    else if (p.withdrawn) excluded.push({ id: p.id, name: p.name, orgId: p.orgId, reason: 'Withdrew from this change' })
    else matched.push(p.id)
  })
  return { ids: [...new Set(matched)], excluded }
}
export async function selectionSummary(crId, ids, version) {
  const d = await directory(crId)
  const ver = Number(version) || d.version
  const byId = new Map(d.rows.map(p => [p.id, p]))
  const byType = { bank: 0, psp: 0, tpap: 0 }
  let fresh = 0; let already = 0
  ids.forEach(id => {
    const p = byId.get(id); if (!p) return
    byType[p.type]++
    if (!p.assigned) fresh++
    else if (p.onVersion === ver) already++
  })
  return { total: ids.length, fresh, resend: ids.length - fresh, already, byType }
}
export async function pickedPartners(crId, ids, { group = '', q = '', page, pageSize = 20 } = {}) {
  const { rows } = await directory(crId)
  const byId = new Map(rows.map(p => [p.id, p]))
  const n = norm(q).trim()
  const out = [...ids].reverse().map(id => byId.get(id)).filter(Boolean)
    .filter(p => !group || (group === 'new') === !p.assigned)
    .filter(p => !n || norm(p.name).includes(n) || norm(p.orgId).includes(n))
  return pageOf(out, page, pageSize)
}
