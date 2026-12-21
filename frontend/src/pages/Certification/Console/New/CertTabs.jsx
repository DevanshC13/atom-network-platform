// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * The certification tabs that mirror the CR dashboard's conversation page
 * (Transaction log) plus A2A traffic — this certification's slice of /admin/a2a-logs,
 * with the Txn-over-A2A hop trails as its grouped Transactions view.
 */
import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, ArrowDownLeft, ArrowUpRight, AlertCircle, RotateCw } from 'lucide-react'
import { listTxns, listHops, listA2ALogs, resendA2ALog, getCaseEvidence } from '../common/previewApi'
import { useUrlState, useDebounced } from '../common/useUrlState'
import { useRole } from '../common/role'
import { CaseTxn } from '../common/CaseEvidence'
import { Pager } from '../common/PagedTable'
import { Empty, Input, SearchInput, Select, Mono, Pill, CaseStatus, Btn } from '../common/ui'
import { C, fmtDate, fmtKb, fmtMs, SEG_TRACK, segBtn, onActivate } from '../common/theme'
import { taskLabel, a2aSummary } from '../common/glossary'
import { HopState } from '../common/bits'
import { AUTHORITY } from '../common/terms'

const th = { padding: '7px 10px', fontSize: 10.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)', textAlign: 'left', borderBottom: '1px solid var(--border)', whiteSpace: 'nowrap', background: 'var(--pv-thead)' }
const td = { padding: '7px 10px', fontSize: 12, borderBottom: '1px solid var(--border-subtle)', verticalAlign: 'middle' }
const box = { border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden' }
const Lead = ({ children }) => <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 10 }}>{children}</div>

function TxnDetail({ cflowId, name, round }) {
  const { data } = useQuery({ queryKey: ['pv', 'evidence', cflowId, name, round], queryFn: () => getCaseEvidence(cflowId, name, round) })
  if (!data) return <span className="skeleton" style={{ width: '40%', height: 14 }} />
  return <CaseTxn ev={data} height="34vh" />
}

/** Round N · switch ⇄ simulator: every transaction the results were graded from. */
export function TxnLog({ cflowId, round }) {
  const [s, set] = useUrlState({})
  const dq = useDebounced(s.tq || '', 250)
  const f = { round, q: dq, status: s.tstatus, page: s.page, pageSize: 25 }
  const { data, isFetching } = useQuery({ queryKey: ['pv', 'txns', cflowId, f], queryFn: () => listTxns(cflowId, f), placeholderData: (prev) => prev })
  const [open, setOpen] = useState(null)
  return (
    <div>
      <Lead>Round {round} · {round === 2 ? 'cert switch ⇄ bank switch' : 'cert switch ⇄ bank simulator'} — the transactions the results were graded from. Open a row for its request / ACK / response XML.</Lead>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchInput label="Find a transaction" placeholder="Case id, txn id or RRN" value={s.tq || ''} onChange={v => set({ tq: v, tab: 'txn', round: s.round })} width={240} />
        <Select aria-label="Outcome" value={s.tstatus || ''} onChange={e => set({ tstatus: e.target.value, tq: s.tq, tab: 'txn', round: s.round })} style={{ width: 150 }}
          options={[{ value: '', label: 'Any outcome' }, { value: 'failed', label: 'Failed' }, { value: 'passed', label: 'Passed' }, { value: 'waived', label: 'Accepted exception' }]} />
        {isFetching && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>Loading…</span>}
      </div>
      {!data ? <span className="skeleton" style={{ width: '40%', height: 14 }} /> : !data.items.length ? (
        !dq && !s.tstatus && data.source === 'bank_demo'
          ? <Empty title="No transactions — results were reported by the bank's demo">These results came from the partner's “mock complete” shortcut, so no case was run through the cert switch. For a real log, the bank sends its setup, you approve it on this page, and the run fires the cases.</Empty>
          : !dq && !s.tstatus && data.unlogged
            ? <Empty title="No transactions recorded">{data.unlogged} case{data.unlogged === 1 ? ' has a result' : 's have results'}, but none carries a transaction id, so there is nothing to show here.</Empty>
            : <Empty title="No transactions">Nothing recorded for this round{dq ? ' matches that search' : ' yet'}.</Empty>
      ) : (
        <div style={box}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr>{['', 'Case', 'API', 'Txn id', 'RRN', 'Expected / actual', 'Outcome', 'Time'].map(h => <th key={h} style={th}>{h}</th>)}</tr></thead>
            <tbody>
              {data.items.map(r => {
                const isOpen = open === r.txnId
                return [
                  <tr key={r.txnId} tabIndex={0} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.txnId)} onKeyDown={onActivate(() => setOpen(isOpen ? null : r.txnId))} style={{ cursor: 'pointer', background: isOpen ? 'var(--accent-subtle)' : undefined }}>
                    <td style={{ ...td, width: 20 }}>{isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</td>
                    <td style={td}><Mono style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{r.name}</Mono></td>
                    <td style={{ ...td, color: 'var(--text-secondary)' }}>{r.apiName}</td>
                    <td style={td}><Mono>{r.txnId}</Mono></td>
                    <td style={td}><Mono>{r.rrn}</Mono></td>
                    <td style={td}><Mono>{r.expectedRc}</Mono> / <Mono style={{ color: r.actualRc === r.expectedRc ? C.green : C.red, fontWeight: 600 }}>{r.actualRc || '—'}</Mono></td>
                    <td style={td}><CaseStatus value={r.status} /></td>
                    <td style={{ ...td, color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>{fmtDate(r.ranAt)}</td>
                  </tr>,
                  isOpen && <tr key={`${r.txnId}-x`}><td colSpan={8} style={{ ...td, background: 'var(--bg-base)', padding: 12 }}><TxnDetail cflowId={cflowId} name={r.name} round={round} /></td></tr>,
                ]
              })}
            </tbody>
          </table>
        </div>
      )}
      {data?.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => set({ page, tq: s.tq, tstatus: s.tstatus, tab: 'txn', round: s.round })} />}
    </div>
  )
}


