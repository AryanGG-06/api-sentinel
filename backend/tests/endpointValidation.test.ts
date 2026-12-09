import { describe, expect, it, vi } from 'vitest'
import { parseEnv } from '../src/config/env'
import { logger } from '../src/utils/logger'
import { createEndpointSchema, updateEndpointSchema } from '../src/validators/endpointValidator'

describe('endpoint validation', () => {
  it('accepts valid endpoint configurations with MVP intervals (5, 10, 30, 60)', () => {
    for (const intervalMinutes of [5, 10, 30, 60] as const) {
      const parsed = createEndpointSchema.safeParse({
        name: 'Users API',
        url: 'https://api.example.com/v1/users',
        method: 'POST',
        headers: [
          { name: 'Content-Type', value: 'application/json', isSecret: false },
          { name: 'Authorization', value: 'Bearer token-123', isSecret: true },
        ],
        body: '{"ping":true}',
        expectedStatusCode: 201,
        timeoutMs: 10000,
        responseTimeThresholdMs: 1000,
        intervalMinutes,
      })
      expect(parsed.success).toBe(true)
    }
  })

  it('rejects 1-minute and unsupported monitoring intervals', () => {
    for (const intervalMinutes of [1, 2, 15, 120]) {
      const parsed = createEndpointSchema.safeParse({
        name: 'Users API',
        url: 'https://api.example.com/v1/users',
        intervalMinutes,
      })
      expect(parsed.success).toBe(false)
    }
  })

  it('rejects unsafe protocols, credentials, localhost, and private/link-local IPs', () => {
    const blockedUrls = [
      'ftp://example.com/file',
      'file:///etc/passwd',
      'https://user:pass@api.example.com/v1',
      'http://localhost:3000/health',
      'http://sub.localhost/health',
      'http://127.0.0.1:8080/health',
      'http://10.0.0.5/internal',
      'http://172.16.0.10/internal',
      'http://192.168.1.1/admin',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]:8000/health',
      'http://[::ffff:127.0.0.1]/health',
    ]

    for (const url of blockedUrls) {
      const parsed = createEndpointSchema.safeParse({
        name: 'Blocked Target',
        url,
        intervalMinutes: 5,
      })
      expect(parsed.success, `Expected URL to be rejected: ${url}`).toBe(false)
    }
  })

  it('rejects empty update payloads and invalid header characters', () => {
    expect(updateEndpointSchema.safeParse({}).success).toBe(false)

    const badHeader = createEndpointSchema.safeParse({
      name: 'Users API',
      url: 'https://api.example.com/v1/users',
      headers: [{ name: 'X-Bad\r\nHeader', value: 'ok' }],
      intervalMinutes: 5,
    })
    expect(badHeader.success).toBe(false)

    const badHeaderValue = createEndpointSchema.safeParse({
      name: 'Users API',
      url: 'https://api.example.com/v1/users',
      headers: [{ name: 'X-Custom', value: 'line1\nX-Injected: true' }],
      intervalMinutes: 5,
    })
    expect(badHeaderValue.success).toBe(false)
  })
})

