import { createApp } from './app'
import { connectDatabase, disconnectDatabase } from './config/database'
import { getEnv } from './config/env'
import { createRedisConnection } from './config/redis'
import { createRedisLockAdapter } from './services/authTokenService'
import { countLegacyUnscopedRecords } from './services/migrationService'
import { createBullMqQueue, createBullMqSchedulerAdapter } from './services/schedulerService'
import { logger } from './utils/logger'

async function startServer() {
  const env = getEnv()

  if (env.nodeEnv === 'development' && env.allowDevApiKeyAuth) {
    logger.warn(
      'ALLOW_DEV_API_KEY_AUTH=true is active in development. Do not use this setting outside local development.',
    )
  }

  await connectDatabase(env.mongodbUri)

  const legacyCounts = await countLegacyUnscopedRecords()
  if (legacyCounts.total > 0) {
    logger.warn(
      'Legacy records without workspaceId detected. They remain isolated until migrated via npm run migrate:legacy-workspace -- --owner-email=<email>',
      { ...legacyCounts },
    )
  }

  const redisConnection = createRedisConnection(env.redisUrl, 'api-server')
  const queue = createBullMqQueue(redisConnection)
  const scheduler = createBullMqSchedulerAdapter(queue)

  const app = createApp({
    env,
    scheduler,
    authLockAdapter: createRedisLockAdapter(redisConnection),
    pingRedis: async () => {
      const pong = await redisConnection.ping()
      return pong === 'PONG'
    },
  })

  const server = app.listen(env.port, () => {
    logger.info('API Sentinel server listening', {
      port: env.port,
      nodeEnv: env.nodeEnv,
      allowedOrigins: env.frontendOrigins,
    })
  })

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info('Shutting down API server', { signal })

    server.close(async () => {
      try {
        await queue.close()
        await redisConnection.quit()
        await disconnectDatabase()
      } catch (error) {
        logger.error('Error during API server shutdown', { error })
      } finally {
        process.exit(0)
      }
    })
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

startServer().catch((error) => {
  logger.error('Failed to start API server', { error })
  process.exit(1)
})
