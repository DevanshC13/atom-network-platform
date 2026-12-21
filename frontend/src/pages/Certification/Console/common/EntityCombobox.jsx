// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Typeahead picker for banks or change requests — the replacement for button
 * lists. Server search, at most 20 options rendered, "Recent" + "Needs
 * attention" when the box is empty, full keyboard + ARIA combobox semantics.
 */
import { useId, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Search, X, Clock, AlertCircle } from 'lucide-react'
import { searchBanks, searchCrs } from './previewApi'
import { searchPartners, PARTNER_TYPE } from './rolloutApi'
import { useDebounced } from './useUrlState'
import { Pill } from './ui'
import { C } from './theme'
import { PARTNER_TYPE_LABEL } from '../../../../lib/partnerTypes'

const RECENT_MAX = 5
const recentKey = (kind) => `cert_preview_recent_${kind}`
const readRecent = (kind) => { try { return JSON.parse(localStorage.getItem(recentKey(kind))) || [] } catch { return [] } }
const pushRecent = (kind, item) => {
  const next = [item, ...readRecent(kind).filter(x => x.id !== item.id)].slice(0, RECENT_MAX)
  localStorage.setItem(recentKey(kind), JSON.stringify(next))
}

const ROLE_SHORT = PARTNER_TYPE_LABEL

function BankOption({ b }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.name}</span>
      <span className="id-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{b.orgId}</span>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{b.roles?.map(r => ROLE_SHORT[r]).join(' · ')}</span>
      <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
        {b.activeCerts != null && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{b.activeCerts} active</span>}
        {b.attention > 0 && <Pill color={C.amber}>{b.attention} need{b.attention === 1 ? 's' : ''} you</Pill>}
      </span>
    </div>
  )
}
function PartnerOption({ p, picked }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
      <span className="id-mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{p.orgId}</span>
      <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{PARTNER_TYPE[p.type]}</span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{picked ? 'Selected' : p.withdrawn ? 'Withdrew' : p.assigned ? 'Assigned' : ''}</span>
    </div>
  )
}
function CrOption({ c }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
      <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.title}</span>
      <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{c.banks?.toLocaleString('en-US')} banks</span>
      {c.failing > 0 && <Pill color={C.red}>{c.failing} failing</Pill>}
    </div>
  )
}

/**
 * @param kind        'bank' | 'cr'
 * @param value       selected id ('' = none)
 * @param valueLabel  text shown when closed (e.g. "Olive Bank · OLV101")
 * @param onSelect    (item | null) => void — item is the search row ({id, name, orgId, …} or {id, title, …})
 * @param onShowAll   optional (q) => void — "Show all N" link for the full paged list
 */
