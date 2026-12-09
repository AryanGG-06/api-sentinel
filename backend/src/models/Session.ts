import mongoose, { Document, Schema, Types } from 'mongoose'

export interface SessionDocument extends Document {
  userId: Types.ObjectId
  tokenHash: string
  activeWorkspaceId: Types.ObjectId | null
  expiresAt: Date
  lastSeenAt: Date
  createdAt: Date
  updatedAt: Date
}

const sessionSchema = new Schema<SessionDocument>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    tokenHash: { type: String, required: true },
    activeWorkspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', default: null },
    expiresAt: { type: Date, required: true },
    lastSeenAt: { type: Date, required: true, default: Date.now },
  },
  {
    timestamps: true,
  },
)

sessionSchema.index({ tokenHash: 1 }, { unique: true })
sessionSchema.index({ userId: 1 })
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 })

export const SessionModel = mongoose.model<SessionDocument>('Session', sessionSchema)
