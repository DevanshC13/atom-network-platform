// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Reports + sign-off for ONE certification: review / final report per test pack × round, and the sign-off .docx. */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { FileText, Printer, Download, Send } from 'lucide-react'
import { listReports, downloadSignoff, sendSignoff } from './previewApi'
import { useRole } from './role'
import { Btn, Pill, Modal } from './ui'
import ReportPreview from './ReportPreview'
import { C, ROUNDS, fmtDay } from './theme'

const STATE = { final: ['Complete', C.green], interim: ['Partial', C.amber], not_run: ['Not run yet', C.grey] }

export default function ReportsPanel({ cflowId, compact = false, withdrawn = false }) {
  const qc = useQueryClient()
  const { canOperate, who } = useRole()
  const { data } = useQuery({ queryKey: ['pv', 'reports', cflowId], queryFn: () => listReports(cflowId) })
  const [preview, setPreview] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const sign = useMutation({ mutationFn: () => sendSignoff(cflowId, who), onSuccess: () => { setConfirming(false); qc.invalidateQueries({ queryKey: ['pv'] }) } })
  const dl = useMutation({ mutationFn: () => downloadSignoff(cflowId) })
  if (!data) return <span className="skeleton" style={{ width: '50%', height: 14 }} />
  const packs = [...new Set(data.reports.map(r => r.pack))]
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: 12, borderRadius: 10, border: `1px solid ${data.signoff.sentAt ? C.green : data.signoff.ready ? C.blue : 'var(--border)'}`, background: 'var(--bg-card)' }}>
        <b style={{ fontSize: 13 }}>Sign-off</b>
        {data.signoff.sentAt ? <>
          <Pill color={C.green}>Sent {fmtDay(data.signoff.sentAt)}</Pill>
          <Btn size="sm" icon={Download} disabled={dl.isPending} onClick={() => dl.mutate()}>Download sign-off (.docx)</Btn>
        </> : data.signoff.ready ? <>
          <Pill color={C.blue}>Ready — every case passed or is an accepted exception</Pill>
          {canOperate && <Btn size="sm" variant="primary" icon={Send} disabled={sign.isPending} onClick={() => { sign.reset(); setConfirming(true) }}>Send sign-off to bank</Btn>}
        </> : data.signoff.blocked ? <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>Every case is cleared, but the certification is blocked. Clear the block before sending sign-off.</span>
        : withdrawn ? <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Not available — this bank was withdrawn from the change.</span>
        : <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>Available once every case has passed or is an accepted exception.</span>}
        {dl.error && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{dl.error.message}</span>}
      </div>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
            <th style={{ padding: '6px 8px' }}>Test pack</th>
            {ROUNDS.map(r => <th key={r.n} style={{ padding: '6px 8px' }}>{compact ? r.short : r.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {packs.map(p => (
            <tr key={p} style={{ borderTop: '1px solid var(--border-subtle)' }}>
              <td style={{ padding: '8px', fontWeight: 600 }}>{p}</td>
              {ROUNDS.map(r => {
                const rep = data.reports.find(x => x.pack === p && x.round === r.n)
                const [label, color] = STATE[rep.state]
                return (
                  <td key={r.n} style={{ padding: '8px' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <Pill color={color}>{label}</Pill>
                      <span style={{ color: 'var(--text-muted)' }}>{rep.done}/{rep.total}</span>
                      {rep.state !== 'not_run' && <>
                        <Btn size="sm" variant="ghost" icon={FileText} onClick={() => setPreview({ kind: 'review', pack: p, round: r.n })}>Review report</Btn>
                        <Btn size="sm" variant="ghost" icon={Printer} onClick={() => setPreview({ kind: 'final', pack: p, round: r.n })}>{rep.state === 'final' ? 'Final report' : 'Preview final report'}</Btn>
                      </>}
                    </div>
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {confirming && (
        <Modal title="Send sign-off to the bank?" width={460} onClose={() => !sign.isPending && setConfirming(false)} footer={<>
          <Btn onClick={() => setConfirming(false)} disabled={sign.isPending}>Cancel</Btn>
          <Btn variant="primary" icon={Send} disabled={sign.isPending} onClick={() => sign.mutate()}>{sign.isPending ? 'Sending…' : 'Send sign-off'}</Btn>
        </>}>
          <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5 }}>This marks the certification as signed off and sends the signed report to the bank. It cannot be undone from the console.</p>
          {sign.error && <p role="alert" style={{ margin: '10px 0 0', fontSize: 12, color: 'var(--danger)' }}>{sign.error.message}</p>}
        </Modal>
      )}
      {preview && <ReportPreview kind={preview.kind} cflowId={cflowId} pack={preview.pack} round={preview.round} onClose={() => setPreview(null)} />}
    </div>
  )
}
