// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { CheckCircle, XCircle, Loader, ShieldOff, Circle } from 'lucide-react'

// Preview-wide constants (kept out of ui.jsx so that file only exports components — fast refresh).

export const C = {
  green: '#3fb950', red: '#e06c6c', amber: '#d29922', blue: '#58a6ff',
  grey: '#8b949e', purple: '#bc8cff', cyan: '#7ed3e0', rose: '#ff7f9b', emerald: '#2ea676',
}

/** Scoped to the "Certification - new" pages (Shell root + their portals) so the rest of the app keeps its tokens. */
export const PV_SCOPE_CSS = `
/* A visible focus ring for everything focusable in the preview (several controls reset their outline). */
.pv-scope :is(a,button,input,select,textarea,summary,[tabindex]:not([tabindex="-1"])):focus-visible{outline:2px solid var(--accent)!important;outline-offset:2px}
/* Checkboxes and radios in the accent, not the browser blue. */
.pv-scope input:is([type=checkbox],[type=radio]){accent-color:var(--accent)}
/* Text links stay in the text colour, so the accent is left for primary actions. */
.pv-scope .pv-link{color:var(--text-primary);text-decoration:underline;text-decoration-color:color-mix(in srgb,currentColor 35%,transparent);text-underline-offset:2px}
.pv-scope .pv-link:hover:not(:disabled){text-decoration-color:currentColor}
.pv-scope tr[tabindex]:focus-visible{outline-offset:-2px}
/* Keyboard-driven tables (tbody holds focus, arrows move the active row): show focus and mark the active row. */
.pv-scope tbody[tabindex]:focus-visible{outline:2px solid var(--accent)!important;outline-offset:-2px}
.pv-scope tbody[tabindex]:focus-visible > tr[style*="sidebar-hover"]{box-shadow:inset 3px 0 0 var(--accent)}
.pv-scope tbody > tr{scroll-margin-top:40px}
/* Two row heights: 40px for plain rows, 52px for rows that carry a bank avatar. */
.pv-scope tbody > tr > td:not([colspan]){height:40px}
.pv-scope tbody > tr:has(.pv-avatar) > td:not([colspan]){height:52px}
/* One look for "go somewhere" links: text colour, arrow, underline on hover. */
.pv-scope .pv-arrow{display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:var(--text-primary);text-decoration:none;background:none;border:none;padding:0;cursor:pointer;white-space:nowrap}
.pv-scope .pv-arrow:hover{text-decoration:underline;text-underline-offset:2px}
/* Text fields show focus on their own border (a soft neutral glow), not as a second orange box around them. */
.pv-scope :is(input:not([type=checkbox]):not([type=radio]),textarea,select):focus-visible{outline:none!important;border-color:var(--text-muted)!important;box-shadow:0 0 0 3px rgba(128,128,128,0.18)}
.pv-scope .pv-bare:focus-visible{outline:none!important;border-color:transparent!important;box-shadow:none!important}
.pv-scope .pv-field:focus-within{border-color:var(--text-muted)!important;box-shadow:0 0 0 3px rgba(128,128,128,0.18)}
.pv-scope .pv-field.pv-hot{border-color:var(--accent)!important;box-shadow:0 0 0 3px var(--accent-subtle)}
/* Surfaces: two levels. Panes are plain (page colour + border); cards inside step up one tint; section heads sit on a band. */
.pv-scope{--pv-pane:#ffffff;--pv-pane-border:#e5e5e3;--pv-card:#f7f7f5;--pv-band:#f2f2ef;--pv-thead:#f7f7f5;--pv-row-hover:#efefec;--pv-stripe:#fbfbfa;--pv-blocked-band:color-mix(in srgb,#ff7f9b 8%,var(--pv-pane))}
[data-theme="dark"] .pv-scope{--pv-pane:#1a1a1a;--pv-pane-border:#333333;--pv-card:#232323;--pv-band:#262626;--pv-thead:#222222;--pv-row-hover:#2b2b2b;--pv-stripe:#1d1d1d;--pv-blocked-band:color-mix(in srgb,#ff7f9b 10%,var(--pv-pane))}
/* The shared DataTable (components/cert) is restyled here rather than edited, so other pages keep their look. */
.pv-scope div:has(> div > table > thead[style*="sticky"]){background:var(--pv-pane)!important}
.pv-scope thead[style*="sticky"]{background:var(--pv-thead)!important}
.pv-scope tbody[tabindex] > tr[style*="var(--bg-elevated)"]{background:var(--pv-stripe)!important}
.pv-scope tbody[tabindex] > tr[style*="sidebar-hover"]{background:var(--pv-row-hover)!important}
.pv-scope .pv-convrow:not([aria-current]):hover{background:var(--pv-row-hover)!important}
/* Keyboard-visible tooltip for elements that carry data-tip */
.pv-scope [data-tip]:focus-visible::after{content:attr(data-tip);position:absolute;top:calc(100% + 4px);left:50%;transform:translateX(-50%);z-index:30;white-space:nowrap;padding:3px 8px;border-radius:6px;font-size:11px;font-weight:500;background:var(--text-primary);color:var(--bg-base);pointer-events:none}
/* ⋯ menu items: one highlight for mouse and keyboard */
.pv-scope .pv-menuitem:hover,.pv-scope .pv-menuitem:focus{background:var(--accent-subtle)!important;outline:none}
@media (prefers-reduced-motion: reduce){.pv-scope *,.pv-scope *::before,.pv-scope *::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition-duration:.01ms!important}}
`

