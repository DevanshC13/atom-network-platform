// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Global "Jump to…" — one box for banks, change requests, certifications and
 * an exact txn id / RRN (mock only — live search returns no txn yet). Ctrl+K or / focuses it, on every page. At most 5 hits per type.
 * The option decides where each hit navigates (onPick).
 */
import { useEffect, useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search } from 'lucide-react'
import { searchAll } from './previewApi'
import { useDebounced } from './useUrlState'
import { StatusPill } from './bits'
import { LIVE } from './source'

// Live /search returns txn: null until the test-database lookup is wired — don't offer what it can't find.
const PLACEHOLDER = LIVE ? 'Jump to bank, change or certification…' : 'Jump to bank, change, txn id or RRN…'
const NOTHING = LIVE ? 'Nothing found. Try a bank name, org id (e.g. OLV101) or a change title. Txn id / RRN lookup isn’t available on live data yet.'
  : 'Nothing found. Try a bank name, org id (e.g. OLV101), a change title, or a full txn id / RRN.'

export default function JumpTo({ onPick, width = 360, placeholder = PLACEHOLDER }) {
  const id = useId()
  const ref = useRef(null)
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(0)
  const [viaKey, setViaKey] = useState(false) // opened with Ctrl+K or / — only then is the box highlighted
  const dq = useDebounced(q, 220)
  const { data, isFetching } = useQuery({ queryKey: ['pv', 'jump', dq], queryFn: () => searchAll({ q: dq }), enabled: dq.trim().length >= 2 })

  useEffect(() => {
    const h = (e) => {
      const typing = /input|textarea|select/i.test(document.activeElement?.tagName || '')
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); setViaKey(true); ref.current?.focus() }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [])

  const groups = []
  if (data?.txn) groups.push(['Transaction', [{ type: 'txn', item: data.txn, label: `${data.txn.caseName} · ${data.txn.bank}`, sub: `${data.txn.crTitle} · Round ${data.txn.round}` }]])
  if (data?.certs?.length) groups.push(['Certifications', data.certs.map(c => ({ type: 'cert', item: c, label: `${c.bank} · ${c.crTitle}`, sub: c.orgId, status: c.status }))])
  if (data?.banks?.length) groups.push(['Banks', data.banks.map(b => ({ type: 'bank', item: b, label: b.name, sub: `${b.orgId} · ${b.activeCerts} active` }))])
  if (data?.crs?.length) groups.push(['Change requests', data.crs.map(c => ({ type: 'cr', item: c, label: c.title, sub: `${c.banks.toLocaleString('en-US')} banks` }))])
  const flat = groups.flatMap(([, rows]) => rows)

  const pickRow = (r) => { if (!r) return; onPick?.(r.type, r.item); setOpen(false); setQ(''); ref.current?.blur() }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(a => Math.min(flat.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); pickRow(flat[active]) }
    else if (e.key === 'Escape') { setOpen(false); ref.current?.blur() }
  }

  let idx = -1
  return (
    <div style={{ position: 'relative', width }}>
      <div className={`pv-field${viaKey ? ' pv-hot' : ''}`} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)' }}>
        <Search size={13} style={{ color: 'var(--text-muted)' }} />
        <input ref={ref} role="combobox" aria-expanded={open && q.length >= 2} aria-controls={`${id}-list`} aria-label="Jump to" aria-keyshortcuts="Control+K /"
          aria-activedescendant={flat[active] ? `${id}-o-${active}` : undefined}
          value={q} placeholder={placeholder}
          onChange={e => { setQ(e.target.value); setOpen(true); setActive(0) }}
          className="pv-bare" onFocus={() => setOpen(true)} onBlur={() => { setViaKey(false); setTimeout(() => setOpen(false), 150) }} onKeyDown={onKey}
          style={{ flex: 1, minWidth: 0, padding: '7px 0', fontSize: 12, border: 'none', outline: 'none', background: 'transparent', color: 'var(--text-primary)' }} />
        <kbd title="Ctrl K or / — from any page" style={{ fontSize: 10, color: 'var(--text-muted)', border: '1px solid var(--border)', borderRadius: 4, padding: '0 4px', whiteSpace: 'nowrap' }}>Ctrl K · /</kbd>
      </div>
      {open && q.trim().length >= 2 && (
        <div id={`${id}-list`} role="listbox" style={{ position: 'absolute', top: 'calc(100% + 4px)', right: 0, zIndex: 60, width: Math.max(width, 460), maxHeight: 420, overflowY: 'auto', background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 12px 32px rgba(0,0,0,0.3)' }}>
          {!flat.length && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>{isFetching || dq !== q ? 'Searching…' : 'Nothing found. Try a bank name, org id (e.g. OLV101), a change title, or a full txn id / RRN.'}</div>}
          {groups.map(([title, rows]) => (
            <div key={title}>
              <div style={{ padding: '8px 12px 4px', fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }}>{title}</div>
              {rows.map(r => {
                idx += 1
                const i = idx
                return (
                  <div key={`${r.type}-${i}`} id={`${id}-o-${i}`} role="option" aria-selected={i === active}
                    onMouseDown={e => { e.preventDefault(); pickRow(r) }} onMouseEnter={() => setActive(i)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 12px', fontSize: 12, cursor: 'pointer', background: i === active ? 'var(--accent-subtle)' : 'transparent' }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.label}</span>
                    <span style={{ color: 'var(--text-muted)', fontSize: 11, whiteSpace: 'nowrap' }}>{r.sub}</span>
                    {r.status && <span style={{ marginLeft: 'auto' }}><StatusPill status={r.status} /></span>}
                  </div>
                )
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
