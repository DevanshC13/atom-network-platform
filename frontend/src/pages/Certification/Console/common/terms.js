// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

/**
 * What this deployment calls its certification body, in the three forms the console needs.
 * Derived from the shared label catalogue (`role.authority`, default "the authority"), so a
 * deployment that overrides it through VITE_LABEL_OVERRIDES sees its own name here too.
 */
import { t } from '../../../../strings'

const the = t('role.authority')
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1)

/** Mid-sentence: "…waiting on the authority". */
export const authority = the
/** Sentence start: "The authority sent…". */
export const Authority = cap(the)
/** Bare name for chips, column values and bylines: "Authority". */
export const AUTHORITY = cap(the.replace(/^the\s+/i, ''))
