// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Stage 2's at-a-glance band: the status journey (the CR dashboard's circles-and-line
 * progress), then two cards — Tests (results and rounds) and Needs you
 * (what waits on people, then what happens next).
 * Each number appears once: progress lives in Test results, time-in-status under the
 * current circle, the blocked reason in Waiting on people.
 */
import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, AlertTriangle, ArrowRight, Bot, CheckCircle2, ChevronDown, ChevronRight, ChevronUp, X } from 'lucide-react'
import { resolveBlock, listGroups } from '../common/previewApi'
import { useRole } from '../common/role'
import { announce } from '../common/useDialogFocus'
import { Btn } from '../common/ui'
import { PLAIN_STATUS, ATTENTION_KIND } from '../common/glossary'
import { C, ROUNDS, fmtDate } from '../common/theme'
import ResolveBlockerDialog from '../common/ResolveBlockerDialog'

const JOURNEY = Object.keys(PLAIN_STATUS).filter(k => k !== 'withdrawn')
const DOT = 26
const day = (iso) => new Date(iso).toLocaleDateString('en-US', { day: '2-digit', month: 'short' })
const since = (iso) => {
  const h = Math.max(0, (Date.now() - new Date(iso).getTime()) / 3_600_000)
  return h < 1 ? 'under an hour' : h < 48 ? `${Math.round(h)}h` : `${Math.round(h / 24)} days`
}
const card = { border: '1px solid var(--border)', borderRadius: 10, background: 'var(--pv-card)', padding: '14px 16px', minWidth: 0 }
const cap = { fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)' }
const label = { fontSize: 11.5, marginTop: 6, lineHeight: 1.2 }
const sub = { fontSize: 10.5, marginTop: 2, lineHeight: 1.3, minHeight: 14 }
const link = { border: 'none', background: 'none', padding: '4px 2px', margin: '-4px -2px', color: 'var(--text-primary)', textDecoration: 'underline', textDecorationColor: 'color-mix(in srgb, currentColor 35%, transparent)', textUnderlineOffset: 2, fontSize: 'inherit', fontWeight: 600, cursor: 'pointer' }

