// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Communicate change — replaces Phase C's header button + modal + "Assign partner" card.
 * One flow, top to bottom: what to send → who gets it → send. Sending assigns.
 * Built for 1,000+ partners: a paged, searchable partner directory with ticks and
 * "tick all matching"; the browser holds only ids.
 */
import { useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, CheckCircle2, ChevronDown, ChevronRight, X } from 'lucide-react'
import {
  getRollout, getShipManifest, browsePartners, matchingPartnerIds, directoryCounts, resolvePartnerList, selectionSummary, pickedPartners, startShip, getShipJob,
  KIT_DOC_GROUP, KIT_GROUP_ORDER, PARTNER_TYPE,
} from '../common/rolloutApi'
import { kitDocLabel, formatKB } from '../../../../lib/kitLabels'
import { PagedTable, Pager } from '../common/PagedTable'
import { Btn } from '../common/ui'
import { useDebounced } from '../common/useUrlState'
import { C } from '../common/theme'
import { LIVE } from '../common/source'
import { rolloutPath } from './paths'
import { SearchBox, LinkBtn, Segmented, RolloutLoadError } from './rolloutBits'

const n = (v) => Number(v || 0).toLocaleString('en-US')
const muted = { color: 'var(--text-muted)' }
const STEPS = ['What', 'Who', 'Send']
const selectStyle = { padding: '6px 8px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }
const plural = (k, word) => `${n(k)} ${word}${k === 1 ? '' : 's'}`

export default function Communicate() {
  const { crId } = useParams()
  const [sp] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const ro = useQuery({ queryKey: ['ro', 'one', crId], queryFn: () => getRollout(crId) })
  const adding = sp.get('add') === '1'
  const firstStep = adding ? 2 : 1
  const upgrade = !adding && !!sp.get('v')
  const [step, setStep] = useState(upgrade ? 2 : firstStep)
  const [pickedVersion, setVersion] = useState(null)
  const version = pickedVersion ?? (Number(sp.get('v')) || ro.data?.version || 1)
  const manifest = useQuery({ queryKey: ['ro', 'manifest', crId, version], queryFn: () => getShipManifest(crId, version), enabled: !!ro.data, placeholderData: (p) => p })
  const [checked, setChecked] = useState(null)
  const available = useMemo(() => (manifest.data?.items || []).filter(i => i.generated || i.override).map(i => i.doc_type), [manifest.data])
  const items = checked ?? new Set(available)
  const [sel, setSel] = useState({ ids: [], rev: 0 })
  const [jobId, setJobId] = useState(null)
  const [priorSent, setPriorSent] = useState(0) // sent by earlier jobs of this send, before a Retry
  const behind = useQuery({ queryKey: ['ro', 'behind', crId, version], queryFn: () => matchingPartnerIds(crId, { show: 'behind', version }), enabled: upgrade })
  const [seeded, setSeeded] = useState(null)
  if (upgrade && seeded === null && behind.data) {
    setSeeded(behind.data.length)
    if (behind.data.length) setSel({ ids: behind.data, rev: 1 })
  }
  const sum = useQuery({ queryKey: ['ro', 'selsum', crId, version, sel.rev], queryFn: () => selectionSummary(crId, sel.ids, version), placeholderData: (p) => p })

  const add = (ids) => {
    setSel(s => {
      const have = new Set(s.ids)
      const fresh = ids.filter(id => !have.has(id))
      return fresh.length ? { ids: [...s.ids, ...fresh], rev: s.rev + 1 } : s
    })
  }
  const remove = (ids) => { const drop = new Set(ids); setSel(s => ({ ids: s.ids.filter(x => !drop.has(x)), rev: s.rev + 1 })) }
  const clear = () => { setSel(s => ({ ids: [], rev: s.rev + 1 })) }

  const ship = useMutation({
    mutationFn: (ids) => startShip(crId, { partnerIds: ids, version, docTypes: [...items] }),
    onSuccess: (d) => setJobId(d.jobId),
  })

  if (ro.error || manifest.error) return <RolloutLoadError error={ro.error || manifest.error} />
  if (!ro.data || !manifest.data) return <span className="skeleton" style={{ width: '40%', height: 16 }} />
  const r = ro.data
  const latest = Math.max(r.version, Number(sp.get('v')) || 0)
  // Live: new-version-and-ship clones the latest documents unchanged (negotiation_mgmt.new_version_and_ship).
  const cloned = LIVE && version > r.version
  const canNext = step === 1 ? items.size > 0 : step === 2 ? sel.ids.length > 0 : false
  const s = sum.data
  const split = s && s.fresh && s.resend ? `${n(s.fresh)} new · ${n(s.resend)} re-send` : n(sel.ids.length)
  const nextLabel = step === 1 ? 'Next: choose partners' : sel.ids.length ? `Next: review ${split}` : 'Next: review'

  return (
    <div>
      <Link to={rolloutPath(crId)} state={{ stay: true }} style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 12, color: 'var(--text-muted)', textDecoration: 'none', marginBottom: 10 }}><ArrowLeft size={13} />{r.title}</Link>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 20 }}>
        <h2 style={{ margin: 0, fontSize: 18, fontWeight: 600 }}>{adding ? `Add partners · v${version}` : `Communicate v${version}`}</h2>
        <ol aria-label="Steps" style={{ display: 'flex', gap: 14, margin: '0 0 0 auto', padding: 0, listStyle: 'none', fontSize: 12 }}>
          {STEPS.map((label, i) => {
            const k = i + 1
            // A step before firstStep is skipped for this entry (adding partners sends the current kit as is).
            const skipped = k < firstStep
            const reachable = !jobId && !skipped && k < step
            return (
              <li key={label} aria-current={k === step ? 'step' : undefined}>
                <button disabled={!reachable} title={skipped ? 'Not needed when adding partners — they get the current kit' : undefined} onClick={() => setStep(k)} style={{ border: 'none', background: 'transparent', padding: '4px 2px', minHeight: 24, cursor: reachable ? 'pointer' : 'default', fontSize: 12, fontWeight: k === step ? 700 : 500, color: k === step ? 'var(--text-primary)' : 'var(--text-muted)', textDecoration: skipped ? 'line-through' : undefined }}>
                  {k} {label}
                </button>
              </li>
            )
          })}
        </ol>
      </div>

      {step === 1 && <WhatStep m={manifest.data} version={version} latest={latest} cloned={cloned} onVersion={(v) => { setVersion(v); setChecked(null) }} items={items} setItems={setChecked} available={available} crId={crId} />}
      {step === 2 && upgrade && seeded > 0 && <p style={{ margin: '0 0 12px', fontSize: 12, ...muted }}>Pre-selected the {plural(seeded, 'partner')} still on an earlier version. Change the selection below if needed.</p>}
      {step === 2 && <WhoStep crId={crId} version={version} latestShipped={r.version} sel={sel} add={add} remove={remove} clear={clear} />}
      {step === 3 && !jobId && <SendStep crId={crId} version={version} m={manifest.data} cloned={cloned} items={items} sel={sel} sum={s} remove={remove} onEdit={setStep} />}
      {step === 3 && jobId && <SendResult jobId={jobId} prior={priorSent} onRetry={(ids, sent) => { setPriorSent(p => p + sent); setJobId(null); ship.mutate(ids) }} onDone={async () => { await qc.invalidateQueries({ queryKey: ['ro'] }); nav(rolloutPath(crId), { state: { stay: true } }) }} />}

      {!jobId && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 24, padding: '14px 0', borderTop: '1px solid var(--border-subtle)', position: 'sticky', bottom: 0, zIndex: 2, background: 'var(--bg-base)' }}>
          {step > firstStep ? <Btn variant="ghost" onClick={() => setStep(step - 1)}>Back</Btn> : <Btn variant="ghost" onClick={() => nav(rolloutPath(crId), { state: { stay: true } })}>Cancel</Btn>}
          <span style={{ marginLeft: 'auto', fontSize: 12, ...muted }}>
            {step === 1 ? plural(items.size, 'item') : ''}
          </span>
          {step === 3 && ship.isError && (
            <span role="alert" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: C.red }}>
              <AlertTriangle size={13} aria-hidden /> Not sent: {ship.error.message}
            </span>
          )}
          {step < 3
            ? <Btn variant="primary" disabled={!canNext} onClick={() => setStep(step + 1)}>{nextLabel}</Btn>
            : <Btn variant="primary" disabled={ship.isPending || !sel.ids.length} onClick={() => ship.mutate(sel.ids)}>Send v{version} to {plural(sel.ids.length, 'partner')}</Btn>}
        </div>
      )}
    </div>
  )
}

