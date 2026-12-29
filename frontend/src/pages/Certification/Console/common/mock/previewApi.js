// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * The mock data seam for the certification console. Every list is PAGED
 * ({ items, total, page, pageSize }) and every search returns at most `limit`
 * rows, exactly like the future /api/cert-console/* endpoints, so the UI
 * cannot come to depend on having the whole dataset in the browser.
 *
 * In-memory and session-sticky: decisions made in the prototype (approve a
 * setup, accept an AI check, decide an exception) stay until reload.
 */
import {
  BANKS, BANK_BY_ID, CRS, CR_BY_ID, CERTS, CERT_BY_ID, CATALOGUE, CATALOGUE_BY_NAME, GROUP_NAMES,
  FIXTURES, CASE_PATCH, NOW, attentionKinds, materialise, crCases, legsFor, h01, daysAgo, minsAgo,
  partnerType,
} from '../previewMock'
import { FLOW_STEPS, PLAIN_STATUS, ATTENTION_KIND, plural } from '../glossary'
import { AUTHORITY } from '../terms'

const LATENCY = 220
const clone = (v) => JSON.parse(JSON.stringify(v))
const wait = (v, ms = LATENCY) => new Promise((resolve) => setTimeout(() => resolve(clone(v)), ms))
const fail = (msg, ms = LATENCY) => new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), ms))
const norm = (s) => String(s || '').toLowerCase()
const pageOf = (rows, page = 1, pageSize = 50) => {
  const p = Math.max(1, Number(page) || 1)
  const size = Math.min(100, Number(pageSize) || 50)
  return { items: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, pageSize: size }
}

export { FIXTURES, GROUP_NAMES }
export const ROLES = [
  { key: 'user', label: 'User' },
  { key: 'admin', label: 'Admin' },
]

// ── Activity log (in-memory; mutations append) ──────────────────────────────
const ACTIVITY = []
const ACTORS = { agent: 'Atom', bank: 'Bank agent', system: 'Cert switch' }
;(() => {
  const recent = CERTS.slice().sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt)).slice(0, 700)
  const tpl = [
    ['a2a', 'agent', (c) => { const k = c.rounds[c.round].passed + c.rounds[c.round].failed; return k ? `Sent test results (${plural(k, 'case')}) to the bank` : 'Sent the test plan to the bank' }],
    ['status', 'system', (c) => `Status changed to ${PLAIN_STATUS[c.status]?.label || c.status}`],
    ['engine', 'system', (c) => `Round ${c.round}: switch recorded ${2 + Math.floor(h01(c.cflowId) * 6)} transaction legs`],
    ['a2a', 'bank', () => 'Bank agent acknowledged the setup notification'],
    ['triage', 'agent', (c) => `AI check finished on ${plural(Math.max(1, c.triageOpen), 'failed case')}`],
    ['approval', 'agent', () => 'Bank setup details approved automatically (all checks passed)'],
  ]
  recent.forEach((c, i) => {
    const n = 1 + Math.floor(h01(`${c.cflowId}:n`) * 3)
    for (let k = 0; k < n; k++) {
      const [kind, actor, text] = tpl[(i + k) % tpl.length]
      ACTIVITY.push({ id: `${c.cflowId}:${k}`, at: new Date(new Date(c.lastActivityAt).getTime() - k * 3_600_000).toISOString(), kind, actor: ACTORS[actor], text: text(c), cflowId: c.cflowId, crId: c.crId, bankId: c.bankId })
    }
  })
  ACTIVITY.sort((a, b) => b.at.localeCompare(a.at))
})()
function log(cert, kind, text, actor) {
  ACTIVITY.unshift({ id: `m${ACTIVITY.length}`, at: new Date().toISOString(), kind, actor, text, cflowId: cert.cflowId, crId: cert.crId, bankId: cert.bankId })
  cert.lastActivityAt = new Date().toISOString()
}

// ── Shapes ──────────────────────────────────────────────────────────────────
function bankSummary(b) {
  const mine = CERTS.filter(c => c.bankId === b.id)
  const active = mine.filter(c => !['in_production', 'withdrawn'].includes(c.status)).length
  const attention = mine.reduce((s, c) => s + attentionKinds(c).length, 0)
  return { id: b.id, name: b.name, orgId: b.orgId, handle: b.handle, kind: b.kind, type: partnerType(b), roles: b.roles, certs: mine.length, activeCerts: active, attention }
}
const BANK_SUMMARY = new Map()
const bankSum = (b) => { if (!BANK_SUMMARY.has(b.id)) BANK_SUMMARY.set(b.id, bankSummary(b)); return BANK_SUMMARY.get(b.id) }
const touchBank = (id) => BANK_SUMMARY.delete(id)

export function laneOf(c) {
  if (c.status === 'withdrawn') return 'withdrawn'
  if (c.step < 0) return 'preparing'
  if (c.step <= 1) return 'config'
  if (c.step === 2) return 'approval'
  if (c.step <= 4) return 'provisioning'
  if (c.step === 5) return 'test_data'
  if (c.step === 6) return 'running'
  if (c.step === 7) return 'review'
  if (c.step === 8) return 'signoff'
  return 'live'
}

/** Worst-first sort key: blocked > failing > stalled > AI check pending > anything else. */
function severity(c) {
  const r = c.rounds[c.round]
  return (c.blocked ? 1000 : 0) + (r.failed > 0 ? 500 + Math.min(r.failed, 99) : 0) + (c.stalled ? 200 : 0) + (c.triageOpen ? 100 : 0) + (c.pendingRisk + c.pendingPo) * 10 + (c.configPending ? 50 : 0)
}

function certSummary(c) {
  const b = BANK_BY_ID[c.bankId]
  const cr = CR_BY_ID[c.crId]
  const flags = []
  if (c.blocked) flags.push('blocked')
  if (c.negotiating) flags.push('negotiating')
  if (c.triageOpen) flags.push('triage_pending')
  if (c.stalled) flags.push('stalled')
  return {
    cflowId: c.cflowId,
    crId: cr.id, crTitle: cr.title,
    bankId: b.id, bank: b.name, orgId: b.orgId, handle: b.handle, kind: b.kind, roles: b.roles,
    status: c.status, flags, blockedReason: c.blocked,
    step: c.step, lane: laneOf(c),
    attempt: c.attempt, round: c.round, counts: c.rounds[c.round], rounds: c.rounds,
    triageOpen: c.triageOpen, pendingPo: c.pendingPo, pendingRisk: c.pendingRisk,
    configPending: c.configPending, unread: c.unread,
    attention: attentionKinds(c).map(([kind, n]) => ({ kind, n })),
    assignedAt: c.assignedAt, stateSince: c.stateSince, lastActivityAt: c.lastActivityAt, signedOffAt: c.signedOffAt,
    severity: severity(c),
  }
}

const certMatches = (c, q) => {
  if (!q) return true
  const b = BANK_BY_ID[c.bankId]; const cr = CR_BY_ID[c.crId]
  return norm(b.name).includes(q) || norm(b.orgId).includes(q) || norm(cr.title).includes(q) || norm(c.cflowId) === q
}

// ── Search (typeahead) ──────────────────────────────────────────────────────
/** Banks by name / org id / bank code / handle. Empty q → the banks with the most open items. */
export function searchBanks({ q = '', limit = 20 } = {}) {
  const n = norm(q).trim()
  let rows
  if (!n) rows = BANKS.map(bankSum).filter(b => b.attention > 0).sort((a, b) => b.attention - a.attention)
  else {
    rows = BANKS.filter(b => norm(b.name).includes(n) || norm(b.orgId).includes(n) || norm(b.handle).includes(n))
      .map(bankSum)
      .sort((a, b) => (norm(b.name).startsWith(n) || norm(b.orgId).startsWith(n)) - (norm(a.name).startsWith(n) || norm(a.orgId).startsWith(n)) || a.name.localeCompare(b.name))
  }
  return wait({ items: rows.slice(0, Math.min(limit, 20)), total: rows.length }, 160)
}

export function searchCrs({ q = '', limit = 20 } = {}) {
  const n = norm(q).trim()
  const rows = CRS.filter(c => !n || norm(c.title).includes(n) || norm(c.id).startsWith(n)).map(crRollup)
  return wait({ items: rows.slice(0, Math.min(limit, 20)), total: rows.length }, 160)
}

