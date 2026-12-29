// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Data layer for the UI (see ./source.js). Mock by default; the functions below have a live implementation.
import * as mock from './mock/conversationApi'
import * as live from './live/conversationLive'
import { pick } from './source'

export * from './mock/conversationApi'
const src = pick(mock, live)

export const listConversations = src('listConversations')
export const getConversation = src('getConversation')
export const sendMessage = src('sendMessage')
export const markHandled = src('markHandled')
export const markSeen = src('markSeen')
export const retryMessage = src('retryMessage')
export const suggestReplies = src('suggestReplies')
export const conversationIdFromCflow = src('conversationIdFromCflow')
