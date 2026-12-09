import crypto from 'node:crypto'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import { AppEnv } from '../src/config/env'
import { CheckResultModel } from '../src/models/CheckResult'
import { EndpointModel } from '../src/models/Endpoint'
import { IncidentModel } from '../src/models/Incident'
import { GeminiClientAdapter, GeminiFailureAnalysisOutput } from '../src/services/geminiClient'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'
import { SanitizedFailureReport } from '../src/utils/diagnosticSanitizer'
import { AiServiceError } from '../src/utils/errors'
import { clearTestDatabase, startTestMongo, TestMongoInstance } from './helpers/testMongo'

function buildTestApp(options: {
  envOverrides?: Partial<AppEnv>
  geminiClient?: GeminiClientAdapter
} = {}) {
  const env: AppEnv = {
    nodeEnv: 'test',
    port: 4000,
    frontendOrigins: ['http://localhost:8443'],
    mongodbUri: 'mongodb://127.0.0.1:27017/api_sentinel_test',
    redisUrl: 'redis://127.0.0.1:6379',
    headerEncryptionKey: crypto.randomBytes(32),
    devApiKey: 'test-api-key-12345',
    allowDevApiKeyAuth: false,
    allowInsecureDevAuth: false,
    sessionCookieName: 'api_sentinel_session',
    sessionTtlDays: 7,
    inviteTtlDays: 7,
    workerConcurrency: 2,
    gemini: {
      enabled: true,
      apiKey: 'AIzaFakeServerOnlyKey1234567890',
      model: 'gemini-3.5-flash-lite',
      includeResponseBody: false,
      timeoutMs: 5000,
      rateLimitPerHour: 20,
    },
    ...options.envOverrides,
  }

  const scheduler: MonitoringSchedulerAdapter = {
    async upsertSchedule() {},
    async removeSchedule() {},
    async listSchedules() {
      return []
    },
    async enqueueImmediateCheck() {},
  }

  return createApp({
    env,
    scheduler,
    pingRedis: async () => true,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    geminiClient: options.geminiClient,
  })
}

async function registerAndSelectPersonal(
  app: ReturnType<typeof buildTestApp>,
  email = 'owner@example.com',
) {
  const agent = request.agent(app)
  const regRes = await agent.post('/api/v1/auth/register').send({
    firstName: 'Test',
    lastName: 'Owner',
    email,
    phoneCountry: 'US',
    phone: '415 555 2671',
    password: 'Password123!',
    confirmPassword: 'Password123!',
  })
  expect(regRes.status).toBe(201)
  const personalWsId = regRes.body.workspaces[0].id as string
  const selectRes = await agent.post(`/api/v1/workspaces/${personalWsId}/select`)
  expect(selectRes.status).toBe(200)
  return { agent, workspaceId: personalWsId }
}