/** Decode a txn id / RRN produced by the mock (live build: exact index lookup on the switch log). */
function findTxn(q) {
  const s = String(q).trim().toUpperCase()
  let m = s.match(/^TXN(\d{2})(\d{4})([12])(\d{4})/)
  if (!m) m = s.match(/^(\d{2})(\d{4})([12])(\d{4})9$/)
  if (!m) return null
  const cr = CRS[Number(m[1])]; const b = BANKS[Number(m[2])]
  if (!cr || !b) return null
  const cert = CERT_BY_ID[`CFLOW-${cr.id}-${b.id}`]
  const kase = crCases(cr)[Number(m[4])]
  if (!cert || !kase) return null
  return { cflowId: cert.cflowId, round: Number(m[3]), caseName: kase.name, pack: kase.pack, group: kase.group, bank: b.name, crTitle: cr.title }
}

/** Global "Jump to…": up to 5 of each kind, plus an exact txn-id/RRN hit. */
export function searchAll({ q = '' } = {}) {
  const n = norm(q).trim()
  if (!n) return wait({ banks: [], crs: [], certs: [], txn: null })
  const banks = BANKS.filter(b => norm(b.name).includes(n) || norm(b.orgId).includes(n) || norm(b.handle).includes(n)).slice(0, 5).map(bankSum)
  const crs = CRS.filter(c => norm(c.title).includes(n)).slice(0, 5).map(crRollup)
  const certs = CERTS.filter(c => norm(c.cflowId) === n || (n.length >= 3 && certMatches(c, n))).sort((a, b) => severity(b) - severity(a)).slice(0, 5).map(certSummary)
  return wait({ banks, crs, certs, txn: findTxn(q) }, 180)
}

