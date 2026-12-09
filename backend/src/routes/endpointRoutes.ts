import { Router } from 'express'
import { createEndpointController } from '../controllers/endpointController'
import { EndpointService } from '../services/endpointService'
import { FailureAnalysisService } from '../services/failureAnalysisService'

export function createEndpointRoutes(
  endpointService: EndpointService,
  failureAnalysisService?: FailureAnalysisService,
): Router {
  const router = Router()
  const controller = createEndpointController(endpointService, failureAnalysisService)

  router.post('/test-connection', controller.testConnection)
  router.post('/test-refresh', controller.testRefresh)
  router.get('/', controller.list)
  router.post('/', controller.create)
  router.get('/:id', controller.getById)
  router.put('/:id', controller.update)
  router.patch('/:id', controller.update)
  router.post('/:id/pause', controller.pause)
  router.post('/:id/resume', controller.resume)
  router.get('/:id/checks', controller.listChecks)
  router.get('/:id/analysis', controller.getAnalysis)
  router.post('/:id/analysis', controller.analyzeFailure)
  router.delete('/:id', controller.remove)

  return router
}
