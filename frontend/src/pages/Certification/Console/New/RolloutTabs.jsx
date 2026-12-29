// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Partner rollout — the Negotiation and Kit & versions tabs.
 * Negotiation holds the BRD requirements (Rules) and a read-only tally of what was decided (Decisions).
 * Every answer and decision is made in the bank's conversation, where it goes to that bank at once;
 * accepted and counter-offered requests become the next kit version.
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, Info } from 'lucide-react'
import { getDecisions, getKitOverview, getRules, updateRule, deleteRule, addRule, generateRules } from '../common/rolloutApi'
import DataTable from '../../../../components/cert/DataTable'
import { Btn, Empty, Input, PreviewData } from '../common/ui'
import { LIVE } from '../common/source'
import { fmtDay } from '../common/theme'
import { LinkBtn, MoreMenu, Segmented } from './rolloutBits'

const muted = { color: 'var(--text-muted)' }
const box = { border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }
const rowLine = (last) => ({ borderBottom: last ? 'none' : '1px solid var(--border-subtle)' })
const rowBtn = () => ({ display: 'grid', gridTemplateColumns: '1fr auto', gap: '3px 16px', width: '100%', textAlign: 'left', padding: '10px 14px', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-primary)', fontSize: 12 })
const ANSWER = { waiting: 'waiting for the bank', agreed: 'bank agreed', declined: 'bank declined' }
const DONE = { accept: 'Accepted', modify: 'Counter-offer', reject: 'Rejected' }
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`
const time = (iso) => {
  const d = new Date(iso)
  const hm = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false })
  return d.toDateString() === new Date().toDateString() ? hm : `${fmtDay(iso)} ${hm}`
}

function Section({ title, count, children, action }) {
  return (
    <section style={{ display: 'grid', gap: 8 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
        <span style={{ fontSize: 13, fontWeight: 700 }}>{title}</span>
        <span style={{ ...muted, fontSize: 13 }}>{count}</span>
        {action && <span style={{ marginLeft: 'auto' }}>{action}</span>}
      </div>
      {children}
    </section>
  )
}

function Disclosure({ label, children }) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)' }}>
        {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{label}
      </button>
      {open && <div style={{ marginTop: 8 }}>{children}</div>}
    </div>
  )
}

// ── Negotiation ─────────────────────────────────────────────────────────────
export function NegotiationTab({ r, view, onView, onOpenBank }) {
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div><Segmented label="Negotiation view" value={view} onChange={onView} options={[['decisions', 'Decisions'], ['rules', 'Rules']]} /></div>
      {view === 'rules' ? <RulesView r={r} /> : <DecisionsView r={r} onOpenBank={onOpenBank} />}
    </div>
  )
}

// The Decisions view: a read-only tally of the negotiation. Every answer and decision is made in the
// bank's conversation; each row here links back to it.
function DecisionsView({ r, onOpenBank }) {
  const q = useQuery({ queryKey: ['ro', 'decisions', r.crId], queryFn: () => getDecisions(r.crId), placeholderData: p => p, refetchInterval: 15_000 })
  if (r.stage === 'not_shipped') return <Empty title="Nothing to negotiate yet">Banks can raise requests and questions once they receive the kit.</Empty>
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const { counts, decided, waitingOnPartners, groups, auto, next } = q.data
  const grouped = new Set(groups.flatMap(g => g.rows.map(d => d.key)))
  const single = decided.filter(d => !grouped.has(d.key))
  const open = (d) => onOpenBank(d.bank.id)
  const decisionRow = (d, last, inGroup) => (
    <button key={d.key} onClick={() => open(d)} title="Open the conversation" style={{ ...rowBtn(), ...rowLine(last) }}>
      <span style={{ fontWeight: inGroup ? 500 : 600 }}>{inGroup ? d.bank.name : d.topic}</span>
      <span style={muted}>{DONE[d.verdict]}{d.partnerAnswer ? ` · ${ANSWER[d.partnerAnswer]}` : ''}{d.intoKit ? ' · next kit' : ''}</span>
      <span style={{ ...muted, gridColumn: '1 / -1' }}>
        {inGroup ? '' : `${d.bank.name} · `}{d.note ? `“${d.note}” · ` : ''}{d.by} · {time(d.at)}
      </span>
    </button>
  )
  const summary = (v) => Object.entries(v).map(([k, n]) => `${DONE[k].toLowerCase()} for ${plural(n, 'bank')}`).join(', ')
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, ...muted }}>
        <Info size={13} />Answers and decisions are made in each bank’s conversation. This is the record.
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
        {[['Waiting on you', counts.waitingOnYou, 'messages and requests to answer'], ['Waiting on banks', counts.waitingOnPartners, 'counter-offers sent'], ['Decided', counts.decided, `this round · kit v${q.data.version}`]].map(([label, n, sub]) => (
          <div key={label} style={{ ...box, padding: '10px 14px', display: 'grid', gap: 2 }}>
            <span style={{ fontSize: 12, ...muted }}>{label}</span>
            <span style={{ fontSize: 20, fontWeight: 700 }}>{n}</span>
            <span style={{ fontSize: 11, ...muted }}>{sub}</span>
          </div>
        ))}
      </div>
      {waitingOnPartners.length > 0 && (
        <Section title="Waiting on banks" count={waitingOnPartners.length}>
          <div style={box}>
            {waitingOnPartners.map((w, i) => (
              <button key={w.key} onClick={() => open(w)} title="Open the conversation" style={{ ...rowBtn(), ...rowLine(i === waitingOnPartners.length - 1) }}>
                <span style={{ fontWeight: 600 }}>{w.bank.name}</span>
                <span style={muted}>{w.deadline ? `answer due ${time(w.deadline)}` : 'no deadline'}</span>
                <span style={{ ...muted, gridColumn: '1 / -1' }}>Your counter-offer: “{w.terms}” · sent {time(w.at)}</span>
              </button>
            ))}
          </div>
        </Section>
      )}
      <Section title="Decided" count={decided.length}>
        {!decided.length ? <div style={{ fontSize: 12, ...muted }}>Nothing decided yet. Decide a bank’s request by replying to it with Accept, Counter-offer or Reject.</div> : (
          <div style={{ display: 'grid', gap: 10 }}>
            {groups.map(g => (
              <div key={g.key} style={box}>
                <div style={{ padding: '8px 14px', fontSize: 12, background: 'var(--bg-base)', ...rowLine(false) }}>
                  <b>{g.topic}</b> <span style={muted}>· {summary(g.verdicts)}</span>
                </div>
                {g.rows.map((d, i) => decisionRow(d, i === g.rows.length - 1, true))}
              </div>
            ))}
            {single.length > 0 && <div style={box}>{single.map((d, i) => decisionRow(d, i === single.length - 1, false))}</div>}
          </div>
        )}
      </Section>
      {next.length > 0 && (
        <Section title="Into the next kit version" count={next.length}>
          <div style={box}>
            {next.map((k, i) => (
              <div key={k.key} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 16, padding: '8px 14px', fontSize: 12, ...rowLine(i === next.length - 1) }}>
                <span>{k.change}</span><span style={muted}>{plural(k.banks, 'bank')}</span>
              </div>
            ))}
          </div>
        </Section>
      )}
      {auto.length > 0 && (
        <Disclosure label={`Handled automatically (${auto.length})`}>
          <div style={box}>
            {auto.map((a, i) => (
              <div key={a.key} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 16, padding: '8px 14px', fontSize: 12, ...rowLine(i === auto.length - 1) }}>
                <span>{a.topic}</span><span style={muted}>{a.how}</span>
              </div>
            ))}
          </div>
        </Disclosure>
      )}
    </div>
  )
}

function RulesView({ r }) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState('')
  const [tolDraft, setTolDraft] = useState({}) // id → text while typing
  const [generated, setGenerated] = useState(null)
  const q = useQuery({ queryKey: ['ro', 'rules', r.crId], queryFn: () => getRules(r.crId), placeholderData: p => p })
  const refresh = () => qc.invalidateQueries({ queryKey: ['ro'] })
  const update = useMutation({ mutationFn: ({ id, patch }) => updateRule(r.crId, id, patch), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id) => deleteRule(r.crId, id), onSuccess: refresh })
  const add = useMutation({ mutationFn: () => addRule(r.crId, draft), onSuccess: () => { setDraft(''); refresh() } })
  const gen = useMutation({ mutationFn: () => generateRules(r.crId), onSuccess: (res) => { setGenerated(res.added); refresh() } })
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const { rules, editable } = q.data
  const commitTol = (x) => {
    const text = tolDraft[x.id]
    if (text == null) return
    setTolDraft(d => { const n = { ...d }; delete n[x.id]; return n })
    if (Number(text) !== Number(x.tol)) update.mutate({ id: x.id, patch: { tol: text } })
  }

  return (
    <Section title="BRD requirements" count={`${rules.filter(x => x.mandatory).length} mandatory · ${rules.filter(x => !x.mandatory).length} optional`}
      action={editable && (
        <span style={{ display: 'inline-flex', gap: 10, alignItems: 'center', fontSize: 12 }}>
          {generated != null && !gen.isPending && <span style={muted}>{generated ? `Added ${plural(generated, 'requirement')} from the BRD` : 'Nothing new — every BRD requirement is already here'}</span>}
          <LinkBtn disabled={gen.isPending} onClick={() => gen.mutate()}>{gen.isPending ? 'Reading the BRD…' : 'Generate from BRD'}</LinkBtn>
        </span>
      )}>
      <div style={{ fontSize: 12, ...muted }}>
        Requests against a mandatory requirement are suggested Reject. For an optional one, a request inside the tolerance is suggested Accept and one beyond it a counter-offer at the limit.
      </div>
      {LIVE && (
        <div role="note" style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
          <PreviewData />
          <span>Your edits are saved, but in live they don’t change the suggestions yet — those come from the AI recommendation stored when the requests were grouped.</span>
        </div>
      )}
      <div style={box}>
        {rules.map((x, i) => (
          <div key={x.id} style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '8px 14px', fontSize: 12, ...rowLine(i === rules.length - 1 && !editable) }}>
            <span style={{ flex: 1, minWidth: 0, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
              <span>{x.text} <span style={{ ...muted, fontSize: 11 }}>· {x.source}</span></span>
              {x.why && <span title={`Why: ${x.why}`} aria-label={`Why: ${x.why}`} style={{ display: 'inline-flex', ...muted, cursor: 'help' }}><Info size={12} /></span>}
            </span>
            {!x.mandatory && x.unit && (
              <label style={{ display: 'inline-flex', gap: 4, alignItems: 'center', ...muted }}>
                Tolerance ±{x.unit === '$' && ' $'}
                <input type="number" min="0" aria-label={`Tolerance for ${x.text}`} disabled={!editable}
                  value={tolDraft[x.id] ?? x.tol ?? 0}
                  onChange={e => setTolDraft(d => ({ ...d, [x.id]: e.target.value }))}
                  onBlur={() => commitTol(x)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur() }}
                  style={{ width: x.unit === '$' ? 70 : 44, padding: '3px 6px', fontSize: 12, borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }} />
                {x.unit !== '$' && x.unit}
              </label>
            )}
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', ...muted, cursor: editable ? 'pointer' : 'default' }}>
              <input type="checkbox" aria-label={`Mandatory: ${x.text}`} checked={x.mandatory} disabled={!editable || update.isPending} onChange={e => update.mutate({ id: x.id, patch: { mandatory: e.target.checked } })} />Mandatory
            </label>
            {editable && <MoreMenu label={`More for ${x.text}`} size={24} items={[{ label: 'Delete', danger: true, onClick: () => remove.mutate(x.id) }]} />}
          </div>
        ))}
        {editable && (
          <form onSubmit={e => { e.preventDefault(); if (draft.trim()) add.mutate() }} style={{ display: 'flex', gap: 8, padding: '8px 14px', borderTop: rules.length ? '1px solid var(--border-subtle)' : 'none' }}>
            <Input aria-label="New requirement" value={draft} onChange={e => setDraft(e.target.value)} placeholder="Add a requirement…" style={{ flex: 1 }} />
            <Btn size="sm" type="submit" disabled={!draft.trim() || add.isPending}>Add</Btn>
          </form>
        )}
      </div>
    </Section>
  )
}

// ── Kit & versions ──────────────────────────────────────────────────────────
export function KitTab({ r, onGoNegotiation }) {
  const q = useQuery({ queryKey: ['ro', 'kit', r.crId], queryFn: () => getKitOverview(r.crId) })
  if (!q.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const k = q.data

  return (
    <div style={{ display: 'grid', gap: 24 }}>
      {k.next.length > 0 && (
        <Section title={`Going into v${k.version + 1}`} count={k.next.length}>
          <div style={box}>
            {k.next.map((x, i) => (
              <div key={x.key} style={{ display: 'flex', gap: 12, padding: '8px 14px', fontSize: 12, ...rowLine(i === k.next.length - 1) }}>
                <span style={{ flex: 1 }}>{x.change}</span>
                <span style={muted}>{plural(x.banks, 'bank')} asked</span>
              </div>
            ))}
          </div>
          {k.stage === 'round_open' && <LinkBtn style={{ justifySelf: 'start' }} onClick={onGoNegotiation}>Decide the remaining requests</LinkBtn>}
        </Section>
      )}

      <Section title="Versions" count={k.ships.length || ''}>
        {k.ships.length ? (
          <DataTable rows={k.ships.map((s, i) => ({ ...s, rowId: `${s.version}:${s.at}:${i}` }))} rowKey="rowId" density="compact"
            columns={[
              { key: 'version', label: 'Version', width: 90, render: s => <b>v{s.version}</b> },
              { key: 'at', label: 'Sent', width: 220, render: s => (s.sends?.length > 1 ? (
                <span style={{ display: 'grid', gap: 2 }}>
                  {s.sends.map((x, i) => <span key={i}>{fmtDay(x.at)} <span style={muted}>· {x.by} · {x.partners.toLocaleString('en-US')} {x.partners === 1 ? 'partner' : 'partners'}{i ? ' · sent again' : ''}</span></span>)}
                </span>
              ) : <span>{fmtDay(s.at)} <span style={muted}>· {s.by}</span></span>) },
              { key: 'partners', label: 'Partners', width: 90, render: s => s.partners.toLocaleString('en-US') },
              { key: 'items', label: 'Items', width: 70, render: s => s.items },
              { key: 'changes', label: 'What changed', render: s => s.changes?.length ? s.changes.join('; ') : <span style={muted}>{s.version === 1 ? 'First version' : 'No changes'}</span> },
            ]} />
        ) : <div style={{ fontSize: 12, ...muted }}>Nothing sent yet.</div>}
      </Section>
    </div>
  )
}
