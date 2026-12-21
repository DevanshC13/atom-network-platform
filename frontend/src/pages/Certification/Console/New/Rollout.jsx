// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Partner rollout — replaces Phase C's "Partner Collaboration" page.
 * Owns a change from "not shipped" through negotiation and implementation
 * (partners Assigned … Tested). From Ready for cert on, the Explorer owns them.
 */
import { useEffect, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, ArrowRight, UserPlus } from 'lucide-react'
import { listRollouts, getRollout, listRolloutPartners, closeRound, continueRound, removePartner, PARTNER_TYPE } from '../common/rolloutApi'
import { useUrlState, useDebounced } from '../common/useUrlState'
import { PagedTable } from '../common/PagedTable'
import { Btn, Empty, Modal, Pill, Tabs } from '../common/ui'
import { StatusDot, ArrowLink } from '../common/bits'
import { C, fmtDay } from '../common/theme'
import { EXPLORE, ROLLOUT, rolloutPath, communicatePath, addPartnersPath, messagesPath, needPath, negotiationPath } from './paths'
import { Segmented, SearchBox, MoreMenu, LinkBtn, RolloutLoadError } from './rolloutBits'
import { NegotiationTab, KitTab } from './RolloutTabs'

const n = (v) => Number(v || 0).toLocaleString('en-US')
const plural = (k, w) => `${n(k)} ${w}${k === 1 ? '' : 's'}`
const muted = { color: 'var(--text-muted)' }
const select = { padding: '6px 8px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }

const roundOf = (r) => (r.round && r.maxRounds ? ` · round ${r.round} of ${r.maxRounds}` : '')
const leftText = (h) => (h == null ? '' : ` · ${h ? `${h}h left` : 'less than 1h left'}`)

function stageText(r) {
  if (r.stage === 'not_shipped') return 'Not shipped'
  if (r.stage === 'round_open') return `v${r.version} · Feedback window open${roundOf(r)}${leftText(r.hoursLeft)}`
  if (r.stage === 'round_closed') return `v${r.version} · Feedback window closed${roundOf(r)}`
  return `v${r.version} · Negotiation closed`
}

// The round cap (NEGOTIATION_MAX_ROUNDS): "No changes, continue" in the last round freezes the change, and
// so does shipping a version above the cap.
function capNote(r) {
  if (!r.round || !r.maxRounds) return null
  const cont = r.round >= r.maxRounds && !r.pending
  const ship = r.version + 1 > r.maxRounds
  const tail = cont && ship ? `continuing or shipping v${r.version + 1} closes negotiation`
    : cont ? '“No changes, continue” closes negotiation'
    : ship ? `shipping v${r.version + 1} closes negotiation` : null
  return tail ? `Round ${r.round} of ${r.maxRounds} — ${tail}` : null // the stage line already shows the round
}

// What the feedback-window timeout does (negotiation_extended.apply_silent_acceptances + advance_or_freeze_after_close).
const windowRule = (r) => 'When the window ends, banks that have not replied are taken as accepting and their open requests are accepted; '
  + 'requests from banks that replied stay open for you. If nothing was decided, '
  + (r.round && r.maxRounds && r.round >= r.maxRounds ? 'negotiation closes (this is the final round).' : 'the next round opens on its own.')

// ── Index ───────────────────────────────────────────────────────────────────
// Changes waiting on you are listed first and read normally; the rest are dimmed.
export function RolloutIndex() {
  const nav = useNavigate()
  const [s, set] = useUrlState({})
  const dq = useDebounced(s.q || '', 200)
  const f = { q: dq, stage: s.stage, needs: s.needs, page: s.page }
  const keep = { q: s.q, stage: s.stage, needs: s.needs }
  const list = useQuery({ queryKey: ['ro', 'list', f], queryFn: () => listRollouts(f), placeholderData: (p) => p })
  const dim = (r) => (r.need ? undefined : muted)
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchBox value={s.q || ''} onChange={(q) => set({ ...keep, q })} placeholder="Search changes…" />
        <select aria-label="Stage" value={s.stage || ''} onChange={e => set({ ...keep, stage: e.target.value })} style={select}>
          <option value="">Any stage</option>
          <option value="not_shipped">Not shipped</option>
          <option value="round_open">Feedback window open</option>
          <option value="round_closed">Feedback window closed</option>
          <option value="frozen">Negotiation closed</option>
        </select>
        <select aria-label="Needs" value={s.needs || ''} onChange={e => set({ ...keep, needs: e.target.value })} style={select}>
          <option value="">Anything</option>
          <option value="blocked">Partners blocked</option>
          <option value="requests">Requests to decide</option>
          <option value="questions">Bank messages to answer</option>
          <option value="ship">Ship next version or continue</option>
          <option value="send">Not sent yet</option>
        </select>
      </div>
      <PagedTable data={list.data} loading={list.isLoading} onPage={(page) => set({ ...keep, page })} rowKey="crId"
        onRowClick={(r) => nav(r.need?.kind === 'questions' ? negotiationPath(r.crId) : r.need ? needPath(r) : rolloutPath(r.crId))}
        emptyTitle="No change matches"
        columns={[
          { key: 'title', label: 'Change', render: r => r.need ? <b title={`Waiting on you: ${r.need.text}`}>{r.title}</b> : <span style={muted}>{r.title}</span> },
          { key: 'stage', label: 'Stage', width: 260, render: r => <span style={dim(r)}>{stageText(r)}</span> },
          { key: 'partners', label: 'Active partners', width: 190, render: r => r.partners ? <span title="On this change, not counting partners that withdrew" style={{ display: 'inline-flex', gap: 8, alignItems: 'center', ...dim(r) }}>{n(r.partners)}{r.blocked > 0 && <Pill color={C.red}>{r.blocked} blocked</Pill>}</span> : <span style={muted}>—</span> },
          { key: 'requests', label: 'Open items', width: 150, render: r => (r.requests || r.questions) ? <span style={dim(r)}>{[r.requests && plural(r.requests, 'request'), r.questions && plural(r.questions, 'message')].filter(Boolean).join(' · ')}</span> : <span style={muted}>—</span> },
          { key: 'next', label: 'Your next action', width: 230, render: r => r.need ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontWeight: 600, color: r.need.kind === 'blocked' ? C.red : 'var(--text-primary)' }}>{r.need.text}<ArrowRight size={12} aria-hidden /></span> : <span style={muted}>Waiting on banks</span> },
        ]} />
    </div>
  )
}

