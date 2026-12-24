// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Partner rollout — mock data seam (step 1 of moving Phase C into "Certification - new").
 *
 * Mirrors the real Phase C shapes so wiring later is a swap:
 *   partners        GET  /admin/partners                      {id, name, partner_type: bank|provider|app provider, status}
 *   assignments     GET  /changes/:id/partners                status, acceptance_meta, open_counters/blockers
 *   items to ship   GET  /changes/:id/artifacts/ship-manifest {doc_type, generated:{version}|null, override|null}
 *   ship            POST /changes/:id/phase-c/ship-kit        {partner_ids, negotiation_version, include_doc_types}
 * Shipping is modelled as an async job with a per-partner result, which is what the
 * real endpoint needs to become at 1,000 partners (today it is one synchronous loop).
 *
 * Rollout owns a partner while it is Assigned … Tested; from Ready for cert on it
 * belongs to the Explorer. In-memory: ships and round actions stay until reload.
 */
import { BANKS, BANK_BY_ID, CRS, CR_BY_ID, CERTS, CERT_BY_ID, h01, daysAgo, minsAgo, partnerType } from '../previewMock'
import { resolveBlock } from './previewApi'
import { KIT_DOC_LABEL } from '../../../../../lib/kitLabels'

const LATENCY = 200
const clone = (v) => JSON.parse(JSON.stringify(v))
const wait = (v, ms = LATENCY) => new Promise((resolve) => setTimeout(() => resolve(clone(v)), ms))
const fail = (msg) => new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), LATENCY))
const norm = (s) => String(s || '').toLowerCase()
const pageOf = (rows, page = 1, pageSize = 20) => {
  const p = Math.max(1, Number(page) || 1)
  const size = Math.min(100, Number(pageSize) || 20)
  return { items: rows.slice((p - 1) * size, p * size), total: rows.length, page: p, pageSize: size }
}

export const PRE_CERT = ['assigned', 'received', 'accepted', 'applied', 'tested']
export const PARTNER_TYPE = { bank: 'Bank', psp: 'Provider', tpap: 'App provider' }

// ── Partner master (partner_agents) ─────────────────────────────────────────
const typeOf = partnerType
const PARTNERS = BANKS.map(b => ({
  id: b.id, name: b.name, orgId: b.orgId, type: typeOf(b),
  status: b.idx !== 0 && h01(`${b.id}:inactive`) < 0.025 ? 'inactive' : 'active',
}))
const PARTNER_BY_ID = Object.fromEntries(PARTNERS.map(p => [p.id, p]))

// ── Changes ready for Phase C (Phase A complete) ────────────────────────────
// Three have not been shipped to anyone yet, so they have no certifications at all.
const UNSHIPPED = [
  { id: 'c0de0001-1111-4aaa-8bbb-000000000001', title: 'Delegated transfers for family accounts', releasedAt: daysAgo(2) },
  { id: 'c0de0002-2222-4aaa-8bbb-000000000002', title: 'Biometric authentication for small-value wallets', releasedAt: daysAgo(4) },
  { id: 'c0de0003-3333-4aaa-8bbb-000000000003', title: 'Mandate revoke via mobile alias', releasedAt: daysAgo(6) },
]

// What earlier versions changed. Never a TOPICS change: banks would be asking for something already shipped.
const PAST_CHANGES = [
  ['XSD updated to schema 2.9.4', 'Mandate pause flow clarified in the TSD'],
  ['Consent screen copy shortened'],
]
// NEGOTIATION_MAX_ROUNDS (default 2): "No changes, continue" in the last round, or shipping a version above
// the cap, closes negotiation.
const MAX_ROUNDS = 2

// ── Negotiation: topics banks raise against a kit version ─────────────────
// `rule` names a BRD requirement: while it is mandatory the suggestion is Reject. A topic with
// `delta` is measured against an optional rule's tolerance: inside it → Accept, beyond → Modify to `limit(tol)`.
// `pair` names a topic that asks the opposite: the two are listed together and deciding one settles the other.
const TOPICS = [
  { key: 'cutoff', topic: 'Move the settlement cut-off to 23:00', ask: '21:00 → 23:00', change: 'Settlement cut-off moved to 23:00', w: 5, pair: 'cutoff22',
    rec: { verdict: 'accept', why: 'Low risk and inside the regulator’s window; four live changes already use 23:00.' } },
  { key: 'cutoff22', topic: 'Move the settlement cut-off to 22:00', ask: '21:00 → 22:00', change: 'Settlement cut-off moved to 22:00', w: 1, pair: 'cutoff',
    rec: { verdict: 'reject', why: 'More banks asked for 23:00, and one cut-off has to apply to every bank.' } },
  { key: 'expiry_code', topic: 'Separate error code for expired mandates', ask: 'New code instead of reusing U30', change: 'Error code added for expired mandates', w: 4,
    rec: { verdict: 'accept', why: 'Helps reconciliation; one new code, no flow change.' } },
  { key: 'amount_cap', topic: 'Raise the per-transaction cap to $10,000', ask: '$5,000 → $10,000', change: 'Per-transaction cap raised to $10,000', w: 3, rule: 'r3',
    delta: 5000, limit: (tol) => `$5,000 → $${(5000 + tol).toLocaleString('en-US')}`,
    rec: { verdict: 'modify', why: 'Raise to $7,500 for now and review after a quarter of live data.', modifyTo: '$5,000 → $7,500' } },
  { key: 'retry', topic: 'Allow 3 retries on timeout instead of 1', ask: '1 → 3 retries', change: 'Retry on timeout raised', w: 3,
    rec: { verdict: 'modify', why: 'Two retries keeps the duplicate-debit risk low.', modifyTo: '1 → 2 retries' } },
  { key: 'sms', topic: 'Make the payer SMS optional', ask: 'Mandatory → optional', change: 'Payer SMS made optional', w: 2, rule: 'r5',
    rec: { verdict: 'accept', why: 'Push notification covers the same need for app users.' } },
  { key: 'samples', topic: 'Sample payloads for the reversal flow', ask: 'Add 6 sample payloads to the test pack', change: 'Reversal sample payloads added', w: 2,
    rec: { verdict: 'accept', why: 'Already drafted in the test pack.' } },
  { key: 'kickoff', topic: 'Push kickoff back by two weeks', ask: '+14 days', change: 'Kickoff window extended', w: 1, rule: 'r7',
    delta: 14, limit: (tol) => `+${tol} days`,
    rec: { verdict: 'modify', why: 'One week still fits the certification window that closes on 31 Jan.', modifyTo: '+7 days' } },
]
// Rarely-asked topics: usually one bank each, and they merge into "shared" if two banks ask the same.
const SINGLES = [
  { topic: 'Use our existing address handle format', ask: 'Keep the 2-part handle', change: 'Legacy address handle allowed', rec: { verdict: 'reject', why: 'Every bank must use the same handle format.' } },
  { topic: 'Certify on our UAT instead of the simulator', ask: 'Bank UAT endpoint', change: 'Bank UAT allowed for certification', rec: { verdict: 'reject', why: 'Certification runs only against the certification simulator.' } },
  { topic: 'Extra test window during a core banking freeze', ask: 'Window 2–9 Jan', change: 'Extra test window 2–9 Jan', rec: { verdict: 'accept', why: 'No impact on other banks.' } },
  { topic: 'Accept ISO 8583 reversal codes as well', ask: 'Map 8583 codes to network codes', change: 'ISO 8583 reversal codes mapped', rec: { verdict: 'reject', why: 'Error codes must follow the published network specification (BRD R4).' } },
  { topic: 'Longer remarks field (100 characters)', ask: '50 → 100 characters', change: 'Remarks field extended to 100 characters', rec: { verdict: 'accept', why: 'Schema already allows it; display limit only.' } },
  { topic: 'Skip the reversal test cases for now', ask: 'Defer 8 cases', change: 'Reversal cases deferred', rec: { verdict: 'reject', why: 'Reversal is part of the certification scope.' } },
  { topic: 'Hindi copy for the consent screen', ask: 'Add a Hindi string set', change: 'Hindi consent copy added', rec: { verdict: 'accept', why: 'Copy only; the template supports it.' } },
]
// Bank questions (A2A `query`): free text in, an AI-drafted reply a person approves before it goes out.
const QUESTIONS = [
  { text: 'Does the new error code also apply to mandates created before the change?', draft: 'Yes — it applies to every mandate execution after go-live, whenever the mandate was created.' },
  { text: 'Which XSD version should we build against?', draft: 'Build against the XSD in kit v2 (schema 2.9.4). The earlier one is withdrawn.' },
  { text: 'Is the 23:00 cut-off in UTC for all settlement cycles?', draft: 'Yes, UTC for all cycles. The cut-off applies to the last cycle of the day.' },
  { text: 'Can we start certification before the kickoff date?', draft: 'Yes. Declare ready from your platform once your tests pass; the kickoff date is the latest start, not the earliest.' },
  // Not answered anywhere in the knowledge base: the assistant says so instead of guessing.
  { text: 'Will you cover the cost of the extra simulator hours we used last week?', draft: '', unknown: true },
]
const ASKABLE = QUESTIONS.filter(x => !x.unknown).length
const TOPIC_BY_KEY =Object.fromEntries(TOPICS.map(t => [t.key, t]))
const W_TOTAL = TOPICS.reduce((s, t) => s + t.w, 0)
function pickTopics(k, n) {
  const out = new Set()
  for (let i = 0; out.size < n && i < 12; i++) {
    let x = h01(`${k}:t${i}`) * W_TOTAL
    out.add(TOPICS.find(t => (x -= t.w) < 0)?.key || TOPICS[0].key)
  }
  return [...out]
}

