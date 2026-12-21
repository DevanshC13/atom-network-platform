// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * The two per-case decisions a person makes, identical in every option:
 *   <TriageDecision>  accept / override the AI check (certification team)
 *   <ExceptionPanel>  request an accepted exception, then Product Owner → Risk (role-gated)
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Bot, ShieldCheck, ArrowRight } from 'lucide-react'
import { decideTriage, requestWaiver, decideWaiver } from './previewApi'
import { useRole } from './role'
import { Btn, Pill, Select, TextArea, Field } from './ui'
import { TRIAGE_LABEL, WAIVER_LABEL, triageLabel } from './glossary'
import { C, fmtDate } from './theme'
import { announce } from './useDialogFocus'
import { authority } from './terms'

/** stay(body) → true keeps the pane on this case (its next step is also decided here). */
function useDecision(fn, said, onDone, stay) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: (_, body) => { const msg = typeof said === 'function' ? said(body) : said; qc.invalidateQueries({ queryKey: ['pv'] }); announce(msg); onDone?.(msg, { stay: !!stay?.(body) }) } })
}
const errLine = (m) => m.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{m.error.message}</div>

/** The AI's causes that are not the bank's fault: only an accepted exception can excuse such a failure. */
const notBanksFault = (verdict) => verdict !== 'partner_code_bug'

/**
 * The AI check is advisory. Confirming or overriding records the team's view of the cause; it never
 * passes or excuses the case. When the agreed cause is not the bank's fault, the exception request is
 * offered right here. `row` (the case) is needed for that offer; without it only the decision shows.
 */
export function TriageDecision({ cflowId, caseName, round, triage, row, onDone }) {
  const { canOperate, who } = useRole()
  const [mode, setMode] = useState(null)
  const causes = Object.entries(TRIAGE_LABEL).filter(([k]) => k !== triage.verdict)
  const [verdict, setVerdict] = useState(causes[0]?.[0])
  const [reason, setReason] = useState('')
  // Stay on the case when the agreed cause is not the bank's, so the exception offer is seen.
  const offersException = (final) => !!row && row.status === 'failed' && !row.waiver && notBanksFault(final)
  const m = useDecision((body) => decideTriage(cflowId, caseName, round, { ...body, by: who }), (b) => (b.decision === 'override' ? `AI check on ${caseName} overridden` : `AI check on ${caseName} confirmed`), onDone,
    (b) => offersException(b.decision === 'override' ? b.verdict : triage.verdict))
  const [asking, setAsking] = useState(false)
  const v = triageLabel(triage.verdict)
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: 12, borderRadius: 8, background: 'var(--bg-base)', border: '1px solid var(--border)' }}>
        <Bot size={18} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 2 }} />
        <div style={{ fontSize: 12.5, lineHeight: 1.55 }}>
          <div style={{ marginBottom: 4 }}>
            Most likely cause: <Pill color={v.color}>{v.label}</Pill>
            {typeof triage.confidence === 'number' && <span style={{ color: 'var(--text-muted)', marginLeft: 8 }}>{Math.round(triage.confidence * 100)}% confident</span>}
          </div>
          {triage.reasoning}
        </div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        The AI check is advisory. {triage.state === 'pending' ? 'Confirming it only records' : 'The decision only records'} that the team agrees with the cause:
        the case stays <b>failed</b> and still counts against the bank. Only an approved exception excuses a failure.
      </div>
      {triage.state !== 'pending' ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
            {triage.state === 'overridden' ? 'Overridden' : 'Confirmed'} by {triage.decidedBy}{triage.reason ? ` — “${triage.reason}”` : ''}.
          </div>
          {row && row.status === 'failed' && notBanksFault(triage.verdict) && (row.waiver ? (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Exception: <Pill color={WAIVER_LABEL[row.waiver.status].color}>{WAIVER_LABEL[row.waiver.status].label}</Pill></div>
          ) : canOperate && (asking ? (
            <ExceptionPanel cflowId={cflowId} caseName={caseName} round={round} row={row} onDone={onDone} startAsking />
          ) : (
            <div style={{ display: 'grid', gap: 8, padding: 12, borderRadius: 8, border: '1px solid var(--border)', fontSize: 12, color: 'var(--text-secondary)' }}>
              Not the bank’s fault? Ask for an exception so this failure does not block the bank. Product Owner and then Risk must approve it.
              <div><Btn icon={ShieldCheck} onClick={() => setAsking(true)}>Request exception</Btn></div>
            </div>
          )))}
        </div>
      ) : !canOperate ? (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Waiting for someone to confirm.</div>
      ) : mode === 'override' ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <Field label="What is the real cause?">
            <Select value={verdict} onChange={e => setVerdict(e.target.value)} options={causes.map(([k, x]) => ({ value: k, label: x.label }))} />
          </Field>
          <Field label="Why do you disagree with the AI?"><TextArea rows={2} value={reason} onChange={e => setReason(e.target.value)} /></Field>
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn variant="primary" disabled={!reason.trim() || verdict === triage.verdict || m.isPending} onClick={() => m.mutate({ decision: 'override', verdict, reason })}>Save override</Btn>
            <Btn onClick={() => setMode(null)}>Cancel</Btn>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn variant="primary" disabled={m.isPending} onClick={() => m.mutate({ decision: 'accept' })}>Confirm AI check</Btn>
          <Btn onClick={() => setMode('override')}>Override…</Btn>
        </div>
      )}
      {errLine(m)}
    </div>
  )
}

