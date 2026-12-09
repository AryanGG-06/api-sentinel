import { describe, expect, it } from 'vitest'
import {
  ExistingJobScheduler,
  MonitoringSchedulerAdapter,
  getSchedulerId,
  intervalMinutesToMs,
  reconcileSchedules,
  removeEndpointSchedule,
  syncEndpointSchedule,
} from '../src/services/schedulerService'

function createInMemoryScheduler(): {
  adapter: MonitoringSchedulerAdapter
  schedules: Map<string, { every: number; endpointId: string }>
  immediateChecks: string[]
} {
  const schedules = new Map<string, { every: number; endpointId: string }>()
  const immediateChecks: string[] = []

  const adapter: MonitoringSchedulerAdapter = {
    async upsertSchedule(schedulerId, intervalMs, endpointId) {
      schedules.set(schedulerId, { every: intervalMs, endpointId })
    },
    async removeSchedule(schedulerId) {
      schedules.delete(schedulerId)
    },
    async listSchedules(): Promise<ExistingJobScheduler[]> {
      return Array.from(schedules.entries()).map(([id, value]) => ({
        id,
        every: value.every,
      }))
    },
    async enqueueImmediateCheck(endpointId) {
      immediateChecks.push(endpointId)
    },
  }

  return { adapter, schedules, immediateChecks }
}

describe('scheduling lifecycle', () => {
  it('schedules enabled endpoints, updates intervals, pauses, and deletes schedules', async () => {
    const { adapter, schedules, immediateChecks } = createInMemoryScheduler()
    const id = 'ep-101'

    await syncEndpointSchedule({ id, intervalMinutes: 5, enabled: true }, adapter, {
      triggerImmediate: true,
    })
    expect(schedules.get(getSchedulerId(id))).toEqual({
      every: intervalMinutesToMs(5),
      endpointId: id,
    })
    expect(immediateChecks).toEqual([id])

    // Update interval to 30 min
    await syncEndpointSchedule({ id, intervalMinutes: 30, enabled: true }, adapter)
    expect(schedules.size).toBe(1)
    expect(schedules.get(getSchedulerId(id))?.every).toBe(intervalMinutesToMs(30))

    // Pause removes schedule
    await syncEndpointSchedule({ id, intervalMinutes: 30, enabled: false }, adapter)
    expect(schedules.size).toBe(0)

    // Resume adds it back, delete removes it
    await syncEndpointSchedule({ id, intervalMinutes: 10, enabled: true }, adapter)
    expect(schedules.size).toBe(1)
    await removeEndpointSchedule(id, adapter)
    expect(schedules.size).toBe(0)
  })

  it('reconciles schedules from MongoDB source of truth without duplicates', async () => {
    const { adapter, schedules } = createInMemoryScheduler()

    // Seed stale scheduler state:
    // - ep-1: unchanged (5m)
    // - ep-2: stale interval (was 5m, DB now says 30m)
    // - ep-3: paused in DB (should be removed)
    // - ep-deleted: deleted from DB (should be removed)
    await adapter.upsertSchedule(getSchedulerId('ep-1'), intervalMinutesToMs(5), 'ep-1')
    await adapter.upsertSchedule(getSchedulerId('ep-2'), intervalMinutesToMs(5), 'ep-2')
    await adapter.upsertSchedule(getSchedulerId('ep-3'), intervalMinutesToMs(10), 'ep-3')
    await adapter.upsertSchedule(getSchedulerId('ep-deleted'), intervalMinutesToMs(5), 'ep-deleted')

    const summary = await reconcileSchedules(
      [
        { id: 'ep-1', intervalMinutes: 5, enabled: true },
        { id: 'ep-2', intervalMinutes: 30, enabled: true },
        { id: 'ep-3', intervalMinutes: 10, enabled: false },
        { id: 'ep-4', intervalMinutes: 60, enabled: true },
      ],
      adapter,
    )

    expect(summary).toEqual({
      unchanged: 1,
      upserted: 2, // ep-2 updated, ep-4 added
      removed: 2, // ep-3 paused, ep-deleted orphaned
    })

    expect(Array.from(schedules.keys()).sort()).toEqual([
      getSchedulerId('ep-1'),
      getSchedulerId('ep-2'),
      getSchedulerId('ep-4'),
    ])
    expect(schedules.get(getSchedulerId('ep-2'))?.every).toBe(intervalMinutesToMs(30))
    expect(schedules.get(getSchedulerId('ep-4'))?.every).toBe(intervalMinutesToMs(60))
  })
})
