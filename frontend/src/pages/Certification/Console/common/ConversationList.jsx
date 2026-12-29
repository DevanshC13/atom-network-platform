// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Conversation inbox as a tree: one row per bank, expanding to one row per change (= one conversation).
 * Unread (the bank wrote since you — per person — last opened it) is bold with a dot, on the change and rolled up on its bank;
 * rows still waiting on you say why. Filters (search, waiting, channel, change, sort) come from the page;
 * banks keep the order of their first conversation under the chosen sort.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight } from 'lucide-react'
import { listConversations, KIND_LABEL } from './conversationApi'
import { Pager } from './PagedTable'
import { Empty } from './ui'
import { BankAvatar } from './bits'
import { ago, C } from './theme'
import { plural } from './glossary'
import { useRole } from './role'

const FETCH = 100 // the API caps a page at 100

async function listAll(f) {
  const first = await listConversations({ ...f, page: 1, pageSize: FETCH })
  let items = first.items
  for (let page = 2; items.length < first.total; page++) {
    const next = await listConversations({ ...f, page, pageSize: FETCH })
    if (!next.items.length) break
    items = items.concat(next.items)
  }
  return { ...first, items }
}

function groupByBank(items) {
  const by = new Map()
  for (const t of items) {
    if (!by.has(t.bankId)) by.set(t.bankId, { bankId: t.bankId, bank: t.bank, orgId: t.orgId, convs: [] })
    by.get(t.bankId).convs.push(t)
  }
  return [...by.values()].map(g => ({
    ...g,
    unread: g.convs.some(t => t.unread),
    waiting: g.convs.filter(t => t.waiting).length,
    at: g.convs.reduce((a, t) => (t.at && (!a || t.at > a) ? t.at : a), null),
  }))
}

const row = { display: 'flex', width: '100%', overflow: 'hidden', gap: 10, alignItems: 'center', textAlign: 'left', border: 'none', borderBottom: '1px solid var(--border-subtle)', cursor: 'pointer', color: 'var(--text-primary)' }
const ellipsis = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }
/** What a row waits on: requests (decided in the reply), blockers (marked resolved) and questions (answered). */
function openText(t) {
  if (!t.openBy) return `${t.open} to decide`
  const b = t.openBy
  return [b.request && plural(b.request, 'request'), b.blocker && plural(b.blocker, 'blocker'), b.question && plural(b.question, 'question')].filter(Boolean).join(' · ')
}
/** Who wrote the previewed line: you, a named colleague, or an agent. */
function lastBy(last, who) {
  if (last.agent) return last.from === 'authority' ? 'Atom: ' : 'Bank agent: '
  if (last.from !== 'authority') return ''
  return !last.by || last.by === who ? 'You: ' : `${last.by}: `
}
/** Time left in the partner's open round window. */
function left(iso) {
  const h = (new Date(iso).getTime() - Date.now()) / 3_600_000
  if (h <= 0) return 'round window closed'
  return h < 1 ? `round closes in ${Math.max(1, Math.round(h * 60))} min` : h < 48 ? `round closes in ${Math.round(h)} h` : `round closes in ${Math.round(h / 24)} days`
}
const Dot = ({ label }) => <span aria-label={label} title={label} style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)', flexShrink: 0, alignSelf: 'center' }} />

/**
 * `pinned` is the open conversation's detail: when the filters hide it, it stays at the top of the
 * list so the list always shows what is open. `openFirst` opens the first row when nothing is open
 * (a link to "the change's waiting messages" lands on one, not on an empty pane).
 */
