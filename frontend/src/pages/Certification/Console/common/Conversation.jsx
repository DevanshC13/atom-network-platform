// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * One conversation with one bank about one change: negotiation, blockers and certification in
 * a single timeline. Built on Phase C's NegotiationPanel (bubbles with a quoted "replying to",
 * per-message Reply, Enter-to-send composer with an IME guard, AI draft beside the query), plus:
 *   - reply to ANY message; the quote jumps back to the original
 *   - AI suggestions that type themselves into the composer, editable before sending, each
 *     showing the passages it rests on — or saying plainly that the knowledge base has no answer
 *   - per-conversation drafts, delivery ticks with retry, and a "new messages" pill
 *   - the negotiation agent's unsent AI drafts, marked as such (never counted as the authority answering)
 *   - typing under "Suggested replies to X" answers X, exactly as picking a suggestion does
 *   - "Mark as handled": the bank's last line needs no answer, and nothing is sent to the bank
 * A bank's ask is decided here, in the reply: Accept, Counter-offer or Reject goes to that bank as one
 * decision tied to its own message; a plain Reply only answers. Blockers are marked resolved from their
 * card. The hints under a bank message are advisory — nothing is decided for the operator.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowDown, Bot, Check, CheckCheck, Copy, CornerUpLeft, RefreshCw, Send, ShieldCheck, Sparkles, X } from 'lucide-react'
import { listA2ALogs } from './previewApi'
import { getConversation, sendMessage, retryMessage, suggestReplies, markSeen, markHandled, KIND_LABEL } from './conversationApi'
import { decideRequest } from './rolloutApi'
import ResolveBlockerDialog from './ResolveBlockerDialog'
import { useRole } from './role'
import { Btn } from './ui'
import { ArrowLink } from './bits'
import { C, fmtDate, SEG_TRACK, segBtn } from './theme'
import { taskLabel, a2aSummary } from './glossary'
import { LIVE } from './source'
import { EXPLORE } from '../New/paths'
import { AUTHORITY } from './terms'

const muted = { color: 'var(--text-muted)' }
const FILTERS = [['all', 'All'], ['negotiation', 'Negotiation'], ['blocker', 'Blockers'], ['certification', 'Certification']]
const KIND_COLOR = { negotiation: C.purple, blocker: C.rose, certification: C.blue, a2a: C.cyan }
const DRAFTS = new Map() // conversation id → unsent text; survives switching conversations
const clip = (s, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
const DECISIONS = [['reply', 'Reply'], ['accept', 'Accept'], ['counter', 'Counter-offer'], ['reject', 'Reject']]
const DECISION_NOTE = {
  reply: 'Answers the message — it is not a decision on the request',
  accept: 'Accepts this bank’s request; your text goes with the decision',
  counter: 'Offers this bank your terms instead; the bank can accept or answer',
  reject: 'Declines this bank’s request; give the reason',
}
const HINT_COLOR = { brd_conflict: 'var(--danger)', change_request: C.amber, others: 'var(--text-secondary)' }

function Tag({ kind }) {
  const color = KIND_COLOR[kind] || C.grey
  return <span style={{ fontSize: 10, fontWeight: 600, padding: '0 6px', borderRadius: 4, color, border: `1px solid color-mix(in srgb, ${color} 33%, transparent)`, lineHeight: '16px' }}>{KIND_LABEL[kind]}</span>
}

function Ticks({ m, onRetry, a2aHref }) {
  if (!m.state) return null
  if (m.state === 'failed') {
    // Live has no resend from the chat: point to the A2A traffic tab, where an admin can resend it.
    if (LIVE) return <span title={m.deliveryError ? `A2A error: ${m.deliveryError}` : undefined} style={{ color: 'var(--danger)', fontSize: 11 }}>Not delivered{a2aHref && <> · <Link to={a2aHref} style={{ color: 'var(--danger)', fontWeight: 700 }}>see A2A traffic</Link></>}</span>
    return <span style={{ color: 'var(--danger)', fontSize: 11 }}>Not delivered · <button onClick={onRetry} style={{ border: 'none', background: 'none', padding: 0, color: 'var(--danger)', fontWeight: 700, cursor: 'pointer', fontSize: 11, textDecoration: 'underline' }}>Retry</button></span>
  }
  if (m.state === 'queued') return <span title="The bank has no agent endpoint yet; the message is queued" style={{ fontSize: 10.5, ...muted }}>Queued — not sent yet</span>
  const label = { sending: 'Sending…', sent: 'Sent', delivered: 'Delivered' }[m.state]
  return (
    <span title={label} aria-label={label} style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, ...muted }}>
      {m.state === 'sending' ? 'Sending…' : m.state === 'sent' ? <Check size={12} /> : <CheckCheck size={12} style={{ color: C.blue }} />}
    </span>
  )
}

const OK_STATUS = new Set(['delivered', 'completed'])

