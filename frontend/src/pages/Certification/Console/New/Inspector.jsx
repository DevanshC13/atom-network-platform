// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Right-hand case inspector. `?case=` picks the case, `?leg=` the section:
 *   log    — result + switch XML legs + agent hops
 *   triage — the AI check (confirm / override)
 *   waiver — accepted exception (request, then Product Owner → Risk)
 *   about  — what the test case is (read-only)
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { X, ChevronLeft, ChevronRight, CheckCircle } from 'lucide-react'
import { getCaseEvidence, listCases } from '../common/previewApi'
import { p, useXp } from './paths'
import { CaseResult, CaseTxn, CaseAbout } from '../common/CaseEvidence'
import { TriageDecision, ExceptionPanel } from '../common/CaseDecisions'
import { TriagePill, WaiverPill } from '../common/bits'
import { Tabs, Empty, IconBtn, CaseStatus } from '../common/ui'
import { ROUNDS } from '../common/theme'
import { useDialogFocus } from '../common/useDialogFocus'

const LEGS = ['log', 'triage', 'waiver', 'about']
const qBtn = { display: 'inline-flex', alignItems: 'center', gap: 2, minHeight: 24, padding: '2px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-base)', color: 'var(--text-primary)', fontSize: 11.5, fontWeight: 600, cursor: 'pointer' }

export default function Inspector({ cflowId, caseName, round }) {
  const [sp, setSp] = useSearchParams()
  const leg = LEGS.includes(sp.get('leg')) ? sp.get('leg') : 'log'
  const { data: ev, error } = useQuery({ queryKey: ['pv', 'evidence', cflowId, caseName, Number(round)], queryFn: () => getCaseEvidence(cflowId, caseName, round) })
  const patch = (o) => setSp(prev => {
    const n = new URLSearchParams(prev)
    Object.entries(o).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)))
    return n
  }, { replace: true })

  // The decision queue: every case in this round that still needs a person, across all groups.
  const nav = useNavigate()
  const xp = useXp()
  const [last, setLast] = useState(null)
  const queue = useQuery({ queryKey: ['pv', 'attention-queue', cflowId, Number(round)], queryFn: () => listCases(cflowId, { round, status: 'attention', pageSize: 100 }), placeholderData: (prev) => prev })
  const items = queue.data?.items || []
  // The queue holds the first 100; past that, more remain than it can step through.
  const total = queue.data?.total || 0
  const more = total > items.length
  const at = items.findIndex(r => r.name === caseName)
  const legFor = (r) => (r.triage?.state === 'pending' ? 'triage' : 'waiver')
  const goTo = (r) => nav(xp(p.group(cflowId, r.pack, r.group), { round: sp.get('round'), status: sp.get('status'), case: r.name, leg: legFor(r) }))
  const neighbour = (step) => {
    const rest = items.filter(r => r.name !== caseName)
    if (!rest.length) return null
    if (at < 0) return rest[0]
    return items[(at + step + items.length) % items.length]
  }
  // After a decision, move straight to the next case that needs one.
  const onDone = (msg, { stay } = {}) => {
    if (stay) { setLast(msg); return }
    const next = neighbour(1)
    setLast(next ? `${msg}. Moved to the next case.` : `${msg}. ${more ? 'More cases still need a decision — open them from Test results.' : 'Nothing else needs a decision in this round.'}`)
    if (next && next.name !== caseName) goTo(next)
  }

  // Inline pane: no focus trap, but focus moves in, Escape closes and focus returns to the case's row.
  const ref = useDialogFocus(() => patch({ case: '', leg: '' }), { trap: false, restore: () => document.querySelector(`[data-case="${CSS.escape(caseName)}"]`) })
  // Moving to another case (Next, Previous, auto-advance) unmounts the focused button; bring focus back
  // into the pane so the keyboard user stays here and Escape still closes it.
  useEffect(() => {
    const t = setTimeout(() => {
      const el = ref.current
      if (el && !el.contains(document.activeElement)) el.querySelector('[data-autofocus]')?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(t)
  }, [caseName, leg, ref])

  const row = ev?.row
  const badge = (k) => (k === 'triage' && row?.triage?.state === 'pending') || (k === 'waiver' && row?.waiver?.status?.startsWith('pending')) ? '!' : null
  return (
    <div ref={ref} tabIndex={-1} style={{ padding: 14, outline: 'none' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginBottom: 8 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: 700 }}>Case</div>
          <h2 data-autofocus tabIndex={-1} className="id-mono" style={{ margin: 0, fontSize: 18, fontWeight: 700, outline: 'none' }}>{caseName}</h2>
          {ev && <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>{ev.bank} · {ev.crTitle} · {ROUNDS.find(r => r.n === Number(round))?.label}</div>}
        </div>
        <IconBtn icon={X} title="Close inspector" onClick={() => patch({ case: '', leg: '' })} />
      </div>
      {(items.length > 0 || last) && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', padding: '6px 10px', marginBottom: 10, borderRadius: 8, background: 'var(--bg-elevated)', border: '1px solid var(--border)', fontSize: 12 }}>
          {last && <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, color: 'var(--text-secondary)', flexBasis: '100%' }}><CheckCircle size={12} style={{ color: 'var(--success)' }} />{last}</span>}
          {items.length > 0 && <>
            <span style={{ color: 'var(--text-secondary)' }}>{at >= 0 ? <>Needs a decision: <b style={{ color: 'var(--text-primary)' }}>{at + 1} of {total}</b></> : <><b style={{ color: 'var(--text-primary)' }}>{total}</b> {total === 1 ? 'case needs' : 'cases need'} a decision</>}</span>
            <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 4 }}>
              {at >= 0 && items.length > 1 && <button onClick={() => goTo(neighbour(-1))} style={qBtn}><ChevronLeft size={13} />Previous</button>}
              {(at < 0 || items.length > 1) && <button onClick={() => goTo(neighbour(1))} style={qBtn}>{at < 0 ? 'Go to the first' : 'Next'}<ChevronRight size={13} /></button>}
            </span>
          </>}
        </div>
      )}
      {error && <Empty title="Case not found">{error.message}</Empty>}
      {!ev && !error && <span className="skeleton" style={{ width: '60%', height: 14 }} />}
      {row && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10, fontSize: 11.5 }}>
            <CaseStatus value={row.status} /><TriagePill triage={row.triage} /><WaiverPill waiver={row.waiver} />
            <span style={{ color: 'var(--text-muted)' }}>{row.group} · {row.pack}</span>
          </div>
          <Tabs value={leg} onChange={(k) => patch({ leg: k })} items={[
            ['log', 'Transaction'],
            ['triage', 'AI check', badge('triage')],
            ['waiver', 'Exception', badge('waiver')],
            ['about', 'About this test'],
          ]} />
          {leg === 'log' && (
            <div style={{ display: 'grid', gap: 16 }}>
              <CaseResult row={row} />
              <CaseTxn key={`${caseName}:${round}`} ev={ev} height="36vh" />
            </div>
          )}
          {leg === 'triage' && (row.triage
            ? <TriageDecision key={`${caseName}:${round}`} cflowId={cflowId} caseName={caseName} round={round} triage={row.triage} row={row} onDone={onDone} />
            : <Empty title="No AI check">Only failed cases are checked by the AI.</Empty>)}
          {leg === 'waiver' && <ExceptionPanel key={`${caseName}:${round}`} cflowId={cflowId} caseName={caseName} round={round} row={row} onDone={onDone} />}
          {leg === 'about' && <CaseAbout name={caseName} about={ev.about} />}
        </>
      )}
    </div>
  )
}
