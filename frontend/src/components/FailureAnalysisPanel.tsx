import { useEffect, useState } from 'react'
import {
  AiStatusItem,
  ApiError,
  FailureAnalysisItem,
  apiClient,
} from '../api/client'
import { formatTimestamp } from '../utils/formatters'

interface FailureAnalysisPanelProps {
  targetType: 'incident' | 'endpoint'
  targetId: string
  checkId?: string | null
  aiStatus: AiStatusItem | null
  hasFailureEvidence: boolean
  compact?: boolean
}

function getAiUnavailableMessage(status: AiStatusItem | null): string | null {
  if (!status || status.available) return null
  switch (status.reason) {
    case 'disabled_by_server':
      return 'AI failure analysis is disabled by server configuration (GEMINI_ENABLED=false).'
    case 'missing_api_key':
      return 'Gemini API credentials are not configured on the server.'
    case 'disabled_in_workspace':
      return 'AI failure analysis is disabled for this workspace in Settings.'
    default:
      return 'AI failure analysis is currently unavailable.'
  }
}

export function FailureAnalysisPanel({
  targetType,
  targetId,
  checkId = null,
  aiStatus,
  hasFailureEvidence,
  compact = false,
}: FailureAnalysisPanelProps) {
  const [analysis, setAnalysis] = useState<FailureAnalysisItem | null>(null)
  const [isStale, setIsStale] = useState(false)
  const [loadingCached, setLoadingCached] = useState(false)
  const [analyzing, setAnalyzing] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setAnalysis(null)
    setIsStale(false)
    setError(null)

    if (!targetId) return

    setLoadingCached(true)
    const loader =
      targetType === 'incident'
        ? apiClient.getIncidentAnalysis(targetId)
        : apiClient.getEndpointAnalysis(targetId)

    loader
      .then((res) => {
        if (cancelled) return
        setAnalysis(res.analysis)
        setIsStale(Boolean(res.isStale))
      })
      .catch(() => {
        // Ignore cache lookup failure; user can still explicitly run analysis if configured.
      })
      .finally(() => {
        if (!cancelled) setLoadingCached(false)
      })

    return () => {
      cancelled = true
    }
  }, [targetType, targetId])

  const unavailableMessage = getAiUnavailableMessage(aiStatus)
  const canAnalyze = hasFailureEvidence && !unavailableMessage && !analyzing

  const handleAnalyze = async (forceRefresh = false) => {
    setError(null)
    setAnalyzing(true)
    try {
      const response =
        targetType === 'incident'
          ? await apiClient.analyzeIncident(targetId, { forceRefresh })
          : await apiClient.analyzeEndpointFailure(targetId, {
              checkId: checkId ?? undefined,
              forceRefresh,
            })
      setAnalysis(response.analysis)
      setIsStale(false)
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message)
      } else if (err instanceof Error) {
        setError(err.message)
      } else {
        setError('Unable to complete AI failure analysis.')
      }
    } finally {
      setAnalyzing(false)
    }
  }

  return (
    <div className={`ai-panel ${compact ? 'ai-panel-compact' : ''}`}>
      <div className="ai-title">
        <span aria-hidden="true">AI</span>
        <div>
          <h3>AI failure analysis</h3>
          <p>
            Optional Gemini triage using sanitized metadata •{' '}
            {aiStatus?.model ? `Model: ${aiStatus.model}` : 'On-demand only'}
          </p>
        </div>
        <div className="ai-actions">
          {analysis && isStale ? (
            <button
              type="button"
              className="btn secondary"
              disabled={!canAnalyze}
              onClick={() => void handleAnalyze(true)}
            >
              {analyzing ? 'Analyzing...' : 'Refresh AI analysis'}
            </button>
          ) : (
            <button
              type="button"
              className="btn secondary"
              disabled={!canAnalyze}
              onClick={() => void handleAnalyze(Boolean(analysis))}
            >
              {analyzing
                ? 'Analyzing...'
                : analysis
                  ? 'Re-analyze'
                  : 'Analyze failure with AI'}
            </button>
          )}
        </div>
      </div>

      {unavailableMessage && (
        <p className="ai-status-note" role="status">
          {unavailableMessage} Deterministic monitoring and incident detection continue normally.
        </p>
      )}

      {!hasFailureEvidence && !unavailableMessage && (
        <p className="ai-status-note">
          AI failure analysis is only available once a failed check or incident has been detected.
        </p>
      )}

      {error && (
        <div className="ai-error-box" role="alert">
          <strong>AI analysis unavailable</strong>
          <p>{error}</p>
        </div>
      )}

      {loadingCached && !analysis && !analyzing && (
        <p className="ai-status-note">Checking for previously saved analysis...</p>
      )}

      {!analysis && !loadingCached && !unavailableMessage && hasFailureEvidence && !error && (
        <p className="ai-status-note">
          Click &ldquo;Analyze failure with AI&rdquo; to send a sanitized failure summary (no
          headers or secrets) to Gemini for triage hypotheses.
          {aiStatus?.includeResponseBody
            ? ' A bounded, sanitized text/JSON response excerpt may also be included when available.'
            : ' Response bodies are not sent.'}
        </p>
      )}

      {analysis && (
        <div className="ai-results">
          <div className="ai-hypothesis-banner" role="note">
            <strong>Hypotheses only — not confirmed root causes:</strong>{' '}
            <span>{analysis.hypothesisDisclaimer}</span>
          </div>

          <div className="ai-section">
            <span className="ai-section-label">Detected issue summary</span>
            <p className="ai-summary">{analysis.summary}</p>
          </div>

          <div className="ai-grid">
            <div>
              <span>Possible explanations (hypotheses)</span>
              <ul className="ai-bullets">
                {analysis.possibleExplanations.map((item, idx) => (
                  <li key={`${idx}-${item.slice(0, 20)}`}>{item}</li>
                ))}
              </ul>
            </div>
            <div className="steps">
              <span>Suggested debugging steps</span>
              <ol>
                {analysis.suggestedDebuggingSteps.map((step, idx) => (
                  <li key={`${idx}-${step.slice(0, 20)}`}>{step}</li>
                ))}
              </ol>
            </div>
          </div>

          <div className="ai-meta-footer">
            <span>
              Analyzed {formatTimestamp(analysis.analyzedAt)} • {analysis.model}
              {analysis.cached ? ' • Cached' : ''}
              {isStale ? ' • Newer failure evidence available' : ''}
            </span>
          </div>

          <details className="ai-evidence-details">
            <summary>Sanitized evidence sent to Gemini</summary>
            <div className="ai-evidence-grid">
              <div>
                <span>Endpoint</span>
                <b>
                  {analysis.evidenceSummary.method} {analysis.evidenceSummary.endpointLabel}
                </b>
              </div>
              <div>
                <span>Status / Latency</span>
                <b>
                  {analysis.evidenceSummary.statusCode !== null
                    ? `HTTP ${analysis.evidenceSummary.statusCode}`
                    : 'No HTTP response'}{' '}
                  •{' '}
                  {analysis.evidenceSummary.responseTimeMs !== null
                    ? `${analysis.evidenceSummary.responseTimeMs} ms`
                    : '—'}
                </b>
              </div>
              <div>
                <span>Response body</span>
                <b>{analysis.evidenceSummary.responseBodyIncluded ? 'Sanitized excerpt sent' : 'Not sent'}</b>
              </div>
              <div>
                <span>Sanitized error</span>
                <b>{analysis.evidenceSummary.sanitizedError ?? '—'}</b>
              </div>
              <div>
                <span>Recent history</span>
                <b>{analysis.evidenceSummary.patternSummary}</b>
              </div>
            </div>
          </details>
        </div>
      )}
    </div>
  )
}
