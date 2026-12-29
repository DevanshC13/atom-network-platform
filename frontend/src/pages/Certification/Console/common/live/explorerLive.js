// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * Live Explorer › By change: /cert-console/crs (each change's certification roll-up) joined with
 * /cert-console/rollouts (every change in Partner rollout), the same join the mock makes.
 */
import api from './http'
import { combineChanges, changeOptions as optionsFrom } from '../mock/explorerApi'

const get = (url, params) => api.get(url, { params }).then(r => r.data)

async function allRollouts() {
  const first = await get('/cert-console/rollouts', { page: 1, pageSize: 100 })
  let items = first.items
  for (let page = 2; items.length < first.total; page++) {
    const next = await get('/cert-console/rollouts', { page, pageSize: 100 })
    if (!next.items.length) break
    items = items.concat(next.items)
  }
  return items
}

export async function listChanges(f = {}) {
  const [crs, ros] = await Promise.all([get('/cert-console/crs'), allRollouts()])
  return combineChanges(crs, ros, f)
}

export const changeOptions = () => optionsFrom(listChanges)
