// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Data layer for the UI (see ./source.js). Mock by default; live in live mode.
import * as mock from './mock/explorerApi'
import * as live from './live/explorerLive'
import { pick } from './source'

const src = pick(mock, live)
export const listChanges = src('listChanges')
export const changeOptions = src('changeOptions')
