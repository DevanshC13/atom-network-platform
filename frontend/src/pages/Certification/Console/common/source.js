// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Mock or live data. The UI imports previewApi / rolloutApi / conversationApi / explorerApi; each is a
 * thin switch that re-exports its mock (./mock/*) and, in live mode, swaps in the functions that have a
 * backend implementation (./live/*). Functions without one stay on the mock, so wiring goes one
 * function at a time and mock mode never changes.
 *
 * Live mode: build with VITE_CERT_CONSOLE_LIVE=1, or in the browser
 *   localStorage.setItem('cert_console_live', '1'); location.reload()
 */
/** Live because the build says so; the header's switch cannot turn it off. */
export const LIVE_FORCED = import.meta.env.VITE_CERT_CONSOLE_LIVE === '1'
export const LIVE = LIVE_FORCED
  || (typeof localStorage !== 'undefined' && localStorage.getItem('cert_console_live') === '1')

/** True when a read failed because the thing isn't there. The mock rejects only for that; live says 404. */
export const isNotFound = (e) => !!e && (!LIVE || e.response?.status === 404)

/** pick(mock, live)('name') → the live function in live mode when it exists, else the mock one. */
export const pick = (mock, live) => (name) => (LIVE && live[name] ? live[name] : mock[name])

/** The header's "Use live data" / "Use mock data" switch. Reloads, because every module picks once at load. */
export function toggleLive() {
  if (LIVE) localStorage.removeItem('cert_console_live')
  else localStorage.setItem('cert_console_live', '1')
  location.reload()
}
