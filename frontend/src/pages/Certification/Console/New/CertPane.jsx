// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * The middle pane for one certification. The header (identity, status, who it
 * waits on, next step, Round + Run) stays put; the tabs mirror the CR
 * dashboard's conversation page — Messages · Transaction log — then Test
 * results (pack → group → cases), Reports & sign-off, Activity and A2A traffic.
 */
import { useEffect, useRef, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { ChevronRight, ChevronDown, ChevronUp, Play, ClipboardCheck, MessagesSquare } from 'lucide-react'
import { listCases, listGroups, listRuns, startCertification, getConversation, decideTriageBulk } from '../common/previewApi'
import { useUrlState, useDebounced } from '../common/useUrlState'
import { StatusPill, FlagPills, TechRef, BankName, BankAvatar, CountsLine, TriagePill, WaiverPill, ArrowLink } from '../common/bits'
import { Tabs, Empty, Pill, Input, SearchInput, CaseStatus, Mono, Btn, FilterChip } from '../common/ui'
import { Pager } from '../common/PagedTable'
import { ReRunButton } from '../common/ReRunDialog'
import ConfigApproval from '../common/ConfigApproval'
import Conversation from '../common/Conversation'
import { useRole } from '../common/role'
import ReportsPanel from '../common/ReportsPanel'
import ActivityFeed from '../common/ActivityFeed'
import { C, fmtDate, ago, onActivate } from '../common/theme'
import { StatusJourney, TestsCard, NeedsCard, SegBar } from './CertSummary'
import { CERT_TABS, EXPLORE, p, useXp, negotiationPath, messagesPath } from './paths'
import { TxnLog, A2ATrafficTab } from './CertTabs'
import Inspector from './Inspector'
import { announce } from '../common/useDialogFocus'
import { plural } from '../common/glossary'
import { LIVE } from '../common/source'

const th = { padding: '7px 10px', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', background: 'var(--pv-thead)' }
const td = { padding: '7px 10px', fontSize: 12, borderBottom: '1px solid var(--border-subtle)', verticalAlign: 'middle' }
const Section = ({ title, children, right }) => (
  <section style={{ marginBottom: 18 }}>
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}><b style={{ fontSize: 13 }}>{title}</b><span style={{ marginLeft: 'auto' }}>{right}</span></div>
    {children}
  </section>
)

// ── Test results (root): what needs a decision, then the test packs ─────────
const BULK_MIN = 0.9
/** Clears the obvious AI checks in one go; the uncertain ones stay for a person to look at. */
function BulkConfirm({ cflowId, round }) {
  const { canOperate, who } = useRole()
  const qc = useQueryClient()
  const [asking, setAsking] = useState(false)
  const count = useQuery({ queryKey: ['pv', 'bulk-count', cflowId, round], queryFn: () => decideTriageBulk(cflowId, round, { minConfidence: BULK_MIN, preview: true }) })
  const run = useMutation({ mutationFn: () => decideTriageBulk(cflowId, round, { minConfidence: BULK_MIN, by: who }), onSuccess: (d) => { setAsking(false); qc.invalidateQueries({ queryKey: ['pv'] }); announce(`${plural(d.n, 'AI check')} confirmed`) } })
  const n = count.data?.n || 0
  const names = count.data?.cases || []
  if (!canOperate || !n) return null
  return asking ? (
    <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
      Confirm {plural(n, 'AI check')} the AI is ≥ {BULK_MIN * 100}% sure of?
      <Btn size="sm" variant="primary" disabled={run.isPending} onClick={() => run.mutate()}>Confirm {n}</Btn>
      <Btn size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Btn>
      {names.length > 0 && <span data-testid="bulk-cases" style={{ flexBasis: '100%', color: 'var(--text-secondary)', fontFamily: 'ui-monospace, monospace', fontSize: 11.5 }}>{names.join(', ')}</span>}
      {run.error && <span style={{ flexBasis: '100%', color: 'var(--danger)' }}>{run.error.message}</span>}
    </span>
  ) : <Btn size="sm" onClick={() => setAsking(true)}>Confirm {plural(n, 'AI check')} ≥ {BULK_MIN * 100}% confident</Btn>
}

function ResultsRoot({ c, round }) {
  const xp = useXp()
  const nav = useNavigate()
  const go = (r, leg) => nav(xp(p.group(c.cflowId, r.pack, r.group), { round: round !== c.round ? round : null, status: 'attention', case: r.name, leg }))
  const [page, setPage] = useState(1)
  const todo = useQuery({ queryKey: ['pv', 'cases', c.cflowId, round, 'attention', page], queryFn: () => listCases(c.cflowId, { round, status: 'attention', page, pageSize: 20 }), placeholderData: (prev) => prev })
  // The packs on the cert are the current round's; another round's figures come from its own groups.
  const other = round !== c.round
  const rg = useQuery({ queryKey: ['pv', 'groups', c.cflowId, undefined, round], queryFn: () => listGroups(c.cflowId, { round }), enabled: other })
  const packs = !other ? c.packs : c.packs.map(pk => {
    const gs = (rg.data || []).filter(g => g.pack === pk.name)
    const sum = (k) => gs.reduce((n, g) => n + g[k], 0)
    return { ...pk, passed: sum('passed'), failed: sum('failed'), waived: sum('waived') }
  })
  return (
    <div>
      <Section title="Cases that need a decision" right={todo.data && <span style={{ display: 'inline-flex', gap: 12, alignItems: 'center' }}>{!LIVE && <BulkConfirm cflowId={c.cflowId} round={round} />}<span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{todo.data.total > todo.data.items.length ? `${todo.data.items.length} of ${todo.data.total}` : ''}</span></span>}>
        {!todo.data ? <span className="skeleton" style={{ width: '40%', height: 14 }} />
          : !todo.data.total ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Nothing to decide in this round. Failed cases show up here when the AI check or an exception needs a person.</div>
            : (
              <table style={{ width: '100%', maxWidth: 960, borderCollapse: 'collapse' }}>
                <tbody>
                  {todo.data.items.map(r => {
                    const leg = r.triage?.state === 'pending' ? 'triage' : 'waiver'
                    return (
                      <tr key={r.name} tabIndex={0} aria-label={`${r.name}: ${leg === 'triage' ? 'confirm AI check' : 'decide exception'}`} onClick={() => go(r, leg)} onKeyDown={onActivate(() => go(r, leg))} style={{ cursor: 'pointer' }}>
                        <td style={{ ...td, width: 80 }}><Mono style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{r.name}</Mono></td>
                        <td style={td}><span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}><TriagePill triage={r.triage} /><WaiverPill waiver={r.waiver} /></span></td>
                        <td style={{ ...td, color: 'var(--text-muted)' }}>{r.group} · {r.pack}</td>
                        <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}><ArrowLink as="span">{leg === 'triage' ? 'Confirm AI check' : 'Decide exception'}</ArrowLink></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
        {todo.data?.total > 20 && <Pager page={todo.data.page} pageSize={todo.data.pageSize} total={todo.data.total} onPage={setPage} />}
      </Section>
      <Section title="Test packs">
        <div style={{ display: 'grid', gap: 8 }}>
          {packs.map(pk => {
            const done = pk.passed + pk.waived
            return (
              <Link key={pk.name} to={xp(p.pack(c.cflowId, pk.name), { round: round !== c.round ? round : null })} className="pv-pack"
                style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 260px) 1fr 170px 14px', gap: 14, alignItems: 'center', padding: '10px 14px', border: '1px solid var(--border)', borderRadius: 8, background: 'var(--bg-card)', color: 'inherit', textDecoration: 'none' }}>
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontWeight: 600, fontSize: 12.5, color: 'var(--text-primary)' }}>{pk.name}</span>
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={pk.groups.join(', ')}>{pk.groups.length} {pk.groups.length === 1 ? 'group' : 'groups'} · {pk.groups.join(', ')}</span>
                </span>
                <SegBar counts={{ total: pk.total, passed: pk.passed, failed: pk.failed, waived: pk.waived }} height={10} />
                <span style={{ fontSize: 12, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  <b>{done}</b><span style={{ color: 'var(--text-muted)' }}>/{pk.total}</span>
                  {pk.failed > 0 && <><span style={{ color: 'var(--text-muted)' }}>{' · '}</span><span style={{ color: C.red, fontWeight: 600 }}>{pk.failed} failed</span></>}
                </span>
                <ChevronRight size={14} style={{ color: 'var(--text-muted)' }} />
              </Link>
            )
          })}
        </div>
        <style>{'.pv-pack:hover{border-color:var(--accent)!important}'}</style>
      </Section>
    </div>
  )
}

/** Live mode: what on this page is not read from the server yet. */
function NotConnected() {
  return <div style={{ margin: '12px 0', fontSize: 11.5, color: 'var(--text-muted)' }}>Not connected yet: test cases, transactions, A2A traffic, reports and activity for a certification. Those tabs stay empty in live mode.</div>
}

/** The Run chips, when there is more than one attempt. Rounds are switched in the Test results card. */
function RunChips({ c, onTab }) {
  const [s, set] = useUrlState({})
  const { data: runs } = useQuery({ queryKey: ['pv', 'runs', c.cflowId], queryFn: () => listRuns(c.cflowId) })
  const current = Number(s.run) || c.attempt
  const picked = runs?.find(r => r.runNumber === current)
  if (!(runs?.length > 1)) return LIVE ? <NotConnected /> : <div style={{ height: 12 }} />
  return (
    <div style={{ display: 'grid', gap: 8, margin: '12px 0' }}>
      {(
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>Attempts</span>
          {runs.map(r => {
            const on = r.runNumber === current
            return (
              <FilterChip key={r.runNumber} on={on} onClick={() => set({ run: r.runNumber === c.attempt ? '' : r.runNumber, tab: s.tab, round: s.round })}>
                Attempt {r.runNumber}{r.runNumber === c.attempt ? ' · latest' : ''}
              </FilterChip>
            )
          })}
          {picked && <span style={{ fontSize: 11.5, color: 'var(--text-muted)', marginLeft: 4, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            {fmtDate(picked.startedAt)}
            {picked.startedBy && <><span>·</span><span>{picked.startedBy}{picked.reason ? `: ${picked.reason}` : ''}</span></>}
            {picked.runNumber !== c.attempt ? <><span>·</span><CountsLine counts={picked} /></>
              : picked.unreported > 0 && !picked.failed ? <><span>·</span><span style={{ color: C.amber, fontWeight: 600 }}>{picked.unreported} not reported by the partner</span></>
              : picked.failed > 0 && <><span>·</span><button onClick={() => onTab('results')} style={{ border: 'none', background: 'none', padding: '4px 2px', margin: '-4px -2px', cursor: 'pointer', color: C.red, fontWeight: 600, fontSize: 11.5 }}>{picked.failed} failed</button></>}
          </span>}
        </div>
      )}
      {LIVE && <NotConnected />}
      {!LIVE && picked && picked.runNumber !== c.attempt && (
        <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Mock data: the tabs below show the latest attempt’s detail; an earlier attempt’s summary is shown above.</div>
      )}
    </div>
  )
}

// ── Pack + group ────────────────────────────────────────────────────────────
function PackView({ c, subset, round }) {
  const xp = useXp()
  const nav = useNavigate()
  const openGroup = (g) => nav(xp(p.group(c.cflowId, subset, g.group), { round: round !== c.round ? round : null, status: g.failed ? 'failed' : null }))
  const { data } = useQuery({ queryKey: ['pv', 'groups', c.cflowId, subset, round], queryFn: () => listGroups(c.cflowId, { pack: subset, round }) })
  if (!data) return <span className="skeleton" style={{ width: '40%', height: 14 }} />
  return (
    <Section title={<>Test groups in {subset}</>}>
      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
        <thead><tr>{['Group', 'Cases', 'Progress', 'AI checks to confirm', 'Last run'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
        <tbody>
          {data.map(g => (
            <tr key={g.group} tabIndex={0} aria-label={`Open group ${g.group}`} onClick={() => openGroup(g)} onKeyDown={onActivate(() => openGroup(g))} style={{ cursor: 'pointer' }}>
              <td style={td}><b>{g.group}</b></td>
              <td style={td}>{g.total}</td>
              <td style={td}><CountsLine counts={g} /></td>
              <td style={td}>{g.aiOpen ? <Pill color={C.amber}>{g.aiOpen}</Pill> : '—'}</td>
              <td style={{ ...td, color: 'var(--text-muted)' }}>{g.lastRunAt ? ago(g.lastRunAt) : 'not run'}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>Groups with failures open filtered to the failed cases.</div>
    </Section>
  )
}

const FILTERS = [['', 'All'], ['attention', 'Needs a decision'], ['failed', 'Failed'], ['passed', 'Passed'], ['waived', 'Accepted exception'], ['pending', 'Not run yet']]

function GroupView({ c, subset, group, round }) {
  const [s, set] = useUrlState({})
  const dq = useDebounced(s.q || '', 250)
  const f = { pack: subset, group, round, status: s.status, q: dq, page: s.page, pageSize: 50 }
  const { data, isFetching } = useQuery({ queryKey: ['pv', 'cases', c.cflowId, f], queryFn: () => listCases(c.cflowId, f), placeholderData: (prev) => prev })
  const open = (name) => set({ case: name, leg: s.leg || 'log', page: s.page }, { push: true })
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        {FILTERS.map(([k, label]) => {
          const on = (s.status || '') === k
          return <FilterChip key={k} on={on} onClick={() => set({ status: k })}>{label}</FilterChip>
        })}
        <SearchInput label="Find a case" placeholder="Case id, txn id or RRN" value={s.q || ''} onChange={v => set({ q: v })} width={220} style={{ marginLeft: 'auto' }} />
        {isFetching && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Loading…</span>}
      </div>
      {!data ? <span className="skeleton" style={{ width: '40%', height: 14 }} /> : !data.items.length ? <Empty title="No case matches">Try another filter.</Empty> : (
        <div style={{ border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['Case', 'Outcome', 'Decisions', 'Expected / actual code', 'API', 'Ran'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {data.items.map(r => {
                const sel = s.case === r.name
                return (
                  <tr key={r.name} data-case={r.name} tabIndex={0} aria-selected={sel} onClick={() => open(r.name)} onKeyDown={e => e.key === 'Enter' && open(r.name)}
                    style={{ cursor: 'pointer', background: sel ? 'var(--accent-subtle)' : undefined, boxShadow: sel ? 'inset 3px 0 0 var(--accent)' : undefined }}>
                    <td style={td}><Mono style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{r.name}</Mono></td>
                    <td style={td}><CaseStatus value={r.status} /></td>
                    <td style={td}><span style={{ display: 'inline-flex', gap: 4, flexWrap: 'wrap' }}><TriagePill triage={r.triage} /><WaiverPill waiver={r.waiver} /></span></td>
                    <td style={td}><Mono>{r.expectedRc}</Mono> / <Mono style={{ color: r.actualRc ? (r.actualRc === r.expectedRc ? C.green : C.red) : undefined, fontWeight: 600 }}>{r.actualRc || '—'}</Mono></td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{r.apiName}</td>
                    <td style={{ ...td, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{r.ranAt ? ago(r.ranAt) : '—'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => set({ page, case: s.case })} />}
    </div>
  )
}

// ── The pane ────────────────────────────────────────────────────────────────
export default function CertPane({ cert, loc, round }) {
  const xp = useXp()
  const nav = useNavigate()
  const [s, set] = useUrlState({ tab: 'messages' })
  const [setupOpen, setSetupOpen] = useState(false)
  const cid = cert.data?.cflowId
  const conv = useQuery({ queryKey: ['pv', 'conversation', cid], queryFn: () => getConversation(cid), enabled: !!cid })
  // "Open conversation" may target the tab that is already showing: scroll the panel in and focus the composer.
  const panelRef = useRef(null)
  const [jump, setJump] = useState(0)
  useEffect(() => {
    const el = panelRef.current
    if (!jump || !el) return undefined
    el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    const t = setTimeout(() => (el.querySelector('textarea:not([disabled])') || el.querySelector('[role=tab]'))?.focus({ preventScroll: true }), 400)
    return () => clearTimeout(t)
  }, [jump])
  // A case opens beside the tab content, below the cert header; bring that section into view when it opens.
  const caseName = s.case || null
  const caseOpen = !!caseName
  const ready = !!cert.data
  useEffect(() => {
    if (!caseOpen || !ready) return undefined
    // Wait for the list beside it to load, or the page is still too short to scroll.
    const t = setTimeout(() => panelRef.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 350)
    return () => clearTimeout(t)
  }, [caseOpen, ready])
  if (cert.error) return <Empty title={cert.error.status === 404 || /not found/i.test(cert.error.message) ? 'Certification not found' : 'Couldn’t load this certification'}>{cert.error.message} <Link to={EXPLORE} className="pv-link">Back to Explorer</Link></Empty>
  const c = cert.data
  if (!c) return <span className="skeleton" style={{ width: '50%', height: 16 }} />
  const deep = !!loc.subset
  const tab = deep ? 'results' : s.tab === 'hops' ? 'a2a' : CERT_TABS.some(([k]) => k === s.tab) ? s.tab : 'messages'
  const crumb = { color: 'var(--text-secondary)', textDecoration: 'none' }
  const keepRound = s.round
  const onTab = (k) => deep ? nav(xp(p.cert(c.cflowId), { tab: k === 'messages' ? null : k, round: keepRound })) : set({ tab: k, round: keepRound })
  const onRound = (n) => set({ round: n === c.round ? '' : n, tab: s.tab, run: s.run, case: '', leg: '' })
  const setup = conv.data?.config
  const onAct = (target, { channel } = {}) => {
    if (target === 'setup') return setSetupOpen(true)
    if (target !== 'messages') return onTab(target)
    if (deep) nav(xp(p.cert(c.cflowId), { ch: channel, round: keepRound }))
    else set({ tab: 'messages', ch: channel || '', round: keepRound })
    setJump(j => j + 1)
  }
  const badge = { results: c.attention.filter(a => ['failure_check', 'waiver_po', 'waiver_risk'].includes(a.kind)).reduce((n, a) => n + a.n, 0) || null }
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap', margin: '-18px -18px 6px', padding: '16px 18px 12px', borderBottom: '1px solid var(--border-subtle)',
        background: c.blockedReason ? 'var(--pv-blocked-band)' : 'var(--pv-band)', boxShadow: `inset 0 3px 0 ${c.blockedReason ? C.rose : 'var(--border)'}` }}>
        <div style={{ minWidth: 0, flex: '1 1 340px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', fontSize: 16 }}>
            <BankAvatar orgId={c.orgId} name={c.bank} size={32} />
            <BankName name={c.bank} orgId={c.orgId} />
            <span style={{ color: 'var(--text-muted)' }}>·</span>
            <Link to={`${EXPLORE}?cr=${c.crId}`} style={{ fontWeight: 600, color: 'var(--text-primary)' }}>{c.crTitle}</Link>
            <StatusPill status={c.status} />
            <FlagPills flags={c.flags.filter(f => f !== 'triage_pending')} blockedReason={c.blockedReason} />
          </div>
          <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginTop: 6 }}>
            <TechRef value={c.cflowId} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <ReRunButton cert={c} />
          <StartCertButton c={c} />
        </div>
      </div>
      <div style={{ display: 'grid', gap: 10, margin: '12px 0 4px' }}>
        <StatusJourney c={c} />
        <BankSetup cflowId={c.cflowId} cfg={setup} open={setupOpen} onOpen={setSetupOpen} />
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'stretch' }}>
          <TestsCard c={c} round={round} onRound={onRound} onGroup={(g) => nav(xp(p.group(c.cflowId, g.pack, g.group), { round: keepRound, status: 'failed' }))} />
          <NeedsCard c={c} onAct={onAct} setup={setup} onSetup={() => setSetupOpen(true)} />
        </div>
      </div>
      <RunChips c={c} onTab={onTab} />

      <Tabs value={tab} onChange={onTab} items={CERT_TABS.map(([k, label]) => [k, label, badge[k] || null])} />
      <div ref={panelRef} style={{ scrollMarginTop: 8, display: 'grid', gridTemplateColumns: caseName ? 'minmax(0, 1fr) min(520px, 46%)' : 'minmax(0, 1fr)', gap: 12, alignItems: 'start' }}>
      <div style={{ minWidth: 0 }}>
      <StablePanel k={tab}>
      {tab === 'messages' && (
        <div style={{ border: '1px solid var(--pv-pane-border)', borderRadius: 10, background: 'var(--pv-pane)', padding: 14, height: 560, display: 'flex', flexDirection: 'column', minHeight: 0, boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '-14px -14px 12px', padding: '10px 14px', borderRadius: '10px 10px 0 0', background: 'var(--pv-band)', borderBottom: '1px solid var(--border-subtle)', fontSize: 12.5 }}>
            <MessagesSquare size={14} style={{ color: 'var(--text-muted)' }} />
            <span>Conversation with <b>{c.bank}</b> <span style={{ color: 'var(--text-muted)' }}>· {c.crTitle}</span></span>
            <Link to={messagesPath(c.crId, c.bankId)} className="pv-link" style={{ marginLeft: 'auto', fontSize: 12 }}>Open in Messages</Link>
          </div>
          <Conversation key={`${c.cflowId}:${s.ch || ''}`} id={`${c.crId}:${c.bankId}`} initialFilter={s.ch || 'certification'} height="fill" onDecide={(crId) => nav(negotiationPath(crId))} />
        </div>
      )}
      {tab === 'txn' && <TxnLog cflowId={c.cflowId} round={round} />}
      {tab === 'results' && (deep ? (
        <>
          <nav aria-label="Breadcrumb" style={{ display: 'flex', gap: 4, alignItems: 'center', fontSize: 12, padding: '4px 0 8px', marginBottom: 4 }}>
            <Link to={xp(p.cert(c.cflowId), { tab: 'results', round: keepRound })} style={crumb}>All test packs</Link>
            <ChevronRight size={12} style={{ color: 'var(--text-muted)' }} />
            {loc.group ? <Link to={xp(p.pack(c.cflowId, loc.subset), { round: keepRound })} style={crumb}>{loc.subset}</Link> : <b>{loc.subset}</b>}
            {loc.group && <><ChevronRight size={12} style={{ color: 'var(--text-muted)' }} /><b>{loc.group}</b></>}
          </nav>
          {loc.group ? <GroupView key={`${loc.subset}/${loc.group}`} c={c} subset={loc.subset} group={loc.group} round={round} /> : <PackView c={c} subset={loc.subset} round={round} />}
        </>
      ) : <ResultsRoot key={round} c={c} round={round} />)}
      {tab === 'reports' && <ReportsPanel cflowId={c.cflowId} withdrawn={c.status === 'withdrawn'} />}
      {tab === 'activity' && <ActivityFeed filters={{ cflowId: c.cflowId, includeEngine: true }} showContext={false} />}
      {tab === 'a2a' && <A2ATrafficTab cflowId={c.cflowId} round={round} legacyHops={s.tab === 'hops'} />}
      </StablePanel>
      </div>
      {caseName && (
        <aside aria-label="Case inspector" style={{ position: 'sticky', top: 0, maxHeight: 'calc(100vh - 230px)', overflowY: 'auto', border: '1px solid var(--pv-pane-border)', borderRadius: 10, background: 'var(--pv-pane)', boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}>
          <Inspector cflowId={c.cflowId} caseName={caseName} round={round} />
        </aside>
      )}
      </div>
    </div>
  )
}

/**
 * Switching tabs swaps in content whose data arrives a moment later; without this the panel
 * collapses to a skeleton and springs back, bouncing the page. It keeps the previous height
 * until the new tab has had time to load, then lets the panel take its natural height.
 */
function StablePanel({ k, children }) {
  const ref = useRef(null)
  const [lastH, setLastH] = useState(0)
  const [hold, setHold] = useState({ k, h: 0 })
  if (hold.k !== k) setHold({ k, h: lastH })
  useEffect(() => {
    const el = ref.current
    const ro = new ResizeObserver(() => setLastH(el.offsetHeight))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  useEffect(() => {
    if (!hold.h) return
    const t = setTimeout(() => setHold(x => ({ ...x, h: 0 })), 700)
    return () => clearTimeout(t)
  }, [hold])
  return <div ref={ref} style={{ minHeight: hold.h || undefined }}>{children}</div>
}

/**
 * The bank's setup details (cert_config_submission). Waiting for approval → a one-row callout
 * that expands in place; once decided, its one-line summary sits in What happens next.
 * The signed exchange itself is in Messages › A2A.
 */
function BankSetup({ cflowId, cfg, open, onOpen }) {
  if (!cfg) return null
  const pending = cfg.status === 'pending'
  if (open) {
    return (
      <div>
        <ConfigApproval cflowId={cflowId} config={cfg} />
        <button onClick={() => onOpen(false)} style={{ border: 'none', background: 'none', padding: 0, marginTop: 4, color: 'var(--accent)', fontSize: 11.5, cursor: 'pointer' }}>Hide bank setup</button>
      </div>
    )
  }
  if (!pending) return null
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 14px', borderRadius: 10, border: `1px solid ${C.blue}`, borderLeft: `4px solid ${C.blue}`, background: `color-mix(in srgb, ${C.blue} 7%, var(--bg-card))`, fontSize: 12.5 }}>
      <ClipboardCheck size={16} style={{ color: C.blue, flexShrink: 0 }} />
      <span><b>Bank setup is waiting for approval</b><span style={{ color: 'var(--text-muted)' }}> · sent {fmtDate(cfg.submittedAt)}{cfg.issues?.length ? ` · ${cfg.issues.length} ${cfg.issues.length === 1 ? 'issue' : 'issues'} to check` : ''}</span></span>
      <Btn size="sm" variant="primary" onClick={() => onOpen(true)} style={{ marginLeft: 'auto' }}>Review</Btn>
    </div>
  )
}

/** Ready for cert → the one accent action. Mirrors POST …/phase-c/cert/start. */
function StartCertButton({ c }) {
  const qc = useQueryClient()
  const { canOperate, who } = useRole()
  const start = useMutation({ mutationFn: () => startCertification(c.cflowId, who), onSuccess: () => { qc.invalidateQueries({ queryKey: ['pv'] }); qc.invalidateQueries({ queryKey: ['conv'] }); announce('Certification started. Round 1 is running.') } })
  if (c.status !== 'ready_for_certification' || !canOperate) return null
  // Not startable yet: the setup callout or the blocked banner already says why.
  // The mock's setup steps (request → approval → environment) come first; the live flow has none.
  if (c.configPending || (!LIVE && c.step < 3) || c.flags?.includes('blocked')) return null
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
      {start.error && <span style={{ fontSize: 12, color: 'var(--danger)' }}>{start.error.message}</span>}
      <Btn size="sm" variant="primary" icon={Play} disabled={start.isPending || start.isSuccess} onClick={() => start.mutate()}>Start certification</Btn>
    </span>
  )
}
