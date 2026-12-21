// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Partner rollout — the Negotiation and Kit & versions tabs.
 * Negotiation is the only place a bank's request, question or blocker is decided, and it holds the
 * BRD requirements those decisions are measured against. A decision goes to the banks the moment
 * it is made, so there is no undo; accepted and counter-offered requests become the next kit version.
 */
import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Info } from 'lucide-react'
import { listRequests, decideRequest, getKitOverview, getRules, updateRule, deleteRule, addRule, generateRules } from '../common/rolloutApi'
import DataTable from '../../../../components/cert/DataTable'
import { Btn, Empty, Input, TextArea, PreviewData } from '../common/ui'
import { LIVE } from '../common/source'
import { C, fmtDay } from '../common/theme'
import { LinkBtn, MoreMenu, Segmented } from './rolloutBits'
import { announce } from '../common/useDialogFocus'
import { useRole } from '../common/role'
import ResolveBlockerDialog from '../common/ResolveBlockerDialog'

const muted = { color: 'var(--text-muted)' }
const box = { border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }
const rowLine = (last) => ({ borderBottom: last ? 'none' : '1px solid var(--border-subtle)' })
const rowBtn = () => ({ display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 16px', width: '100%', textAlign: 'left', padding: '10px 14px', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-primary)', fontSize: 12 })
const VERDICT = { accept: 'Accept', modify: 'Modify', reject: 'Reject' }
const DONE = { accept: 'Accepted', modify: 'Counter-offer', reject: 'Rejected' }
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const who = (x) => (x.count > 1 ? plural(x.count, 'bank') : x.banks[0].name)
const bankNames = (banks, max = 6) => banks.slice(0, max).map(b => b.name).join(', ') + (banks.length > max ? ` and ${banks.length - max} more` : '')
const time = (iso) => {
  const d = new Date(iso)
  const hm = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? hm : `${fmtDay(iso)} ${hm}`
}
const recText = (rec) => (rec.verdict === 'modify' && rec.modifyTo ? `Counter-offer ${rec.modifyTo.split('→').pop().trim()}` : VERDICT[rec.verdict])

function Section({ title, count, children, action }) {
  return (
    <section style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{title}</span>
        <span style={{ ...muted, fontSize: 13 }}>{count}</span>
        {action && <span style={{ marginLeft: 'auto' }}>{action}</span>}
      </div>
      {children}
    </section>
  )
}

function Disclosure({ label, children }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{label}
      </button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  )
}

// ── Negotiation ─────────────────────────────────────────────────────────────
export function NegotiationTab({ r, view, onView, onOpenBank }) {
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div><Segmented label="Negotiation view" value={view} onChange={onView} options={[['decisions', 'Decisions'], ['rules', 'Rules']]} /></div>
      {view === 'rules' ? <RulesView r={r} /> : <DecisionsView r={r} onOpenBank={onOpenBank} />}
    </div>
  )
}

