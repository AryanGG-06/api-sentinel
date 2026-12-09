import { Types } from 'mongoose'
import { GeminiEnvConfig } from '../config/env'
import { AuthCredentialModel } from '../models/AuthCredential'
import { CheckResultDocument, CheckResultModel } from '../models/CheckResult'
import { EndpointDocument, EndpointModel } from '../models/Endpoint'
import {
  AnalysisTargetType,
  FailureAnalysisDocument,
  FailureAnalysisModel,
} from '../models/FailureAnalysis'
import { IncidentModel } from '../models/Incident'
import { WorkspaceModel } from '../models/Workspace'
import { HttpMethod } from '../types/monitoring'
import {
  EvidenceSummaryDTO,
  buildSanitizedFailureEvidence,
  collectEndpointKnownSecrets,
} from '../utils/diagnosticSanitizer'
import { AiServiceError, NotFoundError, RateLimitError, ValidationError } from '../utils/errors'
import { logger } from '../utils/logger'
import { GeminiClientAdapter } from './geminiClient'

const FORCE_REFRESH_COOLDOWN_MS = 60_000
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000

export type AiUnavailableReason =
  | 'disabled_by_server'
  | 'missing_api_key'
  | 'disabled_in_workspace'
  | null

export interface AiStatusDTO {
  available: boolean
  serverEnabled: boolean
  configured: boolean
  workspaceEnabled: boolean
  model: string
  includeResponseBody: boolean
  reason: AiUnavailableReason
}

export interface FailureAnalysisDTO {
  id: string
  targetType: AnalysisTargetType
  targetId: string
  endpointId: string
  summary: string
  possibleExplanations: string[]
  suggestedDebuggingSteps: string[]
  hypothesisDisclaimer: string
  model: string
  analyzedAt: string
  cached: boolean
  evidenceSummary: EvidenceSummaryDTO
}

function serializeFailureAnalysis(
  doc: Pick<
    FailureAnalysisDocument,
    | '_id'
    | 'targetType'
    | 'targetId'
    | 'endpointId'
    | 'summary'
    | 'possibleExplanations'
    | 'suggestedDebuggingSteps'
    | 'hypothesisDisclaimer'
    | 'aiModel'
    | 'analyzedAt'
    | 'evidenceSummary'
  >,
  cached: boolean,
): FailureAnalysisDTO {
  return {
    id: String(doc._id),
    targetType: doc.targetType,
    targetId: String(doc.targetId),
    endpointId: String(doc.endpointId),
    summary: doc.summary,
    possibleExplanations: doc.possibleExplanations,
    suggestedDebuggingSteps: doc.suggestedDebuggingSteps,
    hypothesisDisclaimer: doc.hypothesisDisclaimer,
    model: doc.aiModel,
    analyzedAt: new Date(doc.analyzedAt).toISOString(),
    cached,
    evidenceSummary: {
      endpointLabel: doc.evidenceSummary.endpointLabel,
      method: doc.evidenceSummary.method as HttpMethod,
      statusCode: doc.evidenceSummary.statusCode ?? null,
      responseTimeMs: doc.evidenceSummary.responseTimeMs ?? null,
      errorCategory: doc.evidenceSummary.errorCategory ?? null,
      sanitizedError: doc.evidenceSummary.sanitizedError ?? null,
      historySampleCount: doc.evidenceSummary.historySampleCount,
      patternSummary: doc.evidenceSummary.patternSummary,
      responseBodyIncluded: doc.evidenceSummary.responseBodyIncluded ?? false,
    },
  }
}

export class FailureAnalysisService {
  private readonly inFlight = new Map<string, Promise<FailureAnalysisDTO>>()
  private readonly workspaceCallTimestamps = new Map<string, number[]>()
  private readonly rateLimitPerHour: number
  private readonly nowFn: () => number

  constructor(
    private readonly geminiEnv: GeminiEnvConfig,
    private readonly geminiClient: GeminiClientAdapter,
    private readonly encryptionKey: Buffer,
    options: { nowFn?: () => number } = {},
  ) {
    this.rateLimitPerHour = Math.max(1, geminiEnv.rateLimitPerHour)
    this.nowFn = options.nowFn ?? (() => Date.now())
  }

