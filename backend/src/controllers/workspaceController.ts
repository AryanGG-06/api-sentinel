import { NextFunction, Request, Response } from 'express'
import { AppEnv } from '../config/env'
import { InvitationService } from '../services/invitationService'
import { WorkspaceService } from '../services/workspaceService'
import { UnauthorizedError } from '../utils/errors'
import {
  createInvitationSchema,
  createWorkspaceSchema,
  setDefaultWorkspaceSchema,
  updateWorkspacePreferencesSchema,
} from '../validators/authValidator'

function readParam(req: Request, name: string): string {
  const raw = req.params[name]
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? ''
}

function getAuthenticatedUser(req: Request) {
  if (!req.auth || req.auth.kind !== 'user') {
    throw new UnauthorizedError('An authenticated user session is required')
  }
  return req.auth
}

function resolveFrontendOrigin(req: Request, allowedOrigins: string[]): string {
  const requestOrigin = req.header('origin')?.trim()
  if (requestOrigin && allowedOrigins.includes(requestOrigin)) {
    return requestOrigin
  }
  return allowedOrigins[0] ?? 'http://localhost:8443'
}

export function createWorkspaceController(
  env: Pick<AppEnv, 'frontendOrigins'>,
  workspaceService: WorkspaceService,
  invitationService: InvitationService,
) {
  return {
    list: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaces = await workspaceService.listUserWorkspaces(auth.user.id)
        res.json({ workspaces })
      } catch (err) {
        next(err)
      }
    },

    create: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const input = createWorkspaceSchema.parse(req.body)
        const workspace = await workspaceService.createSharedWorkspace(auth.user.id, input.name)
        res.status(201).json({ workspace })
      } catch (err) {
        next(err)
      }
    },

    rename: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const input = createWorkspaceSchema.parse(req.body)
        const workspace = await workspaceService.renameWorkspace(
          auth.user.id,
          workspaceId,
          input.name,
        )
        res.json({ workspace })
      } catch (err) {
        next(err)
      }
    },

    updatePreferences: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const input = updateWorkspacePreferencesSchema.parse(req.body)
        const workspace = await workspaceService.updateWorkspacePreferences(
          auth.user.id,
          workspaceId,
          input,
        )
        res.json({ workspace })
      } catch (err) {
        next(err)
      }
    },

    setDefault: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const input = setDefaultWorkspaceSchema.parse(req.body)
        const defaultWorkspaceId = await workspaceService.setDefaultWorkspace(
          auth.user.id,
          input.workspaceId,
        )
        res.json({ defaultWorkspaceId })
      } catch (err) {
        next(err)
      }
    },

    select: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const workspace = await workspaceService.setSessionActiveWorkspace(
          auth.sessionId,
          auth.user.id,
          workspaceId,
        )
        res.json({
          workspace,
          activeWorkspaceId: workspace ? workspace.id : null,
        })
      } catch (err) {
        next(err)
      }
    },

    deselect: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        await workspaceService.setSessionActiveWorkspace(auth.sessionId, auth.user.id, null)
        res.json({ activeWorkspaceId: null })
      } catch (err) {
        next(err)
      }
    },

    listMembers: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const members = await workspaceService.listWorkspaceMembers(workspaceId, auth.user.id)
        res.json({ members })
      } catch (err) {
        next(err)
      }
    },

    removeMember: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const targetUserId = readParam(req, 'userId')
        await workspaceService.removeMember(workspaceId, auth.user.id, targetUserId)
        res.status(204).send()
      } catch (err) {
        next(err)
      }
    },

    listInvitations: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const invitations = await invitationService.listWorkspaceInvitations(
          workspaceId,
          auth.user.id,
        )
        res.json({ invitations })
      } catch (err) {
        next(err)
      }
    },

    createInvitation: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const input = createInvitationSchema.parse(req.body)
        const result = await invitationService.createInvitation({
          workspaceId,
          inviterUserId: auth.user.id,
          invitedEmail: input.email,
          frontendOrigin: resolveFrontendOrigin(req, env.frontendOrigins),
        })
        res.status(201).json(result)
      } catch (err) {
        next(err)
      }
    },

    revokeInvitation: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = getAuthenticatedUser(req)
        const workspaceId = readParam(req, 'workspaceId')
        const invitationId = readParam(req, 'invitationId')
        await invitationService.revokeWorkspaceInvitation(workspaceId, invitationId, auth.user.id)
        res.status(204).send()
      } catch (err) {
        next(err)
      }
    },
  }
}
