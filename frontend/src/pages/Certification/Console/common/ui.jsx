// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Small primitives shared by the certification console. The app has no shared
 * Button/Modal/Tabs, so these live here.
 */
import { useId } from 'react'
import { createPortal } from 'react-dom'
import { Search, X } from 'lucide-react'
import { C, CASE_STATUS, ROUNDS, SEG_TRACK, segBtn } from './theme'
import { useDialogFocus } from './useDialogFocus'

/** The one toggle-chip look for filters: neutral, and bold + raised when on (the accent stays for primary actions). */
export function FilterChip({ on, onClick, title, children, style }) {
  return (
    <button type="button" aria-pressed={!!on} onClick={onClick} title={title}
      style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 26, padding: '0 10px', borderRadius: 999, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
        fontWeight: on ? 700 : 500, border: `1px solid ${on ? 'var(--text-secondary)' : 'var(--border)'}`,
        background: on ? 'var(--pv-seg-on, var(--bg-card))' : 'var(--bg-base)', color: on ? 'var(--text-primary)' : 'var(--text-secondary)',
        boxShadow: on ? '0 1px 2px rgba(0,0,0,0.12)' : 'none', ...style }}>
      {children}
    </button>
  )
}

export function Pill({ color = C.grey, children, title, style }) {
  return (
    <span title={title} style={{
      display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, boxSizing: 'border-box', padding: '0 8px', borderRadius: 999, lineHeight: 1,
      fontSize: 11, fontWeight: 600, color, background: `color-mix(in srgb, ${color} 10%, transparent)`, border: `1px solid color-mix(in srgb, ${color} 25%, transparent)`,
      whiteSpace: 'nowrap', ...style,
    }}>{children}</span>
  )
}

/** Live mode: marks a part of the console that still shows preview (not live) behaviour, until it is wired. */
export function PreviewData({ children, style }) {
  return <Pill color={C.amber} title={typeof children === 'string' ? children : undefined} style={style}>Preview data</Pill>
}

export function CaseStatus({ value }) {
  const s = CASE_STATUS[value] || CASE_STATUS.pending
  const Icon = s.icon
  return <Pill color={s.color}><Icon size={10} className={value === 'running' ? 'spin' : undefined} />{s.label}</Pill>
}

export function Btn({ variant = 'default', size = 'md', icon, children, style, ...rest }) {
  const Icon = icon
  const v = {
    primary: { background: 'var(--pv-accent-fill, var(--accent))', color: '#fff', border: '1px solid var(--pv-accent-fill, var(--accent))' },
    default: { background: 'var(--bg-base)', color: 'var(--text-primary)', border: '1px solid var(--border)' },
    ghost:   { background: 'transparent', color: 'var(--text-secondary)', border: '1px solid transparent' },
    danger:  { background: 'transparent', color: 'var(--danger)', border: '1px solid var(--danger)' },
  }[variant]
  return (
    <button {...rest} style={{
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, cursor: rest.disabled ? 'not-allowed' : 'pointer',
      height: size === 'sm' ? 28 : 32, boxSizing: 'border-box', padding: size === 'sm' ? '0 10px' : '0 14px', fontSize: size === 'sm' ? 11 : 12, fontWeight: 600,
      borderRadius: 6, opacity: rest.disabled ? 0.55 : 1, whiteSpace: 'nowrap', ...v, ...style,
    }}>
      {Icon && <Icon size={size === 'sm' ? 11 : 13} />}{children}
    </button>
  )
}

export function IconBtn({ icon, title, onClick, color, disabled }) {
  const Icon = icon
  return (
    <button title={title} aria-label={title} disabled={disabled}
      onClick={(e) => { e.stopPropagation(); onClick?.(e) }}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 26, height: 26,
        borderRadius: 6, border: '1px solid var(--border)', background: 'var(--bg-base)',
        color: color || 'var(--text-secondary)', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1,
      }}>
      <Icon size={13} />
    </button>
  )
}

