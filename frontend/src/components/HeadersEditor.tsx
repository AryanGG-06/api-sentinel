import { ReactNode, useState } from 'react'
import type { EndpointAuthMode, HttpMethod } from '../api/client'
import {
  EditableHeaderRow,
  EditableRequestBodyState,
  computeEffectiveHeaders,
} from '../utils/requestBodyFormat'

interface HeadersEditorProps {
  url?: string
  method: HttpMethod
  authMode?: EndpointAuthMode
  headers: EditableHeaderRow[]
  requestBody: EditableRequestBodyState
  onAddHeader: () => void
  onUpdateHeader: (index: number, patch: Partial<EditableHeaderRow>) => void
  onRemoveHeader: (index: number) => void
  renderCloseIcon: () => ReactNode
  renderPlusIcon: () => ReactNode
}

function InfoIcon() {
  return (
    <svg
      width="13"
      height="13"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  )
}

export function HeadersEditor({
  url,
  method,
  authMode = 'none',
  headers,
  requestBody,
  onAddHeader,
  onUpdateHeader,
  onRemoveHeader,
  renderCloseIcon,
  renderPlusIcon,
}: HeadersEditorProps) {
  const [selectedInfo, setSelectedInfo] = useState<{ id: string; text: string } | null>(null)
  const { autoHeaders, conflicts, overriddenCustomHeaders } = computeEffectiveHeaders({
    url,
    method,
    authMode,
    headers,
    requestBody,
  })

  const toggleInfo = (id: string, text: string) => {
    setSelectedInfo((prev) => (prev?.id === id ? null : { id, text }))
  }

  return (
    <div className="key-editor headers-editor">
      <p className="editor-hint">
        <b>Auto</b> headers are read-only and calculated by API Sentinel from the request URL,
        authentication, and body mode. Custom headers marked <b>Secret</b> are encrypted at rest and
        masked.
      </p>

      {conflicts.map((conflict) => (
        <div className="modal-alert error inline-body-note" role="alert" key={conflict}>
          {conflict}
        </div>
      ))}

      <div className="headers-table-wrap">
        <table className="headers-table" aria-label="Request headers">
          <thead>
            <tr>
              <th scope="col" className="headers-col-enable">
                <span className="sr-only">Enabled</span>
              </th>
              <th scope="col" className="headers-col-key">
                Key
              </th>
              <th scope="col" className="headers-col-info">
                <span className="sr-only">Info</span>
              </th>
              <th scope="col" className="headers-col-value">
                Value
              </th>
              <th scope="col" className="headers-col-actions">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {autoHeaders.map((header) => {
              const infoId = `auto-${header.name}`
              return (
                <tr className="header-table-row is-auto" key={header.name}>
                  <td className="headers-col-enable" data-label="Enabled">
                    <input
                      type="checkbox"
                      checked
                      disabled
                      aria-label={`Auto header ${header.name} enabled`}
                    />
                  </td>
                  <td className="headers-col-key" data-label="Key">
                    <div className="header-key-cell">
                      <code className="auto-header-name">{header.name}</code>
                      <span className="header-origin-badge auto">Auto</span>
                    </div>
                  </td>
                  <td className="headers-col-info" data-label="Info">
                    <button
                      type="button"
                      className="header-info-btn"
                      title={header.note}
                      aria-label={`${header.name} info: ${header.note}`}
                      aria-expanded={selectedInfo?.id === infoId}
                      onClick={() => toggleInfo(infoId, `${header.name}: ${header.note}`)}
                    >
                      <InfoIcon />
                    </button>
                  </td>
                  <td className="headers-col-value" data-label="Value">
                    <code
                      className={`auto-header-value ${header.isSensitive ? 'masked-value' : ''} ${
                        header.isDynamic ? 'dynamic-value' : ''
                      }`}
                      title={header.isSensitive ? 'Sensitive value masked' : header.value}
                    >
                      {header.value}
                    </code>
                  </td>
                  <td className="headers-col-actions" data-label="Actions">
                    <span className="auto-readonly-label">Read-only</span>
                  </td>
                </tr>
              )
            })}

            {headers.map((row, idx) => {
              const trimmedName = row.name.trim()
              const lowerName = trimmedName.toLowerCase()
              const isOverridden = Boolean(
                row.enabled && lowerName && overriddenCustomHeaders.has(lowerName),
              )
              const infoText = isOverridden
                ? lowerName === 'authorization'
                  ? 'Endpoint Authentication is active and will supply the Authorization header when the request is sent.'
                  : 'Custom multipart media type will receive a freshly generated boundary when the request is sent.'
                : row.isSecret
                  ? 'Secret header values are encrypted at rest and never returned by the API.'
                  : null
              const infoId = `custom-${idx}`

              return (
                <tr
                  className={`header-table-row is-custom ${row.enabled ? '' : 'is-disabled'}`}
                  key={idx}
                >
                  <td className="headers-col-enable" data-label="Enabled">
                    <input
                      type="checkbox"
                      checked={row.enabled}
                      aria-label={
                        trimmedName
                          ? `Enable header ${trimmedName}`
                          : `Enable custom header ${idx + 1}`
                      }
                      onChange={(e) => onUpdateHeader(idx, { enabled: e.target.checked })}
                    />
                  </td>
                  <td className="headers-col-key" data-label="Key">
                    <input
                      type="text"
                      placeholder="Header name (e.g. X-Custom-Header)"
                      aria-label={`Custom header name ${idx + 1}`}
                      value={row.name}
                      onChange={(e) => onUpdateHeader(idx, { name: e.target.value })}
                    />
                  </td>
                  <td className="headers-col-info" data-label="Info">
                    {infoText && (
                      <button
                        type="button"
                        className={`header-info-btn ${isOverridden ? 'warn' : ''}`}
                        title={infoText}
                        aria-label={`${trimmedName || `Custom header ${idx + 1}`} info: ${infoText}`}
                        aria-expanded={selectedInfo?.id === infoId}
                        onClick={() =>
                          toggleInfo(infoId, `${trimmedName || 'Header'}: ${infoText}`)
                        }
                      >
                        <InfoIcon />
                      </button>
                    )}
                  </td>
                  <td className="headers-col-value" data-label="Value">
                    <input
                      type={row.isSecret ? 'password' : 'text'}
                      placeholder={
                        row.keepExisting ? 'Saved secret (leave blank to keep)' : 'Header value'
                      }
                      aria-label={
                        trimmedName
                          ? `Value for ${trimmedName}`
                          : `Custom header value ${idx + 1}`
                      }
                      value={row.value}
                      onChange={(e) => onUpdateHeader(idx, { value: e.target.value })}
                    />
                  </td>
                  <td className="headers-col-actions" data-label="Actions">
                    <div className="header-row-actions">
                      <label className="secret-check" title="Encrypt and mask header value">
                        <input
                          type="checkbox"
                          checked={row.isSecret}
                          onChange={(e) => onUpdateHeader(idx, { isSecret: e.target.checked })}
                        />
                        <span>Secret</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => onRemoveHeader(idx)}
                        aria-label="Remove header"
                      >
                        {renderCloseIcon()}
                      </button>
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {selectedInfo && (
        <div className="header-info-callout" role="status">
          <span>{selectedInfo.text}</span>
          <button
            type="button"
            className="btn ghost"
            onClick={() => setSelectedInfo(null)}
            aria-label="Dismiss header info"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="headers-table-footer">
        <button type="button" className="text-btn" onClick={onAddHeader}>
          {renderPlusIcon()}Add header
        </button>
      </div>
    </div>
  )
}
