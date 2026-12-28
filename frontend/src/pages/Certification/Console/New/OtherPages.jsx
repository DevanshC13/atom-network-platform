// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Certification - new — the pages after Explorer in the sidebar: Messages, Test cases, Activity. */
import { useQuery } from '@tanstack/react-query'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { FolderTree, Send, X } from 'lucide-react'
import { getConversation, conversationIdFromCflow } from '../common/conversationApi'
import { useUrlState, useDebounced } from '../common/useUrlState'
import Conversation from '../common/Conversation'
import ConversationList from '../common/ConversationList'
import TestCaseList from '../common/TestCaseList'
import { CaseAbout } from '../common/CaseEvidence'
import ActivityFeed from '../common/ActivityFeed'
import { BankName, BankAvatar, StatusPill } from '../common/bits'
import { Empty, Input, SearchInput, Select, IconBtn } from '../common/ui'
import { TEST_CASES, p, useXp, negotiationPath, rolloutPath, useEntityLabels } from './paths'
import EntityCombobox from '../common/EntityCombobox'
import { Segmented } from './rolloutBits'
import { useDialogFocus } from '../common/useDialogFocus'
import { LIVE } from '../common/source'

const panel = { border: '1px solid var(--pv-pane-border)', borderRadius: 10, background: 'var(--pv-pane)', padding: 14, minWidth: 0 }

export function MessagesPage() {
  const [s, set] = useUrlState({})
  const xp = useXp()
  const nav = useNavigate()
  // Old links carried ?t=<cflowId>; a conversation is now one bank on one change.
  const id = s.c || (s.t && conversationIdFromCflow(s.t)) || null
  const conv = useQuery({ queryKey: ['conv', id], queryFn: () => getConversation(id), enabled: !!id })
  const d = conv.data?.id === id ? conv.data : null
  const dq = useDebounced(s.mq || '', 200)
  const { crLabel } = useEntityLabels(s.mcr, '')
  const keep = { c: id, mq: s.mq, mw: s.mw, mk: s.mk, mcr: s.mcr, ms: s.ms, mt: s.mt }
  const f = { q: dq, waiting: s.mw === '1', awaitingPartner: s.mw === 'p', kind: s.mk || '', cr: s.mcr || '', ptype: s.mt || '', sort: s.ms || 'waiting' }
  const anyFilter = !!(s.mq || s.mw || s.mk || s.mcr || s.ms || s.mt)
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(320px, 400px) 1fr', gap: 12, height: 'calc(100vh - 150px)', minHeight: 520 }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minHeight: 0 }}>
        <SearchInput label="Search conversations" placeholder="Bank, org id or change" value={s.mq || ''} onChange={v => set({ ...keep, mq: v })} width="100%" />
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
          <Segmented label="Show" value={['1', 'p'].includes(s.mw) ? s.mw : ''} onChange={(v) => set({ ...keep, mw: v })} options={[['', 'All'], ['1', 'Waiting on you'], ['p', 'Waiting on partner']]} />
          <Select aria-label="Channel" value={s.mk || ''} onChange={e => set({ ...keep, mk: e.target.value })} style={{ width: 'auto', flex: 1, minWidth: 120 }}
            options={[{ value: '', label: 'Any channel' }, { value: 'negotiation', label: 'Negotiation' }, { value: 'blocker', label: 'Blockers' }, { value: 'certification', label: 'Certification' }, { value: 'a2a', label: 'Has agent messages' }]} />
          <Select aria-label="Partner type" value={s.mt || ''} onChange={e => set({ ...keep, mt: e.target.value })} style={{ width: 'auto' }}
            options={[{ value: '', label: 'Any type' }, { value: 'bank', label: 'Bank' }, { value: 'psp', label: 'Provider' }, { value: 'tpap', label: 'App provider' }]} />
        </div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <div style={{ flex: 1, minWidth: 0 }}><EntityCombobox kind="cr" width="100%" value={s.mcr || ''} valueLabel={crLabel} onSelect={(c) => set({ ...keep, mcr: c?.id || '' })} placeholder="Any change" /></div>
          <Select aria-label="Sort" value={s.ms || 'waiting'} onChange={e => set({ ...keep, ms: e.target.value === 'waiting' ? '' : e.target.value })} style={{ width: 'auto' }}
            options={[{ value: 'waiting', label: 'Waiting first' }, { value: 'deadline', label: 'Round closing soonest' }, { value: 'newest', label: 'Newest' }, { value: 'oldest', label: 'Oldest' }, { value: 'bank', label: 'Bank A–Z' }]} />
        </div>
        {anyFilter && <button className="pv-link" onClick={() => set({ c: id, mq: '', mw: '', mk: '', mcr: '', ms: '', mt: '' })} style={{ alignSelf: 'flex-start', border: 'none', background: 'none', padding: 0, fontSize: 12, cursor: 'pointer' }}>Clear filters</button>}
        <ConversationList f={f} selected={id} pinned={d} openFirst={s.mw === '1' && !!s.mcr}
          onOpen={(row, o) => set({ ...keep, c: row.id }, { push: !o?.replace })} />
      </div>
      <div style={{ ...panel, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {!id ? <div style={{ margin: 'auto' }}><Empty bare title="Pick a conversation">Everything you and a bank have said about one change — negotiation, blockers, certification and the agent-to-agent (A2A) messages — in one place.{!LIVE && ' Atom suggests replies from the change’s kit, its BRD, the decisions made so far and the whole knowledge base.'}</Empty></div>
          : conv.error ? <Empty bare title="Conversation not found">{conv.error.message}</Empty>
          : !d ? <span className="skeleton" style={{ width: '50%', height: 14 }} /> : (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '-14px -14px 12px', padding: '10px 14px', borderRadius: '10px 10px 0 0', background: 'var(--pv-band)', borderBottom: '1px solid var(--border-subtle)' }}>
              <BankAvatar orgId={d.orgId} name={d.bank} size={40} />
              <span style={{ display: 'grid', gap: 1 }}><BankName name={d.bank} orgId={d.orgId} /><span style={{ fontSize: 12, color: 'var(--text-muted)' }}>{d.crTitle}</span></span>
              {d.status && <StatusPill status={d.status} />}
              <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 14, fontSize: 12 }}>
                <Link to={rolloutPath(d.crId)} style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}><Send size={13} />Partner rollout</Link>
                {d.cflowId && <Link to={xp(p.cert(d.cflowId))} style={{ display: 'inline-flex', gap: 5, alignItems: 'center' }}><FolderTree size={13} />Open in Explorer</Link>}
              </span>
            </div>
            <Conversation key={id} id={id} height="fill" onDecide={(crId) => nav(negotiationPath(crId))} />
          </>
        )}
      </div>
    </div>
  )
}

