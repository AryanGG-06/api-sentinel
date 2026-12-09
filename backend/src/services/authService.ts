import bcrypt from 'bcryptjs'
import { Types } from 'mongoose'
import { SessionModel } from '../models/Session'
import { UserDocument, UserModel } from '../models/User'
import { WorkspaceMembershipModel } from '../models/WorkspaceMembership'
import { ConflictError, NotFoundError, UnauthorizedError } from '../utils/errors'
import {
  generateOpaqueToken,
  hashOpaqueToken,
  isDuplicateKeyError,
  normalizeEmail,
} from '../utils/tokens'
import { LoginInput, RegisterInput, UpdateProfileInput } from '../validators/authValidator'
import { InvitationDTO, InvitationService } from './invitationService'
import { WorkspaceDTO, WorkspaceService } from './workspaceService'

// Precomputed valid bcrypt hash used to equalize login latency when the email does not exist.
const DUMMY_PASSWORD_HASH = '$2a$10$CwTycUXWue0Thq9StjUM0uJ8h1m8J4J9M7z7K2j1k6q8B8O6zW2pW'

export interface UserDTO {
  id: string
  firstName: string
  lastName: string
  name: string
  email: string
  phone: string
  defaultWorkspaceId: string | null
  createdAt: string
}

export interface AuthSessionResponse {
  user: UserDTO
  workspaces: WorkspaceDTO[]
  activeWorkspaceId: string | null
  pendingInvitations: InvitationDTO[]
}

export interface ResolvedAuthSession {
  sessionId: string
  user: UserDTO
  activeWorkspaceId: string | null
}

function serializeUser(
  user: Pick<
    UserDocument,
    | '_id'
    | 'firstName'
    | 'lastName'
    | 'name'
    | 'email'
    | 'phone'
    | 'defaultWorkspaceId'
    | 'createdAt'
  >,
): UserDTO {
  return {
    id: String(user._id),
    firstName: user.firstName,
    lastName: user.lastName,
    name: user.name,
    email: user.email,
    phone: user.phone,
    defaultWorkspaceId: user.defaultWorkspaceId ? String(user.defaultWorkspaceId) : null,
    createdAt: new Date(user.createdAt).toISOString(),
  }
}

