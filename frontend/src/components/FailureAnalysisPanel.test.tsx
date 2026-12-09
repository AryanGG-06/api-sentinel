import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AiStatusItem, ApiError, FailureAnalysisItem, apiClient } from '../api/client'
import { FailureAnalysisPanel } from './FailureAnalysisPanel'

const AVAILABLE_STATUS: AiStatusItem = {
  available: true,
  serverEnabled: true,
  configured: true,
  workspaceEnabled: true,
  model: 'gemini-3.5-flash-lite',
  includeResponseBody: false,
  reason: null,
}

const SAMPLE_ANALYSIS: FailureAnalysisItem = {
  id: 'fa-1',
  targetType: 'incident',
  targetId: 'inc-1',
  endpointId: 'ep-1',
  summary: 'Endpoint returned HTTP 503 across 2 consecutive checks.',
  possibleExplanations: [
    'Upstream service overload or deployment restart.',
    'Temporary reverse-proxy or gateway unavailability.',
  ],
  suggestedDebuggingSteps: [
    'Inspect upstream service logs around the incident start time.',
    'Verify upstream health-check dependencies.',
  ],
  hypothesisDisclaimer:
    'These explanations are AI-generated hypotheses based on sanitized failure metadata, not confirmed root causes.',
  model: 'gemini-3.5-flash-lite',
  analyzedAt: '2026-12-07T00:10:00.000Z',
  cached: false,
  evidenceSummary: {
    endpointLabel: 'Orders API (https://api.example.com/v1/orders)',
    method: 'GET',
    statusCode: 503,
    responseTimeMs: 320,
    errorCategory: 'availability',
    sanitizedError: 'Expected status 200 but received 503',
    historySampleCount: 2,
    patternSummary: '2 recent checks (2 failed, 0 degraded, 0 operational)',
    responseBodyIncluded: false,
  },
}

describe('FailureAnalysisPanel', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('does not trigger Gemini automatically on render and analyzes only on explicit user click', async () => {
    const getIncidentAnalysis = vi
      .spyOn(apiClient, 'getIncidentAnalysis')
      .mockResolvedValue({ analysis: null, isStale: false })
    const analyzeIncident = vi
      .spyOn(apiClient, 'analyzeIncident')
      .mockResolvedValue({ analysis: SAMPLE_ANALYSIS })

    render(
      <FailureAnalysisPanel
        targetType="incident"
        targetId="inc-1"
        aiStatus={AVAILABLE_STATUS}
        hasFailureEvidence
      />,
    )

    await waitFor(() => {
      expect(getIncidentAnalysis).toHaveBeenCalledWith('inc-1')
    })
    expect(analyzeIncident).not.toHaveBeenCalled()

    const analyzeBtn = screen.getByRole('button', { name: 'Analyze failure with AI' })
    expect(analyzeBtn).toBeEnabled()
    fireEvent.click(analyzeBtn)

    await screen.findByText('Hypotheses only — not confirmed root causes:')
    expect(analyzeIncident).toHaveBeenCalledWith('inc-1', { forceRefresh: false })
    expect(screen.getByText(SAMPLE_ANALYSIS.summary)).toBeInTheDocument()
    expect(screen.getByText(SAMPLE_ANALYSIS.possibleExplanations[0]!)).toBeInTheDocument()
    expect(screen.getByText(SAMPLE_ANALYSIS.suggestedDebuggingSteps[0]!)).toBeInTheDocument()
    expect(screen.getByText(SAMPLE_ANALYSIS.hypothesisDisclaimer)).toBeInTheDocument()
  })

  it('disables analysis cleanly when Gemini is disabled or unconfigured', async () => {
    vi.spyOn(apiClient, 'getIncidentAnalysis').mockResolvedValue({
      analysis: null,
      isStale: false,
    })
    const analyzeIncident = vi.spyOn(apiClient, 'analyzeIncident')

    render(
      <FailureAnalysisPanel
        targetType="incident"
        targetId="inc-2"
        aiStatus={{
          ...AVAILABLE_STATUS,
          available: false,
          configured: false,
          reason: 'missing_api_key',
        }}
        hasFailureEvidence
      />,
    )

    expect(
      await screen.findByText(/Gemini API credentials are not configured on the server/i),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Analyze failure with AI' })).toBeDisabled()
    expect(analyzeIncident).not.toHaveBeenCalled()
  })

  it('surfaces provider errors and timeouts without masking the panel or crashing', async () => {
    vi.spyOn(apiClient, 'getEndpointAnalysis').mockResolvedValue({
      analysis: null,
      isStale: false,
    })
    vi.spyOn(apiClient, 'analyzeEndpointFailure').mockRejectedValue(
      new ApiError(504, 'AI_TIMEOUT', 'Gemini analysis timed out after 10000 ms.'),
    )

    render(
      <FailureAnalysisPanel
        targetType="endpoint"
        targetId="ep-1"
        aiStatus={AVAILABLE_STATUS}
        hasFailureEvidence
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Analyze failure with AI' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('AI analysis unavailable')
    expect(alert).toHaveTextContent('Gemini analysis timed out after 10000 ms.')
  })
})
