import crypto from 'node:crypto'
import { Types } from 'mongoose'
import { AuthCredentialDocument, AuthCredentialModel } from '../models/AuthCredential'
import { CheckResultModel } from '../models/CheckResult'
import {
  EndpointDocument,
  EndpointModel,
  StoredEndpointAuth,
  StoredEndpointHeader,
  StoredFormDataField,
  StoredRequestBody,
  StoredUrlEncodedField,
} from '../models/Endpoint'
import { IncidentModel } from '../models/Incident'
import { FailureAnalysisModel } from '../models/FailureAnalysis'
import {
  CheckExecutionResult,
  ResolvedRequestBody,
  TestRefreshResult,
  TokenResponseMapping,
} from '../types/monitoring'
import { decryptSecret, encryptSecret, isSensitiveHeaderName } from '../utils/crypto'
import { NotFoundError, ValidationError } from '../utils/errors'
import { logger, redactSecrets } from '../utils/logger'
import {
  MAX_REQUEST_BODY_BYTES,
  calculateResolvedPayloadBytes,
  decodeBase64Payload,
  mapLegacyFieldsToRequestBody,
  mapRequestBodyToLegacySummary,
  sanitizeFileName,
  validateMultipartContentTypeHeader,
} from '../utils/requestBody'
import { DnsLookupFn, defaultDnsLookup, validateAndResolveTargetUrl } from '../utils/ssrf'
import {
  CreateEndpointInput,
  RequestBodyInput,
  TestConnectionInput,
  TestRefreshInput,
  UpdateEndpointInput,
} from '../validators/endpointValidator'
import {
  AuthTokenService,
  ReauthorizationRequiredError,
  TransientTokenRefreshError,
} from './authTokenService'
import {
  EndpointResponseDTO,
  decryptRequestBodyForExecution,
  serializeEndpoint,
} from './endpointSerializer'
import { executeHttpCheck } from './httpCheckService'
import {
  MonitoringSchedulerAdapter,
  removeEndpointSchedule,
  syncEndpointSchedule,
} from './schedulerService'

export interface EndpointStatsSummary {
  totalChecks: number
  successRatePercent: number | null
  avgResponseTimeMs: number | null
}

export interface EnrichedEndpointDTO extends EndpointResponseDTO {
  stats: EndpointStatsSummary
}

interface EndpointHeaderInput {
  name: string
  value: string
  isSecret: boolean
  keepExisting: boolean
}

function buildStoredHeaders(
  inputs: EndpointHeaderInput[],
  existingHeaders: StoredEndpointHeader[],
  encryptionKey: Buffer,
): StoredEndpointHeader[] {
  const existingByName = new Map<string, StoredEndpointHeader>()
  for (const existing of existingHeaders) {
    existingByName.set(existing.name.toLowerCase(), existing)
  }

  const seenNames = new Set<string>()
  const stored: StoredEndpointHeader[] = []

  for (const item of inputs) {
    const trimmedName = item.name.trim()
    const lowerName = trimmedName.toLowerCase()
    if (seenNames.has(lowerName)) {
      throw new ValidationError(`Duplicate header name "${trimmedName}"`)
    }
    seenNames.add(lowerName)

    const existing = existingByName.get(lowerName)
    const isSecret = Boolean(item.isSecret || isSensitiveHeaderName(trimmedName))

    if (item.keepExisting && existing && !item.value) {
      stored.push({
        name: trimmedName,
        encryptedValue: existing.encryptedValue,
        isSecret: existing.isSecret || isSecret,
      })
      continue
    }

    stored.push({
      name: trimmedName,
      encryptedValue: encryptSecret(item.value ?? '', encryptionKey),
      isSecret,
    })
  }

  return stored
}