  async getAiStatus(workspaceId: string): Promise<AiStatusDTO> {
    const workspace = await WorkspaceModel.findById(workspaceId)
      .select('aiAnalysisEnabled')
      .lean()
    const workspaceEnabled = workspace ? workspace.aiAnalysisEnabled !== false : true
    const serverEnabled = Boolean(this.geminiEnv.enabled)
    const configured = this.geminiClient.isConfigured()

    let reason: AiUnavailableReason = null
    if (!serverEnabled) {
      reason = 'disabled_by_server'
    } else if (!configured) {
      reason = 'missing_api_key'
    } else if (!workspaceEnabled) {
      reason = 'disabled_in_workspace'
    }

    return {
      available: reason === null,
      serverEnabled,
      configured,
      workspaceEnabled,
      model: this.geminiClient.getModel(),
      includeResponseBody: this.geminiEnv.includeResponseBody,
      reason,
    }
  }

  private async assertAiAvailable(workspaceId: string): Promise<void> {
    const status = await this.getAiStatus(workspaceId)
    if (status.reason === 'disabled_by_server') {
      throw new AiServiceError(
        503,
        'AI_DISABLED',
        'AI failure analysis is disabled in server configuration.',
      )
    }
    if (status.reason === 'missing_api_key') {
      throw new AiServiceError(
        503,
        'AI_NOT_CONFIGURED',
        'Gemini API credentials are not configured on the server.',
      )
    }
    if (status.reason === 'disabled_in_workspace') {
      throw new AiServiceError(
        403,
        'AI_WORKSPACE_DISABLED',
        'AI failure analysis is disabled for this workspace in Settings.',
      )
    }
  }

  private assertAndRecordRateLimit(workspaceId: string): void {
    const now = this.nowFn()
    const windowStart = now - RATE_LIMIT_WINDOW_MS
    const previous = (this.workspaceCallTimestamps.get(workspaceId) ?? []).filter(
      (ts) => ts > windowStart,
    )

    if (previous.length >= this.rateLimitPerHour) {
      this.workspaceCallTimestamps.set(workspaceId, previous)
      throw new RateLimitError(
        `AI failure analysis rate limit (${this.rateLimitPerHour}/hour for this workspace) reached. Please try again later.`,
      )
    }

    previous.push(now)
    this.workspaceCallTimestamps.set(workspaceId, previous)
  }

  private async loadCredentialStatus(
    workspaceObjId: Types.ObjectId,
    endpoint: EndpointDocument,
  ) {
    if (endpoint.auth?.mode !== 'refresh_token' || !endpoint.auth.credentialId) {
      return null
    }
    return AuthCredentialModel.findOne({
      _id: endpoint.auth.credentialId,
      workspaceId: workspaceObjId,
    }).lean()
  }

  private async buildIncidentEvidence(workspaceId: string, incidentId: string) {
    if (!Types.ObjectId.isValid(incidentId)) {
      throw new ValidationError('Invalid incident identifier')
    }
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const incident = await IncidentModel.findOne({ _id: incidentId, workspaceId: workspaceObjId })
    if (!incident) {
      throw new NotFoundError('Incident not found')
    }

    const endpoint = await EndpointModel.findOne({
      _id: incident.endpointId,
      workspaceId: workspaceObjId,
    })
    if (!endpoint) {
      throw new NotFoundError('Endpoint associated with this incident was not found')
    }

    const [credential, triggerCheck, recentChecks] = await Promise.all([
      this.loadCredentialStatus(workspaceObjId, endpoint),
      incident.triggerCheckId
        ? CheckResultModel.findOne({
            _id: incident.triggerCheckId,
            workspaceId: workspaceObjId,
          }).lean()
        : Promise.resolve(null),
      CheckResultModel.find({
        workspaceId: workspaceObjId,
        endpointId: endpoint._id,
        ...(incident.resolvedAt ? { checkedAt: { $lte: incident.resolvedAt } } : {}),
      })
        .sort({ checkedAt: -1 })
        .limit(10)
        .lean(),
    ])

    const knownSecrets = collectEndpointKnownSecrets(endpoint, this.encryptionKey, credential)
    if (this.geminiEnv.apiKey) knownSecrets.push(this.geminiEnv.apiKey)

    const evidence = buildSanitizedFailureEvidence({
      targetType: 'incident',
      targetId: String(incident._id),
      endpoint,
      incident,
      triggerOrLatestCheck: triggerCheck,
      recentChecks,
      knownSecrets,
      includeResponseBody: this.geminiEnv.includeResponseBody,
      credentialStatus: credential?.status ?? null,
    })

    return {
      workspaceObjId,
      targetId: incident._id as Types.ObjectId,
      endpointId: endpoint._id as Types.ObjectId,
      ...evidence,
    }
  }