export function CataloguePage() {
  const { name } = useParams()
  const nav = useNavigate()
  const { search } = useLocation()
  const go = (n) => nav({ pathname: n ? `${TEST_CASES}/${encodeURIComponent(n)}` : TEST_CASES, search })
  return (
    <div style={{ display: 'grid', gridTemplateColumns: name ? 'minmax(0, 1fr) 440px' : '1fr', gap: 12, alignItems: 'start' }}>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginBottom: 10 }}>
          Every test case in the library, read-only. Each belongs to a test group; groups are bundled into test packs per change.
        </div>
        <TestCaseList onOpen={(r) => go(r.name)} selected={name} compact={!!name} />
      </div>
      {name && <TestCasePanel name={name} onClose={() => go(null)} />}
    </div>
  )
}

const KINDS = [
  { value: '', label: 'Everything' },
  { value: 'a2a', label: 'Agent messages' },
  { value: 'status', label: 'Status changes' },
  { value: 'approval', label: 'Setup approvals' },
  { value: 'triage', label: 'AI checks' },
  { value: 'waiver', label: 'Exceptions' },
  { value: 'engine', label: 'Cert switch traffic only' },
]
// The live feed emits only status, A2A, setup-approval and AI-check events; offer no filter that can never match.
const LIVE_KINDS = new Set(['', 'a2a', 'status', 'approval', 'triage'])
const kinds = LIVE ? KINDS.filter(k => LIVE_KINDS.has(k.value)) : KINDS

export function ActivityPage() {
  const [s, set] = useUrlState({})
  const xp = useXp()
  const nav = useNavigate()
  const kind = kinds.some(k => k.value === s.kind) ? s.kind : ''
  return (
    <div style={{ ...panel, padding: 16 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <Select aria-label="Kind of event" style={{ width: 220 }} value={kind} onChange={e => set({ kind: e.target.value })} options={kinds} />
        {!LIVE && kind !== 'engine' && (
        <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
          <input type="checkbox" checked={s.engine === '1'} onChange={e => set({ engine: e.target.checked ? '1' : '' })} />
          Include cert switch traffic <span style={{ color: 'var(--text-muted)' }}>(noisy — every transaction leg)</span>
        </label>
        )}
        <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)' }}>Newest first · click a row to open its certification</span>
      </div>
      <ActivityFeed filters={{ kind: kind || undefined, includeEngine: !LIVE && s.engine === '1' }} limit={30}
        onOpen={(a) => nav(xp(p.cert(a.cflowId), { tab: 'activity' }))} />
    </div>
  )
}


function TestCasePanel({ name, onClose }) {
  const ref = useDialogFocus(onClose, { trap: false })
  return (
    <aside ref={ref} tabIndex={-1} style={{ ...panel, position: 'sticky', top: 12, outline: 'none' }} aria-label="Test case detail">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
        <h2 data-autofocus tabIndex={-1} className="id-mono" style={{ margin: 0, fontSize: 17, fontWeight: 700, flex: 1, outline: 'none' }}>{name}</h2>
        <IconBtn icon={X} title="Close" onClick={onClose} />
      </div>
      <CaseAbout name={name} />
    </aside>
  )
}
