import { ReactNode, useState } from 'react'
import type { HttpMethod, RawBodySubtype, RequestBodyMode } from '../api/client'
import {
  EditableHeaderRow,
  EditableRequestBodyState,
  MAX_REQUEST_BODY_BYTES,
  RAW_BODY_SUBTYPE_OPTIONS,
  REQUEST_BODY_MODE_OPTIONS,
  calculateEditablePayloadBytes,
  createEmptyFormDataRow,
  createEmptyUrlEncodedRow,
  formatByteSize,
  hasBoundaryParameter,
  isMultipartMediaType,
  readFileAsPayload,
} from '../utils/requestBodyFormat'

const BINARY_CONTENT_TYPE_PRESETS = [
  'application/octet-stream',
  'application/pdf',
  'application/json',
  'text/plain',
  'image/png',
  'image/jpeg',
] as const

interface RequestBodyEditorProps {
  method: HttpMethod
  value: EditableRequestBodyState
  headers?: EditableHeaderRow[]
  onChange: (next: EditableRequestBodyState) => void
  renderCloseIcon: () => ReactNode
  renderPlusIcon: () => ReactNode
}

export function RequestBodyEditor({
  method,
  value,
  headers = [],
  onChange,
  renderCloseIcon,
  renderPlusIcon,
}: RequestBodyEditorProps) {
  const [fileError, setFileError] = useState<string | null>(null)
  const { knownBytes, hasUnknownSecretBytes } = calculateEditablePayloadBytes(value)
  const exceedsLimit = knownBytes > MAX_REQUEST_BODY_BYTES

  const customContentType =
    headers
      .find(
        (h) =>
          h.enabled !== false &&
          h.name.trim().toLowerCase() === 'content-type' &&
          h.value.trim().length > 0,
      )
      ?.value.trim() ?? null

  const hasValidCustomMultipart =
    value.mode === 'form_data' &&
    Boolean(customContentType) &&
    !hasBoundaryParameter(customContentType!) &&
    isMultipartMediaType(customContentType!)

  const hasConflictingCustomMultipart =
    value.mode === 'form_data' &&
    Boolean(customContentType) &&
    (hasBoundaryParameter(customContentType!) || !isMultipartMediaType(customContentType!))

  const hasHeaderOverride =
    value.mode !== 'none' &&
    (value.mode === 'form_data' ? hasValidCustomMultipart : Boolean(customContentType))

  const binaryContentType = value.binary?.contentType ?? 'application/octet-stream'
  const binaryPresetValue = (BINARY_CONTENT_TYPE_PRESETS as readonly string[]).includes(
    binaryContentType,
  )
    ? binaryContentType
    : 'custom'

  const handleModeChange = (mode: RequestBodyMode) => {
    setFileError(null)
    onChange({ ...value, mode })
  }

  const handleFormDataFileSelect = async (index: number, file: File | undefined) => {
    if (!file) return
    setFileError(null)
    try {
      const payload = await readFileAsPayload(file)
      onChange({
        ...value,
        formData: value.formData.map((row, i) =>
          i === index
            ? {
                ...row,
                fileName: payload.fileName,
                contentType: payload.contentType,
                dataBase64: payload.dataBase64,
                sizeBytes: payload.sizeBytes,
                keepExisting: false,
                hasSavedValue: false,
              }
            : row,
        ),
      })
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Unable to read selected file.')
    }
  }

  const handleBinaryFileSelect = async (file: File | undefined) => {
    if (!file) return
    setFileError(null)
    try {
      const payload = await readFileAsPayload(file)
      onChange({
        ...value,
        binary: {
          fileName: payload.fileName,
          contentType: payload.contentType,
          dataBase64: payload.dataBase64,
          sizeBytes: payload.sizeBytes,
          isSecret: value.binary?.isSecret ?? false,
          keepExisting: false,
          hasSavedValue: false,
        },
      })
    } catch (err) {
      setFileError(err instanceof Error ? err.message : 'Unable to read selected file.')
    }
  }

  return (
    <div className="key-editor body-mode-editor">
      <div className="body-mode-bar" role="radiogroup" aria-label="Request body mode">
        {REQUEST_BODY_MODE_OPTIONS.map((opt) => (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={value.mode === opt.value}
            className={`body-mode-pill ${value.mode === opt.value ? 'active' : ''}`}
            onClick={() => handleModeChange(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <div
        className={`body-content-type-bar ${value.mode === 'none' ? 'is-none' : ''}`}
        data-testid="body-content-type-bar"
      >
        <div className="body-ct-key">
          <code className="auto-header-name">Content-Type</code>
          {value.mode === 'none' ? (
            <span className="header-origin-badge muted">None</span>
          ) : hasHeaderOverride ? (
            <span className="header-origin-badge custom">Header</span>
          ) : (
            <span className="header-origin-badge auto">Auto</span>
          )}
        </div>

        <div className="body-ct-control">
          {value.mode === 'none' && (
            <span className="body-ct-readonly">No body or automatic Content-Type</span>
          )}

          {value.mode === 'raw' && (
            <div className="body-ct-inputs">
              <select
                aria-label="Raw body format"
                value={value.rawSubtype}
                onChange={(e) =>
                  onChange({
                    ...value,
                    rawSubtype: e.target.value as RawBodySubtype,
                  })
                }
              >
                {RAW_BODY_SUBTYPE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {value.rawSubtype === 'custom' && (
                <input
                  type="text"
                  aria-label="Custom media type"
                  placeholder="application/vnd.api+json"
                  value={value.rawCustomContentType}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      rawCustomContentType: e.target.value,
                    })
                  }
                />
              )}
            </div>
          )}

          {value.mode === 'form_data' && (
            <code className="auto-header-value dynamic-value">
              {hasValidCustomMultipart
                ? `${customContentType!.replace(/;\s*$/, '')}; boundary=<calculated when request is sent>`
                : 'multipart/form-data; boundary=<calculated when request is sent>'}
            </code>
          )}

          {value.mode === 'urlencoded' && (
            <code className="auto-header-value">application/x-www-form-urlencoded</code>
          )}

          {value.mode === 'binary' && (
            <div className="body-ct-inputs">
              <select
                aria-label="Binary Content-Type preset"
                disabled={!value.binary}
                value={binaryPresetValue}
                onChange={(e) => {
                  const selected = e.target.value
                  if (selected === 'custom' || !value.binary) return
                  onChange({
                    ...value,
                    binary: { ...value.binary, contentType: selected },
                  })
                }}
              >
                {BINARY_CONTENT_TYPE_PRESETS.map((preset) => (
                  <option key={preset} value={preset}>
                    {preset}
                  </option>
                ))}
                <option value="custom">Custom media type</option>
              </select>
              <input
                type="text"
                aria-label="Binary Content-Type"
                disabled={!value.binary}
                value={value.binary ? value.binary.contentType : ''}
                placeholder={
                  value.binary ? 'application/octet-stream' : 'Select a file to set Content-Type'
                }
                onChange={(e) => {
                  if (!value.binary) return
                  onChange({
                    ...value,
                    binary: { ...value.binary, contentType: e.target.value },
                  })
                }}
              />
            </div>
          )}

          {value.mode !== 'none' && value.mode !== 'form_data' && customContentType && (
            <span
              className="body-ct-override-note"
              title="Custom Content-Type header in Headers takes precedence"
            >
              Header override: <code>{customContentType}</code>
            </span>
          )}
        </div>
      </div>

      {hasConflictingCustomMultipart && (
        <div className="modal-alert error inline-body-note" role="alert">
          Custom Content-Type cannot specify a boundary or non-multipart type for form-data; a
          fresh matching boundary is generated automatically.
        </div>
      )}

      {method === 'HEAD' && (
        <div className="modal-alert info inline-body-note">
          HEAD requests do not send a request body; any payload configured here will not be sent.
        </div>
      )}

      {fileError && (
        <div className="modal-alert error inline-body-note" role="alert">
          {fileError}
        </div>
      )}

      {value.mode === 'none' && (
        <div className="body-none-note">
          <p>Request body editor is disabled in None mode.</p>
        </div>
      )}

      {value.mode === 'raw' && (
        <div className="raw-body-section">
          <textarea
            className="code-editor body-textarea"
            value={value.rawContent}
            onChange={(e) => onChange({ ...value, rawContent: e.target.value })}
            placeholder={
              value.rawSubtype === 'json'
                ? '{\n  "check": "health"\n}'
                : value.rawSubtype === 'xml'
                  ? '<request><check>health</check></request>'
                  : 'Enter raw request body'
            }
          />
        </div>
      )}

      {value.mode === 'form_data' && (
        <div className="kv-body-section">
          <p className="editor-hint">
            Multipart form-data generates a fresh boundary and matching <code>Content-Type</code>{' '}
            header on every request.
          </p>
          {value.formData.map((row, idx) => (
            <div className="formdata-row" key={row.id}>
              <input
                type="text"
                placeholder="Field key"
                aria-label={`Form-data key ${idx + 1}`}
                value={row.key}
                onChange={(e) =>
                  onChange({
                    ...value,
                    formData: value.formData.map((r, i) =>
                      i === idx ? { ...r, key: e.target.value } : r,
                    ),
                  })
                }
              />
              <select
                aria-label={`Form-data type ${idx + 1}`}
                value={row.type}
                onChange={(e) => {
                  const nextType = e.target.value as 'text' | 'file'
                  onChange({
                    ...value,
                    formData: value.formData.map((r, i) =>
                      i === idx
                        ? {
                            ...r,
                            type: nextType,
                            value: '',
                            fileName: '',
                            contentType: '',
                            dataBase64: '',
                            sizeBytes: 0,
                            keepExisting: false,
                            hasSavedValue: false,
                          }
                        : r,
                    ),
                  })
                }}
              >
                <option value="text">Text</option>
                <option value="file">File</option>
              </select>

              {row.type === 'text' ? (
                <input
                  type={row.isSecret ? 'password' : 'text'}
                  placeholder={row.keepExisting ? 'Saved secret (leave blank to keep)' : 'Field value'}
                  aria-label={`Form-data value ${idx + 1}`}
                  value={row.value}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      formData: value.formData.map((r, i) =>
                        i === idx
                          ? {
                              ...r,
                              value: e.target.value,
                              keepExisting: e.target.value.length > 0 ? false : r.keepExisting,
                            }
                          : r,
                      ),
                    })
                  }
                />
              ) : (
                <div className="file-field-cell">
                  <input
                    type="file"
                    aria-label={`Form-data file ${idx + 1}`}
                    onChange={(e) => {
                      void handleFormDataFileSelect(idx, e.target.files?.[0])
                    }}
                  />
                  {(row.fileName || row.hasSavedValue) && (
                    <span className="file-chip" title={row.fileName}>
                      {row.fileName || 'Saved file'} ({formatByteSize(row.sizeBytes)})
                    </span>
                  )}
                </div>
              )}

              <label className="secret-check" title="Encrypt and mask field value">
                <input
                  type="checkbox"
                  checked={row.isSecret}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      formData: value.formData.map((r, i) =>
                        i === idx ? { ...r, isSecret: e.target.checked } : r,
                      ),
                    })
                  }
                />
                <span>Secret</span>
              </label>

              <button
                type="button"
                aria-label={`Remove form-data field ${idx + 1}`}
                onClick={() => {
                  const next = value.formData.filter((_, i) => i !== idx)
                  onChange({
                    ...value,
                    formData: next.length > 0 ? next : [createEmptyFormDataRow()],
                  })
                }}
              >
                {renderCloseIcon()}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-btn"
            onClick={() =>
              onChange({
                ...value,
                formData: [...value.formData, createEmptyFormDataRow()],
              })
            }
          >
            {renderPlusIcon()}Add field
          </button>
        </div>
      )}

      {value.mode === 'urlencoded' && (
        <div className="kv-body-section">
          <p className="editor-hint">
            Key/value pairs are percent-encoded and sent with{' '}
            <code>Content-Type: application/x-www-form-urlencoded</code>.
          </p>
          {value.urlencoded.map((row, idx) => (
            <div className="header-row" key={row.id}>
              <input
                type="text"
                placeholder="Key"
                aria-label={`Form key ${idx + 1}`}
                value={row.key}
                onChange={(e) =>
                  onChange({
                    ...value,
                    urlencoded: value.urlencoded.map((r, i) =>
                      i === idx ? { ...r, key: e.target.value } : r,
                    ),
                  })
                }
              />
              <input
                type={row.isSecret ? 'password' : 'text'}
                placeholder={row.keepExisting ? 'Saved secret (leave blank to keep)' : 'Value'}
                aria-label={`Form value ${idx + 1}`}
                value={row.value}
                onChange={(e) =>
                  onChange({
                    ...value,
                    urlencoded: value.urlencoded.map((r, i) =>
                      i === idx
                        ? {
                            ...r,
                            value: e.target.value,
                            keepExisting: e.target.value.length > 0 ? false : r.keepExisting,
                          }
                        : r,
                    ),
                  })
                }
              />
              <label className="secret-check" title="Encrypt and mask field value">
                <input
                  type="checkbox"
                  checked={row.isSecret}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      urlencoded: value.urlencoded.map((r, i) =>
                        i === idx ? { ...r, isSecret: e.target.checked } : r,
                      ),
                    })
                  }
                />
                <span>Secret</span>
              </label>
              <button
                type="button"
                aria-label={`Remove form field ${idx + 1}`}
                onClick={() => {
                  const next = value.urlencoded.filter((_, i) => i !== idx)
                  onChange({
                    ...value,
                    urlencoded: next.length > 0 ? next : [createEmptyUrlEncodedRow()],
                  })
                }}
              >
                {renderCloseIcon()}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="text-btn"
            onClick={() =>
              onChange({
                ...value,
                urlencoded: [...value.urlencoded, createEmptyUrlEncodedRow()],
              })
            }
          >
            {renderPlusIcon()}Add field
          </button>
        </div>
      )}

      {value.mode === 'binary' && (
        <div className="binary-body-section">
          <p className="editor-hint">
            Upload a file payload (max 64 KB). Raw file bytes are persisted securely—never a local
            browser path.
          </p>
          <div className="binary-picker-row">
            <input
              type="file"
              aria-label="Binary file"
              onChange={(e) => {
                void handleBinaryFileSelect(e.target.files?.[0])
              }}
            />
            {value.binary && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => onChange({ ...value, binary: null })}
              >
                Clear file
              </button>
            )}
          </div>
          {value.binary && (
            <div className="binary-meta-card">
              <div className="binary-file-summary">
                <b>{value.binary.fileName}</b>
                <span>
                  {formatByteSize(value.binary.sizeBytes)} • {value.binary.contentType}
                </span>
              </div>
              <label className="secret-check" title="Encrypt and mask binary file metadata">
                <input
                  type="checkbox"
                  checked={value.binary.isSecret}
                  onChange={(e) =>
                    onChange({
                      ...value,
                      binary: value.binary
                        ? { ...value.binary, isSecret: e.target.checked }
                        : null,
                    })
                  }
                />
                <span>Secret file</span>
              </label>
            </div>
          )}
        </div>
      )}

      {value.mode !== 'none' && (
        <div className={`payload-size-footer ${exceedsLimit ? 'over-limit' : ''}`}>
          <span>
            Payload size:{' '}
            <b>
              {hasUnknownSecretBytes
                ? `>= ${formatByteSize(knownBytes)} (includes saved secret)`
                : formatByteSize(knownBytes)}
            </b>{' '}
            / {formatByteSize(MAX_REQUEST_BODY_BYTES)} limit
          </span>
        </div>
      )}
    </div>
  )
}
