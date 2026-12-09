import { Types } from 'mongoose'
import { AuthCredentialDocument, AuthCredentialModel } from '../models/AuthCredential'
import { CheckResultModel } from '../models/CheckResult'
import { EndpointModel } from '../models/Endpoint'
import { IncidentModel } from '../models/Incident'
import { serializeEndpoint } from './endpointSerializer'

export type OverviewRange = '24h' | '7d' | '30d'

function getRangeConfig(range: OverviewRange): {
  since: Date
  bucketCount: number
  bucketMs: number
  formatLabel: (date: Date) => string
} {
  const now = new Date()
  if (range === '24h') {
    const bucketCount = 12
    const totalMs = 24 * 60 * 60 * 1000
    return {
      since: new Date(now.getTime() - totalMs),
      bucketCount,
      bucketMs: totalMs / bucketCount,
      formatLabel: (d) =>
        d.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true, timeZone: 'UTC' }),
    }
  }

  if (range === '7d') {
    const bucketCount = 14
    const totalMs = 7 * 24 * 60 * 60 * 1000
    return {
      since: new Date(now.getTime() - totalMs),
      bucketCount,
      bucketMs: totalMs / bucketCount,
      formatLabel: (d) =>
        d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
    }
  }

  const bucketCount = 15
  const totalMs = 30 * 24 * 60 * 60 * 1000
  return {
    since: new Date(now.getTime() - totalMs),
    bucketCount,
    bucketMs: totalMs / bucketCount,
    formatLabel: (d) =>
      d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  }
}

function percentile95(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)
  return Math.round(sorted[index])
}

