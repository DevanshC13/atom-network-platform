// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Explorer, stage 1 — the exhaustive list.
 *   Banks   every bank and provider, including the ones on no change. A row is always one bank;
 *           "Change" is a filter — with it set, each row is that bank's certification on it.
 *   Changes every change request, including the ones not sent to any bank yet. Opening one
 *           shows the Banks table filtered to it.
 *   ?bank=<orgId> one bank's changes (the only view where a row is a change).
 * A row with both a bank and a change fixed opens stage 2 (the certification).
 * Copy list puts org ids, one per line, on the clipboard — Partner rollout › Add partners ›
 * Paste a list reads exactly that.
 *
 * URL: ?by=bank|cr &q &cr &bank &on=yes|no &type=bank|psp &needs=1 &blocked=1 &stage &flag &rstage &sort &desc=1 &page &size
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { ArrowDown, ArrowUp, Check, ChevronDown, ChevronRight, Copy, Search, X } from 'lucide-react'
import { listBanks, bankOrgIds, listCerts, certOrgIds, getBank, getCr } from '../common/previewApi'
import { listChanges, changeOptions } from '../common/explorerApi'
import { STAGE as ROLLOUT_STAGE, PARTNER_TYPE } from '../common/rolloutApi'
import { useUrlState, useDebounced } from '../common/useUrlState'
import { Pager } from '../common/PagedTable'
import { ProgressBar, FilterChip } from '../common/ui'
import { BankAvatar, AttentionPill, StatusDot, ArrowLink } from '../common/bits'
import { PLAIN_STATUS } from '../common/glossary'
import { C, ago, fmtDay } from '../common/theme'
import { Segmented } from './rolloutBits'
import { EXPLORE, ROLLOUT, STAGES, p, rolloutPath, addPartnersPath } from './paths'
import { LIVE, isNotFound } from '../common/source'
import { announce } from '../common/useDialogFocus'
import { useExplorerTabs, wantsNewTab } from './explorerTabsCtx'
import { PARTNER_TYPE_LABEL } from '../../../../lib/partnerTypes'

const ROLE_LABEL = PARTNER_TYPE_LABEL
const STAGE_COLOR = { prep: C.grey, ready: C.blue, testing: C.amber, certified: C.cyan, signed: C.green, live: C.emerald, withdrawn: C.grey }
const muted = { color: 'var(--text-muted)' }
const fmt = (n) => Number(n || 0).toLocaleString('en-US')
const CSS = `
.xp-row { transition: background .12s }
.xp-row:hover { background: var(--pv-row-hover) !important }
.xp-row:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px }
/* Selection boxes stay out of the way: shown on hover / focus, and on every row once anything is picked. */
.xp-check { appearance: none; -webkit-appearance: none; margin: 0; width: 15px; height: 15px; border-radius: 4px; border: 1.5px solid var(--text-muted); background: var(--bg-card); display: grid; place-content: center; cursor: pointer; opacity: 0; transition: opacity .12s, background .12s, border-color .12s }
.xp-check::after { content: ''; width: 7px; height: 4px; border: 2px solid #fff; border-top: 0; border-right: 0; transform: translateY(-1px) rotate(-45deg); opacity: 0 }
.xp-check:hover { border-color: var(--accent) }
.xp-check:checked { background: var(--accent); border-color: var(--accent) }
.xp-check:checked::after { opacity: 1 }
.xp-check:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; opacity: 1 }
.xp-row:hover .xp-check, .xp-row:focus-within .xp-check, .xp-table:hover .xp-head .xp-check, .xp-selecting .xp-check, .xp-check:checked { opacity: 1 }
`

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select()
    const ok = document.execCommand('copy'); ta.remove(); return ok
  }
}

