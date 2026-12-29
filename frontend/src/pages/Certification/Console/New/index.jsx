// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Certification - new — the certification console (mock data, or live with the switch in the header).
 * One page per sidebar item under the "Certification - new" group:
 *   /certification/new/rollout     Partner rollout (replaces Phase C — assign, communicate, negotiate)
 *   /certification/new             Dashboard
 *   /certification/new/explorer    Explorer (banks, changes and the Cert page)
 *   /certification/new/messages    Messages
 *   /certification/new/test-cases  Test cases (read-only)
 *   /certification/new/activity    Activity
 * Status names are the platform's own (Assigned … In production).
 */
import { useEffect, useRef } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom'
import { LayoutDashboard, FolderTree, MessagesSquare, BookOpen, History, Send } from 'lucide-react'
import { RoleProvider, RoleSwitcher } from '../common/RoleSwitcher'
import JumpTo from '../common/JumpTo'
import { Pill } from '../common/ui'
import { announce } from '../common/useDialogFocus'
import { C, PV_SCOPE_CSS } from '../common/theme'
import { LIVE, LIVE_FORCED, toggleLive } from '../common/source'
import { getCert } from '../common/previewApi'
import { BASE, EXPLORE, p, parseExplore } from './paths'
import Dashboard from './Dashboard'
import Explorer from './Explorer'
import { MessagesPage, CataloguePage, ActivityPage } from './OtherPages'
import { RolloutIndex, RolloutChange } from './Rollout'
import Communicate from './Communicate'

const PAGES = [
  { path: '/rollout', title: 'Partner rollout', icon: Send, sub: 'From sending the kit to ready for certification' },
  { path: '/explorer', title: 'Explorer', icon: FolderTree, sub: 'Every bank and change. Open one bank × change to see its certification.' },
  { path: '/messages', title: 'Messages', icon: MessagesSquare, sub: 'One conversation per bank per change — chat and agent-to-agent (A2A) messages' },
  { path: '/test-cases', title: 'Test cases', icon: BookOpen, sub: 'The test-case library — read-only' },
  { path: '/activity', title: 'Activity', icon: History, sub: 'Everything that happened, newest first' },
]
const HOME = { title: 'Dashboard', icon: LayoutDashboard, sub: 'Where every certification is, and what needs you' }

function Shell({ children }) {
  // Every decision (AI check, exception, setup, re-run, sign-off, negotiation) is also an A2A task to
  // the bank, so it changes the Messages timeline: mark it stale on any success, mounted or not.
  const qc = useQueryClient()
  useEffect(() => qc.getMutationCache().subscribe((e) => {
    if (e.type === 'updated' && e.action?.type === 'success') qc.invalidateQueries({ queryKey: ['conv'] })
  }), [qc])
  const { pathname } = useLocation()
  const nav = useNavigate()
  const page = PAGES.find(pg => pathname.startsWith(BASE + pg.path)) || HOME
  const Icon = page.icon
  // On a cert page the header names what you are looking at, not just the section.
  const { cflowId } = parseExplore(pathname)
  const cert = useQuery({ queryKey: ['pv', 'cert', cflowId], queryFn: () => getCert(cflowId), enabled: !!cflowId })
  const c = cflowId ? cert.data : null
  const heading = c ? c.bank : page.title
  const sub = c ? `Certification on ${c.crTitle} · ${c.orgId}`
    : LIVE && page.path === '/test-cases' ? 'Sample test cases (built-in mock library — the live library is not wired yet) — read-only' : page.sub
  // Moving to another page (not a filter or tab change) puts focus on its heading, so a keyboard or screen-reader user starts at the top of the new page.
  const h1Ref = useRef(null)
  const shownTitle = useRef(page.title)
  useEffect(() => {
    if (shownTitle.current === page.title) return
    shownTitle.current = page.title
    h1Ref.current?.focus({ preventScroll: true })
    announce(page.title)
  }, [page.title])
  const openTarget = (kind, item) => {
    const url = kind === 'bank' ? `${EXPLORE}?bank=${encodeURIComponent(item.orgId)}`
      : kind === 'cr' ? `${EXPLORE}?cr=${item.id}`
      : kind === 'cert' ? `${EXPLORE}/${p.cert(item.cflowId)}`
      : kind === 'txn' ? `${EXPLORE}/${p.group(item.cflowId, item.pack, item.group)}?${new URLSearchParams({ round: item.round, case: item.caseName, leg: 'log' })}`
      : null
    if (!url) return
    // Already in Explorer: open beside the current tab instead of replacing it (ExplorerTabsProvider reads newTab).
    nav(url, pathname.startsWith(EXPLORE) ? { state: { newTab: true } } : undefined)
    requestAnimationFrame(() => h1Ref.current?.focus({ preventScroll: true }))
  }
  return (
    <div className="pv-scope" style={{ padding: 'var(--space-5) var(--space-6)', maxWidth: 1680, margin: '0 auto' }}>
      <style>{PV_SCOPE_CSS}</style>
      <div id="pv-live" aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' }} />
      <header style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
        <Icon size={20} style={{ color: 'var(--accent)' }} />
        <div style={{ minWidth: 0, flex: '1 1 auto' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1 ref={h1Ref} tabIndex={-1} style={{ margin: 0, fontSize: 20, fontWeight: 700, outline: 'none' }}>{heading}</h1>
            {LIVE ? <Pill color={C.green} title="Reading and writing the real backend">Live</Pill> : <Pill color={C.amber}>Mock data</Pill>}
            {!LIVE_FORCED && <button type="button" onClick={toggleLive}
              title={LIVE ? 'Go back to the built-in mock data' : 'Use the real backend: Partner rollout, Messages, Dashboard, Explorer and certifications with their attempts. Parts not connected yet say so.'}
              style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontSize: 12, color: 'var(--accent)', textDecoration: 'underline', textUnderlineOffset: 2 }}>
              {LIVE ? 'Use mock data' : 'Use live data'}
            </button>}
          </div>
          <div title={sub} style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 10, alignItems: 'center', flexShrink: 0 }}>
          <JumpTo onPick={openTarget} width={320} />
          {!LIVE && <RoleSwitcher />}
        </div>
      </header>
      {children}
    </div>
  )
}

export default function CertificationNew() {
  return (
    <RoleProvider>
      <Shell>
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="rollout" element={<RolloutIndex />} />
          <Route path="rollout/:crId" element={<RolloutChange />} />
          <Route path="rollout/:crId/communicate" element={<Communicate />} />
          <Route path="explorer/*" element={<Explorer />} />
          <Route path="messages" element={<MessagesPage />} />
          <Route path="test-cases" element={<CataloguePage />} />
          <Route path="test-cases/:name" element={<CataloguePage />} />
          <Route path="activity" element={<ActivityPage />} />
          <Route path="*" element={<Navigate to={BASE} replace />} />
        </Routes>
      </Shell>
    </RoleProvider>
  )
}
