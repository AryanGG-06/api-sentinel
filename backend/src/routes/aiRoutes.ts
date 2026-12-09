import { NextFunction, Request, Response, Router } from 'express'
import { FailureAnalysisService } from '../services/failureAnalysisService'
import { ForbiddenError } from '../utils/errors'

export function createAiRoutes(failureAnalysisService: FailureAnalysisService): Router {
  const router = Router()

  router.get('/status', async (req: Request, res: Response, next: NextFunction) => {
    try {
      const workspaceId = req.workspaceContext?.workspaceId
      if (!workspaceId) {
        throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
      }
      const status = await failureAnalysisService.getAiStatus(workspaceId)
      res.json({ status })
    } catch (err) {
      next(err)
    }
  })

  return router
}
