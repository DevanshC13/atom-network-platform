// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Small display atoms with fixed vocabulary, so every page labels things identically. */
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Copy, Check } from 'lucide-react'
import { Pill } from './ui'
import { PLAIN_STATUS, FLAG_LABEL, triageLabel, WAIVER_LABEL, ATTENTION_KIND } from './glossary'
import { C } from './theme'

const AVATAR_HUES = [C.blue, C.purple, C.cyan, C.green, C.amber, C.emerald]

/** WhatsApp-style picture placeholder: the bank code (org id letters, e.g. ELM789 → ELM) in a circle. */
export function BankAvatar({ orgId = '', name = '', size = 36 }) {
  const full = (orgId.match(/^[A-Za-z]+/)?.[0] || name.slice(0, 3)).toUpperCase()
  const code = size < 26 ? full[0] : full
  const hue = AVATAR_HUES[[...full].reduce((a, ch) => a + ch.charCodeAt(0), 0) % AVATAR_HUES.length]
  return (
    <span aria-hidden title={name} className="pv-avatar" style={{ width: size, height: size, borderRadius: '50%', flexShrink: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      fontSize: Math.max(10, Math.round(size * 0.3)), fontWeight: 700, letterSpacing: '0.02em', color: hue,
      background: `color-mix(in srgb, ${hue} 16%, var(--bg-card))`, border: `1px solid color-mix(in srgb, ${hue} 35%, transparent)` }}>
      {code}
    </span>
  )
}

/** Plain-language status with the backend value in the tooltip. */
/** Dense-table status: a coloured dot + label (+ muted detail). The pill form is StatusPill. */
export function StatusDot({ color, children, sub, title, strong }) {
  return (
    <span title={title} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, whiteSpace: 'nowrap', color: strong ? color : 'var(--text-secondary)', fontWeight: strong ? 600 : 500 }}>
      <span aria-hidden style={{ width: 7, height: 7, borderRadius: '50%', background: color, flexShrink: 0 }} />
      {children}
      {sub && <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>· {sub}</span>}
    </span>
  )
}

export function StatusPill({ status }) {
  const s = PLAIN_STATUS[status] || { label: status, color: C.grey }
  return <Pill color={s.color} title={`Status: ${status}`}>{s.label}</Pill>
}

export function FlagPills({ flags = [], blockedReason }) {
  return flags.map(f => {
    const v = FLAG_LABEL[f]
    return v ? <Pill key={f} color={v.color} title={f === 'blocked' && blockedReason ? blockedReason : `Flag: ${v.tech}`}>{v.label}</Pill> : null
  })
}

export function TriagePill({ triage }) {
  if (!triage) return null
  const v = triageLabel(triage.verdict)
  const pending = triage.state === 'pending'
  return (
    <Pill color={pending ? C.amber : v.color} title={`AI check (triage, advisory): ${triage.verdict}${pending ? ' — not confirmed yet' : ` — ${triage.state} by ${triage.decidedBy}`}. It does not pass or excuse the case; only an approved exception does.`}>
      AI: {v.label}{pending ? ' · confirm?' : triage.state === 'overridden' ? ' · overridden' : ' · confirmed'}
    </Pill>
  )
}

/** One Txn-over-A2A hop's delivery: a fault reads as failed; signing is claimed only when recorded. */
export function HopState({ hop }) {
  if (hop.fault || hop.delivered === false) return <Pill color={C.red} title={hop.fault || 'Not delivered'}>failed{hop.fault ? ` · ${hop.fault}` : ''}</Pill>
  return <Pill color={C.green} title={hop.signed ? 'Signed and delivered' : 'Delivered'}>{hop.signed ? 'signed · delivered' : 'delivered'}</Pill>
}

export function WaiverPill({ waiver }) {
  if (!waiver) return null
  const v = WAIVER_LABEL[waiver.status]
  return <Pill color={v.color} title={`Accepted exception (waiver): ${waiver.status}`}>{v.label}</Pill>
}

export function AttentionPill({ kind, n }) {
  const v = ATTENTION_KIND[kind]
  return <Pill color={v.color} title={v.label}>{v.short}{n > 1 ? ` · ${n}` : ''}</Pill>
}

/** The cflow_id: long, opaque, but the one id engineering needs — show shortened with copy. */
export function TechRef({ value, label = 'Technical ref' }) {
  const [copied, setCopied] = useState(false)
  if (!value) return null
  const short = `${value.slice(0, 15)}…${value.slice(-6)}`
  return (
    <span title={`${value}\n(cflow_id — ties every message, run and transaction of this certification together)`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--text-muted)' }}>
      {label} <span className="id-mono" style={{ color: 'var(--text-secondary)' }}>{short}</span>
      <button aria-label="Copy technical ref" onClick={(e) => { e.stopPropagation(); navigator.clipboard?.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1200) }}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 24, height: 24, margin: -6, padding: 0, border: 'none', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}>
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
    </span>
  )
}

/** "Olive Bank · OLV101" — the bank half of a certification's identity. */
export function BankName({ name, orgId, strong = true }) {
  return (
    <span style={{ whiteSpace: 'nowrap' }}>
      <span style={{ fontWeight: strong ? 600 : 400, color: 'var(--text-primary)' }}>{name}</span>
      <span className="id-mono" style={{ color: 'var(--text-muted)', marginLeft: 6, fontSize: 11 }}>{orgId}</span>
    </span>
  )
}

/** Passed / exceptions / failed / not run, as one compact line + bar. */
export function CountsLine({ counts }) {
  if (!counts) return null
  const done = counts.passed + counts.waived
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12, whiteSpace: 'nowrap' }}>
      <span style={{ display: 'inline-flex', width: 90, height: 7, borderRadius: 4, overflow: 'hidden', background: 'var(--border)' }}>
        {counts.total > 0 && <>
          <span style={{ width: `${(counts.passed / counts.total) * 100}%`, background: C.green }} />
          <span style={{ width: `${(counts.waived / counts.total) * 100}%`, background: C.purple }} />
          <span style={{ width: `${(counts.failed / counts.total) * 100}%`, background: C.red }} />
        </>}
      </span>
      <span style={{ color: 'var(--text-secondary)' }}>{done} of {counts.total} cleared</span>
      {counts.failed > 0 && <span style={{ color: C.red, fontWeight: 600 }}><span style={{ color: 'var(--text-muted)', fontWeight: 400 }}>· </span>{counts.failed} failed</span>}
    </span>
  )
}
/** The one "go somewhere" link: text colour + arrow (a router Link with `to`, otherwise a button). */
export function ArrowLink({ to, onClick, children, style, as }) {
  const inner = <>{children}<ArrowRight size={12} aria-hidden /></>
  if (as === 'span') return <span className="pv-arrow" style={style}>{inner}</span>
  if (to) return <Link to={to} className="pv-arrow" style={style}>{inner}</Link>
  return <button type="button" onClick={onClick} className="pv-arrow" style={style}>{inner}</button>
}

