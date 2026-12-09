import mongoose, { Document, Schema, Types } from 'mongoose'
import { CheckErrorCategory, CheckOutcome } from '../types/monitoring'

export interface CheckResultDocument extends Document {
  workspaceId: Types.ObjectId
  endpointId: Types.ObjectId
  checkedAt: Date
  statusCode: number | null
  responseTimeMs: number | null
  outcome: CheckOutcome
  error: string | null
  errorCategory: CheckErrorCategory | null
  sanitizedResponseBodyExcerpt?: string | null
}

const checkResultSchema = new Schema<CheckResultDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    endpointId: { type: Schema.Types.ObjectId, ref: 'Endpoint', required: true },
    checkedAt: { type: Date, required: true, default: Date.now },
    statusCode: { type: Number, default: null },
    responseTimeMs: { type: Number, default: null },
    outcome: {
      type: String,
      enum: ['operational', 'degraded', 'failed'],
      required: true,
    },
    error: { type: String, default: null, maxlength: 500 },
    errorCategory: {
      type: String,
      enum: ['availability', 'auth', 'config'],
      default: null,
    },
    sanitizedResponseBodyExcerpt: { type: String, default: null, maxlength: 2000 },
  },
  {
    versionKey: false,
  },
)

checkResultSchema.index({ workspaceId: 1, endpointId: 1, checkedAt: -1 })
checkResultSchema.index({ workspaceId: 1, checkedAt: -1 })
checkResultSchema.index({ endpointId: 1, checkedAt: -1 })
checkResultSchema.index({ checkedAt: -1 })

export const CheckResultModel = mongoose.model<CheckResultDocument>('CheckResult', checkResultSchema)
