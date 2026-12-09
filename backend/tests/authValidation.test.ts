import crypto from 'node:crypto'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { AppEnv } from '../src/config/env'
import { UserModel } from '../src/models/User'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'
import { registerSchema, validateAndNormalizePhone } from '../src/validators/authValidator'
import { clearTestDatabase, startTestMongo, TestMongoInstance } from './helpers/testMongo'

function buildTestApp() {
  const env: AppEnv = {
    nodeEnv: 'test',
    port: 4000,
    frontendOrigins: ['http://localhost:8443'],
    mongodbUri: 'mongodb://127.0.0.1:27017/api_sentinel_test',
    redisUrl: 'redis://127.0.0.1:6379',
    headerEncryptionKey: crypto.randomBytes(32),
    allowDevApiKeyAuth: false,
    allowInsecureDevAuth: false,
    sessionCookieName: 'api_sentinel_session',
    sessionTtlDays: 7,
    inviteTtlDays: 7,
    workerConcurrency: 2,
  }

  const scheduler: MonitoringSchedulerAdapter = {
    async upsertSchedule() {},
    async removeSchedule() {},
    async listSchedules() {
      return []
    },
    async enqueueImmediateCheck() {},
  }

  return createApp({
    env,
    scheduler,
    pingRedis: async () => true,
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    bcryptRounds: 4,
  })
}

const baseValidPayload = {
  firstName: 'Alex',
  lastName: 'Rivera',
  email: 'alex@example.com',
  phoneCountry: 'US',
  phone: '(415) 555-2671',
  password: 'correct horse battery',
  confirmPassword: 'correct horse battery',
}

describe('registration validation rules', () => {
  it('requires trimmed firstName and lastName', () => {
    const missingFirst = registerSchema.safeParse({
      ...baseValidPayload,
      firstName: '   ',
    })
    expect(missingFirst.success).toBe(false)
    if (!missingFirst.success) {
      expect(missingFirst.error.issues.some((i) => i.path[0] === 'firstName')).toBe(true)
    }

    const missingLast = registerSchema.safeParse({
      ...baseValidPayload,
      lastName: '',
    })
    expect(missingLast.success).toBe(false)
    if (!missingLast.success) {
      expect(missingLast.error.issues.some((i) => i.path[0] === 'lastName')).toBe(true)
    }

    const trimmed = registerSchema.parse({
      ...baseValidPayload,
      firstName: '  Alex  ',
      lastName: '  Rivera ',
      email: '  ALEX@Example.com ',
    })
    expect(trimmed.firstName).toBe('Alex')
    expect(trimmed.lastName).toBe('Rivera')
    expect(trimmed.email).toBe('alex@example.com')
  })

  it('enforces 8..128 character password length without arbitrary complexity rules and preserves spaces', () => {
    // 7 chars rejected
    const tooShort = registerSchema.safeParse({
      ...baseValidPayload,
      password: '7chars!',
      confirmPassword: '7chars!',
    })
    expect(tooShort.success).toBe(false)
    if (!tooShort.success) {
      expect(tooShort.error.issues.some((i) => i.path[0] === 'password')).toBe(true)
    }

    // 129 chars rejected
    const tooLongPwd = 'a'.repeat(129)
    const tooLong = registerSchema.safeParse({
      ...baseValidPayload,
      password: tooLongPwd,
      confirmPassword: tooLongPwd,
    })
    expect(tooLong.success).toBe(false)

    // 8 characters with leading spaces allowed and NOT trimmed
    const untrimmedPwd = '  abcdef'
    expect(untrimmedPwd.length).toBe(8)
    const valid = registerSchema.safeParse({
      ...baseValidPayload,
      password: untrimmedPwd,
      confirmPassword: untrimmedPwd,
    })
    expect(valid.success).toBe(true)
    if (valid.success) {
      expect(valid.data.password).toBe(untrimmedPwd)
      expect('confirmPassword' in valid.data).toBe(false)
    }
  })

  it('requires confirmPassword to match password exactly (including whitespace)', () => {
    const mismatch = registerSchema.safeParse({
      ...baseValidPayload,
      password: '  exactpassword12',
      confirmPassword: 'exactpassword12',
    })
    expect(mismatch.success).toBe(false)
    if (!mismatch.success) {
      expect(
        mismatch.error.issues.some(
          (i) => i.path[0] === 'confirmPassword' && i.message === 'Passwords do not match',
        ),
      ).toBe(true)
    }
  })

  it('validates real phone numbers for the selected country and normalizes to E.164', () => {
    expect(validateAndNormalizePhone('(415) 555-2671', 'US')).toEqual({
      ok: true,
      e164: '+14155552671',
      country: 'US',
    })
    expect(validateAndNormalizePhone('09876543210', 'IN')).toEqual({
      ok: true,
      e164: '+919876543210',
      country: 'IN',
    })
    expect(validateAndNormalizePhone('020 7946 0958', 'GB')).toEqual({
      ok: true,
      e164: '+442079460958',
      country: 'GB',
    })

    // Fake/invalid phone numbers that might fool a simple length regex
    expect(validateAndNormalizePhone('0000000000', 'US').ok).toBe(false)
    expect(validateAndNormalizePhone('1234567890', 'US').ok).toBe(false)
    expect(validateAndNormalizePhone('12345', 'US').ok).toBe(false)
    // Valid UK number with US selected must fail country match
    expect(validateAndNormalizePhone('+442079460958', 'US').ok).toBe(false)
    // Unsupported country
    expect(validateAndNormalizePhone('4155552671', 'ZZ').ok).toBe(false)
  })
})

