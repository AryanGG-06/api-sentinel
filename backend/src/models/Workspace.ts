import mongoose, { Document, Schema, Types } from 'mongoose'

export type WorkspaceType = 'personal' | 'shared'

export interface WorkspaceDocument extends Document {
  name: string
  type: WorkspaceType
  ownerUserId: Types.ObjectId
  aiAnalysisEnabled?: boolean
  createdAt: Date
  updatedAt: Date
}

const workspaceSchema = new Schema<WorkspaceDocument>(
  {
    name: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    type: {
      type: String,
      enum: ['personal', 'shared'],
      required: true,
      default: 'personal',
    },
    ownerUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    aiAnalysisEnabled: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  },
)

// Enforce at most one personal workspace per user even under concurrent account-creation requests.
workspaceSchema.index(
  { ownerUserId: 1 },
  {
    unique: true,
    partialFilterExpression: { type: 'personal' },
  },
)
workspaceSchema.index({ ownerUserId: 1, type: 1 })

export const WorkspaceModel = mongoose.model<WorkspaceDocument>('Workspace', workspaceSchema)
