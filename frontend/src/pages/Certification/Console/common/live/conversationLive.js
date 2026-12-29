// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live implementation of ../conversationApi — /api/cert-console/conversations*.
 * Same names, arguments and return shapes as ../mock/conversationApi.js.
 *
 * "Unread" is per person: the server returns when the partner last wrote (lastBankAt); opening a
 * conversation stores the time here, under the signed-in user. Nothing on the server records reading.
 */
import api from './http'
import { taskLabel } from '../glossary'
import { useAuthStore } from '../../../../../store/useStore'

const base = '/cert-console/conversations'
const enc = encodeURIComponent
const seenKey = () => `cert_console_seen:${useAuthStore.getState().user?.id || 'anon'}`
const seen = () => { try { return JSON.parse(localStorage.getItem(seenKey())) || {} } catch { return {} } }

export function markSeen(id) {
  localStorage.setItem(seenKey(), JSON.stringify({ ...seen(), [id]: new Date().toISOString() }))
}

export async function listConversations(f = {}) {
  const { data } = await api.get(base, { params: f })
  const s = seen()
  return { ...data, items: data.items.map(r => ({ ...r, last: r.last.agent ? { ...r.last, text: taskLabel(r.last.text) } : r.last, unread: r.waiting && !!r.lastBankAt && (!s[r.id] || r.lastBankAt > s[r.id]) })) }
}

export async function getConversation(id) {
  const { data } = await api.get(`${base}/${enc(id)}`)
  return { ...data, messages: data.messages.map(m => (m.agent ? { ...m, title: taskLabel(m.task) } : m)) }
}

/** A reply to a partner question answers it; anything else is a note. With `decision` (accept | counter | reject) it decides the bank's ask replied to. */
export async function sendMessage(id, { text, channel = 'negotiation', replyTo = null, decision = null }) {
  const { data } = await api.post(`${base}/${enc(id)}/messages`, { text, channel, replyTo, decision })
  markSeen(id)
  return data
}

/** "Mark as handled": clears the wait the partner's last message started; nothing is sent to the partner. */
export async function markHandled(id) {
  const { data } = await api.post(`${base}/${enc(id)}/handled`)
  return data
}

// A sent message's state is its A2A task's (delivered | failed | queued | sent, null when no task matched).
// There is no resend from the chat: failed deliveries are resent from A2A traffic.
export async function retryMessage() { throw new Error('Resend failed deliveries from A2A traffic') }

/** Up to three cited drafts for one partner message; `n` asks for a different set (Regenerate). */
export async function suggestReplies(id, msgId, n = 0) {
  const { data } = await api.get(`${base}/${enc(id)}/suggestions`, { params: { msgId, n } })
  return data
}

/** The old ?t=<certification id> links: a live certification id is its conversation id. */
export const conversationIdFromCflow = (id) => id || null