export default function EntityCombobox({ kind = 'bank', value, valueLabel, onSelect, onShowAll, placeholder, width = 300, autoFocus, scope, isPicked }) {
  const id = useId()
  const inputRef = useRef(null)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const dq = useDebounced(q, 200)
  const search = kind === 'bank' ? searchBanks : kind === 'partner' ? (a) => searchPartners({ ...a, crId: scope }) : searchCrs
  const { data, isFetching } = useQuery({ queryKey: ['pv', 'search', kind, scope, dq], queryFn: () => search({ q: dq, limit: 20 }), enabled: open, staleTime: 30_000 })

  const recent = open && !q && kind !== 'partner' ? readRecent(kind) : []
  const results = (data?.items || []).filter(r => !recent.some(x => x.id === r.id))
  const options = [...recent.map(r => ({ ...r, _recent: true })), ...results].slice(0, 20)
  const total = data?.total ?? 0

  const choose = (item) => {
    if (!item) return
    if (kind !== 'partner') pushRecent(kind, { id: item.id, name: item.name, orgId: item.orgId, title: item.title, roles: item.roles })
    onSelect?.(item)
    setOpen(false)
    setQ('')
    inputRef.current?.blur()
  }
  const onKey = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive(a => Math.min(options.length - 1, a + 1)) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(a => Math.max(0, a - 1)) }
    else if (e.key === 'Enter') { e.preventDefault(); choose(options[active]) }
    else if (e.key === 'Escape') { setOpen(false); setQ('') }
  }
  const label = kind === 'bank' ? 'bank' : kind === 'partner' ? 'partner' : 'change request'

  return (
    <div style={{ position: 'relative', width }}>
      <div className="pv-field" style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '0 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-input)' }}>
        <Search size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
        <input className="pv-bare"
          ref={inputRef} autoFocus={autoFocus}
          role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list"
          aria-activedescendant={open && options[active] ? `${id}-opt-${active}` : undefined}
          aria-label={`Find a ${label}`}
          value={open ? q : (valueLabel || '')}
          placeholder={placeholder || (kind === 'bank' ? 'Find a bank — name, org id or handle' : kind === 'partner' ? 'Add a partner — name or org id' : 'Find a change request')}
          onFocus={() => { setOpen(true); setActive(0) }}
          onBlur={() => setTimeout(() => { setOpen(false); setQ('') }, 150)}
          onChange={e => { setQ(e.target.value); setActive(0) }}
          onKeyDown={onKey}
          style={{ flex: 1, minWidth: 0, padding: '7px 0', fontSize: 12, border: 'none', outline: 'none', background: 'transparent', color: 'var(--text-primary)' }}
        />
        {value && !open && (
          <button aria-label={`Clear ${label}`} onClick={() => onSelect?.(null)} style={{ display: 'inline-flex', border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', padding: 2 }}><X size={13} /></button>
        )}
      </div>
      {open && (
        <div id={`${id}-list`} role="listbox" aria-label={`${label} results`} style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 50, width: Math.max(width, 420), maxHeight: 380, overflowY: 'auto',
          background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 12px 32px rgba(0,0,0,0.3)',
        }}>
          {options.length === 0 && <div style={{ padding: 12, fontSize: 12, color: 'var(--text-muted)' }}>{isFetching ? 'Searching…' : q ? `No ${label} matches “${q}”` : `Type to search ${label}s`}</div>}
          {options.map((o, i) => {
            const header = (i === 0 && o._recent) ? ['Recent', Clock] : (!o._recent && (i === 0 || options[i - 1]._recent)) ? [q ? `Matches` : (kind === 'bank' ? 'Needs attention' : 'All change requests'), q ? Search : AlertCircle] : null
            const HeaderIcon = header?.[1]
            return (
              <div key={`${o._recent ? 'r' : 's'}-${o.id}`}>
                {header && <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '8px 12px 4px', fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }}><HeaderIcon size={11} />{header[0]}</div>}
                <div id={`${id}-opt-${i}`} role="option" aria-selected={i === active}
                  onMouseDown={e => { e.preventDefault(); choose(o) }} onMouseEnter={() => setActive(i)}
                  style={{ padding: '7px 12px', fontSize: 12, cursor: 'pointer', background: i === active ? 'var(--accent-subtle)' : 'transparent', borderLeft: `3px solid ${o.id === value ? 'var(--accent)' : 'transparent'}` }}>
                  {kind === 'bank' ? <BankOption b={o} /> : kind === 'partner' ? <PartnerOption p={o} picked={isPicked?.(o.id)} /> : <CrOption c={o} />}
                </div>
              </div>
            )
          })}
          {total > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', borderTop: '1px solid var(--border-subtle)', fontSize: 11, color: 'var(--text-muted)' }}>
              <span>{total > results.length ? `Showing ${results.length} of ${total.toLocaleString('en-US')} — keep typing to narrow` : `${total.toLocaleString('en-US')} ${q ? 'match' + (total === 1 ? '' : 'es') : 'shown'}`}</span>
              {onShowAll && <button onMouseDown={e => { e.preventDefault(); onShowAll(q); setOpen(false) }} style={{ marginLeft: 'auto', border: 'none', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', fontSize: 11, fontWeight: 600 }}>Show all →</button>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
