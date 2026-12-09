import { Job, Worker } from 'bullmq'
import IORedis from 'ioredis'
import { AuthTokenService, createRedisLockAdapter } from '../services/authTokenService'
import { runEndpointCheck } from '../services/monitoringService'
import { MONITORING_QUEUE_NAME, MonitoringJobData } from '../services/schedulerService'
import { logger } from '../utils/logger'

export function createMonitoringWorker(params: {
  connection: IORedis
  lockConnection?: IORedis
  encryptionKey: Buffer
  concurrency: number
  captureFailureResponseBody?: boolean
}): Worker<MonitoringJobData> {
  const {
    connection,
    lockConnection,
    encryptionKey,
    concurrency,
    captureFailureResponseBody = false,
  } = params
  const authTokenService = new AuthTokenService(encryptionKey, {
    lockAdapter: createRedisLockAdapter(lockConnection ?? connection),
  })

  const worker = new Worker<MonitoringJobData>(
    MONITORING_QUEUE_NAME,
    async (job: Job<MonitoringJobData>) => {
      const endpointId = job.data?.endpointId
      if (!endpointId) {
        throw new Error('Monitoring job is missing endpointId')
      }
      return runEndpointCheck(endpointId, encryptionKey, {
        authTokenService,
        captureFailureResponseBody,
      })
    },
    {
      connection,
      concurrency,
    },
  )

  worker.on('failed', (job, err) => {
    logger.error('Monitoring job failed', {
      jobId: job?.id,
      endpointId: job?.data?.endpointId,
      error: err,
    })
  })

  worker.on('error', (err) => {
    logger.error('Monitoring worker error', { error: err })
  })

  return worker
}
