// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Data layer for the UI (see ./source.js). Mock by default; the functions below have a live implementation.
import * as mock from './mock/rolloutApi'
import * as live from './live/rolloutLive'
import { pick } from './source'

export * from './mock/rolloutApi'
const src = pick(mock, live)

// Index, header, Partners tab and Dashboard needs, round, rules, send kit.
export const rolloutNeeds = src('rolloutNeeds')
export const listRollouts = src('listRollouts')
export const getRollout = src('getRollout')
export const listRolloutPartners = src('listRolloutPartners')
export const continueRound = src('continueRound')
export const closeRound = src('closeRound')
export const removePartner = src('removePartner')
// Negotiation and Kit tabs: /api/cert-console.
export const listRequests = src('listRequests')
export const decideRequest = src('decideRequest')
export const answerQuestion = src('answerQuestion')
export const getKitOverview = src('getKitOverview')
export const getDecisions = src('getDecisions')
export const getRules = src('getRules')
export const updateRule = src('updateRule')
export const deleteRule = src('deleteRule')
export const addRule = src('addRule')
export const generateRules = src('generateRules')
export const startShip = src('startShip')
export const getShipJob = src('getShipJob')
// Communicate: kit items and the partner directory.
export const getShipManifest = src('getShipManifest')
export const searchPartners = src('searchPartners')
export const browsePartners = src('browsePartners')
export const matchingPartnerIds = src('matchingPartnerIds')
export const directoryCounts = src('directoryCounts')
export const resolvePartnerList = src('resolvePartnerList')
export const selectionSummary = src('selectionSummary')
export const pickedPartners = src('pickedPartners')