export default function ConversationList({ f = {}, selected, onOpen, pageSize = 25, pinned, openFirst }) {
  const sig = JSON.stringify(f)
  const { who } = useRole()
  const [page, setPage] = useState(1)
  const [lastSig, setLastSig] = useState(sig)
  const [toggled, setToggled] = useState({})          // bankId → expanded, once the user has clicked it
  const [jumped, setJumped] = useState(null)          // "<selected>|<page>" last brought into view
  if (sig !== lastSig) { setLastSig(sig); setPage(1) }
  const { data } = useQuery({ queryKey: ['conv', 'list', sig, 'tree'], queryFn: () => listAll(f), placeholderData: (p) => p, refetchInterval: 15_000 })
  const first = openFirst && !selected ? data?.items?.[0] : null
  useEffect(() => { if (first) onOpen(first, { replace: true }) }, [first, onOpen])
  if (!data) return <span className="skeleton" style={{ width: '50%', height: 14 }} />
  const n = (v) => v.toLocaleString('en-US')
  const filtered = data.total !== data.all
  const groups = groupByBank(data.items)
  const selectedBank = data.items.find(t => t.id === selected)?.bankId
  // Bring the open conversation's bank into view when it is opened, or when a re-sort moves it to
  // another page; paging away by hand afterwards is left alone.
  const selPage = selectedBank ? Math.floor(groups.findIndex(g => g.bankId === selectedBank) / pageSize) + 1 : null
  if (selPage && `${selected}|${selPage}` !== jumped) { setJumped(`${selected}|${selPage}`); setPage(selPage) }
  const p = Math.min(page, Math.max(1, Math.ceil(groups.length / pageSize)))
  const shown = groups.slice((p - 1) * pageSize, p * pageSize)
  const isOpen = (g) => toggled[g.bankId] ?? (g.bankId === selectedBank || !!f.q || !!f.cr)
  // Expanding a bank only shows its changes: opening one (and so marking it read) is a separate click.
  const toggle = (g) => setToggled(t => ({ ...t, [g.bankId]: !isOpen(g) }))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1, minHeight: 0 }}>
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
        <b style={{ color: 'var(--text-primary)' }}>{n(data.waiting)} waiting on you</b>{data.awaitingPartner > 0 && <> · {n(data.awaitingPartner)} waiting on partners</>} · {n(groups.length)} bank{groups.length === 1 ? '' : 's'} · {n(data.all)} conversations{filtered && <> · showing {n(data.total)}</>}
      </div>
      {selected && !selectedBank && pinned?.id === selected && (
        <div aria-label="Open conversation" style={{ border: '1px solid var(--border)', borderRadius: 10, background: 'var(--accent-subtle)' }}>
          <div aria-current="true" style={{ ...row, padding: '8px 12px', cursor: 'default' }}>
            <BankAvatar orgId={pinned.orgId} name={pinned.bank} size={30} />
            <span style={{ display: 'grid', gap: 2, minWidth: 0, flex: 1 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, ...ellipsis }}>{pinned.bank}</span>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)', ...ellipsis }}>{pinned.crTitle}</span>
              <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Open now · not in this list's filters</span>
            </span>
          </div>
        </div>
      )}
      {!groups.length ? <Empty title="No conversations">{filtered ? 'Nothing matches these filters.' : 'Banks write here once they have the kit.'}</Empty> : (
      <div aria-label="Conversations by bank" style={{ flex: 1, minHeight: 0, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 10 }}>
        {shown.map(g => {
          const open = isOpen(g)
          const hasSel = g.bankId === selectedBank
          return (
            <div key={g.bankId}>
              <button className="pv-convrow" onClick={() => toggle(g)} aria-expanded={open} aria-controls={`conv-bank-${g.bankId}`} style={{ ...row, padding: '8px 12px', background: hasSel && !open ? 'var(--accent-subtle)' : 'transparent' }}>
                <ChevronRight size={14} aria-hidden style={{ flexShrink: 0, color: 'var(--text-muted)', transform: open ? 'rotate(90deg)' : 'none', transition: 'transform .12s' }} />
                <BankAvatar orgId={g.orgId} name={g.bank} size={30} />
                <span style={{ display: 'grid', gap: 2, minWidth: 0, flex: 1 }}>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5, minWidth: 0 }}>
                    <span style={{ fontWeight: g.unread ? 700 : 600, ...ellipsis }}>{g.bank}</span>
                    {g.unread && <Dot label="New messages from this bank" />}
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{ago(g.at)}</span>
                  </span>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 11 }}>
                    <span style={{ color: 'var(--text-muted)' }}>{g.convs.length} change{g.convs.length === 1 ? '' : 's'}</span>
                    {g.waiting > 0 && <span style={{ marginLeft: 'auto', color: C.amber, fontWeight: 600, whiteSpace: 'nowrap' }}>{g.waiting} waiting on you</span>}
                  </span>
                </span>
              </button>
              {open && (
                <div id={`conv-bank-${g.bankId}`} role="group" aria-label={`${g.bank} changes`}>
                  {g.convs.map(t => {
                    const on = t.id === selected
                    return (
                      <button key={t.id} className="pv-convrow" onClick={() => onOpen(t)} aria-current={on ? 'true' : undefined}
                        style={{ ...row, padding: '7px 12px 7px 46px', background: on ? 'var(--accent-subtle)' : 'transparent' }}>
                        <span style={{ display: 'grid', gap: 2, minWidth: 0, flex: 1 }}>
                          <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12.5, minWidth: 0 }}>
                            <span style={{ fontWeight: t.unread ? 700 : 500, ...ellipsis }}>{t.crTitle}</span>
                            {t.unread && <Dot label="New messages" />}
                            <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{ago(t.at)}</span>
                          </span>
                          <span style={{ display: 'flex', gap: 8, alignItems: 'baseline', fontSize: 12, minWidth: 0 }}>
                            <span style={{ color: 'var(--text-secondary)', fontWeight: t.unread ? 600 : 400, ...ellipsis }}>
                              {lastBy(t.last, who)}{t.last.text}
                              <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}> · {KIND_LABEL[t.last.kind]}</span>
                            </span>
                            {t.waiting && <span style={{ marginLeft: 'auto', color: C.amber, fontWeight: 600, whiteSpace: 'nowrap', fontSize: 11 }}>{t.open ? openText(t) : 'Reply needed'}</span>}
                          </span>
                          {(t.awaitingPartner > 0 || (t.waiting && t.deadline)) && (
                            <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                              {[t.awaitingPartner > 0 && `${t.awaitingPartner === 1 ? 'Counter-offer' : `${t.awaitingPartner} counter-offers`} waiting on the partner`, t.deadline && left(t.deadline)].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      )}
      {groups.length > pageSize && <Pager page={p} pageSize={pageSize} total={groups.length} onPage={setPage} />}
    </div>
  )
}