export async function getOverviewData(
  workspaceId: string,
  range: OverviewRange,
  encryptionKey: Buffer,
) {
  const workspaceObjId = new Types.ObjectId(workspaceId)
  const config = getRangeConfig(range)
  const startOfUtcDay = new Date()
  startOfUtcDay.setUTCHours(0, 0, 0, 0)

  const [endpoints, checksInRange, checksTodayCount, recentIncidents, openIncidentsCount] =
    await Promise.all([
      EndpointModel.find({ workspaceId: workspaceObjId }).sort({
        'latestCheck.checkedAt': -1,
        updatedAt: -1,
      }),
      CheckResultModel.find(
        { workspaceId: workspaceObjId, checkedAt: { $gte: config.since } },
        { checkedAt: 1, responseTimeMs: 1, statusCode: 1, outcome: 1, endpointId: 1 },
      )
        .sort({ checkedAt: 1 })
        .lean(),
      CheckResultModel.countDocuments({
        workspaceId: workspaceObjId,
        checkedAt: { $gte: startOfUtcDay },
      }),
      IncidentModel.find({ workspaceId: workspaceObjId }).sort({ openedAt: -1 }).limit(6).lean(),
      IncidentModel.countDocuments({ workspaceId: workspaceObjId, status: 'open' }),
    ])

  const counts = {
    total: endpoints.length,
    enabled: 0,
    paused: 0,
    operational: 0,
    degraded: 0,
    failed: 0,
    pending: 0,
  }

  for (const endpoint of endpoints) {
    if (endpoint.enabled) {
      counts.enabled += 1
    } else {
      counts.paused += 1
    }
    const status = endpoint.latestCheck?.status ?? 'pending'
    if (status === 'operational') counts.operational += 1
    else if (status === 'degraded') counts.degraded += 1
    else if (status === 'failed') counts.failed += 1
    else counts.pending += 1
  }

  const responseTimes = checksInRange
    .map((c) => c.responseTimeMs)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))

  const averageResponseTimeMs =
    responseTimes.length > 0
      ? Math.round(responseTimes.reduce((sum, v) => sum + v, 0) / responseTimes.length)
      : null

  const p95ResponseTimeMs = percentile95(responseTimes)
  const failedChecksCount = checksInRange.filter((c) => c.outcome === 'failed').length
  const successRatePercent =
    checksInRange.length > 0
      ? Number((((checksInRange.length - failedChecksCount) / checksInRange.length) * 100).toFixed(2))
      : null

  // Build time-series buckets from real checks
  const sinceMs = config.since.getTime()
  const buckets = Array.from({ length: config.bucketCount }, (_, idx) => {
    const bucketStart = new Date(sinceMs + idx * config.bucketMs)
    return {
      timestamp: bucketStart.toISOString(),
      label: config.formatLabel(bucketStart),
      values: [] as number[],
      checkCount: 0,
      failedCount: 0,
    }
  })

  for (const check of checksInRange) {
    const offset = check.checkedAt.getTime() - sinceMs
    const rawIndex = Math.floor(offset / config.bucketMs)
    const index = Math.max(0, Math.min(config.bucketCount - 1, rawIndex))
    const bucket = buckets[index]
    bucket.checkCount += 1
    if (check.outcome === 'failed') {
      bucket.failedCount += 1
    }
    if (typeof check.responseTimeMs === 'number' && Number.isFinite(check.responseTimeMs)) {
      bucket.values.push(check.responseTimeMs)
    }
  }

  const responseTimeSeries = buckets.map((bucket) => ({
    timestamp: bucket.timestamp,
    label: bucket.label,
    avgResponseTimeMs:
      bucket.values.length > 0
        ? Math.round(bucket.values.reduce((sum, v) => sum + v, 0) / bucket.values.length)
        : null,
    p95ResponseTimeMs: percentile95(bucket.values),
    checkCount: bucket.checkCount,
    failedCount: bucket.failedCount,
  }))

  const statusDistribution = {
    '2xx': 0,
    '3xx': 0,
    '4xx': 0,
    '5xx': 0,
    networkError: 0,
  }

  for (const check of checksInRange) {
    const code = check.statusCode
    if (code === null || code === undefined) statusDistribution.networkError += 1
    else if (code >= 200 && code < 300) statusDistribution['2xx'] += 1
    else if (code >= 300 && code < 400) statusDistribution['3xx'] += 1
    else if (code >= 400 && code < 500) statusDistribution['4xx'] += 1
    else if (code >= 500) statusDistribution['5xx'] += 1
  }

  const recentEndpointDocs = endpoints.slice(0, 5)
  const credentialIds = recentEndpointDocs
    .map((doc) => doc.auth?.credentialId)
    .filter((id): id is NonNullable<typeof id> => Boolean(id))
  const credentialDocs =
    credentialIds.length > 0
      ? await AuthCredentialModel.find({
          workspaceId: workspaceObjId,
          _id: { $in: credentialIds },
        })
      : []
  const credentialsById = new Map<string, AuthCredentialDocument>(
    credentialDocs.map((cred) => [String(cred._id), cred]),
  )

  return {
    range,
    counts,
    checks: {
      totalInRange: checksInRange.length,
      failedInRange: failedChecksCount,
      checksToday: checksTodayCount,
      averageResponseTimeMs,
      p95ResponseTimeMs,
      successRatePercent,
    },
    openIncidentsCount,
    responseTimeSeries,
    statusDistribution,
    recentEndpoints: recentEndpointDocs.map((doc) =>
      serializeEndpoint(doc, encryptionKey, credentialsById),
    ),
    recentIncidents: recentIncidents.map((inc) => ({
      id: String(inc._id),
      endpointId: String(inc.endpointId),
      endpointName: inc.endpointName,
      endpointUrl: inc.endpointUrl,
      status: inc.status,
      category: inc.category ?? 'availability',
      openedAt: inc.openedAt.toISOString(),
      resolvedAt: inc.resolvedAt ? inc.resolvedAt.toISOString() : null,
      durationMs: inc.durationMs,
      failedChecksCount: inc.failedChecksCount,
      lastFailureReason: inc.lastFailureReason,
    })),
  }
}
