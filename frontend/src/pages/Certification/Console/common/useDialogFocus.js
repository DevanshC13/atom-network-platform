// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useEffect, useRef } from 'react'

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])'

/**
 * Keyboard contract for dialogs and side panes: focus moves in on open, Escape
 * closes, focus returns to whatever opened it. `trap` keeps Tab inside (modal
 * overlays); inline panes leave it off so the page behind stays reachable.
 * Attach the returned ref to the container; give it tabIndex={-1}.
 */
export function useDialogFocus(onClose, { trap = true, restore } = {}) {
  const ref = useRef(null)
  const close = useRef(onClose)
  useEffect(() => { close.current = onClose })
  const back = useRef(restore)
  useEffect(() => { back.current = restore })

  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    const before = document.activeElement
    ;(el.querySelector('[data-autofocus]') || el).focus({ preventScroll: true })
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); close.current?.(); return }
      if (!trap || e.key !== 'Tab') return
      const items = [...el.querySelectorAll(FOCUSABLE)].filter(x => x.offsetParent !== null)
      if (!items.length) { e.preventDefault(); return }
      const first = items[0]; const last = items[items.length - 1]
      if (e.shiftKey && (document.activeElement === first || document.activeElement === el)) { e.preventDefault(); last.focus() }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
    }
    el.addEventListener('keydown', onKey)
    return () => {
      el.removeEventListener('keydown', onKey)
      // Defer: the opener may only re-render (e.g. a row regaining aria-selected) after this unmount.
      setTimeout(() => {
        const target = back.current?.() || (before?.isConnected && before !== document.body ? before : null)
        if (target && !(document.activeElement && document.activeElement !== document.body && !el.contains(document.activeElement))) {
          target.focus({ preventScroll: true }); target.scrollIntoView?.({ block: 'nearest' })
        }
      }, 0)
    }
  }, [trap])
  return ref
}

/** One polite live region (rendered by the Shell) so actions are announced to screen readers. */
export function announce(msg) {
  const el = document.getElementById('pv-live')
  if (!el) return
  el.textContent = ''
  setTimeout(() => { el.textContent = msg }, 60)
}
