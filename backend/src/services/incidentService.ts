import { Types } from 'mongoose'
import { IncidentDocument, IncidentModel } from '../models/Incident'
import { CheckErrorCategory, CheckOutcome, IncidentCategory } from '../types/monitoring'

export interface IncidentTransitionInput {
  workspaceId?: string | Types.ObjectId
  endpointId: string | Types.ObjectId
  endpointName: string
  endpointUrl: string
  previousConsecutiveFailures: number
  outcome: CheckOutcome
  checkedAt: Date
  error: string | null
  errorCategory?: CheckErrorCategory | null
  isPermanentAuthFailure?: boolean
  checkId?: string | Types.ObjectId | null
}

export interface IncidentTransitionResult {
  consecutiveFailures: number
  incidentAction: 'none' | 'opened' | 'updated' | 'resolved'
  incidentId?: string
}

export interface OpenIncidentRecord {
  id: string
  openedAt: Date
  failedChecksCount: number
}

export interface IncidentRepository {
  findOpenByEndpoint(endpointId: string): Promise<OpenIncidentRecord | null>
  createOpenIncident(data: {
    workspaceId?: string
    endpointId: string
    endpointName: string
    endpointUrl: string
    category?: IncidentCategory
    openedAt: Date
    failedChecksCount: number
    lastFailureReason: string
    triggerCheckId: string | null
  }): Promise<{ id: string }>
  incrementOpenIncident(
    incidentId: string,
    data: { failedChecksCount: number; lastFailureReason: string; category?: IncidentCategory },
  ): Promise<void>
  resolveOpenIncident(
    incidentId: string,
    data: { resolvedAt: Date; durationMs: number; recoveryCheckId: string | null },
  ): Promise<void>
}

function isDuplicateKeyError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'code' in err && (err as { code?: number }).code === 11000
}

export const mongooseIncidentRepository: IncidentRepository = {
  async findOpenByEndpoint(endpointId: string) {
    const doc = await IncidentModel.findOne({ endpointId, status: 'open' }).lean()
    if (!doc) return null
    return {
      id: String(doc._id),
      openedAt: doc.openedAt,
      failedChecksCount: doc.failedChecksCount,
    }
  },

  async createOpenIncident(data) {
    try {
      const created: IncidentDocument = await IncidentModel.create({
        workspaceId: data.workspaceId,
        endpointId: data.endpointId,
        endpointName: data.endpointName,
        endpointUrl: data.endpointUrl,
        status: 'open',
        category: data.category ?? 'availability',
        openedAt: data.openedAt,
        failedChecksCount: data.failedChecksCount,
        lastFailureReason: data.lastFailureReason,
        triggerCheckId: data.triggerCheckId || null,
      })
      return { id: String(created._id) }
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        const existing = await IncidentModel.findOne({
          endpointId: data.endpointId,
          status: 'open',
        })
        if (existing) {
          existing.failedChecksCount = Math.max(existing.failedChecksCount + 1, data.failedChecksCount)
          existing.lastFailureReason = data.lastFailureReason
          if (data.category) existing.category = data.category
          await existing.save()
          return { id: String(existing._id) }
        }
      }
      throw err
    }
  },

  async incrementOpenIncident(incidentId, data) {
    const update: Record<string, unknown> = {
      failedChecksCount: data.failedChecksCount,
      lastFailureReason: data.lastFailureReason,
    }
    if (data.category) {
      update.category = data.category
    }
    await IncidentModel.updateOne(
      { _id: incidentId, status: 'open' },
      {
        $set: update,
      },
    )
  },

  async resolveOpenIncident(incidentId, data) {
    await IncidentModel.updateOne(
      { _id: incidentId, status: 'open' },
      {
        $set: {
          status: 'resolved',
          resolvedAt: data.resolvedAt,
          durationMs: data.durationMs,
          recoveryCheckId: data.recoveryCheckId || null,
        },
      },
    )
  },
}

/**
 * Transitions incident state for an endpoint based on the latest check outcome:
 * - Opens a single incident after 2 consecutive failed checks.
 * - Updates the existing open incident on further consecutive failures.
 * - Resolves the open incident when a later check succeeds (`operational` or `degraded`).
 */
export async function applyIncidentTransition(
  input: IncidentTransitionInput,
  repo: IncidentRepository = mongooseIncidentRepository,
): Promise<IncidentTransitionResult> {
  const endpointId = String(input.endpointId)
  const checkId = input.checkId ? String(input.checkId) : null
  const openIncident = await repo.findOpenByEndpoint(endpointId)

  if (input.outcome === 'failed') {
    const consecutiveFailures = input.previousConsecutiveFailures + 1
    const reason = (input.error || 'Health check failed').slice(0, 500)
    const category: IncidentCategory =
      input.errorCategory === 'auth' || input.errorCategory === 'config' ? 'auth' : 'availability'

    if (openIncident) {
      await repo.incrementOpenIncident(openIncident.id, {
        failedChecksCount: Math.max(openIncident.failedChecksCount + 1, consecutiveFailures),
        lastFailureReason: reason,
        category,
      })
      return {
        consecutiveFailures,
        incidentAction: 'updated',
        incidentId: openIncident.id,
      }
    }

    if (consecutiveFailures >= 2 || (category === 'auth' && input.isPermanentAuthFailure)) {
      const created = await repo.createOpenIncident({
        workspaceId: input.workspaceId ? String(input.workspaceId) : undefined,
        endpointId,
        endpointName: input.endpointName,
        endpointUrl: input.endpointUrl,
        category,
        openedAt: input.checkedAt,
        failedChecksCount: consecutiveFailures,
        lastFailureReason: reason,
        triggerCheckId: checkId,
      })
      return {
        consecutiveFailures,
        incidentAction: 'opened',
        incidentId: created.id,
      }
    }

    return {
      consecutiveFailures,
      incidentAction: 'none',
    }
  }

  // Check succeeded (operational or degraded): reset failure streak and resolve any open incident
  if (openIncident) {
    const durationMs = Math.max(0, input.checkedAt.getTime() - openIncident.openedAt.getTime())
    await repo.resolveOpenIncident(openIncident.id, {
      resolvedAt: input.checkedAt,
      durationMs,
      recoveryCheckId: checkId,
    })
    return {
      consecutiveFailures: 0,
      incidentAction: 'resolved',
      incidentId: openIncident.id,
    }
  }

  return {
    consecutiveFailures: 0,
    incidentAction: 'none',
  }
}
