// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * One conversation per bank per change — mock seam.
 *
 * Everything the authority and a bank say to each other is an A2A task; this file only arranges those
 * tasks into one timeline. It owns no state of its own except notes typed straight into the
 * chat: requests, questions and blockers come from rolloutApi (the Negotiation tab), the cert
 * channel from previewApi. So a question answered here clears in Negotiation and vice versa.
 *
 * Real wiring (step 4): GET /changes/:id/partners/:pid/negotiation?kind=general|blocker|cert,
 * merged by time; POST …/negotiation/respond (clarification_response); and a drafts endpoint
 * that grounds suggestions in the change's kit, BRD requirements, decisions so far AND the
 * whole knowledge base (agents/negotiation.py today reads BRD+TSD cut to 3,000 chars + 6 RAG hits).
 */
import { BANK_BY_ID, CR_BY_ID, CERT_BY_ID, CERTS, h01, partnerType } from '../previewMock'
import { conversationIndex, conversationSeed, answerQuestion, decideRequest } from './rolloutApi'
import { taskLabel } from '../glossary'
import { ROLE_KEY } from '../role'
import { threadMessages, certThreadIndex, sendReply, CERT_REPLY_DRAFT, a2aItems } from './previewApi'
import { AUTHORITY } from '../terms'

const wait = (v, ms = 160) => new Promise((resolve) => setTimeout(() => resolve(JSON.parse(JSON.stringify(v))), ms))
const fail = (msg) => new Promise((_, reject) => setTimeout(() => reject(new Error(msg)), 160))
const norm = (s) => String(s || '').toLowerCase()
const later = (iso, s) => new Date(new Date(iso).getTime() + s * 1000).toISOString()

export const KIND_LABEL = { negotiation: 'Negotiation', blocker: 'Blocker', certification: 'Certification', a2a: 'A2A' }
const CHANNEL_TASK = { negotiation: 'clarification_response', blocker: 'blocker_status_update', certification: 'clarification_response' }

const LOCAL = new Map() // conversation id → notes typed into the chat
const HANDLED = new Map() // conversation id → [{ at, by }], "Mark as handled" (nothing sent to the bank)
const LINKS = new Map() // `${id}|c:${i}` → replyTo, for cert-channel replies (previewApi keeps no reply link)
let seq = 0

const split = (id) => { const i = id.indexOf(':'); return [id.slice(0, i), id.slice(i + 1)] }
const cflowOf = (crId, bankId) => `CFLOW-${crId}-${bankId}`

/** Sending → ✓ sent → ✓✓ delivered, by age. A note typed into the chat can fail once; Retry resends it. */
function delivery(m) {
  if (m.from !== 'authority' || !m.mine) return null
  const age = Date.now() - new Date(m.at).getTime()
  if (m.local && !m.retried && h01(m.id + m.text) < 0.12 && age > 1500) return 'failed'
  return age < 700 ? 'sending' : age < 2200 ? 'sent' : 'delivered'
}

function decisionStatus(d) {
  if (!d) return null
  if (d.verdict === 'accept') return 'Accepted'
  if (d.verdict === 'reject') return 'Not accepted'
  return `Counter-offer ${d.note}${d.answer === 'agreed' ? ' · bank agreed' : d.answer === 'declined' ? ' · bank declined' : ' · waiting for the bank'}`
}