function DecisionsView({ r, onOpenBank }) {
  const qc = useQueryClient()
  const [openKey, setOpenKey] = useState(null)
  const [edit, setEdit] = useState(null) // { key, text } — counter-offer terms or reply text
  const q = useQuery({
    queryKey: ['ro', 'requests', r.crId], queryFn: () => listRequests(r.crId), placeholderData: p => p,
    // Banks answer counter-offers over time: keep listening while any answer is outstanding.
    refetchInterval: (query) => (query.state.data?.decided.some(d => d.answers?.waiting) ? 3000 : false),
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ro'] })
  // After a decision the next undecided item opens, so a queue is worked top to bottom without collapsing/expanding.
  const nextOpenKey = (done) => {
    const o = q.data?.open || []
    const order = [...o.filter(x => x.kind === 'shared' || x.kind === 'single'), ...o.filter(x => x.kind === 'question'), ...o.filter(x => x.kind === 'blocker')].map(x => x.key)
    const at = order.indexOf(done)
    return order.slice(at + 1).find(k => k !== done) || order.find(k => k !== done) || null
  }
  const said = (v) => ({ accept: 'Request accepted', reject: 'Request rejected', modify: 'Counter-offer sent', answer: 'Reply sent', resolve: 'Blocker resolved' }[v] || 'Decision sent')
  const decide = useMutation({ mutationFn: ({ key, verdict, note }) => decideRequest(r.crId, key, verdict, note), onSuccess: (_, v) => { setOpenKey(nextOpenKey(v.key)); setEdit(null); refresh(); announce(said(v.verdict)) } })
  const { canOperate } = useRole()
  const [resolving, setResolving] = useState(null) // the blocker whose "Mark resolved" dialog is open
  const [bulk, setBulk] = useState(null) // Set of request keys to apply the suggestion to
  const [bulkErr, setBulkErr] = useState(null) // { sent: [topic], failed: topic, why, notSent: [topic] } — a batch that stopped partway
  // One at a time, in order: if one fails, the ones before it have already gone to the banks.
  const applyAll = useMutation({
    mutationFn: async (rows) => {
      for (let i = 0; i < rows.length; i++) {
        const x = rows[i]
        try {
          await decideRequest(r.crId, x.key, x.rec.verdict, x.rec.verdict === 'modify' ? x.rec.modifyTo : undefined)
        } catch (e) {
          e.batch = { sent: rows.slice(0, i).map(y => y.topic), failed: x.topic, notSent: rows.slice(i + 1).map(y => y.topic) }
          throw e
        }
      }
    },
    onMutate: () => setBulkErr(null),
    onSuccess: (_, rows) => { setBulk(null); setOpenKey(null); refresh(); announce(`${plural(rows.length, 'suggested decision')} sent`) },
    onError: (e) => { setBulkErr({ ...(e.batch || { sent: [], failed: null, notSent: [] }), why: e.message }); refresh() },
  })
  // A declined counter-offer adds an open item: keep the tab badge in step.
  const openCount = q.data?.open.length
  useEffect(() => { if (openCount != null) qc.invalidateQueries({ queryKey: ['ro', 'one', r.crId] }) }, [openCount, qc, r.crId])

  if (r.stage === 'not_shipped') return <Empty title="Nothing to negotiate yet">Banks can raise requests and questions once they receive the kit.</Empty>
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const { open, decided, auto, canDecide } = q.data
  const late = decided.filter(d => d.late.length)
  const requests = open.filter(x => x.kind === 'shared' || x.kind === 'single')
  const suggested = requests.filter(x => x.rec?.verdict)
  // A "Modify" suggestion without terms cannot be sent as is: the operator writes the counter-offer on the request.
  const needsTerms = (x) => x.rec.verdict === 'modify' && !x.rec.modifyTo
  const chosen = bulk ? suggested.filter(x => bulk.has(x.key) && !needsTerms(x)) : []
  const skippedBulk = suggested.filter(needsTerms)
  const questions = open.filter(x => x.kind === 'question')
  const blockers = open.filter(x => x.kind === 'blocker')
  const toggle = (key) => { setOpenKey(openKey === key ? null : key); setEdit(null) }
  const busy = decide.isPending
  const note = <div style={{ ...muted, fontSize: 11 }}>Goes to the banks as soon as you click. It cannot be undone.</div>

  const renderRequest = (x, last) => {
    const isOpen = openKey === x.key
    const rec = x.rec || {} // live: a request has a suggestion only once the AI has clustered it
    const editing = edit?.key === x.key
    return (
      <div key={x.key} style={{ ...rowLine(last), background: openKey === x.key ? 'var(--accent-subtle)' : undefined }}>
        <button onClick={() => toggle(x.key)} aria-expanded={isOpen} style={rowBtn(isOpen)}>
          <span style={{ fontWeight: 600 }}>{x.topic}</span>
          <span style={muted}>{who(x)}</span>
          {x.declined && <span style={{ gridColumn: '1 / -1', color: C.amber }}>Declined your counter-offer ({x.declined})</span>}
          {x.conflictsWith && <span style={{ gridColumn: '1 / -1', color: C.amber }}>Conflicts with: {x.conflictsWith}</span>}
          {rec.verdict && <span style={{ ...muted, gridColumn: '1 / -1' }}>Suggested: <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{recText(rec)}</span> — {rec.why}</span>}
        </button>
        {isOpen && (
          <div style={{ padding: '4px 14px 12px', display: 'grid', gap: 10, fontSize: 12 }}>
            <div><span style={muted}>Asked:</span> {x.ask}</div>
            <div><span style={muted}>From:</span> {bankNames(x.banks)}</div>
            {canDecide && (editing ? (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <Input autoFocus aria-label="Counter-offer" placeholder={`Your counter-offer to: ${x.ask}`} value={edit.text} onChange={e => setEdit({ key: x.key, text: e.target.value })} style={{ width: 280, height: 28, boxSizing: 'border-box' }} />
                <Btn size="sm" disabled={!edit.text.trim() || busy} onClick={() => decide.mutate({ key: x.key, verdict: 'modify', note: edit.text.trim() })}>Send counter-offer to {who(x)}</Btn>
                <LinkBtn onClick={() => setEdit(null)} style={muted}>Cancel</LinkBtn>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                {['accept', 'modify', 'reject'].map(v => (
                  <Btn key={v} size="sm" disabled={busy} variant={rec.verdict === v && !bulk ? 'primary' : 'default'}
                    onClick={() => (v === 'modify' ? setEdit({ key: x.key, text: rec.modifyTo || '' }) : decide.mutate({ key: x.key, verdict: v }))}>
                    {v === 'modify' ? 'Modify…' : `${VERDICT[v]} for ${who(x)}`}{rec.verdict === v && <span style={{ fontWeight: 500, opacity: 0.85 }}>· suggested</span>}
                  </Btn>
                ))}
              </div>
            ))}
            {canDecide && note}
          </div>
        )}
      </div>
    )
  }

  // A request decided earlier this round that more banks have since asked for.
  const renderLate = (d, last) => (
    <div key={`late:${d.key}`} style={{ ...rowLine(last), padding: '10px 14px', display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 16px', fontSize: 12, alignItems: 'center' }}>
      <span style={{ fontWeight: 600 }}>{d.topic}</span>
      <span style={muted}>{plural(d.late.length, 'more bank')}</span>
      <span style={{ ...muted, gridColumn: '1 / -1' }}>
        {DONE[d.verdict]}{d.note ? ` (${d.note})` : ''} for {plural(d.count, 'bank')} at {time(d.at)}. {bankNames(d.late, 3)} asked after.
      </span>
      {canDecide && (
        <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 10, alignItems: 'center', marginTop: 4 }}>
          <Btn size="sm" disabled={busy} onClick={() => decide.mutate({ key: d.key, verdict: d.verdict, note: d.note })}>Apply same decision to {plural(d.late.length, 'bank')}</Btn>
        </div>
      )}
    </div>
  )

  const renderQuestion = (x, last) => {
    const isOpen = openKey === x.key
    const reply = edit?.key === x.key ? edit.text : x.draft
    return (
      <div key={x.key} style={{ ...rowLine(last), background: openKey === x.key ? 'var(--accent-subtle)' : undefined }}>
        <button onClick={() => toggle(x.key)} aria-expanded={isOpen} style={rowBtn(isOpen)}>
          <span style={{ fontWeight: 600 }}>{x.topic}</span>
          <span style={muted}>{x.banks[0].name}</span>
          <span style={{ ...muted, gridColumn: '1 / -1', ...(x.unknown ? { color: C.amber } : null) }}>{x.unknown ? 'Not in the knowledge base — needs your answer' : x.draft ? 'A drafted reply is waiting for you' : 'Waiting for your reply'}</span>
        </button>
        {isOpen && (
          <div style={{ padding: '4px 14px 12px', display: 'grid', gap: 8, fontSize: 12 }}>
            <TextArea rows={2} aria-label="Reply" placeholder={x.unknown ? "Write the answer…" : undefined} value={reply} readOnly={!canDecide} onChange={e => setEdit({ key: x.key, text: e.target.value })} />
            <div style={{ display: 'flex', gap: 8 }}>
              {canDecide && <Btn size="sm" disabled={!reply.trim() || busy} onClick={() => decide.mutate({ key: x.key, verdict: 'answer', note: reply.trim() })}>Send reply to {x.banks[0].name}</Btn>}
              <Btn size="sm" variant="ghost" onClick={() => onOpenBank(x.banks[0].id)}>Open conversation</Btn>
            </div>
          </div>
        )}
      </div>
    )
  }

  const renderBlocker = (x, last) => {
    const isOpen = openKey === x.key
    return (
      <div key={x.key} style={{ ...rowLine(last), background: openKey === x.key ? 'var(--accent-subtle)' : undefined }}>
        <button onClick={() => toggle(x.key)} aria-expanded={isOpen} style={rowBtn(isOpen)}>
          <span style={{ fontWeight: 600 }}>{x.banks[0].name}</span>
          <span />
          <span style={{ ...muted, gridColumn: '1 / -1' }}>{x.topic}</span>
        </button>
        {isOpen && (
          <div style={{ padding: '4px 14px 12px', display: 'flex', gap: 8 }}>
            {/* Not gated on the window: a blocker can be resolved after negotiation is closed. */}
            {canOperate && <Btn size="sm" disabled={busy} onClick={() => setResolving(x)}>Mark resolved</Btn>}
            <Btn size="sm" variant="ghost" onClick={() => onOpenBank(x.banks[0].id)}>Open conversation</Btn>
          </div>
        )}
      </div>
    )
  }

  const reqRows = [...late.map(d => ['late', d]), ...requests.map(x => ['req', x])]
  const nothing = !reqRows.length && !questions.length && !blockers.length

  return (
    <div style={{ display: 'grid', gap: 24 }}>
      {nothing && <div style={{ fontSize: 12, ...muted }}>{decided.length ? `Everything for v${q.data.version} is decided.` : 'No open requests, messages or blockers.'}</div>}
      {reqRows.length > 0 && (
        <Section title="Requests" count={reqRows.length}>
          {canDecide && suggested.length > 1 && (bulk ? (
            <div style={{ ...box, padding: 12, marginBottom: 10, display: 'grid', gap: 8, fontSize: 12 }}>
              <b>Send the suggested decision for these requests?</b>
              {suggested.filter(x => !needsTerms(x)).map(x => (
                <label key={x.key} style={{ display: 'flex', gap: 8, alignItems: 'baseline', cursor: 'pointer' }}>
                  <input type="checkbox" checked={bulk.has(x.key)} onChange={e => { const n = new Set(bulk); if (e.target.checked) n.add(x.key); else n.delete(x.key); setBulk(n) }} />
                  <span><b style={{ fontWeight: 600 }}>{x.topic}</b> <span style={muted}>· {who(x)} →</span> {recText(x.rec)}</span>
                </label>
              ))}
              {skippedBulk.length > 0 && (
                <div style={muted}>
                  Skipped — suggested Modify, but there are no counter-offer terms to send. Open the request and write them: {skippedBulk.map(x => x.topic).join('; ')}
                </div>
              )}
              {bulkErr && (
                <div role="alert" style={{ color: C.red, display: 'grid', gap: 2 }}>
                  <span>Stopped: “{bulkErr.failed}” was not sent — {bulkErr.why}</span>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    {bulkErr.sent.length ? `Already sent to the banks: ${bulkErr.sent.join('; ')}.` : 'Nothing was sent.'}
                    {bulkErr.notSent.length ? ` Not sent: ${bulkErr.notSent.join('; ')}.` : ''}
                  </span>
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <Btn size="sm" variant="primary" disabled={!chosen.length || applyAll.isPending} onClick={() => applyAll.mutate(chosen)}>Send {plural(chosen.length, 'decision')}</Btn>
                <Btn size="sm" variant="ghost" onClick={() => { setBulk(null); setBulkErr(null) }}>Cancel</Btn>
                {note}
              </div>
            </div>
          ) : (
            <div style={{ marginBottom: 10 }}><Btn size="sm" onClick={() => setBulk(new Set(suggested.filter(x => !needsTerms(x)).map(x => x.key)))}>Apply suggested decisions ({suggested.length})…</Btn></div>
          ))}
          <div style={box}>{reqRows.map(([k, x], i) => (k === 'late' ? renderLate(x, i === reqRows.length - 1) : renderRequest(x, i === reqRows.length - 1)))}</div>
        </Section>
      )}
      {questions.length > 0 && (
        <Section title="Messages to answer" count={questions.length}>
          <div style={box}>{questions.map((x, i) => renderQuestion(x, i === questions.length - 1))}</div>
        </Section>
      )}
      {blockers.length > 0 && (
        <Section title="Blockers" count={blockers.length}>
          <div style={box}>{blockers.map((x, i) => renderBlocker(x, i === blockers.length - 1))}</div>
        </Section>
      )}
      {resolving && <ResolveBlockerDialog bank={resolving.banks[0].name} blocker={resolving.topic}
        onResolve={(reason) => decideRequest(r.crId, resolving.key, 'resolve', reason)}
        onDone={() => { setOpenKey(nextOpenKey(resolving.key)); setResolving(null); refresh(); announce(said('resolve')) }}
        onClose={() => setResolving(null)} />}
      {(decided.length > 0 || auto.length > 0) && (
        <div style={{ display: 'grid', gap: 12 }}>
          {decided.length > 0 && (
            <Disclosure label={`Decided (${decided.length})`}>
              <div style={box}>
                {decided.map((d, i) => (
                  <div key={d.key} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '2px 16px', padding: '8px 14px', fontSize: 12, ...rowLine(i === decided.length - 1) }}>
                    <span>{d.topic}{d.counter ? <span style={muted}> · banks that declined the counter-offer</span> : null}</span>
                    <span style={muted}>{DONE[d.verdict]}{d.note ? ` ${d.note}` : ''}</span>
                    <span style={{ ...muted, gridColumn: '1 / -1' }}>
                      Sent to {plural(d.count, 'bank')} · {time(d.at)}
                      {d.answers && <> · <AnswerCounts a={d.answers} total={d.count} /></>}
                    </span>
                  </div>
                ))}
              </div>
            </Disclosure>
          )}
          {auto.length > 0 && (
            <Disclosure label={`Handled automatically (${auto.length})`}>
              <div style={box}>
                {auto.map((a, i) => (
                  <div key={a.key} style={{ display: 'flex', gap: 12, padding: '8px 14px', fontSize: 12, ...rowLine(i === auto.length - 1) }}>
                    <span style={{ flex: 1 }}>{a.topic}</span>
                    <span style={muted}>{a.how} · {plural(a.count, 'bank')}</span>
                  </div>
                ))}
              </div>
            </Disclosure>
          )}
        </div>
      )}
    </div>
  )
}

function AnswerCounts({ a, total }) {
  return (
    <span>
      <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>{a.agreed} of {total} agreed</span>
      {a.declined > 0 && <span style={{ color: C.amber }}> · {a.declined} declined</span>}
      {a.waiting > 0 && <span> · {a.waiting} waiting</span>}
    </span>
  )
}

// ── Negotiation › Rules (BRD requirements) ──────────────────────────────────
function RulesView({ r }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState('')
  const [tolDraft, setTolDraft] = useState({}) // id → text while typing
  const [generated, setGenerated] = useState(null)
  const q = useQuery({ queryKey: ['ro', 'rules', r.crId], queryFn: () => getRules(r.crId), placeholderData: p => p })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ro'] })
  const update = useMutation({ mutationFn: ({ id, patch }) => updateRule(r.crId, id, patch), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id) => deleteRule(r.crId, id), onSuccess: refresh })
  const add = useMutation({ mutationFn: () => addRule(r.crId, draft), onSuccess: () => { setDraft(''); refresh() } })
  const gen = useMutation({ mutationFn: () => generateRules(r.crId), onSuccess: (res) => { setGenerated(res.added); refresh() } })
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const { rules, editable } = q.data
  const commitTol = (x) => {
    const text = tolDraft[x.id]
    if (text == null) return
    setTolDraft(d => { const n = { ...d }; delete n[x.id]; return n })
    if (Number(text) !== Number(x.tol)) update.mutate({ id: x.id, patch: { tol: text } })
  }

  return (
    <Section title="BRD requirements" count={`${rules.filter(x => x.mandatory).length} mandatory · ${rules.filter(x => !x.mandatory).length} optional`}
      action={editable && (
        <span style={{ display: 'inline-flex', gap: 10, alignItems: 'center', fontSize: 12 }}>
          {generated != null && !gen.isPending && <span style={muted}>{generated ? `Added ${plural(generated, 'requirement')} from the BRD` : 'Nothing new — every BRD requirement is already here'}</span>}
          <LinkBtn disabled={gen.isPending} onClick={() => gen.mutate()}>{gen.isPending ? 'Reading the BRD…' : 'Generate from BRD'}</LinkBtn>
        </span>
      )}>
      <div style={{ fontSize: 12, ...muted }}>
        Requests against a mandatory requirement are suggested Reject. For an optional one, a request inside the tolerance is suggested Accept and one beyond it a counter-offer at the limit.
      </div>
      {LIVE && (
        <div role="note" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
          <PreviewData />
          <span>Your edits are saved, but in live they don’t change the suggestions yet — those come from the AI recommendation stored when the requests were grouped.</span>
        </div>
      )}
      <div style={box}>
        {rules.map((x, i) => (
          <div key={x.id} style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '8px 14px', fontSize: 12, ...rowLine(i === rules.length - 1 && !editable) }}>
            <span style={{ flex: 1, minWidth: 0, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <span>{x.text} <span style={{ ...muted, fontSize: 11 }}>· {x.source}</span></span>
              {x.why && <span title={`Why: ${x.why}`} aria-label={`Why: ${x.why}`} style={{ display: 'inline-flex', ...muted, cursor: 'help' }}><Info size={12} /></span>}
            </span>
            {!x.mandatory && x.unit && (
              <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center', ...muted }}>
                Tolerance ±{x.unit === '$' && ' $'}
                <input type="number" min="0" aria-label={`Tolerance for ${x.text}`} disabled={!editable}
                  value={tolDraft[x.id] ?? x.tol ?? 0}
                  onChange={e => setTolDraft(d => ({ ...d, [x.id]: e.target.value }))}
                  onBlur={() => commitTol(x)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                  style={{ width: x.unit === '$' ? 70 : 44, padding: '3px 6px', fontSize: 12, borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }} />
                {x.unit !== '$' && x.unit}
              </label>
            )}
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', ...muted, cursor: editable ? 'pointer' : 'default' }}>
              <input type="checkbox" aria-label={`Mandatory: ${x.text}`} checked={x.mandatory} disabled={!editable || update.isPending} onChange={e => update.mutate({ id: x.id, patch: { mandatory: e.target.checked } })} />Mandatory
            </label>
            {editable && <MoreMenu label={`More for ${x.text}`} size={24} items={[{ label: 'Delete', danger: true, onClick: () => remove.mutate(x.id) }]} />}
          </div>
        ))}
        {editable && (
          <form onSubmit={e => { e.preventDefault(); if (draft.trim()) add.mutate() }} style={{ display: 'flex', gap: 8, padding: '8px 14px', borderTop: rules.length ? '1px solid var(--border-subtle)' : 'none' }}>
            <Input aria-label="New requirement" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Add a requirement…" style={{ flex: 1 }} />
            <Btn size="sm" type="submit" disabled={!draft.trim() || add.isPending}>Add</Btn>
          </form>
        )}
      </div>
    </Section>
  )
}

// ── Kit & versions ──────────────────────────────────────────────────────────
export function KitTab({ r, onGoNegotiation }) {
  const q = useQuery({ queryKey: ['ro', 'kit', r.crId], queryFn: () => getKitOverview(r.crId) })
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const k = q.data

  return (
    <div style={{ display: 'grid', gap: 24 }}>
      {k.next.length > 0 && (
        <Section title={`Going into v${k.version + 1}`} count={k.next.length}>
          <div style={box}>
            {k.next.map((x, i) => (
              <div key={x.key} style={{ display: 'flex', gap: 12, padding: '8px 14px', fontSize: 12, ...rowLine(i === k.next.length - 1) }}>
                <span style={{ flex: 1 }}>{x.change}</span>
                <span style={muted}>{plural(x.banks, 'bank')} asked</span>
              </div>
            ))}
          </div>
          {k.stage === 'round_open' && <LinkBtn style={{ justifySelf: 'start' }} onClick={onGoNegotiation}>Decide the remaining requests</LinkBtn>}
        </Section>
      )}

      <Section title="Versions" count={k.ships.length || ''}>
        {k.ships.length ? (
          <DataTable rows={k.ships.map((s, i) => ({ ...s, rowId: `${s.version}:${s.at}:${i}` }))} rowKey="rowId" density="compact"
            columns={[
              { key: 'version', label: 'Version', width: 90, render: s => <b>v{s.version}</b> },
              { key: 'at', label: 'Sent', width: 170, render: s => <span>{fmtDay(s.at)} <span style={muted}>· {s.by}</span></span> },
              { key: 'partners', label: 'Partners', width: 90, render: s => s.partners.toLocaleString('en-US') },
              { key: 'items', label: 'Items', width: 70, render: s => s.items },
              { key: 'changes', label: 'What changed', render: s => s.changes?.length ? s.changes.join('; ') : <span style={muted}>{s.version === 1 ? 'First version' : 'No changes'}</span> },
            ]} />
        ) : <div style={{ fontSize: 12, ...muted }}>Nothing sent yet.</div>}
      </Section>
    </div>
  )
}
