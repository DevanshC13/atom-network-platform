// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Plain-language vocabulary shared by the certification console: task labels,
 * statuses and one-line A2A summaries. Raw ids stay available as tooltips so
 * people can match what they see with logs, DB rows and the certification tools.
 */
import { C } from './theme'

/** Plain label for an A2A task type; the raw id stays available as a tooltip. */
export const TASK_LABEL = {
  cert_config_request: 'Setup request', cert_config_submission: 'Bank setup', cert_setup_notification: 'Setup done',
  cert_test_preparation: 'Test data', cert_test_request: 'Run started', cert_case_result: 'Case results', cert_test_response: 'Run results',
  cert_query: 'Message', cert_status_query: 'Status question', cert_waiver_decision: 'Exception decision',
  cert_signoff_notification: 'Sign-off', cert_reset_notice: 'Reset notice', blocker_status_update: 'Blocker update', blocker_resolution: 'Blocker resolved',
  counter_proposal: 'Request', counter_decision: 'Decision', query: 'Message', clarification_response: 'Reply', blocker: 'Blocker', kit_shipped: 'Kit sent', config_approval: 'Setup approval', txn_request: 'Transaction', txn_ack: 'Transaction ack',
  // Rollout lifecycle traffic the live backend carries
  change_communication: 'Kit', change_acknowledgement: 'Kit acknowledged', proposal_acknowledged: 'Kit received',
  milestone_update: 'Progress update', cert_status_update: 'Status update', cert_readiness_declaration: 'Ready for cert',
  round_opened: 'Feedback window opened', round_closed: 'Feedback window closed', negotiation_frozen: 'Terms frozen',
  revision_in_progress: 'Revising the kit', echo: 'Connectivity check',
}
export const taskLabel = (t) => TASK_LABEL[t] || t

/** "1 correction" / "3 corrections" — replaces the "(s)" plurals. */
export const plural = (n, word, many = `${word}s`) => `${Number(n).toLocaleString('en-US')} ${Number(n) === 1 ? word : many}`

/**
 * Assignment status → label. Labels are the platform's existing status names
 * (team review, iteration 2); renaming or bucketing them is a later decision.
 * Key order is pipeline order.
 */
export const PLAIN_STATUS = {
  assigned:                { label: 'Assigned', color: C.grey,       stage: 'prep' },
  received:                { label: 'Received', color: C.grey,       stage: 'prep' },
  accepted:                { label: 'Accepted', color: C.grey,       stage: 'prep' },
  applied:                 { label: 'Applied', color: C.blue,        stage: 'prep' },
  tested:                  { label: 'Tested', color: C.blue,         stage: 'prep' },
  ready_for_certification: { label: 'Ready for cert', color: C.blue, stage: 'ready' },
  certifying:              { label: 'Certifying', color: C.amber,    stage: 'testing' },
  certified:               { label: 'Certified', color: C.cyan,      stage: 'certified' },
  ready_for_production:    { label: 'Ready for prod', color: C.green, stage: 'signed' },
  in_production:           { label: 'In production', color: C.emerald, stage: 'live' },
  withdrawn:               { label: 'Withdrawn', color: C.grey,      stage: 'withdrawn' },
}

export const FLAG_LABEL = {
  blocked:        { label: 'Blocked', color: C.rose, tech: 'blocked' },
  negotiating:    { label: 'In discussion with bank', color: C.purple, tech: 'negotiating' },
  triage_pending: { label: 'AI check to confirm', color: C.amber, tech: 'triage_pending' },
  stalled:        { label: 'Stalled > 7 days', color: C.amber, tech: 'stalled' },
}

export const TRIAGE_LABEL = {
  partner_code_bug: { label: "Bank's code", color: C.red },
  test_case_issue:  { label: 'Test case', color: C.amber },
  env_issue:        { label: 'Environment', color: C.purple },
}
/** The AI check's verdict for display; a verdict the console does not know reads as itself, never a crash. */
export const triageLabel = (verdict) => TRIAGE_LABEL[verdict] || { label: verdict ? String(verdict).replace(/_/g, ' ') : 'Unknown', color: C.grey }

export const WAIVER_LABEL = {
  pending_po:   { label: 'Waiting on Product Owner', color: C.amber },
  pending_risk: { label: 'Waiting on Risk', color: C.amber },
  approved:     { label: 'Accepted', color: C.purple },
  rejected:     { label: 'Rejected', color: C.red },
}

/** Needs-attention kinds. `roles` = who can act on it (admin can act on everything). */
export const ATTENTION_KIND = {
  config_approval: { label: 'Bank setup to approve', short: 'Setup to approve', color: C.blue,   roles: ['operator'] },
  failure_check:   { label: 'AI checks to confirm', short: 'AI checks', color: C.amber, roles: ['operator'] },
  waiver_po:       { label: 'Exceptions waiting on Product Owner', short: 'Exceptions · PO', color: C.purple, roles: ['po'] },
  waiver_risk:     { label: 'Exceptions waiting on Risk', short: 'Exceptions · Risk', color: C.purple, roles: ['risk'] },
  bank_reply:      { label: 'Bank replied', short: 'Bank replies', color: C.cyan, roles: ['operator'] },
  blocked:         { label: 'Blocked', short: 'Blocked', color: C.rose,   roles: ['operator'] },
  stalled:         { label: 'Stalled for over 7 days', short: 'Stalled', color: C.amber, roles: ['operator'] },
  signoff_ready:   { label: 'Ready for sign-off', short: 'Sign-off ready', color: C.green, roles: ['operator'] },
}

