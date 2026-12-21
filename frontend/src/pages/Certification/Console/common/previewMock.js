// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Mock data for the certification console (mock mode).
 *
 * Every field maps to something the platform or its test database actually stores:
 *   certification = change_partner_assignments (CR × partner), keyed by cflow_id
 *   bank          = partner_agents + partner_identities (name, org_id, roles)
 *   test pack     = a subset of the test-case catalogue, test group = a catalogue group
 *   outcome       = cert_case_outcomes (status, reporter), switch legs = the switch transaction log
 * There is deliberately NO short cert id, owner, sim-bank flag or per-subset window.
 *
 * Scale is realistic on purpose (1,000 banks, 3,000 certifications, 2,795-case
 * catalogue, packs up to ~500 cases) so list designs are judged at worst case.
 * Case-level rows are materialised lazily per (certification, round).
 * Deterministic: seeded PRNG, so reviewers can refer to "RE_3 at Olive Bank".
 */
import { FLOW_STEPS } from './glossary'
import { SELECTABLE_PARTNER_TYPES } from '../../../../lib/partnerTypes'

let seed = 20261210
const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646 }
const pick = (a) => a[Math.floor(rnd() * a.length)]
const between = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1))
const hex = (n) => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join('')
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-${pick(['8', '9', 'a', 'b'])}${hex(3)}-${hex(12)}`

/** Stable [0,1) hash of a string — per-key randomness that doesn't depend on call order. */
export function h01(str) {
  let h = 2166136261
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) }
  return ((h >>> 0) % 1000003) / 1000003
}
const hpick = (key, a) => a[Math.floor(h01(key) * a.length)]

export const NOW = Date.now()
const minsAgo = (m) => new Date(NOW - m * 60_000).toISOString()
const daysAgo = (d) => minsAgo(d * 1440)

// ── Test-case catalogue — 53 groups, 2,795 cases ─────────
const KNOWN_GROUPS = [
  { group: 'ORIG_PROVIDER', prefix: 'PR', api: 'ReqTransfer', count: 314 },
  { group: 'VOUCHER', prefix: 'VO', api: 'ReqVoucher', count: 289 },
  { group: 'META_API', prefix: 'MT', api: 'ReqListProvider', count: 220 },
  { group: 'RECV_PROVIDER', prefix: 'PE', api: 'ReqTransfer', count: 181 },
  { group: 'SENDER', prefix: 'RE', api: 'ReqTransfer', count: 94 },
  { group: 'RECEIVER', prefix: 'RV', api: 'ReqTransfer', count: 71 },
  { group: 'MANDATE', prefix: 'MA', api: 'ReqMandate', count: 88 },
  { group: 'VERIFY_USER', prefix: 'VU', api: 'ReqValAdd', count: 24 },
  { group: 'COMPLIANCE_BANK', prefix: 'CB', api: 'ReqChkTxn', count: 31 },
]
const OTHER_GROUPS = [
  'ISSUER', 'ACQUIRER', 'WALLET_LITE', 'LITE_X', 'AUTOPAY', 'IPO_MANDATE', 'CARDLESS_CASH', 'CREDIT_LINE', 'CARD_CREDIT', 'PREPAID_WALLET', 'DELEGATE',
  'MULTISIG', 'REGMOB', 'SET_PIN', 'BAL_ENQ', 'LIST_ACCOUNT', 'OTP', 'VAE', 'CHK_TXN', 'REVERSAL', 'REFUND', 'COLLECT',
  'INTENT', 'QR_STATIC', 'QR_DYNAMIC', 'CROSS_BORDER', 'NON_RESIDENT', 'APP_PROVIDER', 'FIR', 'HBT', 'TXN_CONFIRM', 'RISK_SCORE', 'MERCHANT_LIMITS',
  'PURPOSE_CODE', 'MOBILE_ALIAS', 'MAPPER', 'ONE_TIME_MANDATE', 'RECURRING_MANDATE', 'SPLIT_PAY', 'CASH_POINT', 'ID_OTP', 'DEBIT_CARD_PIN', 'ACCOUNT_AGGREGATOR', 'OFFLINE_PAY',
]
const API_BY_HINT = [
  ['MANDATE', 'ReqMandate'], ['PIN', 'ReqSetCre'], ['BAL', 'ReqBalEnq'], ['LIST', 'ReqListAccount'], ['OTP', 'ReqOtp'],
  ['REGMOB', 'ReqRegMob'], ['CHK', 'ReqChkTxn'], ['VAE', 'ReqValAdd'], ['HBT', 'ReqHbt'], ['DELEGATE', 'ReqDelegateAuth'],
  ['MAPPER', 'ReqMapperAdd'], ['CONFIRM', 'ReqTxnConfirmation'], ['VOUCHER', 'ReqVoucher'],
]

const GROUPS = (() => {
  const out = KNOWN_GROUPS.map(g => ({ ...g }))
  const knownTotal = out.reduce((s, g) => s + g.count, 0)
  const weights = OTHER_GROUPS.map(() => 0.4 + rnd())
  const wsum = weights.reduce((a, b) => a + b, 0)
  const remaining = 2795 - knownTotal
  const used = new Set(out.map(g => g.prefix))
  let assigned = 0
  OTHER_GROUPS.forEach((name, i) => {
    const count = i === OTHER_GROUPS.length - 1 ? remaining - assigned : Math.max(4, Math.round((weights[i] / wsum) * remaining))
    assigned += count
    const words = name.split('_')
    let prefix = words.length > 1 ? words.map(w => w[0]).join('') : name.slice(0, 3)
    while (used.has(prefix)) prefix += 'X'
    used.add(prefix)
    const api = (API_BY_HINT.find(([hint]) => name.includes(hint)) || [null, 'ReqTransfer'])[1]
    out.push({ group: name, prefix, api, count })
  })
  return out
})()
export const GROUP_NAMES = GROUPS.map(g => g.group).sort()
const GROUP_BY = Object.fromEntries(GROUPS.map(g => [g.group, g]))

const DESC = {
  SENDER: [
    'Debit where the payer uses a virtual address and the payee is an account address. The sending bank debits and responds success (00).',
    'The sending bank receives a ReqTransfer debit with an incorrect PIN and must decline with the mapped response code.',
    'Debit where the payer account has insufficient funds; the sending bank must decline with Z9.',
    'Purpose code 59 debit under full delegation; the sending bank validates the delegate extent before debiting.',
    'Debit on a frozen account; the sending bank declines and no reversal is expected.',
  ],
  RECEIVER: [
    'Credit where the receiving account is valid and active. The receiving bank credits and responds success.',
    'Credit to a closed account; the receiving bank responds account-closed and the switch reverses the debit.',
    'Credit with a mismatched branch code; the receiving bank declines and the reversal flow runs.',
  ],
  ORIG_PROVIDER: [
    'Transfer where the payer and payee both use virtual addresses. Fraud scoring returns a low risk score; success.',
    'The originating provider sends ReqTransfer with initiationMode 18, purpose 12, merchant category 6013; amount in multiples of 100.',
    'The originating provider approves a collect request raised by the receiving provider.',
  ],
  RECV_PROVIDER: [
    'Collect where the receiving provider initiates ReqTransfer with initiationMode 11 and purpose 14.',
    'Collect that expires before approval; the switch responds with the expiry code.',
  ],
  MANDATE: [
    'Create mandate with risk-score propagation; the originating provider forwards riskScore in the mandate request.',
    'Pause mandate initiated by the payer; issuer validates the mandate state first.',
    'Revoke mandate where the risk score is above threshold; expect a decline with the risk code.',
  ],
}
const GENERIC_DESC = [
  (g, api) => `${api} success path for ${g.replace(/_/g, ' ').toLowerCase()}; the bank responds 00 within the SLA.`,
  (g, api) => `${api} with a missing mandatory tag; the switch expects the schema-validation decline.`,
  (g, api) => `${api} where the bank times out; the switch marks the transaction deemed and a ReqChkTxn follows.`,
  (g, api) => `${api} with a duplicate message id; the bank must reject the replay.`,
  (g) => `Negative case for ${g.replace(/_/g, ' ').toLowerCase()}: an expired credential must be declined.`,
]
const STEPS = [
  'Payer initiates the request and sends it to the switch.',
  'The switch validates the request and routes it to the bank under test.',
  'The bank processes the request and sends the response.',
  'The switch validates the response code against the expected code.',
  'The switch sends the final response to the initiator and a confirmation to the counterparty.',
]
const RC_FAIL = ['ZM', 'Z9', 'XY', 'U30', 'ZH', 'YE', 'U16', 'BT', 'QM', 'XB']

export const CATALOGUE = []
export const CATALOGUE_BY_NAME = {}
GROUPS.forEach(g => {
  for (let i = 1; i <= g.count; i++) {
    const name = `${g.prefix}_${i}`
    const success = i === 1 || h01(`${name}:ok`) < 0.55
    const rc = success ? '00' : hpick(`${name}:rc`, RC_FAIL)
    const descs = DESC[g.group]
    const description = descs ? descs[(i - 1) % descs.length] : GENERIC_DESC[(i - 1) % GENERIC_DESC.length](g.group, g.api)
    const c = {
      name,
      group: g.group,
      apiName: g.api,
      type: rc === '00' ? 'POSITIVE' : 'NEGATIVE',
      initiatedBy: h01(`${name}:i`) < 0.78 ? 'AUTHORITY' : 'BANK',
      rc,
      upirc: rc === '00' ? '00' : hpick(`${name}:urc`, ['U30', 'U16', 'ZM', rc]),
      version: hpick(`${name}:v`, ['2.0', '2.0', '2.1', '2.2']),
      status: 'ENABLE',
      dependency: i > 3 && h01(`${name}:dep`) < 0.2 ? `${g.prefix}_1` : '',
      description,
      steps: STEPS.map((s, k) => `${k + 1}. ${s}`).join('\n'),
      notes: h01(`${name}:n`) < 0.5 ? 'Amount must be in multiples of 100 and at most 5000.' : '',
    }
    if (name === 'RE_3') { c.rc = 'Z9'; c.upirc = 'Z9'; c.type = 'NEGATIVE' }
    CATALOGUE.push(c)
    CATALOGUE_BY_NAME[name] = c
  }
})

// ── Banks / partners (partner_agents + partner_identities) — 1,000 ───────────
const WORDS = ['Amber', 'Banyan', 'Cedar', 'Coral', 'Delta', 'Ember', 'Falcon', 'Garnet', 'Harbor', 'Indigo', 'Jasmine', 'Kestrel',
  'Lotus', 'Maple', 'Neem', 'Opal', 'Pearl', 'Quartz', 'Ruby', 'Saffron', 'Teak', 'Umber', 'Vista', 'Willow', 'Zenith', 'Aster',
  'Birch', 'Cobalt', 'Dune', 'Elm', 'Fern', 'Glacier', 'Hazel', 'Ivory', 'Juniper', 'Kite', 'Lagoon', 'Meadow', 'Nimbus', 'Orchid',
  'Pine', 'Quill', 'River', 'Sable', 'Tulip', 'Unity', 'Velvet', 'Wren', 'Yarrow', 'Zephyr', 'Acacia', 'Bamboo', 'Comet', 'Dawn',
  'Echo', 'Flint', 'Grove', 'Haven', 'Iris', 'Jade']
const SUFFIX = ['Bank', 'Co-operative Bank', 'Rural Bank', 'Small Finance Bank', 'Digital Bank', 'Urban Co-op Bank', 'Mercantile Bank', 'Pay']
const PLACES = ['', 'Valley ', 'Coast ']
// Role keys come from the shared registry vocabulary (lib/partnerTypes.js), in its declared order.
const [ORIG, RECV, SEND, RCVR] = SELECTABLE_PARTNER_TYPES
const ROLE_SETS = [[SEND, RCVR], [SEND, RCVR, ORIG, RECV], [ORIG, RECV], [SEND, RCVR, ORIG]]

export const BANKS = []
export const BANK_BY_ID = {}
const usedOrg = new Set()
for (let i = 0; i < 1000; i++) {
  let name, orgId, handle
  if (i === 0) { name = 'Olive Bank'; orgId = 'OLV101'; handle = '@olive' } else {
    const w = WORDS[i % WORDS.length]
    const s = SUFFIX[Math.floor(i / WORDS.length) % SUFFIX.length]
    const p = PLACES[Math.floor(i / (WORDS.length * SUFFIX.length)) % PLACES.length]
    name = `${w} ${p}${s}`
    let n = 100 + (i % 900)
    orgId = `${w.slice(0, 3).toUpperCase()}${n}`
    while (usedOrg.has(orgId)) { n = (n + 7) % 900 + 100; orgId = `${w.slice(0, 3).toUpperCase()}${n}` }
    handle = `@${w.toLowerCase()}${p ? p.trim().toLowerCase()[0] : ''}${s === 'Pay' ? 'pay' : ''}`
  }
  usedOrg.add(orgId)
  const kind = name.endsWith(' Pay') ? 'psp' : 'bank'
  const b = {
    id: i === 0 ? '139b79f4-5d0e-4c2a-9f61-0be1c7a4d201' : uuid(),
    idx: i,
    name,
    orgId,
    bankCode: orgId.slice(0, 3),
    handle,
    kind,
    roles: kind === 'psp' ? [ORIG, RECV] : ROLE_SETS[i % ROLE_SETS.length],
  }
  BANKS.push(b)
  BANK_BY_ID[b.id] = b
}

// ── Change requests + their test packs (cert_notification_scope) ─────────────
const pack = (name, groups) => ({ name, groups })
const CR_SPECS = [
  { title: 'Small-value wallet autopay', banks: 1000, maturity: 0.45, packs: [pack('Subset-SENDER', { SENDER: 40 }), pack('Subset-ORIG-PROVIDER', { ORIG_PROVIDER: 314, RECV_PROVIDER: 181 }), pack('Subset-AUTOPAY', { AUTOPAY: 40, WALLET_LITE: 30 })] },
  { title: 'Risk Score Propagation for Mandates', banks: 600, maturity: 0.7, packs: [pack('Subset-MANDATE-RISKSCORE-ISS', { MANDATE: 48, RISK_SCORE: 20 }), pack('Subset-MANDATE-RISKSCORE-ACQ', { MANDATE: 30 })] },
  { title: 'Prepaid Wallet Version-Based Validation', banks: 400, maturity: 0.6, packs: [pack('Subset-WALLET-VERSION', { PREPAID_WALLET: 40 })] },
  { title: 'Registration for Multi-Signatory accounts', banks: 300, maturity: 0.55, packs: [pack('Subset-MULTISIG-REGMOB-ISS', { MULTISIG: 30, REGMOB: 25 }), pack('Subset-MULTISIG-REGMOB-ACQ', { REGMOB: 20 })] },
  { title: 'Enhanced Transaction Limits by Merchant Category', banks: 200, maturity: 0.8, packs: [pack('Subset-ENHANCED-TXN-LIMITS', { MERCHANT_LIMITS: 40, SENDER: 20 })] },
  { title: 'Purpose Code 59 for Full Delegation', banks: 150, maturity: 0.5, packs: [pack('Subset-DELEGATE-PURPOSE-59', { DELEGATE: 30, PURPOSE_CODE: 15 })] },
  { title: 'Delegate Role in Transaction Confirmation', banks: 100, maturity: 0.4, packs: [pack('Subset-DELEGATE-TXNCNF-ROLE', { TXN_CONFIRM: 25, DELEGATE: 10 })] },
  { title: 'Credit Line on Cardless Cash Withdrawal', banks: 80, maturity: 0.3, packs: [pack('Subset-CARDLESS-CASH', { CARDLESS_CASH: 40, CREDIT_LINE: 30 })] },
  { title: 'Credit Card on Instant Transfers', banks: 60, maturity: 0.85, packs: [pack('Subset-CARD-CREDIT', { CARD_CREDIT: 50 })] },
  { title: 'Cross-border transfers for non-resident accounts', banks: 40, maturity: 0.25, packs: [pack('Subset-CROSS-BORDER', { CROSS_BORDER: 35, NON_RESIDENT: 20 })] },
  { title: 'Prepaid Voucher v2', banks: 30, maturity: 0.6, packs: [pack('Subset-VOUCHER', { VOUCHER: 289 })] },
  { title: 'Account Aggregator consent', banks: 20, maturity: 0.2, packs: [pack('Subset-AA-CONSENT', { ACCOUNT_AGGREGATOR: 30 })] },
  { title: 'Offline Pay pilot', banks: 10, maturity: 0.15, packs: [pack('Subset-OFFLINE-PAY', { OFFLINE_PAY: 30 })] },
  { title: 'Mobile Alias Mapper refresh', banks: 6, maturity: 0.9, packs: [pack('Subset-MAPPER', { MAPPER: 30, MOBILE_ALIAS: 20 })] },
  { title: 'Split Pay for group transfers', banks: 4, maturity: 0.1, packs: [pack('Subset-SPLIT-PAY', { SPLIT_PAY: 30 })] },
]

/** Partner type as the rollout shows it: every third provider is an app provider. One source so Explorer and Rollout agree. */
export const partnerType = (b) => (b.kind === 'psp' ? (b.idx % 3 === 0 ? 'tpap' : 'psp') : 'bank')

export const CRS = CR_SPECS.map((s, idx) => {
  const packs = s.packs.map(p => {
    const groups = Object.entries(p.groups).map(([group, n]) => {
      const g = GROUP_BY[group]
      const count = Math.min(n, g.count)
      return { group, cases: Array.from({ length: count }, (_, i) => `${g.prefix}_${i + 1}`) }
    })
    return { name: p.name, groups, total: groups.reduce((a, g) => a + g.cases.length, 0) }
  })
  return {
    id: idx === 0 ? 'b10aa001-7c3e-4f6a-9d21-5a8e0c456782' : uuid(),
    idx,
    title: s.title,
    releasedAt: daysAgo(Math.round(5 + s.maturity * 80 + idx)),
    bankCount: s.banks,
    maturity: s.maturity,
    packs,
    totalCases: packs.reduce((a, p) => a + p.total, 0),
  }
})
export const CR_BY_ID = Object.fromEntries(CRS.map(c => [c.id, c]))

/** Flat [{pack, group, name, i}] list for a CR — case index i is stable (used in txn ids). */
const crCaseCache = {}
export function crCases(cr) {
  if (!crCaseCache[cr.id]) {
    const out = []
    cr.packs.forEach(p => p.groups.forEach(g => g.cases.forEach(name => out.push({ pack: p.name, group: g.group, name, i: out.length }))))
    crCaseCache[cr.id] = out
  }
  return crCaseCache[cr.id]
}

// ── Certifications (change_partner_assignments) — 3,000 ──────────────────────
const STATUS_ORDER = ['assigned', 'received', 'accepted', 'applied', 'tested', 'ready_for_certification', 'certifying', 'certified', 'ready_for_production', 'in_production']
const BLOCK_REASONS = ['Bank setup rejected twice — HSM key alias mismatch', 'Bank asked to pause: core banking freeze until month end',
  'Test data missing for 12 mandate cases', 'Bank simulator unreachable on :8443', 'Waiting for the bank to renew its signing certificate']

function pickStatus(maturity) {
  const r = rnd()
  if (r < 0.03) return 'withdrawn'
  // Map a maturity-shifted uniform onto the linear lifecycle.
  const x = Math.min(0.999, Math.max(0, (rnd() * 0.75) + maturity * 0.45 - 0.05))
  const st = STATUS_ORDER[Math.floor(x * STATUS_ORDER.length)]
  // Few certifications sit in 'certified' for long — sign-off follows within a day or two.
  return st === 'certified' && rnd() < 0.8 ? 'ready_for_production' : st
}

/** flow-state step index = the step currently in progress (0-based); 9 = all done; -1 = cert flow not started. */
function stepFor(status) {
  switch (status) {
    case 'ready_for_certification': return between(0, 3)
    case 'certifying': return between(5, 7) === 5 && rnd() < 0.4 ? 5 : between(6, 7)
    case 'certified': return 8
    case 'ready_for_production': case 'in_production': return 9
    case 'withdrawn': return rnd() < 0.5 ? -1 : between(0, 6)
    default: return -1
  }
}

const emptyCounts = (total) => ({ total, passed: 0, failed: 0, waived: 0, pending: total, running: 0 })
function progressCounts(total, executedFrac, failRate) {
  const executed = Math.round(total * executedFrac)
  const failedRaw = Math.round(executed * failRate)
  const waived = failedRaw > 2 && rnd() < 0.35 ? between(1, Math.min(3, failedRaw - 1)) : 0
  const failed = failedRaw - waived
  const passed = executed - failedRaw
  return { total, passed, failed, waived, pending: total - executed, running: 0 }
}
function completeCounts(total) {
  const waived = rnd() < 0.3 ? between(1, Math.max(1, Math.round(total * 0.02))) : 0
  return { total, passed: total - waived, failed: 0, waived, pending: 0, running: 0 }
}

export const CERTS = []
export const CERT_BY_ID = {}
const crBankOrder = (cr) => {
  const ids = BANKS.map(b => b.idx)
  if (cr.bankCount >= ids.length) return ids
  const shuffled = ids.slice(1).sort((a, b) => h01(`${cr.id}:${a}`) - h01(`${cr.id}:${b}`))
  return cr.idx <= 2 ? [0, ...shuffled].slice(0, cr.bankCount) : shuffled.slice(0, cr.bankCount)
}

CRS.forEach(cr => {
  crBankOrder(cr).forEach(bi => {
    const bank = BANKS[bi]
    const status = pickStatus(cr.maturity)
    const step = stepFor(status)
    const total = cr.totalCases
    const failRate = rnd() < 0.15 ? 0.15 + rnd() * 0.2 : rnd() * 0.06
    let round = 1
    let rounds = { 1: emptyCounts(total), 2: emptyCounts(total) }
    if (status === 'certifying') {
      const inR2 = step === 7 || rnd() < 0.3
      round = inR2 ? 2 : 1
      const frac = step <= 5 ? 0 : 0.15 + rnd() * 0.8
      if (inR2) { rounds[1] = completeCounts(total); rounds[2] = progressCounts(total, step === 7 ? 1 : frac, failRate) } else rounds[1] = progressCounts(total, step === 7 ? 1 : frac, failRate)
    } else if (['certified', 'ready_for_production', 'in_production'].includes(status)) {
      round = 2
      rounds = { 1: completeCounts(total), 2: completeCounts(total) }
    } else if (status === 'withdrawn' && step >= 6) {
      rounds[1] = progressCounts(total, 0.3 + rnd() * 0.4, failRate)
    }
    const cur = rounds[round]
    const terminal = ['in_production', 'withdrawn'].includes(status)
    const stateDays = rnd() < 0.06 ? between(8, 30) : rnd() * 6
    const cert = {
      cflowId: `CFLOW-${cr.id}-${bank.id}`,
      crId: cr.id,
      bankId: bank.id,
      status,
      step,
      round,
      rounds,
      attempt: step >= 6 ? (rnd() < 0.25 ? between(2, 3) : 1) : 0,
      triageOpen: cur.failed > 0 ? Math.round(cur.failed * rnd() * 0.6) : 0,
      pendingPo: cur.failed > 1 && rnd() < 0.15 ? 1 : 0,
      pendingRisk: cur.failed > 2 && rnd() < 0.1 ? 1 : 0,
      configPending: status === 'ready_for_certification' && step === 2,
      configError: status === 'ready_for_certification' && step === 1 && rnd() < 0.3,
      blocked: !terminal && rnd() < 0.03 ? pick(BLOCK_REASONS) : null,
      unread: rnd() < 0.04,
      negotiating: rnd() < 0.05,
      assignedAt: daysAgo(between(3, 60) + cr.maturity * 30),
      stateSince: daysAgo(stateDays),
      lastActivityAt: minsAgo(rnd() < 0.5 ? between(1, 600) : between(600, 20000)),
      signedOffAt: ['ready_for_production', 'in_production'].includes(status) ? daysAgo(between(1, 40)) : null,
    }
    cert.stalled = !terminal && !['certified', 'ready_for_production'].includes(status) && stateDays > 7
    CERTS.push(cert)
    CERT_BY_ID[cert.cflowId] = cert
  })
})

// Recently onboarded partners: in the directory, on no change yet (Explorer › "Not on any change").
;['Aster', 'Birch', 'Cobalt', 'Dahlia', 'Elder', 'Fennel', 'Ginkgo', 'Heron', 'Indigo', 'Jasper', 'Kestrel', 'Larch',
  'Mistral', 'Nimbus', 'Onyx', 'Pebble', 'Quartz', 'Rowan', 'Sorrel', 'Tansy', 'Umbra', 'Vetch', 'Wren Digital', 'Yarrow'].forEach((w, i) => {
  const name = i % 4 === 3 ? `${w} Pay` : `${w} Digital Bank`
  let n = 900 + i
  let orgId = `${w.slice(0, 3).toUpperCase()}${n}`
  while (usedOrg.has(orgId)) { n += 1; orgId = `${w.slice(0, 3).toUpperCase()}${n}` }
  usedOrg.add(orgId)
  const kind = name.endsWith(' Pay') ? 'psp' : 'bank'
  const b = { id: uuid(), idx: BANKS.length, name, orgId, bankCode: orgId.slice(0, 3), handle: `@${w.toLowerCase().replace(' ', '')}`, kind, roles: kind === 'psp' ? [ORIG, RECV] : ROLE_SETS[i % ROLE_SETS.length] }
  BANKS.push(b)
  BANK_BY_ID[b.id] = b
})

// Pinned scenario fixtures (the six review tasks depend on these).
const fx = (bankName, crIdx) => CERTS.find(c => BANK_BY_ID[c.bankId].name === bankName && c.crId === CRS[crIdx].id)
const olive = fx('Olive Bank', 0)
Object.assign(olive, {
  status: 'certifying', step: 6, round: 1, attempt: 2, triageOpen: 4, pendingPo: 0, pendingRisk: 1,
  blocked: null, unread: true, negotiating: true, configPending: false, configError: false, stalled: false,
  stateSince: daysAgo(2), lastActivityAt: minsAgo(4), signedOffAt: null,
  rounds: { 1: { total: CRS[0].totalCases, passed: 212, failed: 9, waived: 1, pending: CRS[0].totalCases - 222, running: 2 }, 2: emptyCounts(CRS[0].totalCases) },
})
export const PINNED = {
  [olive.cflowId]: { round: 1, failedFirst: ['RE_3', 'RE_7'], failedLast: ['RE_5'] },
}
const cedar = CERTS.find(c => c.crId === CRS[0].id && BANK_BY_ID[c.bankId].name.startsWith('Cedar ') && c !== olive)
Object.assign(cedar, { status: 'ready_for_certification', step: 2, configPending: true, configError: false, blocked: null, attempt: 0, round: 1, stalled: false, stateSince: minsAgo(95), lastActivityAt: minsAgo(95), rounds: { 1: emptyCounts(CRS[0].totalCases), 2: emptyCounts(CRS[0].totalCases) } })
const oliveSigned = fx('Olive Bank', 1)
Object.assign(oliveSigned, { status: 'ready_for_production', step: 9, round: 2, attempt: 1, triageOpen: 0, pendingPo: 0, pendingRisk: 0, blocked: null, stalled: false, unread: false, configPending: false, signedOffAt: daysAgo(3) })
const t = CRS[1].totalCases
oliveSigned.rounds = { 1: { total: t, passed: t - 2, failed: 0, waived: 2, pending: 0, running: 0 }, 2: { total: t, passed: t - 1, failed: 0, waived: 1, pending: 0, running: 0 } }
export const FIXTURES = { olive: olive.cflowId, cedar: cedar.cflowId, oliveSigned: oliveSigned.cflowId }

// Per-bank rollups for the picker (active certs + attention count).
export function attentionKinds(c) {
  const k = []
  if (c.configPending) k.push(['config_approval', 1])
  if (c.triageOpen > 0) k.push(['failure_check', c.triageOpen])
  if (c.pendingPo > 0) k.push(['waiver_po', c.pendingPo])
  if (c.pendingRisk > 0) k.push(['waiver_risk', c.pendingRisk])
  if (c.unread) k.push(['bank_reply', 1])
  if (c.blocked) k.push(['blocked', 1])
  if (c.stalled) k.push(['stalled', 1])
  if (c.status === 'certified' && !c.blocked) k.push(['signoff_ready', 1])
  return k
}

// ── Lazy case materialisation (case outcomes ⨝ switch log) ───────────
const caseCache = new Map()
/** Mutations (triage decisions, waivers) layered over generated rows: key = cflow|round|case. */
export const CASE_PATCH = new Map()

const TRIAGE_REASON = {
  partner_code_bug: (c, rc) => `The bank answered ${rc} although the request carried valid credentials and enough balance. The same request passed at 97% of banks, so the bank's handling of ${c.apiName} looks wrong.`,
  test_case_issue: (c, rc) => `The bank's ${rc} is consistent with the scenario described ("${c.description.slice(0, 60)}…"). The expected code ${c.rc} in the test case looks wrong — 6 banks failed it the same way.`,
  env_issue: (c, rc) => `No response leg was recorded for 28s and the switch timed out (${rc}). The bank simulator restarted at the same minute; re-running is likely to pass.`,
}