describe('auth API registration & login field behavior', () => {
  let mongo: TestMongoInstance

  beforeAll(async () => {
    mongo = await startTestMongo('api_sentinel_auth_validation_test')
  })

  afterAll(async () => {
    await mongo.stop()
  })

  beforeEach(async () => {
    await clearTestDatabase()
  })

  it('returns field-level validation errors on invalid registration payloads and preserves untrimmed password on login', async () => {
    const app = buildTestApp()

    const badRes = await request(app).post('/api/v1/auth/register').send({
      firstName: '   ',
      lastName: '',
      email: 'not-an-email',
      phoneCountry: 'US',
      phone: '1234567890',
      password: 'short',
      confirmPassword: 'different',
    })

    expect(badRes.status).toBe(400)
    expect(badRes.body.error.code).toBe('VALIDATION_ERROR')
    const paths = (badRes.body.error.details as Array<{ path: string }>).map((d) => d.path)
    expect(paths).toContain('firstName')
    expect(paths).toContain('lastName')
    expect(paths).toContain('email')
    expect(paths).toContain('phone')
    expect(paths).toContain('password')
    expect(paths).toContain('confirmPassword')

    // Register with leading/trailing spaces in password and UK phone number
    const passwordWithSpaces = '  my lowercase passphrase  '
    const goodRes = await request(app).post('/api/v1/auth/register').send({
      firstName: '  Priya ',
      lastName: ' Sharma ',
      email: 'Priya@Example.com',
      phoneCountry: 'GB',
      phone: '020 7946 0958',
      password: passwordWithSpaces,
      confirmPassword: passwordWithSpaces,
    })

    expect(goodRes.status).toBe(201)
    expect(goodRes.body.user.firstName).toBe('Priya')
    expect(goodRes.body.user.lastName).toBe('Sharma')
    expect(goodRes.body.user.phone).toBe('+442079460958')

    const userInDb = await UserModel.findOne({ email: 'priya@example.com' }).lean()
    expect(userInDb!.phone).toBe('+442079460958')
    expect('confirmPassword' in userInDb!).toBe(false)

    // Trimmed version of password must NOT log in; exact untrimmed password must log in
    const trimmedLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'priya@example.com',
      password: passwordWithSpaces.trim(),
    })
    expect(trimmedLogin.status).toBe(401)

    const exactLogin = await request(app).post('/api/v1/auth/login').send({
      email: 'priya@example.com',
      password: passwordWithSpaces,
    })
    expect(exactLogin.status).toBe(200)
  })

  it('updates authenticated profile fields and validates the phone number', async () => {
    const app = buildTestApp()
    const unauthenticated = await request(app).patch('/api/v1/auth/me').send({
      firstName: 'Alex',
      lastName: 'Rivera',
      phoneCountry: 'US',
      phone: '(415) 555-2671',
    })
    expect(unauthenticated.status).toBe(401)

    const agent = request.agent(app)
    const registration = await agent.post('/api/v1/auth/register').send({
      firstName: 'Alex',
      lastName: 'Rivera',
      email: 'alex@example.com',
      phoneCountry: 'US',
      phone: '(415) 555-2671',
      password: 'TestPass1234',
      confirmPassword: 'TestPass1234',
    })
    expect(registration.status).toBe(201)

    const updated = await agent.patch('/api/v1/auth/me').send({
      firstName: 'Alexandra',
      lastName: 'Morgan',
      phoneCountry: 'GB',
      phone: '020 7946 0958',
    })
    expect(updated.status).toBe(200)
    expect(updated.body.user).toMatchObject({
      firstName: 'Alexandra',
      lastName: 'Morgan',
      name: 'Alexandra Morgan',
      email: 'alex@example.com',
      phone: '+442079460958',
    })

    const invalidPhone = await agent.patch('/api/v1/auth/me').send({
      firstName: 'Alexandra',
      lastName: 'Morgan',
      phoneCountry: 'GB',
      phone: '12345',
    })
    expect(invalidPhone.status).toBe(400)
    expect(
      (invalidPhone.body.error.details as Array<{ path: string }>).some(
        (detail) => detail.path === 'phone',
      ),
    ).toBe(true)
  })
})
