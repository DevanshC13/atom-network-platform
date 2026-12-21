// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { useInfiniteQuery } from '@tanstack/react-query'
import { Bot, User, Server, Building2 } from 'lucide-react'
import { listActivity } from './previewApi'
import { Btn, Empty } from './ui'
import { ago, fmtDate, onActivate } from './theme'
import { taskLabel } from './glossary'

/** Live A2A rows carry the raw task type; word them like the chat and A2A views do. */
const textOf = (a) => (a.task
  ? `${a.direction === 'inbound' ? 'From the bank' : a.error ? 'Not delivered to the bank' : 'Sent to the bank'}: ${taskLabel(a.task)}${a.error ? ` (${a.error})` : ''}`
  : a.text)

const ICON = { Atom: Bot, 'Bank agent': Building2, 'Cert switch': Server }

/**
 * Audit / activity list with "Load older" (cursor paging — the log is unbounded).
 * filters: { cr, bank, cflowId, kind, includeEngine }. onOpen(item) optional (click a row).
 */
export default function ActivityFeed({ filters = {}, limit = 20, compact = false, onOpen, showContext = true }) {
  const q = useInfiniteQuery({
    queryKey: ['pv', 'activity', filters, limit],
    queryFn: ({ pageParam }) => listActivity({ ...filters, cursor: pageParam, limit }),
    initialPageParam: null,
    getNextPageParam: (last) => last.nextCursor,
    refetchInterval: 15_000, // paused while the tab is hidden
  })
  const items = q.data?.pages.flatMap(p => p.items) || []
  if (q.isLoading) return <span className="skeleton" style={{ width: '50%', height: 14 }} />
  if (!items.length) return <Empty title="No activity yet">Events appear here as Atom and the bank work through the certification.</Empty>
  return (
    <div>
      <div style={{ display: 'grid' }}>
        {items.map(a => {
          const Icon = ICON[a.actor] || User
          return (
            <div key={a.id} onClick={onOpen ? () => onOpen(a) : undefined} title={fmtDate(a.at)} {...(onOpen ? { role: 'button', tabIndex: 0, onKeyDown: onActivate(() => onOpen(a)) } : {})}
              style={{ display: 'grid', gridTemplateColumns: '18px 1fr auto', gap: 8, alignItems: 'start', padding: compact ? '6px 0' : '8px 0', borderBottom: '1px solid var(--border-subtle)', cursor: onOpen ? 'pointer' : 'default', fontSize: 12 }}>
              <Icon size={13} style={{ color: 'var(--text-muted)', marginTop: 2 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ color: 'var(--text-primary)' }}>{textOf(a)}</div>
                {showContext && <div style={{ fontSize: 11, color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.bank} · {a.crTitle} · {a.actor}</div>}
              </div>
              <span style={{ fontSize: 11, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{ago(a.at)}</span>
            </div>
          )
        })}
      </div>
      {q.hasNextPage && <div style={{ paddingTop: 8 }}><Btn size="sm" disabled={q.isFetchingNextPage} onClick={() => q.fetchNextPage()}>{q.isFetchingNextPage ? 'Loading…' : 'Load older'}</Btn></div>}
    </div>
  )
}
