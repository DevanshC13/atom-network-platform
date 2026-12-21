// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Everything about ONE case in ONE certification + round, as reusable pieces:
 *   <CaseDetail>   — header + tabs (or stacked sections) combining all of the below
 *   <CaseResult>   — expected vs actual, outcome, reporter
 *   <CaseTxn>      — switch legs (Request / ACK / Response / ACK XML) + A2A hops
 *   <CaseAbout>    — read-only test-case info (description, steps, notes)
 * AI check + accepted-exception decisions live in CaseDecisions.jsx.
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Copy, Check, ArrowRight } from 'lucide-react'
import { getCaseEvidence, getTestCase } from './previewApi'
import { Pill, CaseStatus, Mono, Tabs, KV, Empty } from './ui'
import { TriagePill, WaiverPill, HopState } from './bits'
import { TriageDecision, ExceptionPanel } from './CaseDecisions'
import { C, fmtDate, fmtMs, ROUNDS } from './theme'
import { LIVE } from './source'
import { AUTHORITY } from './terms'

const mono = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }
const PARTS = [['request', 'Request'], ['requestAck', 'Request ACK'], ['response', 'Response'], ['responseAck', 'Response ACK']]

function CodePane({ text, height = '42vh' }) {
  const [copied, setCopied] = useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => { navigator.clipboard?.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1200) }}
        style={{ position: 'absolute', top: 8, right: 8, display: 'inline-flex', gap: 4, alignItems: 'center', fontSize: 11, padding: '3px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-elevated)', color: 'var(--text-secondary)', cursor: 'pointer' }}>
        {copied ? <Check size={11} /> : <Copy size={11} />}{copied ? 'Copied' : 'Copy'}
      </button>
      <pre style={{ ...mono, margin: 0, fontSize: 11.5, lineHeight: 1.55, padding: '12px 14px', height, overflow: 'auto', background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text-primary)', whiteSpace: 'pre' }}>{text}</pre>
    </div>
  )
}

function useCaseEvidence(cflowId, caseName, round) {
  return useQuery({ queryKey: ['pv', 'evidence', cflowId, caseName, Number(round)], queryFn: () => getCaseEvidence(cflowId, caseName, round), enabled: !!(cflowId && caseName) })
}

export function CaseResult({ row }) {
  if (!row) return null
  const match = row.actualRc && row.actualRc === row.expectedRc
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 14 }}>
      <KV label="Outcome"><CaseStatus value={row.status} /></KV>
      <KV label="Expected codes" mono>RC {row.expectedRc} · Switch {row.expectedUpiRc}</KV>
      <KV label="Actual code" mono><span style={{ color: row.actualRc ? (match ? C.green : C.red) : undefined, fontWeight: 600 }}>{row.actualRc || 'not run yet'}</span></KV>
      <KV label="Switch's result">{{ Success: 'Passed', Failed: 'Failed', Pending: 'Not run yet' }[row.review] || row.review}</KV>
      <KV label="Reported by">{row.reporter === 'bank' ? 'Bank' : AUTHORITY}</KV>
      <KV label="Ran at">{fmtDate(row.ranAt)}</KV>
    </div>
  )
}

