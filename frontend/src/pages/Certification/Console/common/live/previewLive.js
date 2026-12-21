// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/** Live implementation of the ../previewApi functions that have a backend today. */
import api from './http'

/** Resend one logged A2A message (admin only on the backend). */
export const resendA2ALog = (_cflowId, id) => api.post(`/admin/a2a-logs/${encodeURIComponent(id)}/resend`).then(() => ({ ok: true }))
