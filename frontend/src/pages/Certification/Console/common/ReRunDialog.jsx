// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { rerunCert, canRerun } from './previewApi'
import { useRole } from './role'
import { Modal, Btn, Field, TextArea } from './ui'

/**
 * The only run action a person gets. Shown only when the certification is
 * failed or blocked (canRerun); confirm + reason required.
 */
export function ReRunButton({ cert, size = 'md' }) {
  const [open, setOpen] = useState(false)
  const { canOperate } = useRole()
  if (!canRerun(cert) || !canOperate) return null
  return (
    <>
      <Btn size={size} icon={RotateCcw} onClick={() => setOpen(true)}>Re-run certification</Btn>
      {open && <ReRunDialog cert={cert} onClose={() => setOpen(false)} />}
    </>
  )
}

export default function ReRunDialog({ cert, onClose }) {
  const [reason, setReason] = useState('')
  const qc = useQueryClient()
  const { who } = useRole()
  const m = useMutation({
    mutationFn: () => rerunCert(cert.cflowId, reason, who),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pv'] }); onClose() },
  })
  return (
    <Modal title="Re-run this certification?" subtitle={`${cert.bank} · ${cert.crTitle} · Round ${cert.round}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" icon={RotateCcw} disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Starting…' : `Start Attempt ${(cert.attempt || 0) + 1}`}</Btn></>}>
      <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        Atom will run every case in Round {cert.round} again as Attempt {(cert.attempt || 0) + 1}.
        {cert.flags?.includes('blocked') && ' This also clears the block.'}
      </p>
      <Field label="Why are you re-running it?" hint="Recorded in the activity log and shown to the bank.">
        <TextArea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Bank fixed its simulator balance; failures were environment issues" />
      </Field>
      {m.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{m.error.message}</div>}
    </Modal>
  )
}
