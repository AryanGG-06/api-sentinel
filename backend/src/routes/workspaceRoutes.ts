import { Router } from 'express'
import { createWorkspaceController } from '../controllers/workspaceController'
import { AppEnv } from '../config/env'
import { requireUserSession } from '../middleware/authMiddleware'
import { InvitationService } from '../services/invitationService'
import { WorkspaceService } from '../services/workspaceService'

export function createWorkspaceRoutes(
  env: Pick<AppEnv, 'frontendOrigins'>,
  workspaceService: WorkspaceService,
  invitationService: InvitationService,
): Router {
  const router = Router()
  const controller = createWorkspaceController(env, workspaceService, invitationService)

  router.use(requireUserSession)

  router.get('/', controller.list)
  router.post('/', controller.create)
  router.patch('/default', controller.setDefault)
  router.post('/deselect', controller.deselect)
  router.patch('/:workspaceId', controller.rename)
  router.patch('/:workspaceId/preferences', controller.updatePreferences)
  router.post('/:workspaceId/select', controller.select)
  router.get('/:workspaceId/members', controller.listMembers)
  router.delete('/:workspaceId/members/:userId', controller.removeMember)
  router.get('/:workspaceId/invitations', controller.listInvitations)
  router.post('/:workspaceId/invitations', controller.createInvitation)
  router.delete('/:workspaceId/invitations/:invitationId', controller.revokeInvitation)

  return router
}
