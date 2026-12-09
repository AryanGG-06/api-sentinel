import { connectDatabase, disconnectDatabase } from './config/database'
import { getEnv } from './config/env'
import { createRedisConnection } from './config/redis'
import {
  createBullMqQueue,
  createBullMqSchedulerAdapter,
  reconcileSchedulesFromDatabase,
} from './services/schedulerService'
import { logger } from './utils/logger'
import { createMonitoringWorker } from './workers/monitoringWorker'

async function startWorker() {
  const env = getEnv()

  await connectDatabase(env.mongodbUri)

  const queueConnection = createRedisConnection(env.redisUrl, 'worker-queue')
  const workerConnection = createRedisConnection(env.redisUrl, 'worker-processor')

  const queue = createBullMqQueue(queueConnection)
  const schedulerAdapter = createBullMqSchedulerAdapter(queue)

  await reconcileSchedulesFromDatabase(schedulerAdapter)

  const worker = createMonitoringWorker({
    connection: workerConnection,
    lockConnection: queueConnection,
    encryptionKey: env.headerEncryptionKey,
    concurrency: env.workerConcurrency,
    captureFailureResponseBody: Boolean(
      env.gemini?.enabled && env.gemini.apiKey && env.gemini.includeResponseBody,
    ),
  })

  logger.info('API Sentinel monitoring worker started', {
    concurrency: env.workerConcurrency,
    nodeEnv: env.nodeEnv,
  })

  let shuttingDown = false
  const shutdown = async (signal: string) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info('Shutting down monitoring worker', { signal })

    try {
      await worker.close()
      await queue.close()
      await Promise.allSettled([queueConnection.quit(), workerConnection.quit()])
      await disconnectDatabase()
    } catch (error) {
      logger.error('Error during worker shutdown', { error })
    } finally {
      process.exit(0)
    }
  }

  process.on('SIGINT', () => void shutdown('SIGINT'))
  process.on('SIGTERM', () => void shutdown('SIGTERM'))
}

startWorker().catch((error) => {
  logger.error('Failed to start monitoring worker', { error })
  process.exit(1)
})
