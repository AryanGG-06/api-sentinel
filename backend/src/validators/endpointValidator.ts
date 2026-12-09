import { z } from 'zod'
import {
  ALLOWED_HTTP_METHODS,
  ALLOWED_INTERVAL_MINUTES,
  RAW_BODY_SUBTYPES,
  REFRESH_PROTOCOLS,
  REQUEST_BODY_FORMATS,
} from '../types/monitoring'
import { SsrfError } from '../utils/errors'
import {
  MAX_REQUEST_BODY_BYTES,
  decodeBase64Payload,
  hasBoundaryParameter,
  isMultipartMediaType,
  isValidMediaType,
  serializeUrlEncodedFields,
} from '../utils/requestBody'
import { validateStaticUrl } from '../utils/ssrf'

const HEADER_NAME_REGEX = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

const urlSchema = z
  .string()
  .trim()
  .min(1, 'URL is required')
  .max(2048, 'URL must be at most 2048 characters')
  .superRefine((val, ctx) => {
    try {
      validateStaticUrl(val)
    } catch (err) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: err instanceof SsrfError ? err.message : 'Invalid URL',
      })
    }
  })

export const headerItemSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, 'Header name cannot be empty')
      .max(128, 'Header name is too long')
      .regex(HEADER_NAME_REGEX, 'Header name contains invalid characters'),
    value: z.string().max(8192, 'Header value is too long').optional().default(''),
    isSecret: z.boolean().optional().default(false),
    keepExisting: z.boolean().optional().default(false),
  })
  .superRefine((header, ctx) => {
    if (header.value.includes('\r') || header.value.includes('\n')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['value'],
        message: 'Header value cannot contain newline characters',
      })
    }
  })

const intervalSchema = z
  .number()
  .int()
  .refine(
    (val): val is (typeof ALLOWED_INTERVAL_MINUTES)[number] =>
      (ALLOWED_INTERVAL_MINUTES as readonly number[]).includes(val),
    {
      message: 'Monitoring interval must be 5, 10, 30, or 60 minutes',
    },
  )

const authNoneSchema = z.object({
  mode: z.literal('none'),
})

const authStaticBearerSchema = z.object({
  mode: z.literal('static_bearer'),
  bearerToken: z.string().max(8192, 'Bearer token is too long').optional().default(''),
  keepExisting: z.boolean().optional().default(false),
})

const DOT_PATH_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/
const FORBIDDEN_PATH_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

export function isValidMappingDotPath(value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 200) return false
  const segments = trimmed.split('.')
  if (segments.length === 0 || segments.length > 10) return false
  return segments.every(
    (seg) =>
      seg.length > 0 &&
      DOT_PATH_SEGMENT_REGEX.test(seg) &&
      !FORBIDDEN_PATH_SEGMENTS.has(seg),
  )
}

const optionalDotPathSchema = z
  .string()
  .trim()
  .max(200, 'Mapping path is too long')
  .nullable()
  .optional()
  .transform((val) => (val && val.length > 0 ? val : null))
  .refine((val) => val === null || isValidMappingDotPath(val), {
    message: 'Mapping paths must use dot-separated property names (e.g. data.access_token)',
  })

export const tokenResponseMappingSchema = z.object({
  accessTokenPath: z
    .string()
    .trim()
    .min(1, 'Access token path is required')
    .max(200, 'Access token path is too long')
    .refine(isValidMappingDotPath, {
      message: 'Access token path must use dot-separated property names (e.g. data.access_token)',
    }),
  refreshTokenPath: optionalDotPathSchema,
  expiresInPath: optionalDotPathSchema,
  tokenTypePath: optionalDotPathSchema,
})

const authRefreshTokenSchema = z.object({
  mode: z.literal('refresh_token'),
  refreshProtocol: z.enum(REFRESH_PROTOCOLS).optional().default('oauth2_form'),
  responseMapping: tokenResponseMappingSchema.nullable().optional().default(null),
  tokenUrl: urlSchema,
  clientId: z.string().trim().max(512, 'Client ID is too long').optional().default(''),
  clientSecret: z.string().max(4096, 'Client secret is too long').optional().default(''),
  keepExistingClientSecret: z.boolean().optional().default(false),
  clearClientSecret: z.boolean().optional().default(false),
  refreshToken: z.string().max(8192, 'Refresh token is too long').optional().default(''),
  keepExistingRefreshToken: z.boolean().optional().default(false),
  refreshTokenExpiresAt: z
    .string()
    .trim()
    .optional()
    .nullable()
    .refine((val) => !val || !Number.isNaN(Date.parse(val)), {
      message: 'Refresh token expiry must be a valid ISO timestamp',
    }),
})

