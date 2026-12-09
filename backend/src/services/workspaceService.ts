import { Types } from 'mongoose'
import { SessionModel } from '../models/Session'
import { UserModel } from '../models/User'
import { WorkspaceDocument, WorkspaceModel, WorkspaceType } from '../models/Workspace'
import { WorkspaceInvitationModel } from '../models/WorkspaceInvitation'
import {
  WorkspaceMembershipDocument,
  WorkspaceMembershipModel,
  WorkspaceRole,
} from '../models/WorkspaceMembership'
import { ForbiddenError, NotFoundError, ValidationError } from '../utils/errors'
import { isDuplicateKeyError } from '../utils/tokens'

export interface WorkspaceDTO {
  id: string
  name: string
  type: WorkspaceType
  role: WorkspaceRole
  isPersonal: boolean
  aiAnalysisEnabled: boolean
  memberCount: number
  joinedAt: string
  createdAt: string
}

export interface WorkspaceMemberDTO {
  userId: string
  name: string
  email: string
  role: WorkspaceRole
  isPersonal: boolean
  joinedAt: string
}

export function formatWorkspaceDto(
  workspace: Pick<WorkspaceDocument, '_id' | 'name' | 'type' | 'aiAnalysisEnabled' | 'createdAt'>,
  membership: Pick<WorkspaceMembershipDocument, 'role' | 'isPersonal' | 'joinedAt'>,
  memberCount: number,
): WorkspaceDTO {
  return {
    id: String(workspace._id),
    name: workspace.name,
    type: workspace.type,
    role: membership.role,
    isPersonal: Boolean(membership.isPersonal || workspace.type === 'personal'),
    aiAnalysisEnabled: workspace.aiAnalysisEnabled !== false,
    memberCount,
    joinedAt: new Date(membership.joinedAt).toISOString(),
    createdAt: new Date(workspace.createdAt).toISOString(),
  }
}

export class WorkspaceService {
  /**
   * Ensures a user has exactly one personal workspace and owner membership.
   * Relies on MongoDB partial unique indexes so concurrent requests cannot create duplicates.
   */
  async ensurePersonalWorkspace(userId: string | Types.ObjectId): Promise<{
    workspace: WorkspaceDocument
    membership: WorkspaceMembershipDocument
  }> {
    const ownerObjId = new Types.ObjectId(String(userId))

    let workspace = await WorkspaceModel.findOne({ ownerUserId: ownerObjId, type: 'personal' })
    if (!workspace) {
      try {
        workspace = await WorkspaceModel.create({
          name: 'Personal Workspace',
          type: 'personal',
          ownerUserId: ownerObjId,
        })
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err
        workspace = await WorkspaceModel.findOne({ ownerUserId: ownerObjId, type: 'personal' })
        if (!workspace) throw err
      }
    }

    let membership = await WorkspaceMembershipModel.findOne({
      workspaceId: workspace._id,
      userId: ownerObjId,
    })
    if (!membership) {
      try {
        membership = await WorkspaceMembershipModel.create({
          workspaceId: workspace._id,
          userId: ownerObjId,
          role: 'owner',
          isPersonal: true,
          joinedAt: new Date(),
        })
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err
        membership = await WorkspaceMembershipModel.findOne({
          workspaceId: workspace._id,
          userId: ownerObjId,
        })
        if (!membership) throw err
      }
    }

    return { workspace, membership }
  }

