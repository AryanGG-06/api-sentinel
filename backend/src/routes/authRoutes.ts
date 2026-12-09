import { RequestHandler, Router } from 'express'
import { createAuthController } from '../controllers/authController'
import { AppEnv } from '../config/env'
import { requireUserSession } from '../middleware/authMiddleware'
import { AuthService } from '../services/authService'

export function createAuthRoutes(
  env: Pick<AppEnv, 'nodeEnv' | 'sessionCookieName'>,
  authService: AuthService,
  authMiddleware: RequestHandler,
): Router {
  const router = Router()
  const controller = createAuthController(env, authService)

  router.post('/register', controller.register)
  router.post('/login', controller.login)
  router.post('/logout', controller.logout)
  router.get('/me', authMiddleware, requireUserSession, controller.me)
  router.patch('/me', authMiddleware, requireUserSession, controller.updateMe)

  return router
}