export const endpointAuthSchema = z
  .discriminatedUnion('mode', [authNoneSchema, authStaticBearerSchema, authRefreshTokenSchema])
  .superRefine((val, ctx) => {
    if (val.mode === 'static_bearer') {
      if (val.bearerToken.includes('\r') || val.bearerToken.includes('\n')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bearerToken'],
          message: 'Bearer token cannot contain newline characters',
        })
      }
      if (!val.keepExisting && val.bearerToken.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['bearerToken'],
          message: 'Bearer token is required when static bearer auth is selected',
        })
      }
      return
    }

    if (val.mode === 'refresh_token') {
      if (val.refreshToken.includes('\r') || val.refreshToken.includes('\n')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['refreshToken'],
          message: 'Refresh token cannot contain newline characters',
        })
      }
      if (val.clientSecret.includes('\r') || val.clientSecret.includes('\n')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['clientSecret'],
          message: 'Client secret cannot contain newline characters',
        })
      }
      if (!val.keepExistingRefreshToken && val.refreshToken.trim().length === 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['refreshToken'],
          message: 'Refresh token is required when refreshable bearer auth is selected',
        })
      }
    }
  })

const formDataFieldSchema = z.object({
  id: z.string().trim().max(128).optional(),
  key: z
    .string()
    .trim()
    .min(1, 'Form-data field key is required')
    .max(256, 'Form-data field key is too long'),
  type: z.enum(['text', 'file']).default('text'),
  value: z.string().max(MAX_REQUEST_BODY_BYTES, 'Form-data value is too long').optional().default(''),
  fileName: z.string().max(512, 'File name is too long').optional().default(''),
  contentType: z.string().trim().max(256, 'Part Content-Type is too long').optional().default(''),
  dataBase64: z.string().max(120000, 'File payload exceeds size limit').optional().default(''),
  isSecret: z.boolean().optional().default(false),
  keepExisting: z.boolean().optional().default(false),
})

const urlEncodedFieldSchema = z.object({
  id: z.string().trim().max(128).optional(),
  key: z
    .string()
    .trim()
    .min(1, 'Form field key is required')
    .max(256, 'Form field key is too long'),
  value: z.string().max(MAX_REQUEST_BODY_BYTES, 'Form field value is too long').optional().default(''),
  isSecret: z.boolean().optional().default(false),
  keepExisting: z.boolean().optional().default(false),
})

const binaryBodySchema = z.object({
  fileName: z.string().max(512, 'File name is too long').optional().default(''),
  contentType: z
    .string()
    .trim()
    .max(256, 'Content-Type is too long')
    .optional()
    .default('application/octet-stream'),
  dataBase64: z.string().max(120000, 'File payload exceeds size limit').optional().default(''),
  isSecret: z.boolean().optional().default(false),
  keepExisting: z.boolean().optional().default(false),
})

