import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import { EndpointModel } from '../models/Endpoint'
import { MonitoringIntervalMinutes } from '../types/monitoring'
import { logger } from '../utils/logger'

export const MONITORING_QUEUE_NAME = 'endpoint-monitoring'
export const CHECK_ENDPOINT_JOB_NAME = 'check-endpoint'

export interface MonitoringJobData {
  endpointId: string
}

export interface ScheduledEndpointTarget {
  id: string
  intervalMinutes: MonitoringIntervalMinutes
  enabled: boolean
}

export interface ExistingJobScheduler {
  id: string
  every?: number
}

export interface MonitoringSchedulerAdapter {
  upsertSchedule(schedulerId: string, intervalMs: number, endpointId: string): Promise<void>
  removeSchedule(schedulerId: string): Promise<void>
  listSchedules(): Promise<ExistingJobScheduler[]>
  enqueueImmediateCheck(endpointId: string): Promise<void>
}

export function getSchedulerId(endpointId: string): string {
  return `endpoint-${endpointId}`
}

export function intervalMinutesToMs(minutes: MonitoringIntervalMinutes): number {
  return minutes * 60 * 1000
}

export function createBullMqQueue(connection: IORedis): Queue<MonitoringJobData> {
  return new Queue<MonitoringJobData>(MONITORING_QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      removeOnComplete: 100,
      removeOnFail: 200,
    },
  })
}

export function createBullMqSchedulerAdapter(queue: Queue<MonitoringJobData>): MonitoringSchedulerAdapter {
  return {
    async upsertSchedule(schedulerId, intervalMs, endpointId) {
      await queue.upsertJobScheduler(
        schedulerId,
        { every: intervalMs },
        {
          name: CHECK_ENDPOINT_JOB_NAME,
          data: { endpointId },
          opts: {
            removeOnComplete: 100,
            removeOnFail: 200,
          },
        },
      )
    },

    async removeSchedule(schedulerId) {
      await queue.removeJobScheduler(schedulerId)
    },

    async listSchedules() {
      const schedulers = await queue.getJobSchedulers(0, -1, true)
      return schedulers.map((item) => ({
        id: item.id ?? item.key,
        every: item.every !== undefined ? Number(item.every) : undefined,
      }))
    },

    async enqueueImmediateCheck(endpointId) {
      await queue.add(
        CHECK_ENDPOINT_JOB_NAME,
        { endpointId },
        {
          jobId: `immediate-${endpointId}-${Date.now()}`,
          removeOnComplete: 100,
          removeOnFail: 200,
        },
      )
    },
  }
}

export async function syncEndpointSchedule(
  endpoint: ScheduledEndpointTarget,
  adapter: MonitoringSchedulerAdapter,
  options: { triggerImmediate?: boolean } = {},
): Promise<void> {
  const schedulerId = getSchedulerId(endpoint.id)
  if (endpoint.enabled) {
    const intervalMs = intervalMinutesToMs(endpoint.intervalMinutes)
    await adapter.upsertSchedule(schedulerId, intervalMs, endpoint.id)
    if (options.triggerImmediate) {
      await adapter.enqueueImmediateCheck(endpoint.id)
    }
  } else {
    await adapter.removeSchedule(schedulerId)
  }
}

export async function removeEndpointSchedule(
  endpointId: string,
  adapter: MonitoringSchedulerAdapter,
): Promise<void> {
  await adapter.removeSchedule(getSchedulerId(endpointId))
}

export interface ReconcileSummary {
  upserted: number
  removed: number
  unchanged: number
}

/**
 * Reconciles BullMQ job schedulers against MongoDB endpoints (the source of truth).
 * - Adds missing schedules for enabled endpoints
 * - Updates schedules whose interval changed
 * - Removes schedules for paused or deleted endpoints
 */
export async function reconcileSchedules(
  endpoints: ScheduledEndpointTarget[],
  adapter: MonitoringSchedulerAdapter,
): Promise<ReconcileSummary> {
  const existing = await adapter.listSchedules()
  const existingById = new Map<string, ExistingJobScheduler>()
  for (const scheduler of existing) {
    existingById.set(scheduler.id, scheduler)
  }

  const desiredEnabledById = new Map<string, { endpointId: string; intervalMs: number }>()
  for (const endpoint of endpoints) {
    if (endpoint.enabled) {
      desiredEnabledById.set(getSchedulerId(endpoint.id), {
        endpointId: endpoint.id,
        intervalMs: intervalMinutesToMs(endpoint.intervalMinutes),
      })
    }
  }

  let removed = 0
  for (const scheduler of existing) {
    if (!desiredEnabledById.has(scheduler.id)) {
      await adapter.removeSchedule(scheduler.id)
      removed += 1
    }
  }

  let upserted = 0
  let unchanged = 0
  for (const [schedulerId, desired] of desiredEnabledById.entries()) {
    const current = existingById.get(schedulerId)
    if (!current || current.every !== desired.intervalMs) {
      await adapter.upsertSchedule(schedulerId, desired.intervalMs, desired.endpointId)
      upserted += 1
    } else {
      unchanged += 1
    }
  }

  return { upserted, removed, unchanged }
}

export async function reconcileSchedulesFromDatabase(
  adapter: MonitoringSchedulerAdapter,
): Promise<ReconcileSummary> {
  const [docs, unmigratedCount] = await Promise.all([
    EndpointModel.find(
      { workspaceId: { $exists: true, $ne: null } },
      { _id: 1, intervalMinutes: 1, enabled: 1 },
    ).lean(),
    EndpointModel.countDocuments({
      $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }],
    }),
  ])

  if (unmigratedCount > 0) {
    logger.warn('Detected legacy endpoints without workspaceId; run npm run migrate:legacy-workspace', {
      unmigratedCount,
    })
  }

  const targets: ScheduledEndpointTarget[] = docs.map((doc) => ({
    id: String(doc._id),
    intervalMinutes: doc.intervalMinutes,
    enabled: doc.enabled,
  }))

  const summary = await reconcileSchedules(targets, adapter)
  logger.info('Reconciled monitoring schedules from MongoDB', {
    totalEndpoints: targets.length,
    ...summary,
  })
  return summary
}