// ── 1 · What ────────────────────────────────────────────────────────────────
function ClonedNote({ version }) {
  return <div style={{ fontSize: 12, color: C.amber }}>Accepted changes are not written into the documents yet: v{version} goes out with the v{version - 1} documents copied unchanged. Only the summary of what changed is new.</div>
}

function WhatStep({ m, version, latest, cloned, onVersion, items, setItems, available, crId }) {
  const groups = KIT_GROUP_ORDER.map(g => [g, m.items.filter(i => (KIT_DOC_GROUP[i.doc_type] || 'Other') === g)]).filter(([, list]) => list.length)
  const toggle = (dt) => { const s = new Set(items); if (s.has(dt)) s.delete(dt); else s.add(dt); setItems(s) }
  const all = available.every(dt => items.has(dt))
  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize: 12, flexWrap: 'wrap' }}>
        <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', ...muted }}>Kit version
          <select value={version} onChange={e => onVersion(Number(e.target.value))} style={{ padding: '4px 6px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}>
            {Array.from({ length: latest }, (_, i) => latest - i).map(v => <option key={v} value={v}>v{v}{v === latest ? ' (latest)' : ''}</option>)}
          </select>
        </label>
        <LinkBtn style={{ marginLeft: 'auto' }} onClick={() => setItems(new Set(all ? [] : available))}>{all ? 'Clear all' : 'Select all'}</LinkBtn>
      </div>
      {m.whatChanged && <div style={{ fontSize: 12 }}><span style={muted}>What changed: </span>{m.whatChanged}</div>}
      {m.unavailable && <div role="alert" style={{ fontSize: 12, color: C.amber }}>{m.unavailable}</div>}
      {!m.unavailable && version < latest && <div style={{ fontSize: 12, ...muted }}>An earlier version goes out exactly as it was sent. Only what it carried can be picked.</div>}
      {cloned && <ClonedNote version={version} />}
      {m.evalPassed === false && <div style={{ fontSize: 12, color: C.amber }}>The kit’s quality check has not passed. You can still send it.</div>}
      {groups.map(([g, list]) => (
        <div key={g}>
          <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: 6, ...muted }}>{g}</div>
          <div style={{ border: '1px solid var(--border)', borderRadius: 8 }}>
            {list.map((it, i) => {
              const missing = !it.generated && !it.override
              return (
                <label key={it.doc_type} title={missing ? undefined : formatKB(it.override?.size_bytes || it.size_bytes)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', fontSize: 12.5, cursor: missing ? 'default' : 'pointer', borderTop: i ? '1px solid var(--border-subtle)' : 'none' }}>
                  <input type="checkbox" disabled={missing} checked={items.has(it.doc_type)} onChange={() => toggle(it.doc_type)} />
                  <span style={{ color: missing ? 'var(--text-muted)' : undefined }}>{kitDocLabel(it.doc_type)}</span>
                  <span style={{ marginLeft: 'auto', fontSize: 12, ...muted }}>
                    {missing ? <>Missing · <Link to={`/product-kit/${crId}`} onClick={e => e.stopPropagation()}>upload</Link></> : it.asSent ? `As sent in v${version}` : it.override ? 'Uploaded file' : `Generated v${it.generated.version}`}
                  </span>
                </label>
              )
            })}
          </div>
        </div>
      ))}
    </div>
  )
}

