import crypto from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { AuthTokenService } from '../src/services/authTokenService'
import { EndpointService } from '../src/services/endpointService'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'

describe('EndpointService test connection', () => {
  it('does not consume an unsaved rotating refresh token', async () => {
    const key = crypto.randomBytes(32)
    const tokenTransport = vi.fn(async () => ({
      accessToken: 'access-token',
      refreshToken: 'rotated-refresh-token',
      expiresInSeconds: 30,
    }))
    const authTokenService = new AuthTokenService(key, {
      transport: tokenTransport,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      sleepFn: async () => {},
      transientRetryDelaysMs: [],
    })
    const scheduler: MonitoringSchedulerAdapter = {
      async upsertSchedule() {},
      async removeSchedule() {},
      async listSchedules() {
        return []
      },
      async enqueueImmediateCheck() {},
    }
    const endpointService = new EndpointService(
      scheduler,
      key,
      async () => [{ address: '93.184.216.34', family: 4 }],
      authTokenService,
    )

    await expect(
      endpointService.testConnection('65f000000000000000000001', {
        url: 'https://api.example.com/probe',
        method: 'POST',
        headers: [],
        auth: {
          mode: 'refresh_token',
          tokenUrl: 'https://auth.example.com/refresh',
          refreshToken: 'initial-refresh-token',
          clientId: 'test-client',
          clientSecret: 'test-secret',
          keepExistingClientSecret: false,
          clearClientSecret: false,
          keepExistingRefreshToken: false,
        },
        body: '',
        bodyFormat: 'none',
        expectedStatusCode: 200,
        timeoutMs: 10000,
        responseTimeThresholdMs: 1000,
      }),
    ).rejects.toThrow('Save the endpoint and its refresh-token credentials before testing')

    expect(tokenTransport).not.toHaveBeenCalled()
  })
})
