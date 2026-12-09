import crypto from 'node:crypto'
import { NextFunction, Request, Response } from 'express'
import { Types } from 'mongoose'
import { AppEnv } from '../config/env'
import { WorkspaceModel, WorkspaceType } from '../models/Workspace'
import { WorkspaceRole } from '../models/WorkspaceMembership'
import { AuthService, UserDTO } from '../services/authService'
import { WorkspaceService } from '../services/workspaceService'
import { ForbiddenError, UnauthorizedError } from '../utils/errors'

export type AuthContext =
  | {
      kind: 'user'
      sessionId: string
      user: UserDTO
      activeWorkspaceId: string | null
    }
  | {
      kind: 'dev_api_key'
    }

export interface WorkspaceContext {
  workspaceId: string
  role: WorkspaceRole | 'dev_compat'
  workspaceType: WorkspaceType
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext
      workspaceContext?: WorkspaceContext
    }
  }
}

function constantTimeMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (providedBuf.length !== expectedBuf.length) {
    return false
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf)
}

function extractApiKeyToken(req: Request): string | null {
  const authHeader = req.header('authorization')
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim()
    if (token) return token
  }

  const apiKeyHeader = req.header('x-api-key')
  if (apiKeyHeader && apiKeyHeader.trim()) {
    return apiKeyHeader.trim()
  }

  return null
}

export function createAuthMiddleware(
  env: Pick<AppEnv, 'nodeEnv' | 'devApiKey' | 'allowDevApiKeyAuth' | 'sessionCookieName'>,
  authService: AuthService,
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const cookies = req.cookies as Record<string, string | undefined> | undefined
      const sessionCookie = cookies?.[env.sessionCookieName]

      if (typeof sessionCookie === 'string' && sessionCookie.trim().length > 0) {
        const resolved = await authService.resolveSession(sessionCookie)
        if (resolved) {
          req.auth = {
            kind: 'user',
            sessionId: resolved.sessionId,
            user: resolved.user,
            activeWorkspaceId: resolved.activeWorkspaceId,
          }
          next()
          return
        }
      }

      // DEV_API_KEY is strictly a non-production compatibility mechanism when explicitly enabled.
      if (env.nodeEnv !== 'production' && env.allowDevApiKeyAuth && env.devApiKey) {
        const apiKeyToken = extractApiKeyToken(req)
        if (apiKeyToken && constantTimeMatch(apiKeyToken, env.devApiKey)) {
          req.auth = { kind: 'dev_api_key' }
          next()
          return
        }
      }

      next(new UnauthorizedError('Authentication required. Please sign in.'))
    } catch (err) {
      next(err)
    }
  }
}

export function requireUserSession(req: Request, _res: Response, next: NextFunction): void {
  if (!req.auth || req.auth.kind !== 'user') {
    next(new UnauthorizedError('An authenticated user session is required'))
    return
  }
  next()
}

export function createWorkspaceMiddleware(
  env: Pick<AppEnv, 'nodeEnv' | 'allowDevApiKeyAuth'>,
  workspaceService: WorkspaceService,
) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const headerWorkspaceId = req.header('x-workspace-id')?.trim() || null

      if (req.auth?.kind === 'user') {
        const targetWorkspaceId = headerWorkspaceId ?? req.auth.activeWorkspaceId
        if (!targetWorkspaceId) {
          next(
            new ForbiddenError(
              'Select an active workspace before accessing monitoring data',
              'WORKSPACE_REQUIRED',
            ),
          )
          return
        }

        const { workspace, membership } = await workspaceService.verifyMembership(
          targetWorkspaceId,
          req.auth.user.id,
        )
        req.workspaceContext = {
          workspaceId: String(workspace._id),
          role: membership.role,
          workspaceType: workspace.type,
        }
        next()
        return
      }

      if (req.auth?.kind === 'dev_api_key' && env.nodeEnv !== 'production' && env.allowDevApiKeyAuth) {
        if (!headerWorkspaceId || !Types.ObjectId.isValid(headerWorkspaceId)) {
          next(
            new ForbiddenError(
              'A valid x-workspace-id header is required when using dev API key compatibility mode',
              'WORKSPACE_REQUIRED',
            ),
          )
          return
        }
        const workspace = await WorkspaceModel.findById(headerWorkspaceId).lean()
        if (!workspace) {
          next(
            new ForbiddenError(
              'The requested workspace does not exist',
              'WORKSPACE_ACCESS_DENIED',
            ),
          )
          return
        }
        req.workspaceContext = {
          workspaceId: String(workspace._id),
          role: 'dev_compat',
          workspaceType: workspace.type,
        }
        next()
        return
      }

      next(new UnauthorizedError('Authentication required'))
    } catch (err) {
      next(err)
    }
  }
}