// ── 2 · Who ─────────────────────────────────────────────────────────────────
// Split view: the directory of partners you can add on the left, what you are adding on the
// right, and who is already on the change collapsed underneath — so the two are never confused.
const check = { width: 15, height: 15, cursor: 'pointer', accentColor: 'var(--accent)' }
const panel = { border: '1px solid var(--border)', borderRadius: 8, padding: 12, display: 'grid', gap: 10, alignContent: 'start', minWidth: 0 }
const panelHead = { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 13, fontWeight: 700 }
const xBtn = { border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--text-muted)', padding: 2, display: 'inline-flex' }

function WhoStep({ crId, version, latestShipped, sel, add, remove, clear }) {
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [chosenSource, setSource] = useState(null)
  const [page, setPage] = useState(1)
  const [paste, setPaste] = useState(null)
  const [pasteNote, setPasteNote] = useState('')
  const dq = useDebounced(q, 200)
  const counts = useQuery({ queryKey: ['ro', 'dircount', crId, version, dq, type], queryFn: () => directoryCounts(crId, { version, q: dq, type }), placeholderData: (p) => p })
  const unfiltered = useQuery({ queryKey: ['ro', 'dircount', crId, version, '', ''], queryFn: () => directoryCounts(crId, { version }) })
  const canResend = (unfiltered.data?.behind || 0) > 0
  // Shipping a new version (or nobody is left off the change) → start on the partners without it.
  const source = chosenSource ?? ((version > latestShipped || unfiltered.data?.new === 0) && canResend ? 'behind' : 'new')
  const picked = useMemo(() => new Set(sel.ids), [sel])
  const f = { q: dq, type, show: source, version }
  const list = useQuery({ queryKey: ['ro', 'dir', crId, f, page], queryFn: () => browsePartners(crId, { ...f, page }), enabled: !!counts.data, placeholderData: (p) => p })
  const matchAll = useMutation({ mutationFn: () => matchingPartnerIds(crId, f), onSuccess: (ids) => add(ids) })
  const resolve = useMutation({
    mutationFn: (text) => resolvePartnerList(crId, text),
    onSuccess: (d) => {
      const already = d.ids.filter(id => picked.has(id)).length
      add(d.ids)
      const missing = d.excluded.map(e => `${e.name} (${e.reason === 'Not found' ? 'not a known org id' : e.reason.toLowerCase()})`)
      const split = already ? `${n(d.ids.length - already)} new · ${n(already)} already ticked` : `${n(d.ids.length)} ticked`
      setPasteNote(`${split}${missing.length ? ` · not added: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}` : ''}`)
      setPaste(null)
    },
  })
  const reset = (fn) => (v) => { fn(v); setPage(1) }
  const rows = list.data?.items || []
  // Kit versions are settled before certification: a partner in it can't get a new one.
  const locked = (x) => x.withdrawn || (version > latestShipped && x.inCertification)
  const tickable = rows.filter(x => !locked(x))
  const pageAll = tickable.length > 0 && tickable.every(x => picked.has(x.id))
  const togglePage = () => (pageAll ? remove(tickable.map(x => x.id)) : add(tickable.map(x => x.id)))
  const toggle = (x) => { if (locked(x)) return; if (picked.has(x.id)) remove([x.id]); else add([x.id]) }
  const total = list.data?.total || 0
  const showTickAll = total > rows.length && !(pageAll && sel.ids.length >= total)

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 3fr) minmax(0, 2fr)', gap: 16, alignItems: 'start' }}>
      <section aria-label="Partners you can add" style={panel}>
        {canResend ? (
          <Segmented label="Choose from" value={source} onChange={reset(setSource)} options={[
            ['new', `Not on this change${counts.data ? ` (${n(counts.data.new)})` : ''}`],
            ['behind', `On this change, without v${version}${counts.data ? ` (${n(counts.data.behind)})` : ''}`],
          ]} />
        ) : <div style={panelHead}>Not on this change <span style={{ ...muted, fontWeight: 500 }}>{counts.data ? n(counts.data.new) : ''}</span></div>}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          <SearchBox value={q} onChange={reset(setQ)} placeholder="Search name or org id…" width={230} />
          <select aria-label="Type" value={type} onChange={e => reset(setType)(e.target.value)} style={selectStyle}>
            <option value="">Any type</option>
            {Object.entries(PARTNER_TYPE).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
          </select>
          <LinkBtn style={{ marginLeft: 'auto' }} onClick={() => setPaste(paste == null ? '' : null)}>Paste a list</LinkBtn>
        </div>
        {paste != null && (
          <div style={{ display: 'grid', gap: 8 }}>
            <textarea autoFocus aria-label="Org ids or names" value={paste} onChange={e => setPaste(e.target.value)} rows={4} placeholder="One org id or partner name per line (commas work too)"
              style={{ width: '100%', boxSizing: 'border-box', padding: 8, fontSize: 12, fontFamily: 'var(--font-mono, monospace)', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }} />
            <div style={{ display: 'flex', gap: 10 }}>
              <Btn size="sm" disabled={!paste.trim() || resolve.isPending} onClick={() => resolve.mutate(paste)}>Tick these</Btn>
              <LinkBtn style={muted} onClick={() => setPaste(null)}>Cancel</LinkBtn>
            </div>
          </div>
        )}
        {pasteNote && <div style={{ fontSize: 12, ...muted }}>{pasteNote}</div>}
        {showTickAll && <LinkBtn style={{ justifySelf: 'start' }} disabled={matchAll.isPending} onClick={() => matchAll.mutate()}>Tick all {n(total)} matching</LinkBtn>}
        <PagedTable data={list.data} loading={list.isLoading} onPage={setPage} rowKey="id" onRowClick={toggle}
          emptyTitle={source === 'new' && !q && !type ? 'Every active partner is already on this change' : 'No partner matches'}
          columns={[
            { key: 'pick', width: 36, label: <input type="checkbox" aria-label="Tick this page" style={check} checked={pageAll} disabled={!tickable.length} onChange={togglePage} />,
              render: x => <input type="checkbox" aria-label={`Tick ${x.name}`} style={check} disabled={locked(x)} checked={picked.has(x.id)} onChange={() => toggle(x)} onClick={e => e.stopPropagation()} /> },
            { key: 'name', label: 'Partner', render: x => (
              <span><b>{x.name}</b> <span className="id-mono" style={{ ...muted, fontSize: 11 }}>{x.orgId}</span>
                {version > latestShipped && x.inCertification && <span style={{ ...muted, fontSize: 11 }}> · in certification, kit locked</span>}
                {x.endpoint === false && <span style={{ color: C.amber, fontSize: 11 }}> · no endpoint, can’t receive</span>}
              </span>) },
            { key: 'type', label: 'Type', width: 64, render: x => <span style={muted}>{PARTNER_TYPE[x.type]}</span> },
            ...(source === 'behind' ? [{ key: 'v', label: 'Has', width: 80, render: x => <span style={muted}>{x.onVersion ? `v${x.onVersion}` : 'Not sent'}</span> }] : []),
          ]} />
      </section>

      <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
        <section aria-label="Your selection" style={panel}>
          <div style={panelHead}>
            <span>Your selection</span><span style={{ ...muted, fontWeight: 500 }}>{n(sel.ids.length)}</span>
            {sel.ids.length > 0 && <LinkBtn style={{ marginLeft: 'auto', ...muted }} onClick={clear}>Clear</LinkBtn>}
          </div>
          {!sel.ids.length && <div style={{ fontSize: 12, ...muted }}>Tick partners on the left. They appear here before anything is sent.</div>}
          <PickedList crId={crId} sel={sel} group="new" title="Adding" remove={remove} />
          <PickedList crId={crId} sel={sel} group="resend" title="Re-sending" remove={remove} />
        </section>
        <AlreadyOn crId={crId} version={version} count={unfiltered.data?.assigned} />
      </div>
    </div>
  )
}