function buildStoredRequestBody(
  input: RequestBodyInput,
  existingBody: StoredRequestBody | null | undefined,
  encryptionKey: Buffer,
): StoredRequestBody {
  let stored: StoredRequestBody

  if (input.mode === 'none') {
    stored = { mode: 'none' }
  } else if (input.mode === 'raw') {
    stored = {
      mode: 'raw',
      raw: {
        subtype: input.raw.subtype,
        contentType: input.raw.contentType?.trim() ?? '',
        content: input.raw.content ?? '',
      },
    }
  } else if (input.mode === 'form_data') {
    const existingFields = existingBody?.formData ?? []
    const existingById = new Map(existingFields.map((f) => [f.id, f]))
    const formData: StoredFormDataField[] = input.formData.map((item) => {
      const id = item.id?.trim() || crypto.randomUUID()
      const existing =
        existingById.get(id) ??
        existingFields.find((f) => f.key === item.key.trim() && f.type === item.type)

      if (item.type === 'text') {
        if (item.keepExisting && !item.value) {
          if (!existing || existing.type !== 'text' || !existing.encryptedValue) {
            throw new ValidationError(`Saved value for form-data field "${item.key}" was not found`)
          }
          return {
            id,
            key: item.key.trim(),
            type: 'text',
            isSecret: Boolean(item.isSecret || existing.isSecret),
            encryptedValue: existing.encryptedValue,
          }
        }
        return {
          id,
          key: item.key.trim(),
          type: 'text',
          isSecret: Boolean(item.isSecret),
          encryptedValue: encryptSecret(item.value ?? '', encryptionKey),
        }
      }

      if (item.keepExisting && !item.dataBase64) {
        if (!existing || existing.type !== 'file' || !existing.encryptedData) {
          throw new ValidationError(`Saved file for form-data field "${item.key}" was not found`)
        }
        return {
          id,
          key: item.key.trim(),
          type: 'file',
          isSecret: Boolean(item.isSecret || existing.isSecret),
          fileName: sanitizeFileName(item.fileName || existing.fileName || 'file'),
          contentType: item.contentType?.trim() || existing.contentType || 'application/octet-stream',
          sizeBytes: existing.sizeBytes ?? 0,
          encryptedData: existing.encryptedData,
        }
      }

      const decoded = decodeBase64Payload(item.dataBase64 ?? '')
      return {
        id,
        key: item.key.trim(),
        type: 'file',
        isSecret: Boolean(item.isSecret),
        fileName: sanitizeFileName(item.fileName || 'file'),
        contentType: item.contentType?.trim() || 'application/octet-stream',
        sizeBytes: decoded.byteLength,
        encryptedData: encryptSecret(decoded.toString('base64'), encryptionKey),
      }
    })
    stored = { mode: 'form_data', formData }
  } else if (input.mode === 'urlencoded') {
    const existingFields = existingBody?.urlencoded ?? []
    const existingById = new Map(existingFields.map((f) => [f.id, f]))
    const urlencoded: StoredUrlEncodedField[] = input.urlencoded.map((item) => {
      const id = item.id?.trim() || crypto.randomUUID()
      const existing =
        existingById.get(id) ?? existingFields.find((f) => f.key === item.key.trim())
      if (item.keepExisting && !item.value) {
        if (!existing || !existing.encryptedValue) {
          throw new ValidationError(`Saved value for form field "${item.key}" was not found`)
        }
        return {
          id,
          key: item.key.trim(),
          isSecret: Boolean(item.isSecret || existing.isSecret),
          encryptedValue: existing.encryptedValue,
        }
      }
      return {
        id,
        key: item.key.trim(),
        isSecret: Boolean(item.isSecret),
        encryptedValue: encryptSecret(item.value ?? '', encryptionKey),
      }
    })
    stored = { mode: 'urlencoded', urlencoded }
  } else {
    if (!input.binary) {
      stored = { mode: 'binary', binary: null }
    } else if (input.binary.keepExisting && !input.binary.dataBase64) {
      const existingBinary = existingBody?.binary
      if (!existingBinary || !existingBinary.encryptedData) {
        throw new ValidationError('Saved binary file payload was not found')
      }
      stored = {
        mode: 'binary',
        binary: {
          fileName: sanitizeFileName(input.binary.fileName || existingBinary.fileName),
          contentType:
            input.binary.contentType?.trim() || existingBinary.contentType || 'application/octet-stream',
          sizeBytes: existingBinary.sizeBytes,
          isSecret: Boolean(input.binary.isSecret || existingBinary.isSecret),
          encryptedData: existingBinary.encryptedData,
        },
      }
    } else {
      const decoded = decodeBase64Payload(input.binary.dataBase64 ?? '')
      stored = {
        mode: 'binary',
        binary: {
          fileName: sanitizeFileName(input.binary.fileName || 'file'),
          contentType: input.binary.contentType?.trim() || 'application/octet-stream',
          sizeBytes: decoded.byteLength,
          isSecret: Boolean(input.binary.isSecret),
          encryptedData: encryptSecret(decoded.toString('base64'), encryptionKey),
        },
      }
    }
  }

  const { requestBody: resolved } = decryptRequestBodyForExecution(
    { requestBody: stored },
    encryptionKey,
  )
  if (resolved && calculateResolvedPayloadBytes(resolved) > MAX_REQUEST_BODY_BYTES) {
    throw new ValidationError('Combined request body payload must be at most 64 KB')
  }

  return stored
}

function resolveRequestBodyInputFromPayload(
  input: {
    body?: string
    bodyFormat?: 'none' | 'json' | 'text' | 'urlencoded'
    requestBody?: RequestBodyInput
  },
): RequestBodyInput {
  if (input.requestBody) {
    return input.requestBody
  }
  return mapLegacyFieldsToRequestBody(input.body ?? '', input.bodyFormat ?? 'none')
}

async function fetchStatsForEndpoints(
  workspaceId: Types.ObjectId,
  endpointIds: Types.ObjectId[],
): Promise<Map<string, EndpointStatsSummary>> {
  const map = new Map<string, EndpointStatsSummary>()
  if (endpointIds.length === 0) return map

  const rows = await CheckResultModel.aggregate<{
    _id: Types.ObjectId
    totalChecks: number
    successfulChecks: number
    avgResponseTimeMs: number | null
  }>([
    { $match: { workspaceId, endpointId: { $in: endpointIds } } },
    {
      $group: {
        _id: '$endpointId',
        totalChecks: { $sum: 1 },
        successfulChecks: {
          $sum: {
            $cond: [{ $ne: ['$outcome', 'failed'] }, 1, 0],
          },
        },
        avgResponseTimeMs: {
          $avg: {
            $cond: [{ $ne: ['$responseTimeMs', null] }, '$responseTimeMs', null],
          },
        },
      },
    },
  ])

  for (const row of rows) {
    const successRatePercent =
      row.totalChecks > 0 ? Number(((row.successfulChecks / row.totalChecks) * 100).toFixed(2)) : null
    map.set(String(row._id), {
      totalChecks: row.totalChecks,
      successRatePercent,
      avgResponseTimeMs: row.avgResponseTimeMs !== null ? Math.round(row.avgResponseTimeMs) : null,
    })
  }

  return map
}

