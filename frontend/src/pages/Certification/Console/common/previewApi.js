// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Data layer for the UI (see ./source.js). Mock by default; the functions below have a live implementation.
import * as mock from './mock/previewApi'
import * as live from './live/previewLive'
import { pick } from './source'

export * from './mock/previewApi'
const src = pick(mock, live)

export const resendA2ALog = src('resendA2ALog')