export const requestBodySchema = z
  .discriminatedUnion('mode', [
    z.object({
      mode: z.literal('none'),
    }),
    z.object({
      mode: z.literal('raw'),
      raw: z.object({
        subtype: z.enum(RAW_BODY_SUBTYPES).default('json'),
        contentType: z.string().trim().max(256, 'Media type is too long').optional().default(''),
        content: z
          .string()
          .max(MAX_REQUEST_BODY_BYTES, 'Request body must be at most 64 KB')
          .optional()
          .default(''),
      }),
    }),
    z.object({
      mode: z.literal('form_data'),
      formData: z
        .array(formDataFieldSchema)
        .max(50, 'Maximum 50 form-data fields allowed')
        .default([]),
    }),
    z.object({
      mode: z.literal('urlencoded'),
      urlencoded: z
        .array(urlEncodedFieldSchema)
        .max(50, 'Maximum 50 URL-encoded fields allowed')
        .default([]),
    }),
    z.object({
      mode: z.literal('binary'),
      binary: binaryBodySchema.nullable().optional().default(null),
    }),
  ])
  .superRefine((val, ctx) => {
    if (val.mode === 'raw') {
      if (Buffer.byteLength(val.raw.content, 'utf8') > MAX_REQUEST_BODY_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['raw', 'content'],
          message: 'Request body must be at most 64 KB',
        })
      }
      if (val.raw.subtype === 'custom' && val.raw.contentType.length > 0 && !isValidMediaType(val.raw.contentType)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['raw', 'contentType'],
          message: 'Custom media type must be a valid MIME type (e.g. application/vnd.api+json)',
        })
      }
      return
    }

    if (val.mode === 'form_data') {
      let combinedBytes = 0
      val.formData.forEach((field, index) => {
        if (field.key.includes('\r') || field.key.includes('\n')) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['formData', index, 'key'],
            message: 'Field key cannot contain newline characters',
          })
        }
        combinedBytes += Buffer.byteLength(field.key, 'utf8')

        if (field.type === 'text') {
          combinedBytes += Buffer.byteLength(field.value, 'utf8')
        } else {
          if (field.contentType && !isValidMediaType(field.contentType)) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['formData', index, 'contentType'],
              message: 'Invalid file Content-Type',
            })
          }
          if (!field.keepExisting) {
            if (!field.fileName.trim() && !field.dataBase64) {
              ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['formData', index, 'fileName'],
                message: 'Select a file for file form-data fields',
              })
            } else {
              try {
                const buf = decodeBase64Payload(field.dataBase64)
                combinedBytes += buf.byteLength
              } catch {
                ctx.addIssue({
                  code: z.ZodIssueCode.custom,
                  path: ['formData', index, 'dataBase64'],
                  message: 'Invalid base64 file payload',
                })
              }
            }
          }
        }
      })

      if (combinedBytes > MAX_REQUEST_BODY_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['formData'],
          message: 'Combined form-data payload must be at most 64 KB',
        })
      }
      return
    }

    if (val.mode === 'urlencoded') {
      const encoded = serializeUrlEncodedFields(
        val.urlencoded.map((item) => ({ key: item.key, value: item.value })),
      )
      if (Buffer.byteLength(encoded, 'utf8') > MAX_REQUEST_BODY_BYTES) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['urlencoded'],
          message: 'Combined URL-encoded payload must be at most 64 KB',
        })
      }
      return
    }

    if (val.mode === 'binary' && val.binary) {
      if (val.binary.contentType && !isValidMediaType(val.binary.contentType)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['binary', 'contentType'],
          message: 'Binary Content-Type must be a valid MIME type',
        })
      }
      if (!val.binary.keepExisting) {
        try {
          const buf = decodeBase64Payload(val.binary.dataBase64)
          if (buf.byteLength > MAX_REQUEST_BODY_BYTES) {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['binary', 'dataBase64'],
              message: 'Binary file payload must be at most 64 KB',
            })
          }
        } catch {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['binary', 'dataBase64'],
            message: 'Invalid base64 file payload',
          })
        }
      }
    }
  })

function validateHeadersAgainstRequestBody(
  headers: Array<{ name: string; value?: string }> | undefined,
  requestBody: z.infer<typeof requestBodySchema> | undefined,
  ctx: z.RefinementCtx,
) {
  if (!headers || !requestBody || requestBody.mode !== 'form_data') return
  headers.forEach((header, index) => {
    if (header.name.trim().toLowerCase() !== 'content-type') return
    const val = (header.value ?? '').trim()
    if (!val) return
    if (hasBoundaryParameter(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers', index, 'value'],
        message:
          'Custom Content-Type cannot specify a boundary for form-data; a matching boundary is generated automatically.',
      })
    } else if (!isMultipartMediaType(val)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['headers', index, 'value'],
        message:
          'Custom Content-Type for form-data must be a multipart/* media type without a boundary parameter.',
      })
    }
  })
}

export const createEndpointSchema = z
  .object({
    name: z.string().trim().min(1, 'Endpoint name is required').max(120, 'Endpoint name is too long'),
    url: urlSchema,
    method: z.enum(ALLOWED_HTTP_METHODS).default('GET'),
    headers: z.array(headerItemSchema).max(50, 'Maximum 50 headers allowed').default([]),
    auth: endpointAuthSchema.optional().default({ mode: 'none' }),
    body: z.string().max(65536, 'Request body must be at most 64 KB').optional().default(''),
    bodyFormat: z.enum(REQUEST_BODY_FORMATS).default('none'),
    requestBody: requestBodySchema.optional(),
    expectedStatusCode: z.number().int().min(100).max(599).default(200),
    timeoutMs: z.number().int().min(1000).max(30000).default(10000),
    responseTimeThresholdMs: z.number().int().min(50).max(30000).default(1000),
    intervalMinutes: intervalSchema.default(5),
    enabled: z.boolean().optional().default(true),
  })
  .superRefine((val, ctx) => {
    validateHeadersAgainstRequestBody(val.headers, val.requestBody, ctx)
  })

