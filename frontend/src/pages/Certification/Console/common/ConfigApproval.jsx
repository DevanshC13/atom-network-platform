// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Props-driven twin of pages/Certification/ConfigApprovalCard.jsx (the real one
 * calls certConfigApprovalsApi). Bank-submitted setup → optional per-field
 * corrections → effective payload preview → Approve / Send back with reason.
 */
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle } from 'lucide-react'
import { decideConfig } from './previewApi'
import { useRole } from './role'
import { Btn, Input, Field, TextArea, Pill } from './ui'
import { C, fmtDate } from './theme'
import { plural } from './glossary'
import { announce } from './useDialogFocus'

export default function ConfigApproval({ cflowId, config, compact = false }) {
  const { canOperate, who } = useRole()
  const qc = useQueryClient()
  const [overrides, setOverrides] = useState({})
  const [reason, setReason] = useState('')
  const [showJson, setShowJson] = useState(false)
  const m = useMutation({ mutationFn: (body) => decideConfig(cflowId, { ...body, by: who }), onSuccess: (_, b) => { setOverrides({}); setReason(''); qc.invalidateQueries({ queryKey: ['pv'] }); announce(b.decision === 'approve' ? 'Bank setup approved' : 'Bank setup sent back to the bank') } })
  if (!config) return null
  const pending = config.status === 'pending'
  const effective = Object.fromEntries(config.fields.map(f => [f.key, overrides[f.key] ?? config.overrides?.[f.key] ?? f.value]))
  // A correction is a field whose value now differs from what the bank sent — typing the original back undoes it.
  const original = Object.fromEntries(config.fields.map(f => [f.key, f.value]))
  const corrections = Object.fromEntries(Object.entries(overrides).filter(([k, v]) => String(v) !== String(original[k])))
  const nCorr = Object.keys(corrections).length

  return (
    <div style={{ border: `1px solid ${pending ? C.blue : 'var(--border)'}`, borderRadius: 10, padding: compact ? 12 : 16, background: 'var(--pv-card)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <b style={{ fontSize: 13 }}>Bank setup details</b>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>received {fmtDate(config.submittedAt)}</span>
        <span style={{ marginLeft: 'auto' }}>
          {pending ? <Pill color={C.blue}>Waiting for approval</Pill>
            : config.status === 'approved' ? <Pill color={C.green}>Approved by {config.decidedBy}</Pill>
              : config.status === 'rejected' ? <Pill color={C.amber}>Sent back by {config.decidedBy}</Pill>
                : config.status === 'invalid' ? <Pill color={C.red}>Problems found</Pill> : <Pill color={C.grey}>Being checked</Pill>}
        </span>
      </div>
      {!pending && config.reason && (
        <div style={{ fontSize: 12, marginBottom: 10, color: 'var(--text-secondary)' }}>
          <b>{config.status === 'rejected' ? 'Reason given to the bank' : 'Note'}:</b> {config.reason}
          {config.decidedAt && <span style={{ color: 'var(--text-muted)' }}> · {fmtDate(config.decidedAt)}</span>}
        </div>
      )}
      {config.issues?.length > 0 && (
        <div style={{ display: 'grid', gap: 4, padding: '8px 10px', borderRadius: 6, background: `color-mix(in srgb, ${C.amber} 8%, transparent)`, border: `1px solid color-mix(in srgb, ${C.amber} 25%, transparent)`, marginBottom: 10 }}>
          {config.issues.map(i => <div key={i} style={{ display: 'flex', gap: 6, fontSize: 12 }}><AlertTriangle size={13} style={{ color: C.amber, flexShrink: 0, marginTop: 1 }} />{i}</div>)}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: compact ? '1fr' : 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
        {config.fields.map(f => (
          <Field key={f.key} label={f.label} highlight={String(effective[f.key]) !== String(f.value)}>
            {pending && canOperate
              ? <Input value={effective[f.key]} onChange={e => setOverrides(o => ({ ...o, [f.key]: e.target.value }))} />
              : <div className="id-mono" style={{ fontSize: 12, padding: '6px 0' }}>{effective[f.key]}</div>}
          </Field>
        ))}
      </div>
      <button onClick={() => setShowJson(s => !s)} style={{ marginTop: 10, border: 'none', background: 'transparent', color: 'var(--accent)', fontSize: 11, cursor: 'pointer', padding: 0 }}>
        {showJson ? 'Hide' : 'Show'} what will be sent to the cert switch
      </button>
      {showJson && <pre className="id-mono" style={{ fontSize: 11, background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 6, padding: 10, overflow: 'auto', margin: '6px 0 0' }}>{JSON.stringify(effective, null, 2)}</pre>}
      {pending && (canOperate ? (
        <div style={{ display: 'grid', gap: 8, marginTop: 12 }}>
          <Field label="Note (required to send back)"><TextArea rows={2} value={reason} onChange={e => setReason(e.target.value)} /></Field>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <Btn variant="primary" icon={CheckCircle} disabled={m.isPending} onClick={() => m.mutate({ decision: 'approve', overrides: corrections, reason })}>
              Approve{nCorr ? ` with ${plural(nCorr, 'correction')}` : ''}
            </Btn>
            <Btn variant="danger" disabled={!reason.trim() || m.isPending} onClick={() => m.mutate({ decision: 'reject', reason })}>Send back to bank</Btn>
            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Approving lets Atom set up the test environment straight away.</span>
          </div>
        </div>
      ) : <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 10 }}>Someone on the certification team approves bank setup details.</div>)}
      {m.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{m.error.message}</div>}
    </div>
  )
}