function build(id) {
  const [crId, bankId] = split(id)
  const seed = conversationSeed(crId, bankId)
  const cflowId = cflowOf(crId, bankId)
  const cert = threadMessages(cflowId)
  const bank = BANK_BY_ID[bankId]
  const msgs = []
  const bankMsg = (m) => msgs.push({ from: 'bank', by: `${bank.name}`, ...m })
  const fromAuthority = (m) => msgs.push({ from: 'authority', by: AUTHORITY, ...m })

  if (seed) {
    seed.ships.forEach(s => msgs.push({ id: `kit:${s.version}`, from: 'system', kind: 'negotiation', task: 'kit_shipped', text: `Kit v${s.version} sent · feedback window opened`, at: s.at }))
    seed.requests.forEach(r => {
      const status = r.decision ? decisionStatus(r.decision) : r.late ? 'Decided for other banks — apply the same decision' : 'Waiting for your decision'
      bankMsg({ id: `req:${r.key}`, kind: 'negotiation', task: 'counter_proposal', text: `${r.topic}. Asked: ${r.ask}.`, at: r.askedAt, card: { type: 'request', key: r.key, status, open: !r.decision } })
      if (r.decision) {
        const d = r.decision
        const text = d.verdict === 'accept' ? 'Accepted — this goes into the next kit version.' : d.verdict === 'reject' ? 'Not accepted for this change.' : `We can offer ${d.note} instead.`
        fromAuthority({ id: `dec:${r.key}`, kind: 'negotiation', task: 'counter_decision', text, at: d.at, replyTo: `req:${r.key}`, mine: true })
        if (d.answer === 'agreed' || d.answer === 'declined') {
          bankMsg({ id: `ans:${r.key}`, kind: 'negotiation', task: 'counter_decision', text: d.answer === 'agreed' ? `Agreed to ${d.note}.` : `We can’t work with ${d.note}; we still need ${r.ask}.`, at: later(d.at, 20), replyTo: `dec:${r.key}` })
        }
      }
    })
    seed.questions.forEach(q => {
      bankMsg({ id: `q:${q.qi}`, kind: 'negotiation', task: 'query', text: q.text, at: q.askedAt, question: { key: q.key, open: !q.answer, unknown: !!q.unknown } })
      // The negotiation agent drafts a reply the moment a question lands; unsent, shown while the question is open.
      if (!q.answer && q.draft) msgs.push({ id: `draft:${q.qi}`, from: 'authority', draft: true, by: 'Atom', kind: 'negotiation', task: 'ai_draft', text: q.draft, at: later(q.askedAt, 30), replyTo: `q:${q.qi}` })
      if (q.answer) fromAuthority({ id: `qa:${q.qi}`, kind: 'negotiation', task: 'clarification_response', by: q.answer.by, text: q.answer.text, at: q.answer.at, replyTo: `q:${q.qi}`, mine: true })
    })
    if (seed.blocked) bankMsg({ id: 'blk', kind: 'blocker', task: 'blocker', text: seed.blocked, at: seed.blockedAt, card: { type: 'blocker', key: `blocker:${bankId}`, status: 'Open', open: true } })
  }
  ;(cert || []).forEach((m, i) => {
    const mid = `c:${i}`
    msgs.push({ ...m, id: mid, kind: 'certification', replyTo: LINKS.get(`${id}|${mid}`) || null, mine: m.from === 'authority' && Date.now() - new Date(m.at).getTime() < 3_600_000 })
  })
  // The signed agent-to-agent exchange, in the same timeline. Agents never wait on a person.
  a2aItems(cflowId).forEach(it => {
    if (it.kind === 'config_approval') {
      msgs.push({ id: 'a2a:approval', from: 'system', kind: 'a2a', task: 'config_approval', text: it.pending ? 'Bank setup is waiting for approval — approve it in Explorer' : 'Bank setup approved', at: it.at })
      return
    }
    const inbound = it.direction === 'inbound'
    msgs.push({ id: `a2a:${it.id}`, from: inbound ? 'bank' : 'authority', agent: true, by: inbound ? `${bank.name} agent` : 'Atom', kind: 'a2a', task: it.taskType,
      title: taskLabel(it.taskType), text: it.summary, at: it.at, latencyMs: it.latencyMs, status: it.status, payload: it.payload })
  })
  ;(LOCAL.get(id) || []).forEach(m => msgs.push({ ...m }))
  ;(HANDLED.get(id) || []).forEach((h, i) => msgs.push({ id: `handled:${i}`, from: 'system', handled: true, kind: 'negotiation', task: 'handled', text: `Marked as handled by ${h.by} — nothing was sent to the bank`, at: h.at }))
  msgs.sort((a, b) => a.at.localeCompare(b.at))
  msgs.forEach(m => { m.state = delivery(m) })

  const channels = []
  if (seed) channels.push('negotiation')
  if (seed?.blocked || (LOCAL.get(id) || []).some(m => m.kind === 'blocker')) channels.push('blocker')
  if (CERT_BY_ID[cflowId] && (cert || !seed?.preCert)) channels.push('certification')
  const certRow = CERT_BY_ID[cflowId]
  return {
    id, crId, bankId, bank: bank.name, orgId: bank.orgId,
    crTitle: seed?.title || CR_BY_ID[crId]?.title || 'Change',
    status: certRow?.status || seed?.status || null,
    cflowId: certRow ? cflowId : null,
    channels: channels.length ? channels : ['negotiation'],
    messages: msgs,
  }
}

