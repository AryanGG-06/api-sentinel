import { Router } from 'express'
import { createInvitationController } from '../controllers/invitationController'
import { requireUserSession } from '../middleware/authMiddleware'
import { InvitationService } from '../services/invitationService'

export function createInvitationRoutes(invitationService: InvitationService): Router {
  const router = Router()
  const controller = createInvitationController(invitationService)

  router.use(requireUserSession)

  router.get('/pending', controller.listPending)
  router.get('/token/:token', controller.getByToken)
  router.post('/token/:token/accept', controller.acceptByToken)
  router.post('/token/:token/decline', controller.declineByToken)
  router.post('/:invitationId/accept', controller.acceptById)
  router.post('/:invitationId/decline', controller.declineById)

  return router
}