export function txnIdFor(cert, round, caseIdx) {
  const cr = CR_BY_ID[cert.crId]
  const b = BANK_BY_ID[cert.bankId]
  return `TXN${String(cr.idx).padStart(2, '0')}${String(b.idx).padStart(4, '0')}${round}${String(caseIdx).padStart(4, '0')}${b.orgId}${Math.floor(h01(cert.cflowId + caseIdx) * 1e9).toString(16).padStart(8, '0')}`
}
export function rrnFor(cert, round, caseIdx) {
  const cr = CR_BY_ID[cert.crId]
  const b = BANK_BY_ID[cert.bankId]
  return `${String(cr.idx).padStart(2, '0')}${String(b.idx).padStart(4, '0')}${round}${String(caseIdx).padStart(4, '0')}9`
}

export function materialise(cert, round) {
  const key = `${cert.cflowId}|${round}|${cert.attempt}`
  let rows = caseCache.get(key)
  if (!rows) {
    const cr = CR_BY_ID[cert.crId]
    const all = crCases(cr)
    const counts = cert.rounds[round]
    let order = all.map(o => [h01(`${key}:${o.i}`), o]).sort((a, b) => a[0] - b[0]).map(x => x[1])
    const pin = PINNED[cert.cflowId]
    if (pin && pin.round === Number(round)) {
      const names = new Set([...pin.failedFirst, ...pin.failedLast])
      const pinned = (n) => order.find(o => o.name === n)
      const first = pin.failedFirst.map(pinned).filter(Boolean)
      const last = pin.failedLast.map(pinned).filter(Boolean)
      order = order.filter(o => !names.has(o.name))
      const failedEnd = counts.passed + counts.failed - first.length - last.length
      order.splice(counts.passed, 0, ...first)
      order.splice(failedEnd + first.length, 0, ...last)
    }
    const b = BANK_BY_ID[cert.bankId]
    const t0 = new Date(cert.lastActivityAt).getTime()
    rows = order.map((o, pos) => {
      const meta = CATALOGUE_BY_NAME[o.name]
      let status = 'pending'
      if (pos < counts.passed) status = 'passed'
      else if (pos < counts.passed + counts.failed) status = 'failed'
      else if (pos < counts.passed + counts.failed + counts.waived) status = 'waived'
      else if (pos < counts.passed + counts.failed + counts.waived + (counts.running || 0)) status = 'running'
      const ran = status !== 'pending' && status !== 'running'
      const actualRc = status === 'passed' ? meta.rc : (status === 'failed' || status === 'waived') ? hpick(`${key}:${o.name}:arc`, RC_FAIL.filter(r => r !== meta.rc)) : null
      const ranAt = ran ? new Date(t0 - pos * 47_000).toISOString() : null
      return {
        name: o.name, pack: o.pack, group: o.group, i: o.i,
        apiName: meta.apiName, initiatedBy: meta.initiatedBy, dependency: meta.dependency,
        expectedRc: meta.rc, expectedUpiRc: meta.upirc, actualRc, review: status === 'passed' ? 'Success' : status === 'failed' ? 'Failed' : status === 'waived' ? 'Failed' : 'Pending',
        status, reporter: meta.initiatedBy === 'BANK' ? 'bank' : 'authority',
        txnId: ran ? txnIdFor(cert, round, o.i) : null,
        rrn: ran ? rrnFor(cert, round, o.i) : null,
        ranAt, triage: null, waiver: null,
        _bankOrg: b.orgId,
      }
    })
    // Triage: first `triageOpen` failed rows are undecided; the rest were accepted earlier.
    const failedRows = rows.filter(r => r.status === 'failed')
    failedRows.forEach((r, k) => {
      const verdict = hpick(`${key}:${r.name}:v`, ['partner_code_bug', 'partner_code_bug', 'partner_code_bug', 'env_issue', 'test_case_issue'])
      const v = r.name === 'RE_3' ? 'partner_code_bug' : verdict
      r.triage = { verdict: v, confidence: 0.7 + h01(`${key}:${r.name}:c`) * 0.28, reasoning: TRIAGE_REASON[v](CATALOGUE_BY_NAME[r.name], r.actualRc), state: k < cert.triageOpen ? 'pending' : 'accepted', decidedBy: k < cert.triageOpen ? null : 'A. Rao (Authority)' }
    })
    for (let k = 0; k < cert.pendingRisk && failedRows.length - 1 - k >= 0; k++) {
      failedRows[failedRows.length - 1 - k].waiver = { status: 'pending_risk', reason: 'Bank does not offer this product variant to retail customers.', requestedAt: daysAgo(1), po: { by: 'P. Owner', at: minsAgo(300) }, risk: null }
    }
    for (let k = 0; k < cert.pendingPo && failedRows.length - 1 - cert.pendingRisk - k >= 0; k++) {
      failedRows[failedRows.length - 1 - cert.pendingRisk - k].waiver = { status: 'pending_po', reason: 'Scenario not applicable — bank is issuer-only for this feature.', requestedAt: minsAgo(500), po: null, risk: null }
    }
    rows.filter(r => r.status === 'waived').forEach(r => {
      r.waiver = { status: 'approved', reason: 'Accepted for this release; fix committed for next cycle.', requestedAt: daysAgo(4), po: { by: 'P. Owner', at: daysAgo(3) }, risk: { by: 'R. Risk', at: daysAgo(2) } }
    })
    caseCache.set(key, rows)
    if (caseCache.size > 400) caseCache.delete(caseCache.keys().next().value)
  }
  return rows.map(r => {
    const p = CASE_PATCH.get(`${cert.cflowId}|${round}|${r.name}`)
    return p ? { ...r, ...p, triage: p.triage === undefined ? r.triage : p.triage, waiver: p.waiver === undefined ? r.waiver : p.waiver } : r
  })
}