// BRD requirements (brd_requirements): is_mandatory, tolerance_config, ai_rationale.
// `unit` marks a rule a request can be measured against; only those take a tolerance.
const BRD_RULES = [
  { id: 'r1', text: 'Settlement completes on the same day (T+0)', source: 'BRD R1', mandatory: true, why: 'BRD §4.2 makes same-day settlement the reason for the change.' },
  { id: 'r2', text: 'Additional factor of authentication above $15,000', source: 'BRD R2', mandatory: true, why: 'the regulator’s direction on digital transaction security, cited in BRD §3.1.' },
  { id: 'r3', text: 'Per-transaction cap of $5,000', source: 'BRD R3', mandatory: true, unit: '$', tol: 0, why: 'BRD §5.1 sets the cap for the pilot; risk sign-off covers $5,000 only.' },
  { id: 'r4', text: 'Error codes follow the published network specification', source: 'BRD R4', mandatory: true, why: 'Every switch must map the same codes; BRD §6 lists them.' },
  { id: 'r5', text: 'Payer is notified by SMS for every debit', source: 'BRD R5', mandatory: true, why: 'BRD §3.4 — the payer must be told through a channel outside the app.' },
  { id: 'r6', text: 'Reversal within 30 seconds of a timeout', source: 'BRD R6', mandatory: false, why: 'BRD §5.3 states it as a target, not a hard limit.' },
  { id: 'r7', text: 'Kickoff inside the published window', source: 'BRD R7', mandatory: false, unit: 'days', tol: 7, why: 'BRD §8 timeline; the certification window closes on 31 Jan.' },
  // Found only by "Generate from BRD" (not in the first extraction).
  { id: 'r8', text: 'Payer is told 24 hours before a mandate executes', source: 'BRD R8', mandatory: true, why: 'BRD §3.5, pre-debit notification.', late: true },
  { id: 'r9', text: 'Refunds settle within T+1', source: 'BRD R9', mandatory: false, why: 'BRD §5.4 states it as a target.', late: true },
]
const RULES = new Map() // crId → rules
const rulesFor = (crId) => { if (!RULES.has(crId)) RULES.set(crId, BRD_RULES.filter(x => !x.late).map(x => ({ ...x }))); return RULES.get(crId) }
export const fmtTol = (rule, tol = rule.tol) => (rule.unit === '$' ? `± $${Number(tol).toLocaleString('en-US')}` : `± ${tol} ${rule.unit}`)

const ANSWERS = new Map() // crId → [{ bankId, qi, text, at, by }] — replies to bank questions
const answersFor = (crId) => { if (!ANSWERS.has(crId)) ANSWERS.set(crId, []); return ANSWERS.get(crId) }
const DECISIONS = new Map() // crId → Map(topicKey → { verdict, note, version, at, banks })
const decisionsFor = (crId) => { if (!DECISIONS.has(crId)) DECISIONS.set(crId, new Map()); return DECISIONS.get(crId) }

const STATE = new Map() // crId → rollout record
function rollout(crId) {
  if (STATE.has(crId)) return STATE.get(crId)
  const cr = CR_BY_ID[crId]
  // A real change (e.g. opened from ChangeDetail) is not in the mock: it is not found, never invented.
  const un = UNSHIPPED.find(u => u.id === crId)
  if (!cr && !un) return null
  let r
  if (un) {
    r = { crId, title: un.title, releasedAt: un.releasedAt, version: 1, round: null, stage: 'not_shipped', roundEndsAt: null, ships: [], evalPassed: un.id !== UNSHIPPED[1].id }
  } else {
    const version = cr.idx === 0 ? 2 : cr.maturity >= 0.8 ? 3 : 1 + Math.floor(h01(`${cr.id}:ver`) * 2)
    const stage = cr.idx === 0 ? 'round_open' : cr.maturity >= 0.8 ? 'frozen' : h01(`${cr.id}:stage`) < 0.35 ? 'round_closed' : 'round_open'
    const roundEndsAt = stage === 'round_open' ? new Date(Date.now() + (cr.idx === 0 ? 6 : 2 + Math.floor(h01(cr.id) * 20)) * 3_600_000).toISOString() : null
    const ships = Array.from({ length: version }, (_, i) => ({
      version: i + 1, at: daysAgo(4 * (version - i) + 1), by: 'P. Owner',
      partners: Math.round(cr.bankCount * (i === version - 1 ? 0.9 : 1)), items: 9 - (i === 0 ? 1 : 0),
      changes: i === 0 ? [] : PAST_CHANGES[i - 1] || [],
    }))
    r = { crId, title: cr.title, releasedAt: cr.releasedAt, version, round: Math.min(version, MAX_ROUNDS), stage, roundEndsAt, ships, evalPassed: true }
  }
  STATE.set(crId, r)
  return r
}

