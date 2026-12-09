import crypto from 'node:crypto'

const AES_ALGORITHM = 'aes-256-gcm'
const IV_LENGTH = 12
const VERSION_PREFIX = 'v1'

const SENSITIVE_HEADER_PATTERNS = [
  /^authorization$/i,
  /^proxy-authorization$/i,
  /^cookie$/i,
  /^set-cookie$/i,
  /^x-api-key$/i,
  /^api-key$/i,
  /^x-auth-token$/i,
  /secret/i,
  /token/i,
  /password/i,
  /credential/i,
  /signature/i,
]

export function isSensitiveHeaderName(headerName: string): boolean {
  const normalized = headerName.trim()
  return SENSITIVE_HEADER_PATTERNS.some((pattern) => pattern.test(normalized))
}

export function parseEncryptionKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim()
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex')
  }

  const base64Buf = Buffer.from(trimmed, 'base64')
  if (base64Buf.length === 32 && base64Buf.toString('base64') === trimmed) {
    return base64Buf
  }

  throw new Error(
    'HEADER_ENCRYPTION_KEY must be a 32-byte key encoded as 64 hex characters or 44-char base64',
  )
}

export function encryptSecret(plaintext: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes')
  }
  const iv = crypto.randomBytes(IV_LENGTH)
  const cipher = crypto.createCipheriv(AES_ALGORITHM, key, iv)
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()
  return `${VERSION_PREFIX}:${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`
}

export function decryptSecret(payload: string, key: Buffer): string {
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes')
  }
  const parts = payload.split(':')
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
    throw new Error('Invalid encrypted secret payload format')
  }

  const [, ivHex, tagHex, cipherHex] = parts
  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(tagHex, 'hex')
  const ciphertext = Buffer.from(cipherHex, 'hex')

  const decipher = crypto.createDecipheriv(AES_ALGORITHM, key, iv)
  decipher.setAuthTag(authTag)
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
  return decrypted.toString('utf8')
}