function attachStats(dto: EndpointResponseDTO, statsMap: Map<string, EndpointStatsSummary>): EnrichedEndpointDTO {
  return {
    ...dto,
    stats: statsMap.get(dto.id) ?? {
      totalChecks: 0,
      successRatePercent: null,
      avgResponseTimeMs: null,
    },
  }
}

function setAuthorizationHeader(
  headers: Record<string, string>,
  bearerToken: string,
  tokenType = 'Bearer',
): Record<string, string> {
  const next: Record<string, string> = {}
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === 'authorization') continue
    next[key] = value
  }
  next.Authorization = `${tokenType || 'Bearer'} ${bearerToken}`
  return next
}

function normalizeStoredMapping(
  mapping: TokenResponseMapping | null | undefined,
): TokenResponseMapping | null {
  if (!mapping) return null
  return {
    accessTokenPath: mapping.accessTokenPath.trim(),
    refreshTokenPath: mapping.refreshTokenPath?.trim() || null,
    expiresInPath: mapping.expiresInPath?.trim() || null,
    tokenTypePath: mapping.tokenTypePath?.trim() || null,
  }
}

function mappingsEqual(
  a: TokenResponseMapping | null | undefined,
  b: TokenResponseMapping | null | undefined,
): boolean {
  const normA = normalizeStoredMapping(a)
  const normB = normalizeStoredMapping(b)
  if (normA === null && normB === null) return true
  if (normA === null || normB === null) return false
  return (
    normA.accessTokenPath === normB.accessTokenPath &&
    normA.refreshTokenPath === normB.refreshTokenPath &&
    normA.expiresInPath === normB.expiresInPath &&
    normA.tokenTypePath === normB.tokenTypePath
  )
}

async function loadCredentialsMap(
  workspaceId: Types.ObjectId,
  docs: EndpointDocument[],
): Promise<Map<string, AuthCredentialDocument>> {
  const credentialIds = docs
    .map((doc) => doc.auth?.credentialId)
    .filter((id): id is Types.ObjectId => Boolean(id))
  if (credentialIds.length === 0) {
    return new Map()
  }
  const credentials = await AuthCredentialModel.find({
    workspaceId,
    _id: { $in: credentialIds },
  })
  return new Map(credentials.map((cred) => [String(cred._id), cred]))
}

export class EndpointService {
  private readonly authTokenService: AuthTokenService

  constructor(
    private readonly scheduler: MonitoringSchedulerAdapter,
    private readonly encryptionKey: Buffer,
    private readonly dnsLookup: DnsLookupFn = defaultDnsLookup,
    authTokenService?: AuthTokenService,
  ) {
    this.authTokenService =
      authTokenService ?? new AuthTokenService(encryptionKey, { dnsLookup: this.dnsLookup })
  }

  private async cleanupUnusedCredential(
    workspaceId: Types.ObjectId,
    credentialId: Types.ObjectId | null | undefined,
    excludeEndpointId: Types.ObjectId,
  ): Promise<void> {
    if (!credentialId) return
    const refs = await EndpointModel.countDocuments({
      workspaceId,
      'auth.credentialId': credentialId,
      _id: { $ne: excludeEndpointId },
    })
    if (refs === 0) {
      await AuthCredentialModel.deleteOne({ _id: credentialId, workspaceId }).catch(() => undefined)
    }
  }

  async listEndpoints(
    workspaceId: string,
    filters: {
      search?: string
      method?: string
      status?: string
    },
  ): Promise<EnrichedEndpointDTO[]> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const query: Record<string, unknown> = { workspaceId: workspaceObjId }

