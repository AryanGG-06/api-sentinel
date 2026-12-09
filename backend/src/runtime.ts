import http from 'node:http'
import { Express } from 'express'
import { Worker } from 'bullmq'
import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import { createApp } from './app'
import { connectDatabase, disconnectDatabase } from './config/database'
import { AppEnv, getEnv } from './config/env'
import { createRedisConnection } from './config/redis'
import { createRedisLockAdapter } from './services/authTokenService'
import { countLegacyUnscopedRecords } from './services/migrationService'
import {
  createBullMqQueue,
  createBullMqSchedulerAdapter,
  MonitoringJobData,
  MonitoringSchedulerAdapter,
  reconcileSchedulesFromDatabase,
} from './services/schedulerService'
import { logger } from './utils/logger'
import { createMonitoringWorker } from './workers/monitoringWorker'

export interface SharedQueueResources {
  connection: IORedis
  queue: Queue<MonitoringJobData>
  scheduler: MonitoringSchedulerAdapter
}

export interface RuntimeDeps {
  getEnv: () => AppEnv
  connectDatabase: (mongodbUri: string) => Promise<void>
  disconnectDatabase: () => Promise<void>
  countLegacyUnscopedRecords: typeof countLegacyUnscopedRecords
  createRedisConnection: (redisUrl: string, role: string) => IORedis
  createBullMqQueue: (connection: IORedis) => Queue<MonitoringJobData>
  createBullMqSchedulerAdapter: (queue: Queue<MonitoringJobData>) => MonitoringSchedulerAdapter
  reconcileSchedulesFromDatabase: (adapter: MonitoringSchedulerAdapter) => Promise<unknown>
  createMonitoringWorker: typeof createMonitoringWorker
  createApp: typeof createApp
}

const defaultDeps: RuntimeDeps = {
  getEnv,
  connectDatabase,
  disconnectDatabase,
  countLegacyUnscopedRecords,
  createRedisConnection,
  createBullMqQueue,
  createBullMqSchedulerAdapter,
  reconcileSchedulesFromDatabase,
  createMonitoringWorker,
  createApp,
}

export interface ApiRuntime {
  env: AppEnv
  app: Express
  server: http.Server
  queue: Queue<MonitoringJobData>
  scheduler: MonitoringSchedulerAdapter
  redisConnection: IORedis
  closeHttpServer: () => Promise<void>
  close: () => Promise<void>
}

export interface WorkerRuntime {
  env: AppEnv
  worker: Worker<MonitoringJobData>
  queue: Queue<MonitoringJobData>
  queueConnection: IORedis
  workerConnection: IORedis
  close: () => Promise<void>
}

export interface CombinedRuntime {
  env: AppEnv
  api: ApiRuntime
  worker: WorkerRuntime
  close: () => Promise<void>
}

export function createRedisPing(
  redisConnection: Pick<IORedis, 'ping'>,
  timeoutMs = 2000,
): () => Promise<boolean> {
  return async () => {
    let timer: NodeJS.Timeout | undefined
    try {
      const result = await Promise.race([
        redisConnection.ping().then((pong) => pong === 'PONG'),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs)
        }),
      ])
      return result
    } catch {
      return false
    } finally {
      if (timer) clearTimeout(timer)
    }
  }
}

async function closeHttpServerInstance(server: http.Server): Promise<void> {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close((err) => {
      if (err) reject(err)
      else resolve()
    })
    server.closeIdleConnections?.()
  })
}

async function quitRedisSafely(connection: IORedis, role: string): Promise<void> {
  if (connection.status === 'end') return
  try {
    await connection.quit()
  } catch (error) {
    logger.warn('Redis quit failed during shutdown; forcing disconnect', { role, error })
    connection.disconnect()
  }
}

async function runShutdownSteps(steps: Array<() => Promise<void>>): Promise<void> {
  const errors: unknown[] = []
  for (const step of steps) {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw errors[0]
  }
}

