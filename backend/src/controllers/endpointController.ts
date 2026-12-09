import { NextFunction, Request, Response } from 'express'
import { EndpointService } from '../services/endpointService'
import { FailureAnalysisService } from '../services/failureAnalysisService'
import { AiServiceError, ForbiddenError } from '../utils/errors'
import {
  analyzeFailureSchema,
  checksQuerySchema,
  createEndpointSchema,
  listEndpointsQuerySchema,
  testConnectionSchema,
  testRefreshSchema,
  updateEndpointSchema,
} from '../validators/endpointValidator'

function readIdParam(req: Request): string {
  const raw = req.params.id
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? ''
}

function getWorkspaceId(req: Request): string {
  const workspaceId = req.workspaceContext?.workspaceId
  if (!workspaceId) {
    throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
  }
  return workspaceId
}

export function createEndpointController(
  endpointService: EndpointService,
  failureAnalysisService?: FailureAnalysisService,
) {
  return {
    list: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const query = listEndpointsQuerySchema.parse(req.query)
        const endpoints = await endpointService.listEndpoints(workspaceId, query)
        res.json({ endpoints, total: endpoints.length })
      } catch (err) {
        next(err)
      }
    },

    getById: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const endpoint = await endpointService.getEndpointById(workspaceId, readIdParam(req))
        res.json({ endpoint })
      } catch (err) {
        next(err)
      }
    },

    create: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const payload = createEndpointSchema.parse(req.body)
        const endpoint = await endpointService.createEndpoint(workspaceId, payload)
        res.status(201).json({ endpoint })
      } catch (err) {
        next(err)
      }
    },

    update: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const payload = updateEndpointSchema.parse(req.body)
        const endpoint = await endpointService.updateEndpoint(
          workspaceId,
          readIdParam(req),
          payload,
        )
        res.json({ endpoint })
      } catch (err) {
        next(err)
      }
    },

    pause: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const endpoint = await endpointService.setEndpointEnabled(
          workspaceId,
          readIdParam(req),
          false,
        )
        res.json({ endpoint })
      } catch (err) {
        next(err)
      }
    },

    resume: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const endpoint = await endpointService.setEndpointEnabled(
          workspaceId,
          readIdParam(req),
          true,
        )
        res.json({ endpoint })
      } catch (err) {
        next(err)
      }
    },

    remove: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        await endpointService.deleteEndpoint(workspaceId, readIdParam(req))
        res.status(204).send()
      } catch (err) {
        next(err)
      }
    },

    listChecks: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const query = checksQuerySchema.parse(req.query)
        const checks = await endpointService.getEndpointChecks(
          workspaceId,
          readIdParam(req),
          query.limit,
        )
        res.json({ checks })
      } catch (err) {
        next(err)
      }
    },

    testConnection: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const payload = testConnectionSchema.parse(req.body)
        const result = await endpointService.testConnection(workspaceId, payload)
        res.json({ result })
      } catch (err) {
        next(err)
      }
    },

    testRefresh: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        const payload = testRefreshSchema.parse(req.body)
        const result = await endpointService.testRefresh(workspaceId, payload)
        res.json({ result })
      } catch (err) {
        next(err)
      }
    },

    getAnalysis: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        if (!failureAnalysisService) {
          res.json({ analysis: null, isStale: false })
          return
        }
        const result = await failureAnalysisService.getCachedEndpointAnalysis(
          workspaceId,
          readIdParam(req),
        )
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    analyzeFailure: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = getWorkspaceId(req)
        if (!failureAnalysisService) {
          throw new AiServiceError(
            503,
            'AI_NOT_CONFIGURED',
            'AI failure analysis is not configured on this server.',
          )
        }
        const body = analyzeFailureSchema.parse(req.body ?? {})
        const analysis = await failureAnalysisService.analyzeEndpointFailure(
          workspaceId,
          readIdParam(req),
          {
            checkId: body.checkId,
            forceRefresh: body.forceRefresh,
          },
        )
        res.json({ analysis })
      } catch (err) {
        next(err)
      }
    },
  }
}
