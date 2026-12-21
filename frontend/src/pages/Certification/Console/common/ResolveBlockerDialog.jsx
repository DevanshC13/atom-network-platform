// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** "Mark resolved" on a blocker: a required reason, which is sent to the bank. Same pattern as the sign-off confirm. */
import { useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Btn, Modal, Field, TextArea } from './ui'

export default function ResolveBlockerDialog({ bank, blocker, rerunNote, onResolve, onDone, onClose }) {
  const [reason, setReason] = useState('')
  const m = useMutation({ mutationFn: () => onResolve(reason.trim()), onSuccess: () => onDone?.() })
  const close = () => !m.isPending && onClose()
  return (
    <Modal title="Mark the blocker resolved?" subtitle={bank} width={480} onClose={close} footer={<>
      <Btn onClick={close} disabled={m.isPending}>Cancel</Btn>
      <Btn variant="primary" disabled={!reason.trim() || m.isPending} onClick={() => m.mutate()}>{m.isPending ? 'Sending…' : 'Mark resolved'}</Btn>
    </>}>
      <div style={{ display: 'grid', gap: 12, fontSize: 13, lineHeight: 1.5 }}>
        {blocker && <div><b>Blocker:</b> {blocker}</div>}
        <Field label="Why is it resolved?">
          <TextArea autoFocus rows={3} aria-label="Why is it resolved?" value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. The bank confirmed its HSM is back up" />
        </Field>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-secondary)' }}>
          The reason is sent to the bank and the block is cleared. It cannot be undone from the console.{rerunNote ? ' Nothing is run again: to run the cases again, use Re-run instead.' : ''}
        </p>
        {m.error && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--danger)' }}>{m.error.message}</p>}
      </div>
    </Modal>
  )
}
