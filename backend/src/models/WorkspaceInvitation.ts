import mongoose, { Document, Schema, Types } from 'mongoose'

export type InvitationStatus = 'pending' | 'accepted' | 'declined'

export interface WorkspaceInvitationDocument extends Document {
  workspaceId: Types.ObjectId
  invitedEmail: string
  invitedByUserId: Types.ObjectId
  role: 'member'
  status: InvitationStatus
  tokenHash: string
  expiresAt: Date
  respondedAt: Date | null
  acceptedByUserId: Types.ObjectId | null
  createdAt: Date
  updatedAt: Date
}

const workspaceInvitationSchema = new Schema<WorkspaceInvitationDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    invitedEmail: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      maxlength: 320,
    },
    invitedByUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: {
      type: String,
      enum: ['member'],
      required: true,
      default: 'member',
    },
    status: {
      type: String,
      enum: ['pending', 'accepted', 'declined'],
      required: true,
      default: 'pending',
    },
    tokenHash: {
      type: String,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    respondedAt: {
      type: Date,
      default: null,
    },
    acceptedByUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
  },
  {
    timestamps: true,
  },
)

// Prevent duplicate pending invitations for the same email in the same workspace.
workspaceInvitationSchema.index(
  { workspaceId: 1, invitedEmail: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'pending' },
  },
)
workspaceInvitationSchema.index({ tokenHash: 1 }, { unique: true })
workspaceInvitationSchema.index({ invitedEmail: 1, status: 1, expiresAt: 1 })
workspaceInvitationSchema.index({ workspaceId: 1, createdAt: -1 })

export const WorkspaceInvitationModel = mongoose.model<WorkspaceInvitationDocument>(
  'WorkspaceInvitation',
  workspaceInvitationSchema,
)