// ── Assignments for one change (change_partner_assignments) ─────────────────
const ROWS = new Map() // crId → Map(bankId → row)
function rowsFor(crId) {
  if (ROWS.has(crId)) return ROWS.get(crId)
  const r = rollout(crId)
  const m = new Map()
  CERTS.filter(c => c.crId === crId).forEach(c => {
    const k = `${crId}:${c.bankId}`
    const shipped = c.status !== 'assigned'
    const open = shipped && r.stage !== 'frozen' && PRE_CERT.includes(c.status)
    const behind = shipped && r.version > 1 && PRE_CERT.includes(c.status) && h01(`${k}:behind`) < 0.11
    m.set(c.bankId, {
      bankId: c.bankId,
      status: c.status,
      onVersion: shipped ? (behind ? r.version - 1 : r.version) : null,
      responded: shipped && !behind && h01(`${k}:resp`) < 0.55,
      questions: open && h01(`${k}:q`) < 0.008 ? [Math.floor(h01(`${k}:qw`) * ASKABLE)] : [],
      requests: [
        ...(open && h01(`${k}:req`) < 0.07 ? pickTopics(k, 1 + Math.floor(h01(`${k}:reqn`) * 3)) : []),
        ...(open && h01(`${k}:single`) < 0.01 ? [`single:${Math.floor(h01(`${k}:which`) * SINGLES.length)}`] : []),
      ],
      blocked: c.blocked,
      receivedAt: shipped ? daysAgo(3 + Math.floor(h01(`${k}:rcv`) * 20)) : null,
      kickoffAt: ['accepted', 'applied', 'tested'].includes(c.status) ? new Date(Date.now() + (h01(`${k}:ko`) * 30 - 10) * 86_400_000).toISOString() : null,
      updatedAt: c.lastActivityAt,
    })
  })
  ROWS.set(crId, m)
  // A closed round has usually been triaged already: seed the most-asked topic as accepted.
  if (r.stage === 'round_closed') {
    const top = requestItems(crId).find(x => x.kind === 'shared' || x.kind === 'single')
    if (top) decide(crId, top.key, 'accept')
  }
  if (CR_BY_ID[crId]?.idx === 0) seedDemo(crId, m)
  return m
}

// The demo change shows every negotiation state at once: a decision banks are still answering,
// banks that asked after a decision, a declined counter-offer and two requests that contradict.
function seedDemo(crId, m) {
  const open = [...m.values()].filter(x => PRE_CERT.includes(x.status) && x.onVersion != null)
    .sort((a, b) => h01(`${crId}:${a.bankId}:demo`) - h01(`${crId}:${b.bankId}:demo`))
  const give = (key, rows) => rows.forEach(x => { if (!x.requests.includes(key)) x.requests.push(key) })
  give('expiry_code', open.slice(0, 5))
  decide(crId, 'expiry_code', 'accept', null, minsAgo(180))
  give('expiry_code', open.slice(5, 7)) // asked after the decision
  give('retry', open.slice(7, 14))
  decide(crId, 'retry', 'modify', '1 → 2 retries', minsAgo(95))
  give('cutoff', open.slice(14, 19))
  give('cutoff22', open.slice(19, 21))
  if (open[21]) open[21].questions.push(QUESTIONS.length - 1)
}

function partnerRow(crId, row) {
  const p = PARTNER_BY_ID[row.bankId]
  const r = rollout(crId)
  return { ...row, name: p.name, orgId: p.orgId, type: p.type, hasCert: !row.isNew, openRequests: row.requests.length + row.questions.length, behind: row.onVersion != null && row.onVersion < r.version }
}

const current = (crId, key) => {
  const d = decisionsFor(crId).get(key)
  return d && d.version === rollout(crId).version ? d : null
}

function topicInfo(crId, key) {
  if (key.startsWith('single:')) return { key, ...SINGLES[Number(key.slice(7))] }
  if (key.startsWith('counter:')) {
    // counter:<topicKey> — the banks that declined the counter-offer the others got.
    const base = key.slice(8)
    const t = topicInfo(crId, base)
    const d = current(crId, base)
    const agreed = d ? d.banks.filter(id => responseOf(d, id) === 'agreed').length : 0
    return { ...t, key, declined: d?.note || null,
      rec: { verdict: 'modify', modifyTo: d?.note, why: `${agreed} of ${d?.banks.length || 0} banks agreed to this counter-offer; keeping one answer for everyone.` } }
  }
  const t = TOPIC_BY_KEY[key]
  const paired = t.pair && current(crId, t.pair)
  if (paired && paired.verdict !== 'reject') {
    return { ...t, rec: { verdict: 'reject', why: `You already ${paired.verdict === 'accept' ? 'accepted' : 'sent a counter-offer on'} “${paired.topic}”; one answer has to apply to every bank.` } }
  }
  const rule = t.rule && rulesFor(crId).find(x => x.id === t.rule)
  if (!rule) return t
  if (rule.mandatory) return { ...t, rec: { verdict: 'reject', why: `Conflicts with a mandatory BRD requirement: ${rule.text.toLowerCase()} (${rule.source}).` } }
  if (t.delta != null && rule.unit) {
    const tol = Number(rule.tol) || 0
    if (t.delta <= tol) return { ...t, rec: { verdict: 'accept', why: `Inside the ${fmtTol(rule)} tolerance on ${rule.source}.` } }
    if (tol > 0) return { ...t, rec: { verdict: 'modify', modifyTo: t.limit(tol), why: `${rule.source} allows ${fmtTol(rule)}; offer the limit.` } }
    return { ...t, rec: { verdict: 'reject', why: `${rule.source} allows no change.` } }
  }
  return t
}

/**
 * A bank's answer to a counter-offer (the partner's counter_decision). In the mock each bank
 * answers a few seconds after it was sent, and about one in five declines.
 */
function responseOf(d, bankId) {
  const sent = new Date(d.sent?.[bankId] || d.at).getTime()
  if (Date.now() - sent < (3 + h01(`${d.key}:${bankId}:rt`) * 25) * 1000) return 'waiting'
  return h01(`${d.key}:${bankId}:dec`) < 0.2 ? 'declined' : 'agreed'
}

/** A declined counter-offer puts the request back in the list, for that bank only. */
function advance(crId, m) {
  decisionsFor(crId).forEach(d => {
    if (d.verdict !== 'modify' || d.version !== rollout(crId).version) return
    d.banks.forEach(id => {
      if (d.reopened.includes(id) || responseOf(d, id) !== 'declined') return
      d.reopened.push(id)
      const row = m.get(id)
      if (row && PRE_CERT.includes(row.status)) row.requests.push(`counter:${d.key}`)
    })
  })
}