// ── Switch XML (request/ack/response/respack) ──────────────────
export function xml(kind, tc, txnId, orgId, handle, rc, ts) {
  const msgId = `UCZ${txnId.slice(3, 23)}`
  if (kind.endsWith('Ack')) return `<?xml version="1.0" encoding="UTF-8"?>\n<ns2:Ack xmlns:ns2="http://example.org/txn/schema/" api="${kind.replace('Ack', '')}" reqMsgId="${msgId}" ts="${ts}Z"/>`
  const resp = kind.startsWith('Resp')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<ns2:${kind} xmlns:ns2="http://example.org/txn/schema/">`,
    `  <Head ver="2.0" ts="${ts}Z" orgId="${resp ? orgId : 'AUTH'}" msgId="${msgId}"/>`,
    `  <Txn id="${txnId}" note="${tc}" refId="${txnId.slice(-12)}" ts="${ts}Z" type="DEBIT" custRef="${txnId.slice(-12)}" initiationMode="00" subType="PAY" purpose="00">`,
    '    <RiskScores><Score provider="AUTH" type="TXNRISK" value="00030"/></RiskScores>',
    '  </Txn>',
    `  <Payer addr="tester1${handle}" name="Bank Tester" seqNum="1" type="PERSON" code="0000">`,
    '    <Ac addrType="ACCOUNT">',
    '      <Detail name="ACTYPE" value="SAVINGS"/>',
    `      <Detail name="BRANCH" value="${orgId.slice(0, 4)}0000555"/>`,
    '      <Detail name="ACNUM" value="652868000005265"/>',
    '    </Ac>',
    '    <Amount value="100.00" curr="USD"/>',
    '  </Payer>',
    resp ? `  <Resp reqMsgId="${msgId}" result="${rc === '00' ? 'SUCCESS' : 'FAILURE'}" errCode="${rc === '00' ? '' : rc}"/>` : '  <Payees><Payee addr="tester2@authority" name="Network Tester" seqNum="1" type="PERSON"/></Payees>',
    `</ns2:${kind}>`,
  ].join('\n')
}

export function legsFor(row, bank) {
  const pairs = row.apiName === 'ReqMandate'
    ? [['ReqMandate', 'RespMandate'], ['ReqAuthMandate', 'RespAuthMandate']]
    : row.apiName === 'ReqTransfer' ? [['ReqTransfer', 'RespTransfer'], ['ReqTxnConfirmation', 'RespTxnConfirmation']] : [[row.apiName, row.apiName.replace(/^Req/, 'Resp')]]
  const ts = (row.ranAt || new Date(NOW).toISOString()).slice(0, 19)
  const rc = row.actualRc || row.expectedRc
  return pairs.map(([req, resp], i) => ({
    name: `Leg ${i + 1} · ${req}`,
    request: xml(req, row.name, row.txnId, bank.orgId, bank.handle, rc, ts),
    requestAck: xml(`${req}Ack`, row.name, row.txnId, bank.orgId, bank.handle, rc, ts),
    response: xml(resp, row.name, row.txnId, bank.orgId, bank.handle, rc, ts),
    responseAck: xml(`${resp}Ack`, row.name, row.txnId, bank.orgId, bank.handle, rc, ts),
  }))
}

export { FLOW_STEPS, STATUS_ORDER, daysAgo, minsAgo }