/** One group of the chosen partners, newest first, each removable. Search appears past one page. */
function PickedList({ crId, sel, group, title, remove, pageSize = 20 }) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q, 150)
  const all = useQuery({ queryKey: ['ro', 'picked', crId, group, sel.rev, dq, page, pageSize], queryFn: () => pickedPartners(crId, sel.ids, { group, q: dq, page, pageSize }), placeholderData: (p) => p })
  const d = all.data
  if (!d || (!d.total && !dq)) return null
  return (
    <div style={{ display: 'grid', gap: 6 }}>
      {title && <div style={{ fontSize: 12, fontWeight: 700 }}>{title} <span style={{ ...muted, fontWeight: 500 }}>{n(d.total)}</span></div>}
      {(d.total > pageSize || dq) && <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search the selection…" width="100%" />}
      <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
        {d.items.map((x, i) => (
          <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', fontSize: 12, borderTop: i ? '1px solid var(--border-subtle)' : 'none' }}>
            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name}</span>
            <span style={{ ...muted, fontSize: 11 }}>{group === 'resend' && x.onVersion ? `has v${x.onVersion}` : PARTNER_TYPE[x.type]}</span>
            <button aria-label={`Remove ${x.name}`} title="Remove" onClick={() => remove([x.id])} style={xBtn}><X size={13} /></button>
          </div>
        ))}
        {!d.items.length && <div style={{ padding: 8, fontSize: 12, ...muted }}>No match</div>}
      </div>
      {d.total > d.pageSize && <Pager page={d.page} pageSize={d.pageSize} total={d.total} onPage={setPage} style={{ padding: 0 }} />}
    </div>
  )
}