const bankList = (ids) => ids.map(id => ({ id, name: PARTNER_BY_ID[id].name, orgId: PARTNER_BY_ID[id].orgId }))

/**
 * Open items, one decision each: requests grouped across banks, questions, blockers. A request for
 * something already decided this round is not a new item — it is a late bank on that decision.
 */
function requestItems(crId) {
  const m = rowsFor(crId)
  advance(crId, m)
  const by = new Map()
  const blockers = []
  const questions = []
  m.forEach(row => {
    if (!PRE_CERT.includes(row.status)) return
    row.requests.forEach(k => { if (!current(crId, k)) { if (!by.has(k)) by.set(k, []); by.get(k).push(row.bankId) } })
    if (row.blocked) blockers.push(row)
    row.questions.forEach(qi => questions.push({ row, qi }))
  })
  const topics = [...by.entries()].map(([key, ids]) => {
    const t = topicInfo(crId, key)
    return { key, kind: ids.length > 1 ? 'shared' : 'single', topic: t.topic, ask: t.ask, rec: t.rec, declined: t.declined || null, pair: t.pair || null, banks: bankList(ids), count: ids.length }
  }).sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic))
  // Requests that contradict each other sit next to each other.
  topics.forEach(x => {
    if (!x.pair) return
    const other = topics.find(y => y.key === x.pair)
    if (!other) return
    x.conflictsWith = other.topic
    const i = topics.indexOf(x); const j = topics.indexOf(other)
    if (j > i + 1) { topics.splice(j, 1); topics.splice(i + 1, 0, other) }
  })
  const blk = blockers.map(row => ({ key: `blocker:${row.bankId}`, kind: 'blocker', topic: row.blocked, banks: bankList([row.bankId]), count: 1 }))
  const qs = questions.map(({ row, qi }) => ({ key: `question:${row.bankId}:${qi}`, kind: 'question', topic: QUESTIONS[qi].text, draft: QUESTIONS[qi].draft, unknown: !!QUESTIONS[qi].unknown, banks: bankList([row.bankId]), count: 1 }))
  return [...topics, ...qs, ...blk]
}

/** Banks that asked for something after it was decided, per decision key. */
function lateBanks(crId) {
  const late = new Map()
  rowsFor(crId).forEach(row => {
    if (!PRE_CERT.includes(row.status)) return
    row.requests.forEach(k => { if (current(crId, k)) { if (!late.has(k)) late.set(k, []); late.get(k).push(row.bankId) } })
  })
  return late
}

/** A decision goes to the banks as soon as it is made (the cluster decide dispatches at once). */
function decide(crId, key, verdict, note, at = new Date().toISOString(), by) {
  const r = rollout(crId)
  const m = rowsFor(crId)
  if (key.startsWith('blocker:')) {
    const row = m.get(key.slice(8)); if (row) row.blocked = null
    // One blocker, both views: the cert's resolve also sends the reason to the bank.
    const cert = CERT_BY_ID[`CFLOW-${crId}-${key.slice(8)}`]; if (cert?.blocked) resolveBlock(cert.cflowId, by || 'You', note)
    return
  }
  if (key.startsWith('question:')) {
    // A reply is a clarification_response over A2A; it does not change the kit, so it is not a decision.
    const [, bankId, qi] = key.split(':')
    const row = m.get(bankId); if (row) row.questions = row.questions.filter(x => x !== Number(qi))
    answersFor(crId).push({ bankId, qi: Number(qi), text: note, at, by: by || 'You' })
    return
  }
  const d = current(crId, key)
  const banks = []
  m.forEach(row => { if (row.requests.includes(key)) { banks.push(row.bankId); row.requests = row.requests.filter(k => k !== key) } })
  if (d) {
    // "Apply same decision" to banks that asked later.
    banks.forEach(id => { d.banks.push(id); d.sent[id] = at })
    return
  }
  const t = topicInfo(crId, key)
  decisionsFor(crId).set(key, {
    key, verdict, note: note || null, version: r.version, at, banks, topic: t.topic, ask: t.ask, change: t.change,
    sent: Object.fromEntries(banks.map(id => [id, at])), reopened: [],
  })
}

/** The one thing to do next on a change (drives the header's single button). */
export const STAGE = {
  not_shipped: { label: 'Not shipped', action: 'Communicate change' },
  round_open: { label: 'Feedback window open', action: 'Close feedback window' },
  round_closed: { label: 'Feedback window closed', action: 'Ship next version' },
  frozen: { label: 'Negotiation closed', action: null },
}

function hoursLeft(iso) { return iso ? Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 3_600_000)) : null }

/** Next round on the same version, or — at the cap — negotiation closes (advance_round_no_change's tail). */
function advanceOrFreeze(r) {
  if ((r.round || 1) >= MAX_ROUNDS) { r.stage = 'frozen'; r.roundEndsAt = null; return }
  r.round = (r.round || 1) + 1
  r.stage = 'round_open'; r.roundEndsAt = new Date(Date.now() + 24 * 3_600_000).toISOString()
}

/**
 * The feedback window timed out (apply_silent_acceptances): a bank that has not replied is taken as accepting,
 * and its open requests are accepted; a bank that replied keeps its requests open. If nothing was decided, the
 * next round opens or negotiation closes (advance_or_freeze_after_close).
 */
function expireWindow(crId) {
  const r = rollout(crId)
  if (r?.stage !== 'round_open' || !r.roundEndsAt || new Date(r.roundEndsAt).getTime() > Date.now()) return
  const at = r.roundEndsAt
  r.stage = 'round_closed'; r.roundEndsAt = null
  const silent = new Map() // request key → banks that never replied
  rowsFor(crId).forEach(row => {
    if (!PRE_CERT.includes(row.status) || row.onVersion !== r.version || row.responded) return
    row.requests.forEach(k => { if (!current(crId, k)) silent.set(k, [...(silent.get(k) || []), row.bankId]) })
    row.responded = true
  })
  silent.forEach((banks, key) => {
    banks.forEach(id => { const row = rowsFor(crId).get(id); row.requests = row.requests.filter(k => k !== key) })
    const t = topicInfo(crId, key)
    decisionsFor(crId).set(key, { key, verdict: 'accept', note: 'No reply before the window ended', version: r.version, at, banks,
      topic: t.topic, ask: t.ask, change: t.change, sent: Object.fromEntries(banks.map(id => [id, at])), reopened: [] })
  })
  if (!kitChanges(crId).length) advanceOrFreeze(r)
}