/** The automated chain as /internal/cert-a2a/flow-state reports it. */
export const FLOW_STEPS = [
  { key: 'config_requested', label: 'Setup requested', tech: 'cert_config_request' },
  { key: 'config_submitted', label: 'Bank sent setup', tech: 'cert_config_submission' },
  { key: 'config_approved',  label: 'Setup approved', tech: 'approvals (HITL)' },
  { key: 'provisioned',      label: 'Environment ready', tech: 'provisioning' },
  { key: 'setup_sent',       label: 'Bank told to start', tech: 'cert_setup_notification' },
  { key: 'test_data',        label: 'Test data received', tech: 'cert_test_preparation' },
  { key: 'running',          label: 'Cases running', tech: 'run' },
  { key: 'results_sent',     label: 'Results shared', tech: 'cert_test_response' },
  { key: 'signed_off',       label: 'Signed off', tech: 'cert_signoff_notification' },
]

/** One readable line from an A2A payload — what the CR dashboard's log left to the raw JSON. */
const _d = (v) => { const t = Date.parse(v); return Number.isNaN(t) ? v : new Date(t).toLocaleString('en-US', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) }
const _h = (v) => String(v ?? '').replace(/_/g, ' ').toLowerCase()
const A2A_SUMMARY = {
  clarification_response: p => p.response && `${p.message_kind === 'NOTE' ? 'Note' : 'Reply'}: ${p.response}`,
  query: p => p.message || p.question,
  cert_query: p => p.message || p.question,
  counter_proposal: p => p.justification || p.message,
  blocker_status_update: p => [p.status && _h(p.status), p.notes].filter(Boolean).join(' · '),
  blocker_resolution: p => p.resolution_text && `Resolved: ${p.resolution_text}`,
  change_communication: p => p.kit_version && `Kit v${p.kit_version}${p.revision_summary ? ` — ${p.revision_summary}` : ''}`,
  proposal_acknowledged: p => [`Kit v${p.version_received ?? '?'} received`, Array.isArray(p.kit_files_verified) && `${p.kit_files_verified.length} files verified`].filter(Boolean).join(' · '),
  change_acknowledgement: p => [p.decision && `Decision: ${_h(p.decision)}`, p.version_accepted && `kit v${p.version_accepted}`, p.accepted_by?.name && `by ${p.accepted_by.name}`].filter(Boolean).join(' · '),
  milestone_update: p => [p.milestone && `${_h(p.milestone)} ${_h(p.state || 'updated')}`, p.next_milestone && `next: ${_h(p.next_milestone)}`, p.risks?.length && `${p.risks.length} risk(s)`].filter(Boolean).join(' · '),
  cert_status_update: p => [p.status && `Status: ${_h(p.status)}`, p.role && `role ${p.role}`, p.test_data && Object.keys(p.test_data).length && `test data: ${Object.entries(p.test_data).map(([k, v]) => `${k}=${v}`).join(', ')}`].filter(Boolean).join(' · '),
  round_opened: p => [`Round ${p.round_number}${p.max_rounds ? ` of ${p.max_rounds}` : ''} opened`, p.kit_version && `kit v${p.kit_version}`, p.deadline_at && `closes ${_d(p.deadline_at)}`].filter(Boolean).join(' · '),
  round_closed: p => [`Round ${p.round_number} closed`, p.close_reason && _h(p.close_reason)].filter(Boolean).join(' · '),
  revision_in_progress: p => p.in_progress ? `Preparing kit v${p.target_version}` : `Kit v${p.target_version} revision finished`,
  negotiation_frozen: p => ['Terms frozen', p.reason && _h(p.reason)].filter(Boolean).join(' · '),
  cert_config_request: p => [`Setup requested (${_h(p.mode || 'initial')})`, p.required_fields?.length && `${p.required_fields.length} fields`, p.respond_by && `reply by ${_d(p.respond_by)}`].filter(Boolean).join(' · '),
  cert_test_response: p => [`${p.passed ?? 0} passed · ${p.failed ?? 0} failed${p.skipped ? ` · ${p.skipped} skipped` : ''}`, p.feature_name, p.mock && 'reported by the bank demo (mock)'].filter(Boolean).join(' · '),
}
export function a2aSummary(task, payload, text) {
  if (text) return text
  const p = payload || {}
  const s = A2A_SUMMARY[task]?.(p)
  if (s) return s
  const flat = Object.entries(p).filter(([k, v]) => v != null && v !== '' && typeof v !== 'object' && !/(_id|^id|_at)$/.test(k))
  return flat.slice(0, 4).map(([k, v]) => `${_h(k)}: ${v}`).join(' · ')
}
