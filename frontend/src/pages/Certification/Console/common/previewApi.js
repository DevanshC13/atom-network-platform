// Copyright 2026 The ATOM Authors
// SPDX-License-Identifier: MIT

// Data layer for the UI (see ./source.js). Mock by default; the functions below have a live implementation.
import * as mock from './mock/previewApi'
import * as live from './live/previewLive'
import { pick } from './source'

export * from './mock/previewApi'
const src = pick(mock, live)

// Certifications and attempts.
export const listCerts = src('listCerts')
export const certOrgIds = src('certOrgIds')
export const getCert = src('getCert')
export const listRuns = src('listRuns')
export const startCertification = src('startCertification')
export const rerunCert = src('rerunCert')
// Dashboard.
export const getStatusBoard = src('getStatusBoard')
export const listAttention = src('listAttention')
// Partners and changes.
export const listBanks = src('listBanks')
export const bankOrgIds = src('bankOrgIds')
export const getBank = src('getBank')
export const getCr = src('getCr')
export const searchBanks = src('searchBanks')
export const searchCrs = src('searchCrs')
export const searchAll = src('searchAll')
// Not connected yet, or partly: see live/previewLive.js.
export const listCases = src('listCases')
export const listGroups = src('listGroups')
export const getCaseEvidence = src('getCaseEvidence')
export const decideTriage = src('decideTriage')
export const decideTriageBulk = src('decideTriageBulk')
export const requestWaiver = src('requestWaiver')
export const decideWaiver = src('decideWaiver')
export const listTxns = src('listTxns')
export const listHops = src('listHops')
export const listA2ALogs = src('listA2ALogs')
export const listActivity = src('listActivity')
export const listReports = src('listReports')
export const getReport = src('getReport')
export const downloadSignoff = src('downloadSignoff')
export const sendSignoff = src('sendSignoff')
export const getConversation = src('getConversation')
export const resolveBlock = src('resolveBlock')
export const resendA2ALog = src('resendA2ALog')
export const listTestCases = src('listTestCases')
export const getTestCase = src('getTestCase')
export const listGroupOptions = src('listGroupOptions')
