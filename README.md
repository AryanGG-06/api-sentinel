# API Sentinel (MVP)

API Sentinel is an API monitoring application with a React + TypeScript + Vite frontend (`frontend/`) and a Node.js + Express + TypeScript + MongoDB + Redis/BullMQ backend (`backend/`).

## Architecture

- **`frontend/`**: React 19 + TypeScript + Vite UI connected to `/api/v1` via `src/api/client.ts`.
- **`backend/src/server.ts`**: Express REST API (`/api/v1`) for managing endpoints, running SSRF-protected one-off connection tests, and querying overview metrics and incidents.
- **`backend/src/worker.ts`**: Standalone BullMQ monitoring worker process. Reconciles schedules from MongoDB on startup, executes HTTP/HTTPS checks independently of any open browser, stores check history, updates endpoint health, and manages incidents.
- **Request body formats**: Endpoint checks and manual tests support five request body modes (`None`, `Raw`, `Form-data`, `x-www-form-urlencoded`, and `Binary`); see [Request Body Modes & Automatic Headers](#request-body-modes--automatic-headers).

### Health Classification & Incidents

- **Operational**: Expected HTTP status code returned and `responseTimeMs <= responseTimeThresholdMs`.
- **Degraded**: Expected HTTP status code returned, but `responseTimeMs > responseTimeThresholdMs`.
- **Failed**: Unexpected HTTP status code, request timeout, network/DNS error, or SSRF block.
- **Incidents**: One open incident per endpoint maximum (enforced by a MongoDB partial unique index). Opens after **2 consecutive failed checks** and resolves automatically when a subsequent check succeeds (`operational` or `degraded`).

## Prerequisites

- **Node.js** 20+ (tested on Node v22)
- **MongoDB** 6+ (source of truth for endpoints, check results, and incidents)
- **Redis** 6.2+ (required by BullMQ for job scheduling and worker execution)

## Environment Setup

### 1. Backend (`backend/.env`)

Copy `backend/.env.example` to `backend/.env`:

```bash
cp backend/.env.example backend/.env
```

Generate a 32-byte AES-256-GCM encryption key for encrypting secret endpoint headers, request payloads, and refresh-token credentials:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Required variables in `backend/.env`:

| Variable | Description |
| --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` |
| `PORT` | Express API port (default `4000`) |
| `FRONTEND_ORIGIN` | Allowed CORS origin(s), comma-separated (default `http://localhost:8443`) |
| `MONGODB_URI` | MongoDB connection string (`mongodb+srv://...` for Atlas or `mongodb://127.0.0.1:27017/api_sentinel` locally) |
| `REDIS_URL` | Redis connection string (`rediss://...` for TLS-enabled Redis Cloud or `redis://127.0.0.1:6379` locally) |
| `HEADER_ENCRYPTION_KEY` | 32-byte key as 64 hex chars or 44-char base64 for AES-256-GCM header encryption |
| `SESSION_COOKIE_NAME` | HttpOnly session cookie name (default `api_sentinel_session`) |
| `SESSION_TTL_DAYS` | Server session lifetime in days (default `7`) |
| `INVITE_TTL_DAYS` | Workspace invitation expiration in days (default `7`) |
| `DEV_API_KEY` | Optional development-only compatibility key (ignored in `production`) |
| `ALLOW_DEV_API_KEY_AUTH` | Must be `false` in `production`; may be set to `true` only in `development` for local API key compatibility |
| `ALLOW_INSECURE_DEV_AUTH` | Forbidden in `production`; keep `false` |
| `WORKER_CONCURRENCY` | Concurrent BullMQ monitoring jobs (default `5`) |
| `GEMINI_ENABLED` | Optional server-side toggle (`true` or `false`, default `false` in `.env.example`) for on-demand Gemini failure analysis |
| `GEMINI_API_KEY` | Optional server-side Gemini API key (never exposed to browser code) |
| `GEMINI_MODEL` | Optional Gemini model ID (default `gemini-3.5-flash-lite`) |
| `GEMINI_INCLUDE_RESPONSE_BODY` | Opt-in to capture a sanitized excerpt from failed `text/plain` or JSON responses for explicitly requested AI analysis (default `false`; max 8 KB inspected and 2,000 characters retained) |
| `GEMINI_TIMEOUT_MS` | Optional timeout in ms for Gemini requests (`1000`-`30000`, default `10000`) |
| `GEMINI_RATE_LIMIT_PER_HOUR` | Optional uncached Gemini analysis requests per workspace per hour (`1`-`1000`, default `30`) |

### 2. Frontend (`frontend/.env`)

Copy `frontend/.env.example` to `frontend/.env`:

```env
VITE_API_BASE_URL=/api/v1
```

User authentication uses HttpOnly server-managed session cookies (`credentials: 'include'`), so no API key is needed in the frontend.

## Database & Redis Setup (Cloud or Local)

Both the API server (`backend/src/server.ts`) and the monitoring worker (`backend/src/worker.ts`) read `MONGODB_URI` and `REDIS_URL` from `backend/.env` (or process environment variables). Never commit `.env` files or log credentials.

### Option A: MongoDB Atlas & Redis Cloud

1. **MongoDB Atlas (`MONGODB_URI`)**:
   - In Atlas, go to **Database** -> **Connect** -> **Drivers** (Node.js) and copy your `mongodb+srv://...` URI.
   - Insert your database name before the query string (e.g. `/api_sentinel?retryWrites=true&w=majority`).
   - **URL-encode password special characters**: If your database password contains reserved characters (`@`, `:`, `/`, `?`, `#`, `%`, `&`), URL-encode it first:
     ```bash
     node -e "console.log(encodeURIComponent('your-raw-password'))"
     ```
   - **Network access**: In Atlas **Security -> Network Access**, add only the specific outbound IP address(es) or VPC peering CIDR of the host(s) running the API server and worker. Do **not** allow access from every IP (`0.0.0.0/0`).

2. **Redis Cloud (`REDIS_URL`)**:
   - In Redis Cloud, open your database under **Subscriptions -> Databases** to copy the **Public endpoint** (`<host>:<port>`) and the default user password under **Security**.
   - Use the `rediss://` scheme when TLS is enabled on your Redis Cloud database (`rediss://default:<URL_ENCODED_PASSWORD>@<HOST>:<PORT>`). URL-encode special characters in the password if present.
   - `ioredis` and BullMQ use standard TLS certificate verification automatically for `rediss://` URLs.

### Option B: Local Development (MongoDB & Redis)

Set local URLs in `backend/.env`:

```env
MONGODB_URI=mongodb://127.0.0.1:27017/api_sentinel
REDIS_URL=redis://127.0.0.1:6379
```

- **MongoDB**: Ensure your local `mongod` service is running on `127.0.0.1:27017`, or run via Docker:
  ```bash
  docker run -d --name api-sentinel-mongo -p 27017:27017 mongo:7
  ```
- **Redis**: Ensure Redis 6.2+ is running on `127.0.0.1:6379` (on Windows, via WSL, Memurai, or Docker):
  ```bash
  docker run -d --name api-sentinel-redis -p 6379:6379 redis:7
  ```

## Running the App

### 1. Install & Run Backend API Server

```bash
cd backend
npm install
npm run dev:api
```

### 2. Run Monitoring Worker (separate terminal)

```bash
cd backend
npm run dev:worker
```

### 3. Run Frontend

```bash
cd frontend
npm install
npm run dev
```

Open `http://localhost:8443`.

## Accounts, Workspaces & Invitations

- **Accounts & Sessions**: Each person registers one email/password account (`POST /api/v1/auth/register`). Passwords are hashed with `bcryptjs`, and sessions are stored server-side in MongoDB (`Session` collection with SHA-256 hashed tokens and TTL expiry) and delivered via `HttpOnly`, `SameSite=Lax` cookies.
- **Personal Workspace Invariant**: Account creation provisions exactly one `personal` workspace owned by that user, enforced in MongoDB via partial unique indexes on `Workspace` and `WorkspaceMembership`.
- **Workspace Chooser & Switching**: After login, users see a workspace chooser listing their personal workspace and accepted workspaces, and can switch active workspaces anytime from the sidebar. Monitoring queries (`overview`, `endpoints`, `checks`, `incidents`, `auth credentials`) are strictly workspace-scoped and verify membership on every request.
- **Invitations (No Email Delivery Configured)**: Workspace owners can invite teammates by email from the **Team Members** page. Because no mail provider is configured in this MVP, invitations are **not** sent by email; instead, the UI provides a one-time copyable invite link (`/?invite=<token>`, stored as a SHA-256 `tokenHash` in MongoDB) and makes pending invitations automatically visible under **Pending Invitations** when a user signs in or registers with the matching email. Accepting or declining verifies that the signed-in user's email matches the invitation and is safe to repeat idempotently.

## Legacy Data Migration (Pre-Workspace Records)

Existing records created before workspace support (`Endpoint`, `AuthCredential`, `CheckResult`, and `Incident` documents missing `workspaceId`) are **not** dropped and are **never** exposed to newly registered accounts automatically.

1. Register or identify the account that should own the legacy monitoring records (for example, `owner@example.com`).
2. Check whether un-migrated records exist:
   ```bash
   cd backend
   npm run migrate:legacy-workspace -- --status
   ```
3. Preview the migration without modifying data:
   ```bash
   npm run migrate:legacy-workspace -- --owner-email=owner@example.com --dry-run
   ```
4. Backfill `workspaceId` onto all legacy records into a dedicated `"Legacy Workspace"` owned by that user (or add `--personal` to assign them to that user's personal workspace, or `--workspace-name="Production APIs"` to customize the name):
   ```bash
   npm run migrate:legacy-workspace -- --owner-email=owner@example.com
   ```
5. To grant other teammates access to the migrated records, open the migrated workspace and invite them by email on the **Team Members** page.

## Security Notes

- **SSRF Guard**: Endpoint URLs and redirect targets are restricted to `http:` / `https:`. Localhost, `.local` / `.internal` hostnames, embedded credentials, private RFC1918 ranges, loopback, link-local / cloud metadata (`169.254.169.254`), CGNAT, and private IPv6 ranges (including IPv4-mapped IPv6) are blocked. DNS resolution is validated and pinned to the checked IP at connect time, redirects are validated up to 5 hops, and responses are capped at 1 MB.
- **Secret Headers & Body Fields**: Header values, form-data fields, URL-encoded fields, and binary file payloads marked secret (and sensitive header names like `Authorization`, `X-Api-Key`, `Cookie`, etc.) are encrypted with AES-256-GCM before storage and are never returned in API responses or logs.

## Refresh-Token Authentication Protocols

When configuring an endpoint under **Authentication -> Refreshable bearer token**, API Sentinel stores the refresh token and derived access token encrypted with AES-256-GCM in MongoDB (never in browser `localStorage`) and refreshes tokens **on demand** only when a scheduled check or manual test executes near expiry (plus a single forced refresh retry on an unexpected `401`):

1. **Standard OAuth 2.0 (`oauth2_form`, default)**:
   - Sends `POST` with `Content-Type: application/x-www-form-urlencoded` (`grant_type=refresh_token&refresh_token=...` plus optional `client_id` / `client_secret`).
   - Expects top-level `access_token`, `refresh_token`, and positive `expires_in` (seconds).
2. **Custom JSON contract (`custom_json`)**:
   - Sends `POST` with `Content-Type: application/json` and body `{"refresh_token":"<stored refresh token>"}`.
   - Validates `success === true` and reads `data.tokens.access_token` (JWT) and optional `data.tokens.refresh_token`:
     ```json
     {
       "success": true,
       "data": {
         "tokens": {
           "access_token": "<JWT with exp and optional iat>",
           "refresh_token": "<optional stable or rotated refresh token>"
         }
       }
     }
     ```
   - Decodes the JWT payload strictly as an expiry scheduling hint (`exp`, and `iat` when present; no signature verification/trust), rejects malformed or already-expired JWTs, keeps the existing encrypted refresh token when `refresh_token` is omitted, and persists an encrypted replacement when a new `refresh_token` is returned.
   - To configure in the UI: open an endpoint's **Authentication** tab -> select **Refreshable bearer token** -> choose **Custom JSON contract (application/json + JWT exp)** -> enter the **Token URL (POST)** and **Refresh token**, then save the endpoint.
3. **Configurable response field mappings & "Test refresh"**:
   - Under **Response field mapping**, choose a preset (**Default**, **Direct `data.*`**, **Top-level JSON**) or **Custom dot-path mapping** using dot-separated JSON property names (e.g. `data.access_token`, `data.tokens.access_token`, `data.expires_in`, `token_type`).
   - Paths are traversed safely without code evaluation. **Access token path** is required; **Refresh token path**, **Expiry path** (seconds), and **Token type path** are optional. If the expiry path is omitted or absent, API Sentinel derives expiry from the access token JWT `exp` claim (or rejects with a configuration error if expiry cannot be determined safely).
   - Use **Test refresh** in the **Authentication** tab to verify the refresh request and field paths (`POST /api/v1/endpoints/test-refresh`); only HTTP status, JSON property names, and field presence flags are returned (token values are never exposed or logged).

## Request Body Modes & Automatic Headers

Both the **API Endpoint** editor and **Manual API Testing** support five request body modes (persisted for scheduled checks up to a **64 KB** combined payload limit):

- **None**: Sends no body and adds no automatic `Content-Type` header.
- **Raw**: Sends UTF-8 text with subtype selection for **JSON** (`application/json`), **Plain text** (`text/plain; charset=utf-8`), **XML** (`application/xml`), or a **Custom media type**.
- **Form-data**: Sends `multipart/form-data` key/value text fields and file uploads (persisting sanitized filenames and raw file bytes, never browser paths). Each request generates a fresh multipart boundary and matching `Content-Type` header; conflicting custom boundary headers are rejected.
- **x-www-form-urlencoded**: Percent-encodes key/value pairs and sets `Content-Type: application/x-www-form-urlencoded`.
- **Binary**: Sends raw uploaded file bytes with the configured media type (default `application/octet-stream`).

In the **Headers** tab, a unified table displays read-only **Auto** headers (`Host`, `Authorization`, `Content-Type`, `Content-Length`, `User-Agent`, `Accept`) alongside editable custom header rows (with enable checkboxes, secret masking, and info tooltips), avoiding duplicate automatic rows when custom headers override them and marking dynamic values as calculated when the request is sent. Custom `Content-Type` headers override automatic defaults where safe (`Raw`, `x-www-form-urlencoded`, `Binary`). Legacy endpoint configurations (`none`, `json`, `text`, `urlencoded`) remain fully supported without changing existing request behavior.

## Optional AI Failure Analysis (Gemini)

API Sentinel supports an optional, on-demand Gemini failure analysis panel in the **Incidents** view and the **Check History** modal for failed endpoints:

- **Deterministic source of truth**: Existing health classification (`operational`, `degraded`, `failed`) and incident opening/resolution remain 100% deterministic. When Gemini is disabled, unconfigured, rate-limited, or unavailable, monitoring and incident workflows continue unchanged.
- **Explicit opt-in action**: Analysis is never triggered automatically by background checks or page views; users click **Analyze failure with AI** when they want triage hypotheses.
- **Sanitized telemetry only**: Before calling Gemini from the backend, API Sentinel strips credentials, `Authorization`/cookie/secret headers, query string values, JWTs, emails, UUIDs, and endpoint secrets. Response bodies are excluded by default. Set `GEMINI_INCLUDE_RESPONSE_BODY=true` to retain a bounded, sanitized excerpt from failed JSON or plain-text responses; sensitive JSON fields are removed, and the excerpt is sent only when a user explicitly requests AI analysis.
- **Server-side credentials & workspace control**: `GEMINI_API_KEY` is read only on the backend (`x-goog-api-key` header) and never exposed to browser code. Workspace owners can also enable or disable AI failure analysis per workspace under **Settings -> Workspace preferences**.
- **Hypotheses, not confirmed causes**: Model responses are schema-validated, stripped of HTML, cached per failure signature to avoid duplicate calls, and labeled as AI-generated hypotheses.

## Demo Deployment (Render Free Tier + GitHub Actions)

For a demo-oriented, single-service free-tier deployment on Render, `backend` provides `npm run start:all` to run both the Express API server and the BullMQ monitoring worker in the same Node.js process (reconciling schedules from MongoDB on startup and shutting down gracefully on `SIGTERM`/`SIGINT`). For separate API and worker services in production, `npm run start:api` and `npm run start:worker` remain available.

### 1. Create the Render Web Service

- **Root Directory**: `backend`
- **Build Command**: `npm ci --include=dev && npm run build`
- **Start Command**: `npm run start:all`
- **Environment Variables**: Configure the required production variables in Render (`NODE_ENV=production`, `MONGODB_URI`, `REDIS_URL`, `HEADER_ENCRYPTION_KEY`, `FRONTEND_ORIGIN`, `ALLOW_DEV_API_KEY_AUTH=false`, `ALLOW_INSECURE_DEV_AUTH=false`, and optional `GEMINI_*` settings). Do not commit `.env` files or secrets.

### 2. Configure the GitHub Actions Wake Workflow

The repository includes [`.github/workflows/wake-render.yml`](.github/workflows/wake-render.yml), which sends a retrying HTTP request to `${RENDER_API_URL}/api/v1/health` every 5 minutes (`schedule`) and on manual `workflow_dispatch` runs (with minimal permissions and concurrency locking to avoid overlapping runs):

1. In your GitHub repository, open **Settings -> Secrets and variables -> Actions -> Variables**.
2. Create a repository variable named `RENDER_API_URL` set to your Render service's base URL **without a trailing slash** (for example, `https://api-sentinel-demo.onrender.com`). Do not store database credentials or application secrets in the workflow.
3. Open the **Actions** tab, select **Wake Render Backend**, click **Enable workflow** if prompted, and use **Run workflow** to verify that `${RENDER_API_URL}/api/v1/health` returns HTTP `200`.

### Best-Effort & Free-Tier Caveats

- **Best-effort demo setup**: GitHub Actions `schedule` triggers are not guaranteed to run at exact 5-minute intervals—runs can be delayed or skipped during high platform load, and GitHub automatically disables scheduled workflows after 60 days of repository inactivity.
- **Render free instance hours**: Keeping a free Render Web Service awake continuously consumes Render's included monthly free instance hours and may exhaust or exceed free usage limits.
- **Sleep / cold-start behavior**: If the free Render service sleeps or restarts, background monitoring pauses until the next HTTP request or wake ping spins the service back up and the worker reconciles schedules from MongoDB.

## Testing & Building

```bash
# Backend tests, typecheck & build
cd backend
npm test
npm run typecheck
npm run build

# Frontend tests, typecheck & build
cd frontend
npm test
npx tsc --noEmit
npm run build

```

## MVP Limitations

- Monitoring intervals are limited to **5, 10, 30, or 60 minutes** (1-minute checks are not included in this phase).
- No outbound email delivery provider is configured; workspace invitations use in-app pending invitation discovery for the matching email plus copyable invite links.
- Workspace roles are minimal (`owner` and `member`); granular RBAC, billing, and notification channels (email/Slack) are not implemented in this phase.