function summary(crId) {
  expireWindow(crId)
  const r = rollout(crId)
  const rows = [...rowsFor(crId).values()]
  const live = rows.filter(x => x.status !== 'withdrawn')
  const pre = live.filter(x => PRE_CERT.includes(x.status))
  const blocked = pre.filter(x => x.blocked).length
  const items = requestItems(crId)
  const requests = items.filter(x => x.kind === 'shared' || x.kind === 'single').length + lateBanks(crId).size
  const questions = items.filter(x => x.kind === 'question').length
  const behind = pre.filter(x => x.onVersion != null && x.onVersion < r.version).length
  const pending = kitChanges(crId).length
  // What you have to do next, most urgent first. null = nothing (waiting on banks, or done).
  const need = blocked ? { kind: 'blocked', text: `${blocked} blocked` }
    : r.stage === 'round_closed' ? { kind: 'ship', text: pending ? `Send v${r.version + 1}` : 'Send next version or continue' }
    : requests && r.stage !== 'frozen' ? { kind: 'decide', text: `Decide ${requests} request${requests === 1 ? '' : 's'}` }
    : questions && r.stage !== 'frozen' ? { kind: 'questions', text: `Answer ${questions} bank message${questions === 1 ? '' : 's'}` }
    : r.stage === 'not_shipped' ? { kind: 'send', text: 'Send the kit' }
    : null
  return {
    crId, title: r.title, releasedAt: r.releasedAt, version: r.version, stage: r.stage, stageLabel: STAGE[r.stage].label,
    hoursLeft: hoursLeft(r.roundEndsAt), evalPassed: r.evalPassed,
    partners: live.length, inRollout: pre.length, inCertification: live.length - pre.length,
    blocked, requests, questions, round: r.round, maxRounds: MAX_ROUNDS,
    behind, pending, need, needsYou: !!need, lastShipAt: r.ships.at(-1)?.at || null,
  }
}

const ALL_IDS = () => [...UNSHIPPED.map(u => u.id), ...CRS.map(c => c.id)]

// ── Index + header ──────────────────────────────────────────────────────────
const NEEDS = {
  blocked: (s) => s.blocked > 0,
  requests: (s) => s.requests > 0 && s.stage !== 'frozen',
  questions: (s) => s.questions > 0 && s.stage !== 'frozen',
  ship: (s) => s.stage === 'round_closed',
  send: (s) => s.stage === 'not_shipped',
}
export function listRollouts({ q = '', stage = '', needs = '', page, pageSize = 20 } = {}) {
  const n = norm(q).trim()
  let rows = ALL_IDS().map(summary).filter(s => !n || norm(s.title).includes(n))
  if (stage) rows = rows.filter(s => s.stage === stage)
  if (NEEDS[needs]) rows = rows.filter(NEEDS[needs])
  // Changes waiting on you first (most urgent kind first), then by stage.
  const needRank = { blocked: 0, ship: 1, decide: 2, questions: 3, send: 4 }
  const rank = { not_shipped: 0, round_closed: 1, round_open: 2, frozen: 3 }
  const nr = (s) => (s.need ? needRank[s.need.kind] : 9)
  rows.sort((a, b) => nr(a) - nr(b) || rank[a.stage] - rank[b.stage] || (b.blocked + b.requests) - (a.blocked + a.requests) || a.title.localeCompare(b.title))
  return wait(pageOf(rows, page, pageSize))
}

export function getRollout(crId) {
  if (!rollout(crId)) return fail('This change is not in the mock data.')
  return wait(summary(crId))
}

/** Undecided requests stay open after a manual close, and can still be decided. */
export function closeRound(crId) {
  const r = rollout(crId)
  r.stage = 'round_closed'; r.roundEndsAt = null
  rowsFor(crId).forEach(x => { if (x.onVersion === r.version) x.responded = true })
  return wait(summary(crId))
}
/** "No changes, continue" (advance-round): declines what is still undecided, then the next round or — at the cap — frozen. */
export function continueRound(crId) {
  const r = rollout(crId)
  requestItems(crId).filter(x => x.kind === 'shared' || x.kind === 'single')
    .forEach(x => decide(crId, x.key, 'reject', 'Reviewed — no kit change made this round.'))
  advanceOrFreeze(r)
  return wait(summary(crId))
}

// ── Partners tab ────────────────────────────────────────────────────────────
/** status: assignment status | 'behind' | 'blocked' | 'requests'. */
export function listRolloutPartners(crId, { q = '', status = '', page, pageSize = 20 } = {}) {
  const n = norm(q).trim()
  let rows = [...rowsFor(crId).values()].filter(x => PRE_CERT.includes(x.status)).map(x => partnerRow(crId, x))
  if (n) rows = rows.filter(x => norm(x.name).includes(n) || norm(x.orgId).includes(n))
  if (status === 'behind') rows = rows.filter(x => x.behind)
  else if (status === 'blocked') rows = rows.filter(x => x.blocked)
  else if (status === 'requests') rows = rows.filter(x => x.openRequests)
  else if (status) rows = rows.filter(x => x.status === status)
  const sev = (x) => (x.blocked ? 4 : 0) + (x.openRequests ? 2 : 0) + (x.behind ? 1 : 0)
  rows.sort((a, b) => sev(b) - sev(a) || PRE_CERT.indexOf(a.status) - PRE_CERT.indexOf(b.status) || a.name.localeCompare(b.name))
  return wait(pageOf(rows, page, pageSize))
}

export function removePartner(crId, bankId) {
  const m = rowsFor(crId)
  if (m.get(bankId)?.status !== 'assigned') return fail('Only partners that have not received the kit can be removed.')
  m.delete(bankId)
  return wait({ ok: true })
}

// ── Negotiation tab ─────────────────────────────────────────────────────────
const AUTO = [
  // Counter-proposals the classifier settled against the BRD on its own (auto_disposition).
  ['Kickoff three days later', 'Accepted automatically · within BRD tolerance'],
  ['Skip the additional factor below $200', 'Rejected automatically · conflicts with BRD R2'],
  ['Extend the test window by two days', 'Accepted automatically · within BRD tolerance'],
  ['Raise the daily limit to $100,000', 'Rejected automatically · conflicts with BRD R3'],
  ['Settle the first week on T+1', 'Rejected automatically · conflicts with BRD R1'],
]

/**
 * The Negotiation tab. Decided rows carry who they were sent to and, for a counter-offer, each
 * bank's answer. There is no undo: a decision is on its way to the banks the moment it is made.
 */
export function listRequests(crId) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  const open = r.stage === 'not_shipped' ? [] : requestItems(crId)
  const late = lateBanks(crId)
  const decided = [...decisionsFor(crId).values()].filter(d => d.version === r.version).sort((a, b) => b.at.localeCompare(a.at))
    .map(d => {
      const answers = { agreed: 0, declined: 0, waiting: 0 }
      if (d.verdict === 'modify') d.banks.forEach(id => { answers[responseOf(d, id)]++ })
      return {
        key: d.key, verdict: d.verdict, note: d.note, at: d.at, topic: d.topic, count: d.banks.length,
        counter: d.key.startsWith('counter:'),
        answers: d.verdict === 'modify' ? answers : null,
        late: bankList(late.get(d.key) || []),
      }
    })
  const auto = r.stage === 'not_shipped' ? [] : AUTO.slice(0, 2 + Math.floor(h01(`${crId}:auto`) * 4))
    .map(([topic, how], i) => ({ key: `auto${i}`, topic, how, count: 1 + Math.floor(h01(`${crId}:auto${i}`) * 9) }))
  return wait({ version: r.version, stage: r.stage, canDecide: r.stage === 'round_open' || r.stage === 'round_closed', open, decided, auto })
}