// When you last opened (or wrote in) each conversation, per person (the prototype's role stands in for
// the signed-in user). A row is unread when the bank wrote after that.
const SEEN = new Map()
const me = () => { try { return localStorage.getItem(ROLE_KEY) === 'admin' ? 'admin' : 'user' } catch { return 'user' } }
const seenAt = (id) => SEEN.get(`${me()}|${id}`)
/** Opening a conversation marks it read — for you only. */
export function markSeen(id) { SEEN.set(`${me()}|${id}`, new Date().toISOString()) }
const openItems = (msgs) => msgs.filter(m => m.question?.open || m.card?.open).length
/** Open items by what settles them: requests/blockers are decided in Negotiation, questions answered by Reply. */
const openBy = (msgs) => {
  const out = { request: 0, blocker: 0, question: 0 }
  msgs.forEach(m => { if (m.question?.open) out.question++; else if (m.card?.open) out[m.card.type]++ })
  return out
}

/** What people said, in order: no agent traffic, system lines or unsent AI drafts. */
const said = (msgs) => msgs.filter(m => m.from !== 'system' && !m.agent && !m.draft)
// "Mark as handled" ends the wait the bank's last line started, until the bank writes again.
const waitingOn = (msgs) => msgs.some(m => (m.question?.open) || (m.card?.open)) || msgs.filter(m => m.handled || (m.from !== 'system' && !m.agent && !m.draft)).at(-1)?.from === 'bank'

const CONV_SORTS = {
  waiting: (a, b) => (b.waiting - a.waiting) || b.at.localeCompare(a.at),
  newest: (a, b) => b.at.localeCompare(a.at),
  oldest: (a, b) => a.at.localeCompare(b.at),
  bank: (a, b) => a.bank.localeCompare(b.bank) || a.crTitle.localeCompare(b.crTitle),
}
/**
 * Inbox. q searches bank, org id and change; waiting = only conversations waiting on you;
 * kind = negotiation | blocker | certification | a2a (has agent messages); cr = one change;
 * sort = waiting (default) | newest | oldest | bank; ptype = bank | psp (provider) | tpap (app provider).
 * Each row: waiting (open requests or an unanswered bank message), open (requests/questions to decide), unread (bank wrote since you last opened it).
 */
export function listConversations({ q = '', waiting = false, kind = '', cr = '', ptype = '', sort = 'waiting', page = 1, pageSize = 25 } = {}) {
  const ids = new Set([
    ...conversationIndex().map(x => `${x.crId}:${x.bankId}`),
    ...certThreadIndex().map(x => `${x.crId}:${x.bankId}`),
    ...CERTS.filter(c => c.step >= 0).map(c => `${c.crId}:${c.bankId}`),
    ...LOCAL.keys(),
  ])
  const n = norm(q).trim()
  const rows = []
  ids.forEach(id => {
    const [crId, bankId] = split(id)
    const bank = BANK_BY_ID[bankId]; const change = CR_BY_ID[crId]
    const c = build(id)
    const match = (!cr || crId === cr) && (!ptype || (bank && partnerType(bank) === ptype))
      && (!n || norm(bank?.name).includes(n) || norm(bank?.orgId).includes(n) || norm(change?.title).includes(n))
      && (kind === 'a2a' ? c.messages.some(m => m.agent) : !kind || c.messages.some(m => m.kind === kind))
    // The inbox previews the chat; agent traffic only when nothing has been said yet.
    const last = said(c.messages).at(-1) || c.messages.filter(m => m.from !== 'system' && !m.draft).at(-1) || c.messages.at(-1)
    if (!last) return
    const isWaiting = waitingOn(c.messages)
    const lastBank = c.messages.filter(m => m.from === 'bank' && !m.agent).at(-1)
    rows.push({ id, crId, bankId, bank: c.bank, orgId: c.orgId, crTitle: c.crTitle, last: { text: last.agent ? last.title : last.text, from: last.from, kind: last.kind, agent: !!last.agent, by: last.by }, at: last.at, waiting: isWaiting, open: openItems(c.messages), openBy: openBy(c.messages), unread: isWaiting && !!lastBank && (!seenAt(id) || lastBank.at > seenAt(id)), match })
  })
  const waitingN = rows.filter(r => r.waiting).length
  const shown = rows.filter(r => r.match && (!waiting || r.waiting))
  shown.sort(CONV_SORTS[sort] || CONV_SORTS.waiting)
  const p = Math.max(1, page)
  return wait({ items: shown.slice((p - 1) * pageSize, p * pageSize), total: shown.length, all: rows.length, waiting: waitingN, page: p, pageSize })
}

