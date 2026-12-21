// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Quiet controls for Partner rollout: segmented toggle, search box, ⋯ menu. */
import { useEffect, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Btn, Empty, SearchInput } from '../common/ui'
import { LIVE, isNotFound } from '../common/source'
import { SEG_TRACK, segBtn } from '../common/theme'

export function Segmented({ value, onChange, options, label }) {
  return (
    <div role="tablist" aria-label={label} style={SEG_TRACK}>
      {options.map(([k, text]) => (
        <button key={k} role="tab" aria-selected={value === k} onClick={() => onChange(k)} style={segBtn(value === k)}>{text}</button>
      ))}
    </div>
  )
}

export function SearchBox(props) {
  return <SearchInput {...props} />
}

/** ⋯ menu. items: [{ label, onClick, danger?, hidden? }] */
export function MoreMenu({ items, label = 'More actions', size = 28 }) {
  const [open, setOpen] = useState(false)
  const ref = useRef(null)
  useEffect(() => {
    if (!open) return
    const close = (e) => { if (!ref.current?.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const trigger = useRef(null)
  const menu = useRef(null)
  // Menu-button pattern: focus the first item on open, arrows move, Escape/Tab close.
  useEffect(() => { if (open) menu.current?.querySelector('[role=menuitem]')?.focus() }, [open])
  const onMenuKey = (e) => {
    const els = [...(menu.current?.querySelectorAll('[role=menuitem]') || [])]
    const at = els.indexOf(document.activeElement)
    if (e.key === 'ArrowDown') { e.preventDefault(); els[(at + 1) % els.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); els[(at - 1 + els.length) % els.length]?.focus() }
    else if (e.key === 'Home') { e.preventDefault(); els[0]?.focus() }
    else if (e.key === 'End') { e.preventDefault(); els[els.length - 1]?.focus() }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); trigger.current?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }
  const shown = items.filter(i => !i.hidden)
  if (!shown.length) return null
  return (
    <div ref={ref} style={{ position: 'relative' }} onClick={e => e.stopPropagation()}>
      <button ref={trigger} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)} onKeyDown={e => { if (e.key === 'ArrowDown' && !open) { e.preventDefault(); setOpen(true) } }} style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: size, height: size, borderRadius: 6,
        border: '1px solid transparent', background: open ? 'var(--accent-subtle)' : 'transparent', color: 'var(--text-secondary)', cursor: 'pointer',
      }}><MoreHorizontal size={15} /></button>
      {open && (
        <div ref={menu} role="menu" aria-label={label} onKeyDown={onMenuKey} style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 40, minWidth: 190, padding: 4, background: 'var(--bg-elevated)', border: '1px solid var(--border)', borderRadius: 8, boxShadow: '0 10px 28px rgba(0,0,0,0.25)' }}>
          {shown.map(i => (
            <button key={i.label} role="menuitem" tabIndex={-1} className="pv-menuitem" onClick={() => { setOpen(false); i.onClick() }} style={{
              display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', fontSize: 12, border: 'none', borderRadius: 5, cursor: 'pointer',
              background: 'transparent', color: i.danger ? 'var(--danger)' : 'var(--text-primary)',
            }}>{i.label}</button>
          ))}
        </div>
      )}
    </div>
  )
}

/** Text-style button (secondary actions that should not compete with the one accent button). */
export function LinkBtn({ children, style, ...rest }) {
  return <button {...rest} className="pv-link" style={{ border: 'none', background: 'transparent', padding: 0, cursor: rest.disabled ? 'default' : 'pointer', fontSize: 12, fontWeight: 600, ...style }}>{children}</button>
}

/** A change that failed to load. Mock: it isn't in the mock data (offer live). Live: the real error (403 / 404 / 500 …). */
export function RolloutLoadError({ error, children }) {
  const st = error?.response?.status
  const title = !LIVE ? 'This change isn’t in the mock data'
    : isNotFound(error) ? 'Change not found'
    : st === 403 ? 'You do not have access to this change'
    : `Could not load this change${st ? ` (HTTP ${st})` : ''}`
  return (
    <Empty title={title}>
      {LIVE ? error?.message : 'This change isn’t in the mock data.'} {children}
    </Empty>
  )
}