describe('AI Failure Analysis routes, caching, sanitization, and isolation', () => {
  let mongo: TestMongoInstance

  beforeAll(async () => {
    mongo = await startTestMongo('api_sentinel_ai_routes_test')
  })

  afterAll(async () => {
    await mongo.stop()
  })

  beforeEach(async () => {
    await clearTestDatabase()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('never exposes GEMINI_API_KEY in /ai/status and keeps incidents working when AI is disabled or unconfigured', async () => {
    const app = buildTestApp({
      envOverrides: {
        gemini: {
          enabled: false,
          apiKey: 'AIzaSecretNeverExpose',
          model: 'gemini-3.5-flash-lite',
          includeResponseBody: false,
          timeoutMs: 5000,
          rateLimitPerHour: 20,
        },
      },
    })
    const { agent, workspaceId } = await registerAndSelectPersonal(app)

    const statusRes = await agent.get('/api/v1/ai/status')
    expect(statusRes.status).toBe(200)
    expect(statusRes.body.status).toEqual({
      available: false,
      serverEnabled: false,
      configured: true,
      workspaceEnabled: true,
      model: 'gemini-3.5-flash-lite',
      includeResponseBody: false,
      reason: 'disabled_by_server',
    })
    expect(JSON.stringify(statusRes.body)).not.toContain('AIzaSecretNeverExpose')

    const ep = await EndpointModel.create({
      workspaceId,
      name: 'Orders API',
      url: 'https://api.example.com/v1/orders',
      method: 'GET',
      latestCheck: {
        status: 'failed',
        checkedAt: new Date(),
        statusCode: 503,
        responseTimeMs: 320,
        error: 'Expected status 200 but received 503',
        errorCategory: 'availability',
      },
    })
    const inc = await IncidentModel.create({
      workspaceId,
      endpointId: ep._id,
      endpointName: ep.name,
      endpointUrl: ep.url,
      status: 'open',
      category: 'availability',
      openedAt: new Date(),
      failedChecksCount: 2,
      lastFailureReason: 'Expected status 200 but received 503',
    })

    // Ordinary incident listing still works unchanged
    const listRes = await agent.get('/api/v1/incidents')
    expect(listRes.status).toBe(200)
    expect(listRes.body.incidents).toHaveLength(1)

    // Explicit AI analysis fails cleanly with 503 AI_DISABLED
    const analyzeRes = await agent.post(`/api/v1/incidents/${inc._id}/analysis`).send({})
    expect(analyzeRes.status).toBe(503)
    expect(analyzeRes.body.error.code).toBe('AI_DISABLED')
  })

  it('analyzes incident with sanitized evidence, caches identical failures, and never triggers on GET', async () => {
    const receivedReports: SanitizedFailureReport[] = []
    const mockGemini: GeminiClientAdapter = {
      isConfigured: () => true,
      getModel: () => 'gemini-3.5-flash-lite',
      analyzeFailure: vi.fn(async (report: SanitizedFailureReport): Promise<GeminiFailureAnalysisOutput> => {
        receivedReports.push(report)
        return {
          summary: 'The endpoint consistently returned HTTP 503 after previous operational checks.',
          possibleExplanations: ['Downstream service overload or maintenance window.'],
          suggestedDebuggingSteps: ['Verify upstream application logs and health dependencies.'],
          hypothesisDisclaimer:
            'These explanations are AI-generated hypotheses based on sanitized failure metadata, not confirmed root causes.',
          model: 'gemini-3.5-flash-lite',
        }
      }),
    }

    const app = buildTestApp({
      geminiClient: mockGemini,
      envOverrides: {
        gemini: {
          enabled: true,
          apiKey: 'AIzaFakeServerOnlyKey1234567890',
          model: 'gemini-3.5-flash-lite',
          includeResponseBody: true,
          timeoutMs: 5000,
          rateLimitPerHour: 20,
        },
      },
    })
    const { agent, workspaceId } = await registerAndSelectPersonal(app)

    const epRes = await agent.post('/api/v1/endpoints').send({
      name: 'Checkout API for jane@example.com',
      url: 'https://shop.example.com/v1/orders/550e8400-e29b-41d4-a716-446655440000?api_key=leak-query-secret',
      method: 'POST',
      headers: [{ name: 'X-Api-Key', value: 'header-secret-xyz', isSecret: true }],
      auth: { mode: 'static_bearer', bearerToken: 'bearer-secret-123' },
      intervalMinutes: 5,
    })
    expect(epRes.status).toBe(201)
    const endpointId = epRes.body.endpoint.id as string

    const checks = await CheckResultModel.create([
      {
        workspaceId,
        endpointId,
        checkedAt: new Date('2026-12-07T00:00:00Z'),
        statusCode: 200,
        responseTimeMs: 110,
        outcome: 'operational',
        error: null,
      },
      {
        workspaceId,
        endpointId,
        checkedAt: new Date('2026-12-07T00:05:00Z'),
        statusCode: 503,
        responseTimeMs: 420,
        outcome: 'failed',
        error: 'Expected status 200 but received 503 with bearer-secret-123',
        errorCategory: 'availability',
        sanitizedResponseBodyExcerpt: '{"error":"Database connection timed out"}',
      },
    ])

    const inc = await IncidentModel.create({
      workspaceId,
      endpointId,
      endpointName: 'Checkout API for jane@example.com',
      endpointUrl: 'https://shop.example.com/v1/orders/550e8400-e29b-41d4-a716-446655440000?api_key=leak-query-secret',
      triggerCheckId: checks[1]!._id,
      status: 'open',
      category: 'availability',
      openedAt: new Date('2026-12-07T00:05:00Z'),
      failedChecksCount: 2,
      lastFailureReason: 'Expected status 200 but received 503 with bearer-secret-123',
    })

    // GET before analysis returns null and does not call Gemini
    const initialGet = await agent.get(`/api/v1/incidents/${inc._id}/analysis`)
    expect(initialGet.status).toBe(200)
    expect(initialGet.body).toEqual({ analysis: null, isStale: false })
    expect(mockGemini.analyzeFailure).toHaveBeenCalledTimes(0)

    // Explicit POST runs Gemini once with sanitized diagnostic payload
    const firstPost = await agent.post(`/api/v1/incidents/${inc._id}/analysis`).send({})
    expect(firstPost.status).toBe(200)
    expect(firstPost.body.analysis.cached).toBe(false)
    expect(firstPost.body.analysis.hypothesisDisclaimer).toMatch(/not confirmed root causes/i)
    expect(mockGemini.analyzeFailure).toHaveBeenCalledTimes(1)

    const sentJson = JSON.stringify(receivedReports[0])
    expect(sentJson).not.toContain('jane@example.com')
    expect(sentJson).not.toContain('leak-query-secret')
    expect(sentJson).not.toContain('header-secret-xyz')
    expect(sentJson).not.toContain('bearer-secret-123')
    expect(sentJson).not.toContain('550e8400-e29b-41d4-a716-446655440000')
    expect(receivedReports[0].history.available).toBe(true)
    expect(receivedReports[0].history.sampleCount).toBe(2)
    expect(receivedReports[0].failure.responseBodyExcerpt).toBe(
      '{"error":"Database connection timed out"}',
    )
    expect(firstPost.body.analysis.evidenceSummary.responseBodyIncluded).toBe(true)

    // Second POST (and subsequent identical failure count increment) reuses cache without duplicate call
    await IncidentModel.updateOne({ _id: inc._id }, { $set: { failedChecksCount: 3 } })
    const secondPost = await agent.post(`/api/v1/incidents/${inc._id}/analysis`).send({})
    expect(secondPost.status).toBe(200)
    expect(secondPost.body.analysis.cached).toBe(true)
    expect(mockGemini.analyzeFailure).toHaveBeenCalledTimes(1)

    // Cross-workspace isolation: another user cannot read or analyze this incident
    const { agent: otherAgent } = await registerAndSelectPersonal(app, 'other@example.com')
    const crossRes = await otherAgent.post(`/api/v1/incidents/${inc._id}/analysis`).send({})
    expect(crossRes.status).toBe(404)
  })

  it('surfaces Gemini errors without altering incident state and supports failed endpoint analysis + workspace toggle', async () => {
    const failingGemini: GeminiClientAdapter = {
      isConfigured: () => true,
      getModel: () => 'gemini-3.5-flash-lite',
      analyzeFailure: vi.fn(async () => {
        throw new AiServiceError(504, 'AI_TIMEOUT', 'Gemini analysis timed out after 5000 ms.')
      }),
    }

    const app = buildTestApp({ geminiClient: failingGemini })
    const { agent, workspaceId } = await registerAndSelectPersonal(app)

    const ep = await EndpointModel.create({
      workspaceId,
      name: 'Users API',
      url: 'https://api.example.com/v1/users',
      method: 'GET',
      latestCheck: {
        status: 'failed',
        checkedAt: new Date(),
        statusCode: 500,
        responseTimeMs: 180,
        error: 'Expected status 200 but received 500',
        errorCategory: 'availability',
      },
    })
    const inc = await IncidentModel.create({
      workspaceId,
      endpointId: ep._id,
      endpointName: ep.name,
      endpointUrl: ep.url,
      status: 'open',
      category: 'availability',
      openedAt: new Date(),
      failedChecksCount: 2,
      lastFailureReason: 'Expected status 200 but received 500',
    })

    const errRes = await agent.post(`/api/v1/endpoints/${ep._id}/analysis`).send({})
    expect(errRes.status).toBe(504)
    expect(errRes.body.error.code).toBe('AI_TIMEOUT')

    // Original incident and endpoint state remain intact
    const reloadedIncident = await IncidentModel.findById(inc._id).lean()
    expect(reloadedIncident?.status).toBe('open')
    expect(reloadedIncident?.lastFailureReason).toBe('Expected status 200 but received 500')

    // Rejects analysis on operational endpoints
    const okEp = await EndpointModel.create({
      workspaceId,
      name: 'Healthy API',
      url: 'https://api.example.com/v1/ok',
      method: 'GET',
      latestCheck: {
        status: 'operational',
        checkedAt: new Date(),
        statusCode: 200,
        responseTimeMs: 40,
        error: null,
      },
    })
    const okRes = await agent.post(`/api/v1/endpoints/${okEp._id}/analysis`).send({})
    expect(okRes.status).toBe(400)

    // Workspace owner can disable AI analysis in workspace preferences
    const prefRes = await agent
      .patch(`/api/v1/workspaces/${workspaceId}/preferences`)
      .send({ aiAnalysisEnabled: false })
    expect(prefRes.status).toBe(200)
    expect(prefRes.body.workspace.aiAnalysisEnabled).toBe(false)

    const disabledRes = await agent.post(`/api/v1/incidents/${inc._id}/analysis`).send({})
    expect(disabledRes.status).toBe(403)
    expect(disabledRes.body.error.code).toBe('AI_WORKSPACE_DISABLED')
  })
})
