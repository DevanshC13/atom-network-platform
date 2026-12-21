// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'

/**
 * Filters / page / selection live in the URL so every view is linkable.
 *   const [s, set] = useUrlState({ sort: 'worst' })
 *   set({ status: 'certifying' })        // resets page
 *   set({ page: 3 })                     // keeps other params
 *   set({ case: 'RE_3' }, { push: true }) // adds a history entry (Back closes it)
 * Values equal to their default, '', null, undefined or false are removed from the URL.
 */
export function useUrlState(defaults = {}) {
  const [sp, setSp] = useSearchParams()
  // Local-first: React Router renders navigations in a transition, so the URL lags
  // fast typing and a controlled input bound to it loses keystrokes. State updates
  // synchronously here; the URL follows. A URL we didn't write (Back, a link) wins.
  const [local, setLocal] = useState(sp)
  const [seen, setSeen] = useState(sp)
  const [pending, setPending] = useState([])
  if (sp !== seen) {
    setSeen(sp)
    const i = pending.indexOf(sp.toString())
    if (i >= 0) setPending(pending.slice(i + 1))
    else { setPending([]); setLocal(sp) }
  }
  const defKey = JSON.stringify(defaults)
  const state = useMemo(() => {
    const o = JSON.parse(defKey)
    for (const [k, v] of local.entries()) o[k] = v
    o.page = Number(o.page) || 1
    return o
  }, [local, defKey])
  const update = useCallback((patch, { push = false } = {}) => {
    const defs = JSON.parse(defKey)
    const n = new URLSearchParams(local)
    Object.entries(patch).forEach(([k, v]) => {
      if (v === '' || v == null || v === false || String(v) === String(defs[k] ?? '') || (k === 'page' && Number(v) === 1)) n.delete(k)
      else n.set(k, String(v))
    })
    if (!('page' in patch)) n.delete('page')
    setPending(p => [...p, n.toString()])
    setLocal(n)
    setSp(n, { replace: !push })
  }, [local, setSp, defKey])
  return [state, update]
}

export function useDebounced(value, ms = 250) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}