export async function startApiRuntime(options?: {
  env?: AppEnv
  manageDatabase?: boolean
  deps?: Partial<RuntimeDeps>
}): Promise<ApiRuntime> {
  const deps: RuntimeDeps = { ...defaultDeps, ...options?.deps }
  const manageDatabase = options?.manageDatabase ?? true
  const env = options?.env ?? deps.getEnv()

  if (env.nodeEnv === 'development' && env.allowDevApiKeyAuth) {
    logger.warn(
      'ALLOW_DEV_API_KEY_AUTH=true is active in development. Do not use this setting outside local development.',
    )
  }

  if (manageDatabase) {
    await deps.connectDatabase(env.mongodbUri)
  }

  let redisConnection: IORedis | null = null
  let queue: Queue<MonitoringJobData> | null = null
  let scheduler: MonitoringSchedulerAdapter
  let app: Express
  let server: http.Server

  try {
    const legacyCounts = await deps.countLegacyUnscopedRecords()
    if (legacyCounts.total > 0) {
      logger.warn(
        'Legacy records without workspaceId detected. They remain isolated until migrated via npm run migrate:legacy-workspace -- --owner-email=<email>',
        { ...legacyCounts },
      )
    }

    redisConnection = deps.createRedisConnection(env.redisUrl, 'api-server')
    queue = deps.createBullMqQueue(redisConnection)
    scheduler = deps.createBullMqSchedulerAdapter(queue)

    app = deps.createApp({
      env,
      scheduler,
      authLockAdapter: createRedisLockAdapter(redisConnection),
      pingRedis: createRedisPing(redisConnection),
    })

    server = await new Promise<http.Server>((resolve, reject) => {
      const instance = app.listen(env.port, () => {
        logger.info('API Sentinel server listening', {
          port: env.port,
          nodeEnv: env.nodeEnv,
          allowedOrigins: env.frontendOrigins,
        })
        resolve(instance)
      })
      instance.once('error', reject)
    })
  } catch (error) {
    const cleanupQueue = queue
    const cleanupRedis = redisConnection
    await Promise.allSettled([
      cleanupQueue ? cleanupQueue.close() : Promise.resolve(),
      cleanupRedis ? quitRedisSafely(cleanupRedis, 'api-server') : Promise.resolve(),
      manageDatabase ? deps.disconnectDatabase() : Promise.resolve(),
    ])
    throw error
  }

  const activeRedis = redisConnection
  const activeQueue = queue

  let serverClosed = false
  const closeHttpServer = async () => {
    if (serverClosed) return
    serverClosed = true
    await closeHttpServerInstance(server)
  }

  let closePromise: Promise<void> | null = null
  const close = () => {
    if (!closePromise) {
      closePromise = runShutdownSteps([
        () => closeHttpServer(),
        () => activeQueue.close(),
        () => quitRedisSafely(activeRedis, 'api-server'),
        ...(manageDatabase ? [() => deps.disconnectDatabase()] : []),
      ])
    }
    return closePromise
  }

  return {
    env,
    app,
    server,
    queue: activeQueue,
    scheduler,
    redisConnection: activeRedis,
    closeHttpServer,
    close,
  }
}

