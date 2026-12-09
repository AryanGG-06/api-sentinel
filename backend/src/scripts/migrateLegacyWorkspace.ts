import { connectDatabase, disconnectDatabase } from '../config/database'
import { getEnv } from '../config/env'
import {
  countLegacyUnscopedRecords,
  migrateLegacyRecordsToOwner,
} from '../services/migrationService'
import { logger } from '../utils/logger'

function parseArgs(argv: string[]) {
  let ownerEmail = ''
  let workspaceName = 'Legacy Workspace'
  let usePersonalWorkspace = false
  let dryRun = false
  let statusOnly = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? ''
    if (arg.startsWith('--owner-email=')) {
      ownerEmail = arg.slice('--owner-email='.length)
    } else if (arg === '--owner-email' && argv[i + 1]) {
      ownerEmail = argv[i + 1] ?? ''
      i += 1
    } else if (arg.startsWith('--workspace-name=')) {
      workspaceName = arg.slice('--workspace-name='.length)
    } else if (arg === '--workspace-name' && argv[i + 1]) {
      workspaceName = argv[i + 1] ?? 'Legacy Workspace'
      i += 1
    } else if (arg === '--personal') {
      usePersonalWorkspace = true
    } else if (arg === '--dry-run') {
      dryRun = true
    } else if (arg === '--status') {
      statusOnly = true
    }
  }

  return { ownerEmail, workspaceName, usePersonalWorkspace, dryRun, statusOnly }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const env = getEnv()
  await connectDatabase(env.mongodbUri)

  try {
    if (args.statusOnly) {
      const counts = await countLegacyUnscopedRecords()
      logger.info('Legacy unscoped record counts', { ...counts })
      return
    }

    if (!args.ownerEmail.trim()) {
      throw new Error(
        'Missing --owner-email=<email>. Example: npm run migrate:legacy-workspace -- --owner-email=owner@example.com',
      )
    }

    const result = await migrateLegacyRecordsToOwner({
      ownerEmail: args.ownerEmail,
      workspaceName: args.workspaceName,
      usePersonalWorkspace: args.usePersonalWorkspace,
      dryRun: args.dryRun,
    })

    logger.info('Legacy workspace migration completed', {
      dryRun: result.dryRun,
      migrated: result.migrated,
      targetWorkspaceId: result.targetWorkspaceId,
      targetWorkspaceName: result.targetWorkspaceName,
      beforeCounts: result.beforeCounts,
      updatedCounts: result.updatedCounts,
    })
  } finally {
    await disconnectDatabase()
  }
}

main().catch((err) => {
  logger.error('Legacy workspace migration failed', { error: err })
  process.exit(1)
})