const SEG = [['', 'All messages'], ['control', 'Control'], ['txn', 'Transactions']]

/** Txn-over-A2A: each transaction's four signed envelopes through the bank's Ingress / Egress, grouped. */
function HopGroups({ cflowId, round, s, set, keep }) {
  const dq = useDebounced(s.hq || '', 250)
  const f = { round, q: dq, page: s.page, pageSize: 10 }
  const { data } = useQuery({ queryKey: ['pv', 'hops', cflowId, f], queryFn: () => listHops(cflowId, f), placeholderData: (prev) => prev })
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <SearchInput label="Find a transaction" placeholder="Case id or txn id" value={s.hq || ''} onChange={v => set({ ...keep, hq: v })} width={240} />
        <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>Round {round} · Request → Ack → Response → Ack for each transaction</span>
      </div>
      {!data ? <span className="skeleton" style={{ width: '40%', height: 14 }} /> : !data.items.length ? <Empty title="No wrapper hops">No transaction in this round went through the A2A wrappers{dq ? ' matching that search' : ''}.</Empty> : (
        <div style={{ display: 'grid', gap: 10 }}>
          {data.items.map(t => (
            <div key={t.txnId} style={box}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 12px', background: 'var(--bg-elevated)', fontSize: 12, flexWrap: 'wrap' }}>
                <Mono style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{t.name}</Mono>
                <span style={{ color: 'var(--text-secondary)' }}>{t.apiName}</span>
                <Mono>{t.txnId}</Mono>
                <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>{fmtDate(t.ranAt)}</span>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <tbody>
                  {t.hops.map(h => (
                    <tr key={h.seq}>
                      <td style={{ ...td, width: 30 }}><Pill color={C.blue}>{h.seq}</Pill></td>
                      <td style={{ ...td, width: 90 }}><b>{h.label}</b></td>
                      <td style={td}><Mono>{h.taskType}</Mono></td>
                      <td style={{ ...td, color: 'var(--text-secondary)' }}>{h.from} → {h.to}</td>
                      <td style={{ ...td, color: 'var(--text-muted)' }}>{fmtKb(h.bytes)}</td>
                      <td style={{ ...td, color: 'var(--text-muted)' }}>{fmtMs(h.latencyMs)}</td>
                      <td style={td}><HopState hop={h} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}
      {data?.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => set({ ...keep, hq: s.hq, page })} />}
    </div>
  )
}

function Meta({ label, value, mono }) {
  return (
    <div>
      <div style={{ fontSize: 9.5, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</div>
      <div style={{ fontSize: 11.5, fontFamily: mono ? 'monospace' : undefined, wordBreak: 'break-all' }}>{value ?? '—'}</div>
    </div>
  )
}

/**
 * Every signed A2A message of this certification (Admin › A2A Logs, filtered to it):
 * control messages and Txn-over-A2A envelopes. Transactions can be grouped into their hop trails.
 * @param legacyHops the old ?tab=hops link — opens on Transactions, grouped
 */
export function A2ATrafficTab({ cflowId, round, legacyHops }) {
  const qc = useQueryClient()
  const { role } = useRole()
  const [s, set] = useUrlState({})
  const kind = s.tkind || (legacyHops ? 'txn' : '')
  const grouped = kind === 'txn' && s.tflat !== '1'
  const f = { kind, direction: s.ldir, taskType: s.ltype, failedOnly: s.lfail === '1', round, page: s.page, pageSize: 25 }
  const { data } = useQuery({ queryKey: ['pv', 'a2alog', cflowId, f], queryFn: () => listA2ALogs(cflowId, f), placeholderData: (prev) => prev })
  const [open, setOpen] = useState(null)
  const resend = useMutation({ mutationFn: (id) => resendA2ALog(cflowId, id, role), onSuccess: () => qc.invalidateQueries({ queryKey: ['pv'] }) })
  const keep = { tkind: kind, tflat: s.tflat, ldir: s.ldir, ltype: s.ltype, lfail: s.lfail, tab: 'a2a', round: s.round }
  return (
    <div>
      <Lead>Every signed agent-to-agent message for this certification: control messages (setup, results, sign-off) and the envelopes each transaction travels in. Same rows as Admin › A2A Logs. Transaction envelopes are Round {round}’s; control messages belong to the whole certification, whatever the round.</Lead>
      <div style={{ display: 'flex', gap: 12, marginBottom: 12, alignItems: 'center', flexWrap: 'wrap' }}>
        <div role="tablist" aria-label="Message kind" style={SEG_TRACK}>
          {SEG.map(([k, label]) => (
            <button key={k} role="tab" aria-selected={kind === k} onClick={() => set({ ...keep, tkind: k, tflat: '', ltype: '' })} style={segBtn(kind === k)}>
              {label}{data?.counts && <span style={{ marginLeft: 6, fontWeight: 500, color: 'var(--text-muted)' }}>{data.counts[k || 'all']}</span>}
            </button>
          ))}
        </div>
        {kind === 'txn' && (
          <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
            <input type="checkbox" checked={grouped} onChange={e => set({ ...keep, tflat: e.target.checked ? '' : '1' })} /> Group by transaction
          </label>
        )}
      </div>
      {grouped ? <HopGroups cflowId={cflowId} round={round} s={s} set={set} keep={keep} /> : (
        <>
          {data && (
            <div style={{ display: 'flex', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
              {[['Total', data.stats.total, null], ['Inbound', data.stats.inbound, C.blue], ['Outbound', data.stats.outbound, C.green], ['Failed', data.stats.failed, C.red]].map(([label, n, color]) => (
                <div key={label} style={{ padding: '8px 14px', border: '1px solid var(--border)', borderRadius: 8, minWidth: 96 }}>
                  <div style={{ fontSize: 10, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{label}</div>
                  <div style={{ fontSize: 18, fontWeight: 700, color: color || 'var(--text-primary)' }}>{n}</div>
                </div>
              ))}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, marginBottom: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <Select aria-label="Direction" value={s.ldir || ''} onChange={e => set({ ...keep, ldir: e.target.value })} style={{ width: 140 }}
              options={[{ value: '', label: 'Both directions' }, { value: 'inbound', label: 'Inbound' }, { value: 'outbound', label: 'Outbound' }]} />
            <Select aria-label="Task type" value={s.ltype || ''} onChange={e => set({ ...keep, ltype: e.target.value })} style={{ width: 220 }}
              options={[{ value: '', label: 'Any task type' }, ...(data?.taskTypes || []).map(t => ({ value: t, label: t }))]} />
            <label style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 12, color: 'var(--text-secondary)' }}>
              <input type="checkbox" checked={s.lfail === '1'} onChange={e => set({ ...keep, lfail: e.target.checked ? '1' : '' })} /> Failed only
            </label>
          </div>
          {!data ? <span className="skeleton" style={{ width: '40%', height: 14 }} /> : !data.items.length ? <Empty title="No log rows">Nothing matches these filters.</Empty> : (
            <div style={{ display: 'grid', gap: 6 }}>
              {data.items.map(m => {
                const inbound = m.direction === 'inbound'
                const Arrow = inbound ? ArrowDownLeft : ArrowUpRight
                const isOpen = open === m.id
                return (
                  <div key={m.id} style={{ border: `1px solid ${m.error_code ? 'rgba(224,108,108,0.35)' : 'var(--border)'}`, borderRadius: 6, background: 'var(--bg-elevated)' }}>
                    <div role="button" tabIndex={0} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : m.id)} onKeyDown={onActivate(() => setOpen(isOpen ? null : m.id))} style={{ display: 'grid', gridTemplateColumns: '16px 18px 1fr 170px 90px 64px', gap: 10, alignItems: 'center', padding: '8px 12px', cursor: 'pointer', fontSize: 12 }}>
                      {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <Arrow size={13} style={{ color: inbound ? C.blue : C.green }} />
                      <span style={{ display: 'grid', gap: 2, minWidth: 0 }}>
                        <span style={{ display: 'flex', gap: 8, alignItems: 'center', minWidth: 0 }}>
                          <span style={{ fontSize: 10, fontWeight: 700, color: inbound ? C.blue : 'var(--accent)', whiteSpace: 'nowrap' }}>{inbound ? `→ ${AUTHORITY}` : `${AUTHORITY} →`}</span>
                          <span style={{ fontWeight: 700, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{taskLabel(m.task_type)}</span>
                          <Mono style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>{m.task_type}</Mono>
                        </span>
                        {(() => { const t = a2aSummary(m.task_type, m.payload, m.summary); return t ? <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: isOpen ? 'normal' : 'nowrap' }}>{t}</span> : null })()}
                      </span>
                      <Mono style={{ color: 'var(--text-muted)', fontSize: 11 }}>{fmtDate(m.created_at)}</Mono>
                      <span>{m.error_code ? <Pill color={C.red} title={m.error_code}>failed</Pill> : <Pill color={!m.status || ['completed', 'delivered'].includes(m.status) ? C.green : C.grey}>{m.status || 'completed'}</Pill>}</span>
                      <span style={{ textAlign: 'right', color: 'var(--text-muted)', fontSize: 11 }}>{fmtMs(m.latency_ms)}</span>
                    </div>
                    {isOpen && (
                      <div style={{ padding: '4px 12px 12px 56px', display: 'grid', gap: 10 }}>
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
                          <Meta label="Audit row id" value={m.id} mono />
                          <Meta label="Change req" value={m.change_request_id} mono />
                          <Meta label="Caller IP" value={m.caller_ip || '—'} />
                          <Meta label="JWT sub" value={m.jwt_sub} mono />
                          <Meta label="Task state" value={m.task_state} />
                          <Meta label="SDK task id" value={m.task_id_a2a} mono />
                          <Meta label="mTLS FP" value={m.client_cert_fingerprint ? `${m.client_cert_fingerprint.slice(0, 4)}…${m.client_cert_fingerprint.slice(-4)}` : '—'} mono />
                          <Meta label="Protocol" value={m.protocol_ver} />
                        </div>
                        {m.error_code && (
                          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '8px 10px', borderRadius: 6, background: 'rgba(224,108,108,0.06)', border: '1px solid rgba(224,108,108,0.25)', fontSize: 11.5 }}>
                            <AlertCircle size={13} style={{ color: C.red }} />
                            <span><b style={{ color: C.red }}>Not delivered</b> · <Mono>{m.error_code}</Mono> · attempts: {m.attempts} · no further automatic retry</span>
                            {role === 'admin'
                              ? <Btn size="sm" icon={RotateCw} onClick={() => resend.mutate(m.id)} disabled={resend.isPending} style={{ marginLeft: 'auto' }}>Resend</Btn>
                              : <span style={{ marginLeft: 'auto', color: 'var(--text-muted)' }}>Only an admin can resend</span>}
                          </div>
                        )}
                        {m.payload && <pre className="id-mono" style={{ fontSize: 11, background: 'var(--bg-base)', border: '1px solid var(--border)', borderRadius: 6, padding: 8, margin: 0, overflow: 'auto', whiteSpace: 'pre', maxHeight: 320 }}>{JSON.stringify(m.payload, null, 2)}</pre>}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {data?.total > 0 && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={(page) => set({ ...keep, page })} />}
        </>
      )}
    </div>
  )
}
