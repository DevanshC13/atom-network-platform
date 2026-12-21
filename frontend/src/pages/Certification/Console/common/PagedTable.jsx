// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

import { ChevronLeft, ChevronRight } from 'lucide-react'
import DataTable from '../../../../components/cert/DataTable'

/** "1–50 of 1,284 · ‹ Page 1 of 26 ›" — server paging footer. */
export function Pager({ page = 1, pageSize = 50, total = 0, onPage, style }) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  const from = total ? (page - 1) * pageSize + 1 : 0
  const to = Math.min(total, page * pageSize)
  const btn = (disabled) => ({
    display: 'inline-flex', alignItems: 'center', padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)',
    background: 'var(--bg-base)', color: 'var(--text-secondary)', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.4 : 1, fontSize: 12,
  })
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 10, padding: '8px 4px', fontSize: 12, color: 'var(--text-muted)', ...style }}>
      <span>{from.toLocaleString('en-US')}–{to.toLocaleString('en-US')} of {total.toLocaleString('en-US')}</span>
      <button aria-label="Previous page" disabled={page <= 1} onClick={() => onPage(page - 1)} style={btn(page <= 1)}><ChevronLeft size={14} /></button>
      <span>Page {page} of {pages.toLocaleString('en-US')}</span>
      <button aria-label="Next page" disabled={page >= pages} onClick={() => onPage(page + 1)} style={btn(page >= pages)}><ChevronRight size={14} /></button>
    </div>
  )
}

/**
 * components/cert/DataTable + server paging. `data` is a previewApi page:
 * { items, total, page, pageSize }. Never renders more than one page.
 */
export function PagedTable({ data, onPage, loading, error, pagerTop = false, ...rest }) {
  const pager = data && data.total > data.pageSize && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={onPage} />
  return (
    <div>
      {pagerTop && pager}
      <DataTable rows={data?.items} loading={loading && !data} error={error} density="compact" {...rest} />
      {pager || (data && <div style={{ padding: '8px 4px', fontSize: 12, color: 'var(--text-muted)', textAlign: 'right' }}>{data.total.toLocaleString('en-US')} result{data.total === 1 ? '' : 's'}</div>)}
    </div>
  )
}
