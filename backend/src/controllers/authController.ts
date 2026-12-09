import { NextFunction, Request, Response } from 'express'
import { AppEnv } from '../config/env'
import { AuthService } from '../services/authService'
import { UnauthorizedError } from '../utils/errors'
import { loginSchema, registerSchema, updateProfileSchema } from '../validators/authValidator'

function getCookieOptions(
  env: Pick<AppEnv, 'nodeEnv'>,
  expires?: Date,
) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: env.nodeEnv === 'production',
    path: '/',
    ...(expires ? { expires } : {}),
  }
}

export function createAuthController(
  env: Pick<AppEnv, 'nodeEnv' | 'sessionCookieName'>,
  authService: AuthService,
) {
  return {
    register: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = registerSchema.parse(req.body)
        const result = await authService.register(input)
        res.cookie(
          env.sessionCookieName,
          result.rawSessionToken,
          getCookieOptions(env, result.expiresAt),
        )
        res.status(201).json(result.payload)
      } catch (err) {
        next(err)
      }
    },

    login: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const input = loginSchema.parse(req.body)
        const result = await authService.login(input)
        res.cookie(
          env.sessionCookieName,
          result.rawSessionToken,
          getCookieOptions(env, result.expiresAt),
        )
        res.json(result.payload)
      } catch (err) {
        next(err)
      }
    },

    logout: async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cookies = req.cookies as Record<string, string | undefined> | undefined
        const rawToken = cookies?.[env.sessionCookieName]
        await authService.logout(rawToken)
        res.clearCookie(env.sessionCookieName, getCookieOptions(env))
        res.status(204).send()
      } catch (err) {
        next(err)
      }
    },

    me: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth || req.auth.kind !== 'user') {
          throw new UnauthorizedError('Authentication required')
        }
        const payload = await authService.getSessionPayload({
          sessionId: req.auth.sessionId,
          user: req.auth.user,
          activeWorkspaceId: req.auth.activeWorkspaceId,
        })
        res.json(payload)
      } catch (err) {
        next(err)
      }
    },

    updateMe: async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!req.auth || req.auth.kind !== 'user') {
          throw new UnauthorizedError('Authentication required')
        }
        const input = updateProfileSchema.parse(req.body)
        const user = await authService.updateProfile(req.auth.user.id, input)
        res.json({ user })
      } catch (err) {
        next(err)
      }
    },
  }
}
