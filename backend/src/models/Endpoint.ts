import mongoose, { Document, Schema, Types } from 'mongoose'
import {
  ALLOWED_AUTH_MODES,
  ALLOWED_HTTP_METHODS,
  ALLOWED_INTERVAL_MINUTES,
  CheckErrorCategory,
  EndpointAuthMode,
  EndpointHealthStatus,
  HttpMethod,
  MonitoringIntervalMinutes,
  RAW_BODY_SUBTYPES,
  REQUEST_BODY_FORMATS,
  REQUEST_BODY_MODES,
  RawBodySubtype,
  RequestBodyFormat,
  RequestBodyMode,
} from '../types/monitoring'

export interface StoredEndpointHeader {
  name: string
  encryptedValue: string
  isSecret: boolean
}

export interface StoredEndpointAuth {
  mode: EndpointAuthMode
  encryptedBearerToken?: string | null
  credentialId?: Types.ObjectId | null
}

export interface LatestCheckSummary {
  status: EndpointHealthStatus
  checkedAt: Date | null
  statusCode: number | null
  responseTimeMs: number | null
  error: string | null
  errorCategory?: CheckErrorCategory | null
}

export interface StoredRawBody {
  subtype: RawBodySubtype
  contentType: string
  content: string
}

export interface StoredFormDataField {
  id: string
  key: string
  type: 'text' | 'file'
  isSecret: boolean
  encryptedValue?: string | null
  fileName?: string
  contentType?: string
  sizeBytes?: number
  encryptedData?: string | null
}

export interface StoredUrlEncodedField {
  id: string
  key: string
  isSecret: boolean
  encryptedValue: string
}

export interface StoredBinaryBody {
  fileName: string
  contentType: string
  sizeBytes: number
  isSecret: boolean
  encryptedData: string
}

export interface StoredRequestBody {
  mode: RequestBodyMode
  raw?: StoredRawBody | null
  formData?: StoredFormDataField[]
  urlencoded?: StoredUrlEncodedField[]
  binary?: StoredBinaryBody | null
}

export interface EndpointDocument extends Document {
  workspaceId: Types.ObjectId
  name: string
  url: string
  method: HttpMethod
  headers: StoredEndpointHeader[]
  auth: StoredEndpointAuth
  body: string
  bodyFormat: RequestBodyFormat
  requestBody?: StoredRequestBody | null
  expectedStatusCode: number
  timeoutMs: number
  responseTimeThresholdMs: number
  intervalMinutes: MonitoringIntervalMinutes
  enabled: boolean
  consecutiveFailures: number
  latestCheck: LatestCheckSummary
  createdAt: Date
  updatedAt: Date
}

const storedHeaderSchema = new Schema<StoredEndpointHeader>(
  {
    name: { type: String, required: true, trim: true, maxlength: 128 },
    encryptedValue: { type: String, required: true },
    isSecret: { type: Boolean, required: true, default: false },
  },
  { _id: false },
)

const storedAuthSchema = new Schema<StoredEndpointAuth>(
  {
    mode: {
      type: String,
      enum: ALLOWED_AUTH_MODES,
      required: true,
      default: 'none',
    },
    encryptedBearerToken: { type: String, default: null },
    credentialId: { type: Schema.Types.ObjectId, ref: 'AuthCredential', default: null },
  },
  { _id: false },
)

const latestCheckSchema = new Schema<LatestCheckSummary>(
  {
    status: {
      type: String,
      enum: ['operational', 'degraded', 'failed', 'pending'],
      default: 'pending',
    },
    checkedAt: { type: Date, default: null },
    statusCode: { type: Number, default: null },
    responseTimeMs: { type: Number, default: null },
    error: { type: String, default: null, maxlength: 500 },
    errorCategory: {
      type: String,
      enum: ['availability', 'auth', 'config'],
      default: null,
    },
  },
  { _id: false },
)