const inputStyle = {
  width: '100%', padding: '7px 10px', fontSize: 12, borderRadius: 6, border: '1px solid var(--border)',
  background: 'var(--bg-input)', color: 'var(--text-primary)', outline: 'none', fontFamily: 'inherit',
}

/** The one search field: magnifier icon, 32px tall. onChange receives the value. */
export function SearchInput({ value, onChange, placeholder, width = 280, label, style }) {
  return (
    <div style={{ position: 'relative', width, flexShrink: 0, ...style }}>
      <Search size={13} aria-hidden style={{ position: 'absolute', left: 10, top: 10, color: 'var(--text-muted)', pointerEvents: 'none' }} />
      <input type="search" aria-label={label || placeholder} value={value} placeholder={placeholder} onChange={e => onChange(e.target.value)}
        style={{ ...inputStyle, height: 32, boxSizing: 'border-box', paddingLeft: 29 }} />
    </div>
  )
}
export function Input({ style, ...rest }) {
  return <input {...rest} style={{ ...inputStyle, ...style }} />
}
export function Select({ options, style, ...rest }) {
  return (
    <select {...rest} style={{ ...inputStyle, ...style }}>
      {options.map(o => typeof o === 'string'
        ? <option key={o} value={o}>{o}</option>
        : <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  )
}
export function TextArea({ style, mono, ...rest }) {
  return <textarea {...rest} style={{
    ...inputStyle, resize: 'vertical', lineHeight: 1.5,
    fontFamily: mono ? 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' : 'inherit', ...style,
  }} />
}

export function Field({ label, hint, children, highlight }) {
  return (
    <label style={{ display: 'block' }}>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 11, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>
        {label}{highlight && <Pill color={C.amber} style={{ fontSize: 9, padding: '0 6px' }}>edited</Pill>}
      </span>
      {children}
      {hint && <span style={{ display: 'block', fontSize: 10, color: 'var(--text-muted)', marginTop: 3 }}>{hint}</span>}
    </label>
  )
}

export function Modal({ title, subtitle, onClose, children, footer, width = 640 }) {
  const ref = useDialogFocus(onClose)
  const titleId = useId()
  return createPortal(
    <div className="pv-scope" onClick={onClose} style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', zIndex: 1000,
      display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '6vh 16px', overflowY: 'auto',
    }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()} style={{
        outline: 'none', width: '100%', maxWidth: width, background: 'var(--bg-elevated)', border: '1px solid var(--border)',
        borderRadius: 12, boxShadow: '0 20px 60px rgba(0,0,0,0.35)', overflow: 'hidden',
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div id={titleId} style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{title}</div>
            {subtitle && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>{subtitle}</div>}
          </div>
          <IconBtn icon={X} title="Close" onClick={onClose} />
        </div>
        <div style={{ padding: 18 }}>{children}</div>
        {footer && (
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border-subtle)', background: 'var(--bg-card)' }}>
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({ title, subtitle, onClose, children, width = 520 }) {
  const ref = useDialogFocus(onClose)
  const titleId = useId()
  return createPortal(
    <div className="pv-scope" onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.3)', zIndex: 1000 }}>
      <aside ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={e => e.stopPropagation()} style={{
        outline: 'none', position: 'absolute', top: 0, right: 0, bottom: 0, width: `min(${width}px, 100vw)`,
        background: 'var(--bg-elevated)', borderLeft: '1px solid var(--border)', display: 'flex', flexDirection: 'column',
        boxShadow: '-12px 0 40px rgba(0,0,0,0.25)',
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, padding: '14px 18px', borderBottom: '1px solid var(--border-subtle)' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div id={titleId} style={{ fontSize: 14, fontWeight: 700 }}>{title}</div>
            {subtitle && <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 3 }}>{subtitle}</div>}
          </div>
          <IconBtn icon={X} title="Close" onClick={onClose} />
        </div>
        <div style={{ padding: 18, overflowY: 'auto', flex: 1 }}>{children}</div>
      </aside>
    </div>,
    document.body,
  )
}

export function ProgressBar({ passed = 0, waived = 0, failed = 0, total = 0, width = 120 }) {
  const seg = (n, color) => n > 0 && <span style={{ width: `${(n / total) * 100}%`, background: color }} />
  return (
    <span title={`${passed} passed · ${waived} waived · ${failed} failed · ${total} total`} style={{
      display: 'inline-flex', width, height: 7, borderRadius: 4, overflow: 'hidden', background: 'var(--border)', verticalAlign: 'middle',
    }}>
      {total > 0 && <>{seg(passed, C.green)}{seg(waived, C.purple)}{seg(failed, C.red)}</>}
    </span>
  )
}

export function RoundToggle({ value, onChange }) {
  return (
    <div role="tablist" aria-label="Round" style={SEG_TRACK}>
      {ROUNDS.map(r => {
        const on = Number(value) === r.n
        return (
          <button key={r.n} role="tab" aria-selected={on} onClick={() => onChange(r.n)} title={r.sub} style={segBtn(on)}>{r.label}</button>
        )
      })}
    </div>
  )
}

export function Empty({ title, children, bare }) {
  return (
    <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)', border: bare ? 'none' : '1px dashed var(--border)', borderRadius: 10 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 4 }}>{title}</div>
      <div style={{ fontSize: 12 }}>{children}</div>
    </div>
  )
}

export function Mono({ children, style }) {
  return <span className="id-mono" style={{ color: 'var(--text-secondary)', ...style }}>{children}</span>
}



/** Underline tabs. items: [[key, label, badge?]] */
/** Arrow keys move between tabs (roving tabindex), as the ARIA tabs pattern expects. */
const tabArrows = (keys, value, onChange) => (e) => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
  e.preventDefault()
  const list = e.currentTarget
  const i = keys.indexOf(value)
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? keys.length - 1 : (i + (e.key === 'ArrowRight' ? 1 : -1) + keys.length) % keys.length
  onChange(keys[next])
  requestAnimationFrame(() => list.querySelectorAll('[role=tab]')[next]?.focus())
}

export function Tabs({ items, value, onChange, style }) {
  return (
    <div role="tablist" onKeyDown={tabArrows(items.map(i => i[0]), value, onChange)} style={{ display: 'flex', gap: 2, borderBottom: '1px solid var(--border)', marginBottom: 12, flexWrap: 'wrap', ...style }}>
      {items.map(([k, label, badge]) => (
        <button key={k} role="tab" aria-selected={value === k} tabIndex={value === k ? 0 : -1} onClick={() => onChange(k)} style={{
          display: 'inline-flex', alignItems: 'center', gap: 6,
          padding: '8px 12px', fontSize: 12.5, fontWeight: 600, border: 'none', cursor: 'pointer', background: 'transparent',
          color: value === k ? 'var(--accent)' : 'var(--text-secondary)', borderBottom: `2px solid ${value === k ? 'var(--accent)' : 'transparent'}`, marginBottom: -1,
        }}>
          {label}
          {badge != null && badge !== 0 && <span style={{ fontSize: 10, fontWeight: 700, padding: '0 6px', borderRadius: 999, background: value === k ? 'var(--accent-subtle)' : 'var(--bg-elevated)', color: value === k ? 'var(--accent)' : 'var(--text-secondary)', border: '1px solid var(--border-subtle)' }}>{badge}</span>}
        </button>
      ))}
    </div>
  )
}

/** Small uppercase field label + value. */
export function KV({ label, children, mono }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 3 }}>{label}</div>
      <div className={mono ? 'id-mono' : undefined} style={{ fontSize: 12.5, color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>{children ?? '—'}</div>
    </div>
  )
}