/** Read-only, collapsed: who already has this change, so nobody wonders whether they are missing. */
function AlreadyOn({ crId, version, count }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q, 200)
  const list = useQuery({ queryKey: ['ro', 'dir', crId, 'assigned', version, dq, page], queryFn: () => browsePartners(crId, { show: 'assigned', version, q: dq, page, pageSize: 10 }), enabled: open, placeholderData: (p) => p })
  if (!count) return null
  return (
    <section aria-label="Already on this change" style={{ ...panel, padding: open ? 12 : '10px 12px' }}>
      <button aria-expanded={open} onClick={() => setOpen(o => !o)} style={{ ...panelHead, border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: 'var(--text-secondary)', textAlign: 'left' }}>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}Already on this change <span style={{ ...muted, fontWeight: 500 }}>{n(count)}</span>
      </button>
      {open && (
        <>
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search…" width="100%" />
          <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
            {(list.data?.items || []).map((x, i) => (
              <div key={x.id} style={{ display: 'flex', gap: 8, padding: '5px 8px', fontSize: 12, borderTop: i ? '1px solid var(--border-subtle)' : 'none' }}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name}</span>
                <span style={{ fontSize: 11, color: x.onVersion && x.onVersion < version ? C.amber : 'var(--text-muted)' }}>
                  {x.onVersion ? `On v${x.onVersion}${x.onVersion < version ? ' · behind' : ''}` : 'Assigned, not sent'}
                </span>
              </div>
            ))}
          </div>
          {list.data && list.data.total > list.data.pageSize && <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} style={{ padding: 0 }} />}
        </>
      )}
    </section>
  )
}