export async function startWorkerRuntime(options?: {
  env?: AppEnv
  manageDatabase?: boolean
  sharedQueue?: SharedQueueResources
  deps?: Partial<RuntimeDeps>
}): Promise<WorkerRuntime> {
  const deps: RuntimeDeps = { ...defaultDeps, ...options?.deps }
  const manageDatabase = options?.manageDatabase ?? true
  const env = options?.env ?? deps.getEnv()

  if (manageDatabase) {
    await deps.connectDatabase(env.mongodbUri)
  }

  const ownsQueue = !options?.sharedQueue
  const queueConnection = options?.sharedQueue?.connection ?? deps.createRedisConnection(env.redisUrl, 'worker-queue')
  const workerConnection = deps.createRedisConnection(env.redisUrl, 'worker-processor')
  const queue = options?.sharedQueue?.queue ?? deps.createBullMqQueue(queueConnection)
  const schedulerAdapter = options?.sharedQueue?.scheduler ?? deps.createBullMqSchedulerAdapter(queue)

  let worker: Worker<MonitoringJobData>
  try {
    await deps.reconcileSchedulesFromDatabase(schedulerAdapter)

    worker = deps.createMonitoringWorker({
      connection: workerConnection,
      lockConnection: queueConnection,
      encryptionKey: env.headerEncryptionKey,
      concurrency: env.workerConcurrency,
      captureFailureResponseBody: Boolean(
        env.gemini?.enabled && env.gemini.apiKey && env.gemini.includeResponseBody,
      ),
    })
  } catch (error) {
    await Promise.allSettled([
      ownsQueue ? queue.close() : Promise.resolve(),
      ownsQueue ? quitRedisSafely(queueConnection, 'worker-queue') : Promise.resolve(),
      quitRedisSafely(workerConnection, 'worker-processor'),
      manageDatabase ? deps.disconnectDatabase() : Promise.resolve(),
    ])
    throw error
  }

  logger.info('API Sentinel monitoring worker started', {
    concurrency: env.workerConcurrency,
    nodeEnv: env.nodeEnv,
  })

  let closePromise: Promise<void> | null = null
  const close = () => {
    if (!closePromise) {
      closePromise = runShutdownSteps([
        () => worker.close(),
        ...(ownsQueue
          ? [() => queue.close(), () => quitRedisSafely(queueConnection, 'worker-queue')]
          : []),
        () => quitRedisSafely(workerConnection, 'worker-processor'),
        ...(manageDatabase ? [() => deps.disconnectDatabase()] : []),
      ])
    }
    return closePromise
  }

  return {
    env,
    worker,
    queue,
    queueConnection,
    workerConnection,
    close,
  }
}

export async function startAllRuntime(options?: {
  deps?: Partial<RuntimeDeps>
}): Promise<CombinedRuntime> {
  const deps: RuntimeDeps = { ...defaultDeps, ...options?.deps }
  const env = deps.getEnv()

  await deps.connectDatabase(env.mongodbUri)

  let api: ApiRuntime | null = null
  let worker: WorkerRuntime | null = null

  try {
    api = await startApiRuntime({
      env,
      manageDatabase: false,
      deps,
    })

    worker = await startWorkerRuntime({
      env,
      manageDatabase: false,
      sharedQueue: {
        connection: api.redisConnection,
        queue: api.queue,
        scheduler: api.scheduler,
      },
      deps,
    })
  } catch (error) {
    if (worker) {
      await Promise.allSettled([worker.close()])
    }
    if (api) {
      await Promise.allSettled([api.close()])
    }
    await Promise.allSettled([deps.disconnectDatabase()])
    throw error
  }

  let closePromise: Promise<void> | null = null
  const close = () => {
    if (!closePromise) {
      // Stop accepting new HTTP traffic first, then drain the worker before closing shared queue/Redis/MongoDB.
      closePromise = runShutdownSteps([
        () => api.closeHttpServer(),
        () => worker.close(),
        () => api.close(),
        () => deps.disconnectDatabase(),
      ])
    }
    return closePromise
  }

  return {
    env,
    api,
    worker,
    close,
  }
}

export function registerGracefulShutdown(
  label: string,
  closeFn: () => Promise<void>,
  onExit: (code: number) => void = (code) => process.exit(code),
): () => void {
  let shuttingDown = false

  const handleSignal = (signal: NodeJS.Signals) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info(`Shutting down ${label}`, { signal })

    void closeFn()
      .then(() => {
        onExit(0)
      })
      .catch((error) => {
        logger.error(`Error during ${label} shutdown`, { error })
        onExit(1)
      })
  }

  process.on('SIGINT', handleSignal)
  process.on('SIGTERM', handleSignal)

  return () => {
    process.off('SIGINT', handleSignal)
    process.off('SIGTERM', handleSignal)
  }
}
