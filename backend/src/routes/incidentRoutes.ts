import { Router } from 'express'
import { createIncidentController } from '../controllers/incidentController'
import { FailureAnalysisService } from '../services/failureAnalysisService'

export function createIncidentRoutes(failureAnalysisService?: FailureAnalysisService): Router {
  const router = Router()
  const controller = createIncidentController(failureAnalysisService)

  router.get('/', controller.list)
  router.get('/:id/analysis', controller.getAnalysis)
  router.post('/:id/analysis', controller.analyze)

  return router
}
