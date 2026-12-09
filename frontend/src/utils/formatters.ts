import { EndpointAuthItem, EndpointItem } from '../api/client'

export function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never'
  const time = new Date(iso).getTime()
  if (Number.isNaN(time)) return '—'
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000))
  if (diffSec < 5) return 'Just now'
  if (diffSec < 60) return `${diffSec} sec ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} min ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} hr ago`
  const diffDays = Math.floor(diffHr / 24)
  return `${diffDays}d ago`
}

export function formatDuration(ms: number | null): string {
  if (ms === null || ms === undefined) return 'Ongoing'
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSec / 3600)
  const mins = Math.floor((totalSec % 3600) / 60)
  const secs = totalSec % 60
  if (hours > 0) return `${hours}h ${mins}m`
  if (mins > 0) return `${mins}m ${secs}s`
  return `${secs}s`
}

export function getEndpointDisplayStatus(endpoint: Pick<EndpointItem, 'enabled' | 'latestCheck'>): {
  label: string
  cssKey: string
} {
  if (!endpoint.enabled) {
    return { label: 'Paused', cssKey: 'paused' }
  }
  switch (endpoint.latestCheck.status) {
    case 'operational':
      return { label: 'Operational', cssKey: 'operational' }
    case 'degraded':
      return { label: 'Degraded', cssKey: 'degraded' }
    case 'failed':
      if (endpoint.latestCheck.errorCategory === 'auth') {
        return { label: 'Auth Error', cssKey: 'auth-error' }
      }
      if (endpoint.latestCheck.errorCategory === 'config') {
        return { label: 'Config Error', cssKey: 'auth-error' }
      }
      return { label: 'Failed', cssKey: 'failed' }
    default:
      return { label: 'Pending', cssKey: 'pending' }
  }
}

export function getAuthStateDisplay(auth?: EndpointAuthItem): {
  label: string
  cssKey: 'ready' | 'refreshing' | 'reauth' | 'static'
} | null {
  if (!auth || auth.mode === 'none') return null
  if (auth.mode === 'static_bearer') {
    return { label: 'Static Bearer', cssKey: 'static' }
  }
  switch (auth.status) {
    case 'refreshing':
      return { label: 'Refreshing', cssKey: 'refreshing' }
    case 'reauthorization_required':
      return { label: 'Reauthorization required', cssKey: 'reauth' }
    default:
      return { label: 'Ready', cssKey: 'ready' }
  }
}

export function formatResponseTime(ms: number | null): string {
  if (ms === null || ms === undefined) return '—'
  return `${ms} ms`
}

export function formatTimestamp(iso: string | null): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString()
}