/** One A2A message as a log row, like the CR dashboard's A2A Message Log: direction, type, what it said, status. */
function A2ARow({ m, domId, first, open, flash, onToggle }) {
  const out = m.from === 'authority'
  const status = m.status || 'delivered'
  const ok = OK_STATUS.has(status)
  const failed = /fail|error|reject/.test(status)
  const summary = a2aSummary(m.task, m.payload, m.text)
  return (
    <div id={domId} style={{ borderTop: first ? 'none' : '1px solid var(--border-subtle)', boxShadow: flash ? 'inset 0 0 0 2px var(--accent)' : 'none' }}>
      <button onClick={onToggle} aria-expanded={open} style={{ display: 'flex', width: '100%', gap: 10, alignItems: 'center', padding: '8px 12px', border: 'none', background: 'transparent', cursor: 'pointer', textAlign: 'left', color: 'var(--text-primary)', fontSize: 12 }}>
        <span style={{ fontSize: 10, padding: '2px 0', borderRadius: 4, fontWeight: 700, minWidth: 64, textAlign: 'center', flexShrink: 0,
          background: `color-mix(in srgb, ${out ? 'var(--accent)' : C.blue} 12%, transparent)`, color: out ? 'var(--accent)' : C.blue }}>{out ? `${AUTHORITY} →` : `→ ${AUTHORITY}`}</span>
        <span style={{ display: 'grid', gap: 2, minWidth: 0, flex: 1 }}>
          <span style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
            <b style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{taskLabel(m.task)}</b>
            <span className="id-mono" style={{ fontSize: 10.5, padding: '0 6px', borderRadius: 3, border: '1px solid var(--border)', background: 'var(--bg-base)', ...muted }}>{m.task}</span>
            <span style={{ fontSize: 11, ...muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.by}</span>
          </span>
          {summary && <span style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: open ? 'clip' : 'ellipsis', whiteSpace: open ? 'normal' : 'nowrap' }}>{summary}</span>}
        </span>
        <span style={{ fontSize: 11, ...muted, whiteSpace: 'nowrap' }}>{fmtDate(m.at)}</span>
        {m.latencyMs != null && <span style={{ fontSize: 11, ...muted, whiteSpace: 'nowrap', minWidth: 52, textAlign: 'right' }}>{m.latencyMs} ms</span>}
        <span style={{ fontSize: 10.5, padding: '1px 7px', borderRadius: 4, whiteSpace: 'nowrap', border: '1px solid var(--border)',
          color: failed ? 'var(--danger)' : ok ? C.green : 'var(--text-muted)', background: ok ? `color-mix(in srgb, ${C.green} 10%, transparent)` : 'var(--bg-base)' }}>{status}</span>
      </button>
      {open && <pre className="id-mono" style={{ fontSize: 11, background: 'var(--bg-elevated)', borderTop: '1px solid var(--border-subtle)', padding: '8px 12px', margin: 0, overflow: 'auto', whiteSpace: 'pre', maxHeight: 320 }}>{JSON.stringify(m.payload ?? {}, null, 2)}</pre>}
    </div>
  )
}