export const updateEndpointSchema = z
  .object({
    name: z.string().trim().min(1, 'Endpoint name cannot be empty').max(120).optional(),
    url: urlSchema.optional(),
    method: z.enum(ALLOWED_HTTP_METHODS).optional(),
    headers: z.array(headerItemSchema).max(50).optional(),
    auth: endpointAuthSchema.optional(),
    body: z.string().max(65536).optional(),
    bodyFormat: z.enum(REQUEST_BODY_FORMATS).optional(),
    requestBody: requestBodySchema.optional(),
    expectedStatusCode: z.number().int().min(100).max(599).optional(),
    timeoutMs: z.number().int().min(1000).max(30000).optional(),
    responseTimeThresholdMs: z.number().int().min(50).max(30000).optional(),
    intervalMinutes: intervalSchema.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'At least one field must be provided to update an endpoint',
  })
  .superRefine((val, ctx) => {
    validateHeadersAgainstRequestBody(val.headers, val.requestBody, ctx)
  })

export const testConnectionSchema = z
  .object({
    endpointId: z.string().trim().optional(),
    url: urlSchema,
    method: z.enum(ALLOWED_HTTP_METHODS).default('GET'),
    headers: z.array(headerItemSchema).max(50).default([]),
    auth: endpointAuthSchema.optional().default({ mode: 'none' }),
    body: z.string().max(65536).optional().default(''),
    bodyFormat: z.enum(REQUEST_BODY_FORMATS).default('none'),
    requestBody: requestBodySchema.optional(),
    expectedStatusCode: z.number().int().min(100).max(599).default(200),
    timeoutMs: z.number().int().min(1000).max(30000).default(10000),
    responseTimeThresholdMs: z.number().int().min(50).max(30000).default(1000),
  })
  .superRefine((val, ctx) => {
    validateHeadersAgainstRequestBody(val.headers, val.requestBody, ctx)
  })

export type RequestBodyInput = z.infer<typeof requestBodySchema>

export const listEndpointsQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  method: z.enum(['ALL', ...ALLOWED_HTTP_METHODS]).optional().default('ALL'),
  status: z.enum(['ALL', 'operational', 'degraded', 'failed', 'pending', 'paused']).optional().default('ALL'),
})

export const overviewQuerySchema = z.object({
  range: z.enum(['24h', '7d', '30d']).optional().default('24h'),
})

export const analyticsQuerySchema = z.object({
  range: z.enum(['7d', '30d']).optional().default('7d'),
})

export const incidentsQuerySchema = z.object({
  status: z.enum(['all', 'open', 'resolved']).optional().default('all'),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
})

export const checksQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).optional().default(30),
})

export const analyzeFailureSchema = z.object({
  checkId: z.string().trim().min(1).optional(),
  forceRefresh: z.boolean().optional().default(false),
})

export const testRefreshSchema = z
  .object({
    endpointId: z.string().trim().min(1).optional(),
    timeoutMs: z.number().int().min(1000).max(30000).optional().default(10000),
    auth: authRefreshTokenSchema,
  })
  .superRefine((val, ctx) => {
    if (val.auth.refreshToken.includes('\r') || val.auth.refreshToken.includes('\n')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['auth', 'refreshToken'],
        message: 'Refresh token cannot contain newline characters',
      })
    }
    if (val.auth.clientSecret.includes('\r') || val.auth.clientSecret.includes('\n')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['auth', 'clientSecret'],
        message: 'Client secret cannot contain newline characters',
      })
    }
    if (!val.auth.keepExistingRefreshToken && val.auth.refreshToken.trim().length === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['auth', 'refreshToken'],
        message: 'Refresh token is required when testing refresh',
      })
    }
  })

export type TestRefreshInput = z.infer<typeof testRefreshSchema>

export type CreateEndpointInput = z.infer<typeof createEndpointSchema>
export type UpdateEndpointInput = z.infer<typeof updateEndpointSchema>
export type TestConnectionInput = z.infer<typeof testConnectionSchema>
