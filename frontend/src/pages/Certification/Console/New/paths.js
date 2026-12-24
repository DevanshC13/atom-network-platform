// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Certification - new — URL helpers and small hooks (kept in .js so the .jsx files export only components). */
import { useCallback } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { getCr, listCerts } from '../common/previewApi'
import { C } from '../common/theme'

/** Labels for a CR / bank picked by id (the URL only carries ids). */
export function useEntityLabels(cr, bank) {
  const crQ = useQuery({ queryKey: ['pv', 'cr', cr], queryFn: () => getCr(cr), enabled: !!cr, staleTime: 60_000 })
  const bankQ = useQuery({ queryKey: ['pv', 'bank-label', bank], queryFn: () => listCerts({ bank, pageSize: 1 }), enabled: !!bank, staleTime: 60_000 })
  const b = bankQ.data?.items?.[0]
  return { crLabel: crQ.data?.title || '', bankLabel: b ? `${b.bank} · ${b.orgId}` : '' }
}

export const AGING = [
  { label: 'Under 1 day', color: C.green },
  { label: '1–3 days', color: C.cyan },
  { label: '3–7 days', color: C.amber },
  { label: 'Over 7 days', color: C.red },
]

export const BASE = '/certification/new'
export const EXPLORE = `${BASE}/explorer`
export const TEST_CASES = `${BASE}/test-cases`
export const ROLLOUT = `${BASE}/rollout`
export const rolloutPath = (crId) => `${ROLLOUT}/${crId}`
export const communicatePath = (crId, version) => `${ROLLOUT}/${crId}/communicate${version ? `?v=${version}` : ''}`
/** Communicate straight at step 2 (Who), the current kit version: adding partners after the first send. */
export const addPartnersPath = (crId) => `${ROLLOUT}/${crId}/communicate?add=1`
export const negotiationPath = (crId) => `${ROLLOUT}/${crId}?tab=negotiation`
/** Where a rollout's "waiting on you" is acted on: blockers, requests and questions in the change's conversations; the rest on the change. */
export const needPath = (r) => (['blocked', 'decide', 'questions'].includes(r.need?.kind) ? `${BASE}/messages?mcr=${r.crId}&mw=1` : rolloutPath(r.crId))
export const messagesPath = (crId, bankId) => `${BASE}/messages?c=${crId}:${bankId}`

/**
 * Buckets for "Explorer › By change" (PLAIN_STATUS.stage → label + crRollup key).
 * Labels use the platform's status names; only "Bank preparing" groups several
 * (Assigned · Received · Accepted · Applied · Tested).
 */
export const STAGES = [
  { key: 'testing', label: 'Certifying', roll: 'testing' },
  { key: 'ready', label: 'Ready for cert', roll: 'ready' },
  { key: 'prep', label: 'Bank preparing', roll: 'preparing', hint: 'Assigned · Received · Accepted · Applied · Tested' },
  { key: 'certified', label: 'Certified', roll: 'certified' },
  { key: 'signed', label: 'Ready for prod', roll: 'signedOff' },
  { key: 'live', label: 'In production', roll: 'live' },
  { key: 'withdrawn', label: 'Withdrawn', roll: 'withdrawn' },
]

/** Certification tabs — same facets as the CR dashboard's conversation page, plus reports, activity and A2A traffic. */
export const CERT_TABS = [
  ['messages', 'Messages'],
  ['txn', 'Transaction log'],
  ['results', 'Test results'],
  ['reports', 'Reports & sign-off'],
  ['activity', 'Activity'],
  ['a2a', 'A2A traffic'],
]
/** Explorer path segments, relative to /explore. */
export const p = {
  bank: (orgId) => `bank/${encodeURIComponent(orgId)}`,
  cr: (crId) => `cr/${crId}`,
  cert: (cflowId) => `cert/${cflowId}`,
  pack: (cflowId, subset) => `cert/${cflowId}/pack/${encodeURIComponent(subset)}`,
  group: (cflowId, subset, group) => `cert/${cflowId}/pack/${encodeURIComponent(subset)}/group/${encodeURIComponent(group)}`,
}

/** Which explorer node the URL points at. */
export function parseExplore(pathname) {
  const rest = pathname.startsWith(EXPLORE) ? pathname.slice(EXPLORE.length).split('/').filter(Boolean).map(decodeURIComponent) : []
  const out = {}
  if (rest[0] === 'bank') out.orgId = rest[1]
  if (rest[0] === 'cr') out.crId = rest[1]
  if (rest[0] === 'cert') {
    out.cflowId = rest[1]
    if (rest[2] === 'pack') out.subset = rest[3]
    if (rest[4] === 'group') out.group = rest[5]
  }
  return out
}

/**
 * Link builder for the explorer. Keeps the navigator's own params (by, all)
 * so the left pane does not reset when the middle pane changes.
 */
export function useXp() {
  const [sp] = useSearchParams()
  const by = sp.get('by')
  const all = sp.get('all')
  return useCallback((path = '', extra = {}) => {
    const n = new URLSearchParams()
    if (by) n.set('by', by)
    if (all) n.set('all', all)
    Object.entries(extra).forEach(([k, v]) => { if (v != null && v !== '') n.set(k, String(v)) })
    const qs = n.toString()
    return `${EXPLORE}${path ? `/${path}` : ''}${qs ? `?${qs}` : ''}`
  }, [by, all])
}

export function useExploreLocation() {
  const { pathname } = useLocation()
  return parseExplore(pathname)
}

/** True when a key event comes from a text field (shortcuts must not fire). */
export const isTyping = (e) => /input|textarea|select/i.test(e.target?.tagName || '') || e.target?.isContentEditable
