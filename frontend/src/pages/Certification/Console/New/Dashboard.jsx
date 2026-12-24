// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Certification - new › Dashboard. One card:
 *   1. a status timeline — one circle per platform status, pipeline order, joined
 *      by a line; clicking one drops a connector into the list below and filters it;
 *   2. the list header — "Needs you" chips (combine with the status) and Activity;
 *   3. ONE server-paged list — everything, worst first, until a circle or chip narrows it.
 * Partner rollout work is a single line above, linking to the rollout page.
 * URL: ?cr=&bank=<org id, as in Explorer; an old partner-UUID link still works>&round=&exc=1&status=<assignment status>&need=<attention kind>&page=
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Activity, ArrowRight, X } from 'lucide-react'
import { getStatusBoard, listAttention, listCerts, kindsForRole, getBank } from '../common/previewApi'
import { useUrlState } from '../common/useUrlState'
import { useRole } from '../common/role'
import EntityCombobox from '../common/EntityCombobox'
import ActivityFeed from '../common/ActivityFeed'
import { PagedTable } from '../common/PagedTable'
import { RoundToggle, Btn, Pill, Drawer } from '../common/ui'
import { BankName, StatusPill, FlagPills, AttentionPill, CountsLine, ArrowLink } from '../common/bits'
import { PLAIN_STATUS, ATTENTION_KIND } from '../common/glossary'
import { C, ago } from '../common/theme'
import { rolloutNeeds, PRE_CERT } from '../common/rolloutApi'
import { LinkBtn } from './rolloutBits'
import { EXPLORE, ROLLOUT, AGING, useEntityLabels, messagesPath } from './paths'

