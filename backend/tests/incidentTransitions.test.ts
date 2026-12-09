import { describe, expect, it } from 'vitest'
import { IncidentRepository, applyIncidentTransition } from '../src/services/incidentService'

interface InMemoryIncident {
  id: string
  endpointId: string
  status: 'open' | 'resolved'
  openedAt: Date
  resolvedAt: Date | null
  durationMs: number | null
  failedChecksCount: number
  lastFailureReason: string
}

function createInMemoryIncidentRepo(): {
  repo: IncidentRepository
  incidents: InMemoryIncident[]
} {
  const incidents: InMemoryIncident[] = []
  let seq = 1

  const repo: IncidentRepository = {
    async findOpenByEndpoint(endpointId) {
      const found = incidents.find((i) => i.endpointId === endpointId && i.status === 'open')
      if (!found) return null
      return {
        id: found.id,
        openedAt: found.openedAt,
        failedChecksCount: found.failedChecksCount,
      }
    },
    async createOpenIncident(data) {
      const created: InMemoryIncident = {
        id: `inc-${seq++}`,
        endpointId: data.endpointId,
        status: 'open',
        openedAt: data.openedAt,
        resolvedAt: null,
        durationMs: null,
        failedChecksCount: data.failedChecksCount,
        lastFailureReason: data.lastFailureReason,
      }
      incidents.push(created)
      return { id: created.id }
    },
    async incrementOpenIncident(incidentId, data) {
      const found = incidents.find((i) => i.id === incidentId && i.status === 'open')
      if (found) {
        found.failedChecksCount = data.failedChecksCount
        found.lastFailureReason = data.lastFailureReason
      }
    },
    async resolveOpenIncident(incidentId, data) {
      const found = incidents.find((i) => i.id === incidentId && i.status === 'open')
      if (found) {
        found.status = 'resolved'
        found.resolvedAt = data.resolvedAt
        found.durationMs = data.durationMs
      }
    },
  }

  return { repo, incidents }
}

describe('incident transitions', () => {
  it('opens a single incident after two consecutive failures and resolves on recovery', async () => {
    const { repo, incidents } = createInMemoryIncidentRepo()
    const t0 = new Date('2026-12-04T10:00:00Z')
    const t1 = new Date('2026-12-04T10:05:00Z')
    const t2 = new Date('2026-12-04T10:10:00Z')
    const t3 = new Date('2026-12-04T10:15:00Z')

    // 1st failure: no incident yet
    const r1 = await applyIncidentTransition(
      {
        endpointId: 'ep-1',
        endpointName: 'Orders API',
        endpointUrl: 'https://api.example.com/orders',
        previousConsecutiveFailures: 0,
        outcome: 'failed',
        checkedAt: t0,
        error: '503 Service Unavailable',
      },
      repo,
    )
    expect(r1).toEqual({ consecutiveFailures: 1, incidentAction: 'none' })
    expect(incidents).toHaveLength(0)

    // 2nd consecutive failure: opens incident
    const r2 = await applyIncidentTransition(
      {
        endpointId: 'ep-1',
        endpointName: 'Orders API',
        endpointUrl: 'https://api.example.com/orders',
        previousConsecutiveFailures: r1.consecutiveFailures,
        outcome: 'failed',
        checkedAt: t1,
        error: '503 Service Unavailable',
      },
      repo,
    )
    expect(r2.consecutiveFailures).toBe(2)
    expect(r2.incidentAction).toBe('opened')
    expect(incidents).toHaveLength(1)
    expect(incidents[0].status).toBe('open')

    // 3rd consecutive failure: updates existing open incident, does not duplicate
    const r3 = await applyIncidentTransition(
      {
        endpointId: 'ep-1',
        endpointName: 'Orders API',
        endpointUrl: 'https://api.example.com/orders',
        previousConsecutiveFailures: r2.consecutiveFailures,
        outcome: 'failed',
        checkedAt: t2,
        error: 'Connection refused',
      },
      repo,
    )
    expect(r3.consecutiveFailures).toBe(3)
    expect(r3.incidentAction).toBe('updated')
    expect(incidents).toHaveLength(1)
    expect(incidents[0].failedChecksCount).toBe(3)
    expect(incidents[0].lastFailureReason).toBe('Connection refused')

    // Recovery check: resolves open incident and resets failure counter
    const r4 = await applyIncidentTransition(
      {
        endpointId: 'ep-1',
        endpointName: 'Orders API',
        endpointUrl: 'https://api.example.com/orders',
        previousConsecutiveFailures: r3.consecutiveFailures,
        outcome: 'operational',
        checkedAt: t3,
        error: null,
      },
      repo,
    )
    expect(r4.consecutiveFailures).toBe(0)
    expect(r4.incidentAction).toBe('resolved')
    expect(incidents[0].status).toBe('resolved')
    expect(incidents[0].durationMs).toBe(10 * 60 * 1000)
  })

  it('does not open an incident if a single failure is followed by success', async () => {
    const { repo, incidents } = createInMemoryIncidentRepo()

    const r1 = await applyIncidentTransition(
      {
        endpointId: 'ep-2',
        endpointName: 'Health API',
        endpointUrl: 'https://api.example.com/health',
        previousConsecutiveFailures: 0,
        outcome: 'failed',
        checkedAt: new Date('2026-12-04T10:00:00Z'),
        error: 'Timeout',
      },
      repo,
    )
    expect(r1.consecutiveFailures).toBe(1)

    const r2 = await applyIncidentTransition(
      {
        endpointId: 'ep-2',
        endpointName: 'Health API',
        endpointUrl: 'https://api.example.com/health',
        previousConsecutiveFailures: r1.consecutiveFailures,
        outcome: 'degraded',
        checkedAt: new Date('2026-12-04T10:05:00Z'),
        error: null,
      },
      repo,
    )
    expect(r2).toEqual({ consecutiveFailures: 0, incidentAction: 'none' })
    expect(incidents).toHaveLength(0)
  })
})