/** The ten statuses as circles joined by a line; done = green check, current = filled + ring. */
export function StatusJourney({ c }) {
  const box = useRef(null)
  const [narrow, setNarrow] = useState(false)
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < 640))
    ro.observe(box.current)
    return () => ro.disconnect()
  }, [])
  const reached = new Map((c.history || []).map(h => [h.status, h]))
  const withdrawn = c.status === 'withdrawn'
  const cur = withdrawn ? Math.max(-1, ...JOURNEY.map((k, i) => (reached.has(k) ? i : -1))) : JOURNEY.indexOf(c.status)
  const blocked = !!c.blockedReason
  const [showSteps, setShowSteps] = useState(false)
  return (
    <div ref={box} style={{ ...card, padding: '16px 16px 10px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${JOURNEY.length}, minmax(0, 1fr))${withdrawn ? ' 92px' : ''}` }}>
        {JOURNEY.map((k, i) => {
          const meta = PLAIN_STATUS[k]
          const state = i < cur ? 'done' : i === cur ? (withdrawn ? 'stopped' : 'current') : 'todo'
          const h = reached.get(k)
          const color = state === 'done' ? C.green : state === 'current' ? (blocked ? C.rose : meta.color) : state === 'stopped' ? C.grey : 'var(--border)'
          const line = i > cur ? (withdrawn ? 'dashed' : 'todo') : i === cur && withdrawn ? 'stopped' : 'done'
          return (
            <div key={k} tabIndex={0} data-tip={narrow && state !== 'current' ? `${meta.label}${h ? ` · ${day(h.at)}` : ''}` : h ? `${day(h.at)} · ${h.actor}` : undefined} aria-label={`${meta.label}: ${state === 'current' ? (blocked ? 'current, blocked' : 'current') : h ? `reached ${day(h.at)} by ${h.actor}` : state === 'stopped' ? 'stopped' : 'not reached'}`} title={h ? `${meta.label} · ${day(h.at)} · ${h.actor}` : meta.label} style={{ position: 'relative', textAlign: 'center', minWidth: 0, borderRadius: 6 }}>
              {i > 0 && <span aria-hidden style={{
                position: 'absolute', top: DOT / 2 - 1, right: `calc(50% + ${DOT / 2 + 3}px)`, left: `calc(-50% + ${DOT / 2 + 3}px)`, height: 0,
                borderTop: `2px ${line === 'dashed' ? 'dashed' : 'solid'} ${line === 'done' ? C.green : line === 'stopped' ? C.grey : 'var(--border)'}`,
              }} />}
              <span style={{
                position: 'relative', display: 'flex', margin: '0 auto', alignItems: 'center', justifyContent: 'center', width: DOT, height: DOT, borderRadius: '50%', color: '#fff', boxSizing: 'border-box',
                background: state === 'todo' ? 'var(--bg-card)' : color, border: `2px solid ${color}`,
                boxShadow: state === 'current' ? `0 0 0 5px color-mix(in srgb, ${color} 22%, transparent)` : 'none',
              }}>
                {state === 'done' && <Check size={14} strokeWidth={3} />}
                {state === 'current' && (blocked ? <AlertTriangle size={13} strokeWidth={2.5} /> : <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#fff' }} />)}
                {state === 'stopped' && <span style={{ width: 8, height: 2, background: '#fff' }} />}
              </span>
              <div style={{ ...label, fontWeight: state === 'current' ? 700 : 500, color: state === 'todo' ? 'var(--text-muted)' : 'var(--text-primary)', ...(narrow && state !== 'current' ? { visibility: 'hidden', height: 0, marginTop: 0 } : null), ...(narrow && state === 'current' ? { whiteSpace: 'nowrap' } : null) }}>
                {meta.label}<span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}> — {state}</span>
              </div>
              <div style={{ ...sub, color: state === 'current' && blocked ? C.rose : 'var(--text-muted)', fontWeight: state === 'current' ? 600 : 400, ...(narrow && state !== 'current' ? { visibility: 'hidden' } : null), ...(narrow && state === 'current' ? { whiteSpace: 'nowrap' } : null) }}>
                {state === 'current' ? (blocked ? 'Blocked' : `for ${since(c.stateSince)}`) : h ? day(h.at) : ''}
              </div>
            </div>
          )
        })}
        {withdrawn && (
          <div style={{ position: 'relative', textAlign: 'center' }}>
            <span aria-hidden style={{ position: 'absolute', top: DOT / 2 - 1, left: -8, width: `calc(50% - ${DOT / 2 - 5}px)`, borderTop: `2px dashed ${C.grey}` }} />
            <span style={{ display: 'flex', margin: '0 auto', alignItems: 'center', justifyContent: 'center', width: DOT, height: DOT, borderRadius: '50%', background: C.grey, color: '#fff' }}><X size={14} strokeWidth={3} /></span>
            <div style={{ ...label, fontWeight: 700, color: 'var(--text-primary)' }}>Withdrawn</div>
            <div style={{ ...sub, color: 'var(--text-muted)' }}>{day(c.stateSince)}</div>
          </div>
        )}
      </div>
      {showSteps && <AutomationTrack c={c} at={AUTOMATED.includes(c.status) ? (cur + 0.5) / JOURNEY.length : null} />}
      <AutomationLine c={c} open={showSteps} onToggle={() => setShowSteps(v => !v)} />
    </div>
  )
}

// The automated A2A chain runs inside these journey stages; the track points at the one the cert is in.
const AUTOMATED = ['ready_for_certification', 'certifying']
const stepState = (c, s) => (s.state === 'current' && c.blockedReason ? 'paused' : s.state)
const STEP_COLOR = { done: C.green, current: C.blue, paused: C.rose, stopped: C.grey, todo: 'var(--border)' }

/** One line under the journey: where Atom's automation is, and the toggle for the step-by-step track. */
function AutomationLine({ c, open, onToggle }) {
  const steps = c.flow || []
  const i = steps.findIndex(s => s.state === 'current' || s.state === 'stopped')
  const done = steps.filter(s => s.state === 'done').length
  const now = steps[i]
  const paused = now && c.blockedReason
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, paddingTop: 8, borderTop: '1px solid var(--border-subtle)', fontSize: 12, color: 'var(--text-secondary)' }}>
      <Bot size={14} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
      <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {!now && !done ? 'Automation hasn’t started yet — it begins when the partner declares ready.'
          : !now ? <>Automation finished · all {steps.length} steps done</>
          : <>Automation {paused ? <b style={{ color: C.rose }}>paused before</b> : now.state === 'stopped' ? 'stopped before' : 'next step:'} <b style={{ color: 'var(--text-primary)' }}>{now.label}</b> · step {i + 1} of {steps.length}</>}
      </span>
      <button type="button" className="pv-link" onClick={onToggle} aria-expanded={open}
        style={{ marginLeft: 'auto', flexShrink: 0, display: 'inline-flex', alignItems: 'center', gap: 4, border: 'none', background: 'none', padding: 0, fontSize: 12, cursor: 'pointer' }}>
        {open ? 'Hide steps' : 'Show steps'}{open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
      </button>
    </div>
  )
}