function Step({ label, done, current, rejected, detail }) {
  const color = rejected ? C.red : done ? C.green : current ? C.amber : 'var(--text-muted)'
  return (
    <div style={{ display: 'grid', gap: 2, minWidth: 110 }}>
      <span style={{ fontSize: 12, fontWeight: 600, color }}>{rejected ? '✕ ' : done ? '✓ ' : current ? '● ' : '○ '}{label}</span>
      {detail && <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{detail}</span>}
    </div>
  )
}

export function ExceptionPanel({ cflowId, caseName, round, row, onDone, startAsking = false }) {
  const { role, canOperate, canDecideWaiver, who } = useRole()
  const [reason, setReason] = useState('')
  const [asking, setAsking] = useState(startAsking)
  const [comment, setComment] = useState({ stage: null, text: '' })
  const w = row.waiver
  const atPo = w?.status === 'pending_po'
  const req = useDecision(() => requestWaiver(cflowId, caseName, round, reason, who), 'Exception request sent to the Product Owner', onDone, () => true)
  const dec = useDecision((body) => decideWaiver(cflowId, caseName, round, { ...body, role, by: who }),
    (b) => (b.decision === 'reject' ? `Exception rejected at the ${atPo ? 'Product Owner' : 'Risk'} step` : atPo ? 'Product Owner approved — now waiting on Risk' : 'Exception approved by Risk'),
    onDone, (b) => atPo && b.decision !== 'reject')

  if (!w) {
    if (row.status !== 'failed') return <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Only failed cases can become accepted exceptions.</div>
    if (!canOperate) return <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No exception requested yet.</div>
    return asking ? (
      <div style={{ display: 'grid', gap: 10 }}>
        <Field label={`Why should ${authority} accept this failure?`} hint="Goes to the Product Owner, then Risk. Printed on the final report if approved.">
          <TextArea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Bank does not offer this product variant" />
        </Field>
        <div style={{ display: 'flex', gap: 8 }}>
          <Btn variant="primary" disabled={!reason.trim() || req.isPending} onClick={() => req.mutate()}>Send to Product Owner</Btn>
          <Btn onClick={() => setAsking(false)}>Cancel</Btn>
        </div>
        {errLine(req)}
      </div>
    ) : (
      <div style={{ display: 'grid', gap: 8, fontSize: 12, color: 'var(--text-secondary)' }}>
        If this failure should not block the bank, ask for an accepted exception. Product Owner and then Risk must approve it.
        <div><Btn icon={ShieldCheck} onClick={() => setAsking(true)}>Request accepted exception</Btn></div>
      </div>
    )
  }

  const stage = w.status
  // The decision comment is per step: the requester's reason and the PO's comment must not carry over.
  const text = comment.stage === stage ? comment.text : ''
  const canDecide = stage.startsWith('pending') && canDecideWaiver(stage)
  // The PO approved if the request reached Risk; a rejection with no Risk step was the PO's.
  const poApproved = !!w.po && (w.po.decision ? w.po.decision === 'approved' : stage !== 'rejected' || !!w.risk)
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <Step label="Requested" done detail={fmtDate(w.requestedAt)} />
        <ArrowRight size={13} style={{ color: 'var(--text-muted)' }} />
        <Step label="Product Owner" done={poApproved} rejected={!!w.po && !poApproved} current={stage === 'pending_po'} detail={w.po ? `${w.po.by} · ${fmtDate(w.po.at)}` : null} />
        <ArrowRight size={13} style={{ color: 'var(--text-muted)' }} />
        <Step label="Risk" done={stage === 'approved'} rejected={stage === 'rejected' && !!w.risk} current={stage === 'pending_risk'} detail={w.risk ? `${w.risk.by} · ${fmtDate(w.risk.at)}` : null} />
        <span style={{ marginLeft: 'auto' }}><Pill color={WAIVER_LABEL[stage].color}>{WAIVER_LABEL[stage].label}</Pill></span>
      </div>
      <div style={{ fontSize: 12.5 }}><b>Reason:</b> {w.reason}</div>
      {w.po?.reason && <div style={{ fontSize: 12.5 }}><b>Product Owner{poApproved ? '' : ' (rejected)'}:</b> {w.po.reason}</div>}
      {w.risk?.reason && <div style={{ fontSize: 12.5 }}><b>Risk{stage === 'rejected' ? ' (rejected)' : ''}:</b> {w.risk.reason}</div>}
      {canDecide ? (
        <div style={{ display: 'grid', gap: 8 }}>
          <Field label={`Your decision — ${stage === 'pending_po' ? 'Product Owner' : 'Risk'} step`}><TextArea rows={2} value={text} onChange={e => setComment({ stage, text: e.target.value })} placeholder="Comment (required to reject)" /></Field>
          <div style={{ display: 'flex', gap: 8 }}>
            <Btn variant="primary" disabled={dec.isPending} onClick={() => dec.mutate({ decision: 'approve', reason: text })}>Approve</Btn>
            <Btn variant="danger" disabled={!text.trim() || dec.isPending} onClick={() => dec.mutate({ decision: 'reject', reason: text })}>Reject</Btn>
          </div>
        </div>
      ) : stage.startsWith('pending') && (
        <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
          Only {stage === 'pending_po' ? 'the Product Owner' : 'Risk'} can decide this step.
        </div>
      )}
      {errLine(dec)}
    </div>
  )
}