  async listUserWorkspaces(userId: string): Promise<WorkspaceDTO[]> {
    const memberships = await WorkspaceMembershipModel.find({ userId })
      .sort({ isPersonal: -1, joinedAt: 1 })
      .lean()

    if (memberships.length === 0) {
      return []
    }

    const workspaceIds = memberships.map((m) => m.workspaceId)
    const [workspaces, counts] = await Promise.all([
      WorkspaceModel.find({ _id: { $in: workspaceIds } }).lean(),
      WorkspaceMembershipModel.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { workspaceId: { $in: workspaceIds } } },
        { $group: { _id: '$workspaceId', count: { $sum: 1 } } },
      ]),
    ])

    const workspaceById = new Map(workspaces.map((ws) => [String(ws._id), ws]))
    const countByWorkspaceId = new Map(counts.map((c) => [String(c._id), c.count]))

    const results: WorkspaceDTO[] = []
    for (const membership of memberships) {
      const ws = workspaceById.get(String(membership.workspaceId))
      if (!ws) continue
      results.push(
        formatWorkspaceDto(
          ws,
          membership,
          countByWorkspaceId.get(String(membership.workspaceId)) ?? 1,
        ),
      )
    }

    return results
  }

  async verifyMembership(
    workspaceId: string,
    userId: string,
  ): Promise<{ workspace: WorkspaceDocument; membership: WorkspaceMembershipDocument }> {
    if (!Types.ObjectId.isValid(workspaceId)) {
      throw new ValidationError('Invalid workspace identifier')
    }

    const [workspace, membership] = await Promise.all([
      WorkspaceModel.findById(workspaceId),
      WorkspaceMembershipModel.findOne({ workspaceId, userId }),
    ])

    if (!workspace || !membership) {
      throw new ForbiddenError(
        'You do not have access to this workspace',
        'WORKSPACE_ACCESS_DENIED',
      )
    }

    return { workspace, membership }
  }

  async verifyOwner(
    workspaceId: string,
    userId: string,
  ): Promise<{ workspace: WorkspaceDocument; membership: WorkspaceMembershipDocument }> {
    const { workspace, membership } = await this.verifyMembership(workspaceId, userId)
    if (membership.role !== 'owner') {
      throw new ForbiddenError(
        'Only workspace owners can manage this workspace',
        'WORKSPACE_OWNER_REQUIRED',
      )
    }
    return { workspace, membership }
  }

  async createSharedWorkspace(userId: string, name: string): Promise<WorkspaceDTO> {
    const ownerObjId = new Types.ObjectId(userId)
    const workspace = await WorkspaceModel.create({
      name: name.trim(),
      type: 'shared',
      ownerUserId: ownerObjId,
    })

    let membership: WorkspaceMembershipDocument
    try {
      membership = await WorkspaceMembershipModel.create({
        workspaceId: workspace._id,
        userId: ownerObjId,
        role: 'owner',
        isPersonal: false,
        joinedAt: new Date(),
      })
    } catch (err) {
      await WorkspaceModel.deleteOne({ _id: workspace._id }).catch(() => undefined)
      throw err
    }

    return formatWorkspaceDto(workspace, membership, 1)
  }

  async renameWorkspace(userId: string, workspaceId: string, name: string): Promise<WorkspaceDTO> {
    const { workspace, membership } = await this.verifyOwner(workspaceId, userId)
    workspace.name = name.trim()
    await workspace.save()
    const memberCount = await WorkspaceMembershipModel.countDocuments({ workspaceId: workspace._id })
    return formatWorkspaceDto(workspace, membership, memberCount)
  }

  async updateWorkspacePreferences(
    userId: string,
    workspaceId: string,
    preferences: { aiAnalysisEnabled: boolean },
  ): Promise<WorkspaceDTO> {
    const { workspace, membership } = await this.verifyOwner(workspaceId, userId)
    workspace.aiAnalysisEnabled = preferences.aiAnalysisEnabled
    await workspace.save()
    const memberCount = await WorkspaceMembershipModel.countDocuments({ workspaceId: workspace._id })
    return formatWorkspaceDto(workspace, membership, memberCount)
  }

  async setDefaultWorkspace(userId: string, workspaceId: string | null): Promise<string | null> {
    if (workspaceId !== null) {
      await this.verifyMembership(workspaceId, userId)
    }

    const user = await UserModel.findById(userId)
    if (!user) {
      throw new NotFoundError('User account not found')
    }

    user.defaultWorkspaceId = workspaceId ? new Types.ObjectId(workspaceId) : null
    await user.save()
    return user.defaultWorkspaceId ? String(user.defaultWorkspaceId) : null
  }

  async setSessionActiveWorkspace(
    sessionId: string,
    userId: string,
    workspaceId: string | null,
  ): Promise<WorkspaceDTO | null> {
    if (workspaceId === null) {
      await SessionModel.updateOne(
        { _id: sessionId, userId },
        { $set: { activeWorkspaceId: null } },
      )
      return null
    }

    const { workspace, membership } = await this.verifyMembership(workspaceId, userId)
    await SessionModel.updateOne(
      { _id: sessionId, userId },
      { $set: { activeWorkspaceId: workspace._id } },
    )

    const memberCount = await WorkspaceMembershipModel.countDocuments({ workspaceId: workspace._id })
    return formatWorkspaceDto(workspace, membership, memberCount)
  }

  async listWorkspaceMembers(
    workspaceId: string,
    requestingUserId: string,
  ): Promise<WorkspaceMemberDTO[]> {
    await this.verifyMembership(workspaceId, requestingUserId)

    const memberships = await WorkspaceMembershipModel.find({ workspaceId })
      .sort({ role: -1, joinedAt: 1 })
      .lean()

    const userIds = memberships.map((m) => m.userId)
    const users = await UserModel.find({ _id: { $in: userIds } }).lean()
    const usersById = new Map(users.map((u) => [String(u._id), u]))

    const members: WorkspaceMemberDTO[] = []
    for (const m of memberships) {
      const user = usersById.get(String(m.userId))
      if (!user) continue
      members.push({
        userId: String(user._id),
        name: user.name,
        email: user.email,
        role: m.role,
        isPersonal: Boolean(m.isPersonal),
        joinedAt: new Date(m.joinedAt).toISOString(),
      })
    }

    // Owners first, then earliest joined
    members.sort((a, b) => {
      if (a.role !== b.role) return a.role === 'owner' ? -1 : 1
      return a.joinedAt.localeCompare(b.joinedAt)
    })

    return members
  }

  async removeMember(
    workspaceId: string,
    requestingUserId: string,
    targetUserId: string,
  ): Promise<void> {
    await this.verifyOwner(workspaceId, requestingUserId)

    if (!Types.ObjectId.isValid(targetUserId)) {
      throw new ValidationError('Invalid user identifier')
    }

    const targetMembership = await WorkspaceMembershipModel.findOne({
      workspaceId,
      userId: targetUserId,
    })
    if (!targetMembership) {
      throw new NotFoundError('Workspace member not found', 'MEMBER_NOT_FOUND')
    }

    if (targetMembership.role === 'owner') {
      throw new ValidationError('Workspace owner cannot be removed')
    }

    const targetUser = await UserModel.findById(targetUserId).select('email').lean()
    const invitationMatches: Array<{ acceptedByUserId?: string; invitedEmail?: string }> = [
      { acceptedByUserId: targetUserId },
    ]
    if (targetUser) {
      invitationMatches.push({ invitedEmail: targetUser.email })
    }

    await Promise.all([
      WorkspaceMembershipModel.deleteOne({ _id: targetMembership._id }),
      UserModel.updateOne(
        { _id: targetUserId, defaultWorkspaceId: workspaceId },
        { $set: { defaultWorkspaceId: null } },
      ),
      SessionModel.updateMany(
        { userId: targetUserId, activeWorkspaceId: workspaceId },
        { $set: { activeWorkspaceId: null } },
      ),
      WorkspaceInvitationModel.deleteMany({
        workspaceId,
        $or: invitationMatches,
      }),
    ])
  }
}
