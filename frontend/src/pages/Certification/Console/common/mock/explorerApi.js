// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Explorer › By change: every change request — the ones already in certification (previewApi's
 * roll-up of their certifications) and the ones only in Partner rollout so far (rolloutApi).
 * Live build: one /api/cert-console/changes endpoint returning the same row.
 */
import { listCrs } from './previewApi'
import { listRollouts } from './rolloutApi'

const norm = (s) => String(s || '').toLowerCase()

const SORTS = {
  released: (a, b) => b.releasedAt.localeCompare(a.releasedAt),
  title: (a, b) => a.title.localeCompare(b.title),
  banks: (a, b) => b.banks - a.banks || a.title.localeCompare(b.title),
  attention: (a, b) => (b.blocked + b.needsAttention) - (a.blocked + a.needsAttention) || a.title.localeCompare(b.title),
  live: (a, b) => b.live / Math.max(1, b.banks) - a.live / Math.max(1, a.banks) || a.title.localeCompare(b.title),
}

/** @param f q, stage (rollout stage key), needs (has open items), sort, desc, page, pageSize */
export async function listChanges(f = {}) {
  const [crs, ros] = await Promise.all([listCrs({ pageSize: 100 }), listRollouts({ pageSize: 100 })])
  return combineChanges(crs.items, ros.items, f)
}

/** One row per change from its certification roll-up and its rollout row; shared with ../live/explorerLive.js. */
export function combineChanges(crItems, rolloutItems, { q = '', stage = '', needs = false, sort = 'released', desc = false, page = 1, pageSize = 25 } = {}) {
  const cert = new Map(crItems.map(c => [c.id, c]))
  const n = norm(q).trim()
  let rows = rolloutItems.map(r => {
    const c = cert.get(r.crId)
    return {
      id: r.crId, title: r.title, releasedAt: r.releasedAt,
      version: r.version, stage: r.stage, stageLabel: r.stageLabel, rolloutNeed: r.need,
      banks: c?.banks || 0,
      dist: c ? { prep: c.preparing, ready: c.ready, testing: c.testing, certified: c.certified, signed: c.signedOff, live: c.live, withdrawn: c.withdrawn } : null,
      blocked: c?.blocked || 0, failing: c?.failing || 0, needsAttention: c?.needsAttention || 0, live: c?.live || 0,
      lastActivityAt: c?.lastActivityAt || r.lastShipAt || null,
    }
  })
  if (n) rows = rows.filter(r => norm(r.title).includes(n))
  if (stage) rows = rows.filter(r => r.stage === stage)
  if (needs) rows = rows.filter(r => r.blocked || r.needsAttention || r.rolloutNeed)
  rows.sort(SORTS[sort] || SORTS.released)
  if (desc) rows.reverse()
  const p = Math.max(1, Number(page) || 1)
  return { items: rows.slice((p - 1) * pageSize, p * pageSize), total: rows.length, page: p, pageSize }
}

/** Every change's title, for the "On change" filter. */
export async function changeOptions(list = listChanges) {
  const r = await list({ sort: 'title', pageSize: 100 })
  return r.items.map(c => ({ id: c.id, title: c.title, banks: c.banks }))
}
