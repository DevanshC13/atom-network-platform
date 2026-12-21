// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Explorer — two stages, driven by the URL.
 *
 *   /explorer[?by=bank|cr&…]                   stage 1: the exhaustive list (ExplorerList)
 *   /explorer/cert/:cflowId?tab=&round=         stage 2: one bank × change (CertPane)
 *   /explorer/cert/:cflowId/pack/:subset[/group/:group]   …its test packs and groups
 *   …&case=RE_3&leg=log|triage|waiver|about    opens the case inspector on the right
 *
 * Old links: /explorer/bank/:orgId → ?bank=, /explorer/cr/:crId → ?cr=.
 */
import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Routes, Route, Navigate, Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import { getCert, listCases } from '../common/previewApi'
import { BankAvatar } from '../common/bits'
import { ROUNDS } from '../common/theme'
import { EXPLORE, p, useXp, useExploreLocation, isTyping } from './paths'
import ExplorerList from './ExplorerList'
import CertPane from './CertPane'
import { announce } from '../common/useDialogFocus'
import { ExplorerTabsProvider, ExplorerTabStrip } from './ExplorerTabs'

function OldBank() {
  const { orgId } = useParams()
  return <Navigate to={`${EXPLORE}?bank=${encodeURIComponent(orgId)}`} replace />
}
function OldCr() {
  const { crId } = useParams()
  return <Navigate to={`${EXPLORE}?cr=${crId}`} replace />
}

/** Stage 2: where you are (and the way back), the certification, and the case inspector. */
function CertStage() {
  const loc = useExploreLocation()
  const [sp] = useSearchParams()
  const xp = useXp()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [toast, setToast] = useState('')

  const cert = useQuery({ queryKey: ['pv', 'cert', loc.cflowId], queryFn: () => getCert(loc.cflowId), enabled: !!loc.cflowId })
  const c = cert.data
  const caseName = sp.get('case')
  // Only a round that exists; anything else in the URL (round=3, round=abc) falls back to the cert's own.
  const asked = Number(sp.get('round'))
  const round = ROUNDS.some(r => r.n === asked) ? asked : c?.round || 1

  useEffect(() => {
    const nextFailed = async () => {
      const res = await qc.fetchQuery({
        queryKey: ['pv', 'attention-n', loc.cflowId, round],
        queryFn: () => listCases(loc.cflowId, { round, status: 'attention', pageSize: 100 }),
        staleTime: 0,
      })
      const items = res.items
      if (!items.length) { setToast('Nothing in this round needs a decision.'); return }
      const at = items.findIndex(r => r.name === caseName)
      const next = items[(at + 1) % items.length]
      setToast(`Needs a decision: ${at + 2 > items.length ? 1 : at + 2} of ${res.total}`)
      nav(xp(p.group(loc.cflowId, next.pack, next.group), { round: sp.get('round'), status: sp.get('status'), q: sp.get('q'), case: next.name, leg: next.triage?.state === 'pending' ? 'triage' : 'waiver' }))
    }
    const h = (e) => {
      if (isTyping(e) || e.ctrlKey || e.metaKey || e.altKey) return
      if (e.key === 'n') nextFailed()
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [loc.cflowId, caseName, round, qc, nav, xp, sp])

  useEffect(() => {
    if (!toast) return
    announce(toast)
    const id = setTimeout(() => setToast(''), 2200)
    return () => clearTimeout(id)
  }, [toast])

  const pane = { border: '1px solid var(--pv-pane-border)', borderRadius: 10, background: 'var(--pv-pane)', minHeight: 0, overflow: 'hidden' }
  const crumb = { color: 'var(--text-secondary)', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 6 }
  const sep = <ChevronRight size={13} style={{ color: 'var(--text-muted)' }} />
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <nav aria-label="Breadcrumb" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, minHeight: 24 }}>
        <Link to={EXPLORE} style={crumb}>Explorer</Link>
        {c && <>
          {sep}<Link to={`${EXPLORE}?cr=${c.crId}`} style={crumb} title="Every bank on this change">{c.crTitle}</Link>
          {sep}<Link to={`${EXPLORE}?bank=${encodeURIComponent(c.orgId)}`} style={{ ...crumb, color: 'var(--text-primary)', fontWeight: 600 }} title="Every change this bank is on"><BankAvatar orgId={c.orgId} name={c.bank} size={20} />{c.bank}</Link>
        </>}
      </nav>
      <div style={{ display: 'flex', gap: 10, height: 'calc(100vh - 200px)', minHeight: 520, position: 'relative' }}>
        <main style={{ ...pane, flex: 1, minWidth: 0, overflowY: 'auto', padding: 18 }}>
          <CertPane cert={cert} loc={loc} round={round} />
        </main>
        {toast && (
          <div aria-hidden="true" style={{ position: 'absolute', bottom: 12, left: '50%', transform: 'translateX(-50%)', padding: '6px 14px', borderRadius: 999, fontSize: 12, background: 'var(--bg-elevated)', border: '1px solid var(--border)', boxShadow: '0 6px 20px rgba(0,0,0,0.25)' }}>{toast}</div>
        )}
      </div>
    </div>
  )
}

export default function Explorer() {
  return (
    <ExplorerTabsProvider>
      <div style={{ display: 'grid', gap: 12 }}>
        <ExplorerTabStrip />
    <Routes>
      <Route index element={<ExplorerList />} />
      <Route path="bank/:orgId" element={<OldBank />} />
      <Route path="cr/:crId" element={<OldCr />} />
      <Route path="cert/:cflowId/*" element={<CertStage />} />
      <Route path="*" element={<Navigate to={EXPLORE} replace />} />
    </Routes>
      </div>
    </ExplorerTabsProvider>
  )
}