// ── Small pieces ────────────────────────────────────────────────────────────
function BankCell({ name, orgId }) {
  return (
    <span style={{ display: 'flex', gap: 10, alignItems: 'center', minWidth: 0 }}>
      <BankAvatar orgId={orgId} name={name} size={28} />
      <span style={{ display: 'grid', minWidth: 0 }}>
        <span style={{ fontWeight: 600, fontSize: 13, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
        <span className="id-mono" style={{ fontSize: 11, ...muted }}>{orgId}</span>
      </span>
    </span>
  )
}

/** One status per row: a dot and a word. Red only when blocked. */
function CertStatusDot({ status, blocked }) {
  const v = PLAIN_STATUS[status] || { label: status, stage: 'prep' }
  const bucket = STAGES.find(st => st.key === v.stage)?.label || v.label
  const sub = bucket !== v.label ? v.label : null
  return blocked
    ? <StatusDot color={C.rose} strong title={blocked} sub={bucket}>Blocked</StatusDot>
    : <StatusDot color={STAGE_COLOR[v.stage]} title={`Status: ${status}`} sub={sub}>{bucket}</StatusDot>
}

/** "2 open · 1 blocked" — red only for the blocked part. */
function OpenItems({ open, blocked }) {
  if (!open && !blocked) return <span style={muted}>—</span>
  return (
    <span style={{ whiteSpace: 'nowrap', fontSize: 12.5 }}>
      {open > 0 && <span style={{ color: 'var(--text-primary)' }}>{fmt(open)} open</span>}
      {open > 0 && blocked > 0 && <span style={muted}> · </span>}
      {blocked > 0 && <span style={{ color: C.rose, fontWeight: 600 }}>{fmt(blocked)} blocked</span>}
    </span>
  )
}

function StageLegend() {
  return (
    <span style={{ display: 'inline-flex', gap: 12, flexWrap: 'wrap', fontSize: 11.5, ...muted }}>
      {STAGES.filter(s => s.key !== 'withdrawn').map(s => <span key={s.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}><span style={{ width: 8, height: 8, borderRadius: 2, background: STAGE_COLOR[s.key] }} />{s.label}</span>)}
    </span>
  )
}

function WaitingOn({ r }) {
  const items = r.attention.filter(a => !['blocked', 'stalled'].includes(a.kind))
  if (!items.length) return <span style={muted}>—</span>
  return <span style={{ display: 'inline-flex', gap: 4, alignItems: 'center', whiteSpace: 'nowrap' }}><AttentionPill kind={items[0].kind} n={items[0].n} />{items.length > 1 && <span style={{ fontSize: 11, ...muted }}>+{items.length - 1}</span>}</span>
}

function Cases({ c }) {
  const ran = c.passed + c.failed + c.waived
  if (!ran) return <span style={{ fontSize: 12, ...muted }}>Not started</span>
  return (
    <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center', whiteSpace: 'nowrap', fontSize: 12 }}>
      <ProgressBar {...c} width={90} />
      <span style={{ color: 'var(--text-secondary)' }}>{c.passed + c.waived}/{c.total}</span>
      {c.failed > 0 && <span style={{ color: C.red }}>{c.failed} failed</span>}
    </span>
  )
}

function StageBar({ dist, banks }) {
  if (!dist || !banks) return <span style={{ fontSize: 12, ...muted }}>Not sent to banks yet</span>
  const parts = STAGES.filter(s => s.key !== 'withdrawn').map(s => [s, dist[s.key] || 0]).filter(([, n]) => n)
  const sum = parts.reduce((a, [, n]) => a + n, 0) || 1
  return (
    <span title={parts.map(([s, n]) => `${s.label}: ${fmt(n)}`).join('\n')} style={{ display: 'inline-flex', width: 180, height: 8, borderRadius: 4, overflow: 'hidden', background: 'var(--border)' }}>
      {parts.map(([s, n]) => <span key={s.key} style={{ width: `${(n / sum) * 100}%`, background: STAGE_COLOR[s.key] }} />)}
    </span>
  )
}

/** A filter that reads as a chip: "Type: Any ▾", accent + ✕ once set. */
function FilterSelect({ label, value, options, onChange, width }) {
  const on = !!value
  const current = options.find(o => o.value === (value || ''))?.label
  return (
    <span style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: 4, height: 30, padding: '0 10px', borderRadius: 999, fontSize: 12, whiteSpace: 'nowrap',
      border: `1px solid ${on ? 'var(--accent)' : 'var(--border)'}`, background: on ? 'var(--accent-subtle)' : 'var(--bg-base)', color: on ? 'var(--accent)' : 'var(--text-secondary)', maxWidth: width }}>
      <span style={{ fontWeight: 600 }}>{label}:</span>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{current}</span>
      {on ? <button aria-label={`Clear ${label}`} onClick={() => onChange('')} style={{ position: 'relative', zIndex: 1, border: 'none', background: 'none', padding: 0, display: 'inline-flex', cursor: 'pointer', color: 'inherit' }}><X size={12} /></button>
        : <ChevronDown size={12} />}
      <select aria-label={label} value={value || ''} onChange={e => onChange(e.target.value)}
        style={{ position: 'absolute', inset: 0, right: on ? 24 : 0, opacity: 0, cursor: 'pointer', width: on ? 'calc(100% - 24px)' : '100%' }}>
        {options.map(o => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </span>
  )
}

function Toggle({ on, onClick, children }) {
  return (
    <FilterChip on={on} onClick={onClick} style={{ height: 30, padding: '0 12px', gap: 5 }}>
      {on && <Check size={12} />}{children}
    </FilterChip>
  )
}

/** Sortable, selectable table. cols: [{ key, label, sort?, width?, align?, render }] */
function Table({ cols, rows, rowKey, onRow, rowHref, sort, desc, onSort, sel, loading, empty }) {
  const { openTab } = useExplorerTabs()
  const pageIds = rows?.map(r => r.orgId) || []
  const allOn = sel && pageIds.length > 0 && pageIds.every(id => sel.ids.has(id))
  const th = { padding: '9px 12px', fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', textAlign: 'left', whiteSpace: 'nowrap', borderBottom: '1px solid var(--border)', background: 'var(--pv-thead)', position: 'sticky', top: 0, zIndex: 1 }
  return (
    <div className={`xp-table${sel?.ids.size ? ' xp-selecting' : ''}`} style={{ border: '1px solid var(--pv-pane-border)', borderRadius: 10, overflow: 'hidden', background: 'var(--pv-pane)' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'auto' }}>
        <thead>
          <tr className="xp-head">
            {sel && <th style={{ ...th, width: 32, paddingRight: 0 }}><input type="checkbox" className="xp-check" aria-label="Select this page" checked={allOn} onChange={() => sel.setPage(pageIds, !allOn)} /></th>}
            {cols.map(c => {
              const active = c.sort && sort === c.sort
              return (
                <th key={c.key} style={{ ...th, width: c.width, textAlign: c.align || 'left' }} aria-sort={active ? (desc ? 'descending' : 'ascending') : undefined}>
                  {c.sort ? (
                    <button onClick={() => onSort(c.sort)} style={{ border: 'none', background: 'none', padding: 0, font: 'inherit', letterSpacing: 'inherit', textTransform: 'inherit', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, color: active ? 'var(--text-primary)' : 'inherit' }}>
                      {c.label}{active ? (desc ? <ArrowUp size={11} /> : <ArrowDown size={11} />) : <ArrowDown size={11} style={{ opacity: 0.25 }} />}
                    </button>
                  ) : c.label}
                </th>
              )
            })}
            <th style={{ ...th, width: 28 }} />
          </tr>
        </thead>
        <tbody style={{ opacity: loading ? 0.55 : 1, transition: 'opacity .15s' }}>
          {!rows ? (
            <tr><td colSpan={cols.length + (sel ? 2 : 1)} style={{ padding: 24 }}><span className="skeleton" style={{ display: 'block', height: 14, width: '40%' }} /></td></tr>
          ) : !rows.length ? (
            <tr><td colSpan={cols.length + (sel ? 2 : 1)} style={{ padding: '36px 16px', textAlign: 'center', fontSize: 13, ...muted }}>{empty}</td></tr>
          ) : rows.map((r, i) => {
            const picked = sel?.ids.has(r.orgId)
            return (
              <tr key={r[rowKey]} className="xp-row" tabIndex={0} onClick={e => (wantsNewTab(e) ? openTab(rowHref(r)) : onRow(r))} onAuxClick={e => { if (e.button === 1) { e.preventDefault(); openTab(rowHref(r)) } }}
                onKeyDown={e => { if (e.key === 'Enter') (wantsNewTab(e) ? openTab(rowHref(r)) : onRow(r)) }}
                style={{ cursor: 'pointer', background: picked ? 'var(--accent-subtle)' : i % 2 ? 'var(--bg-base)' : 'transparent', boxShadow: picked ? 'inset 2px 0 0 var(--accent)' : 'none' }}>
                {sel && <td style={{ padding: '0 0 0 12px', width: 32, borderTop: '1px solid var(--border-subtle)' }} onClick={e => e.stopPropagation()}><input type="checkbox" className="xp-check" aria-label={`Select ${r.name || r.bank}`} checked={!!picked} onChange={() => sel.toggle(r.orgId)} /></td>}
                {cols.map(c => <td key={c.key} style={{ padding: '7px 12px', fontSize: 12.5, borderTop: '1px solid var(--border-subtle)', textAlign: c.align || 'left', verticalAlign: 'middle', width: c.width, maxWidth: c.max }}>{c.render(r)}</td>)}
                <td style={{ width: 28, padding: '0 10px 0 0', borderTop: '1px solid var(--border-subtle)', color: 'var(--text-muted)' }}><ChevronRight size={14} /></td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ── The page ────────────────────────────────────────────────────────────────
export default function ExplorerList() {
  const [s, set] = useUrlState({ by: 'bank' })
  const nav = useNavigate()
  const dq = useDebounced(s.q || '', 200)
  const size = Number(s.size) || 50
  const scopedBank = s.by !== 'cr' && s.bank
  const mode = s.by === 'cr' ? 'changes' : scopedBank ? 'bank' : s.cr ? 'certs' : 'banks'

  const [toast, setToast] = useState(null)
  // Held open while hovered or focused, so its link can be reached (and read) in time.
  const [hold, setHold] = useState(false)
  useEffect(() => { if (!toast || hold) return; const t = setTimeout(() => setToast(null), 4500); return () => clearTimeout(t) }, [toast, hold])

  // What each table asks the server for.
  const bankF = { q: dq, type: s.type, on: s.on, needs: !!s.needs, blocked: !!s.blocked, sort: s.sort || (s.on === 'no' ? 'name' : 'attention'), desc: !!s.desc }
  const certF = { cr: s.cr, q: dq, stage: s.stage, flag: s.flag || (s.blocked ? 'blocked' : undefined), attention: s.needs ? 'any' : undefined, sort: s.sort || 'bank', desc: !!s.desc }
  const bankCertF = { bank: '', sort: s.sort || 'cr', desc: !!s.desc }
  const changeF = { q: dq, stage: s.rstage, needs: !!s.needs, sort: s.sort || 'released', desc: !!s.desc }

  const counts = useQuery({ queryKey: ['pv', 'xp-counts'], queryFn: async () => ({ banks: (await listBanks({ pageSize: 1 })).total, changes: (await listChanges({ pageSize: 1 })).total }), staleTime: 60_000 })
  const changes = useQuery({ queryKey: ['pv', 'xp-change-options'], queryFn: changeOptions, staleTime: 60_000 })
  const bank = useQuery({ queryKey: ['pv', 'xp-bank', s.bank], queryFn: () => getBank(s.bank), enabled: mode === 'bank' })
  const crQ = useQuery({ queryKey: ['pv', 'cr', s.cr], queryFn: () => getCr(s.cr), enabled: mode === 'certs', retry: false })
  if (bank.data) bankCertF.bank = bank.data.id

  const list = useQuery({
    queryKey: ['pv', 'xp', mode, mode === 'banks' ? bankF : mode === 'certs' ? certF : mode === 'bank' ? bankCertF : changeF, s.page, size],
    queryFn: () => mode === 'banks' ? listBanks({ ...bankF, page: s.page, pageSize: size })
      : mode === 'certs' ? listCerts({ ...certF, page: s.page, pageSize: size })
        : mode === 'bank' ? listCerts({ ...bankCertF, page: s.page, pageSize: size })
          : listChanges({ ...changeF, page: s.page, pageSize: size }),
    enabled: mode !== 'bank' || !!bank.data,
    // Keep the old rows while paging or re-sorting — but never across views: a change row is not a bank row.
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[2] === mode ? prev : undefined),
  })
  const data = list.data

  // Selection belongs to one set of filters; changing them starts a fresh one.
  const sig = JSON.stringify([mode, mode === 'banks' ? bankF : certF].map(x => (typeof x === 'object' ? { ...x, sort: 0, desc: 0 } : x)))
  const [selState, setSelState] = useState({ sig, ids: new Set() })
  const ids = selState.sig === sig ? selState.ids : new Set()
  const putIds = (next) => setSelState({ sig, ids: next })
  const sel = (mode === 'banks' || mode === 'certs') && {
    ids,
    toggle: (id) => { const n = new Set(ids); if (n.has(id)) n.delete(id); else n.add(id); putIds(n) },
    setPage: (pageIds, on) => { const n = new Set(ids); pageIds.forEach(id => (on ? n.add(id) : n.delete(id))); putIds(n) },
  }
  const pageIds = data?.items.map(r => r.orgId) || []
  const pageAllOn = sel && pageIds.length > 0 && pageIds.every(id => ids.has(id))

  const allMatching = () => (mode === 'banks' ? bankOrgIds(bankF) : certOrgIds(certF))
  const copy = async () => {
    const list_ = [...ids]
    const ok = await copyText(list_.join('\n'))
    setToast(ok ? { n: list_.length, sig } : { error: true, sig })
    announce(ok ? `${list_.length} org ids copied` : 'Couldn’t reach the clipboard')
  }
  const selectAll = async () => putIds(new Set(await allMatching()))

  const onSort = (k) => set({ sort: k, desc: s.sort === k || (!s.sort && k === defaultSort(mode, s)) ? (s.desc ? '' : 1) : '' })
  // Why a change shows no banks: it has none yet, it doesn't exist (or isn't in the mock data), or the read failed.
  const crMissing = isNotFound(crQ.error)
  const crNote = crQ.data ? (crQ.data.banks ? null : <>This change hasn’t been sent to any bank yet. <Link to={rolloutPath(s.cr)}>Send it from Partner rollout</Link></>)
    : !crQ.error ? null
      : !crMissing ? <>Couldn’t load this change: {crQ.error.message}</>
        : LIVE ? <>No change with id {s.cr}.</>
          : <>This change isn’t in the mock data.</>
  const crTitle = changes.data?.find(c => c.id === s.cr)?.title || crQ.data?.title || 'this change'
  const certHref = (r) => `${EXPLORE}/${p.cert(r.cflowId)}`
  const openCert = (r) => nav(certHref(r))
  const clearAll = () => set({ q: '', cr: '', on: '', type: '', needs: '', blocked: '', stage: '', flag: '', rstage: '', sort: '', desc: '' })
  const anyFilter = !!(s.q || s.cr || s.on || s.type || s.needs || s.blocked || s.stage || s.flag || s.rstage)

  // ── columns ──
  const bankCols = [
    { key: 'bank', label: 'Bank', sort: 'name', width: 420, render: r => <BankCell name={r.name} orgId={r.orgId} /> },
    { key: 'type', label: 'Type', width: 90, render: r => <span style={{ color: 'var(--text-secondary)' }}>{PARTNER_TYPE[r.type]}</span> },
    { key: 'changes', label: 'Changes', sort: 'changes', width: 160, render: r => r.certs ? <span><b>{r.certs}</b> <span style={muted}>· {r.activeCerts} active</span></span> : <span style={{ fontSize: 12, ...muted }}>Not on a change</span> },
    { key: 'open', label: 'Open items', sort: 'attention', width: 180, render: r => <OpenItems open={r.attention} blocked={r.blocked} /> },
    { key: 'recent', label: 'Last activity', sort: 'recent', align: 'right', render: r => <span style={{ ...muted, whiteSpace: 'nowrap' }}>{r.lastActivityAt ? ago(r.lastActivityAt) : '—'}</span> },
  ]
  const certCols = (first) => [
    first,
    { key: 'status', label: 'Status', sort: 'status', width: 170, render: r => <CertStatusDot status={r.status} blocked={r.blockedReason} /> },
    { key: 'waiting', label: 'Needs', width: 190, render: r => <WaitingOn r={r} /> },
    { key: 'cases', label: 'Cases', sort: 'progress', width: 240, render: r => <Cases c={r.counts} /> },
    { key: 'recent', label: 'Last activity', sort: 'recent', width: 120, render: r => <span style={{ ...muted, whiteSpace: 'nowrap' }}>{ago(r.lastActivityAt)}</span> },
  ]
  const changeCols = [
    { key: 'title', label: 'Change', sort: 'title', render: r => (
      <span style={{ display: 'grid' }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>{r.title}</span>
        <span style={{ fontSize: 11.5, ...muted }}>Kit v{r.version} · {r.stageLabel}</span>
      </span>) },
    { key: 'banks', label: 'Banks', sort: 'banks', width: 90, align: 'right', render: r => r.banks ? <b>{fmt(r.banks)}</b> : <span style={muted}>0</span> },
    { key: 'where', label: 'Where the banks are', sort: 'live', width: 220, render: r => <StageBar dist={r.dist} banks={r.banks} /> },
    { key: 'open', label: 'Open items', sort: 'attention', width: 190, render: r => <OpenItems open={r.needsAttention} blocked={r.blocked} /> },
    { key: 'released', label: 'Created', sort: 'released', width: 110, render: r => <span style={{ ...muted, whiteSpace: 'nowrap' }}>{fmtDay(r.releasedAt)}</span> },
  ]

  // One Change filter: any / on any change / on none, or one specific change (which opens that change's banks).
  const changeOpts = [{ value: '', label: 'Any' }, { value: 'on:yes', label: 'On any change' }, { value: 'on:no', label: 'Not on any change' }, { value: 'sep', label: '──────────', disabled: true }, ...(changes.data || []).map(c => ({ value: c.id, label: c.title }))]
  const changeValue = s.cr || (s.on ? `on:${s.on}` : '')
  const setChange = (v) => v.startsWith('on:') ? set({ cr: '', on: v.slice(3), stage: '', flag: '', sort: '', desc: '' }) : set({ cr: v, on: '', type: '', stage: '', flag: '', sort: '', desc: '' })
  const isList = mode === 'banks' || mode === 'certs'

  return (
    <div style={{ display: 'grid', gap: 12, alignContent: 'start' }}>
      <style>{CSS}</style>

      {/* Toolbar: what you're looking at, the search, then the filters. */}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <Segmented label="Browse" value={s.by === 'cr' ? 'cr' : 'bank'}
          onChange={(v) => set({ by: v, q: '', bank: '', cr: '', on: '', type: '', needs: '', blocked: '', stage: '', flag: '', rstage: '', sort: '', desc: '' }, { push: true })}
          options={[['bank', <>Banks <span style={muted}>{counts.data ? fmt(counts.data.banks) : ''}</span></>], ['cr', <>Changes <span style={muted}>{counts.data ? fmt(counts.data.changes) : ''}</span></>]]} />
        {mode !== 'bank' && (
          <div style={{ position: 'relative', width: 300 }}>
            <Search size={13} style={{ position: 'absolute', left: 10, top: 9, ...muted }} />
            <input value={s.q || ''} onChange={e => set({ q: e.target.value })} onKeyDown={e => { if (e.key === 'Escape') set({ q: '' }) }}
              aria-label={mode === 'changes' ? 'Search changes' : 'Search banks'} placeholder={mode === 'changes' ? 'Search changes' : 'Search banks — name or org id'}
              style={{ width: '100%', boxSizing: 'border-box', padding: '7px 30px 7px 30px', fontSize: 12.5, borderRadius: 7, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)', outline: 'none' }} />
          </div>
        )}
        {isList && <FilterSelect label="Change" width={300} value={changeValue} options={changeOpts} onChange={setChange} />}
        {mode === 'banks' && <FilterSelect label="Type" value={s.type} options={[{ value: '', label: 'Any' }, { value: 'bank', label: 'Bank' }, { value: 'psp', label: 'Provider' }, { value: 'tpap', label: 'App provider' }]} onChange={(v) => set({ type: v })} />}
        {mode === 'changes' && <FilterSelect label="Rollout" value={s.rstage} options={[{ value: '', label: 'Any' }, ...Object.entries(ROLLOUT_STAGE).map(([k, v]) => ({ value: k, label: v.label }))]} onChange={(v) => set({ rstage: v })} />}
        {mode !== 'bank' && <Toggle on={!!s.needs} onClick={() => set({ needs: s.needs ? '' : 1 })}>Needs attention</Toggle>}
        {isList && <Toggle on={!!s.blocked} onClick={() => set({ blocked: s.blocked ? '' : 1, flag: '' })}>Blocked</Toggle>}
        {anyFilter && mode !== 'bank' && <button onClick={clearAll} style={{ border: 'none', background: 'none', cursor: 'pointer', fontSize: 12, color: 'var(--accent)', fontWeight: 600 }}>Clear all</button>}
        {isList && ids.size > 0 && (
          <button onClick={copy} title="Org ids, one per line — paste into Partner rollout › Add partners › Paste a list"
            style={{ marginLeft: 'auto', height: 32, padding: '0 14px', borderRadius: 7, fontSize: 12.5, fontWeight: 600, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6,
              border: '1px solid var(--accent)', background: 'var(--bg-card)', color: 'var(--accent)' }}>
            <Copy size={13} />Copy {fmt(ids.size)} selected
          </button>
        )}
      </div>

      {/* Change drill-in: where its banks are, as quick filters. */}
      {mode === 'certs' && (
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12 }}>
          <span style={{ ...muted, marginRight: 4 }}>Banks on <b style={{ color: 'var(--text-primary)' }}>{crTitle}</b>:</span>
          {crQ.data ? STAGES.filter(st => crQ.data[st.roll] > 0).map(st => {
            const on = s.stage === st.key
            return (
              <FilterChip key={st.key} on={on} title={st.hint} onClick={() => set({ stage: on ? '' : st.key })}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: STAGE_COLOR[st.key] }} />{st.label} <b>{fmt(crQ.data[st.roll])}</b>
              </FilterChip>
            )
          }) : crQ.error && !crMissing ? <span style={muted}>{crNote}</span> : null}
          {crQ.data?.blocked > 0 && (
            <button aria-pressed={!!s.blocked} onClick={() => set({ blocked: s.blocked ? '' : 1, flag: '' })}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999, cursor: 'pointer', fontSize: 12,
                border: `1px solid ${s.blocked ? C.rose : 'var(--border)'}`, background: s.blocked ? `color-mix(in srgb, ${C.rose} 12%, transparent)` : 'transparent', color: C.rose }}>
              <span style={{ width: 7, height: 7, borderRadius: '50%', background: C.rose }} />Blocked <b>{fmt(crQ.data.blocked)}</b>
            </button>
          )}
          {!crMissing && <ArrowLink to={rolloutPath(s.cr)} style={{ marginLeft: 'auto' }}>Open in Partner rollout</ArrowLink>}
        </div>
      )}

      {mode === 'changes' && <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ fontSize: 11.5, ...muted }}>Where the banks are:</span><StageLegend /></div>}

      {/* One bank's changes. */}
      {mode === 'bank' && (
        bank.error ? <div style={{ fontSize: 13, ...muted }}>{bank.error.message}. <Link to={EXPLORE}>Back to all banks</Link></div>
          : !bank.data ? <span className="skeleton" style={{ height: 60, display: 'block' }} /> : (<>
            <nav aria-label="Breadcrumb" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5 }}>
              <Link to={EXPLORE} style={{ color: 'var(--text-secondary)', textDecoration: 'none' }}>Explorer</Link><ChevronRight size={13} style={muted} />
              <b>{bank.data.name}</b>
            </nav>
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', padding: '14px 16px', border: '1px solid var(--border)', borderRadius: 10, background: 'var(--pv-card)' }}>
              <BankAvatar orgId={bank.data.orgId} name={bank.data.name} size={48} />
              <div style={{ display: 'grid', gap: 3, minWidth: 0 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline', flexWrap: 'wrap' }}>
                  <b style={{ fontSize: 17 }}>{bank.data.name}</b>
                  <span className="id-mono" style={{ fontSize: 12, ...muted }}>{bank.data.orgId}</span>
                </div>
                <div style={{ fontSize: 12, ...muted }}>
                  {bank.data.handle} · {bank.data.kind === 'psp' ? 'Provider' : 'Bank'}{bank.data.roles?.length ? ` · ${bank.data.roles.map(r => ROLE_LABEL[r]).join(' · ')}` : ''}
                </div>
              </div>
              <div style={{ marginLeft: 'auto', display: 'flex', gap: 22, fontSize: 12, ...muted }}>
                <span><b style={{ fontSize: 18, color: 'var(--text-primary)', display: 'block' }}>{bank.data.certs}</b>changes</span>
                <span><b style={{ fontSize: 18, color: 'var(--text-primary)', display: 'block' }}>{bank.data.activeCerts}</b>active</span>
                <span><b style={{ fontSize: 18, color: bank.data.blocked ? C.rose : 'var(--text-primary)', display: 'block' }}>{bank.data.blocked}</b>blocked</span>
              </div>
            </div>
          </>)
      )}

      {/* Select-all banner (Gmail-style). */}
      {sel && pageAllOn && data && ids.size < data.total && (
        <div style={{ fontSize: 12.5, padding: '7px 12px', borderRadius: 8, background: 'var(--accent-subtle)', color: 'var(--text-secondary)' }}>
          All {fmt(ids.size)} on this page are selected. <button onClick={selectAll} style={{ border: 'none', background: 'none', padding: 0, color: 'var(--accent)', fontWeight: 600, cursor: 'pointer', fontSize: 12.5 }}>Select all {fmt(data.total)} matching</button>
          {' · '}<button onClick={() => putIds(new Set())} style={{ border: 'none', background: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', fontSize: 12.5 }}>Clear selection</button>
        </div>
      )}
      {sel && ids.size > 0 && !(pageAllOn && data && ids.size < data.total) && (
        <div style={{ fontSize: 12, ...muted }}>{fmt(ids.size)} selected · <button onClick={() => putIds(new Set())} style={{ border: 'none', background: 'none', padding: 0, color: 'var(--accent)', cursor: 'pointer', fontSize: 12 }}>Clear selection</button></div>
      )}

      {mode === 'banks' && <Table cols={bankCols} rows={data?.items} rowKey="id" sel={sel} sort={s.sort || defaultSort(mode, s)} desc={!!s.desc} onSort={onSort} loading={list.isFetching}
        onRow={(r) => set({ ...LIST_ONLY, bank: r.orgId }, { push: true })} rowHref={(r) => `${EXPLORE}?bank=${encodeURIComponent(r.orgId)}`}
        empty={<>No banks match these filters. <button onClick={clearAll} style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13 }}>Clear filters</button></>} />}
      {mode === 'certs' && <Table cols={certCols({ key: 'bank', label: 'Bank', sort: 'bank', render: r => <BankCell name={r.bank} orgId={r.orgId} /> })} rows={data?.items} rowKey="cflowId" sel={sel}
        sort={s.sort || 'bank'} desc={!!s.desc} onSort={onSort} loading={list.isFetching} onRow={openCert} rowHref={certHref}
        empty={crNote || 'No banks on this change match these filters.'} />}
      {mode === 'bank' && bank.data && <Table cols={certCols({ key: 'cr', label: 'Change', sort: 'cr', render: r => <span style={{ fontWeight: 600, fontSize: 13 }}>{r.crTitle}</span> })} rows={data?.items} rowKey="cflowId"
        sort={s.sort || 'cr'} desc={!!s.desc} onSort={onSort} loading={list.isFetching} onRow={openCert} rowHref={certHref}
        empty={<>{bank.data.name} isn’t on any change yet. <Link to={ROLLOUT}>Add it from Partner rollout</Link></>} />}
      {mode === 'changes' && <Table cols={changeCols} rows={data?.items} rowKey="id" sort={s.sort || 'released'} desc={!!s.desc} onSort={onSort} loading={list.isFetching}
        onRow={(r) => set({ ...LIST_ONLY, by: '', cr: r.id }, { push: true })} rowHref={(r) => `${EXPLORE}?cr=${r.id}`}
        empty={<>No changes match. <button onClick={clearAll} style={{ border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 13 }}>Clear filters</button></>} />}

      {data && data.total > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, fontSize: 12, ...muted }}>
          <span>{fmt(data.total)} {mode === 'changes' ? (data.total === 1 ? 'change' : 'changes') : mode === 'bank' ? (data.total === 1 ? 'change' : 'changes') : (data.total === 1 ? 'bank' : 'banks')}</span>
          <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>Rows
            <select value={size} onChange={e => set({ size: e.target.value === '50' ? '' : e.target.value })} style={{ fontSize: 12, padding: '2px 4px', borderRadius: 5, border: '1px solid var(--border)', background: 'var(--bg-input)', color: 'var(--text-primary)' }}>
              {[25, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          {data.total > data.pageSize && <span style={{ marginLeft: 'auto' }}><Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => set({ page })} /></span>}
        </div>
      )}

      {toast && toast.sig === sig && (
        <div onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)} onFocus={() => setHold(true)} onBlur={() => setHold(false)} style={{ position: 'fixed', bottom: 24, left: '50%', transform: 'translateX(-50%)', zIndex: 50, display: 'flex', gap: 12, alignItems: 'center', padding: '10px 16px', borderRadius: 10, fontSize: 12.5,
          background: 'var(--bg-elevated)', border: '1px solid var(--border)', boxShadow: '0 10px 30px rgba(0,0,0,0.25)' }}>
          {toast.error ? 'Couldn’t reach the clipboard — try again.' : <>
            <Check size={14} style={{ color: C.green }} />
            <span><b>{fmt(toast.n)} org id{toast.n === 1 ? '' : 's'} copied.</b> Paste into Partner rollout › Add partners › Paste a list.</span>
            {s.cr ? <Link to={addPartnersPath(s.cr)} style={{ fontWeight: 600 }}>Add to {crTitle}</Link> : <Link to={ROLLOUT} style={{ fontWeight: 600 }}>Open rollout</Link>}
          </>}
        </div>
      )}
    </div>
  )
}

/** Params the destination view has no control for: dropped on the way in, so the URL matches what is shown. */
const LIST_ONLY = { q: '', cr: '', on: '', type: '', needs: '', blocked: '', stage: '', flag: '', rstage: '', sort: '', desc: '' }

function defaultSort(mode, s) {
  return { banks: s.on === 'no' ? 'name' : 'attention', certs: 'bank', bank: 'cr', changes: 'released' }[mode]
}