// ── 3 · Send: a review of exactly what goes to whom ─────────────────────────
function SendStep({ crId, version, m, cloned, items, sel, sum, remove, onEdit }) {
  const [q, setQ] = useState('')
  const [page, setPage] = useState(1)
  const dq = useDebounced(q, 150)
  const chosen = m.items.filter(i => items.has(i.doc_type))
  const sizeOf = (i) => i.override?.size_bytes || i.size_bytes
  const bytes = chosen.reduce((s, i) => s + sizeOf(i), 0)
  const groups = KIT_GROUP_ORDER.map(g => [g, chosen.filter(i => (KIT_DOC_GROUP[i.doc_type] || 'Other') === g)]).filter(([, l]) => l.length)
  const list = useQuery({ queryKey: ['ro', 'picked', crId, '', sel.rev, dq, page, 10], queryFn: () => pickedPartners(crId, sel.ids, { q: dq, page, pageSize: 10 }), placeholderData: (p) => p })
  const d = sum
  const types = d ? Object.entries(d.byType).filter(([, k]) => k).map(([t, k]) => `${n(k)} ${PARTNER_TYPE[t]}${k === 1 ? '' : 's'}`).join(' · ') : ''
  const head = (title, count, step) => (
    <div style={panelHead}>{title} <span style={{ ...muted, fontWeight: 500 }}>{count}</span><LinkBtn style={{ marginLeft: 'auto' }} onClick={() => onEdit(step)}>Edit</LinkBtn></div>
  )

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 3fr)', gap: 16, alignItems: 'start' }}>
        <section aria-label="Kit" style={panel}>
          {head('Kit', `${n(chosen.length)} · ${formatKB(bytes)}`, 1)}
          {m.whatChanged && <div style={{ fontSize: 12 }}><span style={muted}>What changed in v{version}: </span>{m.whatChanged}</div>}
          {cloned && <ClonedNote version={version} />}
          {groups.map(([g, l]) => (
            <div key={g}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: 4, ...muted }}>{g}</div>
              {l.map(i => (
                <div key={i.doc_type} style={{ display: 'flex', gap: 8, padding: '3px 0', fontSize: 12 }}>
                  <span style={{ flex: 1 }}>{kitDocLabel(i.doc_type)}</span>
                  <span style={muted}>{i.asSent ? `As sent in v${version}` : i.override ? 'Uploaded' : `Generated v${i.generated.version}`} · {formatKB(sizeOf(i))}</span>
                </div>
              ))}
            </div>
          ))}
        </section>
        <section aria-label="Partners" style={panel}>
          {head('Partners', d ? n(d.total) : '', 2)}
          {d && (
            <div style={{ fontSize: 12, display: 'grid', gap: 2 }}>
              <div style={muted}>{types}</div>
              <div>{d.fresh > 0 && <>{n(d.fresh)} new to this change</>}{d.fresh > 0 && d.resend > 0 && ' · '}{d.resend > 0 && <>{n(d.resend)} already on it</>}</div>
            </div>
          )}
          <SearchBox value={q} onChange={(v) => { setQ(v); setPage(1) }} placeholder="Search the partners…" width="100%" />
          <div style={{ border: '1px solid var(--border-subtle)', borderRadius: 6 }}>
            {(list.data?.items || []).map((x, i) => (
              <div key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '5px 8px', fontSize: 12, borderTop: i ? '1px solid var(--border-subtle)' : 'none' }}>
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.name}</span>
                <span className="id-mono" style={{ ...muted, fontSize: 11 }}>{x.orgId}</span>
                <span style={{ ...muted, fontSize: 11, width: 92, textAlign: 'right' }}>{!x.assigned ? 'New' : x.onVersion ? `Has v${x.onVersion}` : 'Assigned'}</span>
                <button aria-label={`Remove ${x.name}`} title="Remove" disabled={sel.ids.length <= 1} onClick={() => remove([x.id])} style={xBtn}><X size={13} /></button>
              </div>
            ))}
            {list.data && !list.data.items.length && <div style={{ padding: 8, fontSize: 12, ...muted }}>No match</div>}
          </div>
          {list.data && list.data.total > list.data.pageSize && <Pager page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setPage} style={{ padding: 0 }} />}
        </section>
      </div>
      {d?.already > 0 && <div style={{ fontSize: 12, color: C.amber }}>{n(d.already)} already have v{version} and will receive it again.</div>}
      {m.evalPassed === false && <div style={{ fontSize: 12, color: C.amber }}>The kit’s quality check has not passed.</div>}
    </div>
  )
}

