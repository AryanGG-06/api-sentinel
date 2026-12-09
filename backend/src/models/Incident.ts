import mongoose, { Document, Schema, Types } from 'mongoose'
import { IncidentCategory } from '../types/monitoring'

export type IncidentStatus = 'open' | 'resolved'

export interface IncidentDocument extends Document {
  workspaceId: Types.ObjectId
  endpointId: Types.ObjectId
  endpointName: string
  endpointUrl: string
  status: IncidentStatus
  category: IncidentCategory
  openedAt: Date
  resolvedAt: Date | null
  durationMs: number | null
  failedChecksCount: number
  lastFailureReason: string
  triggerCheckId: Types.ObjectId | null
  recoveryCheckId: Types.ObjectId | null
  createdAt: Date
  updatedAt: Date
}

const incidentSchema = new Schema<IncidentDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    endpointId: { type: Schema.Types.ObjectId, ref: 'Endpoint', required: true },
    endpointName: { type: String, required: true, trim: true, maxlength: 120 },
    endpointUrl: { type: String, required: true, trim: true, maxlength: 2048 },
    status: {
      type: String,
      enum: ['open', 'resolved'],
      required: true,
      default: 'open',
    },
    category: {
      type: String,
      enum: ['availability', 'auth'],
      required: true,
      default: 'availability',
    },
    openedAt: { type: Date, required: true },
    resolvedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    failedChecksCount: { type: Number, required: true, default: 2, min: 1 },
    lastFailureReason: { type: String, required: true, maxlength: 500 },
    triggerCheckId: { type: Schema.Types.ObjectId, ref: 'CheckResult', default: null },
    recoveryCheckId: { type: Schema.Types.ObjectId, ref: 'CheckResult', default: null },
  },
  {
    timestamps: true,
  },
)

incidentSchema.index(
  { endpointId: 1, status: 1 },
  {
    unique: true,
    partialFilterExpression: { status: 'open' },
  },
)
incidentSchema.index({ workspaceId: 1, status: 1, openedAt: -1 })
incidentSchema.index({ workspaceId: 1, openedAt: -1 })
incidentSchema.index({ status: 1, openedAt: -1 })
incidentSchema.index({ openedAt: -1 })

export const IncidentModel = mongoose.model<IncidentDocument>('Incident', incidentSchema)
