import mongoose, { Document, Schema, Types } from 'mongoose'
import {
  CredentialAuthStatus,
  REFRESH_PROTOCOLS,
  RefreshProtocol,
  TokenResponseMapping,
} from '../types/monitoring'

export type RefreshErrorType = 'transient' | 'permanent'

export interface AuthCredentialDocument extends Document {
  workspaceId: Types.ObjectId
  refreshProtocol: RefreshProtocol
  responseMapping?: TokenResponseMapping | null
  tokenUrl: string
  clientId: string
  encryptedClientSecret: string | null
  encryptedRefreshToken: string
  encryptedAccessToken: string | null
  tokenType?: string | null
  accessTokenExpiresAt: Date | null
  accessTokenTtlMs: number | null
  refreshTokenExpiresAt: Date | null
  status: CredentialAuthStatus
  lastRefreshedAt: Date | null
  lastError: string | null
  lastErrorType: RefreshErrorType | null
  tokenVersion: number
  createdAt: Date
  updatedAt: Date
}

const tokenResponseMappingSchema = new Schema<TokenResponseMapping>(
  {
    accessTokenPath: { type: String, required: true, trim: true, maxlength: 200 },
    refreshTokenPath: { type: String, default: null, trim: true, maxlength: 200 },
    expiresInPath: { type: String, default: null, trim: true, maxlength: 200 },
    tokenTypePath: { type: String, default: null, trim: true, maxlength: 200 },
  },
  { _id: false },
)

const authCredentialSchema = new Schema<AuthCredentialDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    refreshProtocol: {
      type: String,
      enum: REFRESH_PROTOCOLS,
      required: true,
      default: 'oauth2_form',
    },
    responseMapping: {
      type: tokenResponseMappingSchema,
      default: null,
    },
    tokenUrl: { type: String, required: true, trim: true, maxlength: 2048 },
    clientId: { type: String, default: '', trim: true, maxlength: 512 },
    encryptedClientSecret: { type: String, default: null },
    encryptedRefreshToken: { type: String, required: true },
    encryptedAccessToken: { type: String, default: null },
    tokenType: { type: String, default: null, trim: true, maxlength: 32 },
    accessTokenExpiresAt: { type: Date, default: null },
    accessTokenTtlMs: { type: Number, default: null, min: 0 },
    refreshTokenExpiresAt: { type: Date, default: null },
    status: {
      type: String,
      enum: ['ready', 'refreshing', 'reauthorization_required'],
      required: true,
      default: 'ready',
    },
    lastRefreshedAt: { type: Date, default: null },
    lastError: { type: String, default: null, maxlength: 500 },
    lastErrorType: {
      type: String,
      enum: ['transient', 'permanent'],
      default: null,
    },
    tokenVersion: { type: Number, required: true, default: 0, min: 0 },
  },
  {
    timestamps: true,
  },
)

authCredentialSchema.index({ workspaceId: 1, status: 1, updatedAt: -1 })
authCredentialSchema.index({ status: 1, updatedAt: -1 })

export const AuthCredentialModel = mongoose.model<AuthCredentialDocument>(
  'AuthCredential',
  authCredentialSchema,
)