export function CaseTxn({ ev, height }) {
  const [view, setView] = useState('legs')
  const [leg, setLeg] = useState(0)
  const [part, setPart] = useState('request')
  if (!ev.txn) return <Empty title="Not run yet in this round">No switch traffic is recorded for this case yet.</Empty>
  return (
    <div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 12, marginBottom: 10 }}>
        <span>Txn id <Mono>{ev.txn.txnId}</Mono></span>
        <span>RRN <Mono>{ev.txn.rrn}</Mono></span>
        <span style={{ color: 'var(--text-muted)' }}>{fmtDate(ev.txn.reqTime)} → {fmtDate(ev.txn.resTime)}</span>
      </div>
      <Tabs items={[['legs', 'Switch messages'], ['hops', 'Agent messages']]} value={view} onChange={setView} />
      {view === 'legs' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '160px 1fr', gap: 12 }}>
          <div style={{ display: 'grid', gap: 4, alignContent: 'start' }}>
            {ev.txn.legs.map((l, i) => (
              <button key={l.name} onClick={() => setLeg(i)} style={{ textAlign: 'left', padding: '8px 10px', borderRadius: 6, fontSize: 12, cursor: 'pointer', border: `1px solid ${leg === i ? 'var(--accent)' : 'var(--border)'}`, background: leg === i ? 'var(--accent-subtle)' : 'var(--bg-base)', color: 'var(--text-primary)' }}>{l.name}</button>
            ))}
          </div>
          <div style={{ minWidth: 0 }}>
            <Tabs items={PARTS} value={part} onChange={setPart} />
            <CodePane text={ev.txn.legs[leg]?.[part] || ''} height={height} />
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 8 }}>
          <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>The same transaction carried over A2A through the bank&apos;s Ingress / Egress, matched by txn id.</div>
          {ev.hops.map(h => (
            <div key={h.seq} style={{ display: 'grid', gridTemplateColumns: '26px 72px 1fr auto auto', gap: 10, alignItems: 'center', padding: '9px 12px', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }}>
              <Pill color={C.blue}>{h.seq}</Pill>
              <b>{h.label}</b>
              <span style={{ minWidth: 0 }}>{h.from} <ArrowRight size={11} style={{ verticalAlign: 'middle' }} /> {h.to}</span>
              <span style={{ color: 'var(--text-muted)' }}>{fmtMs(h.latencyMs)}</span>
              <HopState hop={h} />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** `about` — the case's own description from its evidence, used when the library doesn't have it. */
export function CaseAbout({ name, about }) {
  const lib = useQuery({ queryKey: ['pv', 'testcase', name], queryFn: () => getTestCase(name), enabled: !!name, retry: false })
  const data = lib.data || about
  // The library is the mock one even in live, so a real case name is usually not in it.
  const fromSample = LIVE && !!lib.data
  if (!data && lib.isLoading) return <span className="skeleton" style={{ width: '60%', height: 14 }} />
  if (!data) return <Empty title="Not available">{name} isn’t in the test-case library{LIVE ? ' (the live library isn’t wired yet)' : ''}, so there is nothing to show about it here.</Empty>
  return (
    <div style={{ display: 'grid', gap: 14, fontSize: 12.5, lineHeight: 1.55 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12 }}>
        <KV label="Test group">{data.group}</KV>
        <KV label="API">{data.apiName}</KV>
        <KV label="Type">{data.type === 'POSITIVE' ? 'Positive' : 'Negative'}</KV>
        <KV label="Started by">{data.initiatedBy === 'BANK' ? 'Bank' : AUTHORITY}</KV>
        <KV label="Expected codes" mono>RC {data.rc} · Switch {data.upirc}</KV>
        <KV label="Version">{data.version}</KV>
        {data.dependency && <KV label="Runs after" mono>{data.dependency}</KV>}
      </div>
      <KV label="Description">{data.description}</KV>
      <KV label="Steps"><span style={{ whiteSpace: 'pre-wrap' }}>{data.steps}</span></KV>
      {data.notes && <KV label="Notes">{data.notes}</KV>}
      {data.usedInPacks && <KV label="Used in test packs">{data.usedInPacks.join(', ') || 'Not in any current pack'}</KV>}
      <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{fromSample ? 'Sample data from the built-in mock test-case library — the live library isn’t wired yet.' : 'Read-only. Test cases come from the test-case library and aren’t edited here.'}</div>
    </div>
  )
}

/**
 * All case information for one certification + round.
 * layout 'tabs' (drawer / inspector) or 'stack' (one scrolling page). `tabs` limits which sections appear.
 */
export function CaseDetail({ cflowId, caseName, round, layout = 'tabs', initialTab = 'result', tabs = ['result', 'txn', 'ai', 'exception', 'about'], codeHeight }) {
  const { data: ev, isLoading, error } = useCaseEvidence(cflowId, caseName, round)
  const [tab, setTab] = useState(initialTab)
  if (isLoading) return <span className="skeleton" style={{ width: '60%', height: 14 }} />
  if (error) return <div style={{ color: 'var(--danger)', fontSize: 12 }}>{error.message}</div>
  const row = ev.row
  const sections = {
    result: ['Result', <CaseResult key="r" row={row} />],
    txn: ['Transaction', <CaseTxn key="t" ev={ev} height={codeHeight} />],
    ai: ['AI check', row.triage ? <TriageDecision key="a" cflowId={cflowId} caseName={caseName} round={round} triage={row.triage} row={row} /> : <Empty key="a" title="No AI check">Only failed cases are checked by the AI.</Empty>],
    exception: ['Exception', <ExceptionPanel key="e" cflowId={cflowId} caseName={caseName} round={round} row={row} />],
    about: ['About this test', <CaseAbout key="b" name={caseName} about={ev.about} />],
  }
  const header = (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12, fontSize: 12 }}>
      <CaseStatus value={row.status} />
      <TriagePill triage={row.triage} />
      <WaiverPill waiver={row.waiver} />
      <span style={{ color: 'var(--text-muted)' }}>{row.group} · {row.pack} · {ROUNDS.find(r => r.n === Number(round))?.label}</span>
    </div>
  )
  if (layout === 'stack') {
    return (
      <div>
        {header}
        {tabs.map(k => (
          <section key={k} style={{ padding: '12px 0', borderTop: '1px solid var(--border-subtle)' }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 10 }}>{sections[k][0]}</div>
            {sections[k][1]}
          </section>
        ))}
      </div>
    )
  }
  const badge = (k) => (k === 'ai' && row.triage?.state === 'pending') || (k === 'exception' && row.waiver?.status?.startsWith('pending')) ? '!' : null
  return (
    <div>
      {header}
      <Tabs items={tabs.map(k => [k, sections[k][0], badge(k)])} value={tabs.includes(tab) ? tab : tabs[0]} onChange={setTab} />
      {sections[tabs.includes(tab) ? tab : tabs[0]][1]}
    </div>
  )
}
