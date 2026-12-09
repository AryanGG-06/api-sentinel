import { NextFunction, Request, Response } from 'express'
import { InvitationService } from '../services/invitationService'
import { UnauthorizedError } from '../utils/errors'

function readParam(req: Request, name: string): string {
  const raw = req.params[name]
  return Array.isArray(raw) ? raw[0] ?? '' : raw ?? ''
}

function getUser(req: Request) {
  if (!req.auth || req.auth.kind !== 'user') {
    throw new UnauthorizedError('An authenticated user session is required')
  }
  return req.auth.user
}

export function createInvitationController(invitationService: InvitationService) {
  return {
    listPending: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const invitations = await invitationService.listPendingInvitationsForUser(user.email)
        res.json({ invitations })
      } catch (err) {
        next(err)
      }
    },

    getByToken: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const token = readParam(req, 'token')
        const result = await invitationService.getInvitationByTokenForUser(token, user)
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    acceptById: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const invitationId = readParam(req, 'invitationId')
        const result = await invitationService.acceptInvitationById(invitationId, user)
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    declineById: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const invitationId = readParam(req, 'invitationId')
        const result = await invitationService.declineInvitationById(invitationId, user)
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    acceptByToken: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const token = readParam(req, 'token')
        const result = await invitationService.acceptInvitationByToken(token, user)
        res.json(result)
      } catch (err) {
        next(err)
      }
    },

    declineByToken: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const user = getUser(req)
        const token = readParam(req, 'token')
        const result = await invitationService.declineInvitationByToken(token, user)
        res.json(result)
      } catch (err) {
        next(err)
      }
    },
  }
}
