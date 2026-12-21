// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Explorer tabs — like a file explorer's tabs. Each tab is just an Explorer address (path + query), because
 * everything Explorer shows is already in the URL. Switching tabs navigates to that tab's address; moving
 * around inside Explorer updates the current tab. Tabs are kept in localStorage, so they survive a reload.
 *
 *   +                       new tab on the bank list
 *   Ctrl/⌘-click, middle-click a link or row   open it in a new background tab
 *   Coming back from another page via the sidebar (bare /explorer)   returns to the tab you were on
 *   Browser Back / Forward   stay inside the current tab
 *
 * Back per tab: each history entry is stamped with the tab that was active on it (history.state.xtab, beside
 * react-router's key/idx; the stamp survives a reload like the history does). Back onto another tab's entry
 * keeps going back until it reaches this tab's previous address, or leaves Explorer if this tab has none.
 * Forward onto another tab's entry is undone (stays put). Tab switches still replace the entry, so they add no history.
 */
import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { Plus, X } from 'lucide-react'
import { getBank, getCert, getCr } from '../common/previewApi'
import { BankAvatar } from '../common/bits'
import { C } from '../common/theme'
import { EXPLORE } from './paths'
import { Ctx, explorerUrl, wantsNewTab } from './explorerTabsCtx'
import { announce } from '../common/useDialogFocus'
import { LIVE, isNotFound } from '../common/source'

// One saved strip per mode: a mock cflow id is a dead address in live, and the other way round.
const KEY = LIVE ? 'pv_explorer_tabs_live' : 'pv_explorer_tabs'
const MAX = 10
const FULL = `At most ${MAX} tabs — close one first`
const REPLACED = `At most ${MAX} tabs — this tab was replaced. Close a tab to open more beside it.`
const note = (text) => ({ text, at: Date.now() })
let seq = 0
const newId = () => `t${Date.now().toString(36)}${(seq++).toString(36)}`

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY))
    if (s?.tabs?.length && s.tabs.some(t => t.id === s.active)) return { tabs: s.tabs, active: s.active }
  } catch { /* fall through to a fresh strip */ }
  const id = newId()
  return { tabs: [{ id, url: EXPLORE }], active: id }
}

/** Where to land when Explorer mounts (arriving from another page, or a reload). */
function arrive(st, here) {
  const cur = st.tabs.find(t => t.id === st.active)
  if (here === EXPLORE) return { ...st, redirect: cur.url === EXPLORE ? null : cur.url }   // sidebar click: back to where you were
  const same = st.tabs.find(t => t.url === here)
  if (same) return { ...st, active: same.id, redirect: null }
  if (cur.url === EXPLORE) return { tabs: st.tabs.map(t => (t.id === cur.id ? { ...t, url: here } : t)), active: cur.id, redirect: null }
  if (st.tabs.length >= MAX) return { tabs: st.tabs.map(t => (t.id === cur.id ? { ...t, url: here } : t)), active: cur.id, redirect: null, notice: note(REPLACED) }
  const id = newId()   // a deep link from elsewhere opens beside your tabs instead of replacing one
  const at = st.tabs.findIndex(t => t.id === st.active) + 1
  return { tabs: [...st.tabs.slice(0, at), { id, url: here }, ...st.tabs.slice(at)], active: id, redirect: null }
}

