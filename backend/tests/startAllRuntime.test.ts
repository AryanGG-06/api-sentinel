import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import express from 'express'
import mongoose from 'mongoose'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from '../src/app'
import { AppEnv } from '../src/config/env'
import {
  createRedisPing,
  registerGracefulShutdown,
  RuntimeDeps,
  startAllRuntime,
} from '../src/runtime'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'

function createTestEnv(port = 0): AppEnv {
  return {
    nodeEnv: 'test',
    port,
    frontendOrigins: ['http://localhost:8443'],
    mongodbUri: 'mongodb://127.0.0.1:27017/api_sentinel_test',
    redisUrl: 'redis://127.0.0.1:6379',
    headerEncryptionKey: crypto.randomBytes(32),
    allowDevApiKeyAuth: false,
    allowInsecureDevAuth: false,
    sessionCookieName: 'api_sentinel_session',
    sessionTtlDays: 7,
    inviteTtlDays: 7,
    workerConcurrency: 3,
  }
}

function createStubScheduler(): MonitoringSchedulerAdapter {
  return {
    upsertSchedule: vi.fn(async () => {}),
    removeSchedule: vi.fn(async () => {}),
    listSchedules: vi.fn(async () => []),
    enqueueImmediateCheck: vi.fn(async () => {}),
  }
}

function createFakeDeps(events: string[], overrides: Partial<RuntimeDeps> = {}) {
  const createdRoles: string[] = []
  const queueClose = vi.fn(async () => {
    events.push('queue.close')
  })
  const workerClose = vi.fn(async () => {
    events.push('worker.close')
  })
  const redisConnections: Array<{ role: string; status: string; quit: ReturnType<typeof vi.fn> }> = []

  const deps: Partial<RuntimeDeps> = {
    getEnv: () => createTestEnv(0),
    connectDatabase: vi.fn(async () => {
      events.push('db.connect')
    }),
    disconnectDatabase: vi.fn(async () => {
      events.push('db.disconnect')
    }),
    countLegacyUnscopedRecords: vi.fn(async () => ({ total: 0 })),
    createRedisConnection: vi.fn((_url: string, role: string) => {
      createdRoles.push(role)
      const conn = {
        role,
        status: 'ready',
        ping: vi.fn(async () => 'PONG'),
        quit: vi.fn(async () => {
          conn.status = 'end'
          events.push(`redis.quit:${role}`)
          return 'OK'
        }),
        disconnect: vi.fn(() => {
          conn.status = 'end'
        }),
      }
      redisConnections.push(conn)
      return conn as unknown as ReturnType<NonNullable<RuntimeDeps['createRedisConnection']>>
    }),
    createBullMqQueue: vi.fn(() => {
      events.push('queue.create')
      return {
        close: queueClose,
      } as unknown as ReturnType<NonNullable<RuntimeDeps['createBullMqQueue']>>
    }),
    createBullMqSchedulerAdapter: vi.fn(() => {
      events.push('scheduler.create')
      return createStubScheduler()
    }),
    reconcileSchedulesFromDatabase: vi.fn(async () => {
      events.push('schedules.reconcile')
      return { upserted: 1, removed: 0, unchanged: 0 }
    }),
    createMonitoringWorker: vi.fn(() => {
      events.push('worker.create')
      return {
        close: workerClose,
      } as unknown as ReturnType<NonNullable<RuntimeDeps['createMonitoringWorker']>>
    }),
    createApp: vi.fn(() => {
      const app = express()
      app.get('/api/v1/health', (_req, res) => {
        res.status(200).json({ status: 'ok' })
      })
      return app
    }),
    ...overrides,
  }

  return { deps, createdRoles, queueClose, workerClose, redisConnections }
}