function SendResult({ jobId, prior = 0, onRetry, onDone }) {
  const [details, setDetails] = useState(false)
  const job = useQuery({
    queryKey: ['ro', 'job', jobId], queryFn: () => getShipJob(jobId),
    refetchInterval: (q) => (q.state.data?.done ? false : 300),
  })
  const d = job.data
  if (!d) return <span className="skeleton" style={{ width: '50%', height: 14 }} />
  const pctDone = Math.round((d.processed / d.total) * 100)
  if (!d.done) {
    return (
      <div style={{ display: 'grid', gap: 10 }}>
        <div style={{ fontSize: 13 }}>Sending… {n(d.processed)} of {n(d.total)}</div>
        <div role="progressbar" aria-label="Sending" aria-valuemin={0} aria-valuemax={d.total} aria-valuenow={d.processed} style={{ height: 6, borderRadius: 999, background: 'var(--border-subtle)', overflow: 'hidden' }}>
          <div style={{ width: `${pctDone}%`, height: '100%', background: 'var(--accent)', transition: 'width 0.3s' }} />
        </div>
      </div>
    )
  }
  const failed = d.failed
  return (
    <div style={{ display: 'grid', gap: 14, maxWidth: 720, padding: '16px 18px', border: '1px solid var(--border)', borderLeft: `3px solid ${failed.length ? C.amber : C.green}`, borderRadius: 10, background: 'var(--bg-card)' }}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14 }}>
        {failed.length ? <AlertTriangle size={18} style={{ color: C.amber }} /> : <CheckCircle2 size={18} style={{ color: C.green }} />}
        <span><b>Kit v{d.version} sent to {n(prior + d.sent)} partner{prior + d.sent === 1 ? '' : 's'}</b>
          {prior > 0 && <span style={muted}> ({n(d.sent)} on retry)</span>}
          {failed.length > 0 && <> · <span style={{ color: C.red }}>{n(failed.length)} failed</span></>}</span>
      </div>
      {failed.length > 0 && (
        <div>
          <LinkBtn style={{ color: 'var(--text-secondary)' }} onClick={() => setDetails(v => !v)}>{details ? '▾' : '›'} Which ones failed</LinkBtn>
          {details && (
            <div style={{ marginTop: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
              {failed.map((f, i) => (
                <div key={f.partnerId} style={{ display: 'flex', gap: 10, padding: '6px 12px', fontSize: 12, borderTop: i ? '1px solid var(--border-subtle)' : 'none' }}>
                  <span>{f.name}</span><span className="id-mono" style={muted}>{f.orgId}</span><span style={{ marginLeft: 'auto', ...muted }}>{f.reason}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
        {failed.length > 0 ? (
          <>
            <Btn variant="primary" onClick={() => onRetry(failed.map(f => f.partnerId), d.sent)}>Retry failed ({n(failed.length)})</Btn>
            <LinkBtn onClick={onDone}>Back to partners</LinkBtn>
          </>
        ) : <Btn variant="primary" onClick={onDone}>Back to partners</Btn>}
      </div>
    </div>
  )
}
