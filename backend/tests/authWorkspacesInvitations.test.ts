import crypto from 'node:crypto'
import mongoose, { Types } from 'mongoose'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from '../src/app'
import { AppEnv } from '../src/config/env'
import { AuthCredentialModel } from '../src/models/AuthCredential'
import { CheckResultModel } from '../src/models/CheckResult'
import { EndpointModel } from '../src/models/Endpoint'
import { IncidentModel } from '../src/models/Incident'
import { UserModel } from '../src/models/User'
import { WorkspaceModel } from '../src/models/Workspace'
import { WorkspaceInvitationModel } from '../src/models/WorkspaceInvitation'
import { WorkspaceMembershipModel } from '../src/models/WorkspaceMembership'
import { migrateLegacyRecordsToOwner } from '../src/services/migrationService'
import { runEndpointCheck } from '../src/services/monitoringService'
import { MonitoringSchedulerAdapter } from '../src/services/schedulerService'
import { WorkspaceService } from '../src/services/workspaceService'
import { encryptSecret } from '../src/utils/crypto'
import { clearTestDatabase, startTestMongo, TestMongoInstance } from './helpers/testMongo'

function buildTestApp(overrides: Partial<AppEnv> = {}) {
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
    ...overrides,
  }

  const scheduler: MonitoringSchedulerAdapter = {
    async upsertSchedule() {},
    async removeSchedule() {},
    async listSchedules() {
      return []
    },
    async enqueueImmediateCheck() {},
  }

  return {
    env,
    app: createApp({
      env,
      scheduler,
      pingRedis: async () => true,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
      bcryptRounds: 4,
    }),
  }
}