describe('Combined startup and graceful shutdown runtime', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('starts API and single worker once, reconciles schedules, and closes resources cleanly without duplicate disconnects', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
    const events: string[] = []
    const { deps, createdRoles, queueClose, workerClose } = createFakeDeps(events)

    const runtime = await startAllRuntime({ deps })

    expect(deps.connectDatabase).toHaveBeenCalledTimes(1)
    expect(deps.createBullMqQueue).toHaveBeenCalledTimes(1)
    expect(deps.createBullMqSchedulerAdapter).toHaveBeenCalledTimes(1)
    expect(deps.reconcileSchedulesFromDatabase).toHaveBeenCalledTimes(1)
    expect(deps.createMonitoringWorker).toHaveBeenCalledTimes(1)
    expect(createdRoles).toEqual(['api-server', 'worker-processor'])
    expect(runtime.api.server.listening).toBe(true)

    const address = runtime.api.server.address()
    expect(address && typeof address !== 'string').toBe(true)

    // Calling close multiple times must remain idempotent and never duplicate disconnects.
    await Promise.all([runtime.close(), runtime.close()])
    await runtime.close()

    expect(workerClose).toHaveBeenCalledTimes(1)
    expect(queueClose).toHaveBeenCalledTimes(1)
    expect(deps.disconnectDatabase).toHaveBeenCalledTimes(1)
    expect(runtime.api.server.listening).toBe(false)
    expect(exitSpy).not.toHaveBeenCalled()

    expect(events.indexOf('worker.close')).toBeLessThan(events.indexOf('queue.close'))
    expect(events.indexOf('queue.close')).toBeLessThan(events.indexOf('redis.quit:api-server'))
    expect(events.indexOf('redis.quit:api-server')).toBeLessThan(events.indexOf('db.disconnect'))
  })

  it('cleans up HTTP server, queue, Redis, and MongoDB if worker schedule reconciliation fails during startup', async () => {
    const events: string[] = []
    const { deps } = createFakeDeps(events, {
      reconcileSchedulesFromDatabase: vi.fn(async () => {
        events.push('schedules.reconcile.fail')
        throw new Error('Redis unavailable during reconcile')
      }),
    })

    await expect(startAllRuntime({ deps })).rejects.toThrow('Redis unavailable during reconcile')

    expect(deps.createMonitoringWorker).not.toHaveBeenCalled()
    expect(events).toContain('queue.close')
    expect(events).toContain('redis.quit:api-server')
    expect(events).toContain('redis.quit:worker-processor')
    expect(deps.disconnectDatabase).toHaveBeenCalledTimes(1)
  })

  it('registerGracefulShutdown triggers close once on repeated SIGTERM/SIGINT signals', async () => {
    const closeFn = vi.fn(async () => {})
    const onExit = vi.fn()

    const unregister = registerGracefulShutdown('combined test', closeFn, onExit)
    try {
      process.emit('SIGTERM', 'SIGTERM')
      process.emit('SIGINT', 'SIGINT')

      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(closeFn).toHaveBeenCalledTimes(1)
      expect(onExit).toHaveBeenCalledTimes(1)
      expect(onExit).toHaveBeenCalledWith(0)
    } finally {
      unregister()
    }
  })
})

describe('Health check endpoint and Redis ping timeout', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function buildHealthApp(pingRedis: () => Promise<boolean>) {
    return createApp({
      env: createTestEnv(0),
      scheduler: createStubScheduler(),
      pingRedis,
    })
  }

  function invokeApp(
    app: ReturnType<typeof createApp>,
    method: string,
    url: string,
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const req = Object.assign(new EventEmitter(), {
        method,
        url,
        originalUrl: url,
        headers: {},
        socket: { remoteAddress: '127.0.0.1' },
      }) as unknown as http.IncomingMessage

      const chunks: Buffer[] = []
      const headers = new Map<string, number | string | readonly string[]>()

      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        setHeader(name: string, value: number | string | readonly string[]) {
          headers.set(name.toLowerCase(), value)
          return res
        },
        getHeader(name: string) {
          return headers.get(name.toLowerCase())
        },
        removeHeader(name: string) {
          headers.delete(name.toLowerCase())
        },
        writeHead(code: number) {
          res.statusCode = code
          return res
        },
        write(chunk: Buffer | string) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          return true
        },
        end(chunk?: Buffer | string) {
          if (chunk) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
          }
          const raw = Buffer.concat(chunks).toString('utf8')
          resolve({
            status: res.statusCode,
            body: raw ? (JSON.parse(raw) as Record<string, unknown>) : {},
          })
          return res
        },
      }) as unknown as http.ServerResponse & { statusCode: number }

      app(req, res, (err?: unknown) => {
        if (err) reject(err)
        else resolve({ status: 404, body: {} })
      })
    })
  }

  it('returns 200 when MongoDB and Redis are healthy, and 503 when either is unavailable', async () => {
    const readyStateSpy = vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(1)
    const healthyApp = buildHealthApp(async () => true)
    const okRes = await invokeApp(healthyApp, 'GET', '/api/v1/health')
    expect(okRes.status).toBe(200)
    expect(okRes.body.status).toBe('ok')
    expect(okRes.body.services).toEqual({ mongodb: 'connected', redis: 'connected' })

    const redisDownApp = buildHealthApp(async () => {
      throw new Error('Redis connection refused')
    })
    const redisFailRes = await invokeApp(redisDownApp, 'GET', '/api/v1/health')
    expect(redisFailRes.status).toBe(503)
    expect(redisFailRes.body.status).toBe('degraded')
    expect(redisFailRes.body.services).toEqual({ mongodb: 'connected', redis: 'disconnected' })

    readyStateSpy.mockReturnValue(0)
    const mongoDownApp = buildHealthApp(async () => true)
    const mongoFailRes = await invokeApp(mongoDownApp, 'GET', '/api/v1/health')
    expect(mongoFailRes.status).toBe(503)
    expect(mongoFailRes.body.status).toBe('degraded')
    expect(mongoFailRes.body.services).toEqual({ mongodb: 'disconnected', redis: 'connected' })
  })

  it('createRedisPing returns false when ping hangs past timeout', async () => {
    const hangingRedis = {
      ping: () => new Promise<string>(() => {}),
    }
    const ping = createRedisPing(hangingRedis, 25)
    await expect(ping()).resolves.toBe(false)
  })
})