  private async buildEndpointEvidence(
    workspaceId: string,
    endpointId: string,
    checkId?: string,
  ) {
    if (!Types.ObjectId.isValid(endpointId)) {
      throw new ValidationError('Invalid endpoint identifier')
    }
    if (checkId && !Types.ObjectId.isValid(checkId)) {
      throw new ValidationError('Invalid check identifier')
    }

    const workspaceObjId = new Types.ObjectId(workspaceId)
    const endpoint = await EndpointModel.findOne({ _id: endpointId, workspaceId: workspaceObjId })
    if (!endpoint) {
      throw new NotFoundError('Endpoint not found')
    }

    let targetCheck: CheckResultDocument | null = null
    if (checkId) {
      targetCheck = await CheckResultModel.findOne({
        _id: checkId,
        endpointId: endpoint._id,
        workspaceId: workspaceObjId,
      })
      if (!targetCheck) {
        throw new NotFoundError('Check result not found')
      }
      if (targetCheck.outcome !== 'failed') {
        throw new ValidationError('AI failure analysis is only available for failed checks')
      }
    } else {
      if (endpoint.latestCheck?.status !== 'failed') {
        throw new ValidationError(
          'AI failure analysis is only available when an endpoint has a detected failure',
        )
      }
      targetCheck = await CheckResultModel.findOne({
        endpointId: endpoint._id,
        workspaceId: workspaceObjId,
        outcome: 'failed',
      })
        .sort({ checkedAt: -1 })
        .exec()
    }

    const [credential, recentChecks] = await Promise.all([
      this.loadCredentialStatus(workspaceObjId, endpoint),
      CheckResultModel.find({
        workspaceId: workspaceObjId,
        endpointId: endpoint._id,
        ...(targetCheck ? { checkedAt: { $lte: targetCheck.checkedAt } } : {}),
      })
        .sort({ checkedAt: -1 })
        .limit(10)
        .lean(),
    ])

    const knownSecrets = collectEndpointKnownSecrets(endpoint, this.encryptionKey, credential)
    if (this.geminiEnv.apiKey) knownSecrets.push(this.geminiEnv.apiKey)

    const evidence = buildSanitizedFailureEvidence({
      targetType: 'endpoint',
      targetId: String(endpoint._id),
      endpoint,
      triggerOrLatestCheck: targetCheck,
      recentChecks,
      knownSecrets,
      includeResponseBody: this.geminiEnv.includeResponseBody,
      credentialStatus: credential?.status ?? null,
    })

    return {
      workspaceObjId,
      targetId: endpoint._id as Types.ObjectId,
      endpointId: endpoint._id as Types.ObjectId,
      ...evidence,
    }
  }

  async getCachedIncidentAnalysis(
    workspaceId: string,
    incidentId: string,
  ): Promise<{ analysis: FailureAnalysisDTO | null; isStale: boolean }> {
    if (!Types.ObjectId.isValid(incidentId)) {
      throw new ValidationError('Invalid incident identifier')
    }
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const incident = await IncidentModel.findOne({ _id: incidentId, workspaceId: workspaceObjId }).lean()
    if (!incident) {
      throw new NotFoundError('Incident not found')
    }

    const latestCached = await FailureAnalysisModel.findOne({
      workspaceId: workspaceObjId,
      targetType: 'incident',
      targetId: incident._id,
    })
      .sort({ analyzedAt: -1 })
      .lean()

    if (!latestCached) {
      return { analysis: null, isStale: false }
    }

    let isStale = false
    try {
      const current = await this.buildIncidentEvidence(workspaceId, incidentId)
      isStale = current.evidenceHash !== latestCached.evidenceHash
    } catch {
      isStale = false
    }

    return {
      analysis: serializeFailureAnalysis(latestCached, true),
      isStale,
    }
  }

  async getCachedEndpointAnalysis(
    workspaceId: string,
    endpointId: string,
  ): Promise<{ analysis: FailureAnalysisDTO | null; isStale: boolean }> {
    if (!Types.ObjectId.isValid(endpointId)) {
      throw new ValidationError('Invalid endpoint identifier')
    }
    const workspaceObjId = new Types.ObjectId(workspaceId)
    const endpoint = await EndpointModel.findOne({ _id: endpointId, workspaceId: workspaceObjId })
    if (!endpoint) {
      throw new NotFoundError('Endpoint not found')
    }

    const latestCached = await FailureAnalysisModel.findOne({
      workspaceId: workspaceObjId,
      targetType: 'endpoint',
      targetId: endpoint._id,
    })
      .sort({ analyzedAt: -1 })
      .lean()

    if (!latestCached) {
      return { analysis: null, isStale: false }
    }

    let isStale = false
    if (endpoint.latestCheck?.status === 'failed') {
      try {
        const current = await this.buildEndpointEvidence(workspaceId, endpointId)
        isStale = current.evidenceHash !== latestCached.evidenceHash
      } catch {
        isStale = false
      }
    }

    return {
      analysis: serializeFailureAnalysis(latestCached, true),
      isStale,
    }
  }

