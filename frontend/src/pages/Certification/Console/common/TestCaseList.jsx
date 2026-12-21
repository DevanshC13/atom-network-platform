// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Read-only test-case library list (2,795 rows): search +
 * group / API / initiator / type filters, server-paged. Filters live in the URL.
 * onOpen(row) decides where the detail opens (page, side panel or drawer).
 */
import { useQuery } from '@tanstack/react-query'
import { listTestCases, listGroupOptions, API_NAMES } from './previewApi'
import { useUrlState, useDebounced } from './useUrlState'
import { PagedTable } from './PagedTable'
import { Input, SearchInput, Select, Mono } from './ui'
import { LIVE } from './source'
import { AUTHORITY } from './terms'

export default function TestCaseList({ onOpen, selected, compact = false }) {
  const [s, set] = useUrlState({})
  const dq = useDebounced(s.tq || '', 250)
  const groups = useQuery({ queryKey: ['pv', 'groupOptions'], queryFn: listGroupOptions, staleTime: Infinity })
  const { data, isFetching } = useQuery({
    queryKey: ['pv', 'testcases', dq, s.tgroup, s.tapi, s.tinit, s.ttype, s.page],
    queryFn: () => listTestCases({ q: dq, group: s.tgroup, api: s.tapi, initiatedBy: s.tinit, type: s.ttype, page: s.page, pageSize: 50 }),
    placeholderData: (p) => p,
  })
  const columns = [
    { key: 'name', label: 'Case', width: 90, render: r => <Mono style={{ color: 'var(--text-primary)', fontWeight: 600 }}>{r.name}</Mono> },
    { key: 'group', label: 'Test group', width: 140 },
    { key: 'apiName', label: 'API', width: 130 },
    ...(compact ? [] : [{ key: 'initiatedBy', label: 'Started by', width: 90, render: r => (r.initiatedBy === 'BANK' ? 'Bank' : AUTHORITY) }, { key: 'type', label: 'Type', width: 90, render: r => (r.type === 'POSITIVE' ? 'Positive' : 'Negative') }]),
    { key: 'rc', label: 'Expected code', width: 110, render: r => <Mono>{r.rc} / {r.upirc}</Mono> },
    { key: 'description', label: 'Description', render: r => <span style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', color: 'var(--text-secondary)' }}>{r.description}</span> },
    ...(compact ? [] : [{ key: 'usedInPacks', label: 'In packs', width: 80, align: 'right' }]),
  ]
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      {LIVE && (
        <div role="note" style={{ fontSize: 12, padding: '7px 12px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--pv-band)', color: 'var(--text-secondary)' }}>
          <b>Sample data.</b> This is the built-in mock test-case library, not the test database’s — the live library isn’t wired yet.
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <SearchInput label="Search test cases" width={260} placeholder="Search case id or description…" value={s.tq || ''} onChange={v => set({ tq: v })} />
        <Select aria-label="Test group" style={{ width: 200 }} value={s.tgroup || ''} onChange={e => set({ tgroup: e.target.value })}
          options={[{ value: '', label: `All test groups (${groups.data?.length || 53})` }, ...(groups.data || []).map(g => ({ value: g.group, label: `${g.group} (${g.count})` }))]} />
        <Select aria-label="API" style={{ width: 170 }} value={s.tapi || ''} onChange={e => set({ tapi: e.target.value })} options={[{ value: '', label: 'All APIs' }, ...API_NAMES]} />
        {!compact && <>
          <Select aria-label="Started by" style={{ width: 140 }} value={s.tinit || ''} onChange={e => set({ tinit: e.target.value })} options={[{ value: '', label: 'Started by: any' }, { value: 'AUTHORITY', label: AUTHORITY }, { value: 'BANK', label: 'Bank' }]} />
          <Select aria-label="Type" style={{ width: 130 }} value={s.ttype || ''} onChange={e => set({ ttype: e.target.value })} options={[{ value: '', label: 'Any type' }, { value: 'POSITIVE', label: 'Positive' }, { value: 'NEGATIVE', label: 'Negative' }]} />
        </>}
        {isFetching && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Searching…</span>}
      </div>
      <PagedTable data={data} onPage={(page) => set({ page })} loading={!data} columns={columns} rowKey="name"
        onRowClick={onOpen} emptyTitle="No test case matches" emptyDescription="Try another word or clear a filter."
        toolbar={selected ? <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Selected: <Mono>{selected}</Mono></span> : undefined} />
    </div>
  )
}
