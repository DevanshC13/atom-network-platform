// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * The app's axios client, with FastAPI's `detail` as the error message. The console shows
 * error.message (the mock rejects with readable text); axios's own reads "Request failed with status code 409".
 */
import api from '../../../../../services/api'

function readable(e) {
  const d = e?.response?.data?.detail
  if (d) e.message = typeof d === 'string' ? d : Array.isArray(d) ? d.map(x => x.msg || String(x)).join('; ') : JSON.stringify(d)
  throw e
}

export default {
  get: (...a) => api.get(...a).catch(readable),
  post: (...a) => api.post(...a).catch(readable),
  put: (...a) => api.put(...a).catch(readable),
  patch: (...a) => api.patch(...a).catch(readable),
  delete: (...a) => api.delete(...a).catch(readable),
}
