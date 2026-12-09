import { Types } from 'mongoose'
import { UserModel } from '../models/User'
import { WorkspaceModel, WorkspaceType } from '../models/Workspace'
import {
  InvitationStatus,
  WorkspaceInvitationDocument,
  WorkspaceInvitationModel,
} from '../models/WorkspaceInvitation'
import { WorkspaceMembershipModel } from '../models/WorkspaceMembership'
import {
  ConflictError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  ValidationError,
} from '../utils/errors'
import {
  generateOpaqueToken,
  hashOpaqueToken,
  isDuplicateKeyError,
  normalizeEmail,
} from '../utils/tokens'
import { WorkspaceDTO, WorkspaceService, formatWorkspaceDto } from './workspaceService'

export interface InvitationDTO {
  id: string
  workspaceId: string
  workspaceName: string
  workspaceType: WorkspaceType
  invitedEmail: string
  invitedBy: {
    id: string
    name: string
    email: string
  } | null
  role: 'member'
  status: InvitationStatus
  isExpired: boolean
  expiresAt: string
  respondedAt: string | null
  createdAt: string
}

export interface AuthenticatedUserContext {
  id: string
  email: string
  name: string
}

function buildInviteUrl(frontendOrigin: string, rawToken: string): string {
  const base = frontendOrigin.replace(/\/+$/, '')
  return `${base}/?invite=${encodeURIComponent(rawToken)}`
}

export class InvitationService {
  constructor(
    private readonly workspaceService: WorkspaceService,
    private readonly inviteTtlDays: number = 7,
  ) {}

  private async hydrateInvitations(docs: WorkspaceInvitationDocument[]): Promise<InvitationDTO[]> {
    if (docs.length === 0) return []

    const workspaceIds = Array.from(new Set(docs.map((d) => String(d.workspaceId))))
    const inviterIds = Array.from(new Set(docs.map((d) => String(d.invitedByUserId))))

    const [workspaces, inviters] = await Promise.all([
      WorkspaceModel.find({ _id: { $in: workspaceIds } }).lean(),
      UserModel.find({ _id: { $in: inviterIds } }).lean(),
    ])

    const workspaceById = new Map(workspaces.map((w) => [String(w._id), w]))
    const inviterById = new Map(inviters.map((u) => [String(u._id), u]))
    const nowMs = Date.now()

    return docs.map((doc) => {
      const ws = workspaceById.get(String(doc.workspaceId))
      const inviter = inviterById.get(String(doc.invitedByUserId))
      return {
        id: String(doc._id),
        workspaceId: String(doc.workspaceId),
        workspaceName: ws?.name ?? 'Workspace',
        workspaceType: ws?.type ?? 'shared',
        invitedEmail: doc.invitedEmail,
        invitedBy: inviter
          ? { id: String(inviter._id), name: inviter.name, email: inviter.email }
          : null,
        role: doc.role,
        status: doc.status,
        isExpired: doc.status === 'pending' && doc.expiresAt.getTime() <= nowMs,
        expiresAt: doc.expiresAt.toISOString(),
        respondedAt: doc.respondedAt ? doc.respondedAt.toISOString() : null,
        createdAt: doc.createdAt.toISOString(),
      }
    })
  }

  async createInvitation(params: {
    workspaceId: string
    inviterUserId: string
    invitedEmail: string
    frontendOrigin: string
  }): Promise<{ invitation: InvitationDTO; inviteUrl: string }> {
    const { workspace } = await this.workspaceService.verifyOwner(
      params.workspaceId,
      params.inviterUserId,
    )
    const normalizedEmail = normalizeEmail(params.invitedEmail)

    const existingUser = await UserModel.findOne({ email: normalizedEmail }).lean()
    if (existingUser) {
      const existingMembership = await WorkspaceMembershipModel.exists({
        workspaceId: workspace._id,
        userId: existingUser._id,
      })
      if (existingMembership) {
        throw new ConflictError(
          'This user is already a member of the workspace',
          'ALREADY_MEMBER',
        )
      }
    }

    const now = new Date()
    const existingPending = await WorkspaceInvitationModel.findOne({
      workspaceId: workspace._id,
      invitedEmail: normalizedEmail,
      status: 'pending',
    })

    if (existingPending) {
      if (existingPending.expiresAt.getTime() > now.getTime()) {
        throw new ConflictError(
          'A pending invitation already exists for this email address',
          'INVITATION_ALREADY_PENDING',
        )
      }
      // Replace expired pending invitation so the owner can issue a fresh invite link
      await WorkspaceInvitationModel.deleteOne({ _id: existingPending._id, status: 'pending' })
    }

    const rawToken = generateOpaqueToken(32)
    const tokenHash = hashOpaqueToken(rawToken)
    const expiresAt = new Date(now.getTime() + this.inviteTtlDays * 24 * 60 * 60 * 1000)

    let created: WorkspaceInvitationDocument
    try {
      created = await WorkspaceInvitationModel.create({
        workspaceId: workspace._id,
        invitedEmail: normalizedEmail,
        invitedByUserId: new Types.ObjectId(params.inviterUserId),
        role: 'member',
        status: 'pending',
        tokenHash,
        expiresAt,
        respondedAt: null,
        acceptedByUserId: null,
      })
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ConflictError(
          'A pending invitation already exists for this email address',
          'INVITATION_ALREADY_PENDING',
        )
      }
      throw err
    }