// ── Certifications ──────────────────────────────────────────────────────────
const SORTS = {
  worst: (a, b) => b.severity - a.severity || a.bank.localeCompare(b.bank),
  recent: (a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt),
  bank: (a, b) => a.bank.localeCompare(b.bank) || a.crTitle.localeCompare(b.crTitle),
  progress: (a, b) => (a.counts.passed + a.counts.waived) / a.counts.total - (b.counts.passed + b.counts.waived) / b.counts.total,
  oldest: (a, b) => a.stateSince.localeCompare(b.stateSince),
  cr: (a, b) => a.crTitle.localeCompare(b.crTitle) || a.bank.localeCompare(b.bank),
  status: (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.bank.localeCompare(b.bank),
  // Rows you can move forward now come before blocked ones; then worst first.
  actionable: (a, b) => a.flags.includes('blocked') - b.flags.includes('blocked') || b.severity - a.severity || a.bank.localeCompare(b.bank),
}
const STATUS_ORDER = Object.keys(PLAIN_STATUS)

/**
 * @param {object} f  q, cr, bank, status (comma list of assignment statuses), stage (comma list of PLAIN_STATUS stages),
 *                    lane, flag, attention (kind | 'any' | 'role:<role>'), round, sort, desc (flip the sort), page, pageSize
 */
export function listCerts(f = {}) {
  const items = filterCerts(f)
  return wait(pageOf(items, f.page, f.pageSize))
}

/** Org ids of every certification matching `f` (not paged) — Explorer's "Copy list". */
export function certOrgIds(f = {}) {
  return wait([...new Set(filterCerts(f).map(c => c.orgId))], 120)
}

function filterCerts(f) {
  const q = norm(f.q).trim()
  const statuses = f.status ? String(f.status).split(',') : null
  const stages = f.stage ? String(f.stage).split(',') : null
  let rows = CERTS.filter(c =>
    (!f.cr || c.crId === f.cr) && (!f.bank || c.bankId === f.bank) && certMatches(c, q) &&
    (!statuses || statuses.includes(c.status)) && (!stages || stages.includes(PLAIN_STATUS[c.status]?.stage)) &&
    (!f.lane || laneOf(c) === f.lane) && (!f.round || Number(c.round) === Number(f.round)))
  if (f.exceptionsOnly) rows = rows.filter(c => c.blocked || c.stalled || c.rounds[c.round].failed > 0 || c.triageOpen || c.configPending)
  if (f.flag) rows = rows.filter(c => (f.flag === 'blocked' && c.blocked) || (f.flag === 'stalled' && c.stalled) || (f.flag === 'triage_pending' && c.triageOpen) || (f.flag === 'negotiating' && c.negotiating) || (f.flag === 'failing' && c.rounds[c.round].failed > 0))
  if (f.attention) {
    const kinds = f.attention === 'any' ? null : f.attention.startsWith('role:') ? kindsForRole(f.attention.slice(5)) : [f.attention]
    rows = rows.filter(c => attentionKinds(c).some(([k]) => !kinds || kinds.includes(k)))
  }
  const items = rows.map(certSummary).sort(SORTS[f.sort] || SORTS.recent)
  return f.desc ? items.reverse() : items
}

// ── Explorer: every bank, including the ones on no change ───────────────────
const BANK_SORTS = {
  name: (a, b) => a.name.localeCompare(b.name),
  changes: (a, b) => b.certs - a.certs || a.name.localeCompare(b.name),
  attention: (a, b) => (b.attention + b.blocked) - (a.attention + a.blocked) || (b.lastActivityAt || '').localeCompare(a.lastActivityAt || '') || a.name.localeCompare(b.name),
  recent: (a, b) => (b.lastActivityAt || '').localeCompare(a.lastActivityAt || '') || a.name.localeCompare(b.name),
}

/**
 * @param f  q (name / org id / handle), type ('bank' | 'psp'), on ('yes' | 'no' — on any change), cr (on this change),
 *           notCr (not on this change), needs (has open items), blocked, sort (name|changes|attention|recent), desc, page, pageSize
 */
function filterBanks(f = {}) {
  const n = norm(f.q).trim()
  const byBank = new Map()
  CERTS.forEach(c => { if (!byBank.has(c.bankId)) byBank.set(c.bankId, []); byBank.get(c.bankId).push(c) })
  let rows = BANKS.filter(b => !n || norm(b.name).includes(n) || norm(b.orgId).includes(n) || norm(b.handle).includes(n)).map(b => {
    const mine = byBank.get(b.id) || []
    return {
      ...bankSum(b),
      blocked: mine.filter(c => c.blocked).length,
      lastActivityAt: mine.reduce((m, c) => (c.lastActivityAt > m ? c.lastActivityAt : m), '') || null,
      crIds: mine.map(c => c.crId),
    }
  })
  if (f.type) rows = rows.filter(b => b.type === f.type)
  if (f.on === 'yes') rows = rows.filter(b => b.certs > 0)
  if (f.on === 'no') rows = rows.filter(b => b.certs === 0)
  if (f.cr) rows = rows.filter(b => b.crIds.includes(f.cr))
  if (f.notCr) rows = rows.filter(b => !b.crIds.includes(f.notCr))
  if (f.needs) rows = rows.filter(b => b.attention > 0)
  if (f.blocked) rows = rows.filter(b => b.blocked > 0)
  rows.sort(BANK_SORTS[f.sort] || BANK_SORTS.name)
  if (f.desc) rows.reverse()
  rows.forEach(r => { delete r.crIds })
  return rows
}

export function listBanks(f = {}) {
  return wait(pageOf(filterBanks(f), f.page, f.pageSize), 160)
}
/** Org ids of every bank matching `f` (not paged) — Explorer's "Copy list". */
export function bankOrgIds(f = {}) {
  return wait(filterBanks(f).map(b => b.orgId), 120)
}
/** One bank by org id (Explorer's drill-in header). */
export function getBank(orgId) {
  const b = BANKS.find(x => norm(x.orgId) === norm(orgId))
  if (!b) return fail(`No bank with org id ${orgId}`)
  const mine = CERTS.filter(c => c.bankId === b.id)
  return wait({ ...bankSum(b), blocked: mine.filter(c => c.blocked).length }, 120)
}

function flowFor(c) {
  const base = new Date(c.assignedAt).getTime()
  return FLOW_STEPS.map((s, i) => {
    const state = c.step < 0 ? 'todo' : i < c.step ? 'done' : i === c.step ? (c.status === 'withdrawn' ? 'stopped' : 'current') : 'todo'
    const at = state === 'done' ? new Date(base + (i + 1) * 9 * 3_600_000).toISOString() : null
    const actor = s.key === 'config_approved' ? (h01(c.cflowId + 'hitl') < 0.3 ? 'A. Rao (Authority)' : 'Atom (auto)') : ['config_submitted', 'test_data'].includes(s.key) ? 'Bank agent' : 'Atom'
    return { ...s, state, at, actor: state === 'done' ? actor : null }
  })
}

const HISTORY_ORDER = ['assigned', 'received', 'accepted', 'applied', 'tested', 'ready_for_certification', 'certifying', 'certified', 'ready_for_production', 'in_production']
const HISTORY = new Map()
// Seeded once per cert, then only appended to — re-deriving from stateSince made finished steps' dates move on every action.
function historyFor(c) {
  if (!HISTORY.has(c.cflowId)) HISTORY.set(c.cflowId, seedHistory(c))
  return HISTORY.get(c.cflowId)
}
function appendHistory(c, status, actor) {
  const rows = historyFor(c)
  const at = HISTORY_ORDER.indexOf(status)
  const keep = rows.filter(h => { const i = HISTORY_ORDER.indexOf(h.status); return i >= 0 && i < at })
  HISTORY.set(c.cflowId, [...keep, { status, label: PLAIN_STATUS[status].label, at: new Date().toISOString(), actor }])
}
function seedHistory(c) {
  const order = ['assigned', 'received', 'accepted', 'applied', 'tested', 'ready_for_certification', 'certifying', 'certified', 'ready_for_production', 'in_production']
  const upto = c.status === 'withdrawn' ? 5 : order.indexOf(c.status)
  const t0 = new Date(c.assignedAt).getTime()
  const span = Math.max(1, new Date(c.stateSince).getTime() - t0)
  const rows = order.slice(0, upto + 1).map((s, i) => ({ status: s, label: PLAIN_STATUS[s].label, at: new Date(t0 + (span * i) / Math.max(1, upto)).toISOString(), actor: i < 5 ? 'Bank agent' : i === 7 ? 'Atom' : i >= 8 ? 'N. Ops (Authority)' : 'Atom' }))
  if (c.status === 'withdrawn') rows.push({ status: 'withdrawn', label: 'Withdrawn', at: c.stateSince, actor: 'N. Ops (Authority)' })
  return rows
}

function runsFor(c) {
  const out = []
  for (let n = 1; n <= c.attempt; n++) {
    const latest = n === c.attempt
    const r = c.rounds[c.round]
    const started = new Date(new Date(c.lastActivityAt).getTime() - (c.attempt - n + 1) * 2 * 86_400_000).toISOString()
    out.push({
      runNumber: n, round: latest ? c.round : 1, startedAt: started,
      completedAt: latest && c.status === 'certifying' ? null : new Date(new Date(started).getTime() + 5_400_000).toISOString(),
      status: latest && c.status === 'certifying' ? 'running' : 'completed',
      total: r.total, passed: latest ? r.passed : Math.round(r.total * 0.7), failed: latest ? r.failed : Math.round(r.total * 0.12), waived: latest ? r.waived : 0,
    })
  }
  return out.reverse()
}

const CONFIG_FIELDS = (b) => [
  { key: 'bank_server_ip', label: 'Bank server IP', value: `10.${b.idx % 250}.12.${(b.idx * 7) % 250}` },
  { key: 'bank_server_port', label: 'Bank server port', value: '8443' },
  { key: 'handler', label: 'Handle', value: b.handle },
  { key: 'psp_org_id', label: 'Provider org id', value: b.orgId },
  { key: 'mpin_length', label: 'PIN length', value: '6' },
  { key: 'hsm_key_alias', label: 'HSM key alias', value: `${b.bankCode.toLowerCase()}-upi-sign-2026` },
  { key: 'product_type', label: 'Product', value: 'Instant transfers' },
]
const CONFIG = new Map()
function configFor(c) {
  if (!CONFIG.has(c.cflowId)) {
    if (c.step < 1) return null
    const b = BANK_BY_ID[c.bankId]
    CONFIG.set(c.cflowId, {
      status: c.step === 1 ? (c.configError ? 'invalid' : 'received') : c.step === 2 ? 'pending' : 'approved',
      submittedAt: new Date(new Date(c.assignedAt).getTime() + 18 * 3_600_000).toISOString(),
      fields: CONFIG_FIELDS(b),
      issues: c.configError ? ['bank_server_port missing in submission', 'hsm_key_alias does not match the uploaded certificate'] : c.cflowId === FIXTURES.cedar ? ['bank_server_ip is in a range not seen before for this bank — please confirm'] : [],
      overrides: {},
      decidedBy: c.step > 2 ? (h01(c.cflowId + 'hitl') < 0.3 ? 'A. Rao (Authority)' : 'Atom (auto)') : null,
      decidedAt: c.step > 2 ? new Date(new Date(c.assignedAt).getTime() + 20 * 3_600_000).toISOString() : null,
      reason: null,
    })
  }
  return CONFIG.get(c.cflowId)
}

export function getCert(cflowId) {
  const c = CERT_BY_ID[cflowId]
  if (!c) return fail('Certification not found')
  const cr = CR_BY_ID[c.crId]
  const rows = materialise(c, c.round)
  const packs = cr.packs.map(p => {
    const mine = rows.filter(r => r.pack === p.name)
    return { name: p.name, total: p.total, groups: p.groups.map(g => g.group), passed: mine.filter(r => r.status === 'passed').length, failed: mine.filter(r => r.status === 'failed').length, waived: mine.filter(r => r.status === 'waived').length }
  })
  return wait({
    ...certSummary(c),
    bankName: BANK_BY_ID[c.bankId].name,
    cr: { id: cr.id, title: cr.title, releasedAt: cr.releasedAt },
    packs,
    flow: flowFor(c),
    history: historyFor(c),
    runs: runsFor(c),
    config: configFor(c),
    testDbRef: c.step >= 3 ? { cName: 'Cert1', pspSubsetId: 2 + BANK_BY_ID[c.bankId].idx, packs: cr.packs.map(p => p.name) } : null,
    nextStep: nextStepText(c),
  })
}

function nextStepText(c) {
  if (c.blocked) return 'Nothing runs while it is blocked. Resolve the blocker in the conversation with the bank, or mark it resolved.'
  if (c.configPending) return 'Once the bank’s setup is approved, Atom sets up the test environment.'
  switch (laneOf(c)) {
    case 'preparing': return 'The bank is still building the change. Certification starts once they declare ready.'
    case 'config': return 'Atom has asked the bank for its setup details.'
    case 'provisioning': return 'Atom is setting up the test environment on the cert switch.'
    case 'test_data': return 'Waiting for the bank to send test data. Cases start automatically when it arrives.'
    case 'running': return `Atom is running Round ${c.round}.`
    case 'review': return 'All cases ran. Failed cases are with the AI check and the bank.'
    case 'signoff': return 'Every case passed or is an accepted exception. Ready to send sign-off.'
    case 'live': return c.status === 'in_production' ? 'Live in production.' : 'Signed off. Waiting for ops to mark it live.'
    default: return 'Withdrawn from this change.'
  }
}

// ── Test packs → groups → cases ─────────────────────────────────────────────
export function listGroups(cflowId, { pack, round } = {}) {
  const c = CERT_BY_ID[cflowId]
  const rows = materialise(c, round || c.round).filter(r => !pack || r.pack === pack)
  const by = {}
  rows.forEach(r => {
    const g = by[r.group] ||= { group: r.group, pack: r.pack, total: 0, passed: 0, failed: 0, waived: 0, pending: 0, running: 0, aiOpen: 0, lastRunAt: null }
    g.total++; g[r.status]++
    if (r.status === 'failed' && r.triage?.state === 'pending') g.aiOpen++
    if (r.ranAt && (!g.lastRunAt || r.ranAt > g.lastRunAt)) g.lastRunAt = r.ranAt
  })
  return wait(Object.values(by))
}

/** @param f pack, group, round, status ('failed'|'passed'|'waived'|'pending'|'attention'), q (case id / txn id), page, pageSize (≤100) */
export function listCases(cflowId, f = {}) {
  const c = CERT_BY_ID[cflowId]
  const q = norm(f.q).trim()
  let rows = materialise(c, f.round || c.round).filter(r => (!f.pack || r.pack === f.pack) && (!f.group || r.group === f.group))
  if (f.status === 'attention') rows = rows.filter(r => r.status === 'failed' && (r.triage?.state === 'pending' || r.waiver?.status?.startsWith('pending')))
  else if (f.status) rows = rows.filter(r => r.status === f.status || (f.status === 'pending' && r.status === 'running'))
  if (q) rows = rows.filter(r => norm(r.name).includes(q) || norm(r.txnId) === q || norm(r.rrn) === q)
  const order = { failed: 0, running: 1, pending: 2, waived: 3, passed: 4 }
  rows = rows.slice().sort((a, b) => order[a.status] - order[b.status] || a.i - b.i)
  return wait(pageOf(rows, f.page, f.pageSize || 100))
}

/** The Txn-over-A2A wrapper trail for one switch transaction (4 signed envelopes). */
function hopsFor(row, b) {
  if (!row.txnId) return []
  const t0 = row.ranAt ? new Date(row.ranAt).getTime() : NOW
  return [
    { seq: 1, label: 'Request', taskType: 'txn_request', direction: 'outbound', from: 'Cert switch', to: `${b.name} Ingress (A2A)` },
    { seq: 2, label: 'Ack', taskType: 'txn_ack', direction: 'inbound', from: `${b.name} Ingress (A2A)`, to: 'Cert switch' },
    { seq: 3, label: 'Response', taskType: 'txn_request', direction: 'inbound', from: `${b.name} Egress (A2A)`, to: 'Cert switch' },
    { seq: 4, label: 'Ack', taskType: 'txn_ack', direction: 'outbound', from: 'Cert switch', to: `${b.name} Egress (A2A)` },
  ].map((h, i) => ({ ...h, at: new Date(t0 + i * 180).toISOString(), signed: true, delivered: true, bytes: 1400 + Math.floor(h01(`${row.txnId}b${i}`) * 2600), latencyMs: 40 + Math.floor(h01(`${row.txnId}${i}`) * 260), correlationId: row.txnId }))
}

/** Switch ⇄ simulator transactions of one certification, newest first. @param f round, q (case / txn id / RRN), status, page, pageSize */
export function listTxns(cflowId, f = {}) {
  const c = CERT_BY_ID[cflowId]
  const q = norm(f.q).trim()
  let rows = materialise(c, f.round || c.round).filter(r => r.txnId)
  if (q) rows = rows.filter(r => norm(r.name).includes(q) || norm(r.txnId) === q || norm(r.rrn) === q)
  if (f.status) rows = rows.filter(r => r.status === f.status)
  rows = rows.slice().sort((a, b) => b.ranAt.localeCompare(a.ranAt))
  return wait(pageOf(rows.map(r => ({ name: r.name, pack: r.pack, group: r.group, apiName: r.apiName, txnId: r.txnId, rrn: r.rrn, ranAt: r.ranAt, status: r.status, expectedRc: r.expectedRc, actualRc: r.actualRc })), f.page, f.pageSize || 25))
}

/** Txn-over-A2A hop trails of one certification, newest first. @param f round, q, page, pageSize */
export function listHops(cflowId, f = {}) {
  const c = CERT_BY_ID[cflowId]
  const b = BANK_BY_ID[c.bankId]
  const q = norm(f.q).trim()
  let rows = materialise(c, f.round || c.round).filter(r => r.txnId && (!q || norm(r.name).includes(q) || norm(r.txnId) === q))
  rows = rows.slice().sort((a, b2) => b2.ranAt.localeCompare(a.ranAt))
  const pg = pageOf(rows, f.page, f.pageSize || 20)
  return wait({ ...pg, items: pg.items.map(r => ({ name: r.name, txnId: r.txnId, ranAt: r.ranAt, apiName: r.apiName, hops: hopsFor(r, b) })) })
}

// ── A2A audit log for one certification (mirrors /admin/a2a-logs rows) ──────
const SEED_STEP = new Map(CERTS.map(c => [c.cflowId, c.step])) // where each cert stood when the mock was seeded
const A2A_LOG = new Map()
function a2aLogFor(c) {
  const b = BANK_BY_ID[c.bankId]
  const live = (LIVE_A2A.get(c.cflowId) || []).map((m, i) => ({
    id: `a2a-${c.cflowId.slice(-8)}-live-${i + 1}`, direction: m.direction, task_type: m.taskType, created_at: m.at, status: 'completed', error_code: null, attempts: 1,
    latency_ms: m.latencyMs, protocol_ver: '0.3', caller_ip: null, jwt_sub: m.direction === 'inbound' ? `partner:${b.orgId}` : 'authority:cert-agent', task_state: 'completed',
    task_id_a2a: `task-live-${c.cflowId.slice(-6)}-${i + 1}`, client_cert_fingerprint: null, change_request_id: c.crId, partner_name: b.name, summary: m.summary, payload: m.payload,
  })).reverse()
  return [...live, ...seededA2aLog(c)]
}
function seededA2aLog(c) {
  if (A2A_LOG.has(c.cflowId)) return A2A_LOG.get(c.cflowId)
  const b = BANK_BY_ID[c.bankId]
  const t0 = new Date(c.assignedAt).getTime()
  const ip = `10.${b.idx % 250}.12.${(b.idx * 7) % 250}`
  const fp = (h01(b.id + 'fp') * 1e16).toString(16).padStart(14, '0').slice(0, 14)
  const rows = []
  const push = (taskType, direction, at, seed, summary = null, payload = null) => {
    const failed = h01(`${c.cflowId}${seed}fail`) < 0.03
    rows.push({
      id: `a2a-${c.cflowId.slice(-8)}-${rows.length + 1}`,
      direction, task_type: taskType, created_at: at,
      status: failed ? 'failed' : direction === 'outbound' ? 'delivered' : 'completed',
      error_code: failed ? (direction === 'outbound' ? 'DELIVERY_TIMEOUT' : 'SIGNATURE_MISMATCH') : null,
      attempts: failed ? 3 : 1,
      latency_ms: 40 + Math.floor(h01(`${c.cflowId}${seed}`) * 400),
      protocol_ver: '0.3',
      caller_ip: direction === 'inbound' ? ip : null,
      jwt_sub: direction === 'inbound' ? `partner:${b.orgId}` : 'authority:cert-agent',
      task_state: failed ? 'failed' : 'completed',
      task_id_a2a: `task-${(h01(`${c.cflowId}${seed}t`) * 1e16).toString(16).slice(0, 12)}`,
      client_cert_fingerprint: direction === 'inbound' ? fp : null,
      change_request_id: c.crId, partner_name: b.name, summary, payload,
    })
  }
  const seeded = SEED_STEP.get(c.cflowId) ?? c.step
  TASK.forEach(([taskType, direction, atStep, summary], i) => {
    if (seeded < 0 || seeded < atStep || (atStep === 9 && seeded < 9)) return
    push(taskType, direction, new Date(t0 + (i + 1) * 8 * 3_600_000).toISOString(), taskType, summary, { task_type: taskType, cflow_id: c.cflowId, attempt: c.attempt || 1 })
  })
  materialise(c, c.round).filter(r => r.txnId).slice(0, 60).forEach(r => hopsFor(r, b).forEach(h => push(h.taskType, h.direction, h.at, `${r.txnId}${h.seq}`,
    `${r.name} · ${h.label} · ${r.apiName}`, { case_id: r.name, txn_id: r.txnId, rrn: r.rrn, hop: h.seq, api: r.apiName })))
  rows.sort((x, y) => y.created_at.localeCompare(x.created_at))
  A2A_LOG.set(c.cflowId, rows)
  return rows
}
const TXN_TASKS = new Set(['txn_request', 'txn_ack'])
/** @param f kind ('control'|'txn'), direction, taskType, failedOnly, round (scopes the transaction envelopes), page, pageSize */
export function listA2ALogs(cflowId, f = {}) {
  const c = CERT_BY_ID[cflowId]
  // The seeded envelopes are the current round's transactions; control messages are cert-wide.
  const every = a2aLogFor(c).filter(r => !f.round || Number(f.round) === Number(c.round) || !TXN_TASKS.has(r.task_type))
  const counts = { all: every.length, txn: every.filter(r => TXN_TASKS.has(r.task_type)).length }
  counts.control = counts.all - counts.txn
  const all = !f.kind ? every : every.filter(r => TXN_TASKS.has(r.task_type) === (f.kind === 'txn'))
  const rows = all.filter(r => (!f.direction || r.direction === f.direction) && (!f.taskType || r.task_type === f.taskType) && (!f.failedOnly || r.error_code))
  const stats = { total: all.length, inbound: all.filter(r => r.direction === 'inbound').length, outbound: all.filter(r => r.direction === 'outbound').length, failed: all.filter(r => r.error_code).length }
  return wait({ ...pageOf(rows, f.page, f.pageSize || 25), stats, counts, taskTypes: [...new Set(all.map(r => r.task_type))].sort() })
}
export function resendA2ALog(cflowId, id, role) {
  if (role !== 'admin') return fail('Only an admin can resend')
  const c = CERT_BY_ID[cflowId]
  const r = a2aLogFor(c).find(x => x.id === id)
  if (!r) return fail('Log row not found')
  Object.assign(r, { status: 'completed', task_state: 'completed', error_code: null, attempts: r.attempts + 1 })
  log(c, 'a2a', `Admin resent ${r.task_type}`, 'Admin')
  return wait({ ok: true })
}

export function getCaseEvidence(cflowId, caseName, round) {
  const c = CERT_BY_ID[cflowId]
  const r = round || c.round
  const row = materialise(c, r).find(x => x.name === caseName)
  if (!row) return fail('Case not in this certification')
  const b = BANK_BY_ID[c.bankId]
  const ran = !!row.txnId
  const t0 = row.ranAt ? new Date(row.ranAt).getTime() : NOW
  const hops = hopsFor(row, b)
  return wait({
    cflowId, round: r, bank: b.name, orgId: b.orgId, crTitle: CR_BY_ID[c.crId].title,
    row,
    about: CATALOGUE_BY_NAME[caseName],
    txn: ran ? { txnId: row.txnId, rrn: row.rrn, reqTime: row.ranAt, resTime: new Date(t0 + 900).toISOString(), legs: legsFor(row, b) } : null,
    hops,
  })
}

// ── Decisions ───────────────────────────────────────────────────────────────
const patchCase = (c, round, name, patch) => {
  const k = `${c.cflowId}|${round}|${name}`
  CASE_PATCH.set(k, { ...(CASE_PATCH.get(k) || {}), ...patch })
}
const findRow = (c, round, name) => materialise(c, round).find(r => r.name === name)

/** decision: 'accept' | 'override' (with verdict + reason) */
export function decideTriage(cflowId, caseName, round, { decision, verdict, reason, by = 'You' }) {
  const c = CERT_BY_ID[cflowId]
  const row = findRow(c, round, caseName)
  if (!row?.triage) return fail('No AI check on this case')
  if (decision === 'override' && !reason?.trim()) return fail('Give a reason for overriding the AI')
  if (decision === 'override' && verdict === row.triage.verdict) return fail('Pick a cause different from the AI’s')
  const wasPending = row.triage.state === 'pending'
  patchCase(c, round, caseName, { triage: { ...row.triage, state: decision === 'override' ? 'overridden' : 'accepted', verdict: verdict || row.triage.verdict, decidedBy: by, reason: reason || null } })
  if (wasPending && Number(round) === Number(c.round)) c.triageOpen = Math.max(0, c.triageOpen - 1)
  // Internal and advisory: logged for the team, never sent to the bank (same as live).
  log(c, 'triage', `${by} ${decision === 'override' ? 'overrode' : 'accepted'} the AI check on ${caseName}`, by)
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Confirm every pending AI check at or above a confidence threshold. `preview` only counts them. */
export function decideTriageBulk(cflowId, round, { minConfidence = 0.9, by = 'You', preview = false } = {}) {
  const c = CERT_BY_ID[cflowId]
  const rows = materialise(c, round).filter(r => r.status === 'failed' && r.triage?.state === 'pending' && r.triage.confidence >= minConfidence)
  if (preview) return wait({ n: rows.length, cases: rows.map(r => r.name) }, 80)
  rows.forEach(r => patchCase(c, round, r.name, { triage: { ...r.triage, state: 'accepted', decidedBy: by, reason: null } }))
  if (Number(round) === Number(c.round)) c.triageOpen = Math.max(0, c.triageOpen - rows.length)
  if (rows.length) log(c, 'triage', `${by} confirmed ${plural(rows.length, 'AI check')} at ${Math.round(minConfidence * 100)}% confidence or more`, by)
  touchBank(c.bankId)
  return wait({ ok: true, n: rows.length })
}

export function requestWaiver(cflowId, caseName, round, reason, by = 'You') {
  const c = CERT_BY_ID[cflowId]
  if (!reason?.trim()) return fail('A reason is required')
  const row = findRow(c, round, caseName)
  if (row.status !== 'failed') return fail('Only failed cases can become accepted exceptions')
  patchCase(c, round, caseName, { waiver: { status: 'pending_po', reason, requestedAt: new Date().toISOString(), requestedBy: by, po: null, risk: null } })
  if (Number(round) === Number(c.round)) c.pendingPo++
  log(c, 'waiver', `${by} asked for ${caseName} to be an accepted exception`, by)
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Two stages (Product Owner, then Risk) remain the platform's workflow; with only User and Admin roles, either may decide either stage. */
export function decideWaiver(cflowId, caseName, round, { decision, role, reason, by = 'You' }) {
  const c = CERT_BY_ID[cflowId]
  const row = findRow(c, round, caseName)
  const w = row?.waiver
  if (!w || !w.status.startsWith('pending')) return fail('Nothing to decide on this case')
  const stage = w.status === 'pending_po' ? 'po' : 'risk'
  if (!ROLES.some(r => r.key === role)) return fail('Sign in to decide this step')
  if (decision === 'reject' && !reason?.trim()) return fail('Give a reason for rejecting')
  const now = new Date().toISOString()
  const cur = Number(round) === Number(c.round)
  const dec = (k) => { c[k] = Math.max(0, c[k] - 1) }   // a re-run resets these counters; never below 0
  if (decision === 'reject') {
    patchCase(c, round, caseName, { waiver: { ...w, status: 'rejected', [stage]: { by, at: now, reason } } })
    if (cur) dec(stage === 'po' ? 'pendingPo' : 'pendingRisk')
  } else if (stage === 'po') {
    patchCase(c, round, caseName, { waiver: { ...w, status: 'pending_risk', po: { by, at: now, ...(reason ? { reason } : null) } } })
    if (cur) { dec('pendingPo'); c.pendingRisk++ }
  } else {
    // Only a failed case becomes an accepted exception; one not (re)run yet keeps its outcome and its counts.
    const failed = row.status === 'failed'
    patchCase(c, round, caseName, { ...(failed ? { status: 'waived' } : null), waiver: { ...w, status: 'approved', risk: { by, at: now, ...(reason ? { reason } : null) } } })
    if (failed) {
      const counts = c.rounds[round]
      counts.failed = Math.max(0, counts.failed - 1); counts.waived++
      if (cur && row.triage?.state === 'pending') dec('triageOpen')
    }
    if (cur) { dec('pendingRisk'); readyIfCleared(c) }
  }
  log(c, 'waiver', `${by} (${stage === 'po' ? 'Product Owner' : 'Risk'}) ${decision === 'reject' ? 'rejected' : 'approved'} the exception on ${caseName}`, by)
  if (decision === 'reject' || stage === 'risk') {
    sendA2A(c, 'cert_waiver_decision', decision === 'reject' ? `${caseName}: accepted exception not granted (${stage === 'po' ? 'Product Owner' : 'Risk'}) — ${reason}. The case still has to pass.` : `${caseName}: accepted exception granted — it no longer counts against the certification.`, { round: Number(round), case_id: caseName, decision: decision === 'reject' ? 'rejected' : 'approved', stage })
  }
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Round 2 fully run with nothing failed (every case passed or an accepted exception) → ready for sign-off. */
function readyIfCleared(c) {
  const k = c.rounds[c.round]
  if (c.status !== 'certifying' || Number(c.round) !== 2 || k.failed || k.running || k.passed + k.waived < k.total) return
  appendHistory(c, 'certified', 'Atom')
  Object.assign(c, { status: 'certified', step: 8, stateSince: new Date().toISOString(), stalled: false })
  log(c, 'status', 'Every case passed or is an accepted exception — ready for sign-off', 'Atom')
}

/** decision: 'approve' | 'reject'; overrides: {fieldKey: value} applied on top of the bank's submission. */
export function decideConfig(cflowId, { decision, overrides = {}, reason, by = 'You' }) {
  const c = CERT_BY_ID[cflowId]
  const cfg = configFor(c)
  if (!cfg || cfg.status !== 'pending') return fail('No setup waiting for approval')
  if (decision === 'reject' && !reason?.trim()) return fail('Give the bank a reason')
  Object.assign(cfg, { status: decision === 'approve' ? 'approved' : 'rejected', overrides, decidedBy: by, decidedAt: new Date().toISOString(), reason: reason || null })
  c.configPending = false
  c.step = decision === 'approve' ? 3 : 1
  c.stalled = false
  sendA2A(c, decision === 'approve' ? 'cert_setup_notification' : 'cert_config_request', decision === 'approve'
    ? `Setup approved by ${by}${Object.keys(overrides).length ? ` with ${plural(Object.keys(overrides).length, 'correction')}` : ''}. The test environment is being prepared.`
    : `Setup sent back by ${by}: ${reason}. Please submit it again.`, decision === 'approve' ? { overrides } : { reason })
  notice(c, decision === 'approve' ? 'Bank setup approved' : `Bank setup sent back: ${reason}`, decision === 'approve' ? 'cert_setup_notification' : 'cert_config_request')
  log(c, 'approval', decision === 'approve' ? `${by} approved the bank's setup${Object.keys(overrides).length ? ` with ${plural(Object.keys(overrides).length, 'correction')}` : ''}; Atom is setting up the test environment` : `${by} sent the setup back to the bank: ${reason}`, by)
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Re-run is offered only when a certification has run and is failed or blocked. Takes a certSummary/getCert shape. */
export const canRerun = (cert) => !!cert && cert.status !== 'withdrawn' && cert.attempt > 0 && (cert.flags?.includes('blocked') || cert.counts?.failed > 0 || cert.counts?.unreported > 0)

export function rerunCert(cflowId, reason, by = 'You') {
  const c = CERT_BY_ID[cflowId]
  if (!reason?.trim()) return fail('A reason is required')
  if (!c.attempt) return fail('Nothing has run yet — start the certification instead')
  if (!(c.blocked || c.rounds[c.round].failed > 0)) return fail('Re-run is only available when the certification is failed or blocked')
  c.attempt = Math.max(1, c.attempt) + 1
  c.blocked = null
  if (c.status !== 'certifying') appendHistory(c, 'certifying', by)
  c.status = 'certifying'
  c.step = 6
  c.stalled = false
  const total = c.rounds[c.round].total
  c.rounds[c.round] = { total, passed: 0, failed: 0, waived: 0, pending: total - 3, running: 3 }
  c.triageOpen = 0; c.pendingPo = 0; c.pendingRisk = 0
  log(c, 'status', `${by} started Attempt ${c.attempt} (Round ${c.round}): ${reason}`, by)
  sendA2A(c, 'cert_test_request', `Attempt ${c.attempt} of Round ${c.round} started (${plural(total, 'case')}): ${reason}`, { round: c.round, cases: total })
  notice(c, `Attempt ${c.attempt} of Round ${c.round} started`)
  touchBank(c.bankId)
  return wait({ ok: true, attempt: c.attempt })
}

// ── Needs attention / summary ───────────────────────────────────────────────
/** User and Admin act on the same work; Admin only adds admin tools (A2A resend). */
export function kindsForRole() {
  return Object.keys(ATTENTION_KIND)
}

const ATTN_TEXT = {
  config_approval: () => 'Bank sent its setup details — approve or send back',
  failure_check: (c) => `${plural(c.triageOpen, 'failed case')} — confirm the AI check`,
  waiver_po: (c) => `${plural(c.pendingPo, 'exception request')} waiting on Product Owner`,
  waiver_risk: (c) => `${plural(c.pendingRisk, 'exception request')} waiting on Risk`,
  bank_reply: () => 'The bank replied in the certification thread',
  blocked: (c) => c.blocked,
  stalled: (c) => `No progress since ${new Date(c.stateSince).toLocaleDateString('en-US')}`,
  signoff_ready: () => 'Every case passed or is an accepted exception — send sign-off',
}

/** @param f kind, role (filters to kinds that role acts on), cr, bank, status, round, exceptionsOnly, page, pageSize */
export function listAttention(f = {}) {
  const roleKinds = f.role ? kindsForRole(f.role) : null
  const statuses = f.status ? String(f.status).split(',') : null
  const all = []
  CERTS.forEach(c => {
    if ((f.cr && c.crId !== f.cr) || (f.bank && c.bankId !== f.bank)) return
    if (statuses && !statuses.includes(c.status)) return
    if (f.round && Number(c.round) !== Number(f.round)) return
    if (f.exceptionsOnly && !(c.blocked || c.stalled || c.rounds[c.round].failed > 0 || c.triageOpen || c.configPending)) return
    attentionKinds(c).forEach(([kind, n]) => {
      if (roleKinds && !roleKinds.includes(kind)) return
      const b = BANK_BY_ID[c.bankId]; const cr = CR_BY_ID[c.crId]
      all.push({ id: `${c.cflowId}:${kind}`, kind, n, cflowId: c.cflowId, bankId: b.id, bank: b.name, orgId: b.orgId, crId: cr.id, crTitle: cr.title, text: ATTN_TEXT[kind](c), since: kind === 'bank_reply' ? c.lastActivityAt : c.stateSince, status: c.status })
    })
  })
  const counts = {}
  all.forEach(a => { counts[a.kind] = (counts[a.kind] || 0) + 1 })
  const rows = (f.kind ? all.filter(a => a.kind === f.kind) : all).sort((a, b) => a.since.localeCompare(b.since))
  return wait({ ...pageOf(rows, f.page, f.pageSize), counts })
}

export function getSummary({ cr, bank, role } = {}) {
  const rows = CERTS.filter(c => (!cr || c.crId === cr) && (!bank || c.bankId === bank))
  const by = (pred) => rows.filter(pred).length
  const weekAgo = daysAgo(7)
  const running = rows.filter(c => c.status === 'certifying')
  const ran = running.reduce((s, c) => s + c.rounds[c.round].passed + c.rounds[c.round].failed + c.rounds[c.round].waived, 0)
  const passed = running.reduce((s, c) => s + c.rounds[c.round].passed + c.rounds[c.round].waived, 0)
  const roleKinds = role ? kindsForRole(role) : null
  const needs = rows.reduce((s, c) => s + attentionKinds(c).filter(([k]) => !roleKinds || roleKinds.includes(k)).length, 0)
  return wait({
    total: rows.length,
    active: by(c => !['in_production', 'withdrawn'].includes(c.status)),
    testing: by(c => c.status === 'certifying'),
    blocked: by(c => c.blocked),
    signedOff7d: by(c => c.signedOffAt && c.signedOffAt > weekAgo),
    live: by(c => c.status === 'in_production'),
    withdrawn: by(c => c.status === 'withdrawn'),
    needsYou: needs,
    casesRun: Math.round(ran * 0.18),
    passRate: ran ? Math.round((passed / ran) * 100) : 0,
  }, 150)
}

// ── Change requests (CR rollup) ─────────────────────────────────────────────
function crRollup(cr) {
  const rows = CERTS.filter(c => c.crId === cr.id)
  const stage = (s) => rows.filter(c => PLAIN_STATUS[c.status]?.stage === s).length
  return {
    id: cr.id, title: cr.title, releasedAt: cr.releasedAt, packs: cr.packs.map(p => ({ name: p.name, total: p.total })), totalCases: cr.totalCases,
    banks: rows.length,
    preparing: stage('prep'), ready: stage('ready'), testing: stage('testing'), certified: stage('certified'), signedOff: stage('signed'), live: stage('live'), withdrawn: stage('withdrawn'),
    blocked: rows.filter(c => c.blocked).length,
    failing: rows.filter(c => c.rounds[c.round].failed > 0).length,
    needsAttention: rows.filter(c => attentionKinds(c).length).length,
    lastActivityAt: rows.reduce((m, c) => (c.lastActivityAt > m ? c.lastActivityAt : m), ''),
  }
}
export function listCrs({ q = '', sort = 'recent', page, pageSize } = {}) {
  const n = norm(q).trim()
  const rows = CRS.filter(c => !n || norm(c.title).includes(n)).map(crRollup)
  rows.sort(sort === 'worst' ? (a, b) => (b.blocked + b.failing) - (a.blocked + a.failing) : sort === 'banks' ? (a, b) => b.banks - a.banks : (a, b) => b.releasedAt.localeCompare(a.releasedAt))
  return wait(pageOf(rows, page, pageSize))
}
export function getCr(crId) {
  const cr = CR_BY_ID[crId]
  if (!cr) return fail('Change request not found')
  return wait({ ...crRollup(cr), packs: cr.packs.map(p => ({ name: p.name, total: p.total, groups: p.groups.map(g => ({ group: g.group, count: g.cases.length })) })) })
}

// ── Status board (Certification - new dashboard) ────────────────────────────
/** One tile per assignment status, in pipeline order (withdrawn last). */
export function getStatusBoard({ cr, bank, round, exceptionsOnly } = {}) {
  let rows = CERTS.filter(c => (!cr || c.crId === cr) && (!bank || c.bankId === bank) && (!round || Number(c.round) === Number(round)))
  if (exceptionsOnly) rows = rows.filter(c => c.blocked || c.stalled || c.rounds[c.round].failed > 0 || c.triageOpen || c.configPending)
  const tiles = Object.keys(PLAIN_STATUS).map(status => ({ status, count: 0, aging: [0, 0, 0, 0], blocked: 0, failing: 0, stalled: 0, aiCheck: 0 }))
  const by = Object.fromEntries(tiles.map(t => [t.status, t]))
  rows.forEach(c => {
    const t = by[c.status]
    if (!t) return
    t.count++
    const days = (NOW - new Date(c.stateSince).getTime()) / 86_400_000
    t.aging[days < 1 ? 0 : days < 3 ? 1 : days < 7 ? 2 : 3]++
    if (c.blocked) t.blocked++
    if (c.rounds[c.round].failed > 0) t.failing++
    if (c.stalled) t.stalled++
    if (c.triageOpen) t.aiCheck++
  })
  return wait({ total: rows.length, tiles }, 150)
}

// ── Messages (A2A transcript + cert-channel thread) ─────────────────────────
const TASK = [
  ['cert_config_request', 'outbound', 0, 'Asked the bank for its setup details (IPs, handle, keys).'],
  ['cert_config_submission', 'inbound', 1, 'Bank sent its setup details.'],
  ['cert_setup_notification', 'outbound', 4, 'Told the bank the test environment is ready and which test packs apply.'],
  ['cert_test_preparation', 'inbound', 5, 'Bank sent test data for the cases.'],
  ['cert_case_result', 'outbound', 6, 'Shared case results so far.'],
  ['cert_test_response', 'outbound', 7, 'Sent the consolidated results for this round.'],
  ['cert_signoff_notification', 'outbound', 9, 'Sent sign-off with the signed .docx.'],
]
// The back-dated exchange reflects where each certification stood when the mock was seeded;
// everything done in this session is appended to LIVE_A2A with its real time instead.
const LIVE_A2A = new Map() // cflowId → tasks sent during this session
/** Record an A2A task for a certification (the authority's agent → the bank's agent unless direction says otherwise). */
function sendA2A(c, taskType, summary, body = {}, direction = 'outbound') {
  const list = LIVE_A2A.get(c.cflowId) || []
  const at = new Date().toISOString()
  list.push({ id: `${c.cflowId}:live:${list.length}`, kind: 'message', taskType, direction, summary, at, status: 'delivered', signed: true,
    latencyMs: 80 + Math.floor(h01(`${c.cflowId}:${taskType}:${list.length}`) * 300), payload: { task_type: taskType, cflow_id: c.cflowId, attempt: c.attempt || 1, ...body } })
  LIVE_A2A.set(c.cflowId, list)
}
/** A system line in the certification chat (cert channel), creating the thread if the bank has not written yet. */
function notice(c, text, task = 'cert_test_request') {
  if (!hasThread(c) && !THREADS.has(c.cflowId)) THREADS.set(c.cflowId, [])
  threadFor(c).push({ from: 'system', task, text, at: new Date().toISOString() })
}

/** The signed A2A exchange for one certification, synchronously — the Messages timeline merges it with the chat. */
export function a2aItems(cflowId) {
  const c = CERT_BY_ID[cflowId]
  if (!c) return []
  const t0 = new Date(c.assignedAt).getTime()
  const seeded = SEED_STEP.get(cflowId) ?? c.step
  const items = []
  TASK.forEach(([taskType, direction, atStep, summary], i) => {
    if (seeded < 0 || seeded < atStep || (atStep === 9 && seeded < 9)) return
    items.push({ id: `${cflowId}:${taskType}`, kind: 'message', taskType, direction, summary, at: new Date(t0 + (i + 1) * 8 * 3_600_000).toISOString(), status: direction === 'outbound' ? 'delivered' : 'completed', signed: true, latencyMs: 80 + Math.floor(h01(cflowId + taskType) * 400), payload: { task_type: taskType, cflow_id: cflowId, attempt: c.attempt || 1 } })
    if (taskType === 'cert_config_submission') items.push({ id: `${cflowId}:approval`, kind: 'config_approval', pending: !!c.configPending, at: new Date(t0 + (i + 1.5) * 8 * 3_600_000).toISOString() })
  })
  return [...items, ...(LIVE_A2A.get(cflowId) || [])]
}

export function getConversation(cflowId) {
  return wait({ items: a2aItems(cflowId), config: configFor(CERT_BY_ID[cflowId]) })
}

const THREADS = new Map()
function threadFor(c) {
  if (!THREADS.has(c.cflowId)) {
    const b = BANK_BY_ID[c.bankId]
    const t = new Date(c.lastActivityAt).getTime()
    // Every entry is an A2A task: a round start is a system notice (cert_test_request), the
    // bank writes via cert_query, the authority's approved reply goes out as clarification_response.
    // A certification that never ran gets a pre-run question, not a case failure.
    const ran = c.rounds[1].passed + c.rounds[1].failed + c.rounds[1].waived > 0
    const msgs = ran ? [
      { from: 'system', task: 'cert_test_request', text: 'Round 1 started', at: new Date(t - 2 * 86_400_000).toISOString() },
      { from: 'bank', task: 'cert_query', by: `${b.name} cert team`, text: 'RE_3 is failing with Z9 — our simulator account had a low balance, we topped it up. Can you re-run it?', at: new Date(t - 3_600_000).toISOString() },
    ] : [
      { from: 'bank', task: 'cert_query', by: `${b.name} cert team`, text: 'Is anything else needed from us before Round 1 can start?', at: new Date(t - 3_600_000).toISOString() },
    ]
    if (!c.unread) msgs.push({ from: 'authority', task: 'clarification_response', by: 'N. Ops (Authority)', text: ran ? 'Noted — it will be picked up in the next attempt.' : 'Nothing more for now — we’ll let you know when the cases start.', at: new Date(t - 1_800_000).toISOString() })
    THREADS.set(c.cflowId, msgs)
  }
  return THREADS.get(c.cflowId)
}
const hasThread = (c) => c.unread || c.negotiating || h01(c.cflowId + 'thr') < 0.08

export function sendReply(cflowId, text, by = 'You') {
  const c = CERT_BY_ID[cflowId]
  if (!text?.trim()) return fail('Message is empty')
  threadFor(c).push({ from: 'authority', task: 'clarification_response', by, text, at: new Date().toISOString() })
  c.unread = false
  log(c, 'a2a', `${by} replied to the bank`, by)
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Sync access for conversationApi: the cert-channel thread of one certification, or null. */
export function threadMessages(cflowId) {
  const c = CERT_BY_ID[cflowId]
  return c && (hasThread(c) || THREADS.has(cflowId)) ? threadFor(c) : null
}
/** Certifications that have a cert-channel thread, and whether the bank is waiting on the authority. */
export function certThreadIndex() {
  return CERTS.filter(c => hasThread(c) || THREADS.has(c.cflowId)).map(c => {
    const msgs = threadFor(c)
    return { cflowId: c.cflowId, crId: c.crId, bankId: c.bankId, waiting: msgs[msgs.length - 1].from === 'bank' }
  })
}
export const CERT_REPLY_DRAFT = 'Thanks for topping up the simulator account. RE_3 will be re-run automatically in the next attempt; we will share the result here once it completes.'

/** Mirrors POST /changes/:id/phase-c/cert/start — only from Ready for cert. */
export function startCertification(cflowId, by = 'You') {
  const c = CERT_BY_ID[cflowId]
  if (!c) return fail('Certification not found')
  if (c.status !== 'ready_for_certification') return fail('Only a certification that is Ready for cert can be started')
  if (c.configPending || c.step < 3) return fail('Approve the bank’s setup first')
  if (c.blocked) return fail('Resolve the blocker first')
  appendHistory(c, 'certifying', by)
  const total = c.rounds[1].total
  Object.assign(c, { status: 'certifying', step: 6, round: 1, attempt: 1, stateSince: new Date().toISOString(), configError: false, stalled: false })
  c.rounds[1] = { total, passed: 0, failed: 0, waived: 0, pending: total - Math.min(3, total), running: Math.min(3, total) }
  if (!hasThread(c) && !THREADS.has(cflowId)) THREADS.set(cflowId, []) // a fresh start has no bank messages yet
  threadFor(c).push({ from: 'system', task: 'cert_test_request', text: 'Round 1 started', at: new Date().toISOString() })
  sendA2A(c, 'cert_test_request', `Round 1 started by ${by} — ${plural(total, 'case')} queued.`, { round: 1, cases: total })
  log(c, 'status', `${by} started certification (Round 1)`, by)
  touchBank(c.bankId)
  return wait({ ok: true })
}

// ── Activity ────────────────────────────────────────────────────────────────
/** @param f cr, bank, cflowId, kind ('a2a'|'status'|'approval'|'triage'|'waiver'|'engine'), includeEngine, cursor, limit */
export function listActivity(f = {}) {
  const rows = ACTIVITY.filter(a => (!f.cr || a.crId === f.cr) && (!f.bank || a.bankId === f.bank) && (!f.cflowId || a.cflowId === f.cflowId) &&
    (!f.kind || a.kind === f.kind) && (f.includeEngine || f.kind === 'engine' || a.kind !== 'engine'))
  const start = Number(f.cursor) || 0
  const limit = Math.min(50, f.limit || 30)
  const items = rows.slice(start, start + limit).map(a => ({ ...a, bank: BANK_BY_ID[a.bankId].name, crTitle: CR_BY_ID[a.crId].title }))
  return wait({ items, nextCursor: start + limit < rows.length ? String(start + limit) : null })
}

// ── Runs ────────────────────────────────────────────────────────────────────
export function listRuns(cflowId) { return wait(runsFor(CERT_BY_ID[cflowId])) }

// ── Test-case library (read-only) ───────────────────────────────────────────
const USED_IN = {}
CRS.forEach(cr => cr.packs.forEach(p => p.groups.forEach(g => g.cases.forEach(n => { (USED_IN[n] ||= new Set()).add(p.name) }))))

/** @param f q (name or description text), group, api, initiatedBy, type, page, pageSize */
export function listTestCases(f = {}) {
  const q = norm(f.q).trim()
  const rows = CATALOGUE.filter(c => (!f.group || c.group === f.group) && (!f.api || c.apiName === f.api) && (!f.initiatedBy || c.initiatedBy === f.initiatedBy) && (!f.type || c.type === f.type) &&
    (!q || norm(c.name).includes(q) || norm(c.description).includes(q)))
    .map(c => ({ name: c.name, group: c.group, apiName: c.apiName, type: c.type, initiatedBy: c.initiatedBy, rc: c.rc, upirc: c.upirc, version: c.version, status: c.status, description: c.description, usedInPacks: USED_IN[c.name]?.size || 0 }))
  return wait(pageOf(rows, f.page, f.pageSize))
}
export function getTestCase(name) {
  const c = CATALOGUE_BY_NAME[name]
  if (!c) return fail('Test case not found')
  const packs = [...(USED_IN[name] || [])]
  const crs = CRS.filter(cr => cr.packs.some(p => packs.includes(p.name))).map(cr => ({ id: cr.id, title: cr.title }))
  return wait({ ...c, usedInPacks: packs, usedInCrs: crs })
}
export const API_NAMES = [...new Set(CATALOGUE.map(c => c.apiName))].sort()
export function listGroupOptions() { return wait(GROUP_NAMES.map(g => ({ group: g, count: CATALOGUE.filter(c => c.group === g).length })), 80) }

// ── Reports & sign-off ──────────────────────────────────────────────────────
export function listReports(cflowId) {
  const c = CERT_BY_ID[cflowId]
  const cr = CR_BY_ID[c.crId]
  const out = []
  cr.packs.forEach(p => [1, 2].forEach(round => {
    const rows = materialise(c, round).filter(r => r.pack === p.name)
    const done = rows.filter(r => r.status === 'passed' || r.status === 'waived').length
    const ran = rows.filter(r => r.txnId).length
    out.push({ pack: p.name, round, state: done === rows.length ? 'final' : ran ? 'interim' : 'not_run', total: rows.length, done, failed: rows.filter(r => r.status === 'failed').length })
  }))
  return wait({ reports: out, signoff: { ready: c.status === 'certified' && !c.blocked, blocked: c.status === 'certified' && !!c.blocked, sentAt: c.signedOffAt } })
}

export function getReport(kind, cflowId, pack, round) {
  const c = CERT_BY_ID[cflowId]
  const b = BANK_BY_ID[c.bankId]; const cr = CR_BY_ID[c.crId]
  const rows = materialise(c, round).filter(r => r.pack === pack).sort((a, b2) => a.i - b2.i)
  const summary = { total: rows.length, passed: 0, failed: 0, waived: 0, pending: 0, running: 0 }
  rows.forEach(r => { summary[r.status]++ })
  let withLog = 0
  const cases = rows.map((r, k) => {
    const meta = CATALOGUE_BY_NAME[r.name]
    const log2 = kind === 'review' && r.txnId && withLog++ < 25 ? { legs: legsFor(r, b) } : null
    return { sl: k + 1, tc: r.name, group: r.group, apiName: r.apiName, apiType: meta.type, description: meta.description, txnId: r.txnId, rrn: r.rrn, status: r.status, ranAt: r.ranAt, remark: r.waiver?.status === 'approved' ? `Accepted exception: ${r.waiver.reason}` : '', log: log2 }
  })
  return wait({
    kind, pack, round: { n: round, label: round === 1 ? 'Round 1 · Offline' : 'Round 2 · Online' },
    bank: { name: b.name, orgId: b.orgId, handle: b.handle, type: b.kind === 'psp' ? 'Provider' : 'Direct Member' },
    cert: { cflowId, crTitle: cr.title },
    generatedAt: new Date().toISOString(),
    final: summary.passed + summary.waived === summary.total,
    summary, cases, logsTruncated: kind === 'review' && withLog > 25,
  }, 350)
}

/** Live build downloads the signed .docx from cert_signoff_doc; the prototype saves a Word-readable stand-in. */
export function downloadSignoff(cflowId) {
  const c = CERT_BY_ID[cflowId]
  const b = BANK_BY_ID[c.bankId]; const cr = CR_BY_ID[c.crId]
  const html = `<html><body style="font-family:Calibri"><h2>${AUTHORITY} certification sign-off</h2><p><b>${b.name}</b> (${b.orgId}) has completed certification for <b>${cr.title}</b>.</p><p>Technical ref: ${cflowId}</p><p>Signed off: ${new Date(c.signedOffAt || NOW).toLocaleDateString('en-US')}</p><p><i>Prototype stand-in for the signed .docx generated by cert_signoff_doc.</i></p></body></html>`
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([html], { type: 'application/msword' }))
  a.download = `signoff-${b.orgId}-${cr.title.replace(/\W+/g, '-').toLowerCase()}.doc`
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

export function sendSignoff(cflowId, by = 'You') {
  const c = CERT_BY_ID[cflowId]
  if (c.status !== 'certified') return fail('Sign-off is only possible once every case is passed or an accepted exception')
  if (c.blocked) return fail('Clear the block before sending sign-off')
  appendHistory(c, 'ready_for_production', by)
  Object.assign(c, { status: 'ready_for_production', step: 9, signedOffAt: new Date().toISOString(), stateSince: new Date().toISOString() })
  log(c, 'a2a', `${by} sent sign-off to the bank`, by)
  sendA2A(c, 'cert_signoff_notification', `Certification signed off by ${by}. The signed report is attached.`, { signed_off_by: by })
  notice(c, 'Sign-off sent', 'cert_signoff_notification')
  touchBank(c.bankId)
  return wait({ ok: true })
}

/** Someone confirms the blocker is gone (the bank fixed it, or it was handled outside the preview). The reason goes to the bank. */
export function resolveBlock(cflowId, by = 'You', reason = '') {
  const c = CERT_BY_ID[cflowId]
  if (!c?.blocked) return fail('This certification is not blocked')
  if (!reason?.trim()) return fail('Give the bank a reason for marking the blocker resolved')
  log(c, 'status', `${by} marked the blocker resolved: ${c.blocked} — “${reason}”`, by)
  sendA2A(c, 'blocker_resolution', `Blocker resolved by ${by}: ${reason}`, { resolution: 'resolved', resolution_text: reason })
  notice(c, `Blocker resolved: ${reason}`, 'blocker_resolution')
  c.blocked = null
  touchBank(c.bankId)
  return wait({ ok: true })
}

export { minsAgo }