export function getConversation(id) {
  const [crId, bankId] = split(id || '')
  if (!BANK_BY_ID[bankId] || !CR_BY_ID[crId]) return fail('Conversation not found')
  return wait(build(id), 120)
}

/** The old ?t=<cflowId> links, as a conversation id. */
export function conversationIdFromCflow(cflowId) {
  const c = CERT_BY_ID[cflowId]
  return c ? `${c.crId}:${c.bankId}` : null
}

/** channel: negotiation | blocker | certification. A reply to a bank question is that question's answer. */
export function sendMessage(id, { text, channel = 'negotiation', replyTo = null, by = 'You', decision = null }) {
  const body = String(text || '').trim()
  if (!body) return fail('Message is empty')
  const [crId, bankId] = split(id)
  markSeen(id)
  if (replyTo?.startsWith('req:')) {
    if (!decision) return fail('Choose Accept, Counter-offer or Reject to settle this request')
    return decideRequest(crId, replyTo.slice(4), decision === 'counter' ? 'modify' : decision, body, by)
  }
  if (replyTo?.startsWith('q:')) return answerQuestion(crId, `question:${bankId}:${replyTo.slice(2)}`, body, by)
  if (channel === 'certification') {
    const cflowId = cflowOf(crId, bankId)
    const p = sendReply(cflowId, body, by) // pushes synchronously; the index is known now
    LINKS.set(`${id}|c:${threadMessages(cflowId).length - 1}`, replyTo)
    return p
  }
  if (!LOCAL.has(id)) LOCAL.set(id, [])
  LOCAL.get(id).push({ id: `l:${++seq}`, from: 'authority', kind: channel, task: CHANNEL_TASK[channel], by, text: body, at: new Date().toISOString(), replyTo, local: true, mine: true })
  return wait({ ok: true }, 120)
}

/** "Mark as handled": the bank's last message needs no answer. Nothing is sent to the bank. */
export function markHandled(id, { by = 'You' } = {}) {
  const [crId, bankId] = split(id || '')
  if (!BANK_BY_ID[bankId] || !CR_BY_ID[crId]) return fail('Conversation not found')
  const msgs = build(id).messages
  if (openItems(msgs)) return fail('Open questions, requests and blockers are settled by a reply or a decision')
  if (!waitingOn(msgs)) return fail('Nothing in this conversation is waiting on you')
  if (!HANDLED.has(id)) HANDLED.set(id, [])
  HANDLED.get(id).push({ at: new Date().toISOString(), by })
  return wait({ ok: true }, 120)
}

export function retryMessage(id, msgId) {
  const m = (LOCAL.get(id) || []).find(x => x.id === msgId)
  if (!m) return fail('Message not found')
  m.at = new Date().toISOString(); m.retried = true
  return wait({ ok: true }, 120)
}

// ── Suggested replies, grounded in the whole knowledge base ─────────────────
// What the drafting agent searched, every time — so "not found" is a statement about these.
export const SEARCHED = 'this change’s kit (10 documents), its BRD requirements, the decisions made in this negotiation, and the knowledge base (1,240 documents: regulator directions, network procedural guidelines, circulars, past changes, API specs, XSDs, code)'