/** The automated steps as a segmented track — bars, not circles, so it reads as detail of one stage rather than a second journey. */
function AutomationTrack({ c, at }) {
  const steps = c.flow || []
  return (
    <div style={{ position: 'relative', marginTop: 14, padding: '12px 14px 10px', borderRadius: 8, background: 'var(--pv-pane)', border: '1px solid var(--border-subtle)' }}>
      {at != null && <span aria-hidden style={{ position: 'absolute', top: -6, left: `calc(${at * 100}% - 6px)`, width: 10, height: 10, transform: 'rotate(45deg)', background: 'var(--pv-pane)', borderLeft: '1px solid var(--border-subtle)', borderTop: '1px solid var(--border-subtle)' }} />}
      <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 10 }}>
        Automated steps{at != null && <span style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}> · inside {PLAIN_STATUS[c.status].label}</span>}
      </div>
      <ol aria-label="Automated steps" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))`, gap: 4 }}>
        {steps.map((s, i) => {
          const st = stepState(c, s)
          const live = st === 'current' || st === 'paused'
          return (
            <li key={s.key} title={`${s.label} · ${s.tech}`} style={{ minWidth: 0 }}>
              <div aria-hidden style={{ height: 6, borderRadius: 3, background: STEP_COLOR[st], ...(st === 'current' ? { backgroundImage: 'linear-gradient(90deg, transparent 0 50%, rgba(255,255,255,0.35) 50%)', backgroundSize: '12px 6px' } : null) }} />
              <div style={{ display: 'flex', gap: 4, marginTop: 6, fontSize: 11.5, lineHeight: 1.25, fontWeight: live ? 700 : 500, color: st === 'todo' ? 'var(--text-muted)' : 'var(--text-primary)' }}>
                <span style={{ color: 'var(--text-muted)', fontWeight: 500, fontVariantNumeric: 'tabular-nums' }}>{i + 1}</span>
                <span style={{ minWidth: 0 }}>{s.label}<span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}> — {st === 'paused' ? 'paused, blocked' : st}</span></span>
              </div>
              <div style={{ fontSize: 10.5, lineHeight: 1.3, marginTop: 2, paddingLeft: 11, color: st === 'paused' ? C.rose : 'var(--text-muted)', fontWeight: live ? 600 : 400 }}>
                {st === 'paused' ? 'Paused · blocked' : st === 'current' ? 'In progress' : st === 'stopped' ? 'Stopped' : s.at ? <>{fmtDate(s.at)}<br />{s.actor}</> : ''}
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** The test groups failing most in this round — each opens that group's failed cases. */
function FailHotspots({ c, round, onGroup }) {
  const { data } = useQuery({ queryKey: ['pv', 'groups', c.cflowId, undefined, round], queryFn: () => listGroups(c.cflowId, { round }) })
  if (!data) return null
  const failing = data.filter(g => g.failed)
  const top = [...failing].sort((a, b) => b.failed - a.failed || b.aiOpen - a.aiOpen).slice(0, 4)
  return (
    <div style={{ marginTop: 14, paddingTop: 10, borderTop: '1px solid var(--border-subtle)' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 6 }}>
        <span style={cap}>Where it fails</span>
        <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{failing.length ? `${failing.length} of ${data.length} test groups have failures` : `all ${data.length} test groups clear`}</span>
      </div>
      {!top.length ? <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>No failures in this round.</div> : (
        <div style={{ display: 'grid', gap: 2 }}>
          {top.map(g => (
            <button key={`${g.pack}/${g.group}`} type="button" className="pv-round" onClick={() => onGroup?.(g)} title={`Open the failed cases in ${g.group}`}
              style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(80px, 160px) 150px', alignItems: 'center', gap: 12, padding: '4px 6px', margin: '0 -6px', border: 'none', borderRadius: 6, background: 'transparent', cursor: 'pointer', textAlign: 'left', color: 'var(--text-primary)' }}>
              <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}><b style={{ fontWeight: 600 }}>{g.group}</b> <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{g.pack}</span></span>
              <SegBar counts={g} height={6} />
              <span style={{ fontSize: 11.5, textAlign: 'right', whiteSpace: 'nowrap' }}><b style={{ color: C.red }}>{g.failed} failed</b>{g.aiOpen > 0 && <span style={{ color: 'var(--text-muted)' }}> · {g.aiOpen} AI {g.aiOpen === 1 ? 'check' : 'checks'}</span>}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const executed = (k) => k.passed + k.waived + k.failed
const started = (k) => executed(k) + (k.running || 0) > 0
const partsOf = (k) => [
  { key: 'passed', label: 'Passed', n: k.passed, color: C.green },
  { key: 'waived', label: 'Accepted exception', n: k.waived, color: C.purple },
  { key: 'failed', label: 'Failed', n: k.failed, color: C.red },
  { key: 'unreported', label: 'Not reported by the partner', n: k.unreported || 0, color: C.amber },
  { key: 'pending', label: 'Not run yet', n: Math.max(0, k.total - executed(k) - (k.unreported || 0)), color: 'var(--border)' },
]

/** One whole split into its outcomes, no text on the bar — hover a part for its count. */
export function SegBar({ counts, height = 8 }) {
  const parts = partsOf(counts).filter(p => p.n > 0)
  const r = height >= 12 ? 4 : 99
  if (!counts.total) return <div style={{ height, borderRadius: r, background: 'var(--border)' }} />
  return (
    <div role="img" aria-label={parts.map(p => `${p.label} ${p.n}`).join(', ')} style={{ display: 'flex', gap: 2, height }}>
      {parts.map(p => (
        <div key={p.key} title={`${p.label}: ${p.n} (${Math.round((p.n / counts.total) * 100)}%)`} style={{ flex: `${p.n} 0 0`, minWidth: 3, background: p.color, borderRadius: r }} />
      ))}
    </div>
  )
}

/** Tests: the round's hero figure + bar, and the round switcher. */
export function TestsCard({ c, round: asked, onRound, onGroup }) {
  // A round the cert does not have (a stale or hand-edited link) shows the current one.
  const round = c.rounds[asked] && ROUNDS[asked - 1] ? asked : c.round
  const k = c.rounds[round]
  const anyRan = ROUNDS.some(r => started(c.rounds[r.n]))
  const ran = started(k)
  const cleared = k.passed + k.waived
  const pct = k.total ? Math.round((cleared / k.total) * 100) : 0
  return (
    <div style={{ ...card, flex: '1.7 1 560px', display: 'flex', flexDirection: 'column' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', margin: '-14px -16px 12px', padding: '8px 16px', borderRadius: '10px 10px 0 0', background: 'var(--pv-band)', borderBottom: '1px solid var(--border-subtle)' }}>
        <span style={cap}>Tests · {ROUNDS[round - 1].short}</span>
        {anyRan && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{round === 2 ? 'cert switch ⇄ bank switch (live)' : 'cert switch ⇄ bank simulator'}</span>}
      </div>
      {!anyRan ? (
        <>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginBottom: 8 }}><b style={{ color: 'var(--text-primary)' }}>{k.total.toLocaleString('en-US')}</b> cases · not started</div>
          <div style={{ height: 6, borderRadius: 99, background: 'var(--border)' }} />
        </>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '12px 28px', alignItems: 'start' }}>
            {ran ? (
              <div>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 10 }}>
                  <span style={{ fontSize: 34, fontWeight: 700, lineHeight: 1, color: 'var(--text-primary)' }}>{pct}%</span>
                  <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>cleared · {cleared.toLocaleString('en-US')} of {k.total.toLocaleString('en-US')} cases{k.running > 0 ? ` · ${k.running.toLocaleString('en-US')} running` : ''}</span>
                </div>
                <SegBar counts={k} height={12} />
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '4px 14px', marginTop: 8, fontSize: 11.5, color: 'var(--text-secondary)' }}>
                  {partsOf(k).filter(pt => pt.key !== 'unreported' || pt.n > 0).map(pt => (
                    <span key={pt.key} style={{ display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap' }}>
                      <span style={{ width: 9, height: 9, borderRadius: 2, background: pt.color, flexShrink: 0 }} />{pt.label} <b style={{ color: 'var(--text-primary)' }}>{pt.n.toLocaleString('en-US')}</b>
                    </span>
                  ))}
                </div>
              </div>
            ) : <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{ROUNDS[round - 1].label} hasn’t started yet.</div>}
            <div style={{ display: 'grid', gap: 4 }}>
              <span style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>Rounds</span>
              {ROUNDS.map(r => {
                const rk = c.rounds[r.n]
                const on = r.n === round
                return (
                  <button key={r.n} onClick={() => onRound(r.n)} aria-pressed={on} title={`Show ${r.label}`} className="pv-round"
                    style={{ display: 'grid', gridTemplateColumns: '84px 1fr 74px', alignItems: 'center', gap: 10, padding: '4px 6px', margin: '0 -6px', border: 'none', borderRadius: 6, cursor: 'pointer', background: on ? 'var(--bg-elevated)' : 'transparent', boxShadow: on ? 'inset 2px 0 0 var(--accent)' : 'none', textAlign: 'left', color: 'inherit', font: 'inherit' }}>
                    <span style={{ fontSize: 11.5, fontWeight: on ? 700 : 500, color: on ? 'var(--text-primary)' : 'var(--text-secondary)' }}>{r.short}</span>
                    <SegBar counts={rk} height={6} />
                    <span style={{ fontSize: 11.5, textAlign: 'right', color: 'var(--text-muted)' }}>{executed(rk) ? `${rk.passed + rk.waived}/${rk.total}` : rk.running ? `${rk.running} running` : 'not started'}</span>
                  </button>
                )
              })}
              <style>{'.pv-round:hover{background:var(--bg-elevated)!important}'}</style>
            </div>
          </div>
          {ran && <FailHotspots c={c} round={round} onGroup={onGroup} />}
        </>
      )}
    </div>
  )
}

const ATTN_TARGET = { config_approval: 'setup', failure_check: 'results', waiver_po: 'results', waiver_risk: 'results', bank_reply: 'messages', signoff_ready: 'reports', stalled: 'activity' }

/** Needs you: blocked reason and what waits on people (each opens where it is acted on), then what happens next. */
export function NeedsCard({ c, onAct, setup, onSetup }) {
  const withdrawn = c.status === 'withdrawn'
  const items = withdrawn ? [] : c.attention.filter(a => a.kind !== 'blocked')
  const qc = useQueryClient()
  const { canOperate, who } = useRole()
  const [resolving, setResolving] = useState(false)
  const setupWord = setup && setup.status !== 'pending' && ({ approved: `approved by ${setup.decidedBy}`, rejected: `sent back by ${setup.decidedBy}`, invalid: 'has problems', checking: 'being checked' }[setup.status] || setup.status)
  return (
    <div style={{ ...card, flex: '1 1 320px', display: 'flex', flexDirection: 'column' }}>
      <div style={{ ...cap, margin: '-14px -16px 12px', padding: '8px 16px', borderRadius: '10px 10px 0 0', background: 'var(--pv-band)', borderBottom: '1px solid var(--border-subtle)' }}>Needs you</div>
      {c.blockedReason && (
        <div style={{ display: 'flex', gap: 8, padding: '8px 10px', borderRadius: 8, border: `1px solid ${C.rose}`, background: `color-mix(in srgb, ${C.rose} 9%, transparent)`, fontSize: 12, marginBottom: items.length ? 8 : 0 }}>
          <AlertTriangle size={14} style={{ color: C.rose, flexShrink: 0, marginTop: 1 }} />
          <span style={{ flex: 1 }}><b>Blocked</b> · {c.blockedReason}
            <span style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <Btn size="sm" onClick={() => onAct('messages', { channel: 'blocker' })}>Open conversation</Btn>
              {canOperate && <Btn size="sm" onClick={() => setResolving(true)}>Mark resolved</Btn>}
            </span>
          </span>
          {resolving && <ResolveBlockerDialog bank={c.bank} blocker={c.blockedReason} rerunNote
            onResolve={(reason) => resolveBlock(c.cflowId, who, reason)}
            onDone={() => { setResolving(false); qc.invalidateQueries({ queryKey: ['pv'] }); announce('Blocker marked resolved') }}
            onClose={() => setResolving(false)} />}
        </div>
      )}
      {!items.length ? (
        !c.blockedReason && <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12.5, color: 'var(--text-secondary)' }}><CheckCircle2 size={18} style={{ color: withdrawn ? 'var(--text-muted)' : C.green }} />{withdrawn ? 'Withdrawn from this change — nothing to decide.' : 'Nothing is waiting on a person.'}</div>
      ) : (
        <div style={{ display: 'grid', gap: 6 }}>
          {items.map(a => {
            const v = ATTENTION_KIND[a.kind]
            const target = ATTN_TARGET[a.kind]
            return (
              <button key={a.kind} onClick={target ? () => onAct(target) : undefined} disabled={!target} className="pv-wait"
                style={{ display: 'grid', gridTemplateColumns: '30px 1fr 14px', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 8, border: '1px solid var(--border)', borderLeft: `3px solid ${v.color}`, background: 'var(--bg-base)', cursor: target ? 'pointer' : 'default', color: 'inherit', font: 'inherit', textAlign: 'left' }}>
                <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-primary)' }}>{a.n}</span>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{v.label}</span>
                {target && <ChevronRight size={14} style={{ color: 'var(--text-muted)' }} />}
              </button>
            )
          })}
          <style>{'.pv-wait:hover:not(:disabled){border-color:var(--accent)!important}'}</style>
        </div>
      )}
      <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--border-subtle)' }}>
        <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 6 }}>Next</div>
        <div style={{ display: 'flex', gap: 8, fontSize: 13, lineHeight: 1.4, color: 'var(--text-primary)' }}>
          <ArrowRight size={16} style={{ color: 'var(--accent)', flexShrink: 0, marginTop: 1 }} />{c.nextStep}
        </div>
        <div style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap', marginTop: 10, fontSize: 11.5, color: 'var(--text-muted)' }}>
          <span>Assigned <b style={{ color: 'var(--text-primary)' }}>{since(c.assignedAt)}</b> ago</span>
          <span>{c.attempt ? <>Attempt <b style={{ color: 'var(--text-primary)' }}>{c.attempt}</b></> : 'No attempt yet'}</span>
        </div>
        {setupWord && (
          <div style={{ marginTop: 6, fontSize: 11.5, color: 'var(--text-muted)' }}>
            Bank setup {setupWord} · <button onClick={onSetup} style={link}>View</button>
          </div>
        )}
      </div>
    </div>
  )
}
