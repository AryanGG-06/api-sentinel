import mongoose, { Document, Schema, Types } from 'mongoose'

export type WorkspaceRole = 'owner' | 'member'

export interface WorkspaceMembershipDocument extends Document {
  workspaceId: Types.ObjectId
  userId: Types.ObjectId
  role: WorkspaceRole
  isPersonal: boolean
  joinedAt: Date
  createdAt: Date
  updatedAt: Date
}

const workspaceMembershipSchema = new Schema<WorkspaceMembershipDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: {
      type: String,
      enum: ['owner', 'member'],
      required: true,
      default: 'member',
    },
    isPersonal: {
      type: Boolean,
      required: true,
      default: false,
    },
    joinedAt: {
      type: Date,
      required: true,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  },
)

workspaceMembershipSchema.index({ workspaceId: 1, userId: 1 }, { unique: true })
workspaceMembershipSchema.index(
  { userId: 1 },
  {
    unique: true,
    partialFilterExpression: { isPersonal: true },
  },
)
workspaceMembershipSchema.index({ userId: 1, joinedAt: 1 })

export const WorkspaceMembershipModel = mongoose.model<WorkspaceMembershipDocument>(
  'WorkspaceMembership',
  workspaceMembershipSchema,
)
