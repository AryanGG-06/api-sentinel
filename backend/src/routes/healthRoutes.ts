import { Router } from 'express'
import mongoose from 'mongoose'

export interface HealthCheckDeps {
  pingRedis: () => Promise<boolean>
}

export function createHealthRoutes(deps: HealthCheckDeps): Router {
  const router = Router()

  router.get('/', async (_req, res) => {
    const mongoReady = mongoose.connection.readyState === 1
    let redisReady = false
    try {
      redisReady = await deps.pingRedis()
    } catch {
      redisReady = false
    }

    const healthy = mongoReady && redisReady
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      services: {
        mongodb: mongoReady ? 'connected' : 'disconnected',
        redis: redisReady ? 'connected' : 'disconnected',
      },
      timestamp: new Date().toISOString(),
    })
  })

  return router
}