const S = {
  techspec: { label: 'Tech spec §4.3', where: 'Kit v2', excerpt: 'The expiry check runs at execution time against the mandate’s validity end date, so it covers every mandate executed after go-live regardless of when it was created.' },
  autopay: { label: 'AutoPay procedural guidelines §7', where: 'Knowledge base', excerpt: 'Execution of a mandate is validated against the rules in force on the execution date.' },
  xsd: { label: 'XSD Schema', where: 'Kit v2', excerpt: 'txn-2.9.4.xsd — targetNamespace http://example.org/txn/schema/ … version="2.9.4"' },
  release: { label: 'Schema 2.9.4 release note', where: 'Knowledge base', excerpt: 'Version 2.9.3 is withdrawn for all new certifications from 1 Dec.' },
  cutoffDecision: { label: 'Decision · settlement cut-off', where: 'This negotiation', excerpt: 'Move the settlement cut-off to 23:00 — accepted and sent to the banks that asked.' },
  cycles: { label: 'Circular on settlement cycles', where: 'Knowledge base', excerpt: 'All settlement cycle timings are in UTC. The last cycle of the day closes at the published cut-off.' },
  productNote: { label: 'Product note §5 · Timeline', where: 'Kit v2', excerpt: 'Kickoff is the latest date by which certification must begin.' },
  certGuide: { label: 'Certification process guide', where: 'Knowledge base', excerpt: 'A bank may declare readiness at any time after its internal tests pass.' },
  runlog: { label: 'Run log · RE_3', where: 'Certification', excerpt: 'RE_3 failed with Z9 (insufficient funds) on the simulator account.' },
  rerun: { label: 'Re-run policy', where: 'Knowledge base', excerpt: 'Failed cases are retried automatically in the next attempt once the cause is fixed.' },
  runbook: { label: 'Bank onboarding runbook', where: 'Knowledge base', excerpt: 'Signing certificates are renewed from the bank’s side; the authority re-imports the public key within one working day.' },
}

const QUESTION_DRAFTS = [
  { srcs: ['techspec', 'autopay'], alts: ['Yes. The expiry check runs when a mandate executes, so it applies to every execution after go-live, including mandates created earlier.', 'Yes — for all mandates, old and new. The check is made at execution time.'] },
  { srcs: ['xsd', 'release'], alts: ['Please build against schema 2.9.4 — the XSD in kit v2. 2.9.3 is withdrawn for new certifications.', '2.9.4, as shipped in kit v2.'] },
  { srcs: ['cutoffDecision', 'cycles'], alts: ['Yes. All cycle timings are in UTC, and the 23:00 cut-off applies to the last cycle of the day.', 'Yes, UTC for every cycle.'] },
  { srcs: ['productNote', 'certGuide'], alts: ['Yes. The kickoff date is the latest start, not the earliest — declare ready from your platform once your tests pass.', 'Yes, you can start as soon as your tests pass.'] },
]

function suggestionsFor(c, m) {
  if (m.question) {
    if (m.question.unknown) return { notFound: true }
    const qi = Number(m.id.slice(2))
    const d = QUESTION_DRAFTS[qi]
    return { list: d.alts.map(text => ({ text, sources: d.srcs })) }
  }
  // Requests are decided in Negotiation, never answered here (live refuses the reply), so none are suggested.
  if (m.card?.type === 'blocker') return { list: [{ text: 'Thanks for flagging this. Once your side has renewed the certificate, send us the new public key and we’ll import it within one working day.', sources: ['runbook'] }] }
  if (m.kind === 'certification') return { list: [{ text: CERT_REPLY_DRAFT, sources: ['runlog', 'rerun'] }, { text: 'Thanks — RE_3 will run again in the next attempt.', sources: ['rerun'] }] }
  return { list: [{ text: 'Thanks, we’ve noted this.', sources: [] }] }
}

/** Up to 3 drafts for one bank message, with the passages they rest on. `n` rotates them (Regenerate). */
export function suggestReplies(id, msgId, n = 0) {
  const c = build(id)
  const m = c.messages.find(x => x.id === msgId)
  if (!m) return fail('Message not found')
  const r = suggestionsFor(c, m)
  if (r.notFound) return wait({ notFound: true, searched: SEARCHED }, 700)
  const list = r.list.map((x, i) => ({ id: `${msgId}:${i}`, text: x.text, sources: x.sources.map(k => S[k]) }))
  const k = n % list.length
  return wait({ notFound: false, searched: SEARCHED, suggestions: [...list.slice(k), ...list.slice(0, k)].slice(0, 3) }, 700)
}
