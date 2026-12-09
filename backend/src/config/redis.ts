import IORedis from 'ioredis'
import { logger } from '../utils/logger'

export function createRedisConnection(redisUrl: string, role: string): IORedis {
  const connection = new IORedis(redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  })

  connection.on('connect', () => {
    logger.info('Redis connected', { role })
  })

  connection.on('error', (error) => {
    logger.error('Redis connection error', { role, error })
  })

  return connection
}