    const [invitation] = await this.hydrateInvitations([created])
    return {
      invitation,
      inviteUrl: buildInviteUrl(params.frontendOrigin, rawToken),
    }
  }

  async listWorkspaceInvitations(
    workspaceId: string,
    requestingUserId: string,
  ): Promise<InvitationDTO[]> {
    await this.workspaceService.verifyOwner(workspaceId, requestingUserId)

    const docs = await WorkspaceInvitationModel.find({ workspaceId })
      .sort({ createdAt: -1 })
      .limit(100)
    return this.hydrateInvitations(docs)
  }

  async revokeWorkspaceInvitation(
    workspaceId: string,
    invitationId: string,
    requestingUserId: string,
  ): Promise<void> {
    await this.workspaceService.verifyOwner(workspaceId, requestingUserId)

    if (!Types.ObjectId.isValid(invitationId)) {
      throw new ValidationError('Invalid invitation identifier')
    }

    const existing = await WorkspaceInvitationModel.findOne({
      _id: invitationId,
      workspaceId,
    })
    if (!existing) {
      throw new NotFoundError('Invitation not found', 'INVITATION_NOT_FOUND')
    }
    if (existing.status !== 'pending') {
      throw new ConflictError(
        `Cannot revoke an invitation that is already ${existing.status}`,
        'INVITATION_NOT_PENDING',
      )
    }

    await WorkspaceInvitationModel.deleteOne({
      _id: existing._id,
      workspaceId,
      status: 'pending',
    })
  }

  async listPendingInvitationsForUser(userEmail: string): Promise<InvitationDTO[]> {
    const normalized = normalizeEmail(userEmail)
    const now = new Date()
    const docs = await WorkspaceInvitationModel.find({
      invitedEmail: normalized,
      status: 'pending',
      expiresAt: { $gt: now },
    }).sort({ createdAt: -1 })

    return this.hydrateInvitations(docs)
  }

  private assertInviteeMatches(invitation: WorkspaceInvitationDocument, user: AuthenticatedUserContext): void {
    if (normalizeEmail(user.email) !== normalizeEmail(invitation.invitedEmail)) {
      throw new ForbiddenError(
        'This invitation is addressed to a different email address. Sign in with the invited email to respond.',
        'INVITATION_EMAIL_MISMATCH',
      )
    }
  }

  async getInvitationByTokenForUser(
    rawToken: string,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO }> {
    const trimmed = rawToken.trim()
    if (!trimmed) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    const doc = await WorkspaceInvitationModel.findOne({ tokenHash: hashOpaqueToken(trimmed) })
    if (!doc) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    this.assertInviteeMatches(doc, user)
    const [invitation] = await this.hydrateInvitations([doc])
    return { invitation }
  }

  async acceptInvitationById(
    invitationId: string,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; workspace: WorkspaceDTO; alreadyAccepted: boolean }> {
    if (!Types.ObjectId.isValid(invitationId)) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    const doc = await WorkspaceInvitationModel.findById(invitationId)
    if (!doc) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    return this.acceptInvitationDoc(doc, user)
  }

  async acceptInvitationByToken(
    rawToken: string,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; workspace: WorkspaceDTO; alreadyAccepted: boolean }> {
    const trimmed = rawToken.trim()
    if (!trimmed) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    const doc = await WorkspaceInvitationModel.findOne({ tokenHash: hashOpaqueToken(trimmed) })
    if (!doc) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    return this.acceptInvitationDoc(doc, user)
  }

  async declineInvitationById(
    invitationId: string,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; alreadyDeclined: boolean }> {
    if (!Types.ObjectId.isValid(invitationId)) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    const doc = await WorkspaceInvitationModel.findById(invitationId)
    if (!doc) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    return this.declineInvitationDoc(doc, user)
  }

  async declineInvitationByToken(
    rawToken: string,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; alreadyDeclined: boolean }> {
    const trimmed = rawToken.trim()
    if (!trimmed) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    const doc = await WorkspaceInvitationModel.findOne({ tokenHash: hashOpaqueToken(trimmed) })
    if (!doc) {
      throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
    }

    return this.declineInvitationDoc(doc, user)
  }

  private async ensureMembershipForAcceptedInvitation(
    invitation: WorkspaceInvitationDocument,
    user: AuthenticatedUserContext,
  ): Promise<WorkspaceDTO> {
    const workspace = await WorkspaceModel.findById(invitation.workspaceId)
    if (!workspace) {
      throw new NotFoundError(
        'The workspace for this invitation no longer exists',
        'WORKSPACE_NOT_FOUND',
      )
    }

    const userObjId = new Types.ObjectId(user.id)
    let membership = await WorkspaceMembershipModel.findOne({
      workspaceId: workspace._id,
      userId: userObjId,
    })

    if (!membership) {
      try {
        membership = await WorkspaceMembershipModel.create({
          workspaceId: workspace._id,
          userId: userObjId,
          role: invitation.role,
          isPersonal: false,
          joinedAt: new Date(),
        })
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err
        membership = await WorkspaceMembershipModel.findOne({
          workspaceId: workspace._id,
          userId: userObjId,
        })
        if (!membership) throw err
      }
    }

    const memberCount = await WorkspaceMembershipModel.countDocuments({
      workspaceId: workspace._id,
    })
    return formatWorkspaceDto(workspace, membership, memberCount)
  }

  private async acceptInvitationDoc(
    doc: WorkspaceInvitationDocument,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; workspace: WorkspaceDTO; alreadyAccepted: boolean }> {
    this.assertInviteeMatches(doc, user)

    if (doc.status === 'accepted') {
      const workspace = await this.ensureMembershipForAcceptedInvitation(doc, user)
      const [invitation] = await this.hydrateInvitations([doc])
      return { invitation, workspace, alreadyAccepted: true }
    }

    if (doc.status === 'declined') {
      throw new ConflictError(
        'This invitation was already declined',
        'INVITATION_ALREADY_DECLINED',
      )
    }

    const now = new Date()
    if (doc.expiresAt.getTime() <= now.getTime()) {
      throw new GoneError('This invitation has expired', 'INVITATION_EXPIRED')
    }

    const updated = await WorkspaceInvitationModel.findOneAndUpdate(
      { _id: doc._id, status: 'pending', expiresAt: { $gt: now } },
      {
        $set: {
          status: 'accepted',
          respondedAt: now,
          acceptedByUserId: new Types.ObjectId(user.id),
        },
      },
      { new: true },
    )

    if (!updated) {
      const latest = await WorkspaceInvitationModel.findById(doc._id)
      if (!latest) {
        throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
      }
      return this.acceptInvitationDoc(latest, user)
    }

    const workspace = await this.ensureMembershipForAcceptedInvitation(updated, user)
    const [invitation] = await this.hydrateInvitations([updated])
    return { invitation, workspace, alreadyAccepted: false }
  }

  private async declineInvitationDoc(
    doc: WorkspaceInvitationDocument,
    user: AuthenticatedUserContext,
  ): Promise<{ invitation: InvitationDTO; alreadyDeclined: boolean }> {
    this.assertInviteeMatches(doc, user)

    if (doc.status === 'declined') {
      const [invitation] = await this.hydrateInvitations([doc])
      return { invitation, alreadyDeclined: true }
    }

    if (doc.status === 'accepted') {
      throw new ConflictError(
        'This invitation was already accepted',
        'INVITATION_ALREADY_ACCEPTED',
      )
    }

    const now = new Date()
    if (doc.expiresAt.getTime() <= now.getTime()) {
      throw new GoneError('This invitation has expired', 'INVITATION_EXPIRED')
    }

    const updated = await WorkspaceInvitationModel.findOneAndUpdate(
      { _id: doc._id, status: 'pending', expiresAt: { $gt: now } },
      {
        $set: {
          status: 'declined',
          respondedAt: now,
        },
      },
      { new: true },
    )

    if (!updated) {
      const latest = await WorkspaceInvitationModel.findById(doc._id)
      if (!latest) {
        throw new NotFoundError('Invitation not found or invalid', 'INVITATION_NOT_FOUND')
      }
      return this.declineInvitationDoc(latest, user)
    }

    const [invitation] = await this.hydrateInvitations([updated])
    return { invitation, alreadyDeclined: false }
  }
}