export default function Conversation({ id, initialFilter = 'all', height = 480, onDecide, focus }) {
  const qc = useQueryClient()
  const { canOperate, who } = useRole()
  const [view, setView] = useState('chat') // 'chat' (people) | 'a2a' (the agents' signed exchange, read-only)
  const [picked, setFilter] = useState(initialFilter)
  const [replyTo, setReplyTo] = useState(null) // message id
  const [text, setTextState] = useState(() => DRAFTS.get(id) || '')
  const [channelPick, setChannel] = useState(null)
  const [hover, setHover] = useState(null)
  const [flash, setFlash] = useState(null)
  const [bottom, setBottom] = useState(true)
  const [readCount, setReadCount] = useState(0)
  const [regen, setRegen] = useState(0)
  const [source, setSource] = useState(null) // `${suggestionId}:${i}`
  const [typing, setTyping] = useState(null) // full text being typed in
  const [payload, setPayload] = useState(null) // agent message id whose payload is open
  const [sentTo, setSentTo] = useState(null) // channel of the message just sent, for the composer's confirmation
  const [wantSugg, setWantSugg] = useState(null) // suggestions are a paid model call: only on request
  const [asNote, setAsNote] = useState(null) // id of the suggested-reply target the user chose to send a note past
  const [decision, setDecision] = useState(null) // reply | accept | counter | reject, for the message being answered
  const [resolving, setResolving] = useState(null) // the blocker card whose "Mark resolved" dialog is open
  const scroller = useRef(null)
  const atBottom = useRef(true)
  const box = useRef(null)
  const setText = (v) => { setTextState(v); DRAFTS.set(id, v) }

  const conv = useQuery({
    queryKey: ['conv', id], queryFn: () => getConversation(id), placeholderData: (p) => (p?.id === id ? p : undefined),
    // Mock ticks advance by age, so a just-sent note polls fast; otherwise a modest poll for new bank messages
    // (react-query pauses it while the tab is hidden).
    refetchInterval: (q) => (!LIVE && q.state.data?.messages.some(m => m.state === 'sending' || m.state === 'sent') ? 1000 : 15_000),
  })
  const data = conv.data
  const msgs = data?.messages || []
  // Opening a conversation (here or on the Cert page) marks it read, so its inbox dot clears.
  const loaded = conv.data?.id === id
  useEffect(() => {
    if (!loaded) return
    markSeen(id)
    qc.invalidateQueries({ queryKey: ['conv', 'list'] })
  }, [id, loaded, qc])
  const byId = Object.fromEntries(msgs.map(m => [m.id, m]))
  const chatMsgs = msgs.filter(m => m.kind !== 'a2a')
  // With a certification, the A2A view is the A2A traffic tab's control messages (the one full record), not a second feed.
  const log = useQuery({
    queryKey: ['pv', 'a2alog', data?.cflowId, 'chat'], enabled: !!data?.cflowId,
    queryFn: () => listA2ALogs(data.cflowId, { kind: 'control', pageSize: 200 }), refetchInterval: 15_000,
  })
  const a2aMsgs = data?.cflowId
    ? (log.data?.items || []).map(r => ({
      id: `log:${r.id}`, from: r.direction === 'outbound' ? 'authority' : 'bank', kind: 'a2a', agent: true, task: r.task_type, payload: r.payload, text: r.summary,
      by: r.direction === 'outbound' ? AUTHORITY : `${data.bank} agent`, at: r.created_at, latencyMs: r.latency_ms, status: r.status,
    })).sort((a, b) => new Date(a.at) - new Date(b.at))
    : msgs.filter(m => m.kind === 'a2a')
  const a2aHref = data?.cflowId ? `${EXPLORE}/cert/${data.cflowId}?tab=a2a` : null
  // An initial filter with nothing in it (e.g. Certification before any run) falls back to All.
  const filter = picked === 'all' || chatMsgs.some(m => m.kind === picked) ? picked : 'all'
  const shown = view === 'a2a' ? a2aMsgs : chatMsgs.filter(m => filter === 'all' || m.kind === filter)
  const reply = replyTo ? byId[replyTo] : null

  // The bank message a reply is for: the one chosen; else an open question (only a reply answers
  // it); else the latest bank message nobody has replied to yet.
  // An unsent AI draft answers nothing.
  const answered = new Set(msgs.filter(m => m.from === 'authority' && m.replyTo && !m.draft).map(m => m.replyTo))
  // Agent (A2A) messages are protocol traffic, not something a person answers. "Mark as handled" is
  // the last word until the bank writes again.
  const spoken = msgs.filter(m => m.handled || (!m.agent && m.from !== 'system' && !m.draft))
  const bankLast = spoken.at(-1)?.from === 'bank'
  // From every chat message, not the Show filter: what waits on you doesn't change with what you're looking at.
  const lastBank = [...chatMsgs].reverse().find(m => m.from === 'bank' && !m.agent)
  const openQuestion = [...chatMsgs].reverse().find(m => m.question?.open)
  const autoTarget = openQuestion || (lastBank && (lastBank.card?.type !== 'request' || lastBank.card.open) && !answered.has(lastBank.id) && bankLast ? lastBank : null)
  const target = view !== 'chat' ? null : reply?.from === 'bank' && !reply.agent ? reply : !reply ? autoTarget : null
  const sugg = useQuery({ queryKey: ['conv', 'sugg', id, target?.id, regen], queryFn: () => suggestReplies(id, target.id, regen), enabled: !!target && canOperate && wantSugg === target.id, staleTime: Infinity })
  // Text typed while suggested replies for a message are shown answers that message — the same
  // replyTo picking a suggestion sets. "Send as a note instead" opts out for this target.
  const implicit = !replyTo && target && asNote !== target.id ? target : null
  const answering = reply || implicit
  const draftFor = target && msgs.find(m => m.draft && m.replyTo === target.id)
  // A request card must be decided; a bank's chat line before the freeze may be answered or decided.
  const mustDecide = answering?.card?.type === 'request' && answering.card.open
  const canDecide = mustDecide || !!answering?.question?.decidable
  const dec = canDecide ? (decision || (mustDecide ? null : 'reply')) : 'reply'
  const answeringId = answering?.id
  useEffect(() => { setDecision(null) }, [answeringId])
  const openN = msgs.filter(m => m.question?.open || m.card?.open).length

  const channel = answering?.question ? answering.kind : (channelPick && data?.channels.includes(channelPick) ? channelPick : null)
    || (answering && data?.channels.includes(answering.kind) ? answering.kind : null)
    || (filter !== 'all' && data?.channels.includes(filter) ? filter : null)
    || data?.channels[0] || 'negotiation'

  const send = useMutation({
    mutationFn: () => sendMessage(id, { text, channel, replyTo: answering?.id || null, by: who, decision: dec === 'reply' ? null : dec }),
    onSuccess: () => {
      // A message sent to a channel the Show filter hides would vanish: show everything instead.
      if (filter !== 'all' && filter !== channel) setFilter('all')
      setSentTo(channel)
      setText(''); setReplyTo(null); setAsNote(null); setChannel(null); atBottom.current = true; qc.invalidateQueries({ queryKey: ['conv'] }); qc.invalidateQueries({ queryKey: ['ro'] }); qc.invalidateQueries({ queryKey: ['pv'] })
    },
  })
  useEffect(() => {
    if (!sentTo) return
    const t = setTimeout(() => setSentTo(null), 4000)
    return () => clearTimeout(t)
  }, [sentTo])
  const retry = useMutation({ mutationFn: (msgId) => retryMessage(id, msgId), onSuccess: () => qc.invalidateQueries({ queryKey: ['conv', id] }) })
  const handled = useMutation({
    mutationFn: () => markHandled(id, { by: who }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['conv'] }); qc.invalidateQueries({ queryKey: ['pv'] }) },
  })

  // Type a suggestion in, a few characters a frame. Any key (or Esc) finishes it at once.
  useEffect(() => {
    if (typing == null) return
    let i = 0
    const t = setInterval(() => {
      i = Math.min(typing.length, i + 4)
      setTextState(typing.slice(0, i))
      if (i >= typing.length) { clearInterval(t); DRAFTS.set(id, typing); setTyping(null) }
    }, 16)
    return () => clearInterval(t)
  }, [typing, id])
  const finishTyping = () => { if (typing != null) { setText(typing); setTyping(null) } }
  // A suggestion answers a specific message, so using one also makes it the reply target.
  const applySuggestion = (s) => { if (!replyTo && target) setReplyTo(target.id); box.current?.focus(); setText(''); setTyping(s.text) }
  // An AI draft is typed in like a suggestion, as a reply to the message it was drafted for.
  const takeDraft = (m) => { setReplyTo(m.replyTo && byId[m.replyTo] ? m.replyTo : null); setAsNote(null); box.current?.focus(); setText(''); setTyping(m.text) }
  const cancelReply = () => { if (replyTo) setReplyTo(null); else if (implicit) setAsNote(implicit.id) }

  // Follow new messages only when already at the bottom; otherwise offer a pill.
  const count = shown.length
  useLayoutEffect(() => {
    const el = scroller.current
    if (!el) return
    if (atBottom.current) el.scrollTop = el.scrollHeight
  }, [count, filter, view])
  const onScroll = () => {
    const el = scroller.current
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    setBottom(atBottom.current)
    if (atBottom.current) setReadCount(count)
  }
  const newPill = !bottom && count > readCount
  const toBottom = () => { const el = scroller.current; el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' }) }
  const jump = (mid) => {
    if (!byId[mid]) return
    const toA2A = byId[mid].kind === 'a2a'
    if (toA2A !== (view === 'a2a')) setView(toA2A ? 'a2a' : 'chat')
    if (!toA2A && filter !== 'all' && byId[mid].kind !== filter) setFilter('all')
    setTimeout(() => {
      document.getElementById(`msg-${id}-${mid}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setFlash(mid); setTimeout(() => setFlash(null), 1600)
    }, 30)
  }
  const startReply = (m) => { setReplyTo(m.id); setChannel(null); box.current?.focus() }
  // Opened from a link to one message (Decisions): scroll to it and highlight it, once.
  const focused = useRef(null)
  const jumpTo = useRef(jump)
  useEffect(() => { jumpTo.current = jump })
  useEffect(() => {
    if (focus && byId[focus] && focused.current !== focus) { focused.current = focus; jumpTo.current(focus) }
  }, [focus, byId])

  if (conv.error) return <div style={{ fontSize: 12, ...muted }}>{conv.error.message}</div>
  if (!data) return <span className="skeleton" style={{ width: '50%', height: 14 }} />
  const counts = Object.fromEntries(FILTERS.map(([k]) => [k, k === 'all' ? chatMsgs.length : chatMsgs.filter(m => m.kind === k).length]))
  const canSend = canOperate && !!text.trim() && !send.isPending && typing == null && !!dec

  const bubble = (m) => {
    const right = m.from === 'authority'
    const quoted = m.replyTo && byId[m.replyTo]
    if (m.draft) {
      return (
        <div key={m.id} id={`msg-${id}-${m.id}`} style={{ display: 'flex', flexDirection: 'row-reverse' }}>
          <div style={{ maxWidth: '78%', display: 'grid', gap: 3, justifyItems: 'end' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 10.5, flexDirection: 'row-reverse', ...muted }}>
              <Sparkles size={12} style={{ color: 'var(--accent)' }} />
              <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{m.by}</span>
              <span>{fmtDate(m.at)}</span>
              <Tag kind={m.kind} />
              <span style={{ fontWeight: 700, color: C.amber }}>AI draft · not sent</span>
            </div>
            <div style={{ padding: '8px 12px', borderRadius: 12, borderTopRightRadius: 4, fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap', color: 'var(--text-secondary)', background: 'transparent', border: '1px dashed var(--border)', boxShadow: flash === m.id ? '0 0 0 2px var(--accent)' : 'none' }}>
              {quoted && <button onClick={() => jump(quoted.id)} title="Show the message this draft answers" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, padding: '4px 8px', borderLeft: `3px solid ${KIND_COLOR[quoted.kind] || C.grey}`, borderTop: 'none', borderRight: 'none', borderBottom: 'none', borderRadius: 4, background: 'var(--bg-base)', cursor: 'pointer', fontSize: 11.5, color: 'var(--text-secondary)' }}><b style={{ fontSize: 11 }}>{quoted.by}</b><br />{clip(quoted.text)}</button>}
              {m.text}
              <div style={{ marginTop: 6, fontSize: 11, whiteSpace: 'normal', ...muted }}>Drafted by the negotiation agent. The bank has not seen it.</div>
            </div>
            {canOperate && <button onClick={() => takeDraft(m)} style={{ ...actBtn, color: 'var(--accent)', fontWeight: 600 }}><CornerUpLeft size={12} />Use this draft</button>}
          </div>
        </div>
      )
    }
    return (
      <div key={m.id} id={`msg-${id}-${m.id}`} tabIndex={0} onMouseEnter={() => setHover(m.id)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(m.id)}
        style={{ display: 'flex', flexDirection: right ? 'row-reverse' : 'row', gap: 8, alignItems: 'flex-end' }}>
        <div style={{ maxWidth: '78%', display: 'grid', gap: 3, justifyItems: right ? 'end' : 'start' }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 10.5, flexDirection: right ? 'row-reverse' : 'row', ...muted }}>
            {m.agent && <Bot size={12} aria-label="Agent" style={{ color: KIND_COLOR.a2a }} />}
            <span style={{ fontWeight: 600, color: 'var(--text-secondary)' }}>{m.by}</span>
            <span>{fmtDate(m.at)}</span>
            <Tag kind={m.kind} />
            <span title={`A2A message type: ${m.task}`} style={{ fontSize: 10.5 }}>{m.question ? 'Question' : right && m.task === 'clarification_response' && !m.replyTo ? 'Note' : right && m.task === 'counter_proposal' ? 'Counter-offer' : taskLabel(m.task)}</span>
          </div>
          <div style={{
            padding: '8px 12px', borderRadius: 12, fontSize: 13, lineHeight: 1.55, whiteSpace: 'pre-wrap', color: 'var(--text-primary)',
            borderTopLeftRadius: right ? 12 : 4, borderTopRightRadius: right ? 4 : 12,
            background: m.agent ? 'var(--bg-base)' : right ? 'var(--accent-subtle)' : 'var(--pv-card)', border: m.agent ? `1px dashed color-mix(in srgb, ${KIND_COLOR.a2a} 53%, transparent)` : '1px solid var(--border)',
            boxShadow: flash === m.id ? '0 0 0 2px var(--accent)' : 'none', transition: 'box-shadow 0.3s',
          }}>
            {quoted && (
              <button onClick={() => jump(quoted.id)} title="Show the original message" style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6, padding: '4px 8px', borderLeft: `3px solid ${KIND_COLOR[quoted.kind] || C.grey}`, borderTop: 'none', borderRight: 'none', borderBottom: 'none', borderRadius: 4, background: 'var(--bg-base)', cursor: 'pointer', fontSize: 11.5, color: 'var(--text-secondary)' }}>
                <b style={{ fontSize: 11 }}>{quoted.by}</b><br />{clip(quoted.text)}
              </button>
            )}
            {m.agent && <b style={{ display: 'block', fontSize: 12.5 }}>{m.title}</b>}
            {m.text}
            {m.agent && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4, fontSize: 11, whiteSpace: 'normal', ...muted }}>
                <ShieldCheck size={12} style={{ color: C.green }} /><span title="Signature verified and delivery acknowledged">signed · delivered · {m.latencyMs} ms</span>
                <button onClick={() => setPayload(payload === m.id ? null : m.id)} style={{ ...actBtn, color: 'var(--accent)' }}>{payload === m.id ? 'Hide' : 'Show'} payload</button>
              </div>
            )}
            {payload === m.id && <pre className="id-mono" style={{ fontSize: 11, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 6, padding: 8, margin: '6px 0 0', overflow: 'auto', whiteSpace: 'pre' }}>{JSON.stringify(m.payload, null, 2)}</pre>}
            {m.card && (
              <div style={{ marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'var(--bg-base)', border: '1px solid var(--border-subtle)', display: 'flex', gap: 10, alignItems: 'center', fontSize: 11.5, whiteSpace: 'normal' }}>
                <span style={{ flex: 1, color: m.card.open ? C.amber : 'var(--text-secondary)' }}>{m.card.type === 'offer' ? m.card.status : `${m.card.type === 'blocker' ? 'Blocker' : 'Request'} · ${m.card.status}`}</span>
                {m.card.type === 'request' && m.card.open && canOperate && <button onClick={() => startReply(m)} style={{ ...actBtn, color: 'var(--accent)', fontWeight: 600 }}>Decide</button>}
                {m.card.type === 'blocker' && m.card.open && canOperate && <button onClick={() => setResolving(m)} style={{ ...actBtn, color: 'var(--accent)', fontWeight: 600 }}>Mark resolved</button>}
                {onDecide && m.card.type === 'request' && !m.card.open && <ArrowLink onClick={() => onDecide(data.crId)}>See in Decisions</ArrowLink>}
              </div>
            )}
            {m.question?.declined && <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: C.amber }}>{m.question.decided}</div>}
            {m.question?.decided && !m.question.declined && <div style={{ marginTop: 6, fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>Decision sent · {m.question.decided}</div>}
            {m.question?.askedBefore && <div style={{ marginTop: 4, fontSize: 11.5, ...muted }}>Asked before — <button onClick={() => jump(m.question.askedBefore)} style={{ ...actBtn, fontSize: 11.5, textDecoration: 'underline' }}>see the earlier message and its answer</button></div>}
            {m.question?.asked > 1 && <div style={{ marginTop: 4, fontSize: 11.5, ...muted }}>Asked {m.question.asked}× this round — deciding this one settles all of them</div>}
            {m.question?.repeatOf && <div style={{ marginTop: 4, fontSize: 11.5, ...muted }}>Same as <button onClick={() => jump(m.question.repeatOf)} style={{ ...actBtn, fontSize: 11.5, textDecoration: 'underline' }}>an earlier message</button> — settled together with it</div>}
            {m.hints?.length > 0 && (
              <div style={{ marginTop: 6, display: 'grid', gap: 2, fontSize: 11.5, whiteSpace: 'normal' }}>
                {m.hints.map((h, i) => (
                  <div key={i} title={h.why || undefined} style={{ color: HINT_COLOR[h.type] || 'var(--text-secondary)' }}>
                    <Sparkles size={11} style={{ verticalAlign: '-1px', marginRight: 4 }} />{h.text}
                    {h.convs?.length > 0 && <span style={muted}>: {h.convs.map(c => c.bank).join(', ')}</span>}
                  </div>
                ))}
              </div>
            )}
            {(m.question?.open || (!m.question && m.id === autoTarget?.id)) && <div style={{ marginTop: 6, fontSize: 11.5, color: C.amber }}>Waiting for your reply</div>}
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', minHeight: 16, flexDirection: right ? 'row-reverse' : 'row' }}>
            <Ticks m={m} onRetry={() => retry.mutate(m.id)} a2aHref={data.cflowId ? `${EXPLORE}/cert/${data.cflowId}?tab=a2a` : null} />
            {hover === m.id && (
              <span style={{ display: 'inline-flex', gap: 8 }}>
                {canOperate && !m.agent && (m.card?.type !== 'request' || m.card.open) && <button onClick={() => startReply(m)} aria-label="Reply to this message" style={actBtn}><CornerUpLeft size={12} />Reply</button>}
                <button onClick={() => navigator.clipboard?.writeText(m.text)} aria-label="Copy message text" style={actBtn}><Copy size={12} />Copy</button>
              </span>
            )}
          </div>
        </div>
      </div>
    )
  }

  const fill = height === 'fill'
  return (
    <div style={fill ? { display: 'flex', flexDirection: 'column', gap: 10, flex: 1, minHeight: 0 } : { display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <div role="tablist" aria-label="Conversation view" style={SEG_TRACK}>
        {[['chat', 'Chat', chatMsgs.length], ['a2a', 'A2A', a2aMsgs.filter(m => m.agent).length]].map(([k, label, n]) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => { setView(k); setReplyTo(null) }} style={{ ...segBtn(view === k), display: 'inline-flex', alignItems: 'center', gap: 6 }}>{k === 'a2a' && <Bot size={13} style={{ color: view === k ? KIND_COLOR.a2a : 'inherit' }} />}{label} <span style={{ fontWeight: 500, ...muted }}>{n}</span></button>
        ))}
      </div>
      {view === 'chat' ? (
      <div role="tablist" aria-label="Show" style={SEG_TRACK}>
        {FILTERS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={filter === k} disabled={!counts[k] && k !== 'all'} onClick={() => setFilter(k)} style={{
            ...segBtn(filter === k), cursor: counts[k] || k === 'all' ? 'pointer' : 'default',
            color: filter === k ? 'var(--text-primary)' : counts[k] || k === 'all' ? 'var(--text-secondary)' : 'var(--text-muted)',
          }}>{label} <span style={{ fontWeight: 500, ...muted }}>{counts[k]}</span></button>
        ))}
      </div>
      ) : <span style={{ fontSize: 11.5, ...muted }}>The signed agent-to-agent exchange for this certification — sent by the platform, read-only.</span>}
      {/* Hidden in live until it's decided how the marker is stored (today it would enter the negotiation AI's history). */}
      {view === 'chat' && canOperate && bankLast && !openN && (
        <Btn size="sm" icon={Check} style={{ marginLeft: 'auto' }} disabled={handled.isPending} onClick={() => handled.mutate()}
          title="The bank’s last message needs no answer. Clears “Reply needed” — nothing is sent to the bank.">Mark as handled</Btn>
      )}
      </div>
      {handled.error && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{handled.error.message}</div>}

      <div style={{ position: 'relative', ...(fill ? { flex: 1, minHeight: 0 } : null) }}>
        <div ref={scroller} onScroll={onScroll} style={{ height: fill ? '100%' : height, overflowY: 'auto', display: 'grid', gap: 12, alignContent: 'start', padding: '4px 4px 8px' }}>
          {!shown.length && <div style={{ fontSize: 12, ...muted, justifySelf: 'center', marginTop: 20 }}>{view === 'a2a' ? 'No agent messages yet — the agents start once the bank declares ready.' : 'Nothing here yet.'}</div>}
          {view === 'a2a' && a2aHref && <div style={{ fontSize: 11.5, ...muted }}>Control messages from A2A traffic, newest last. <Link to={a2aHref} style={{ fontWeight: 600 }}>Open in A2A traffic</Link> for transaction envelopes, filters and Resend.</div>}
          {view === 'a2a' && shown.length > 0 && (
            <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', background: 'var(--pv-card)' }}>
              {shown.map((m, i) => (m.from === 'system'
                ? <div key={m.id} id={`msg-${id}-${m.id}`} style={{ padding: '6px 12px', fontSize: 11.5, color: 'var(--text-secondary)', background: 'var(--pv-band)', borderTop: i ? '1px solid var(--border-subtle)' : 'none', textAlign: 'center' }}>{m.text} · {fmtDate(m.at)}</div>
                : <A2ARow key={m.id} m={m} domId={`msg-${id}-${m.id}`} first={!i} open={payload === m.id} flash={flash === m.id} onToggle={() => setPayload(payload === m.id ? null : m.id)} />))}
            </div>
          )}
          {view !== 'a2a' && shown.map(m => (m.from === 'system'
            ? <div key={m.id} id={`msg-${id}-${m.id}`} style={{ justifySelf: 'center', fontSize: 11, color: 'var(--text-secondary)', padding: '2px 10px', borderRadius: 999, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }} title={m.task}>{m.text} · {fmtDate(m.at)}</div>
            : bubble(m)))}
        </div>
        {newPill && <button onClick={toBottom} style={{ position: 'absolute', bottom: 10, left: '50%', transform: 'translateX(-50%)', display: 'inline-flex', gap: 4, alignItems: 'center', padding: '4px 12px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--bg-card)', color: 'var(--accent)', fontSize: 12, fontWeight: 600, cursor: 'pointer', boxShadow: '0 4px 14px rgba(0,0,0,0.18)' }}><ArrowDown size={12} />New messages</button>}
      </div>

      {view === 'a2a' ? null : !canOperate ? <div style={{ fontSize: 12, ...muted }}>Operators and product owners reply to banks.</div> : (
        <div style={{ display: 'grid', gap: 8, borderTop: '1px solid var(--border-subtle)', paddingTop: 10 }}>
          {target && sugg.isError && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 11.5, ...muted }}>
              <Sparkles size={12} style={{ color: 'var(--accent)' }} />
              <span>Suggested replies</span>
              <span>{sugg.error.message} {draftFor ? 'Use the AI draft above, or type your own reply.' : 'Type your own reply.'}</span>
              <button onClick={() => sugg.refetch()} style={actBtn}><RefreshCw size={11} />Try again</button>
            </div>
          )}
          {target && !sugg.isError && (
            <div style={{ display: 'grid', gap: 6 }}>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 11.5, ...muted }}>
                <Sparkles size={12} style={{ color: 'var(--accent)' }} />
                <span>Suggested replies{!reply ? <> to “{clip(target.text, 60)}”</> : ''}</span>
                {wantSugg !== target.id && <button onClick={() => setWantSugg(target.id)} style={{ ...actBtn, marginLeft: 'auto' }}><Sparkles size={11} />Suggest replies</button>}
                {sugg.data && !sugg.data.notFound && <button onClick={() => { setRegen(n => n + 1); setSource(null) }} disabled={sugg.isFetching} style={{ ...actBtn, marginLeft: 'auto' }}><RefreshCw size={11} />Regenerate</button>}
              </div>
              {sugg.isFetching && <div style={{ fontSize: 12, ...muted }}>Searching the change’s kit, BRD, decisions and the knowledge base…</div>}
              {!sugg.isFetching && sugg.data?.notFound && (
                <div style={{ padding: '8px 10px', borderRadius: 8, border: `1px dashed ${C.amber}`, fontSize: 12, display: 'grid', gap: 2 }}>
                  <b style={{ color: C.amber }}>Not in the knowledge base — this needs your answer.</b>
                  <span style={muted}>Searched {sugg.data.searched}.</span>
                </div>
              )}
              {!sugg.isFetching && sugg.data?.suggestions && (
                <div style={{ display: 'grid', gap: 6 }}>
                  {sugg.data.suggestions.map(s => (
                    <div key={s.id} style={{ display: 'grid', gap: 4 }}>
                      <button onClick={() => applySuggestion(s)} title="Type this into the message box — you can edit it before sending" style={{ textAlign: 'left', padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-primary)', fontSize: 12.5, lineHeight: 1.45, cursor: 'pointer' }}>{s.text}</button>
                      {s.sources.length > 0 && (
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', fontSize: 10.5, ...muted }}>
                          From:
                          {s.sources.map((src, i) => {
                            const k = `${s.id}:${i}`
                            return <button key={k} onClick={() => setSource(source === k ? null : k)} aria-expanded={source === k} style={{ fontSize: 10.5, padding: '1px 7px', borderRadius: 999, border: '1px solid var(--border)', background: source === k ? 'var(--accent-subtle)' : 'transparent', color: 'var(--text-secondary)', cursor: 'pointer' }}>{src.label} · {src.where}</button>
                          })}
                        </div>
                      )}
                      {s.sources.map((src, i) => source === `${s.id}:${i}` && (
                        <blockquote key={i} style={{ margin: 0, padding: '6px 10px', borderLeft: '3px solid var(--accent)', background: 'var(--bg-base)', fontSize: 12, color: 'var(--text-secondary)' }}>
                          <b style={{ fontSize: 11 }}>{src.label}</b> <span style={muted}>· {src.where}</span><br />{src.excerpt}
                        </blockquote>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {answering && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 10px', borderRadius: 6, background: 'var(--bg-base)', borderLeft: `3px solid ${KIND_COLOR[answering.kind] || C.grey}` }}>
              <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--accent)', whiteSpace: 'nowrap' }}>REPLYING TO</span>
              <button onClick={() => jump(answering.id)} style={{ flex: 1, minWidth: 0, border: 'none', background: 'none', padding: 0, textAlign: 'left', cursor: 'pointer', fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{answering.by}: {answering.text}</button>
              {reply
                ? <button onClick={cancelReply} aria-label="Cancel reply" title="Cancel reply (Esc)" style={{ border: 'none', background: 'none', cursor: 'pointer', ...muted, display: 'inline-flex' }}><X size={14} /></button>
                : <button onClick={cancelReply} title="Send what you type as a note that answers nothing (Esc)" style={{ ...actBtn, whiteSpace: 'nowrap' }}>Send as a note instead</button>}
            </div>
          )}

          {canDecide && (
            <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <div role="radiogroup" aria-label="How this reply goes out" style={SEG_TRACK}>
                {DECISIONS.filter(([k]) => !(mustDecide && k === 'reply')).map(([k, label]) => (
                  <button key={k} role="radio" aria-checked={dec === k} onClick={() => setDecision(k)} style={segBtn(dec === k)}>{label}</button>
                ))}
              </div>
              <span style={{ fontSize: 11.5, ...muted }}>{dec ? DECISION_NOTE[dec] : 'Choose how to settle this request'}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
            <textarea ref={box} aria-label={`Message to ${data.bank}`} rows={2} value={text}
              placeholder={dec === 'counter' ? `The terms you offer ${data.bank}…` : dec === 'reject' ? `Why ${data.bank}’s request cannot be accepted…` : dec === 'accept' ? `What ${data.bank} should know about the acceptance…` : answering?.question ? `Answer ${data.bank}’s question…` : answering ? `Reply to ${data.bank}…` : `Message ${data.bank}…`}
              onChange={e => { if (typing == null) setText(e.target.value) }}
              onKeyDown={(e) => {
                if (typing != null) { e.preventDefault(); finishTyping(); return }
                if (e.key === 'Escape' && answering) { e.preventDefault(); cancelReply(); return }
                // Enter sends; Shift+Enter is a new line. isComposing: don't send mid-IME (Hindi/CJK).
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend) send.mutate() }
              }}
              style={{ flex: 1, padding: '9px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)', fontSize: 13, resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.5, minHeight: 40 }} />
            <Btn variant="primary" icon={Send} disabled={!canSend} onClick={() => send.mutate()}>{!dec || dec === 'reply' ? 'Send' : `Send ${DECISIONS.find(([k]) => k === dec)[1].toLowerCase()}`}</Btn>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 11, ...muted }}>
            <span>To</span>
            {answering?.question || data.channels.length < 2
              ? <Tag kind={channel} />
              : (
                <select aria-label="Channel" value={channel} onChange={e => setChannel(e.target.value)} style={{ fontSize: 11, padding: '2px 4px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}>
                  {data.channels.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
                </select>
              )}
            <span>{reply ? 'Reply — answers the message you picked' : implicit ? 'Reply — answers the message the suggestions are for' : channel === 'blocker' ? 'Update on the open blocker' : 'Note — answers nothing; use Reply on a message to answer it'}</span>
            <span style={{ marginLeft: 'auto' }}>Enter to send · Shift+Enter for a new line{typing != null ? ' · any key finishes typing' : ''}</span>
          </div>
          {send.error && <div style={{ fontSize: 12, color: 'var(--danger)' }}>{send.error.message}</div>}
          {resolving && <ResolveBlockerDialog bank={data.bank} blocker={resolving.text}
            onResolve={(reason) => decideRequest(data.crId, resolving.card.key, 'resolve', reason)}
            onDone={() => { setResolving(null); qc.invalidateQueries({ queryKey: ['conv'] }); qc.invalidateQueries({ queryKey: ['ro'] }) }}
            onClose={() => setResolving(null)} />}
          {sentTo && !send.error && <div role="status" style={{ fontSize: 12, color: C.green, display: 'inline-flex', gap: 4, alignItems: 'center' }}><Check size={12} />Sent to {KIND_LABEL[sentTo]}</div>}
        </div>
      )}
    </div>
  )
}

const actBtn = { display: 'inline-flex', alignItems: 'center', gap: 3, border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: 11, color: 'var(--text-muted)' }