export function ExplorerTabsProvider({ children }) {
  const { pathname, search, state: navState, key: navKey } = useLocation()
  const here = pathname + search
  const nav = useNavigate()
  const navType = useNavigationType()
  const [st, setSt] = useState(() => ({ ...arrive(load(), here), seen: { key: navKey, idx: window.history.state?.idx } }))

  // Back/Forward onto an entry stamped with another tab is "stray": skipped, never written into this tab.
  const hs = window.history.state
  const moved = navKey !== st.seen?.key
  const stray = moved && navType === 'POP' && !st.redirect && !!hs?.xtab && hs.xtab !== st.active
  const seen = moved ? { key: navKey, idx: hs?.idx } : st.seen

  // Keep the current tab on the address you are at — except while a tab switch is still navigating.
  const active = st.tabs.find(t => t.id === st.active)
  if (!stray && (!st.redirect || here === st.redirect)) {
    // Jump to… from inside Explorer asks for a new tab beside the current one (openTarget in index.jsx).
    const wantsNew = navState?.newTab && st.opened !== navKey && active.url !== here
    if (wantsNew && st.tabs.length < MAX) {
      const id = newId()
      const at = st.tabs.findIndex(t => t.id === st.active) + 1
      setSt({ tabs: [...st.tabs.slice(0, at), { id, url: here }, ...st.tabs.slice(at)], active: id, redirect: null, opened: navKey, seen })
    } else if (wantsNew) setSt({ ...st, seen, redirect: null, opened: navKey, notice: note(REPLACED), tabs: st.tabs.map(t => (t.id === st.active ? { ...t, url: here } : t)) })
    else if (active.url !== here || st.redirect || moved) setSt({ ...st, seen, redirect: null, tabs: st.tabs.map(t => (t.id === st.active ? { ...t, url: here } : t)) })
  }

  useEffect(() => { if (st.redirect) nav(st.redirect, { replace: true }) }, [st.redirect, nav])
  // Once per entry: StrictMode runs effects twice, and a second go(-1) would skip a real entry.
  const skipped = useRef(null)
  useEffect(() => {
    if (!stray) { skipped.current = null; return }
    if (skipped.current === navKey) return
    skipped.current = navKey
    const idx = window.history.state?.idx
    if (idx > 0 && idx < st.seen?.idx) window.history.go(-1)
    else if (idx > st.seen?.idx) window.history.go(st.seen.idx - idx)   // Forward: undo it
    else nav(active.url, { replace: true })   // nothing earlier to skip to: stay on this tab
  }, [stray, navKey, st.seen, active.url, nav])
  useEffect(() => {
    const h = window.history.state
    if (stray || st.redirect || !h || h.xtab === st.active) return
    window.history.replaceState({ ...h, xtab: st.active }, '')
  }, [navKey, stray, st.redirect, st.active])
  // Addresses that turned out not to exist are kept on screen but never saved, so they are not resumed.
  const [dead, setDead] = useState(() => new Set())
  const markDead = useCallback((url) => setDead(d => (d.has(url) ? d : new Set(d).add(url))), [])
  useEffect(() => {
    const tabs = st.tabs.filter(t => !dead.has(t.url))
    const i = st.tabs.findIndex(t => t.id === st.active)
    const keep = tabs.some(t => t.id === st.active) ? st.active
      : (st.tabs.slice(i + 1).find(t => !dead.has(t.url)) || st.tabs.slice(0, i).reverse().find(t => !dead.has(t.url)))?.id
    localStorage.setItem(KEY, JSON.stringify(keep ? { tabs, active: keep } : null))
  }, [st.tabs, st.active, dead])
  useEffect(() => {
    if (!st.notice) return
    announce(st.notice.text)
    const t = setTimeout(() => setSt(x => (x.notice === st.notice ? { ...x, notice: null } : x)), 6000)
    return () => clearTimeout(t)
  }, [st.notice])
  const flash = (text) => setSt({ ...st, notice: note(text) })

  const go = (tabs, id) => { const url = tabs.find(t => t.id === id).url; setSt({ tabs, active: id, redirect: url }) }
  const api = {
    tabs: st.tabs, active: st.active, notice: st.notice, dead, markDead,
    select: (id) => { if (id !== st.active) go(st.tabs, id) },
    add: () => {
      if (st.tabs.length >= MAX) { flash(FULL); return }
      const id = newId(); go([...st.tabs, { id, url: EXPLORE }], id)
    },
    close: (id) => {
      if (st.tabs.length === 1) { go([{ ...st.tabs[0], url: EXPLORE }], st.tabs[0].id); return }
      const i = st.tabs.findIndex(t => t.id === id)
      const tabs = st.tabs.filter(t => t.id !== id)
      if (id === st.active) go(tabs, tabs[Math.min(i, tabs.length - 1)].id)
      else setSt({ ...st, tabs })
    },
    openTab: (url) => {
      if (!url) return
      if (st.tabs.length >= MAX) { flash(FULL); return }
      const at = st.tabs.findIndex(t => t.id === st.active) + 1
      setSt({ ...st, tabs: [...st.tabs.slice(0, at), { id: newId(), url }, ...st.tabs.slice(at)] })
      announce('Opened in a new tab')
    },
  }

  // Ctrl/⌘-click or middle-click on any Explorer link opens it in a background tab instead of a browser tab.
  const intercept = (e) => {
    if (!wantsNewTab(e)) return
    const a = e.target.closest?.('a[href]')
    const url = a && explorerUrl(a.getAttribute('href'))
    if (!url) return
    e.preventDefault(); e.stopPropagation()
    api.openTab(url)
  }
  return (
    <Ctx.Provider value={api}>
      <div onClickCapture={intercept} onAuxClickCapture={intercept} style={stray ? { visibility: 'hidden' } : undefined}>{children}</div>
    </Ctx.Provider>
  )
}

function useTabLabel(url) {
  const u = new URL(url, location.origin)
  const rest = u.pathname.slice(EXPLORE.length)
  const sp = u.searchParams
  const cflowId = rest.match(/^\/cert\/([^/]+)/)?.[1]
  const cr = !cflowId && sp.get('cr')
  const bank = !cflowId && sp.get('bank')
  const cert = useQuery({ queryKey: ['pv', 'cert', cflowId], queryFn: () => getCert(cflowId), enabled: !!cflowId, retry: false })
  const crQ = useQuery({ queryKey: ['pv', 'cr', cr], queryFn: () => getCr(cr), enabled: !!cr, retry: false })
  const bankQ = useQuery({ queryKey: ['pv', 'xp-bank', bank], queryFn: () => getBank(bank), enabled: !!bank, retry: false })
  const q = sp.get('q')
  const missing = isNotFound(cflowId ? cert.error : bank ? bankQ.error : cr ? crQ.error : null)
  const { markDead } = useContext(Ctx)
  useEffect(() => { if (missing) markDead(url) }, [missing, url, markDead])
  if (missing) return { text: 'Not found', sub: cflowId ? 'Certification' : bank ? `Bank ${bank}` : 'Change', missing }
  if (cflowId) return { text: cert.data ? cert.data.bank : 'Certification', sub: cert.data?.crTitle, bank: cert.data }
  if (bank) return { text: bankQ.data?.name || bank, sub: 'All its changes', bank: bankQ.data }
  if (cr) return { text: crQ.data?.title || 'Change', sub: 'Banks on this change' }
  if (sp.get('by') === 'cr') return { text: q ? `Changes: “${q}”` : 'All changes' }
  return { text: q ? `Banks: “${q}”` : 'All banks' }
}