const storedRawBodySchema = new Schema<StoredRawBody>(
  {
    subtype: { type: String, enum: RAW_BODY_SUBTYPES, required: true, default: 'json' },
    contentType: { type: String, default: '', maxlength: 256 },
    content: { type: String, default: '', maxlength: 65536 },
  },
  { _id: false },
)

const storedFormDataFieldSchema = new Schema<StoredFormDataField>(
  {
    id: { type: String, required: true, maxlength: 128 },
    key: { type: String, required: true, trim: true, maxlength: 256 },
    type: { type: String, enum: ['text', 'file'], required: true, default: 'text' },
    isSecret: { type: Boolean, required: true, default: false },
    encryptedValue: { type: String, default: null },
    fileName: { type: String, default: undefined, maxlength: 255 },
    contentType: { type: String, default: undefined, maxlength: 256 },
    sizeBytes: { type: Number, default: undefined, min: 0 },
    encryptedData: { type: String, default: null },
  },
  { _id: false },
)

const storedUrlEncodedFieldSchema = new Schema<StoredUrlEncodedField>(
  {
    id: { type: String, required: true, maxlength: 128 },
    key: { type: String, required: true, trim: true, maxlength: 256 },
    isSecret: { type: Boolean, required: true, default: false },
    encryptedValue: { type: String, required: true },
  },
  { _id: false },
)

const storedBinaryBodySchema = new Schema<StoredBinaryBody>(
  {
    fileName: { type: String, required: true, maxlength: 255 },
    contentType: { type: String, required: true, maxlength: 256 },
    sizeBytes: { type: Number, required: true, min: 0 },
    isSecret: { type: Boolean, required: true, default: false },
    encryptedData: { type: String, required: true },
  },
  { _id: false },
)

const storedRequestBodySchema = new Schema<StoredRequestBody>(
  {
    mode: { type: String, enum: REQUEST_BODY_MODES, required: true, default: 'none' },
    raw: { type: storedRawBodySchema, default: null },
    formData: { type: [storedFormDataFieldSchema], default: [] },
    urlencoded: { type: [storedUrlEncodedFieldSchema], default: [] },
    binary: { type: storedBinaryBodySchema, default: null },
  },
  { _id: false },
)

const endpointSchema = new Schema<EndpointDocument>(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: 'Workspace', required: true },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    url: { type: String, required: true, trim: true, maxlength: 2048 },
    method: {
      type: String,
      enum: ALLOWED_HTTP_METHODS,
      required: true,
      default: 'GET',
    },
    headers: { type: [storedHeaderSchema], default: [] },
    auth: { type: storedAuthSchema, default: () => ({ mode: 'none' }) },
    body: { type: String, default: '', maxlength: 65536 },
    bodyFormat: {
      type: String,
      enum: REQUEST_BODY_FORMATS,
      default: 'none',
    },
    requestBody: { type: storedRequestBodySchema, default: null },
    expectedStatusCode: { type: Number, required: true, min: 100, max: 599, default: 200 },
    timeoutMs: { type: Number, required: true, min: 1000, max: 30000, default: 10000 },
    responseTimeThresholdMs: { type: Number, required: true, min: 50, max: 30000, default: 1000 },
    intervalMinutes: {
      type: Number,
      enum: ALLOWED_INTERVAL_MINUTES,
      required: true,
      default: 5,
    },
    enabled: { type: Boolean, required: true, default: true },
    consecutiveFailures: { type: Number, required: true, default: 0, min: 0 },
    latestCheck: { type: latestCheckSchema, default: () => ({ status: 'pending' }) },
  },
  {
    timestamps: true,
  },
)

endpointSchema.index({ workspaceId: 1, createdAt: -1 })
endpointSchema.index({ workspaceId: 1, enabled: 1, updatedAt: -1 })
endpointSchema.index({ workspaceId: 1, 'latestCheck.status': 1, enabled: 1 })
endpointSchema.index({ workspaceId: 1, name: 1 })

export const EndpointModel = mongoose.model<EndpointDocument>('Endpoint', endpointSchema)
