// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Shared by ExplorerTabs.jsx and the Explorer list (kept apart from the components for fast refresh).
import { createContext, useContext } from 'react'
import { EXPLORE } from './paths'

/** An Explorer address from a link's href (strips the router basename and origin). */
export function explorerUrl(href) {
  const u = new URL(href, location.origin)
  const i = u.pathname.indexOf(EXPLORE)
  return i < 0 ? null : u.pathname.slice(i) + u.search
}

export const Ctx = createContext({ openTab: () => {} })
/** openTab(url) — open an Explorer address in a new background tab. */
export const useExplorerTabs = () => useContext(Ctx)
/** True for the clicks that mean "open in a new tab". */
export const wantsNewTab = (e) => e.ctrlKey || e.metaKey || e.button === 1