/** The one segmented-control look (raised neutral) — the accent stays reserved for primary actions. */
export const SEG_TRACK = { display: 'inline-flex', gap: 2, padding: 3, borderRadius: 8, background: 'var(--bg-elevated)', border: '1px solid var(--border)' }
export const segBtn = (on) => ({ padding: '5px 12px', fontSize: 12, fontWeight: 600, cursor: 'pointer', border: 'none', borderRadius: 6, whiteSpace: 'nowrap', background: on ? 'var(--pv-seg-on, var(--bg-card))' : 'transparent', color: on ? 'var(--text-primary)' : 'var(--text-secondary)', boxShadow: on ? '0 1px 2px rgba(0,0,0,0.14)' : 'none' })

/** Keyboard twin of onClick for rows and other non-button click targets (Enter or Space). */
export const onActivate = (fn) => (e) => { if (e.target !== e.currentTarget) return; if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn() } }

export const ROUNDS = [
  { n: 1, label: 'Round 1 · Offline', short: 'R1 Offline', sub: 'Cert switch ⇄ bank simulator' },
  { n: 2, label: 'Round 2 · Online', short: 'R2 Online', sub: "Cert switch ⇄ the bank's real switch" },
]

/** Per-case outcome (cert_case_outcomes.status, plus "running" while a case is in flight). */
export const CASE_STATUS = {
  passed:  { label: 'Passed',  color: C.green,  icon: CheckCircle },
  failed:  { label: 'Failed',  color: C.red,    icon: XCircle },
  waived:  { label: 'Accepted exception', color: C.purple, icon: ShieldOff },
  pending: { label: 'Not run yet', color: C.grey, icon: Circle },
  unreported: { label: 'Not reported', color: C.amber, icon: Circle },
  running: { label: 'Running', color: C.blue,   icon: Loader },
}

/** Bytes / latency of an A2A hop; unknown reads as "—", not 0. */
export const fmtKb = (b) => (b == null ? '—' : `${(b / 1024).toFixed(1)} KB`)
export const fmtMs = (ms) => (ms == null ? '—' : `${ms} ms`)
export const fmtDate = (iso) => iso ? new Date(iso).toLocaleString('en-US', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
export const fmtDay = (iso) => iso ? new Date(iso).toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' }) : '—'

export function ago(iso) {
  if (!iso) return '—'
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)}m ago`
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`
  return `${Math.floor(s / 86400)}d ago`
}

export const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0)
