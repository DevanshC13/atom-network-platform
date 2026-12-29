// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { RotateCcw } from 'lucide-react'
import { rerunCert, canRerun } from './previewApi'
import { useRole } from './role'
import { LIVE } from './source'
import { Modal, Btn, Field, TextArea } from './ui'

/**
 * The only run action a person gets. Shown only when cases failed or went unreported, or the
 * certification is blocked (canRerun); confirm + reason required.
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
  const [app, setApp] = useState(cert.round === 2)
  const qc = useQueryClient()
  const { who } = useRole()
  const m = useMutation({
    mutationFn: () => rerunCert(cert.cflowId, reason, who, LIVE ? (app ? 'application' : 'simulator') : undefined),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['pv'] }); onClose() },
  })
  return (
    <Modal title="Re-run this certification?" subtitle={`${cert.bank} · ${cert.crTitle} · Round ${cert.round}`} onClose={onClose}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn variant="primary" icon={RotateCcw} disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Starting…' : `Start Attempt ${(cert.attempt || 0) + 1}`}</Btn></>}>
      <p style={{ margin: '0 0 12px', fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
        Atom will run every case again as Attempt {(cert.attempt || 0) + 1}, with what the partner declared when ready.
        {cert.flags?.includes('blocked') && ' This also clears the block.'}
      </p>
      {LIVE && (
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, margin: '0 0 12px' }}>
          <input type="checkbox" checked={app} onChange={e => setApp(e.target.checked)} />
          Run against the partner’s real application (Round 2) instead of the simulator
        </label>
      )}
      <Field label="Why are you re-running it?" hint="Saved with the attempt, next to who started it.">
        <TextArea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Bank fixed its simulator balance; failures were environment issues" />
      </Field>
      {m.error && <div style={{ color: 'var(--danger)', fontSize: 12, marginTop: 8 }}>{m.error.message}</div>}
    </Modal>
  )
}
