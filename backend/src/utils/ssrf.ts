import dns from 'node:dns'
import net, { LookupFunction } from 'node:net'
import { SsrfError } from './errors'

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

export function createPinnedLookup(resolvedAddresses: ResolvedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const requestedFamily = typeof options === 'object' && options ? options.family : 0
    const candidates =
      requestedFamily === 4 || requestedFamily === 6
        ? resolvedAddresses.filter((addr) => addr.family === requestedFamily)
        : resolvedAddresses

    const selected = candidates[0] ?? resolvedAddresses[0]
    if (!selected) {
      callback(new Error('No validated IP address available'), '', 4)
      return
    }

    if (typeof options === 'object' && options && 'all' in options && options.all) {
      const list = (candidates.length > 0 ? candidates : resolvedAddresses).map((addr) => ({
        address: addr.address,
        family: addr.family,
      }))
      ;(callback as (err: NodeJS.ErrnoException | null, addresses: { address: string; family: number }[]) => void)(
        null,
        list,
      )
      return
    }

    callback(null, selected.address, selected.family)
  }
}

export type DnsLookupFn = (hostname: string) => Promise<ResolvedAddress[]>

export async function defaultDnsLookup(hostname: string): Promise<ResolvedAddress[]> {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true })
  return results.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 ? 6 : 4,
  }))
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
])

const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain']

export function isPublicIpv4(ip: string): boolean {
  const parts = ip.split('.')
  if (parts.length !== 4) return false

  const octets = parts.map((p) => Number(p))
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false

  const [a, b, c] = octets

  if (a === 0) return false // 0.0.0.0/8
  if (a === 10) return false // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return false // 100.64.0.0/10 (CGNAT)
  if (a === 127) return false // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return false // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return false // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return false // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return false // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 88 && c === 99) return false // 192.88.99.0/24 (6to4)
  if (a === 192 && b === 168) return false // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return false // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return false // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return false // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return false // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast

  return true
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const withoutZone = rawIp.split('%')[0].toLowerCase()
  let input = withoutZone

  // Convert embedded IPv4 tail (e.g., ::ffff:127.0.0.1) into two 16-bit hex groups
  const lastColon = input.lastIndexOf(':')
  if (lastColon !== -1 && input.slice(lastColon + 1).includes('.')) {
    const ipv4Part = input.slice(lastColon + 1)
    const octets = ipv4Part.split('.').map((p) => Number(p))
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return null
    }
    const g1 = ((octets[0] << 8) | octets[1]).toString(16)
    const g2 = ((octets[2] << 8) | octets[3]).toString(16)
    input = `${input.slice(0, lastColon)}:${g1}:${g2}`
  }

  const doubleColonParts = input.split('::')
  if (doubleColonParts.length > 2) return null

  const left = doubleColonParts[0] ? doubleColonParts[0].split(':').filter(Boolean) : []
  const right =
    doubleColonParts.length === 2 && doubleColonParts[1]
      ? doubleColonParts[1].split(':').filter(Boolean)
      : []

  if (doubleColonParts.length === 1 && left.length !== 8) return null
  if (doubleColonParts.length === 2 && left.length + right.length >= 8) return null

  const missingZeros = doubleColonParts.length === 2 ? 8 - (left.length + right.length) : 0
  const allGroups = [...left, ...Array(missingZeros).fill('0'), ...right]
  if (allGroups.length !== 8) return null

  const parsed = allGroups.map((group) => {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return -1
    return parseInt(group, 16)
  })

  return parsed.some((n) => n < 0 || n > 0xffff) ? null : parsed
}

function groupsToIpv4(g6: number, g7: number): string {
  return `${(g6 >> 8) & 0xff}.${g6 & 0xff}.${(g7 >> 8) & 0xff}.${g7 & 0xff}`
}

export function isPublicIpv6(ip: string): boolean {
  const groups = parseIpv6Groups(ip)
  if (!groups) return false

  const isAllZeroPrefix =
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0

  // ::/128 unspecified & ::1/128 loopback
  if (isAllZeroPrefix && groups[6] === 0 && (groups[7] === 0 || groups[7] === 1)) {
    return false
  }

  // ::/96 IPv4-compatible
  if (isAllZeroPrefix) {
    return isPublicIpv4(groupsToIpv4(groups[6], groups[7]))
  }

  // ::ffff:0:0/96 IPv4-mapped
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    return isPublicIpv4(groupsToIpv4(groups[6], groups[7]))
  }

  // 64:ff9b::/96 or 64:ff9b:1::/48 (NAT64)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
    return false
  }

  // 100::/64 discard-only
  if (groups[0] === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) {
    return false
  }

  // 2001::/32 Teredo & 2001:db8::/32 documentation
  if (groups[0] === 0x2001 && (groups[1] === 0 || groups[1] === 0x0db8)) {
    return false
  }

  // 2002::/16 6to4
  if (groups[0] === 0x2002) {
    return false
  }

  // fc00::/7 ULA
  if ((groups[0] & 0xfe00) === 0xfc00) {
    return false
  }

  // fe80::/10 link-local & fec0::/10 deprecated site-local
  if ((groups[0] & 0xffc0) === 0xfe80 || (groups[0] & 0xffc0) === 0xfec0) {
    return false
  }

  // ff00::/8 multicast
  if ((groups[0] & 0xff00) === 0xff00) {
    return false
  }

  return true
}

export function isPublicIp(ip: string): boolean {
  const family = net.isIP(ip)
  if (family === 4) return isPublicIpv4(ip)
  if (family === 6) return isPublicIpv6(ip)
  return false
}

export function validateStaticUrl(rawUrl: string): URL {
  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new SsrfError('Invalid URL format')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SsrfError('Only http:// and https:// URLs are allowed')
  }

  if (parsed.username || parsed.password) {
    throw new SsrfError('URLs containing embedded credentials are not allowed')
  }

  const normalizedHost = parsed.hostname.replace(/\.+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  if (!normalizedHost) {
    throw new SsrfError('URL hostname is required')
  }

  if (
    BLOCKED_HOSTNAMES.has(normalizedHost) ||
    BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
  ) {
    throw new SsrfError('Localhost and internal hostnames are not allowed')
  }

  const ipFamily = net.isIP(normalizedHost)
  if (ipFamily !== 0 && !isPublicIp(normalizedHost)) {
    throw new SsrfError('Private, loopback, link-local, or reserved IP addresses are not allowed')
  }

  return parsed
}

export async function validateAndResolveTargetUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
): Promise<{ url: URL; resolvedAddresses: ResolvedAddress[] }> {
  const url = validateStaticUrl(rawUrl)
  const normalizedHost = url.hostname.replace(/\.+$/, '').replace(/^\[|\]$/g, '').toLowerCase()
  const ipFamily = net.isIP(normalizedHost)

  if (ipFamily === 4 || ipFamily === 6) {
    return {
      url,
      resolvedAddresses: [{ address: normalizedHost, family: ipFamily }],
    }
  }

  let resolved: ResolvedAddress[]
  try {
    resolved = await dnsLookup(normalizedHost)
  } catch {
    throw new SsrfError(`Could not resolve hostname: ${normalizedHost}`)
  }

  if (resolved.length === 0) {
    throw new SsrfError(`No DNS records found for hostname: ${normalizedHost}`)
  }

  for (const record of resolved) {
    if (!isPublicIp(record.address)) {
      throw new SsrfError('Target hostname resolved to a private or reserved IP address')
    }
  }

  return { url, resolvedAddresses: resolved }
}