function Tab({ tab, on, onSelect, onClose, only, idx }) {
  const l = useTabLabel(tab.url)
  const title = [l.text, l.sub].filter(Boolean).join(' · ')
  return (
    <div style={{ display: 'flex', alignItems: 'center', minWidth: 0, maxWidth: 240, flex: '0 1 240px', height: 32, borderRadius: '8px 8px 0 0', position: 'relative',
      border: '1px solid', borderColor: on ? 'var(--pv-pane-border)' : 'transparent', borderBottomColor: on ? 'var(--pv-pane)' : 'transparent', marginBottom: -1,
      background: on ? 'var(--pv-pane)' : 'transparent' }}
      className={on ? undefined : 'pv-xtab'}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose() } }}>
      <button role="tab" id={`xtab-${tab.id}`} aria-selected={on} tabIndex={on ? 0 : -1} title={title} onClick={onSelect} data-xtab={idx}
        style={{ flex: 1, minWidth: 0, display: 'flex', alignItems: 'center', gap: 6, height: '100%', padding: '0 4px 0 10px', border: 'none', background: 'none', cursor: 'pointer',
          color: on ? 'var(--text-primary)' : 'var(--text-secondary)', fontSize: 12, fontWeight: on ? 600 : 500, textAlign: 'left' }}>
        {l.bank && <BankAvatar orgId={l.bank.orgId} name={l.bank.bank || l.bank.name} size={18} />}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.text}{l.sub && <span style={{ color: 'var(--text-muted)', fontWeight: 400 }}> · {l.sub}</span>}</span>
      </button>
      {(!only || l.missing) && (
        <button aria-label={`Close tab ${l.text}`} onClick={onClose} tabIndex={on ? 0 : -1} className="pv-xtab-x"
          style={{ flexShrink: 0, width: 20, height: 20, marginRight: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: 4, background: 'none', cursor: 'pointer', color: 'var(--text-muted)' }}>
          <X size={12} />
        </button>
      )}
    </div>
  )
}

const CSS = `
.pv-scope .pv-xtab:hover{background:var(--pv-row-hover)!important}
.pv-scope .pv-xtab-x:hover{background:var(--pv-band)!important;color:var(--text-primary)!important}
`

/** The tab strip. Arrow keys move between tabs (roving tabindex); Delete closes the focused tab. */
export function ExplorerTabStrip() {
  const t = useContext(Ctx)
  const onKey = (e) => {
    const i = Number(e.target.dataset?.xtab)
    if (Number.isNaN(i)) return
    const go = (j) => { e.preventDefault(); const n = (j + t.tabs.length) % t.tabs.length; t.select(t.tabs[n].id); requestAnimationFrame(() => document.getElementById(`xtab-${t.tabs[n].id}`)?.focus()) }
    if (e.key === 'ArrowRight') go(i + 1)
    else if (e.key === 'ArrowLeft') go(i - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(t.tabs.length - 1)
    else if (e.key === 'Delete' && t.tabs.length > 1) { e.preventDefault(); t.close(t.tabs[i].id) }
  }
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', gap: 2, borderBottom: '1px solid var(--pv-pane-border)', minWidth: 0 }}>
      <style>{CSS}</style>
      <div role="tablist" aria-label="Explorer tabs" onKeyDown={onKey} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, minWidth: 0, overflow: 'hidden' }}>
        {t.tabs.map((tab, i) => <Tab key={tab.id} idx={i} tab={tab} on={tab.id === t.active} only={t.tabs.length === 1} onSelect={() => t.select(tab.id)} onClose={() => t.close(tab.id)} />)}
      </div>
      <button onClick={t.add} aria-label="New tab" data-tip="New tab · Ctrl+click a row or link to open it in a new tab" title="New tab — or Ctrl+click any row or link to open it in a new tab"
        style={{ position: 'relative', flexShrink: 0, width: 28, height: 28, marginBottom: 2, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', border: 'none', borderRadius: 6, background: 'none', cursor: 'pointer', color: 'var(--text-secondary)' }}>
        <Plus size={15} />
      </button>
      {t.notice && <span key={t.notice.at} style={{ alignSelf: 'center', marginLeft: 6, fontSize: 12, fontWeight: 600, color: 'var(--text-primary)', borderLeft: `3px solid ${C.amber}`, paddingLeft: 8, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{t.notice.text}</span>}
    </div>
  )
}
