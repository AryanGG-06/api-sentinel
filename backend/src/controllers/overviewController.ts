import { NextFunction, Request, Response } from 'express'
import { getOverviewData } from '../services/overviewService'
import { ForbiddenError } from '../utils/errors'
import { overviewQuerySchema } from '../validators/endpointValidator'

export function createOverviewController(encryptionKey: Buffer) {
  return {
    getOverview: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const workspaceId = req.workspaceContext?.workspaceId
        if (!workspaceId) {
          throw new ForbiddenError('Active workspace context is required', 'WORKSPACE_REQUIRED')
        }
        const { range } = overviewQuerySchema.parse(req.query)
        const overview = await getOverviewData(workspaceId, range, encryptionKey)
        res.json(overview)
      } catch (err) {
        next(err)
      }
    },
  }
}