/** verdict: accept | modify | reject | resolve (blockers) | answer (questions). Re-deciding a decided key applies it to late banks. */
export function decideRequest(crId, key, verdict, note, by) {
  if (key.startsWith('blocker:') && !note?.trim()) return fail('Give the bank a reason for marking the blocker resolved')
  decide(crId, key, verdict, note, undefined, by)
  return wait({ ok: true })
}

/** The Decisions tab: a read-only tally (shape of the live /rollouts/{id}/decisions). Decisions are made in conversations. */
export function getDecisions(crId) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  const open = r.stage === 'not_shipped' ? [] : requestItems(crId)
  const decided = []
  const waitingOnPartners = []
  ;[...decisionsFor(crId).values()].filter(d => d.version === r.version).forEach(d => d.banks.forEach(id => {
    const bank = { id, name: BANK_BY_ID[id]?.name || id, orgId: '' }
    decided.push({ key: `${d.key}:${id}`, group: d.banks.length > 1 ? d.key : null, groupTopic: d.topic, bank, convId: `${crId}:${id}`,
      topic: d.topic, verdict: d.verdict, note: d.note, by: 'You', at: d.sent[id] || d.at, fromChat: false, intoKit: d.verdict !== 'reject' })
    if (d.verdict === 'modify' && responseOf(d, id) === 'waiting') waitingOnPartners.push({ key: `offer:${d.key}:${id}`, bank, convId: `${crId}:${id}`, terms: d.note || '', at: d.sent[id] || d.at, deadline: r.roundEndsAt })
  }))
  decided.sort((a, b) => b.at.localeCompare(a.at))
  const groups = [...new Set(decided.filter(d => d.group).map(d => d.group))].map(g => {
    const rows = decided.filter(d => d.group === g)
    const verdicts = {}
    rows.forEach(d => { verdicts[d.verdict] = (verdicts[d.verdict] || 0) + 1 })
    return { key: g, topic: rows[0].groupTopic, verdicts, rows }
  })
  const auto = r.stage === 'not_shipped' ? [] : AUTO.slice(0, 2 + Math.floor(h01(`${crId}:auto`) * 4))
    .map(([topic, how], i) => ({ key: `auto${i}`, topic, how, count: 1 + Math.floor(h01(`${crId}:auto${i}`) * 9) }))
  return wait({
    version: r.version, stage: r.stage,
    counts: { waitingOnYou: open.reduce((n, x) => n + (x.count || 1), 0), waitingOnPartners: waitingOnPartners.length, decided: decided.length },
    decided, waitingOnPartners, groups, auto, next: ['not_shipped', 'frozen'].includes(r.stage) ? [] : kitChanges(crId),
  })
}

/** What the next version changes: accepted and counter-offered requests (per-bank exceptions are not kit changes). */
function kitChanges(crId) {
  const r = rollout(crId)
  return [...decisionsFor(crId).values()]
    .filter(d => d.version === r.version && d.verdict !== 'reject' && !d.key.startsWith('counter:'))
    .map(d => ({ key: d.key, change: d.verdict === 'modify' ? `${d.change} (${d.note})` : d.change, banks: d.banks.length }))
}

// ── Kit & versions tab ──────────────────────────────────────────────────────
export function getKitOverview(crId) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  return wait({
    version: r.version, stage: r.stage,
    ships: [...r.ships].reverse(),
    next: r.stage === 'not_shipped' || r.stage === 'frozen' ? [] : kitChanges(crId),
  })
}

// ── Negotiation › Rules (BRD requirements) ──────────────────────────────────
export function getRules(crId) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  return wait({ rules: rulesFor(crId), editable: r.stage !== 'frozen' })
}

/** patch: { mandatory?, tol? } */
export function updateRule(crId, id, patch) {
  const rule = rulesFor(crId).find(x => x.id === id)
  if (!rule) return fail('Rule not found')
  if ('mandatory' in patch) rule.mandatory = !!patch.mandatory
  if ('tol' in patch) rule.tol = Math.max(0, Number(patch.tol) || 0)
  return wait({ ok: true })
}

export function deleteRule(crId, id) {
  const rules = rulesFor(crId)
  RULES.set(crId, rules.filter(x => x.id !== id))
  return wait({ ok: true })
}

export function addRule(crId, text) {
  const rules = rulesFor(crId)
  rules.push({ id: `u${Date.now()}`, text: text.trim(), source: 'Added by you', mandatory: true, why: null })
  return wait({ ok: true })
}

/** Re-reads the BRD (brd_requirements generate): adds what is missing, skips what is already here. */
export function generateRules(crId) {
  const rules = rulesFor(crId)
  const have = new Set(rules.map(x => x.id))
  const added = BRD_RULES.filter(x => !have.has(x.id)).map(x => ({ ...x }))
  rules.push(...added)
  return wait({ added: added.length }, 900)
}

// ── Communicate: items ──────────────────────────────────────────────────────
export const KIT_DOC_GROUP = {
  product_note: 'Documents', product_deck: 'Documents', faq: 'Documents', circular: 'Documents',
  tsd: 'Specs', xsd: 'Specs', manifest: 'Specs',
  cert_test_cases: 'Test assets',
  promo_video: 'Media', explainer_video: 'Media', prototype_screens: 'Media',
}
export const KIT_GROUP_ORDER = ['Documents', 'Specs', 'Test assets', 'Media', 'Other']

export function getShipManifest(crId, version) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  const v = Number(version) || r.version
  const items = Object.keys(KIT_DOC_LABEL).map(doc_type => {
    const k = `${crId}:${doc_type}`
    const missing = ['promo_video', 'explainer_video'].includes(doc_type) ? h01(k) < 0.7 : h01(k) < 0.05
    const override = !missing && (doc_type === 'circular' || h01(`${k}:ov`) < 0.1)
    return {
      doc_type,
      generated: missing || override ? null : { version: doc_type === 'prototype_screens' ? Math.max(1, v - 1) : v },
      override: override ? { filename: `${doc_type}_final.${doc_type === 'circular' ? 'pdf' : 'docx'}`, size_bytes: 40_000 + Math.floor(h01(`${k}:sz`) * 900_000) } : null,
      size_bytes: 20_000 + Math.floor(h01(`${k}:size`) * 2_000_000),
    }
  })
  let changed = null
  if (v > r.version) {
    const acc = kitChanges(crId)
    changed = acc.length ? acc.map(d => d.change).join('; ') + '.' : 'No accepted changes — same content, new version.'
  } else if (r.version > 1) {
    changed = (r.ships.find(s => s.version === v)?.changes || []).join('; ') || null
  }
  return wait({ version: v, latest: r.version, items, whatChanged: changed, evalPassed: r.evalPassed })
}

// ── Communicate: partners ───────────────────────────────────────────────────
function enrich(crId, p) {
  const row = rowsFor(crId).get(p.id)
  return { ...p, assigned: !!row && row.status !== 'withdrawn', withdrawn: row?.status === 'withdrawn', onVersion: row?.onVersion ?? null }
}

