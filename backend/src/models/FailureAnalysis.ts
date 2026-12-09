import mongoose, { Document, Schema, Types } from 'mongoose'
import { CheckErrorCategory, HttpMethod } from '../types/monitoring'
import { EvidenceSummaryDTO } from '../utils/diagnosticSanitizer'

export type AnalysisTargetType = 'incident' | 'endpoint'

export interface FailureAnalysisDocument extends Document {
  workspaceId: Types.ObjectId
  targetType: AnalysisTargetType
  targetId: Types.ObjectId
  endpointId: Types.ObjectId
  evidenceHash: string
  summary: string
  possibleExplanations: string[]
  suggestedDebuggingSteps: string[]
  hypothesisDisclaimer: string
  aiModel: string
  evidenceSummary: EvidenceSummaryDTO
  analyzedAt: Date
  createdAt: Date
  updatedAt: Date
}

const evidenceSummarySchema = new Schema<EvidenceSummaryDTO>(
  {
    endpointLabel: { type: String, required: true, maxlength: 350 },
    method: { type: String, required: true, maxlength: 16 },
    statusCode: { type: Number, default: null },
    responseTimeMs: { type: Number, default: null },
    errorCategory: {
      type: String,
      enum: ['availability', 'auth', 'config'],
      default: null,
    },
    sanitizedError: { type: String, default: null, maxlength: 500 },
    historySampleCount: { type: Number, required: true, min: 0 },
    patternSummary: { type: String, required: true, maxlength: 300 },
    responseBodyIncluded: { type: Boolean, required: true, default: false },
  },
  { _id: false },
)

const failureAnalysisSchema = new Schema<FailureAnalysisDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    targetType: {
      type: String,
      enum: ['incident', 'endpoint'],
      required: true,
    },
    targetId: { type: Schema.Types.ObjectId, required: true },
    endpointId: { type: Schema.Types.ObjectId, ref: 'Endpoint', required: true },
    evidenceHash: { type: String, required: true, maxlength: 128 },
    summary: { type: String, required: true, maxlength: 600 },
    possibleExplanations: { type: [String], required: true, default: [] },
    suggestedDebuggingSteps: { type: [String], required: true, default: [] },
    hypothesisDisclaimer: { type: String, required: true, maxlength: 400 },
    aiModel: { type: String, required: true, maxlength: 120 },
    evidenceSummary: { type: evidenceSummarySchema, required: true },
    analyzedAt: { type: Date, required: true, default: Date.now },
  },
  {
    timestamps: true,
  },
)

failureAnalysisSchema.index(
  { workspaceId: 1, targetType: 1, targetId: 1, evidenceHash: 1 },
  { unique: true },
)
failureAnalysisSchema.index({ workspaceId: 1, targetType: 1, targetId: 1, analyzedAt: -1 })

export const FailureAnalysisModel = mongoose.model<FailureAnalysisDocument>(
  'FailureAnalysis',
  failureAnalysisSchema,
)

export type FailureAnalysisMethod = HttpMethod
export type FailureAnalysisErrorCategory = CheckErrorCategory