// ── One change ──────────────────────────────────────────────────────────────
export function RolloutChange() {
  const { crId } = useParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [s, set] = useUrlState({ tab: 'partners' })
  const [confirm, setConfirm] = useState(false)
  const ro = useQuery({ queryKey: ['ro', 'one', crId], queryFn: () => getRollout(crId) })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ro'] })
  const close = useMutation({ mutationFn: () => closeRound(crId), onSuccess: () => { setConfirm(false); refresh() } })
  const cont = useMutation({ mutationFn: () => continueRound(crId), onSuccess: refresh })
  // A change arriving in Phase C for the first time goes straight to Communicate.
  // Leaving Communicate without sending sets `stay`, so Cancel does not bounce back.
  const stay = useLocation().state?.stay
  const firstTime = ro.data?.stage === 'not_shipped' && !stay
  useEffect(() => { if (firstTime) nav(communicatePath(crId), { replace: true }) }, [firstTime, crId, nav])

  if (ro.error) return <RolloutLoadError error={ro.error}><Link to={ROLLOUT}>Back to Partner rollout</Link></RolloutLoadError>
  if (!ro.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const r = ro.data

  let action = null
  if (r.stage === 'not_shipped') action = <Btn variant="primary" onClick={() => nav(communicatePath(crId))}>Communicate change</Btn>
  else if (r.stage === 'round_open') action = (
    <span style={{ display: 'inline-flex', gap: 12, alignItems: 'center' }}>
      {confirm && r.requests > 0 && <span style={{ fontSize: 12, ...muted }}>{plural(r.requests, 'request')} undecided — you can still decide them after closing; “No changes, continue” declines any left open</span>}
      <Btn variant={r.requests > 0 ? 'default' : 'primary'} disabled={close.isPending} onClick={() => (confirm ? close.mutate() : setConfirm(true))} onBlur={() => setConfirm(false)}>{confirm ? 'Click again to close the feedback window' : 'Close feedback window'}</Btn>
    </span>
  )
  else if (r.stage === 'round_closed') action = (
    <span style={{ display: 'inline-flex', gap: 14, alignItems: 'center' }}>
      {capNote(r) && <span style={{ fontSize: 12, ...muted }}>{capNote(r)}</span>}
      {!r.pending && <Btn variant="primary" disabled={cont.isPending} onClick={() => cont.mutate()}
        title={r.requests > 0 ? `Declines the ${plural(r.requests, 'undecided request')}` : undefined}>No changes, continue</Btn>}
      <Btn variant={r.pending ? 'primary' : 'default'} onClick={() => nav(communicatePath(crId, r.version + 1))}>Ship v{r.version + 1}</Btn>
    </span>
  )
  const shipped = r.stage !== 'not_shipped'

  return (
    <div>
      <Link to={ROLLOUT} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--text-muted)', textDecoration: 'none', marginBottom: 10 }}><ArrowLeft size={13} />Partner rollout</Link>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, marginBottom: 16 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{r.title}</h2>
          <div style={{ fontSize: 12, marginTop: 4, display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', ...muted }}>
            <span>{stageText(r)}</span>
            {r.partners > 0 && <><span>·</span><span title="Active = on this change, not counting partners that withdrew. Preparing = Assigned … Tested. Past bank testing = Ready for cert onwards (certifying, certified, live).">{n(r.partners)} active · {n(r.inRollout)} preparing · {n(r.inCertification)} past bank testing</span></>}
            {r.questions > 0 && <><span>·</span><LinkBtn onClick={() => set({ tab: 'negotiation', view: '' })}>{plural(r.questions, 'bank message')} to answer</LinkBtn></>}
            {r.blocked > 0 && <><span>·</span><LinkBtn style={{ color: C.red }} onClick={() => set({ tab: 'partners', status: 'blocked' })}>{r.blocked} partner{r.blocked === 1 ? '' : 's'} blocked</LinkBtn></>}
            {r.evalPassed === false && <><span>·</span><Pill color={C.amber} title="The Product Kit → Phase C quality check has not passed">Quality check not passed</Pill></>}
          </div>
          {r.stage === 'round_open' && <div style={{ fontSize: 12, marginTop: 4, maxWidth: 760, ...muted }}>{windowRule(r)}</div>}
        </div>
        {action}
        <MoreMenu items={[
          { label: 'View in Explorer', onClick: () => nav(`${EXPLORE}/cr/${crId}?by=cr`), hidden: !r.partners },
          { label: 'A2A logs', onClick: () => nav(`/admin/a2a-logs?change_request_id=${crId}`), hidden: !shipped },
          { label: 'Add partners', onClick: () => nav(addPartnersPath(crId)), hidden: !shipped },
        ]} />
      </div>
      <Tabs value={s.tab} onChange={(tab) => set({ tab })} items={[
        ['partners', 'Partners preparing', r.inRollout || null],
        ['negotiation', 'Negotiation', r.requests + r.blocked + (r.questions || 0) || null],
        ['kit', 'Kit & versions'],
      ]} />
      {s.tab === 'partners' && <PartnersTab r={r} s={s} set={set} onRefresh={refresh} />}
      {s.tab === 'negotiation' && <NegotiationTab r={r} view={s.view || 'decisions'} onView={(view) => set({ view })} onOpenBank={(bankId) => nav(messagesPath(crId, bankId))} />}
      {s.tab === 'kit' && <KitTab r={r} onGoNegotiation={() => set({ tab: 'negotiation', view: '' })} />}
    </div>
  )
}

const STATUS_TEXT = {
  assigned: () => ['Assigned', 'not sent', C.grey],
  received: () => ['Kit received', null, C.blue],
  accepted: (x) => ['Accepted', x.kickoffAt ? `kickoff ${fmtDay(x.kickoffAt)}` : null, C.cyan],
  applied: () => ['Applied', null, C.amber],
  tested: () => ['Tested', null, C.green],
}
const partnerStatus = (x) => {
  const [label, sub, color] = STATUS_TEXT[x.status]?.(x) || [x.status, null, C.grey]
  return <StatusDot color={color} sub={sub}>{label}</StatusDot>
}

function versionCell(x, r) {
  if (x.onVersion == null) return <span style={muted}>—</span>
  if (x.behind) return <Pill color={C.amber} title={`Latest is v${r.version}`}>v{x.onVersion} · behind</Pill>
  const state = r.stage === 'round_open' ? (x.responded ? 'Answered' : 'Not answered') : r.stage === 'frozen' ? 'Final' : 'Window closed'
  return <span>v{x.onVersion} <span style={muted}>· {state}</span></span>
}

function PartnersTab({ r, s, set, onRefresh }) {
  const nav = useNavigate()
  const dq = useDebounced(s.pq || '', 200)
  const f = { q: dq, status: s.status, page: s.page }
  const keep = { tab: 'partners', pq: s.pq, status: s.status }
  const rows = useQuery({ queryKey: ['ro', 'partners', r.crId, f], queryFn: () => listRolloutPartners(r.crId, f), placeholderData: (p) => p })
  const [toRemove, setToRemove] = useState(null)
  const remove = useMutation({ mutationFn: (bankId) => removePartner(r.crId, bankId), onSuccess: () => { setToRemove(null); onRefresh() } })
  const openThread = (x) => nav(messagesPath(r.crId, x.bankId))

  if (!r.partners && !rows.data?.total) {
    return <Empty title="Not shipped to anyone yet">Communicate the change to pick the partners — they are assigned when the kit is sent.</Empty>
  }
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchBox value={s.pq || ''} onChange={(pq) => set({ ...keep, pq })} placeholder={`Search ${n(r.inRollout)} preparing partners…`} />
        <select aria-label="Status" value={s.status || ''} onChange={e => set({ ...keep, status: e.target.value })} style={select}>
          <option value="">Any status</option>
          <option value="assigned">Assigned · not sent</option>
          <option value="received">Kit received</option>
          <option value="accepted">Accepted</option>
          <option value="applied">Applied</option>
          <option value="tested">Tested</option>
          <option value="behind">Not on latest version</option>
          <option value="blocked">Blocked</option>
          <option value="requests">Has open requests</option>
        </select>
        <Btn variant="ghost" icon={UserPlus} onClick={() => nav(addPartnersPath(r.crId))} style={{ marginLeft: 'auto' }}>Add partners</Btn>
      </div>
      <PagedTable data={rows.data} loading={rows.isLoading} onPage={(page) => set({ ...keep, page })} rowKey="bankId"
        onRowClick={openThread} emptyTitle="No partner matches"
        columns={[
          { key: 'name', label: 'Partner', render: x => <span><b>{x.name}</b> <span style={{ ...muted, fontSize: 11 }}><span className="id-mono">{x.orgId}</span> · {PARTNER_TYPE[x.type]}</span></span> },
          { key: 'status', label: 'Status', width: 230, render: partnerStatus },
          { key: 'version', label: 'Version', width: 170, render: x => versionCell(x, r) },
          { key: 'open', label: 'Open items', width: 110, render: x => x.blocked ? <Pill color={C.red} title={x.blocked}>Blocked</Pill> : x.openRequests ? `${x.openRequests} request${x.openRequests === 1 ? '' : 's'}` : <span style={muted}>—</span> },
          { key: 'menu', label: '', width: 44, render: x => <MoreMenu label={`Actions for ${x.name}`} size={24} items={[
            { label: 'Open conversation', onClick: () => openThread(x) },
            { label: 'Remove from this change', danger: true, onClick: () => setToRemove(x), hidden: x.status !== 'assigned' },
          ]} /> },
        ]} />
      {toRemove && (
        <Modal title={`Remove ${toRemove.name} from this change?`} width={460} onClose={() => setToRemove(null)}
          footer={<><Btn onClick={() => setToRemove(null)}>Cancel</Btn><Btn variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(toRemove.bankId)}>Remove</Btn></>}>
          <p style={{ margin: 0, fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.5 }}>The kit has not been sent to {toRemove.name} yet, so nothing reaches the bank. You can add it again later.</p>
        </Modal>
      )}
      {r.inCertification > 0 && (
        <ArrowLink to={`${EXPLORE}/cr/${r.crId}?by=cr`} style={{ justifySelf: 'start' }}>{n(r.inCertification)} past bank testing — in Explorer</ArrowLink>
      )}
    </div>
  )
}