    if (filters.search) {
      const escaped = filters.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      query.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { url: { $regex: escaped, $options: 'i' } },
      ]
    }

    if (filters.method && filters.method !== 'ALL') {
      query.method = filters.method
    }

    if (filters.status && filters.status !== 'ALL') {
      if (filters.status === 'paused') {
        query.enabled = false
      } else {
        query.enabled = true
        query['latestCheck.status'] = filters.status
      }
    }

    const docs = await EndpointModel.find(query).sort({ createdAt: -1 })
    const [statsMap, credentialsMap] = await Promise.all([
      fetchStatsForEndpoints(
        workspaceObjId,
        docs.map((doc) => doc._id as Types.ObjectId),
      ),
      loadCredentialsMap(workspaceObjId, docs),
    ])
    return docs.map((doc) =>
      attachStats(serializeEndpoint(doc, this.encryptionKey, credentialsMap), statsMap),
    )
  }

  async getEndpointById(workspaceId: string, id: string): Promise<EnrichedEndpointDTO> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const doc = await EndpointModel.findOne({ _id: id, workspaceId: workspaceObjId })
    if (!doc) {
      throw new NotFoundError('Endpoint not found')
    }
    const [statsMap, credentialsMap] = await Promise.all([
      fetchStatsForEndpoints(workspaceObjId, [doc._id as Types.ObjectId]),
      loadCredentialsMap(workspaceObjId, [doc]),
    ])
    return attachStats(serializeEndpoint(doc, this.encryptionKey, credentialsMap), statsMap)
  }

  async createEndpoint(workspaceId: string, input: CreateEndpointInput): Promise<EnrichedEndpointDTO> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    await validateAndResolveTargetUrl(input.url, this.dnsLookup)

    const storedHeaders = buildStoredHeaders(input.headers, [], this.encryptionKey)
    const requestBodyInput = resolveRequestBodyInputFromPayload(input)
    if (requestBodyInput.mode === 'form_data') {
      validateMultipartContentTypeHeader(input.headers)
    }
    const storedRequestBody = buildStoredRequestBody(requestBodyInput, null, this.encryptionKey)
    const legacySummary = input.requestBody
      ? mapRequestBodyToLegacySummary(input.requestBody)
      : { body: input.body, bodyFormat: input.bodyFormat }
    const authInput = input.auth ?? { mode: 'none' as const }
    let storedAuth: StoredEndpointAuth = {
      mode: 'none',
      encryptedBearerToken: null,
      credentialId: null,
    }
    let createdCredential: AuthCredentialDocument | null = null

    if (authInput.mode === 'static_bearer') {
      if (authInput.keepExisting || !authInput.bearerToken.trim()) {
        throw new ValidationError('Bearer token is required when static bearer auth is selected')
      }
      storedAuth = {
        mode: 'static_bearer',
        encryptedBearerToken: encryptSecret(authInput.bearerToken, this.encryptionKey),
        credentialId: null,
      }
    } else if (authInput.mode === 'refresh_token') {
      if (authInput.keepExistingRefreshToken || !authInput.refreshToken.trim()) {
        throw new ValidationError('Refresh token is required when refreshable bearer auth is selected')
      }
      await validateAndResolveTargetUrl(authInput.tokenUrl, this.dnsLookup)

      const refreshProtocol = authInput.refreshProtocol ?? 'oauth2_form'
      const encryptedClientSecret =
        refreshProtocol === 'oauth2_form' &&
        !authInput.clearClientSecret &&
        authInput.clientSecret.length > 0
          ? encryptSecret(authInput.clientSecret, this.encryptionKey)
          : null

      createdCredential = await AuthCredentialModel.create({
        workspaceId: workspaceObjId,
        refreshProtocol,
        responseMapping: normalizeStoredMapping(authInput.responseMapping),
        tokenUrl: authInput.tokenUrl,
        clientId: refreshProtocol === 'oauth2_form' ? authInput.clientId ?? '' : '',
        encryptedClientSecret,
        encryptedRefreshToken: encryptSecret(authInput.refreshToken, this.encryptionKey),
        encryptedAccessToken: null,
        accessTokenExpiresAt: null,
        accessTokenTtlMs: null,
        refreshTokenExpiresAt: authInput.refreshTokenExpiresAt
          ? new Date(authInput.refreshTokenExpiresAt)
          : null,
        status: 'ready',
        lastRefreshedAt: null,
        lastError: null,
        lastErrorType: null,
        tokenVersion: 0,
      })

      storedAuth = {
        mode: 'refresh_token',
        encryptedBearerToken: null,
        credentialId: createdCredential._id as Types.ObjectId,
      }
    }

    let created: EndpointDocument
    try {
      created = await EndpointModel.create({
        workspaceId: workspaceObjId,
        name: input.name,
        url: input.url,
        method: input.method,
        headers: storedHeaders,
        auth: storedAuth,
        body: legacySummary.body,
        bodyFormat: legacySummary.bodyFormat,
        requestBody: storedRequestBody,
        expectedStatusCode: input.expectedStatusCode,
        timeoutMs: input.timeoutMs,
        responseTimeThresholdMs: input.responseTimeThresholdMs,
        intervalMinutes: input.intervalMinutes,
        enabled: input.enabled,
        consecutiveFailures: 0,
        latestCheck: {
          status: 'pending',
          checkedAt: null,
          statusCode: null,
          responseTimeMs: null,
          error: null,
          errorCategory: null,
        },
      })
    } catch (error) {
      if (createdCredential) {
        await AuthCredentialModel.deleteOne({ _id: createdCredential._id }).catch(() => undefined)
      }
      throw error
    }

    try {
      await syncEndpointSchedule(
        {
          id: String(created._id),
          intervalMinutes: created.intervalMinutes,
          enabled: created.enabled,
        },
        this.scheduler,
        { triggerImmediate: created.enabled },
      )
    } catch (error) {
      await EndpointModel.deleteOne({ _id: created._id }).catch(() => undefined)
      if (createdCredential) {
        await AuthCredentialModel.deleteOne({ _id: createdCredential._id }).catch(() => undefined)
      }
      throw error
    }

    const credentialsMap = createdCredential
      ? new Map([[String(createdCredential._id), createdCredential]])
      : undefined
    return attachStats(serializeEndpoint(created, this.encryptionKey, credentialsMap), new Map())
  }

  async updateEndpoint(
    workspaceId: string,
    id: string,
    input: UpdateEndpointInput,
  ): Promise<EnrichedEndpointDTO> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const existing = await EndpointModel.findOne({ _id: id, workspaceId: workspaceObjId })
    if (!existing) {
      throw new NotFoundError('Endpoint not found')
    }

    if (input.url !== undefined) {
      await validateAndResolveTargetUrl(input.url, this.dnsLookup)
      existing.url = input.url
    }
    if (input.name !== undefined) existing.name = input.name
    if (input.method !== undefined) existing.method = input.method
    if (input.headers !== undefined) {
      existing.headers = buildStoredHeaders(input.headers, existing.headers, this.encryptionKey)
    }
    if (input.requestBody !== undefined) {
      const storedRequestBody = buildStoredRequestBody(
        input.requestBody,
        existing.requestBody,
        this.encryptionKey,
      )
      existing.requestBody = storedRequestBody
      const legacySummary = mapRequestBodyToLegacySummary(input.requestBody)
      existing.body = legacySummary.body
      existing.bodyFormat = legacySummary.bodyFormat
    } else if (input.body !== undefined || input.bodyFormat !== undefined) {
      if (input.body !== undefined) existing.body = input.body
      if (input.bodyFormat !== undefined) existing.bodyFormat = input.bodyFormat
      const mapped = mapLegacyFieldsToRequestBody(existing.body, existing.bodyFormat)
      existing.requestBody = buildStoredRequestBody(mapped, existing.requestBody, this.encryptionKey)
    }

    const effectiveBodyMode = existing.requestBody?.mode ?? (existing.bodyFormat === 'none' ? 'none' : 'raw')
    if (effectiveBodyMode === 'form_data') {
      const effectiveHeadersForCheck = existing.headers.map((h) => ({
        name: h.name,
        value: decryptSecret(h.encryptedValue, this.encryptionKey),
      }))
      validateMultipartContentTypeHeader(effectiveHeadersForCheck)
    }
    if (input.expectedStatusCode !== undefined) existing.expectedStatusCode = input.expectedStatusCode
    if (input.timeoutMs !== undefined) existing.timeoutMs = input.timeoutMs
    if (input.responseTimeThresholdMs !== undefined) {
      existing.responseTimeThresholdMs = input.responseTimeThresholdMs
    }
    if (input.intervalMinutes !== undefined) existing.intervalMinutes = input.intervalMinutes
    if (input.enabled !== undefined) existing.enabled = input.enabled

    let triggerImmediateCheck = false
    const previousCredentialId = existing.auth?.credentialId ?? null
    let credentialToKeep: AuthCredentialDocument | null = null

    if (input.auth !== undefined) {
      const authInput = input.auth
      if (authInput.mode === 'none') {
        existing.auth = { mode: 'none', encryptedBearerToken: null, credentialId: null }
        await this.cleanupUnusedCredential(
          workspaceObjId,
          previousCredentialId,
          existing._id as Types.ObjectId,
        )
      } else if (authInput.mode === 'static_bearer') {
        let encryptedBearerToken = existing.auth?.encryptedBearerToken ?? null
        if (authInput.bearerToken.trim().length > 0) {
          encryptedBearerToken = encryptSecret(authInput.bearerToken, this.encryptionKey)
        } else if (!authInput.keepExisting || !encryptedBearerToken) {
          throw new ValidationError('Bearer token is required when static bearer auth is selected')
        }
        existing.auth = {
          mode: 'static_bearer',
          encryptedBearerToken,
          credentialId: null,
        }
        await this.cleanupUnusedCredential(
          workspaceObjId,
          previousCredentialId,
          existing._id as Types.ObjectId,
        )
      } else if (authInput.mode === 'refresh_token') {
        await validateAndResolveTargetUrl(authInput.tokenUrl, this.dnsLookup)
        const existingCred = previousCredentialId
          ? await AuthCredentialModel.findOne({
              _id: previousCredentialId,
              workspaceId: workspaceObjId,
            })
          : null

        const hasNewRefreshToken = authInput.refreshToken.trim().length > 0
        const nextProtocol =
          authInput.refreshProtocol ?? existingCred?.refreshProtocol ?? 'oauth2_form'
        if (!existingCred) {
          if (!hasNewRefreshToken) {
            throw new ValidationError('Refresh token is required when refreshable bearer auth is selected')
          }
          const encryptedClientSecret =
            nextProtocol === 'oauth2_form' &&
            !authInput.clearClientSecret &&
            authInput.clientSecret.length > 0
              ? encryptSecret(authInput.clientSecret, this.encryptionKey)
              : null
          const createdCred = await AuthCredentialModel.create({
            workspaceId: workspaceObjId,
            refreshProtocol: nextProtocol,
            responseMapping: normalizeStoredMapping(authInput.responseMapping),
            tokenUrl: authInput.tokenUrl,
            clientId: nextProtocol === 'oauth2_form' ? authInput.clientId ?? '' : '',
            encryptedClientSecret,
            encryptedRefreshToken: encryptSecret(authInput.refreshToken, this.encryptionKey),
            encryptedAccessToken: null,
            accessTokenExpiresAt: null,
            accessTokenTtlMs: null,
            refreshTokenExpiresAt: authInput.refreshTokenExpiresAt
              ? new Date(authInput.refreshTokenExpiresAt)
              : null,
            status: 'ready',
            lastRefreshedAt: null,
            lastError: null,
            lastErrorType: null,
            tokenVersion: 0,
          })
          existing.auth = {
            mode: 'refresh_token',
            encryptedBearerToken: null,
            credentialId: createdCred._id as Types.ObjectId,
          }
          credentialToKeep = createdCred
          triggerImmediateCheck = existing.enabled
        } else {
          const tokenUrlChanged = existingCred.tokenUrl !== authInput.tokenUrl
          const protocolChanged = (existingCred.refreshProtocol ?? 'oauth2_form') !== nextProtocol
          const nextMapping =
            authInput.responseMapping !== undefined
              ? normalizeStoredMapping(authInput.responseMapping)
              : normalizeStoredMapping(existingCred.responseMapping)
          const mappingChanged = !mappingsEqual(existingCred.responseMapping, nextMapping)
          existingCred.refreshProtocol = nextProtocol
          existingCred.responseMapping = nextMapping
          existingCred.tokenUrl = authInput.tokenUrl
          existingCred.clientId = nextProtocol === 'oauth2_form' ? authInput.clientId ?? '' : ''

          if (nextProtocol === 'custom_json' || authInput.clearClientSecret) {
            existingCred.encryptedClientSecret = null
          } else if (authInput.clientSecret.length > 0) {
            existingCred.encryptedClientSecret = encryptSecret(authInput.clientSecret, this.encryptionKey)
          } else if (!authInput.keepExistingClientSecret) {
            existingCred.encryptedClientSecret = null
          }

          if (hasNewRefreshToken) {
            existingCred.encryptedRefreshToken = encryptSecret(
              authInput.refreshToken,
              this.encryptionKey,
            )
            existingCred.encryptedAccessToken = null
            existingCred.accessTokenExpiresAt = null
            existingCred.accessTokenTtlMs = null
            existingCred.refreshTokenExpiresAt = authInput.refreshTokenExpiresAt
              ? new Date(authInput.refreshTokenExpiresAt)
              : null
            existingCred.status = 'ready'
            existingCred.lastError = null
            existingCred.lastErrorType = null
            existingCred.tokenVersion = (existingCred.tokenVersion ?? 0) + 1
            triggerImmediateCheck = existing.enabled
          } else {
            if (!authInput.keepExistingRefreshToken) {
              throw new ValidationError('Refresh token is required when refreshable bearer auth is selected')
            }
            if (authInput.refreshTokenExpiresAt !== undefined) {
              existingCred.refreshTokenExpiresAt = authInput.refreshTokenExpiresAt
                ? new Date(authInput.refreshTokenExpiresAt)
                : null
            }
            if (tokenUrlChanged || protocolChanged || mappingChanged) {
              existingCred.encryptedAccessToken = null
              existingCred.tokenType = null
              existingCred.accessTokenExpiresAt = null
              existingCred.accessTokenTtlMs = null
              const stillExpired = Boolean(
                existingCred.refreshTokenExpiresAt &&
                  existingCred.refreshTokenExpiresAt.getTime() <= Date.now(),
              )
              if (!stillExpired) {
                existingCred.status = 'ready'
                existingCred.lastError = null
                existingCred.lastErrorType = null
              }
              existingCred.tokenVersion = (existingCred.tokenVersion ?? 0) + 1
              if (protocolChanged || mappingChanged) {
                triggerImmediateCheck = existing.enabled
              }
            }
          }

          await existingCred.save()
          existing.auth = {
            mode: 'refresh_token',
            encryptedBearerToken: null,
            credentialId: existingCred._id as Types.ObjectId,
          }
          credentialToKeep = existingCred
        }
      }
    }

    await existing.save()

    await syncEndpointSchedule(
      {
        id: String(existing._id),
        intervalMinutes: existing.intervalMinutes,
        enabled: existing.enabled,
      },
      this.scheduler,
      { triggerImmediate: triggerImmediateCheck },
    )

    const [statsMap, credentialsMap] = await Promise.all([
      fetchStatsForEndpoints(workspaceObjId, [existing._id as Types.ObjectId]),
      credentialToKeep
        ? Promise.resolve(new Map([[String(credentialToKeep._id), credentialToKeep]]))
        : loadCredentialsMap(workspaceObjId, [existing]),
    ])
    return attachStats(serializeEndpoint(existing, this.encryptionKey, credentialsMap), statsMap)
  }

  async setEndpointEnabled(
    workspaceId: string,
    id: string,
    enabled: boolean,
  ): Promise<EnrichedEndpointDTO> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const existing = await EndpointModel.findOne({ _id: id, workspaceId: workspaceObjId })
    if (!existing) {
      throw new NotFoundError('Endpoint not found')
    }

    const wasPaused = !existing.enabled
    existing.enabled = enabled
    await existing.save()

    await syncEndpointSchedule(
      {
        id: String(existing._id),
        intervalMinutes: existing.intervalMinutes,
        enabled: existing.enabled,
      },
      this.scheduler,
      { triggerImmediate: enabled && wasPaused },
    )

    const [statsMap, credentialsMap] = await Promise.all([
      fetchStatsForEndpoints(workspaceObjId, [existing._id as Types.ObjectId]),
      loadCredentialsMap(workspaceObjId, [existing]),
    ])
    return attachStats(serializeEndpoint(existing, this.encryptionKey, credentialsMap), statsMap)
  }

  async deleteEndpoint(workspaceId: string, id: string): Promise<void> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const existing = await EndpointModel.findOne({ _id: id, workspaceId: workspaceObjId })
    if (!existing) {
      throw new NotFoundError('Endpoint not found')
    }

    await removeEndpointSchedule(String(existing._id), this.scheduler)
    await Promise.all([
      EndpointModel.deleteOne({ _id: existing._id, workspaceId: workspaceObjId }),
      CheckResultModel.deleteMany({ endpointId: existing._id, workspaceId: workspaceObjId }),
      IncidentModel.deleteMany({ endpointId: existing._id, workspaceId: workspaceObjId }),
      FailureAnalysisModel.deleteMany({ endpointId: existing._id, workspaceId: workspaceObjId }),
    ])
    await this.cleanupUnusedCredential(
      workspaceObjId,
      existing.auth?.credentialId,
      existing._id as Types.ObjectId,
    )
  }

  async getEndpointChecks(workspaceId: string, id: string, limit: number) {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const exists = await EndpointModel.exists({ _id: id, workspaceId: workspaceObjId })
    if (!exists) {
      throw new NotFoundError('Endpoint not found')
    }

    const checks = await CheckResultModel.find({ endpointId: id, workspaceId: workspaceObjId })
      .sort({ checkedAt: -1 })
      .limit(limit)
      .lean()

    return checks.map((check) => ({
      id: String(check._id),
      endpointId: String(check.endpointId),
      checkedAt: check.checkedAt.toISOString(),
      statusCode: check.statusCode,
      responseTimeMs: check.responseTimeMs,
      outcome: check.outcome,
      error: check.error,
      errorCategory: check.errorCategory ?? null,
    }))
  }

  async testConnection(
    workspaceId: string,
    input: TestConnectionInput,
  ): Promise<CheckExecutionResult> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    let existingHeadersByName = new Map<string, StoredEndpointHeader>()
    let existingEndpoint: EndpointDocument | null = null
    if (input.endpointId) {
      existingEndpoint = await EndpointModel.findOne({
        _id: input.endpointId,
        workspaceId: workspaceObjId,
      })
      if (!existingEndpoint) {
        throw new NotFoundError('Endpoint not found')
      }
      existingHeadersByName = new Map(
        (existingEndpoint.headers ?? []).map((header) => [header.name.toLowerCase(), header]),
      )
    }

    let resolvedHeaders: Record<string, string> = {}
    for (const header of input.headers) {
      const trimmedName = header.name.trim()
      if (header.keepExisting && !header.value) {
        const saved = existingHeadersByName.get(trimmedName.toLowerCase())
        if (saved) {
          resolvedHeaders[trimmedName] = decryptSecret(saved.encryptedValue, this.encryptionKey)
          continue
        }
      }
      resolvedHeaders[trimmedName] = header.value ?? ''
    }

    let resolvedRequestBody: ResolvedRequestBody | undefined
    let bodySecrets: string[] = []
    if (input.requestBody) {
      const tempStored = buildStoredRequestBody(
        input.requestBody,
        existingEndpoint?.requestBody,
        this.encryptionKey,
      )
      const decrypted = decryptRequestBodyForExecution(
        { requestBody: tempStored },
        this.encryptionKey,
      )
      resolvedRequestBody = decrypted.requestBody
      bodySecrets = decrypted.secrets
    }

    const effectiveMode =
      resolvedRequestBody?.mode ??
      (input.bodyFormat === 'none' ? 'none' : 'raw')
    if (effectiveMode === 'form_data') {
      validateMultipartContentTypeHeader(
        Object.entries(resolvedHeaders).map(([name, value]) => ({ name, value })),
      )
    }

    const authInput = input.auth ?? { mode: 'none' as const }
    if (authInput.mode === 'static_bearer') {
      let bearerToken = authInput.bearerToken
      if (authInput.keepExisting && !bearerToken && existingEndpoint?.auth?.encryptedBearerToken) {
        bearerToken = decryptSecret(existingEndpoint.auth.encryptedBearerToken, this.encryptionKey)
      }
      if (!bearerToken.trim()) {
        throw new ValidationError('Bearer token is required when static bearer auth is selected')
      }
      resolvedHeaders = setAuthorizationHeader(resolvedHeaders, bearerToken)
    } else if (authInput.mode === 'refresh_token') {
      await validateAndResolveTargetUrl(authInput.tokenUrl, this.dnsLookup)
      const existingCredentialId = existingEndpoint?.auth?.credentialId
        ? String(existingEndpoint.auth.credentialId)
        : null

      const canUseSavedCredential =
        Boolean(existingCredentialId) &&
        authInput.keepExistingRefreshToken &&
        authInput.refreshToken.trim().length === 0

      if (!canUseSavedCredential || !existingCredentialId) {
        throw new ValidationError(
          'Save the endpoint and its refresh-token credentials before testing; the provider rotates refresh tokens.',
        )
      }

      const savedCredential = await AuthCredentialModel.findOne({
        _id: existingCredentialId,
        workspaceId: workspaceObjId,
      })
      if (!savedCredential) {
        throw new ValidationError(
          'The saved refresh-token credential was not found. Save the endpoint credentials again before testing.',
        )
      }

      const requestedProtocol = authInput.refreshProtocol ?? 'oauth2_form'
      const savedProtocol = savedCredential.refreshProtocol ?? 'oauth2_form'
      const requestedMapping =
        authInput.responseMapping !== undefined
          ? normalizeStoredMapping(authInput.responseMapping)
          : normalizeStoredMapping(savedCredential.responseMapping)
      if (
        requestedProtocol !== savedProtocol ||
        !mappingsEqual(savedCredential.responseMapping, requestedMapping) ||
        authInput.tokenUrl.trim() !== savedCredential.tokenUrl ||
        (requestedProtocol === 'oauth2_form' &&
          ((authInput.clientId ?? '').trim() !== savedCredential.clientId ||
            authInput.clientSecret.length > 0 ||
            authInput.clearClientSecret))
      ) {
        throw new ValidationError(
          'Save the endpoint authentication changes before testing; refresh-token testing must use saved credentials.',
        )
      }

      try {
        const acquired = await this.authTokenService.getAccessTokenForCredential(
          existingCredentialId,
          { timeoutMs: input.timeoutMs },
        )
        const result = await executeHttpCheck(
          {
            url: input.url,
            method: input.method,
            headers: setAuthorizationHeader(
              resolvedHeaders,
              acquired.accessToken,
              acquired.tokenType,
            ),
            body: input.body,
            bodyFormat: input.bodyFormat,
            requestBody: resolvedRequestBody,
            secretValues: bodySecrets,
            expectedStatusCode: input.expectedStatusCode,
            timeoutMs: input.timeoutMs,
            responseTimeThresholdMs: input.responseTimeThresholdMs,
          },
          { dnsLookup: this.dnsLookup },
        )
        if (result.statusCode === 401 && input.expectedStatusCode !== 401 && acquired.usedCachedToken) {
          const refreshed = await this.authTokenService.getAccessTokenForCredential(
            existingCredentialId,
            { forceRefresh: true, timeoutMs: input.timeoutMs },
          )
          return executeHttpCheck(
            {
              url: input.url,
              method: input.method,
              headers: setAuthorizationHeader(
                resolvedHeaders,
                refreshed.accessToken,
                refreshed.tokenType,
              ),
              body: input.body,
              bodyFormat: input.bodyFormat,
              requestBody: resolvedRequestBody,
              secretValues: bodySecrets,
              expectedStatusCode: input.expectedStatusCode,
              timeoutMs: input.timeoutMs,
              responseTimeThresholdMs: input.responseTimeThresholdMs,
            },
            { dnsLookup: this.dnsLookup },
          )
        }
        return result
      } catch (err) {
        const category =
          err instanceof ReauthorizationRequiredError
            ? err.errorCategory
            : err instanceof TransientTokenRefreshError
              ? 'auth'
              : 'auth'
        return {
          checkedAt: new Date(),
          statusCode: null,
          responseTimeMs: null,
          outcome: 'failed',
          error: redactSecrets(
            err instanceof Error ? err.message : 'Token refresh failed',
            bodySecrets,
          ).slice(0, 500),
          errorCategory: category,
        }
      }
    }

    return executeHttpCheck(
      {
        url: input.url,
        method: input.method,
        headers: resolvedHeaders,
        body: input.body,
        bodyFormat: input.bodyFormat,
        requestBody: resolvedRequestBody,
        secretValues: bodySecrets,
        expectedStatusCode: input.expectedStatusCode,
        timeoutMs: input.timeoutMs,
        responseTimeThresholdMs: input.responseTimeThresholdMs,
      },
      { dnsLookup: this.dnsLookup },
    )
  }

  async testRefresh(workspaceId: string, input: TestRefreshInput): Promise<TestRefreshResult> {
    const workspaceObjId = new Types.ObjectId(workspaceId)
    await validateAndResolveTargetUrl(input.auth.tokenUrl, this.dnsLookup)

    let savedCredentialId: string | null = null
    if (input.endpointId) {
      const existingEndpoint = await EndpointModel.findOne({
        _id: input.endpointId,
        workspaceId: workspaceObjId,
      })
      if (!existingEndpoint) {
        throw new NotFoundError('Endpoint not found')
      }
      if (existingEndpoint.auth?.credentialId) {
        const cred = await AuthCredentialModel.findOne({
          _id: existingEndpoint.auth.credentialId,
          workspaceId: workspaceObjId,
        }).lean()
        if (cred) {
          savedCredentialId = String(cred._id)
        }
      }
    }

    if (input.auth.keepExistingRefreshToken && !savedCredentialId) {
      throw new ValidationError(
        'Saved refresh-token credential was not found. Enter a refresh token or save the endpoint first.',
      )
    }

    const refreshProtocol = input.auth.refreshProtocol ?? 'oauth2_form'
    return this.authTokenService.testRefreshConfiguration({
      credentialId: savedCredentialId,
      refreshProtocol,
      responseMapping: normalizeStoredMapping(input.auth.responseMapping),
      tokenUrl: input.auth.tokenUrl.trim(),
      refreshToken: input.auth.refreshToken,
      clientId:
        refreshProtocol === 'oauth2_form' ? (input.auth.clientId ?? '').trim() : undefined,
      clientSecret:
        refreshProtocol === 'oauth2_form' && !input.auth.clearClientSecret
          ? input.auth.clientSecret
          : undefined,
      timeoutMs: input.timeoutMs,
    })
  }
}
