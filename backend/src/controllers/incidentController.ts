import { NextFunction, Request, Response } from 'express'
import { Types } from 'mongoose'
import { IncidentModel } from '../models/Incident'
import { FailureAnalysisService } from '../services/failureAnalysisService'
import { AiServiceError, ForbiddenError } from '../utils/errors'
import { analyzeFailureSchema, incidentsQuerySchema } from '../validators/endpointValidator'

function readIdParam(req: Request): string {
  const raw = req.params.id
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? ''
}

export function createIncidentController(failureAnalysisService?: FailureAnalysisService) {
  return {
    list: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = req.workspaceContext?.workspaceId
        if (!workspaceId) {
          throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
        }
        const workspaceObjId = new Types.ObjectId(workspaceId)
        const query = incidentsQuerySchema.parse(req.query)
        const filter: Record<string, unknown> = { workspaceId: workspaceObjId }
        if (query.status !== 'all') {
          filter.status = query.status
        }

        const [incidents, openCount, totalCount] = await Promise.all([
          IncidentModel.find(filter).sort({ openedAt: -1 }).limit(query.limit).lean(),
          IncidentModel.countDocuments({ workspaceId: workspaceObjId, status: 'open' }),
          IncidentModel.countDocuments({ workspaceId: workspaceObjId }),
        ])

        res.json({
          incidents: incidents.map((inc) => ({
            id: String(inc._id),
            workspaceId: String(inc.workspaceId),
            endpointId: String(inc.endpointId),
            endpointName: inc.endpointName,
            endpointUrl: inc.endpointUrl,
            status: inc.status,
            category: inc.category ?? 'availability',
            openedAt: inc.openedAt.toISOString(),
            resolvedAt: inc.resolvedAt ? inc.resolvedAt.toISOString() : null,
            durationMs: inc.durationMs,
            failedChecksCount: inc.failedChecksCount,
            lastFailureReason: inc.lastFailureReason,
          })),
          openCount,
          totalCount,
        })
      } catch (err) {
        next(err)
      }
    },

    getAnalysis: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = req.workspaceContext?.workspaceId
        if (!workspaceId) {
          throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
        }
        if (!failureAnalysisService) {
          res.json({ analysis: null, isStale: false })
          return
        }
        const result = await failureAnalysisService.getCachedIncidentAnalysis(
          workspaceId,
          readIdParam(req),
        )
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    analyze: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = req.workspaceContext?.workspaceId
        if (!workspaceId) {
          throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
        }
        if (!failureAnalysisService) {
          throw new AiServiceError(
            503,
            'AI_NOT_CONFIGURED',
            'AI failure analysis is not configured on this server.',
          )
        }
        const body = analyzeFailureSchema.parse(req.body ?? {})
        const analysis = await failureAnalysisService.analyzeIncident(
          workspaceId,
          readIdParam(req),
          { forceRefresh: body.forceRefresh },
        )
        res.json({ analysis })
      } catch (err) {
        next(err)
      }
    },
  }
}