  async analyzeIncident(
    workspaceId: string,
    incidentId: string,
    options: { forceRefresh?: boolean } = {},
  ): Promise<FailureAnalysisDTO> {
    await this.assertAiAvailable(workspaceId)
    const evidence = await this.buildIncidentEvidence(workspaceId, incidentId)
    return this.runOrReuseAnalysis(
      workspaceId,
      evidence.workspaceObjId,
      'incident',
      evidence.targetId,
      evidence.endpointId,
      evidence.report,
      evidence.evidenceSummary,
      evidence.evidenceHash,
      Boolean(options.forceRefresh),
    )
  }

  async analyzeEndpointFailure(
    workspaceId: string,
    endpointId: string,
    options: { checkId?: string; forceRefresh?: boolean } = {},
  ): Promise<FailureAnalysisDTO> {
    await this.assertAiAvailable(workspaceId)
    const evidence = await this.buildEndpointEvidence(workspaceId, endpointId, options.checkId)
    return this.runOrReuseAnalysis(
      workspaceId,
      evidence.workspaceObjId,
      'endpoint',
      evidence.targetId,
      evidence.endpointId,
      evidence.report,
      evidence.evidenceSummary,
      evidence.evidenceHash,
      Boolean(options.forceRefresh),
    )
  }

  private async runOrReuseAnalysis(
    workspaceId: string,
    workspaceObjId: Types.ObjectId,
    targetType: AnalysisTargetType,
    targetId: Types.ObjectId,
    endpointId: Types.ObjectId,
    report: ReturnType<typeof buildSanitizedFailureEvidence>['report'],
    evidenceSummary: EvidenceSummaryDTO,
    evidenceHash: string,
    forceRefresh: boolean,
  ): Promise<FailureAnalysisDTO> {
    const existing = await FailureAnalysisModel.findOne({
      workspaceId: workspaceObjId,
      targetType,
      targetId,
      evidenceHash,
    }).lean()

    if (existing) {
      if (!forceRefresh) {
        return serializeFailureAnalysis(existing, true)
      }
      const elapsedMs = this.nowFn() - new Date(existing.analyzedAt).getTime()
      if (elapsedMs < FORCE_REFRESH_COOLDOWN_MS) {
        throw new RateLimitError(
          'This failure was analyzed moments ago. Please wait before refreshing again.',
        )
      }
    }

    const flightKey = `${workspaceId}:${targetType}:${String(targetId)}:${evidenceHash}`
    const activeFlight = this.inFlight.get(flightKey)
    if (activeFlight) {
      return activeFlight
    }

    const workPromise = (async () => {
      this.assertAndRecordRateLimit(workspaceId)
      const analyzedAt = new Date(this.nowFn())
      const output = await this.geminiClient.analyzeFailure(report)

      const saved = await FailureAnalysisModel.findOneAndUpdate(
        {
          workspaceId: workspaceObjId,
          targetType,
          targetId,
          evidenceHash,
        },
        {
          $set: {
            endpointId,
            summary: output.summary,
            possibleExplanations: output.possibleExplanations,
            suggestedDebuggingSteps: output.suggestedDebuggingSteps,
            hypothesisDisclaimer: output.hypothesisDisclaimer,
            aiModel: output.model,
            evidenceSummary,
            analyzedAt,
          },
        },
        {
          upsert: true,
          new: true,
          setDefaultsOnInsert: true,
        },
      )

      logger.info('Completed AI failure analysis', {
        workspaceId,
        targetType,
        targetId: String(targetId),
        endpointId: String(endpointId),
        model: output.model,
      })

      return serializeFailureAnalysis(saved, false)
    })()

    this.inFlight.set(flightKey, workPromise)
    try {
      return await workPromise
    } finally {
      if (this.inFlight.get(flightKey) === workPromise) {
        this.inFlight.delete(flightKey)
      }
    }
  }
}
