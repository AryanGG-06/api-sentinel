import { Types } from 'mongoose'
import { AuthCredentialModel } from '../models/AuthCredential'
import { CheckResultModel } from '../models/CheckResult'
import { EndpointModel } from '../models/Endpoint'
import { IncidentModel } from '../models/Incident'
import { UserModel } from '../models/User'
import { WorkspaceDocument, WorkspaceModel } from '../models/Workspace'
import { WorkspaceMembershipModel } from '../models/WorkspaceMembership'
import { isDuplicateKeyError, normalizeEmail } from '../utils/tokens'
import { WorkspaceService } from './workspaceService'

const MISSING_WORKSPACE_FILTER = {
  $or: [{ workspaceId: { $exists: false } }, { workspaceId: null }],
}

export interface LegacyRecordCounts {
  endpoints: number
  credentials: number
  checkResults: number
  incidents: number
  total: number
}

export interface LegacyMigrationResult {
  dryRun: boolean
  migrated: boolean
  ownerEmail: string
  targetWorkspaceId: string | null
  targetWorkspaceName: string | null
  beforeCounts: LegacyRecordCounts
  updatedCounts: LegacyRecordCounts
}

export async function countLegacyUnscopedRecords(): Promise<LegacyRecordCounts> {
  const [endpoints, credentials, checkResults, incidents] = await Promise.all([
    EndpointModel.countDocuments(MISSING_WORKSPACE_FILTER),
    AuthCredentialModel.countDocuments(MISSING_WORKSPACE_FILTER),
    CheckResultModel.countDocuments(MISSING_WORKSPACE_FILTER),
    IncidentModel.countDocuments(MISSING_WORKSPACE_FILTER),
  ])
  return {
    endpoints,
    credentials,
    checkResults,
    incidents,
    total: endpoints + credentials + checkResults + incidents,
  }
}

export async function migrateLegacyRecordsToOwner(options: {
  ownerEmail: string
  workspaceName?: string
  usePersonalWorkspace?: boolean
  dryRun?: boolean
}): Promise<LegacyMigrationResult> {
  const normalizedEmail = normalizeEmail(options.ownerEmail)
  const user = await UserModel.findOne({ email: normalizedEmail })
  if (!user) {
    throw new Error(
      `No user account found for "${normalizedEmail}". Register this user first before assigning legacy records.`,
    )
  }

  const beforeCounts = await countLegacyUnscopedRecords()
  const dryRun = Boolean(options.dryRun)
  const requestedName = (options.workspaceName || 'Legacy Workspace').trim()

  if (beforeCounts.total === 0) {
    return {
      dryRun,
      migrated: false,
      ownerEmail: normalizedEmail,
      targetWorkspaceId: null,
      targetWorkspaceName: null,
      beforeCounts,
      updatedCounts: { endpoints: 0, credentials: 0, checkResults: 0, incidents: 0, total: 0 },
    }
  }

  if (dryRun) {
    return {
      dryRun: true,
      migrated: false,
      ownerEmail: normalizedEmail,
      targetWorkspaceId: null,
      targetWorkspaceName: options.usePersonalWorkspace ? 'Personal Workspace' : requestedName,
      beforeCounts,
      updatedCounts: { endpoints: 0, credentials: 0, checkResults: 0, incidents: 0, total: 0 },
    }
  }

  const workspaceService = new WorkspaceService()
  let targetWorkspace: WorkspaceDocument

  if (options.usePersonalWorkspace) {
    const personal = await workspaceService.ensurePersonalWorkspace(user._id as Types.ObjectId)
    targetWorkspace = personal.workspace
  } else {
    const existingShared = await WorkspaceModel.findOne({
      ownerUserId: user._id,
      type: 'shared',
      name: requestedName,
    })
    if (existingShared) {
      targetWorkspace = existingShared
    } else {
      targetWorkspace = await WorkspaceModel.create({
        name: requestedName,
        type: 'shared',
        ownerUserId: user._id,
      })
    }

    try {
      await WorkspaceMembershipModel.create({
        workspaceId: targetWorkspace._id,
        userId: user._id,
        role: 'owner',
        isPersonal: false,
        joinedAt: new Date(),
      })
    } catch (err) {
      if (!isDuplicateKeyError(err)) throw err
    }
  }

  const targetWorkspaceId = targetWorkspace._id as Types.ObjectId

  // 1. Backfill legacy endpoints first
  const endpointRes = await EndpointModel.updateMany(
    MISSING_WORKSPACE_FILTER,
    { $set: { workspaceId: targetWorkspaceId } },
  )

  // 2. Preserve endpoint->workspace alignment if any child record references an already-scoped endpoint
  const scopedEndpoints = await EndpointModel.find(
    { workspaceId: { $exists: true, $ne: null } },
    { _id: 1, workspaceId: 1, 'auth.credentialId': 1 },
  ).lean()

  let updatedCredentials = 0
  let updatedChecks = 0
  let updatedIncidents = 0

  for (const ep of scopedEndpoints) {
    const [checkRes, incRes] = await Promise.all([
      CheckResultModel.updateMany(
        { endpointId: ep._id, ...MISSING_WORKSPACE_FILTER },
        { $set: { workspaceId: ep.workspaceId } },
      ),
      IncidentModel.updateMany(
        { endpointId: ep._id, ...MISSING_WORKSPACE_FILTER },
        { $set: { workspaceId: ep.workspaceId } },
      ),
    ])
    updatedChecks += checkRes.modifiedCount
    updatedIncidents += incRes.modifiedCount

    if (ep.auth?.credentialId) {
      const credRes = await AuthCredentialModel.updateMany(
        { _id: ep.auth.credentialId, ...MISSING_WORKSPACE_FILTER },
        { $set: { workspaceId: ep.workspaceId } },
      )
      updatedCredentials += credRes.modifiedCount
    }
  }

  // 3. Assign any remaining orphaned legacy records to the target workspace
  const [remCreds, remChecks, remIncidents] = await Promise.all([
    AuthCredentialModel.updateMany(MISSING_WORKSPACE_FILTER, {
      $set: { workspaceId: targetWorkspaceId },
    }),
    CheckResultModel.updateMany(MISSING_WORKSPACE_FILTER, {
      $set: { workspaceId: targetWorkspaceId },
    }),
    IncidentModel.updateMany(MISSING_WORKSPACE_FILTER, {
      $set: { workspaceId: targetWorkspaceId },
    }),
  ])

  updatedCredentials += remCreds.modifiedCount
  updatedChecks += remChecks.modifiedCount
  updatedIncidents += remIncidents.modifiedCount

  const updatedEndpoints = endpointRes.modifiedCount

  return {
    dryRun: false,
    migrated: true,
    ownerEmail: normalizedEmail,
    targetWorkspaceId: String(targetWorkspaceId),
    targetWorkspaceName: targetWorkspace.name,
    beforeCounts,
    updatedCounts: {
      endpoints: updatedEndpoints,
      credentials: updatedCredentials,
      checkResults: updatedChecks,
      incidents: updatedIncidents,
      total: updatedEndpoints + updatedCredentials + updatedChecks + updatedIncidents,
    },
  }
}