export class AuthService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly invitationService: InvitationService,
    private readonly sessionTtlDays: number = 7,
    private readonly bcryptRounds: number = 12,
  ) {}

  private async createSession(
    userId: Types.ObjectId,
    activeWorkspaceId: Types.ObjectId | null = null,
  ): Promise<{
    rawToken: string
    expiresAt: Date
    sessionId: string
  }> {
    const rawToken = generateOpaqueToken(32)
    const tokenHash = hashOpaqueToken(rawToken)
    const now = new Date()
    const expiresAt = new Date(now.getTime() + this.sessionTtlDays * 24 * 60 * 60 * 1000)

    const session = await SessionModel.create({
      userId,
      tokenHash,
      activeWorkspaceId,
      expiresAt,
      lastSeenAt: now,
    })

    return {
      rawToken,
      expiresAt,
      sessionId: String(session._id),
    }
  }

  private async buildSessionPayload(
    user: UserDTO,
    activeWorkspaceId: string | null,
  ): Promise<AuthSessionResponse> {
    const [workspaces, pendingInvitations] = await Promise.all([
      this.workspaceService.listUserWorkspaces(user.id),
      this.invitationService.listPendingInvitationsForUser(user.email),
    ])

    const validActiveWorkspaceId =
      activeWorkspaceId && workspaces.some((ws) => ws.id === activeWorkspaceId)
        ? activeWorkspaceId
        : null

    return {
      user,
      workspaces,
      activeWorkspaceId: validActiveWorkspaceId,
      pendingInvitations,
    }
  }

  async register(input: RegisterInput): Promise<{
    payload: AuthSessionResponse
    rawSessionToken: string
    expiresAt: Date
  }> {
    const email = normalizeEmail(input.email)
    const firstName = input.firstName.trim()
    const lastName = input.lastName.trim()
    const fullName = `${firstName} ${lastName}`.trim()
    const passwordHash = await bcrypt.hash(input.password, this.bcryptRounds)

    let user: UserDocument
    try {
      user = await UserModel.create({
        firstName,
        lastName,
        name: fullName,
        email,
        phone: input.phone,
        passwordHash,
      })
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ConflictError('An account with this email already exists', 'EMAIL_ALREADY_EXISTS')
      }
      throw err
    }

    try {
      await this.workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId)
    } catch (err) {
      await UserModel.deleteOne({ _id: user._id }).catch(() => undefined)
      throw err
    }

    const session = await this.createSession(user._id as Types.ObjectId)
    const payload = await this.buildSessionPayload(serializeUser(user), null)

    return {
      payload,
      rawSessionToken: session.rawToken,
      expiresAt: session.expiresAt,
    }
  }

  async login(input: LoginInput): Promise<{
    payload: AuthSessionResponse
    rawSessionToken: string
    expiresAt: Date
  }> {
    const email = normalizeEmail(input.email)
    const user = await UserModel.findOne({ email }).select('+passwordHash')

    const hashToCompare = user?.passwordHash ?? DUMMY_PASSWORD_HASH
    const passwordMatches = await bcrypt.compare(input.password, hashToCompare)

    if (!user || !passwordMatches) {
      throw new UnauthorizedError('Invalid email or password')
    }

    // Idempotent safety invariant: guarantees the user's single personal workspace exists
    await this.workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId)

    let defaultWorkspaceId = user.defaultWorkspaceId ? String(user.defaultWorkspaceId) : null
    if (defaultWorkspaceId) {
      const workspaces = await this.workspaceService.listUserWorkspaces(String(user._id))
      if (!workspaces.some((workspace) => workspace.id === defaultWorkspaceId)) {
        user.defaultWorkspaceId = null
        await user.save()
        defaultWorkspaceId = null
      }
    }

    const session = await this.createSession(
      user._id as Types.ObjectId,
      defaultWorkspaceId ? new Types.ObjectId(defaultWorkspaceId) : null,
    )
    const payload = await this.buildSessionPayload(serializeUser(user), defaultWorkspaceId)

    return {
      payload,
      rawSessionToken: session.rawToken,
      expiresAt: session.expiresAt,
    }
  }

  async resolveSession(rawToken: string): Promise<ResolvedAuthSession | null> {
    if (!rawToken.trim()) return null

    const tokenHash = hashOpaqueToken(rawToken.trim())
    const now = new Date()
    const session = await SessionModel.findOne({
      tokenHash,
      expiresAt: { $gt: now },
    })
    if (!session) {
      return null
    }

    const user = await UserModel.findById(session.userId)
    if (!user) {
      await SessionModel.deleteOne({ _id: session._id }).catch(() => undefined)
      return null
    }

    let activeWorkspaceId = session.activeWorkspaceId ? String(session.activeWorkspaceId) : null
    if (activeWorkspaceId) {
      const stillMember = await WorkspaceMembershipModel.exists({
        workspaceId: session.activeWorkspaceId,
        userId: user._id,
      })
      if (!stillMember) {
        activeWorkspaceId = null
        await SessionModel.updateOne(
          { _id: session._id },
          { $set: { activeWorkspaceId: null, lastSeenAt: now } },
        ).catch(() => undefined)
      } else {
        await SessionModel.updateOne({ _id: session._id }, { $set: { lastSeenAt: now } }).catch(
          () => undefined,
        )
      }
    } else {
      await SessionModel.updateOne({ _id: session._id }, { $set: { lastSeenAt: now } }).catch(
        () => undefined,
      )
    }

    return {
      sessionId: String(session._id),
      user: serializeUser(user),
      activeWorkspaceId,
    }
  }

  async getSessionPayload(resolved: ResolvedAuthSession): Promise<AuthSessionResponse> {
    return this.buildSessionPayload(resolved.user, resolved.activeWorkspaceId)
  }

  async updateProfile(userId: string, input: UpdateProfileInput): Promise<UserDTO> {
    const user = await UserModel.findById(userId)
    if (!user) {
      throw new NotFoundError('User account not found')
    }

    user.firstName = input.firstName
    user.lastName = input.lastName
    user.name = `${input.firstName} ${input.lastName}`
    user.phone = input.phone
    await user.save()

    return serializeUser(user)
  }

  async logout(rawToken: string | undefined): Promise<void> {
    if (!rawToken || !rawToken.trim()) return
    await SessionModel.deleteOne({ tokenHash: hashOpaqueToken(rawToken.trim()) })
  }
}
