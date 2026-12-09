import { NextFunction, Request, Response } from 'express'
import mongoose from 'mongoose'
import { ZodError } from 'zod'
import { AppError } from '../utils/errors'
import { logger, redactSecrets } from '../utils/logger'

export function notFoundHandler(_req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'API route not found',
    },
  })
}

export function createErrorHandler(nodeEnv: 'development' | 'test' | 'production') {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      })
      return
    }

    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.issues.map((issue) => ({
            path: issue.path.join('.'),
            message: issue.message,
          })),
        },
      })
      return
    }

    if (err instanceof mongoose.Error.CastError) {
      res.status(400).json({
        error: {
          code: 'INVALID_ID',
          message: `Invalid identifier for field "${err.path}"`,
        },
      })
      return
    }

    if (err instanceof mongoose.Error.ValidationError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: err.message,
        },
      })
      return
    }

    if (err instanceof SyntaxError && 'status' in err && (err as { status?: number }).status === 400) {
      res.status(400).json({
        error: {
          code: 'INVALID_JSON',
          message: 'Malformed JSON request body',
        },
      })
      return
    }

    logger.error('Unhandled API error', {
      method: req.method,
      path: req.originalUrl,
      error: err,
    })

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message:
          nodeEnv === 'production'
            ? 'An unexpected internal error occurred'
            : err instanceof Error
              ? redactSecrets(err.message)
              : 'An unexpected internal error occurred',
      },
    })
  }
}