const card = { border: '1px solid var(--border)', borderRadius: 10, background: 'var(--pv-card)' }
const fmtN = (n) => (n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const CIRCLE = 34
const LABEL_H = 30 // two lines of label, so every step's connector stub starts at the same height

const KEYFRAMES = `
@keyframes dashDrop { from { opacity: 0; transform: translateY(-10px) } to { opacity: 1; transform: none } }
@keyframes dashStub { from { transform: scaleY(0) } to { transform: scaleY(1) } }
`

function tip(t) {
  const v = PLAIN_STATUS[t.status]
  return [`${v.label} — ${t.count.toLocaleString('en-US')}`,
    t.blocked && `${t.blocked} blocked`, t.failing && `${t.failing} failing`, t.stalled && `${t.stalled} stalled`,
    '', 'Time in this status:', ...AGING.map((a, i) => `  ${a.label}: ${t.aging[i]}`),
  ].filter(x => x !== 0 && x !== false).join('\n')
}

function Step({ t, first, sel, onClick, detached }) {
  const v = PLAIN_STATUS[t.status]
  const on = sel === t.status
  const dim = sel && !on
  const empty = !t.count
  return (
    <li style={{ flex: 1, minWidth: 0, position: 'relative', textAlign: 'center', paddingBottom: 14 }}>
      {!first && <span aria-hidden style={{ position: 'absolute', top: CIRCLE / 2 - 1, left: `calc(-50% + ${CIRCLE / 2 + 5}px)`, right: `calc(50% + ${CIRCLE / 2 + 5}px)`, height: 0,
        borderTop: detached ? '2px dashed var(--border)' : '2px solid var(--border)' }} />}
      <button onClick={onClick} aria-pressed={on} title={tip(t)}
        style={{ position: 'relative', border: 'none', background: 'none', padding: 0, cursor: 'pointer', display: 'inline-flex', flexDirection: 'column', alignItems: 'center',
          opacity: dim ? 0.45 : 1, transition: 'opacity .2s', color: 'var(--text-primary)', maxWidth: '100%' }}>
        <span style={{ width: CIRCLE, height: CIRCLE, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
          fontSize: 11.5, fontWeight: 700, transition: 'transform .2s, background .2s',
          transform: on ? 'scale(1.15)' : 'none',
          background: on ? v.color : 'var(--bg-card)', color: on ? '#fff' : empty ? 'var(--text-muted)' : 'var(--text-primary)',
          border: `2px ${empty ? 'dashed' : 'solid'} ${empty ? 'var(--border)' : v.color}`,
          boxShadow: on ? `0 0 0 4px color-mix(in srgb, ${v.color} 22%, transparent)` : 'none' }}>
          {fmtN(t.count)}
        </span>
        {t.blocked > 0 && (
          <span title={`${t.blocked} blocked`} aria-label={`${t.blocked} blocked`} style={{ position: 'absolute', top: -5, left: '50%', marginLeft: CIRCLE / 2 - 8, minWidth: 14, height: 14, padding: '0 4px', borderRadius: 8,
            background: `color-mix(in srgb, ${C.rose} 16%, var(--bg-card))`, color: C.rose, fontSize: 9.5, fontWeight: 700, lineHeight: '14px', border: `1px solid color-mix(in srgb, ${C.rose} 45%, transparent)` }}>
            {fmtN(t.blocked)}
          </span>
        )}
        <span style={{ height: LABEL_H, marginTop: 6, fontSize: 11, lineHeight: 1.3, fontWeight: on ? 700 : 500, color: on ? 'var(--text-primary)' : 'var(--text-secondary)', overflow: 'hidden' }}>
          {v.label}
        </span>
      </button>
      {on && (
        <span aria-hidden style={{ position: 'absolute', left: '50%', top: CIRCLE + 6 + LABEL_H + 2, bottom: 0, width: 2, marginLeft: -1, background: v.color, transformOrigin: 'top', animation: 'dashStub .22s ease-out' }}>
          <span style={{ position: 'absolute', bottom: -1, left: -5, width: 0, height: 0, borderLeft: '6px solid transparent', borderRight: '6px solid transparent', borderTop: `7px solid ${v.color}` }} />
        </span>
      )}
    </li>
  )
}

function StatusTimeline({ tiles, sel, onPick }) {
  const pipeline = tiles.filter(t => t.status !== 'withdrawn')
  const withdrawn = tiles.find(t => t.status === 'withdrawn')
  return (
    <ol aria-label="Certifications by status" style={{ display: 'flex', listStyle: 'none', margin: 0, padding: '4px 0 0', overflowX: 'auto' }}>
      {pipeline.map((t, i) => <Step key={t.status} t={t} first={i === 0} sel={sel} onClick={() => onPick(t.status)} />)}
      {withdrawn && <Step t={withdrawn} sel={sel} detached onClick={() => onPick('withdrawn')} />}
    </ol>
  )
}

function Waiting({ r }) {
  const pills = [
    ...r.flags.filter(f => f !== 'triage_pending').map(f => <FlagPills key={f} flags={[f]} blockedReason={r.blockedReason} />),
    ...r.attention.filter(a => !['blocked', 'stalled'].includes(a.kind)).map(a => <AttentionPill key={a.kind} kind={a.kind} n={a.n} />),
  ]
  return (
    <span style={{ display: 'inline-flex', gap: 4, whiteSpace: 'nowrap', alignItems: 'center' }}>
      {pills.slice(0, 2)}
      {pills.length > 2 && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>+{pills.length - 2}</span>}
    </span>
  )
}

export default function Dashboard() {
  const [s, set] = useUrlState({})
  const nav = useNavigate()
  const { role } = useRole()
  const [activity, setActivity] = useState(false)
  // bank= is an org id (same as Explorer); the read model filters by partner id, so look it up.
  const legacyBank = /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s.bank || '')
  const bankQ = useQuery({ queryKey: ['pv', 'xp-bank', s.bank], queryFn: () => getBank(s.bank), enabled: !!s.bank && !legacyBank, retry: false })
  // An unknown org id still filters (to nothing) rather than silently showing every bank.
  const bankId = !s.bank ? undefined : legacyBank ? s.bank : bankQ.data?.id || (bankQ.error ? s.bank : undefined)
  const bankReady = !s.bank || !!bankId
  const { crLabel, bankLabel: legacyLabel } = useEntityLabels(s.cr, legacyBank ? s.bank : '')
  const bankLabel = bankQ.data ? `${bankQ.data.name} · ${bankQ.data.orgId}` : legacyLabel
  const scope = { cr: s.cr, bank: bankId, round: s.round ? Number(s.round) : undefined }
  const keep = { cr: s.cr, bank: s.bank, round: s.round, exc: s.exc, status: s.status, need: s.need }

  const board = useQuery({ queryKey: ['pv', 'statusboard', scope, s.exc], queryFn: () => getStatusBoard({ ...scope, exceptionsOnly: !!s.exc }), enabled: bankReady, placeholderData: (p) => p })
  const needFilter = { role, ...scope, exceptionsOnly: !!s.exc, status: s.status || undefined, pageSize: 1 }
  const needs = useQuery({ queryKey: ['pv', 'attention-counts', needFilter], queryFn: () => listAttention(needFilter), enabled: bankReady, placeholderData: (p) => p })
  const kinds = kindsForRole(role)

  const listFilter = { ...scope, exceptionsOnly: !!s.exc, sort: s.need ? 'actionable' : 'worst', page: s.page, pageSize: 20, status: s.status || undefined, attention: s.need || undefined }
  const list = useQuery({ queryKey: ['pv', 'dash-list', listFilter], queryFn: () => listCerts(listFilter), enabled: bankReady, placeholderData: (p) => p })

  const sel = s.status || ''
  const selV = PLAIN_STATUS[sel]
  const listTitle = selV ? selV.label : 'All certifications'
  // A partner blocked before certification: its blocker is resolved from the card in its conversation.
  const open = (row) => nav(PRE_CERT.includes(row.status) && row.flags.includes('blocked') ? messagesPath(row.crId, row.bankId) : `${EXPLORE}/cert/${row.cflowId}`)

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <style>{KEYFRAMES}</style>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <EntityCombobox kind="cr" width={260} value={s.cr || ''} valueLabel={crLabel} onSelect={(c) => set({ ...keep, cr: c?.id || '' })} placeholder="All change requests — type to pick one" />
        <EntityCombobox kind="bank" width={260} value={bankId || s.bank || ''} valueLabel={bankLabel} onSelect={(b) => set({ ...keep, bank: b?.orgId || '' })} placeholder="All banks — name, org id or handle" />
        <RoundToggle value={s.round ? Number(s.round) : null} onChange={(n) => set({ ...keep, round: n })} />
        {s.round && <Btn size="sm" variant="ghost" onClick={() => set({ ...keep, round: '' })}>Both rounds</Btn>}
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', cursor: 'pointer' }}>
          <input type="checkbox" checked={!!s.exc} onChange={e => set({ ...keep, exc: e.target.checked ? 1 : '' })} />
          Only problems
        </label>
        {bankQ.error && <span style={{ fontSize: 12, color: C.rose }}>{bankQ.error.message}</span>}
        {board.isFetching && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Updating…</span>}
      </div>

      <RolloutLine cr={s.cr} />

      <section style={{ ...card, background: 'var(--pv-pane)', borderColor: 'var(--pv-pane-border)', padding: '12px 12px 0', minWidth: 0 }} aria-label="Certifications">
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, margin: '-12px -12px 6px', padding: '9px 12px', borderRadius: '10px 10px 0 0', background: 'var(--pv-band)', borderBottom: '1px solid var(--border-subtle)' }}>
          <b style={{ fontSize: 13 }}>{(board.data?.total ?? 0).toLocaleString('en-US')} certifications</b>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>click a status to list only it · hover for time in status</span>
        </div>
        {!board.data ? <span className="skeleton" style={{ height: 86, display: 'block' }} />
          : <StatusTimeline tiles={board.data.tiles} sel={sel} onPick={(st) => set({ ...keep, status: sel === st ? '' : st, page: '' })} />}

        <div style={{ margin: '0 -12px', borderTop: `2px solid ${selV ? selV.color : 'var(--border)'}`, transition: 'border-color .2s',
          background: selV ? `color-mix(in srgb, ${selV.color} 4%, transparent)` : 'transparent', padding: '10px 12px 0', borderRadius: '0 0 10px 10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <b style={{ fontSize: 13 }}>{listTitle}</b>
            {list.data && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{list.data.total.toLocaleString('en-US')} · {listFilter.sort === 'actionable' ? 'actionable first, blocked last' : 'worst first'}</span>}
            {sel && <Btn size="sm" variant="ghost" icon={X} onClick={() => set({ ...keep, status: '', page: '' })}>Show all</Btn>}
            <span style={{ width: 1, height: 16, background: 'var(--border)', margin: '0 4px' }} />
            <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Needs you:</span>
            {!needs.data ? <span className="skeleton" style={{ width: 120, height: 14 }} /> : kinds.filter(k => needs.data.counts[k]).map(k => {
              const v = ATTENTION_KIND[k]
              const on = s.need === k
              return (
                <button key={k} onClick={() => set({ ...keep, need: on ? '' : k, page: '' })} aria-pressed={on} title={v.label}
                  style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', borderRadius: 999 }}>
                  <Pill color={v.color} style={on ? { background: v.color, color: 'var(--bg-base)', border: `1px solid ${v.color}` } : undefined}>{v.short} <b>{needs.data.counts[k].toLocaleString('en-US')}</b></Pill>
                </button>
              )
            })}
            {needs.data && !kinds.some(k => needs.data.counts[k]) && <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>nothing — Atom is running the rest</span>}
            <Btn size="sm" variant="ghost" icon={Activity} onClick={() => setActivity(true)} style={{ marginLeft: 'auto' }}>Activity</Btn>
          </div>
          <div key={`${sel}|${s.need || ''}`} style={{ animation: 'dashDrop .28s ease-out' }}>
            <PagedTable data={list.data} loading={list.isLoading} rowKey="cflowId" onRowClick={open}
              onPage={(page) => set({ ...keep, page })}
              emptyTitle="Nothing here with these filters."
              columns={[
                { key: 'bank', label: 'Bank · change', render: r => (
                  <span style={{ display: 'grid', minWidth: 0, maxWidth: 380 }}>
                    <BankName name={r.bank} orgId={r.orgId} />
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={r.crTitle}>{r.crTitle}</span>
                  </span>
                ) },
                ...(sel ? [] : [{ key: 'status', label: 'Status', render: r => <StatusPill status={r.status} /> }]),
                { key: 'needs', label: 'Needs', render: r => <Waiting r={r} /> },
                { key: 'cases', label: 'Cases · current round', render: r => r.counts.total ? <CountsLine counts={r.counts} /> : <span style={{ color: 'var(--text-muted)' }}>—</span> },
                { key: 'since', label: 'In status', render: r => <span style={{ color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{ago(r.stateSince).replace(' ago', '')}</span> },
              ]} />
          </div>
        </div>
      </section>

      {activity && (
        <Drawer title="Live activity" subtitle="Click an event to open its certification" width={420} onClose={() => setActivity(false)}>
          <ActivityFeed filters={{ cr: s.cr, bank: bankId }} limit={20} compact onOpen={(a) => nav(`${EXPLORE}/cert/${a.cflowId}?tab=activity`)} />
        </Drawer>
      )}
    </div>
  )
}

/** Partner rollout work for the Product Owner, as one line: totals by reason, and the way in. */
function RolloutLine({ cr }) {
  const nav = useNavigate()
  const q = useQuery({ queryKey: ['ro', 'needs', cr], queryFn: () => rolloutNeeds({ cr }) })
  if (!q.data?.rows.length) return null
  const sum = (k) => q.data.rows.reduce((a, r) => a + (r.items.find(x => x.kind === k)?.n || 0), 0)
  const count = (k) => q.data.rows.filter(r => r.items.some(x => x.kind === k)).length
  const parts = [
    [sum('blocked'), 'partner blocked', 'partners blocked', 'blocked', C.rose],
    [sum('decide'), 'request to decide', 'requests to decide', 'requests'],
    [sum('questions'), 'bank message to answer', 'bank messages to answer', 'questions'],
    [count('ship'), 'feedback window closed', 'feedback windows closed', 'ship'],
    [count('send'), 'change not sent', 'changes not sent', 'send'],
  ].filter(([n]) => n)
  return (
    <div style={{ ...card, padding: '8px 12px', display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
      <b style={{ fontSize: 12.5 }}>Partner rollout</b>
      <span style={{ color: 'var(--text-muted)' }}>{q.data.total} change{q.data.total === 1 ? '' : 's'} waiting on you:</span>
      {parts.map(([n, one, many, needs, color], i) => (
        <span key={one}>{i > 0 && <span style={{ color: 'var(--text-muted)', marginRight: 8 }}>·</span>}<LinkBtn style={{ color: color || 'var(--text-secondary)', fontWeight: 500 }} onClick={() => nav(`${ROLLOUT}?needs=${needs}`)}>{n} {n === 1 ? one : many}</LinkBtn></span>
      ))}
      <ArrowLink style={{ marginLeft: 'auto' }} to={ROLLOUT}>Open Partner rollout</ArrowLink>
    </div>
  )
}
