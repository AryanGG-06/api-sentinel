import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../api/client'
import { EndpointModal } from './EndpointModal'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('EndpointModal request body format', () => {
  it('uses JSON by default when testing a request body', async () => {
    const testConnection = vi.spyOn(apiClient, 'testConnection').mockResolvedValue({
      result: {
        checkedAt: '2026-12-06T00:00:00.000Z',
        statusCode: 200,
        responseTimeMs: 20,
        outcome: 'operational',
        error: null,
        responseSizeBytes: 10,
      },
    })

    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={vi.fn()}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/v1/health'), {
      target: { value: 'https://api.example.com/v1/login' },
    })
    fireEvent.change(screen.getByDisplayValue('GET'), { target: { value: 'POST' } })
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: '{"email":"user@example.com","password":"test"}' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))

    await waitFor(() => {
      expect(testConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          bodyFormat: 'json',
          body: '{"email":"user@example.com","password":"test"}',
          requestBody: {
            mode: 'raw',
            raw: {
              subtype: 'json',
              contentType: '',
              content: '{"email":"user@example.com","password":"test"}',
            },
          },
        }),
      )
    })
  })

  it('supports None, Raw XML/Custom, x-www-form-urlencoded, Form-data, and Binary modes and shows Auto vs Custom headers with masked auth', async () => {
    const testConnection = vi.spyOn(apiClient, 'testConnection').mockResolvedValue({
      result: {
        checkedAt: '2026-12-06T00:00:00.000Z',
        statusCode: 200,
        responseTimeMs: 15,
        outcome: 'operational',
        error: null,
        responseSizeBytes: 5,
      },
    })

    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={vi.fn()}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/v1/health'), {
      target: { value: 'https://api.example.com/v1/submit' },
    })

    // Configure Static Bearer auth so Headers tab displays masked Authorization as Auto
    fireEvent.click(screen.getByRole('button', { name: 'Authentication' }))
    fireEvent.click(screen.getByRole('button', { name: /Static bearer token/i }))
    fireEvent.change(screen.getByPlaceholderText('Paste bearer token'), {
      target: { value: 'super-secret-bearer-token' },
    })

    // Switch to Request body -> Raw -> Custom media type
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    fireEvent.change(screen.getByLabelText('Raw body format'), {
      target: { value: 'custom' },
    })
    fireEvent.change(screen.getByLabelText('Custom media type'), {
      target: { value: 'application/vnd.api+json' },
    })
    fireEvent.change(screen.getByPlaceholderText('Enter raw request body'), {
      target: { value: '{"data":{"id":"1"}}' },
    })

    // Headers tab shows unified table with Auto Host, Content-Type, Content-Length, masked Authorization, User-Agent, and no Postman-Token
    fireEvent.click(screen.getByRole('button', { name: /^Headers/i }))
    const headersTable = screen.getByRole('table', { name: 'Request headers' })
    expect(within(headersTable).getByText('api.example.com')).toBeInTheDocument()
    expect(within(headersTable).getByText('application/vnd.api+json')).toBeInTheDocument()
    expect(within(headersTable).getByText('19')).toBeInTheDocument()
    expect(within(headersTable).getByText('Bearer ••••••••')).toBeInTheDocument()
    expect(within(headersTable).getByText('API-Sentinel-Monitor/0.1')).toBeInTheDocument()
    expect(within(headersTable).queryByText(/super-secret-bearer-token/)).not.toBeInTheDocument()
    expect(within(headersTable).queryByText(/Postman-Token/i)).not.toBeInTheDocument()

    // Info icon opens accessible explanation
    fireEvent.click(screen.getByRole('button', { name: /Content-Type info:/i }))
    expect(screen.getByRole('status')).toHaveTextContent(/Content-Type/i)

    // Custom Content-Type replaces duplicate automatic Content-Type row and keeps badge count in sync
    const headersTabBtn = screen.getByRole('button', { name: /^Headers/i })
    expect(headersTabBtn).toHaveTextContent('6') // Host, Authorization, Content-Type, Content-Length, User-Agent, Accept
    fireEvent.change(screen.getByPlaceholderText('Header name (e.g. X-Custom-Header)'), {
      target: { value: 'Content-Type' },
    })
    fireEvent.change(screen.getByPlaceholderText('Header value'), {
      target: { value: 'application/json' },
    })
    // Still 6 active headers (no duplicate Auto Content-Type row!)
    expect(screen.getByRole('button', { name: /^Headers/i })).toHaveTextContent('6')
    expect(within(headersTable).queryAllByText(/^Content-Type$/i)).toHaveLength(0) // custom uses input, auto row removed
    expect(screen.getByDisplayValue('application/json')).toBeInTheDocument()

    // Unchecking custom Content-Type disables it (badge stays 6 because Auto Content-Type returns)
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable header Content-Type' }))
    expect(within(headersTable).getByText('application/vnd.api+json')).toBeInTheDocument()

    // Re-enabling custom Content-Type shows header override synchronized in Request body bar
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable header Content-Type' }))
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    expect(screen.getByTestId('body-content-type-bar')).toHaveTextContent(
      /Header override:\s*application\/json/i,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Headers/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove header' }))

    // Switch to Form-data with text + file and check Auto boundary & Content-Length "Calculated when request is sent"
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Form-data' }))
    expect(screen.getByTestId('body-content-type-bar')).toHaveTextContent(
      'multipart/form-data; boundary=<calculated when request is sent>',
    )
    fireEvent.change(screen.getByLabelText('Form-data key 1'), { target: { value: 'token' } })
    fireEvent.change(screen.getByLabelText('Form-data value 1'), { target: { value: 'abc' } })
    fireEvent.click(screen.getByRole('button', { name: /Add field/i }))
    fireEvent.change(screen.getByLabelText('Form-data key 2'), { target: { value: 'upload' } })
    fireEvent.change(screen.getByLabelText('Form-data type 2'), { target: { value: 'file' } })

    const file = new File(['hello-bytes'], 'report.txt', { type: 'text/plain' })
    fireEvent.change(screen.getByLabelText('Form-data file 2'), {
      target: { files: [file] },
    })
    await screen.findByText(/report\.txt \(11 B\)/)

    fireEvent.click(screen.getByRole('button', { name: /^Headers/i }))
    const multipartTable = screen.getByRole('table', { name: 'Request headers' })
    expect(
      within(multipartTable).getByText('multipart/form-data; boundary=<calculated when request is sent>'),
    ).toBeInTheDocument()
    expect(within(multipartTable).getByText('Calculated when request is sent')).toBeInTheDocument()

    // Adding a conflicting boundary header blocks testConnection with validation alert
    fireEvent.change(screen.getByPlaceholderText('Header name (e.g. X-Custom-Header)'), {
      target: { value: 'Content-Type' },
    })
    fireEvent.change(screen.getByPlaceholderText('Header value'), {
      target: { value: 'multipart/form-data; boundary=manual' },
    })
    expect(
      screen.getByText(/Custom Content-Type cannot specify a boundary for form-data/i),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    expect(testConnection).not.toHaveBeenCalled()

    // Remove conflicting Content-Type header, switch to Binary, override via preset/input, and send testConnection
    fireEvent.click(screen.getByRole('button', { name: 'Remove header' }))
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Binary' }))

    const binFile = new File([new Uint8Array([1, 2, 3, 4])], 'payload.bin', {
      type: 'application/octet-stream',
    })
    fireEvent.change(screen.getByLabelText('Binary file'), {
      target: { files: [binFile] },
    })
    await screen.findByText('payload.bin')
    expect(screen.getByLabelText('Binary Content-Type')).toHaveValue('application/octet-stream')
    fireEvent.change(screen.getByLabelText('Binary Content-Type preset'), {
      target: { value: 'image/png' },
    })
    expect(screen.getByLabelText('Binary Content-Type')).toHaveValue('image/png')

    // Verify Headers tab reflects Binary Content-Type override
    fireEvent.click(screen.getByRole('button', { name: /^Headers/i }))
    expect(
      within(screen.getByRole('table', { name: 'Request headers' })).getByText('image/png'),
    ).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Test connection' }))
    await waitFor(() => {
      expect(testConnection).toHaveBeenCalledWith(
        expect.objectContaining({
          requestBody: {
            mode: 'binary',
            binary: expect.objectContaining({
              fileName: 'payload.bin',
              contentType: 'image/png',
              dataBase64: 'AQIDBA==',
            }),
          },
        }),
      )
    })
  })

  it('shows Host as calculated when request is sent when URL is empty, disables body editor for None mode, and does not show a GET-body warning', () => {
    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={vi.fn()}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    // Default method is GET: no GET-body warning should be shown in Raw or None mode
    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    expect(screen.queryByText(/GET request bodies are non-standard/i)).not.toBeInTheDocument()
    expect(screen.getByRole('textbox')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('radio', { name: 'None' }))
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.getByTestId('body-content-type-bar')).toHaveTextContent(
      /No body or automatic Content-Type/i,
    )
    fireEvent.click(screen.getByRole('button', { name: /^Headers/i }))

    const table = screen.getByRole('table', { name: 'Request headers' })
    expect(within(table).getByText('Host')).toBeInTheDocument()
    expect(within(table).getByText('Calculated when request is sent')).toBeInTheDocument()
    expect(within(table).queryByText('Content-Type')).not.toBeInTheDocument()
    expect(within(table).queryByText('Content-Length')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Headers/i })).toHaveTextContent('3') // Host, User-Agent, Accept
  })

  it('rejects oversized (>64 KB) binary files in the editor', async () => {
    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={vi.fn()}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Request body' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Binary' }))

    const oversized = new File([new Uint8Array(65537)], 'huge.bin', {
      type: 'application/octet-stream',
    })
    fireEvent.change(screen.getByLabelText('Binary file'), {
      target: { files: [oversized] },
    })

    expect(
      await screen.findByText(/exceeds the 64 KB combined request body limit/i),
    ).toBeInTheDocument()
  })

  it('supports selecting the custom_json refresh protocol and hides OAuth client credentials', async () => {
    const createEndpoint = vi.spyOn(apiClient, 'createEndpoint').mockResolvedValue({
      endpoint: {
        id: 'ep-custom-auth',
        name: 'Custom JSON API',
        url: 'https://api.example.com/v1/orders',
        method: 'GET',
        headers: [],
        auth: {
          mode: 'refresh_token',
          refreshProtocol: 'custom_json',
          credentialId: 'cred-1',
          tokenUrl: 'https://auth.example.com/api/auth/refresh',
          clientId: '',
          hasClientSecret: false,
          hasRefreshToken: true,
          hasAccessToken: false,
          status: 'ready',
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
          lastRefreshedAt: null,
          lastError: null,
        },
        body: '',
        expectedStatusCode: 200,
        timeoutMs: 10000,
        responseTimeThresholdMs: 1000,
        intervalMinutes: 5,
        enabled: true,
        consecutiveFailures: 0,
        latestCheck: {
          status: 'pending',
          checkedAt: null,
          statusCode: null,
          responseTimeMs: null,
          error: null,
        },
        createdAt: '2026-12-07T00:00:00.000Z',
        updatedAt: '2026-12-07T00:00:00.000Z',
      },
    })
    const onSaved = vi.fn()

    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={onSaved}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    fireEvent.change(screen.getByPlaceholderText('e.g. Public Status API'), {
      target: { value: 'Custom JSON API' },
    })
    fireEvent.change(screen.getByPlaceholderText('https://api.example.com/v1/health'), {
      target: { value: 'https://api.example.com/v1/orders' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Authentication' }))
    fireEvent.click(screen.getByRole('button', { name: /Refreshable bearer token/i }))

    // Default is OAuth 2.0 form with Client ID / Client secret visible
    expect(screen.getByLabelText('Refresh protocol')).toHaveValue('oauth2_form')
    expect(screen.getByPlaceholderText('Optional client_id')).toBeInTheDocument()

    // Switch to custom_json
    fireEvent.change(screen.getByLabelText('Refresh protocol'), {
      target: { value: 'custom_json' },
    })
    expect(screen.queryByPlaceholderText('Optional client_id')).not.toBeInTheDocument()
    expect(screen.getByText(/Custom JSON refresh contract/i)).toBeInTheDocument()

    fireEvent.change(screen.getByPlaceholderText('https://auth.example.com/oauth/token'), {
      target: { value: 'https://auth.example.com/api/auth/refresh' },
    })
    fireEvent.change(screen.getByPlaceholderText('Paste initial refresh token'), {
      target: { value: 'rt-custom-secret' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }))

    await waitFor(() => {
      expect(createEndpoint).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: expect.objectContaining({
            mode: 'refresh_token',
            refreshProtocol: 'custom_json',
            responseMapping: null,
            tokenUrl: 'https://auth.example.com/api/auth/refresh',
            refreshToken: 'rt-custom-secret',
            clientId: '',
            clientSecret: '',
          }),
        }),
      )
    })
    expect(onSaved).toHaveBeenCalled()
  })

  it('supports custom dot-path mapping presets and Test refresh without showing token values', async () => {
    const testRefresh = vi.spyOn(apiClient, 'testRefresh').mockResolvedValue({
      result: {
        ok: true,
        checkedAt: '2026-12-07T00:00:00.000Z',
        statusCode: 200,
        protocol: 'custom_json',
        jsonKeys: ['data', 'data.access_token', 'data.expires_in'],
        fields: {
          accessTokenFound: true,
          refreshTokenFound: false,
          expiryFound: true,
          expirySource: 'mapped_path',
          tokenTypeFound: false,
          tokenType: 'Bearer',
        },
        accessTokenExpiresAt: '2026-12-07T01:00:00.000Z',
        error: null,
        errorCategory: null,
      },
    })

    render(
      <EndpointModal
        close={vi.fn()}
        onSaved={vi.fn()}
        renderCloseIcon={() => <span />}
        renderPlusIcon={() => <span />}
        renderZapIcon={() => <span />}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'Authentication' }))
    fireEvent.click(screen.getByRole('button', { name: /Refreshable bearer token/i }))
    fireEvent.change(screen.getByLabelText('Refresh protocol'), {
      target: { value: 'custom_json' },
    })
    fireEvent.change(screen.getByLabelText('Response field mapping'), {
      target: { value: 'direct_data' },
    })

    expect(screen.getByLabelText('Access token path (required)')).toHaveValue('data.access_token')
    expect(screen.getByLabelText('Expiry path in seconds (optional)')).toHaveValue('data.expires_in')

    fireEvent.change(screen.getByPlaceholderText('https://auth.example.com/oauth/token'), {
      target: { value: 'https://auth.example.com/api/auth/refresh' },
    })
    fireEvent.change(screen.getByPlaceholderText('Paste initial refresh token'), {
      target: { value: 'rt-secret-ui' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Test refresh' }))

    await waitFor(() => {
      expect(testRefresh).toHaveBeenCalledWith(
        expect.objectContaining({
          auth: expect.objectContaining({
            refreshProtocol: 'custom_json',
            responseMapping: {
              accessTokenPath: 'data.access_token',
              refreshTokenPath: 'data.refresh_token',
              expiresInPath: 'data.expires_in',
              tokenTypePath: 'data.token_type',
            },
          }),
        }),
      )
    })
    expect(await screen.findByText('Refresh fields verified')).toBeInTheDocument()
    expect(screen.getByText(/Found \(mapped_path\)/i)).toBeInTheDocument()
    expect(screen.queryByText(/rt-secret-ui/)).not.toBeInTheDocument()
  })
})
