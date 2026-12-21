// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Mock or live data. The UI imports previewApi / rolloutApi / conversationApi / explorerApi, which
 * today re-export the built-in mock (./mock/*). Live wiring adds a backend implementation per
 * function behind the same names, and flips LIVE; components already branch on it where the two
 * differ (labels, actions with no backend yet), so they need no change when that lands.
 */
export const LIVE = false

/** True when a read failed because the thing isn't there. The mock rejects only for that; live says 404. */
export const isNotFound = (e) => !!e && (!LIVE || e.response?.status === 404)
