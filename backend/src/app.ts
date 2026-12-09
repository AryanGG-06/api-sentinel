import cookieParser from 'cookie-parser'
import cors from 'cors'
import express, { Express } from 'express'
import helmet from 'helmet'
import { AppEnv } from './config/env'
import { createAuthMiddleware, createWorkspaceMiddleware } from './middleware/authMiddleware'
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler'
import { createAuthRoutes } from './routes/authRoutes'
import { createAiRoutes } from './routes/aiRoutes'
import { createEndpointRoutes } from './routes/endpointRoutes'
import { createHealthRoutes } from './routes/healthRoutes'
import { createIncidentRoutes } from './routes/incidentRoutes'
import { createInvitationRoutes } from './routes/invitationRoutes'
import { createOverviewRoutes } from './routes/overviewRoutes'
import { createWorkspaceRoutes } from './routes/workspaceRoutes'
import { AuthService } from './services/authService'
import { AuthTokenService, DistributedLockAdapter } from './services/authTokenService'
import { EndpointService } from './services/endpointService'
import { FailureAnalysisService } from './services/failureAnalysisService'
import { GeminiClient, GeminiClientAdapter } from './services/geminiClient'
import { InvitationService } from './services/invitationService'
import { MonitoringSchedulerAdapter } from './services/schedulerService'
import { WorkspaceService } from './services/workspaceService'
import { DnsLookupFn, defaultDnsLookup } from './utils/ssrf'

export interface CreateAppDeps {
  env: AppEnv
  scheduler: MonitoringSchedulerAdapter
  pingRedis: () => Promise<boolean>
  dnsLookup?: DnsLookupFn
  authLockAdapter?: DistributedLockAdapter
  bcryptRounds?: number
  geminiClient?: GeminiClientAdapter
}

export function createApp(deps: CreateAppDeps): Express {
  const {
    env,
    scheduler,
    pingRedis,
    dnsLookup = defaultDnsLookup,
    authLockAdapter,
    bcryptRounds,
  } = deps
  const app = express()

  app.use(helmet())
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin || env.frontendOrigins.includes(origin)) {
          callback(null, true)
          return
        }
        callback(new Error('Origin not allowed by CORS'))
      },
      credentials: true,
    }),
  )
  app.use(cookieParser())
  app.use(express.json({ limit: '128kb' }))

  app.use('/api/v1/health', createHealthRoutes({ pingRedis }))

  const workspaceService = new WorkspaceService()
  const invitationService = new InvitationService(workspaceService, env.inviteTtlDays)
  const authService = new AuthService(
    workspaceService,
    invitationService,
    env.sessionTtlDays,
    bcryptRounds ?? (env.nodeEnv === 'test' ? 4 : 12),
  )

  const authMiddleware = createAuthMiddleware(env, authService)
  const workspaceMiddleware = createWorkspaceMiddleware(env, workspaceService)

  const authTokenService = new AuthTokenService(env.headerEncryptionKey, {
    dnsLookup,
    lockAdapter: authLockAdapter,
  })
  const endpointService = new EndpointService(
    scheduler,
    env.headerEncryptionKey,
    dnsLookup,
    authTokenService,
  )

  const geminiEnv = env.gemini ?? {
    enabled: false,
    model: 'gemini-3.5-flash-lite',
    includeResponseBody: false,
    timeoutMs: 10000,
    rateLimitPerHour: 30,
  }
  const geminiClient =
    deps.geminiClient ??
    new GeminiClient({
      apiKey: geminiEnv.apiKey,
      model: geminiEnv.model,
      timeoutMs: geminiEnv.timeoutMs,
    })
  const failureAnalysisService = new FailureAnalysisService(
    geminiEnv,
    geminiClient,
    env.headerEncryptionKey,
  )

  app.use('/api/v1/auth', createAuthRoutes(env, authService, authMiddleware))
  app.use(
    '/api/v1/workspaces',
    authMiddleware,
    createWorkspaceRoutes(env, workspaceService, invitationService),
  )
  app.use('/api/v1/invitations', authMiddleware, createInvitationRoutes(invitationService))
  app.use('/api/v1/ai', authMiddleware, workspaceMiddleware, createAiRoutes(failureAnalysisService))
  app.use(
    '/api/v1/overview',
    authMiddleware,
    workspaceMiddleware,
    createOverviewRoutes(env.headerEncryptionKey),
  )
  app.use(
    '/api/v1/endpoints',
    authMiddleware,
    workspaceMiddleware,
    createEndpointRoutes(endpointService, failureAnalysisService),
  )
  app.use(
    '/api/v1/incidents',
    authMiddleware,
    workspaceMiddleware,
    createIncidentRoutes(failureAnalysisService),
  )

  app.use('/api', notFoundHandler)
  app.use(createErrorHandler(env.nodeEnv))

  return app
}
