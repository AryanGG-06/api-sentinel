import dotenv from 'dotenv'
import { z } from 'zod'
import { parseEncryptionKey } from '../utils/crypto'

dotenv.config()

function isValidMongoUri(value: string): boolean {
  if (/\s/.test(value)) return false
  if (!value.startsWith('mongodb://') && !value.startsWith('mongodb+srv://')) {
    return false
  }

  const withoutScheme = value.replace(/^mongodb(\+srv)?:\/\//, '')
  const authority = withoutScheme.split(/[/?#]/)[0] ?? ''
  if (!authority) return false

  const atIndex = authority.lastIndexOf('@')
  const hostsPart = atIndex >= 0 ? authority.slice(atIndex + 1) : authority
  if (!hostsPart) return false

  const hosts = hostsPart.split(',')
  if (value.startsWith('mongodb+srv://') && hosts.length !== 1) {
    return false
  }

  return hosts.every((hostEntry) => {
    if (!hostEntry) return false
    try {
      const parsed = new URL(`http://${hostEntry}`)
      return parsed.hostname.length > 0
    } catch {
      return false
    }
  })
}

function isValidRedisUrl(value: string): boolean {
  if (/\s/.test(value)) return false
  try {
    const parsed = new URL(value)
    return (
      (parsed.protocol === 'redis:' || parsed.protocol === 'rediss:') &&
      parsed.hostname.length > 0
    )
  } catch {
    return false
  }
}

const rawEnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    FRONTEND_ORIGIN: z.string().trim().min(1).default('http://localhost:8443'),
    MONGODB_URI: z
      .string()
      .trim()
      .min(1, 'MONGODB_URI is required')
      .refine(isValidMongoUri, 'MONGODB_URI must be a valid mongodb:// or mongodb+srv:// connection URI'),
    REDIS_URL: z
      .string()
      .trim()
      .min(1, 'REDIS_URL is required')
      .refine(isValidRedisUrl, 'REDIS_URL must be a valid redis:// or rediss:// URL'),
    HEADER_ENCRYPTION_KEY: z.string().trim().min(1, 'HEADER_ENCRYPTION_KEY is required'),
    DEV_API_KEY: z.string().trim().optional(),
    ALLOW_DEV_API_KEY_AUTH: z.enum(['true', 'false']).default('false'),
    ALLOW_INSECURE_DEV_AUTH: z.enum(['true', 'false']).default('false'),
    SESSION_COOKIE_NAME: z.string().trim().min(1).default('api_sentinel_session'),
    SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(7),
    INVITE_TTL_DAYS: z.coerce.number().int().min(1).max(30).default(7),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
    GEMINI_ENABLED: z.enum(['true', 'false']).optional(),
    GEMINI_API_KEY: z.string().trim().optional(),
    GEMINI_MODEL: z.string().trim().min(1).default('gemini-3.5-flash-lite'),
    GEMINI_INCLUDE_RESPONSE_BODY: z.enum(['true', 'false']).default('false'),
    GEMINI_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30000).default(10000),
    GEMINI_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).max(1000).default(30),
  })
  .superRefine((data, ctx) => {
    try {
      parseEncryptionKey(data.HEADER_ENCRYPTION_KEY)
    } catch (error) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['HEADER_ENCRYPTION_KEY'],
        message: error instanceof Error ? error.message : 'Invalid HEADER_ENCRYPTION_KEY',
      })
    }

    const allowInsecure = data.ALLOW_INSECURE_DEV_AUTH === 'true'
    const allowDevApiKeyAuth = data.ALLOW_DEV_API_KEY_AUTH === 'true'

    if (data.NODE_ENV === 'production' && allowInsecure) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALLOW_INSECURE_DEV_AUTH'],
        message: 'ALLOW_INSECURE_DEV_AUTH cannot be true when NODE_ENV=production',
      })
    }

    if (data.NODE_ENV === 'production' && allowDevApiKeyAuth) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['ALLOW_DEV_API_KEY_AUTH'],
        message: 'ALLOW_DEV_API_KEY_AUTH cannot be true when NODE_ENV=production',
      })
    }

    if (data.NODE_ENV === 'development' && allowDevApiKeyAuth && (!data.DEV_API_KEY || data.DEV_API_KEY.length < 8)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DEV_API_KEY'],
        message: 'DEV_API_KEY (at least 8 characters) is required when ALLOW_DEV_API_KEY_AUTH=true',
      })
    }
  })

export interface GeminiEnvConfig {
  enabled: boolean
  apiKey?: string
  model: string
  includeResponseBody: boolean
  timeoutMs: number
  rateLimitPerHour: number
}

export interface AppEnv {
  nodeEnv: 'development' | 'test' | 'production'
  port: number
  frontendOrigins: string[]
  mongodbUri: string
  redisUrl: string
  headerEncryptionKey: Buffer
  devApiKey?: string
  allowDevApiKeyAuth: boolean
  allowInsecureDevAuth: boolean
  sessionCookieName: string
  sessionTtlDays: number
  inviteTtlDays: number
  workerConcurrency: number
  gemini?: GeminiEnvConfig
}

export function parseEnv(raw: NodeJS.ProcessEnv): AppEnv {
  const parsed = rawEnvSchema.safeParse(raw)
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `- ${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('\n')
    throw new Error(`Invalid environment configuration:\n${details}`)
  }

  const data = parsed.data
  return {
    nodeEnv: data.NODE_ENV,
    port: data.PORT,
    frontendOrigins: data.FRONTEND_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean),
    mongodbUri: data.MONGODB_URI,
    redisUrl: data.REDIS_URL,
    headerEncryptionKey: parseEncryptionKey(data.HEADER_ENCRYPTION_KEY),
    devApiKey: data.DEV_API_KEY || undefined,
    allowDevApiKeyAuth: data.ALLOW_DEV_API_KEY_AUTH === 'true',
    allowInsecureDevAuth: data.ALLOW_INSECURE_DEV_AUTH === 'true',
    sessionCookieName: data.SESSION_COOKIE_NAME,
    sessionTtlDays: data.SESSION_TTL_DAYS,
    inviteTtlDays: data.INVITE_TTL_DAYS,
    workerConcurrency: data.WORKER_CONCURRENCY,
    gemini: {
      enabled:
        data.GEMINI_ENABLED === 'false'
          ? false
          : data.GEMINI_ENABLED === 'true'
            ? true
            : Boolean(data.GEMINI_API_KEY),
      apiKey: data.GEMINI_API_KEY || undefined,
      model: data.GEMINI_MODEL,
      includeResponseBody: data.GEMINI_INCLUDE_RESPONSE_BODY === 'true',
      timeoutMs: data.GEMINI_TIMEOUT_MS,
      rateLimitPerHour: data.GEMINI_RATE_LIMIT_PER_HOUR,
    },
  }
}

let cachedEnv: AppEnv | null = null

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = parseEnv(process.env)
  }
  return cachedEnv
}