/** Typeahead: name / org id. Empty query → nothing (there is no sensible "top 20" of 1,000). */
export function searchPartners({ q = '', crId, limit = 20 } = {}) {
  const n = norm(q).trim()
  if (!n) return wait({ items: [], total: 0 }, 120)
  const rows = PARTNERS.filter(p => p.status === 'active' && (norm(p.name).includes(n) || norm(p.orgId).includes(n)))
    .sort((a, b) => (norm(b.orgId).startsWith(n) || norm(b.name).startsWith(n)) - (norm(a.orgId).startsWith(n) || norm(a.name).startsWith(n)) || a.name.localeCompare(b.name))
  return wait({ items: rows.slice(0, Math.min(limit, 20)).map(p => enrich(crId, p)), total: rows.length }, 140)
}

/**
 * Partner directory for the Who step. show: 'new' (not on this change) | 'behind' (on it, without
 * kit vN) | 'assigned' | 'all' | 'selected' (only `ids`). Inactive partners never appear; partners
 * that withdrew appear with `withdrawn` so the UI can show why they cannot be ticked.
 */
function directoryRows(crId, { q = '', type = '', show = 'new', version, ids = [] } = {}) {
  const r = rollout(crId)
  const v = Number(version) || r.version
  const n = norm(q).trim()
  const want = show === 'selected' ? new Set(ids) : null
  return PARTNERS
    .filter(p => p.status === 'active' && (!type || p.type === type) && (!n || norm(p.name).includes(n) || norm(p.orgId).includes(n)))
    .map(p => enrich(crId, p))
    .filter(p => {
      if (want) return want.has(p.id)
      if (show === 'new') return !p.assigned && !p.withdrawn
      if (show === 'assigned') return p.assigned
      if (show === 'behind') return p.assigned && p.onVersion !== v
      return true
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export function browsePartners(crId, opts = {}) {
  return wait(pageOf(directoryRows(crId, opts), opts.page, opts.pageSize), 140)
}

/** Every id the current filter matches — "Select all N matching". */
export function matchingPartnerIds(crId, opts = {}) {
  return wait(directoryRows(crId, opts).filter(p => !p.withdrawn).map(p => p.id), 120)
}

/** Counts behind the "Showing" menu, under the current search and type. */
export function directoryCounts(crId, { version, q, type } = {}) {
  const base = { version, q, type }
  return wait({
    new: directoryRows(crId, { ...base, show: 'new' }).length,
    behind: directoryRows(crId, { ...base, show: 'behind' }).length,
    assigned: directoryRows(crId, { ...base, show: 'assigned' }).length,
    all: directoryRows(crId, { ...base, show: 'all' }).length,
  }, 100)
}

/** "Paste a list": org ids or exact names, one per line or comma-separated. */
export function resolvePartnerList(crId, text) {
  const tokens = String(text || '').split(/[\n,;\t]+/).map(s => s.trim()).filter(Boolean)
  const m = rowsFor(crId)
  const matched = []; const excluded = []
  tokens.forEach(t => {
    const p = PARTNERS.find(x => norm(x.orgId) === norm(t) || norm(x.name) === norm(t))
    if (!p) excluded.push({ id: `nf:${t}`, name: t, orgId: '', reason: 'Not found' })
    else if (p.status !== 'active') excluded.push({ id: p.id, name: p.name, orgId: p.orgId, reason: 'Inactive partner' })
    else if (m.get(p.id)?.status === 'withdrawn') excluded.push({ id: p.id, name: p.name, orgId: p.orgId, reason: 'Withdrew from this change' })
    else matched.push(p.id)
  })
  return wait({ ids: [...new Set(matched)], excluded }, 180)
}

/** fresh = not on this change (gets assigned); resend = already on it; already = already has this exact version. */
export function selectionSummary(crId, ids, version) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  const v = Number(version) || r.version
  const m = rowsFor(crId)
  const byType = { bank: 0, psp: 0, tpap: 0 }
  let fresh = 0; let already = 0
  ids.forEach(id => {
    const p = PARTNER_BY_ID[id]; if (!p) return
    byType[p.type]++
    const row = m.get(id)
    if (!row) fresh++
    else if (row.onVersion === v) already++
  })
  return wait({ total: ids.length, fresh, resend: ids.length - fresh, already, byType }, 100)
}

/** The chosen partners, newest first, paged. group: 'new' | 'resend' | '' (all). */
export function pickedPartners(crId, ids, { group = '', q = '', page, pageSize = 20 } = {}) {
  const m = rowsFor(crId)
  const n = norm(q).trim()
  const rows = [...ids].reverse().map(id => PARTNER_BY_ID[id]).filter(Boolean)
    .filter(p => !group || (group === 'new') === !m.has(p.id))
    .filter(p => !n || norm(p.name).includes(n) || norm(p.orgId).includes(n))
    .map(p => enrich(crId, p))
  return wait(pageOf(rows, page, pageSize), 80)
}

// ── Communicate: send (async job, per-partner result) ───────────────────────
const JOBS = new Map()
let jobSeq = 0

export function startShip(crId, { partnerIds, version, docTypes, by = 'You' }) {
  const r = rollout(crId)
  if (!r) return fail('This change is not in the mock data.')
  if (!partnerIds?.length || !docTypes?.length) return fail('Pick at least one item and one partner.')
  const id = `ship-${++jobSeq}`
  const retry = JOBS.size > 0 && [...JOBS.values()].some(j => j.crId === crId && j.results?.some(x => x.status === 'failed'))
  const results = partnerIds.map(pid => ({
    partnerId: pid, name: PARTNER_BY_ID[pid]?.name, orgId: PARTNER_BY_ID[pid]?.orgId,
    status: !retry && h01(`${id}:${pid}`) < 0.01 ? 'failed' : 'sent',
    reason: null,
  }))
  results.forEach(x => { if (x.status === 'failed') x.reason = h01(`${id}:${x.partnerId}:why`) < 0.5 ? 'Partner endpoint timed out' : 'Signature rejected by partner' })
  JOBS.set(id, { id, crId, version: Number(version) || r.version, docTypes, by, results, startedAt: Date.now(), durationMs: Math.min(4000, 600 + partnerIds.length * 6), applied: false })
  return wait({ jobId: id, total: partnerIds.length }, 150)
}

function applyJob(j) {
  if (j.applied) return
  j.applied = true
  const r = rollout(j.crId)
  const m = rowsFor(j.crId)
  const now = new Date().toISOString()
  j.results.filter(x => x.status === 'sent').forEach(x => {
    const row = m.get(x.partnerId)
    if (!row) m.set(x.partnerId, { bankId: x.partnerId, status: 'received', onVersion: j.version, responded: false, requests: [], questions: [], blocked: null, receivedAt: now, kickoffAt: null, updatedAt: now, isNew: true })
    else {
      if (row.status === 'assigned') row.status = 'received'
      // Undecided requests carry into the next round; a declined counter-offer is settled by the new version.
      if (j.version > (row.onVersion || 0)) row.requests = row.requests.filter(k => !k.startsWith('counter:'))
      row.onVersion = j.version; row.responded = false; row.receivedAt = now; row.updatedAt = now
    }
  })
  let changes = []
  if (j.version > r.version) {
    changes = kitChanges(j.crId).map(d => d.change)
  }
  if (j.version > r.version || r.stage === 'not_shipped') {
    r.version = j.version
    if (j.version > MAX_ROUNDS) {
      // A version above the round cap is the final kit: negotiation closes on ship.
      r.stage = 'frozen'; r.roundEndsAt = null
    } else {
      r.round = j.version
      r.stage = 'round_open'
      r.roundEndsAt = new Date(Date.now() + 24 * 3_600_000).toISOString()
    }
  }
  const sent = j.results.filter(x => x.status === 'sent').length
  const last = r.ships.at(-1)
  if (last && last.version === j.version && last.by === j.by && Date.now() - new Date(last.at).getTime() < 600_000) last.partners += sent
  else r.ships.push({ version: j.version, at: now, by: j.by, partners: sent, items: j.docTypes.length, changes })
}

export function getShipJob(jobId) {
  const j = JOBS.get(jobId)
  if (!j) return fail('Unknown send')
  const frac = Math.min(1, (Date.now() - j.startedAt) / j.durationMs)
  const done = frac >= 1
  if (done) applyJob(j)
  const n = Math.floor(j.results.length * frac)
  const seen = j.results.slice(0, n)
  return wait({
    jobId, total: j.results.length, processed: n, done, version: j.version,
    sent: seen.filter(x => x.status === 'sent').length,
    failed: done ? j.results.filter(x => x.status === 'failed') : [],
  }, 60)
}

export { minsAgo }

// ── Conversations (read by conversationApi) ─────────────────────────────────
/** Every (change, bank) pair with negotiation traffic, and whether it is waiting on the authority. Sync. */
export function conversationIndex() {
  const out = []
  ALL_IDS().forEach(crId => {
    const r = rollout(crId)
    if (r.stage === 'not_shipped') return
    const answered = new Set(answersFor(crId).map(a => a.bankId))
    const decidedFor = new Set(); decisionsFor(crId).forEach(d => d.banks.forEach(id => decidedFor.add(id)))
    rowsFor(crId).forEach(row => {
      const pre = PRE_CERT.includes(row.status)
      const open = pre && (row.questions.length || row.blocked || row.requests.length)
      if (open || answered.has(row.bankId) || decidedFor.has(row.bankId)) {
        out.push({ crId, bankId: row.bankId, waiting: !!(pre && (row.questions.length || row.blocked || row.requests.length)) })
      }
    })
  })
  return out
}

/** What the negotiation side knows about one bank on one change, for building its timeline. Sync. */
export function conversationSeed(crId, bankId) {
  const r = rollout(crId)
  const row = r && rowsFor(crId).get(bankId)
  if (!row) return null
  requestItems(crId) // settles counter-offer answers that are due
  const got = r.ships.filter(s => s.version <= (row.onVersion || 0))
  const t0 = got.length ? new Date(got.at(-1).at).getTime() : Date.now()
  const askedAt = (k, i) => new Date(Math.min(Date.now() - 60_000, t0 + (2 + i * 3 + h01(`${bankId}:${k}`) * 20) * 3_600_000)).toISOString()
  const requests = []
  decisionsFor(crId).forEach(d => {
    if (!d.banks.includes(bankId)) return
    const t = topicInfo(crId, d.key)
    requests.push({ key: d.key, topic: t.topic, ask: t.ask, askedAt: askedAt(d.key, requests.length), decision: {
      verdict: d.verdict, note: d.note, at: d.sent?.[bankId] || d.at, answer: d.verdict === 'modify' ? responseOf(d, bankId) : null,
      current: d.version === r.version,
    } })
  })
  row.requests.forEach(k => {
    const t = topicInfo(crId, k)
    requests.push({ key: k, topic: t.topic, ask: t.ask, askedAt: askedAt(k, requests.length), decision: null, late: !!current(crId, k) })
  })
  const questions = [
    ...row.questions.map(qi => ({ key: `question:${bankId}:${qi}`, qi, ...QUESTIONS[qi], askedAt: askedAt(`q${qi}`, 1), answer: null })),
    ...answersFor(crId).filter(a => a.bankId === bankId).map(a => ({ key: `question:${bankId}:${a.qi}`, qi: a.qi, ...QUESTIONS[a.qi], askedAt: askedAt(`q${a.qi}`, 1), answer: a })),
  ]
  const ships = got.map(s => ({ version: s.version, at: s.at }))
  return {
    crId, bankId, title: r.title, version: r.version, stage: r.stage, status: row.status, onVersion: row.onVersion,
    preCert: PRE_CERT.includes(row.status), ships, requests, questions,
    blocked: PRE_CERT.includes(row.status) ? row.blocked : null, blockedAt: askedAt('blk', 0),
  }
}

/** A reply to a bank question, from the conversation or the Negotiation tab — one record either way. */
export function answerQuestion(crId, key, text, by = 'You') {
  decide(crId, key, 'answer', text, undefined, by)
  return wait({ ok: true }, 120)
}

// ── Dashboard: what Partner rollout needs from the Product Owner ────────────
/** One row per change waiting on you, its reasons most urgent first. cr narrows to one change. */
export function rolloutNeeds({ cr } = {}) {
  const rows = []
  ALL_IDS().filter(id => !cr || id === cr).forEach(crId => {
    const s = summary(crId)
    const items = requestItems(crId)
    const asks = items.filter(x => x.kind === 'shared' || x.kind === 'single').length + lateBanks(crId).size
    const questions = items.filter(x => x.kind === 'question').length
    const out = []
    if (s.blocked) out.push({ kind: 'blocked', n: s.blocked, text: `${s.blocked} partner${s.blocked === 1 ? '' : 's'} blocked`, tab: 'negotiation' })
    if (s.stage !== 'frozen' && asks) out.push({ kind: 'decide', n: asks, text: `${asks} negotiation request${asks === 1 ? '' : 's'} to decide`, tab: 'negotiation' })
    if (s.stage !== 'frozen' && questions) out.push({ kind: 'questions', n: questions, text: `${questions} bank question${questions === 1 ? '' : 's'} waiting for a reply`, tab: 'negotiation' })
    if (s.stage === 'round_closed') out.push({ kind: 'ship', n: 1, text: 'Feedback window closed — send the next version or continue', tab: 'kit' })
    if (s.stage === 'not_shipped') out.push({ kind: 'send', n: 1, text: 'Not sent to any partner yet', tab: null })
    if (out.length) rows.push({ crId, title: s.title, items: out })
  })
  const rank = { blocked: 0, ship: 1, decide: 2, questions: 3, send: 4 }
  rows.sort((a, b) => rank[a.items[0].kind] - rank[b.items[0].kind] || a.title.localeCompare(b.title))
  return wait({ rows, total: rows.length }, 140)
}