describe('Accounts, Personal Workspaces, Invitations, and Cross-Workspace Isolation', () => {
  let mongo: TestMongoInstance

  beforeAll(async () => {
    mongo = await startTestMongo('api_sentinel_auth_ws_test')
  })

  afterAll(async () => {
    await mongo.stop()
  })

  beforeEach(async () => {
    await clearTestDatabase()
  })

  it('registers, hashes passwords securely, creates one personal workspace, restores session, and logs out', async () => {
    const { app } = buildTestApp()
    const agent = request.agent(app)

    const regRes = await agent.post('/api/v1/auth/register').send({
      firstName: '  Alice ',
      lastName: ' Owner ',
      email: ' Alice@Example.com ',
      phoneCountry: 'US',
      phone: '(415) 555-2671',
      password: 'StrongPassword123',
      confirmPassword: 'StrongPassword123',
    })

    expect(regRes.status).toBe(201)
    expect(regRes.headers['set-cookie']).toBeDefined()
    expect(regRes.headers['set-cookie'][0]).toContain('HttpOnly')
    expect(regRes.body.user.firstName).toBe('Alice')
    expect(regRes.body.user.lastName).toBe('Owner')
    expect(regRes.body.user.name).toBe('Alice Owner')
    expect(regRes.body.user.email).toBe('alice@example.com')
    expect(regRes.body.user.phone).toBe('+14155552671')
    expect(regRes.body.user.passwordHash).toBeUndefined()
    expect(regRes.body.user.confirmPassword).toBeUndefined()
    expect(regRes.body.activeWorkspaceId).toBeNull()
    expect(regRes.body.workspaces).toHaveLength(1)
    expect(regRes.body.workspaces[0].type).toBe('personal')
    expect(regRes.body.workspaces[0].role).toBe('owner')

    // Password is stored hashed with bcrypt, never plaintext, and confirmPassword is never stored
    const storedUser = await UserModel.findOne({ email: 'alice@example.com' })
      .select('+passwordHash')
      .lean()
    expect(storedUser).not.toBeNull()
    expect(storedUser!.passwordHash).not.toBe('StrongPassword123')
    expect(storedUser!.passwordHash.startsWith('$2')).toBe(true)
    expect('confirmPassword' in storedUser!).toBe(false)

    // Duplicate registration rejected
    const dupRes = await request(app).post('/api/v1/auth/register').send({
      firstName: 'Alice',
      lastName: 'Duplicate',
      email: 'alice@example.com',
      phoneCountry: 'US',
      phone: '4155552672',
      password: 'AnotherPassword123',
      confirmPassword: 'AnotherPassword123',
    })
    expect(dupRes.status).toBe(409)
    expect(dupRes.body.error.code).toBe('EMAIL_ALREADY_EXISTS')

    // Restore session via /auth/me
    const meRes = await agent.get('/api/v1/auth/me')
    expect(meRes.status).toBe(200)
    expect(meRes.body.user.email).toBe('alice@example.com')

    // Logout invalidates session
    const logoutRes = await agent.post('/api/v1/auth/logout')
    expect(logoutRes.status).toBe(204)

    const afterLogoutMe = await agent.get('/api/v1/auth/me')
    expect(afterLogoutMe.status).toBe(401)

    // Login with wrong password fails; valid password succeeds
    const badLogin = await agent.post('/api/v1/auth/login').send({
      email: 'alice@example.com',
      password: 'wrong-password',
    })
    expect(badLogin.status).toBe(401)

    const goodLogin = await agent.post('/api/v1/auth/login').send({
      email: 'ALICE@example.com',
      password: 'StrongPassword123',
    })
    expect(goodLogin.status).toBe(200)
    expect(goodLogin.body.workspaces).toHaveLength(1)
  })

  it('renames owned workspaces and opens the saved default workspace on the next sign-in', async () => {
    const { app } = buildTestApp()
    const owner = request.agent(app)
    const ownerReg = await owner.post('/api/v1/auth/register').send({
      firstName: 'Owner',
      lastName: 'User',
      email: 'owner@example.com',
      phoneCountry: 'US',
      phone: '(415) 555-2671',
      password: 'StrongPassword123',
      confirmPassword: 'StrongPassword123',
    })
    expect(ownerReg.status).toBe(201)

    const sharedRes = await owner.post('/api/v1/workspaces').send({ name: 'Initial Team' })
    expect(sharedRes.status).toBe(201)
    const sharedWorkspaceId = sharedRes.body.workspace.id as string

    const renamed = await owner
      .patch(`/api/v1/workspaces/${sharedWorkspaceId}`)
      .send({ name: '  Platform Team  ' })
    expect(renamed.status).toBe(200)
    expect(renamed.body.workspace.name).toBe('Platform Team')

    const guest = request.agent(app)
    const guestReg = await guest.post('/api/v1/auth/register').send({
      firstName: 'Guest',
      lastName: 'User',
      email: 'guest@example.com',
      phoneCountry: 'US',
      phone: '(415) 555-2672',
      password: 'StrongPassword123',
      confirmPassword: 'StrongPassword123',
    })
    expect(guestReg.status).toBe(201)

    const inaccessibleDefault = await guest.patch('/api/v1/workspaces/default').send({
      workspaceId: sharedWorkspaceId,
    })
    expect(inaccessibleDefault.status).toBe(403)

    await WorkspaceMembershipModel.create({
      workspaceId: sharedWorkspaceId,
      userId: guestReg.body.user.id,
      role: 'member',
      isPersonal: false,
    })
    const guestDefault = await guest.patch('/api/v1/workspaces/default').send({
      workspaceId: sharedWorkspaceId,
    })
    expect(guestDefault.status).toBe(200)

    const unauthorizedRename = await guest
      .patch(`/api/v1/workspaces/${sharedWorkspaceId}`)
      .send({ name: 'Guest Rename' })
    expect(unauthorizedRename.status).toBe(403)

    const removed = await owner.delete(
      `/api/v1/workspaces/${sharedWorkspaceId}/members/${guestReg.body.user.id}`,
    )
    expect(removed.status).toBe(204)
    const guestUser = await UserModel.findById(guestReg.body.user.id).lean()
    expect(guestUser?.defaultWorkspaceId).toBeNull()

    const ownerDefault = await owner.patch('/api/v1/workspaces/default').send({
      workspaceId: sharedWorkspaceId,
    })
    expect(ownerDefault.status).toBe(200)
    expect(ownerDefault.body.defaultWorkspaceId).toBe(sharedWorkspaceId)

    await owner.post('/api/v1/auth/logout')
    const nextLogin = await owner.post('/api/v1/auth/login').send({
      email: 'owner@example.com',
      password: 'StrongPassword123',
    })
    expect(nextLogin.status).toBe(200)
    expect(nextLogin.body.activeWorkspaceId).toBe(sharedWorkspaceId)
    expect(nextLogin.body.user.defaultWorkspaceId).toBe(sharedWorkspaceId)
    expect(nextLogin.body.workspaces[0].type).toBe('personal')
    expect(nextLogin.body.workspaces.some((item: { id: string; name: string }) =>
      item.id === sharedWorkspaceId && item.name === 'Platform Team',
    )).toBe(true)
  })

  it('enforces exactly one personal workspace per user under concurrent calls and at MongoDB index level', async () => {
    const user = await UserModel.create({
      firstName: 'Concurrent',
      lastName: 'User',
      name: 'Concurrent User',
      email: 'concurrent@example.com',
      phone: '+14155552671',
      passwordHash: 'hashed-value',
    })

    const workspaceService = new WorkspaceService()
    const results = await Promise.all([
      workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId),
      workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId),
      workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId),
      workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId),
      workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId),
    ])

    const uniqueWorkspaceIds = new Set(results.map((r) => String(r.workspace._id)))
    expect(uniqueWorkspaceIds.size).toBe(1)

    const wsCount = await WorkspaceModel.countDocuments({
      ownerUserId: user._id,
      type: 'personal',
    })
    const membershipCount = await WorkspaceMembershipModel.countDocuments({
      userId: user._id,
      isPersonal: true,
    })
    expect(wsCount).toBe(1)
    expect(membershipCount).toBe(1)

    // Direct duplicate insert must be rejected by MongoDB partial unique index
    await expect(
      WorkspaceModel.create({
        name: 'Duplicate Personal',
        type: 'personal',
        ownerUserId: user._id,
      }),
    ).rejects.toMatchObject({ code: 11000 })
  })

  it('manages invitations with email matching, duplicate protection, safe accept/decline, and expiry', async () => {
    const { app } = buildTestApp()
    const ownerAgent = request.agent(app)
    const inviteeAgent = request.agent(app)
    const strangerAgent = request.agent(app)

    const ownerReg = await ownerAgent.post('/api/v1/auth/register').send({
      firstName: 'Owner',
      lastName: 'One',
      email: 'owner@example.com',
      phoneCountry: 'US',
      phone: '4155552671',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    const ownerWsId = ownerReg.body.workspaces[0].id as string

    // Owner creates invitation for Bob before Bob even registers
    const inviteRes = await ownerAgent
      .post(`/api/v1/workspaces/${ownerWsId}/invitations`)
      .send({ email: 'Bob@Example.com' })
    expect(inviteRes.status).toBe(201)
    expect(inviteRes.body.invitation.invitedEmail).toBe('bob@example.com')
    expect(inviteRes.body.invitation.status).toBe('pending')
    expect(inviteRes.body.inviteUrl).toContain('?invite=')

    const inviteUrl = new URL(inviteRes.body.inviteUrl as string)
    const rawToken = inviteUrl.searchParams.get('invite')!
    expect(rawToken.length).toBeGreaterThan(10)

    // Raw token must NOT be stored in MongoDB
    const storedInvite = await WorkspaceInvitationModel.findById(inviteRes.body.invitation.id).lean()
    expect(storedInvite!.tokenHash).not.toBe(rawToken)

    // Duplicate pending invitation is blocked
    const dupInviteRes = await ownerAgent
      .post(`/api/v1/workspaces/${ownerWsId}/invitations`)
      .send({ email: 'bob@example.com' })
    expect(dupInviteRes.status).toBe(409)
    expect(dupInviteRes.body.error.code).toBe('INVITATION_ALREADY_PENDING')

    // Stranger registers with a different email and tries to accept Bob's invitation
    await strangerAgent.post('/api/v1/auth/register').send({
      firstName: 'Mallory',
      lastName: 'Stranger',
      email: 'mallory@example.com',
      phoneCountry: 'US',
      phone: '4155552672',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })

    const strangerPending = await strangerAgent.get('/api/v1/invitations/pending')
    expect(strangerPending.status).toBe(200)
    expect(strangerPending.body.invitations).toHaveLength(0)

    const strangerAcceptById = await strangerAgent.post(
      `/api/v1/invitations/${inviteRes.body.invitation.id}/accept`,
    )
    expect(strangerAcceptById.status).toBe(403)
    expect(strangerAcceptById.body.error.code).toBe('INVITATION_EMAIL_MISMATCH')

    const strangerAcceptByToken = await strangerAgent.post(
      `/api/v1/invitations/token/${encodeURIComponent(rawToken)}/accept`,
    )
    expect(strangerAcceptByToken.status).toBe(403)
    expect(strangerAcceptByToken.body.error.code).toBe('INVITATION_EMAIL_MISMATCH')

    // Bob registers with the invited email:
    // Pending invitation is visible, but workspace is NOT yet in accessible workspaces
    const bobReg = await inviteeAgent.post('/api/v1/auth/register').send({
      firstName: 'Bob',
      lastName: 'Invitee',
      email: 'bob@example.com',
      phoneCountry: 'US',
      phone: '4155552673',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    expect(bobReg.status).toBe(201)
    expect(bobReg.body.workspaces).toHaveLength(1)
    expect(bobReg.body.workspaces[0].id).not.toBe(ownerWsId)
    expect(bobReg.body.pendingInvitations).toHaveLength(1)
    expect(bobReg.body.pendingInvitations[0].workspaceId).toBe(ownerWsId)

    // Bob cannot access owner's workspace before accepting
    const preAcceptAccess = await inviteeAgent
      .get('/api/v1/endpoints')
      .set('x-workspace-id', ownerWsId)
    expect(preAcceptAccess.status).toBe(403)

    // Bob accepts the invitation
    const acceptRes = await inviteeAgent.post(
      `/api/v1/invitations/${inviteRes.body.invitation.id}/accept`,
    )
    expect(acceptRes.status).toBe(200)
    expect(acceptRes.body.alreadyAccepted).toBe(false)
    expect(acceptRes.body.workspace.id).toBe(ownerWsId)
    expect(acceptRes.body.workspace.role).toBe('member')

    // Repeating accept is idempotent and does not duplicate memberships
    const repeatAcceptRes = await inviteeAgent.post(
      `/api/v1/invitations/${inviteRes.body.invitation.id}/accept`,
    )
    expect(repeatAcceptRes.status).toBe(200)
    expect(repeatAcceptRes.body.alreadyAccepted).toBe(true)

    const bobMemberships = await WorkspaceMembershipModel.countDocuments({
      workspaceId: ownerWsId,
      userId: bobReg.body.user.id,
    })
    expect(bobMemberships).toBe(1)

    // Declining an already-accepted invitation fails clearly with 409
    const declineAfterAccept = await inviteeAgent.post(
      `/api/v1/invitations/${inviteRes.body.invitation.id}/decline`,
    )
    expect(declineAfterAccept.status).toBe(409)
    expect(declineAfterAccept.body.error.code).toBe('INVITATION_ALREADY_ACCEPTED')

    // Non-owner member cannot invite others
    const memberInviteAttempt = await inviteeAgent
      .post(`/api/v1/workspaces/${ownerWsId}/invitations`)
      .send({ email: 'carol@example.com' })
    expect(memberInviteAttempt.status).toBe(403)
    expect(memberInviteAttempt.body.error.code).toBe('WORKSPACE_OWNER_REQUIRED')

    // Bob now sees the invited workspace in accessible workspaces
    const bobWorkspacesRes = await inviteeAgent.get('/api/v1/workspaces')
    expect(bobWorkspacesRes.status).toBe(200)
    expect(bobWorkspacesRes.body.workspaces.map((w: { id: string }) => w.id)).toContain(ownerWsId)

    const removedBob = await ownerAgent.delete(
      `/api/v1/workspaces/${ownerWsId}/members/${bobReg.body.user.id}`,
    )
    expect(removedBob.status).toBe(204)
    const workspaceInvitationsAfterRemoval = await ownerAgent.get(
      `/api/v1/workspaces/${ownerWsId}/invitations`,
    )
    expect(workspaceInvitationsAfterRemoval.status).toBe(200)
    expect(
      workspaceInvitationsAfterRemoval.body.invitations.some(
        (invitation: { invitedEmail: string }) => invitation.invitedEmail === 'bob@example.com',
      ),
    ).toBe(false)
    expect(
      await WorkspaceInvitationModel.findOne({
        workspaceId: ownerWsId,
        acceptedByUserId: bobReg.body.user.id,
      }),
    ).toBeNull()

    // Test decline idempotency and expired/invalid handling
    const carolAgent = request.agent(app)
    await carolAgent.post('/api/v1/auth/register').send({
      firstName: 'Carol',
      lastName: 'Tester',
      email: 'carol@example.com',
      phoneCountry: 'US',
      phone: '4155552674',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    const carolInvite = await ownerAgent
      .post(`/api/v1/workspaces/${ownerWsId}/invitations`)
      .send({ email: 'carol@example.com' })
    expect(carolInvite.status).toBe(201)

    const decline1 = await carolAgent.post(
      `/api/v1/invitations/${carolInvite.body.invitation.id}/decline`,
    )
    expect(decline1.status).toBe(200)
    expect(decline1.body.alreadyDeclined).toBe(false)

    const decline2 = await carolAgent.post(
      `/api/v1/invitations/${carolInvite.body.invitation.id}/decline`,
    )
    expect(decline2.status).toBe(200)
    expect(decline2.body.alreadyDeclined).toBe(true)

    const acceptAfterDecline = await carolAgent.post(
      `/api/v1/invitations/${carolInvite.body.invitation.id}/accept`,
    )
    expect(acceptAfterDecline.status).toBe(409)
    expect(acceptAfterDecline.body.error.code).toBe('INVITATION_ALREADY_DECLINED')

    // Expired invitation returns 410
    const daveAgent = request.agent(app)
    await daveAgent.post('/api/v1/auth/register').send({
      firstName: 'Dave',
      lastName: 'Tester',
      email: 'dave@example.com',
      phoneCountry: 'US',
      phone: '4155552675',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    const daveInvite = await ownerAgent
      .post(`/api/v1/workspaces/${ownerWsId}/invitations`)
      .send({ email: 'dave@example.com' })
    await WorkspaceInvitationModel.updateOne(
      { _id: daveInvite.body.invitation.id },
      { $set: { expiresAt: new Date(Date.now() - 60_000) } },
    )
    const expiredAccept = await daveAgent.post(
      `/api/v1/invitations/${daveInvite.body.invitation.id}/accept`,
    )
    expect(expiredAccept.status).toBe(410)
    expect(expiredAccept.body.error.code).toBe('INVITATION_EXPIRED')

    const invalidAccept = await daveAgent.post('/api/v1/invitations/token/nonexistent-token/accept')
    expect(invalidAccept.status).toBe(404)
  })

  it('strictly isolates endpoints, checks, incidents, overview, and credentials across workspaces', async () => {
    const { app, env } = buildTestApp()
    const agentA = request.agent(app)
    const agentB = request.agent(app)

    const regA = await agentA.post('/api/v1/auth/register').send({
      firstName: 'User',
      lastName: 'Alpha',
      email: 'usera@example.com',
      phoneCountry: 'US',
      phone: '4155552671',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    const regB = await agentB.post('/api/v1/auth/register').send({
      firstName: 'User',
      lastName: 'Beta',
      email: 'userb@example.com',
      phoneCountry: 'US',
      phone: '4155552672',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })

    const wsA = regA.body.workspaces[0].id as string
    const wsB = regB.body.workspaces[0].id as string

    await agentA.post(`/api/v1/workspaces/${wsA}/select`)
    await agentB.post(`/api/v1/workspaces/${wsB}/select`)

    // User A creates an endpoint with refresh-token auth + secret header
    const createA = await agentA.post('/api/v1/endpoints').send({
      name: 'Workspace A Private API',
      url: 'https://api-a.example.com/health',
      method: 'GET',
      headers: [{ name: 'X-Secret', value: 'ws-a-secret', isSecret: true }],
      auth: {
        mode: 'refresh_token',
        tokenUrl: 'https://auth-a.example.com/token',
        refreshToken: 'ws-a-rt',
      },
      intervalMinutes: 5,
    })
    expect(createA.status).toBe(201)
    const endpointAId = createA.body.endpoint.id as string
    const credAId = createA.body.endpoint.auth.credentialId as string

    // Seed check + incident for Workspace A
    await CheckResultModel.create({
      workspaceId: wsA,
      endpointId: endpointAId,
      checkedAt: new Date(),
      statusCode: 500,
      responseTimeMs: 250,
      outcome: 'failed',
      error: 'Workspace A failure',
      errorCategory: 'availability',
    })
    await IncidentModel.create({
      workspaceId: wsA,
      endpointId: endpointAId,
      endpointName: 'Workspace A Private API',
      endpointUrl: 'https://api-a.example.com/health',
      status: 'open',
      category: 'availability',
      openedAt: new Date(),
      failedChecksCount: 2,
      lastFailureReason: 'Workspace A failure',
    })

    // User B cannot impersonate Workspace A via x-workspace-id
    const forgedList = await agentB.get('/api/v1/endpoints').set('x-workspace-id', wsA)
    expect(forgedList.status).toBe(403)
    expect(forgedList.body.error.code).toBe('WORKSPACE_ACCESS_DENIED')

    const forgedOverview = await agentB.get('/api/v1/overview').set('x-workspace-id', wsA)
    expect(forgedOverview.status).toBe(403)

    const forgedIncidents = await agentB.get('/api/v1/incidents').set('x-workspace-id', wsA)
    expect(forgedIncidents.status).toBe(403)

    // User B in Workspace B sees empty lists and cannot fetch/edit/delete/test Workspace A's endpointId
    const listB = await agentB.get('/api/v1/endpoints')
    expect(listB.status).toBe(200)
    expect(listB.body.endpoints).toHaveLength(0)

    const overviewB = await agentB.get('/api/v1/overview')
    expect(overviewB.status).toBe(200)
    expect(overviewB.body.counts.total).toBe(0)
    expect(overviewB.body.openIncidentsCount).toBe(0)

    const incidentsB = await agentB.get('/api/v1/incidents')
    expect(incidentsB.status).toBe(200)
    expect(incidentsB.body.incidents).toHaveLength(0)

    expect((await agentB.get(`/api/v1/endpoints/${endpointAId}`)).status).toBe(404)
    expect(
      (await agentB.patch(`/api/v1/endpoints/${endpointAId}`).send({ name: 'Hijacked' })).status,
    ).toBe(404)
    expect((await agentB.delete(`/api/v1/endpoints/${endpointAId}`)).status).toBe(404)
    expect((await agentB.get(`/api/v1/endpoints/${endpointAId}/checks`)).status).toBe(404)

    // User B cannot reference Workspace A's endpointId in test-connection to use its secret headers/credentials
    const crossTest = await agentB.post('/api/v1/endpoints/test-connection').send({
      endpointId: endpointAId,
      url: 'https://api-a.example.com/health',
      method: 'GET',
      headers: [{ name: 'X-Secret', value: '', isSecret: true, keepExisting: true }],
    })
    expect(crossTest.status).toBe(404)

    // Deleting endpoint A cleans up its scoped checks, incidents, and credential
    const deleteA = await agentA.delete(`/api/v1/endpoints/${endpointAId}`)
    expect(deleteA.status).toBe(204)
    expect(await CheckResultModel.countDocuments({ workspaceId: wsA })).toBe(0)
    expect(await IncidentModel.countDocuments({ workspaceId: wsA })).toBe(0)
    expect(await AuthCredentialModel.findById(credAId)).toBeNull()

    // Background worker skips un-migrated endpoints lacking workspaceId
    const unmigratedId = new Types.ObjectId()
    await EndpointModel.collection.insertOne({
      _id: unmigratedId,
      name: 'Legacy Pre-Workspace Endpoint',
      url: 'https://legacy.example.com/health',
      method: 'GET',
      headers: [],
      auth: { mode: 'none' },
      body: '',
      expectedStatusCode: 200,
      timeoutMs: 10000,
      responseTimeThresholdMs: 1000,
      intervalMinutes: 5,
      enabled: true,
      consecutiveFailures: 0,
      latestCheck: { status: 'pending' },
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const skipRes = await runEndpointCheck(String(unmigratedId), env.headerEncryptionKey)
    expect(skipRes).toEqual({ skipped: true, reason: 'missing_workspace' })
  })

  it('migrates legacy records without workspaceId safely to a designated owner without exposing them to other users', async () => {
    const { app, env } = buildTestApp()
    const ownerAgent = request.agent(app)
    const otherAgent = request.agent(app)

    await ownerAgent.post('/api/v1/auth/register').send({
      firstName: 'Legacy',
      lastName: 'Admin',
      email: 'admin@example.com',
      phoneCountry: 'US',
      phone: '4155552671',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })
    const otherReg = await otherAgent.post('/api/v1/auth/register').send({
      firstName: 'New',
      lastName: 'Stranger',
      email: 'newuser@example.com',
      phoneCountry: 'US',
      phone: '4155552672',
      password: 'Password123!',
      confirmPassword: 'Password123!',
    })

    // Insert pre-workspace legacy records directly into MongoDB collections
    const legacyEndpointId = new Types.ObjectId()
    const legacyCredId = new Types.ObjectId()
    await AuthCredentialModel.collection.insertOne({
      _id: legacyCredId,
      tokenUrl: 'https://auth.legacy.example.com/token',
      clientId: 'legacy-client',
      encryptedClientSecret: null,
      encryptedRefreshToken: encryptSecret('legacy-rt', env.headerEncryptionKey),
      status: 'ready',
      tokenVersion: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await EndpointModel.collection.insertOne({
      _id: legacyEndpointId,
      name: 'Legacy Payments API',
      url: 'https://payments.legacy.example.com/health',
      method: 'GET',
      headers: [],
      auth: { mode: 'refresh_token', credentialId: legacyCredId },
      body: '',
      expectedStatusCode: 200,
      timeoutMs: 10000,
      responseTimeThresholdMs: 1000,
      intervalMinutes: 5,
      enabled: true,
      consecutiveFailures: 0,
      latestCheck: { status: 'operational' },
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await CheckResultModel.collection.insertOne({
      _id: new Types.ObjectId(),
      endpointId: legacyEndpointId,
      checkedAt: new Date(),
      statusCode: 200,
      responseTimeMs: 120,
      outcome: 'operational',
      error: null,
    })
    await IncidentModel.collection.insertOne({
      _id: new Types.ObjectId(),
      endpointId: legacyEndpointId,
      endpointName: 'Legacy Payments API',
      endpointUrl: 'https://payments.legacy.example.com/health',
      status: 'resolved',
      category: 'availability',
      openedAt: new Date(Date.now() - 60000),
      resolvedAt: new Date(),
      durationMs: 60000,
      failedChecksCount: 2,
      lastFailureReason: 'Timeout',
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    // Before migration, neither user sees legacy records
    const otherPersonalWsId = otherReg.body.workspaces[0].id as string
    await otherAgent.post(`/api/v1/workspaces/${otherPersonalWsId}/select`)
    expect((await otherAgent.get('/api/v1/endpoints')).body.endpoints).toHaveLength(0)

    // Run migration assigning legacy records to admin@example.com
    const result = await migrateLegacyRecordsToOwner({ ownerEmail: 'admin@example.com' })
    expect(result.migrated).toBe(true)
    expect(result.updatedCounts).toEqual({
      endpoints: 1,
      credentials: 1,
      checkResults: 1,
      incidents: 1,
      total: 4,
    })

    // Repeat migration is an idempotent no-op
    const secondRun = await migrateLegacyRecordsToOwner({ ownerEmail: 'admin@example.com' })
    expect(secondRun.migrated).toBe(false)
    expect(secondRun.updatedCounts.total).toBe(0)

    // Legacy Admin now sees the "Legacy Workspace" and its migrated data; New Stranger still cannot
    const adminWorkspaces = await ownerAgent.get('/api/v1/workspaces')
    const legacyWs = adminWorkspaces.body.workspaces.find(
      (w: { name: string }) => w.name === 'Legacy Workspace',
    )
    expect(legacyWs).toBeDefined()

    await ownerAgent.post(`/api/v1/workspaces/${legacyWs.id}/select`)
    const adminEndpoints = await ownerAgent.get('/api/v1/endpoints')
    expect(adminEndpoints.body.endpoints).toHaveLength(1)
    expect(adminEndpoints.body.endpoints[0].name).toBe('Legacy Payments API')

    expect((await otherAgent.get('/api/v1/endpoints')).body.endpoints).toHaveLength(0)
    expect(
      (await otherAgent.get('/api/v1/endpoints').set('x-workspace-id', legacyWs.id)).status,
    ).toBe(403)

    // Ensure Mongoose models are all clean
    expect(mongoose.connection.readyState).toBe(1)
  })
})