describe('environment validation', () => {
  const validKey = 'a'.repeat(64)

  it('rejects ALLOW_INSECURE_DEV_AUTH=true or ALLOW_DEV_API_KEY_AUTH=true in production, and does not require DEV_API_KEY in production', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        HEADER_ENCRYPTION_KEY: validKey,
        ALLOW_INSECURE_DEV_AUTH: 'true',
      }),
    ).toThrow()

    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        HEADER_ENCRYPTION_KEY: validKey,
        ALLOW_DEV_API_KEY_AUTH: 'true',
        DEV_API_KEY: 'super-secret-prod-key',
      }),
    ).toThrow()

    const prodEnv = parseEnv({
      NODE_ENV: 'production',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
      REDIS_URL: 'redis://127.0.0.1:6379',
      HEADER_ENCRYPTION_KEY: validKey,
      ALLOW_INSECURE_DEV_AUTH: 'false',
    })
    expect(prodEnv.nodeEnv).toBe('production')
    expect(prodEnv.allowDevApiKeyAuth).toBe(false)
  })

  it('rejects malformed HEADER_ENCRYPTION_KEY', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
        REDIS_URL: 'redis://127.0.0.1:6379',
        HEADER_ENCRYPTION_KEY: 'too-short',
        DEV_API_KEY: 'dev-api-key-123',
      }),
    ).toThrow()
  })

  it('accepts mongodb://, mongodb+srv://, redis://, and rediss:// connection strings', () => {
    const cloudEnv = parseEnv({
      NODE_ENV: 'production',
      MONGODB_URI:
        'mongodb+srv://atlas_user:encoded%21pass@cluster0.example.mongodb.net/api_sentinel?retryWrites=true&w=majority',
      REDIS_URL: 'rediss://default:encoded_pass@redis-12345.c1.us-east-1-2.ec2.cloud.redislabs.com:12345',
      HEADER_ENCRYPTION_KEY: validKey,
      DEV_API_KEY: 'prod-api-key-123456',
      ALLOW_INSECURE_DEV_AUTH: 'false',
    })
    expect(cloudEnv.mongodbUri).toContain('mongodb+srv://')
    expect(cloudEnv.redisUrl).toContain('rediss://')

    const localEnv = parseEnv({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
      REDIS_URL: 'redis://127.0.0.1:6379',
      HEADER_ENCRYPTION_KEY: validKey,
      DEV_API_KEY: 'dev-api-key-123',
    })
    expect(localEnv.mongodbUri).toBe('mongodb://127.0.0.1:27017/api_sentinel')
    expect(localEnv.redisUrl).toBe('redis://127.0.0.1:6379')

    const replicaEnv = parseEnv({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://user:pass@host1.example.com:27017,host2.example.com:27017/api_sentinel',
      REDIS_URL: 'redis://default:pass@127.0.0.1:6379/0',
      HEADER_ENCRYPTION_KEY: validKey,
      DEV_API_KEY: 'dev-api-key-123',
    })
    expect(replicaEnv.mongodbUri).toContain('host1.example.com:27017,host2.example.com:27017')
  })

  it('rejects unsupported or malformed MONGODB_URI and REDIS_URL formats', () => {
    const badMongoUris = [
      'http://127.0.0.1:27017/api_sentinel',
      'postgres://user:pass@localhost:5432/db',
      'mongodb://',
      'mongodb+srv://host1:27017,host2:27017/db',
      'mongodb+srv://user:pass@cluster.example.com/db with spaces',
    ]

    for (const uri of badMongoUris) {
      expect(
        () =>
          parseEnv({
            NODE_ENV: 'development',
            MONGODB_URI: uri,
            REDIS_URL: 'redis://127.0.0.1:6379',
            HEADER_ENCRYPTION_KEY: validKey,
            DEV_API_KEY: 'dev-api-key-123',
          }),
        `Expected MONGODB_URI to be rejected: ${uri}`,
      ).toThrow()
    }

    const badRedisUrls = [
      'http://127.0.0.1:6379',
      'mongodb://127.0.0.1:6379',
      'rediss://:6379',
      'rediss://user:pass@host:not-a-port',
      'redis://127.0.0.1:6379/0 extra',
    ]

    for (const url of badRedisUrls) {
      expect(
        () =>
          parseEnv({
            NODE_ENV: 'development',
            MONGODB_URI: 'mongodb://127.0.0.1:27017/api_sentinel',
            REDIS_URL: url,
            HEADER_ENCRYPTION_KEY: validKey,
            DEV_API_KEY: 'dev-api-key-123',
          }),
        `Expected REDIS_URL to be rejected: ${url}`,
      ).toThrow()
    }
  })

  it('redacts database and Redis URI credentials in logs', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    logger.error('Failed to connect to mongodb+srv://atlas_user:top-secret-pw@cluster0.example.mongodb.net/api_sentinel', {
      redisUrl: 'rediss://default:redis-secret@redis-123.example.com:12345',
      error: new Error('connect failed for rediss://default:redis-secret@redis-123.example.com:12345'),
    })

    expect(errorSpy).toHaveBeenCalledTimes(1)
    const loggedLine = String(errorSpy.mock.calls[0]?.[0] ?? '')
    expect(loggedLine).not.toContain('top-secret-pw')
    expect(loggedLine).not.toContain('redis-secret')
    expect(loggedLine).toContain('mongodb+srv://[REDACTED]@cluster0.example.mongodb.net')
    expect(loggedLine).toContain('rediss://[REDACTED]@redis-123.example.com:12345')
  })
})
