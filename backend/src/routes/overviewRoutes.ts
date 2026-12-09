import { Router } from 'express'
import { createOverviewController } from '../controllers/overviewController'

export function createOverviewRoutes(encryptionKey: Buffer): Router {
  const router = Router()
  const controller = createOverviewController(encryptionKey)

  router.get('/', controller.getOverview)

  return router
}
