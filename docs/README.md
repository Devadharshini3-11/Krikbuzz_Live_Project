# Krikbuzz Live — Technical & Architecture Documentation

This document provides the complete engineering specification for **Krikbuzz Live** based strictly on the implemented source code in this repository.

> **AI Safe Fallback Notice:** Google Gemini integration is **optional**. When `GEMINI_API_KEY` is blank (the current default in `backend/.env`), `geminiService.js` operates in **Safe Fallback Mode** — using deterministic, delivery-grounded commentary, SQL-computed Ask the Match answers, and local rule-based chat moderation without requiring any external API call.

---

## Table of Contents

1. [System Architecture](#1-system-architecture)
2. [Module Descriptions](#2-module-descriptions)
3. [Database Design & Relationships](#3-database-design--relationships)
4. [REST API Endpoint Documentation](#4-rest-api-endpoint-documentation)
5. [WebSocket Communication & Reconnection Replay](#5-websocket-communication--reconnection-replay)
6. [Prediction Scoring Logic](#6-prediction-scoring-logic)
7. [Chat Moderation & Rate Limiting](#7-chat-moderation--rate-limiting)
8. [AI Commentary & Ask the Match Design](#8-ai-commentary--ask-the-match-design)
9. [Security & Authentication](#9-security--authentication)
10. [Scalability Considerations (Redis Pub/Sub)](#10-scalability-considerations-redis-pubsub)
11. [Testing Strategy & Verified Results](#11-testing-strategy--verified-results)

---

## 1. System Architecture

Krikbuzz Live runs as a single Node.js HTTP server (`backend/server.js`) that serves:
1. **REST APIs** (`/api/*`) via Express.js.
2. **Real-Time WebSocket connections** (`/ws`) via the native `ws` package attached to the same HTTP server.
3. **Static Frontend Assets** (`frontend/*.html`, `css/`, `js/`, `assets/`, `manifest.json`).
4. **Background Demo Match Simulator** (`backend/simulator/ballSimulator.js`) ticking every `DEMO_BALL_INTERVAL_MS` (default `3000` ms).

```mermaid
flowchart LR
    Client["Browser Client (HTML/CSS/JS)"]
    Admin["Admin Console (admin.html)"]
    HTTP["Express REST API (/api/*)"]
    WS["Native ws Server (/ws)"]
    Auth["JWT + RBAC Middleware"]
    Sim["Ball Simulator (3s interval)"]
    Bus["EventBus (EventEmitter)"]
    Services["Domain Services (match, prediction, chat, auth)"]
    AI["GeminiService (Gemini REST / Safe Fallback)"]
    DB[("MySQL 8 (mysql2 Pool)")]

    Client -->|"REST (JSON + JWT)"| HTTP
    Client -->|"WebSocket ?matchId=demo&since=N"| WS
    Admin -->|"Admin JWT"| HTTP
    HTTP --> Auth
    Auth --> Services
    WS --> Services
    Sim -->|"Tx: insert ball + seq"| DB
    Sim -->|"publish ball / match_state"| Bus
    Sim -.->|"async non-blocking commentary"| AI
    AI -->|"UPDATE commentary"| DB
    AI -->|"publish commentary"| Bus
    Services --> DB
    Services --> AI
    Services -->|"publish chat / prediction_scored"| Bus
    Bus -->|"fanout to room"| WS
```

### Core Architectural Principles
- **MySQL is the single source of truth:** Scoreboards, batting/bowling tables, Ask the Match stats, prediction evaluations, leaderboards, and WebSocket reconnect replays are all derived from persisted MySQL rows rather than mutable in-memory counters.
- **Strictly increasing sequence numbers:** Every delivery persisted for a match receives a unique, monotonically increasing integer `seq` (`UNIQUE KEY (match_id, seq)`). Match cycle restarts increment `match_cycle` and create fresh `innings` rows without resetting `seq`.
- **Non-blocking AI:** The simulator commits the ball and publishes it to `eventBus` immediately; commentary generation runs asynchronously afterward and emits a separate `commentary` event once saved.
- **Decoupled Pub/Sub:** Producers (`ballSimulator`, `predictionService`, `chatService`) emit events to `backend/websocket/eventBus.js`, and `wsServer.js` subscribes per active `matchId` room.

---

## 2. Module Descriptions

### Backend Configuration & Bootstrap
| File | Responsibility |
|---|---|
| `backend/config/env.js` | Loads `dotenv` (`backend/.env` first, then fallback to root `.env`), parses integers/booleans, applies safe defaults, and throws in `production` if `JWT_SECRET` uses the dev default. |
| `backend/db.js` | Manages the singleton `mysql2/promise` connection pool (`timezone: 'Z'`), exposes `query()`, `withTransaction()`, `ping()`, `closePool()`, and `ensureDatabaseExists()` (runs `database/schema.sql` and `database/seed.sql` idempotently). |
| `backend/server.js` | Configures Helmet CSP, CORS, JSON body limit (`100kb`), general `/api` rate limiter, Express routes, static frontend serving, WebSocket attachment, optional simulator auto-start, and graceful `SIGINT`/`SIGTERM` shutdown. |
| `database/init.js` | Standalone CLI initializer invoked via `npm run db:init`; ensures schema/seed exist and runs `authService.bootstrapAdmin()`. |

### Middleware
| File | Responsibility |
|---|---|
| `backend/middleware/auth.js` | `verifyTokenString(token)`, `authenticate` (`401 AUTH_REQUIRED` / `INVALID_TOKEN`), `optionalAuth`, and `requireRole(...allowedRoles)` (`403 FORBIDDEN`). |
| `backend/middleware/errorHandler.js` | `AppError(message, statusCode, code, details)`, JSON `notFoundHandler`, and centralized `errorHandler` (maps malformed JSON → `400`, `ER_DUP_ENTRY` → `409`, hides stack/internal messages in `production`). |
| `backend/middleware/rateLimiter.js` | Three `express-rate-limit` limiters: `apiLimiter` (`300 req / 1 min`), `authLimiter` (`40 req / 15 min`), `askAiLimiter` (`25 req / 1 min`). |

### Controllers & Routes
- `backend/routes/healthRoutes.js` → `/api/health`
- `backend/routes/authRoutes.js` → `authController.js` (`/api/auth/signup`, `/api/auth/login`, `/api/auth/me`)
- `backend/routes/matchRoutes.js` → `matchController.js`, `predictionController.js`, `chatController.js`, `aiController.js`, `adminController.simulate` (`/api/matches/*`)
- `backend/routes/adminRoutes.js` → `adminController.getAdminStatus` (`/api/admin/status`)

### Domain Services
| File | Responsibility |
|---|---|
| `backend/services/authService.js` | Input validation, duplicate email rejection (`409`), `bcryptjs` hashing (10 rounds), forced `role = 'fan'` on signup, JWT signing, user profile + prediction stats query, and env-based `bootstrapAdmin()`. |
| `backend/services/matchService.js` | Pure cricket helpers (`formatOvers`, `calculateRunRate`, `computeNextBallPosition`, `formatBallLabel`), `getMatchState()` (derived scoreboard + chase calculation), `listMatches()`, `getBallsSince()`, and `getGroundedMatchStats()` (SQL aggregations for batters, bowlers, last boundary, last wicket, over breakdown). |
| `backend/services/predictionService.js` | Bucket validation (`0-5`, `6-10`, `11+`), innings/over lock checks, duplicate prevention, `calculatePredictionPoints()`, transactional idempotent `evaluateCompletedOver()`, `getLeaderboard()`, and `getUserPredictions()`. |
| `backend/services/chatService.js` | Shared per-user sliding-window rate limiter (`5` messages / `10s`), mandatory moderation gate via `geminiService.moderateChatMessage()`, persistence into `chat_messages`, and `eventBus` broadcast. |
| `backend/services/geminiService.js` | Gemini REST client with timeout abort (`GEMINI_TIMEOUT_MS`), deterministic fallback commentary, SQL-grounded deterministic Ask the Match matcher, Gemini-backed Q&A with strict grounding prompt, and local + Gemini chat moderation. |

### Real-Time & Simulator
| File | Responsibility |
|---|---|
| `backend/simulator/ballSimulator.js` | Generates realistic weighted cricket outcomes (0, 1, 2, 3, 4, 6, wide, no-ball, wicket), manages transactional `seq` increments with `SELECT ... FOR UPDATE`, rotates batters/bowlers deterministically, handles innings break & automatic match-cycle reset, triggers prediction evaluation on completed overs, and attaches AI commentary asynchronously. |
| `backend/websocket/eventBus.js` | Thin pub/sub wrapper over Node `EventEmitter` (`setMaxListeners(500)`). |
| `backend/websocket/wsServer.js` | Attaches `WebSocketServer` at `/ws` (`maxPayload: 16 KB`), manages match-scoped subscriber rooms, `30s` ping/pong heartbeat cleanup, synchronous early-frame buffering before async init, MySQL-backed reconnect replay with gap-free/duplicate-free handoff, and routes incoming WS `chat` frames through `chatService.submitChatMessage()`. |

### Frontend (`frontend/`)
| File(s) | Purpose |
|---|---|
| `index.html`, `js/landing.js` | Homepage with compact hero, live Match Preview Board, Match Information Strip (format, venue, status, `seq`), 6-item capabilities grid, and footer. |
| `dashboard.html`, `js/dashboard.js` | Live Match Centre with broadcast masthead (batting & bowling crests, status, venue, innings, WS status, innings progress bar, active over + recent deliveries + pitch watermark), tabbed **Commentary / Scorecard / Leaderboard** (`SR`, `NOT OUT`/`OUT`, proportional run/wicket bars), **Over Prediction**, **Fan Chat**, full-width **Ask the Match** band, and **Profile Modal**. |
| `login.html`, `signup.html`, `js/auth.js` | Split editorial auth pages with inline validation, loading spinner state, error banners, and password visibility toggle. |
| `admin.html`, `js/admin.js` | Admin-only Match Operations Console displaying KPI cards, runtime/AI/DB snapshot table, and authorized simulator actions (`step`, `pause`, `resume`, `advance`, `reset`). |
| `js/api.js` | Centralized `fetch` wrapper attaching `Authorization: Bearer <token>` from `localStorage`. |
| `js/ws.js` | `KrikSocket` client with exponential backoff reconnect sending `?matchId=demo&since=${lastSeq}` automatically after the first connection. |
| `js/ui.js` | Inline SVG icon library, dynamic team monogram crest generator (`teamCode`, `renderTeamCrest`), HTML escaping, delivery badge classifier, toasts, sticky header, and password toggle helper. |
| `css/styles.css`, `css/pages.css` | Design tokens (`#0b0f14` canvas, `#101620` surfaces, `#10b981` emerald accent, `Barlow Condensed` + `Plus Jakarta Sans`), components, and responsive desktop/tablet/mobile breakpoints. |
| `assets/favicon.svg`, `manifest.json` | Geometric SVG brand icon and PWA web app manifest (`display: standalone`, `start_url: /dashboard.html`). |

---

## 3. Database Design & Relationships

Defined in [database/schema.sql](database/schema.sql) (MySQL 8, InnoDB, `utf8mb4_unicode_ci`). Contains **8 tables**:

```mermaid
erDiagram
    users ||--o{ predictions : "submits"
    users ||--o{ leaderboard : "ranks on"
    users ||--o{ chat_messages : "posts"
    matches ||--o{ innings : "has"
    matches ||--o{ balls : "records"
    matches ||--o{ predictions : "accepts"
    matches ||--o{ over_evaluations : "locks scoring"
    matches ||--o{ leaderboard : "tracks"
    matches ||--o{ chat_messages : "hosts"
    innings ||--o{ balls : "contains"
```

### Table Summary

| Table | Primary Key | Key Constraints / Indexes | Purpose |
|---|---|---|---|
| `users` | `id` (`INT AUTO_INCREMENT`) | `UNIQUE (email)`, `INDEX (role)` | Stores accounts (`name`, `email`, `password_hash`, `role ENUM('fan','admin')`). |
| `matches` | `id` (`VARCHAR(64)`) | `INDEX (status)` | Match metadata, `status ENUM('live','innings_break','completed')`, `current_innings`, `match_cycle`, `overs_limit`, `last_seq`, `result_summary`. |
| `innings` | `id` (`INT AUTO_INCREMENT`) | `UNIQUE (match_id, cycle_number, innings_number)`, `INDEX (match_id, cycle_number, status)`, FK → `matches` | Tracks each innings within a match cycle, teams, `status`, and `target_runs`. |
| `balls` | `id` (`BIGINT AUTO_INCREMENT`) | `UNIQUE (match_id, seq)`, `INDEX (match_id, seq)`, `INDEX (match_id, cycle_number, innings_number, over_number)`, batter/bowler indexes, FKs → `matches`, `innings` | Immutable ball-by-ball log: `over_number`, `ball_number`, `is_legal`, `runs` (bat), `extras`, `extra_type ENUM('none','wide','no_ball')`, `wicket`, `wicket_type`, `batter_name`, `bowler_name`, `commentary`, `commentary_source ENUM('pending','gemini','fallback')`, `created_at TIMESTAMP(3)`. |
| `predictions` | `id` (`INT AUTO_INCREMENT`) | `UNIQUE (user_id, match_id, cycle_number, innings, over_number)`, `INDEX (match_id, cycle_number, innings, over_number, status)`, FKs → `users`, `matches` | Stores user over predictions (`bucket ENUM('0-5','6-10','11+')`), `actual_runs`, `points`, `status ENUM('pending','scored')`. |
| `over_evaluations` | `id` (`INT AUTO_INCREMENT`) | `UNIQUE (match_id, cycle_number, innings, over_number)`, FK → `matches` | Guarantees each over is evaluated **at most once** inside a transaction. |
| `leaderboard` | `id` (`INT AUTO_INCREMENT`) | `UNIQUE (user_id, match_id)`, `INDEX (match_id, total_points DESC, correct_predictions DESC)`, FKs → `users`, `matches` | Materialized totals (`total_points`, `correct_predictions`, `total_predictions`) updated atomically when predictions are scored. |
| `chat_messages` | `id` (`BIGINT AUTO_INCREMENT`) | `INDEX (match_id, id)`, `INDEX (user_id, created_at)`, FKs → `users`, `matches` | Stores only moderated and approved chat messages with `TIMESTAMP(3)` precision. |

Seed data ([database/seed.sql](database/seed.sql)) creates the `demo` match (`India AI Strikers vs Royal Challengers XI`, venue `Krikbuzz Arena, Bengaluru`, `overs_limit: 5`) and initial innings 1.

---

## 4. REST API Endpoint Documentation

All `/api` routes pass through `apiLimiter` (`300 req / min`). Error responses use a consistent shape: `{ "error": "...", "code": "..." }`.

### Health

| Method | Path | Auth | Success Response |
|---|---|---|---|
| `GET` | `/api/health` | Public | `200 { "status": "ok" }` (returns `503 { "status": "error", "db": "unreachable" }` if MySQL ping fails) |

### Authentication (`/api/auth`)

| Method | Path | Auth | Limiter | Request Body | Success Response | Notable Errors |
|---|---|---|---|---|---|---|
| `POST` | `/api/auth/signup` | Public | `authLimiter` | `{ "name", "email", "password" }` | `201 { "token": "...", "user": { "id", "name", "email", "role": "fan" } }` | `400 VALIDATION_ERROR`, `409 EMAIL_EXISTS` |
| `POST` | `/api/auth/login` | Public | `authLimiter` | `{ "email", "password" }` | `200 { "token": "...", "user": { "id", "name", "email", "role" } }` | `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS` |
| `GET` | `/api/auth/me` | JWT | `apiLimiter` | — | `200 { "user": { "id", "name", "email", "role", "createdAt", "stats": { "totalPredictions", "exactPredictions", "totalPoints" } } }` | `401`, `404 USER_NOT_FOUND` |

*Note:* Any client-supplied `role` field sent to `POST /api/auth/signup` is ignored; new accounts are always saved with `role = 'fan'`.

### Matches & Scoreboard (`/api/matches`)

| Method | Path | Auth | Query / Body | Success Response |
|---|---|---|---|---|
| `GET` | `/api/matches` | Public | — | `200 { "matches": [ /* match states */ ] }` |
| `GET` | `/api/matches/:id` | Public | — | `200 { "match": { id, title, teamA, teamB, venue, status, currentInnings, matchCycle, oversLimit, lastSeq, resultSummary, scoreboard, innings, recentBalls } }` |
| `GET` | `/api/matches/:id/balls` | Public | `?since=0&limit=500` (`limit` clamped `1–1000`) | `200 { "balls": [ /* ascending by seq > since */ ] }` (`400 INVALID_SINCE` on negative/non-integer `since`) |
| `GET` | `/api/matches/:id/stats` | Public | — | `200 { match, currentInningsBatters, allBatters, allBowlers, topScorer, topWicketTaker, lastBoundary, lastWicket, overs }` |

### Predictions & Leaderboard

| Method | Path | Auth | Request Body | Success Response | Notable Errors |
|---|---|---|---|---|---|
| `POST` | `/api/matches/:id/predictions` | JWT | `{ "innings": 1\|2, "over": <int>, "bucket": "0-5"\|"6-10"\|"11+" }` | `201 { "prediction": { id, matchId, cycleNumber, innings, over, bucket, points, status } }` | `400 INVALID_INNINGS`/`INVALID_OVER`/`INVALID_BUCKET`/`OVER_OUT_OF_RANGE`, `409 MATCH_COMPLETED`/`INNINGS_LOCKED`/`PREDICTION_LOCKED`/`DUPLICATE_PREDICTION` |
| `GET` | `/api/matches/:id/predictions/me` | JWT | — | `200 { "predictions": [ /* active cycle */ ] }` | `401` |
| `GET` | `/api/matches/:id/leaderboard` | Public | — | `200 { "leaderboard": [ { rank, userId, username, totalPoints, correctPredictions, totalPredictions, updatedAt } ] }` | `404 MATCH_NOT_FOUND` |

### Fan Chat

| Method | Path | Auth | Query / Body | Success Response | Notable Errors |
|---|---|---|---|---|---|
| `GET` | `/api/matches/:id/chat` | Public | `?limit=50` (`1–200`) | `200 { "messages": [ /* chronological */ ] }` | `404 MATCH_NOT_FOUND` |
| `POST` | `/api/matches/:id/chat` | JWT | `{ "text": "..." }` (also accepts `"message"`, max 400 chars) | `201 { "message": { type: "chat", id, matchId, userId, username, role, text, createdAt, moderationSource } }` | `400 EMPTY_MESSAGE`/`MESSAGE_TOO_LONG`, `401 AUTH_REQUIRED`, `422 MESSAGE_MODERATION_FAILED`, `429 CHAT_RATE_LIMITED`, `503 MODERATION_UNAVAILABLE` |

### AI Ask the Match

| Method | Path | Auth | Limiter | Request Body | Success Response | Notable Errors |
|---|---|---|---|---|---|---|
| `POST` | `/api/matches/:id/ask` | Public | `askAiLimiter` | `{ "question": "..." }` (max 300 chars) | `200 { "answer": "...", "source": "sql_grounded"\|"gemini"\|"fallback" }` | `400 EMPTY_QUESTION`/`QUESTION_TOO_LONG`, `429 AI_RATE_LIMITED` |

### Admin Operations

| Method | Path | Auth | Request Body | Success Response | Notable Errors |
|---|---|---|---|---|---|
| `POST` | `/api/matches/:id/simulate` | JWT + `admin` | `{ "action": "step"\|"pause"\|"resume"\|"advance"\|"reset", "count": 1..10 }` (`action` defaults to `"step"`) | `200 { ok: true, action, ..., simulator, match }` | `400 INVALID_ACTION`, `401 AUTH_REQUIRED`/`INVALID_TOKEN`, `403 FORBIDDEN`, `404 MATCH_NOT_FOUND` |
| `GET` | `/api/admin/status` | JWT + `admin` | — | `200 { match, simulator, websocket: { totalClients, matchClients }, ai: { geminiConfigured, model, moderationFailClosed }, metrics: { totalUsers, totalBalls, totalPredictions, totalChatMessages } }` | `401`, `403` |

---

## 5. WebSocket Communication & Reconnection Replay

**Endpoint:** `ws://<host>:<port>/ws?matchId=demo&since=15&token=<optional_jwt>`
**Server limits:** `maxPayload: 16 KB`, `matchId` validated against `/^[a-zA-Z0-9_-]{1,64}$/`, `since` validated as non-negative integer, `30s` ping/pong heartbeat terminates dead sockets.

### Zero-Gap, Zero-Duplicate Replay Algorithm (`backend/websocket/wsServer.js`)

```mermaid
sequenceDiagram
    participant C as Client
    participant WS as MatchWebSocketServer
    participant DB as MySQL (balls)
    participant Bus as EventBus (Live)

    C->>WS: Connect /ws?matchId=demo&since=15
    Note over WS: 1. Attach ws.on('message') synchronously<br/>(buffers up to 32 early frames)
    WS->>DB: getMatchState('demo')
    WS->>WS: 2. Join room with replaying=true, lastSentSeq=15, pendingLiveBalls=[]
    WS->>C: { type: "connected", latestSeq, replayingSince: 15, ... }
    Note over WS: Drain any buffered early client frames
    par Live ball emitted during replay query
        Bus-->>WS: Ball #19
        WS->>WS: Push #19 into client.pendingLiveBalls
    and Replay query
        WS->>DB: SELECT * FROM balls WHERE match_id='demo' AND seq > 15 ORDER BY seq ASC
        DB-->>WS: Balls #16, #17, #18
    end
    WS->>C: Send #16, #17, #18 (replayed: true), lastSentSeq=18
    Note over WS: Atomic synchronous drain (no await):<br/>sort pendingLiveBalls, skip seq <= lastSentSeq
    WS->>C: Send #19 (live), lastSentSeq=19, replaying=false
    WS->>C: { type: "replay_complete", since: 15, replayedCount: 3, lastSeq: 19 }
```

### Server → Client Messages
- **`connected`**: `{ type, matchId, latestSeq, replayingSince, authenticated, clientCount, match }`
- **`ball`**: `{ type: "ball", seq, matchId, cycleNumber, innings, over, ball, isLegal, runs, extras, extraType, totalRuns, wicket, wicketType, batter, bowler, label, commentary, commentarySource, createdAt, scoreSnapshot?, replayed? }`
- **`commentary`**: `{ type: "commentary", matchId, seq, commentary, source }`
- **`chat`**: `{ type: "chat", id, matchId, userId, username, role, text, createdAt, moderationSource }`
- **`prediction_scored`**: `{ type: "prediction_scored", matchId, cycleNumber, innings, over, actualRuns, actualBucket, scoredCount, results }`
- **`match_state`**: `{ type: "match_state", matchId, action, match }`
- **`replay_complete`**: `{ type: "replay_complete", matchId, since, replayedCount, lastSeq }`
- **`auth_ok` / `pong` / `error`**: `{ type: "error", code, statusCode?, message }`

### Client → Server Messages
- `{ "type": "ping" }` → replies `{ "type": "pong", "timestamp": ... }`
- `{ "type": "auth", "token": "<jwt>" }` → authenticates an already-open socket
- `{ "type": "chat", "text": "..." }` → **always** routed through `chatService.submitChatMessage()` (identical auth, rate limit, and moderation checks as HTTP)

---

## 6. Prediction Scoring Logic

Implemented in [backend/services/predictionService.js](database/../backend/services/predictionService.js):

- **Buckets:** `0-5`, `6-10`, `11+`
- **Locking:** A prediction for `(innings, over)` is rejected with `409 PREDICTION_LOCKED` if **any** delivery row already exists for `(match_id, cycle_number, innings_number, over_number)`. Past innings return `409 INNINGS_LOCKED`.
- **Uniqueness:** Enforced both in application code and via MySQL `UNIQUE KEY uq_predictions_unique (user_id, match_id, cycle_number, innings, over_number)`.
- **Actual Over Runs:** Computed strictly as `SUM(runs + extras)` across **all** deliveries (including wides and no-balls) belonging to that over.
- **Points Matrix:**

| Predicted Bucket | Actual `0-5` | Actual `6-10` | Actual `11+` |
|---|---:|---:|---:|
| **`0-5`** | **10 pts** | 3 pts | 0 pts |
| **`6-10`** | 3 pts | **10 pts** | 3 pts |
| **`11+`** | 0 pts | 3 pts | **10 pts** |

- **Idempotent Scoring:** When the 6th legal ball of an over is persisted, `evaluateCompletedOver()` runs in a MySQL transaction:
  1. Checks `over_evaluations` with `FOR UPDATE`. If already present, returns `null` immediately.
  2. Inserts the `(match_id, cycle_number, innings, over_number, actual_runs)` lock row.
  3. Locks pending predictions (`FOR UPDATE`), writes `actual_runs`, `points`, `status = 'scored'`, and atomically upserts `leaderboard` (`total_points`, `correct_predictions`, `total_predictions`).
  4. Publishes a `prediction_scored` event to update connected leaderboards and prediction histories live.

---

## 7. Chat Moderation & Rate Limiting

Implemented in [backend/services/chatService.js](backend/services/chatService.js) and [backend/services/geminiService.js](backend/services/geminiService.js).

### Per-User Rate Limiting
- **Limit:** `5` messages per `10,000` ms (`10` seconds) per `userId`.
- **Mechanism:** In-memory sliding window map (`userMessageWindows`) shared across **both** HTTP `POST /api/matches/:id/chat` and WebSocket `{ type: "chat" }`.
- **Overflow:** Rejected with HTTP `429` (`CHAT_RATE_LIMITED`) and `details.retryAfterMs`. Idle entries are pruned opportunistically when the map exceeds 1,000 keys.

### Mandatory Moderation Pipeline
Before any chat message is persisted in `chat_messages` or broadcast on WebSocket:
1. **Local safety pre-filter (`runLocalModeration`)**: Normalizes leetspeak/repeated characters and checks regex patterns for severe profanity, hate speech/slurs, violence/threats, and scam/spam phrases. Blocked messages fail immediately without spending an AI API call.
2. **Gemini moderation (when `GEMINI_API_KEY` is configured)**: Sends a strict JSON-mode classification request returning `{"allowed": boolean, "reason": string}`.
3. **Safe Fallback / Fail-Closed behaviour**:
   - If `GEMINI_API_KEY` is missing or the API call fails and `MODERATION_FAIL_CLOSED=false` (default): falls back to `runLocalModeration` results (still blocking abusive text with HTTP `422 MESSAGE_MODERATION_FAILED`).
   - If `MODERATION_FAIL_CLOSED=true`: returns `unavailable: true` → HTTP `503 MODERATION_UNAVAILABLE`, refusing unverified messages.
4. Rejected messages are **never** inserted into MySQL and **never** broadcast.

---

## 8. AI Commentary & Ask the Match Design

Implemented in [backend/services/geminiService.js](backend/services/geminiService.js) using Node's native `fetch` against `https://generativelanguage.googleapis.com/v1beta/models/<GEMINI_MODEL>:generateContent`. The API key never leaves the backend.

### Current Operating Mode
- When `GEMINI_API_KEY` is blank in `backend/.env` (the current default), `isGeminiConfigured()` returns `false` and the server logs `Gemini AI: not set (safe fallback mode)`.

### A. Ball-by-Ball Commentary (`generateBallCommentary`)
- Runs asynchronously **after** the ball is committed and published via WebSocket so AI latency never delays live scores.
- **With Gemini:** Sends exact delivery facts JSON (`innings`, `over`, `ball`, `batter`, `bowler`, `batRuns`, `extras`, `extraType`, `totalRunsOnBall`, `isLegal`, `wicket`, `wicketType`, `currentScore`) with a strict instruction not to invent player names, events, or statistics.
- **Safe Fallback Mode (or API error):** Uses varied deterministic templates driven solely by the exact delivery fields (`WICKET!`, `Wide ball`, `No-ball`, `SIX!`, `FOUR!`, `1/2/3`, dot ball) referencing the actual batter, bowler, and dismissal type.
- Saves the line and `commentary_source` (`gemini` or `fallback`) to `balls` and broadcasts a `commentary` WebSocket event.

### B. Ask the Match (`answerMatchQuestion`)
1. Fetches real match statistics from MySQL via `matchService.getGroundedMatchStats(matchId)`.
2. **Step 1 — Deterministic SQL/JS Answers (`tryDeterministicAnswer`)**: Directly answers straightforward statistical questions without relying on LLM arithmetic:
   - Current score / overs / status
   - Current run rate & required run rate / target
   - Wickets fallen & last wicket
   - Last completed over runs & wickets
   - Last boundary (4 or 6) & total fours/sixes
   - Top scorer & top wicket-taker
   - Extras (wides / no-balls)
   - Immediately rejects unstored external questions (weather, tickets, injuries, salary, tomorrow, etc.) with:
     `"I don't have enough match data to answer that question."`
3. **Step 2 — Grounded Gemini Fallback**: For open-ended questions not matched deterministically, sends a curated JSON snapshot of verified DB facts to Gemini with a strict instruction to output `"I don't have enough match data to answer that question."` whenever data is missing. If Gemini is unconfigured or errors, returns that exact fallback message.

---

## 9. Security & Authentication

- **Password Storage:** `bcryptjs` with `10` salt rounds; plaintext passwords are never stored or returned.
- **JWT Security:** Signed with `config.jwt.secret` (`expiresIn` configurable). Production startup refuses the default dev placeholder secret.
- **Role Enforcement:** Public signup forces `role = 'fan'`. Admin routes (`POST /api/matches/:id/simulate`, `GET /api/admin/status`) enforce `authenticate` followed by `requireRole('admin')`.
- **Admin Bootstrap:** `bootstrapAdmin()` reads `ADMIN_EMAIL` / `ADMIN_PASSWORD` exclusively from environment variables — zero hardcoded admin credentials in SQL or source code.
- **SQL Injection Prevention:** All dynamic inputs use `mysql2` parameterized queries (`?` placeholders). Numeric `LIMIT` values are clamped and sanitized as integers.
- **HTTP Hardening:** `helmet` Content-Security-Policy (`script-src 'self'`, `connect-src 'self' ws: wss:`), configurable CORS, `100kb` JSON body limit, and `express-rate-limit` on `/api`, `/api/auth`, and `/api/matches/:id/ask`.
- **Secret Isolation:** `GEMINI_API_KEY`, `DB_PASSWORD`, `JWT_SECRET`, and `ADMIN_PASSWORD` remain strictly server-side; `.gitignore` excludes `.env`, `backend/.env`, and `*.env.local`.
- **XSS Prevention:** All dynamic frontend strings (names, teams, chat text, commentary, API errors) pass through `escapeHtml()` before DOM insertion.
- **Known Security Limitation:** `req.user.role` is currently read from the verified JWT payload until expiration rather than re-queried from `users` on every admin request. Re-checking the DB role (or using short-lived access tokens) is documented as a future enhancement.

---

## 10. Scalability Considerations (Redis Pub/Sub)

### Current Single-Instance Limitations
- `eventBus.js` uses an in-process `EventEmitter`, so events only reach WebSocket clients connected to the same Node.js process.
- `chatService.js` and `express-rate-limit` store rate-limit windows in process memory.
- `ballSimulator.js` runs inside the web server process via `setInterval`.

### Horizontal Scaling Architecture

```mermaid
flowchart TB
    LB["Load Balancer (NGINX / ALB, WS Upgrade)"]
    N1["Krikbuzz Node #1"]
    N2["Krikbuzz Node #2"]
    SimW["Dedicated Simulator Worker (single leader)"]
    Redis[("Redis (Pub/Sub + Rate Limits)")]
    Primary[("MySQL 8 Primary")]
    Replica[("MySQL Read Replica")]

    LB --> N1
    LB --> N2
    SimW -->|"writes balls"| Primary
    SimW -->|"PUBLISH match:demo"| Redis
    N1 <-->|"SUB/PUB match:*"| Redis
    N2 <-->|"SUB/PUB match:*"| Redis
    N1 -->|"writes"| Primary
    N2 -->|"writes"| Primary
    N1 -->|"replay / stats reads"| Replica
    N2 -->|"replay / stats reads"| Replica
```

1. **Swap `eventBus.js` to Redis Pub/Sub:** Replace `EventEmitter.emit`/`on` internals with dedicated Redis publisher and subscriber clients (e.g., `ioredis`) on channel `match:${matchId}`. Neither `wsServer.js` nor the domain services require signature changes.
2. **Load Balancer:** Place NGINX or AWS ALB in front of stateless API/WS nodes with WebSocket upgrade headers enabled.
3. **Separate Simulator Worker:** Run `ballSimulator` as a single dedicated worker (or coordinate with a Redis lock) and set `AUTO_START_SIMULATOR=false` on API nodes. MySQL `FOR UPDATE` row locks and `UNIQUE (match_id, seq)` already prevent duplicate sequence numbers.
4. **Shared Rate Limiting:** Back `chatService` sliding windows and `express-rate-limit` with Redis so limits hold globally across all instances.
5. **Database Read Offloading:** Route high-volume read endpoints (`/api/matches/:id/balls?since=...`, `/stats`, `/leaderboard`) to a MySQL read replica or short-lived Redis stream cache.

---

## 11. Testing Strategy & Verified Results

The project uses Node's built-in test runner (`node --test`).

### Unit Tests (`npm test` → `backend/tests/unit.test.js`)
No database required. **11 tests across 4 suites — verified `11 pass, 0 fail`:**
- **Cricket scoreboard & notation rules (4 tests):** `formatOvers`, `calculateRunRate`, `computeNextBallPosition`, `formatBallLabel`.
- **Prediction bucket scoring rules (2 tests):** `bucketForRuns`, `calculatePredictionPoints` (`10` exact, `3` adjacent, `0` opposite).
- **Fan chat rate limiting (2 tests):** Allows 5 messages in 10s, blocks 6th, re-allows after window slides, isolates users independently.
- **Gemini AI fallbacks, grounding & moderation (3 tests):** Fact-grounded fallback commentary (4, wicket, wide), local safety moderation (allows cricket banter, blocks profanity/threats/scams), deterministic SQL Q&A & refusal of unstored questions.

### Integration Tests (`npm run test:integration` → `backend/tests/integration.test.js`)
Requires running MySQL and configured `backend/.env`. **8 end-to-end tests:**
1. `GET /api/health returns { status: "ok" }`
2. `Signup creates a fan account (never self-assigned admin), prevents duplicates, and Login works`
3. `Blocks fan from admin simulate endpoint and allows admin` — explicitly verifies:
   - Unauthenticated → `401 AUTH_REQUIRED`
   - Forged JWT claiming `role: 'admin'` signed with wrong secret → `401 INVALID_TOKEN`
   - Logged-in `fan` → `403 FORBIDDEN`
   - Logged-in `admin` → `200 { ok: true }`
4. `Replays missed balls strictly in order without gaps or duplicates on WS reconnect` (REST + WS `?since=N` + live ball transition)
5. `Broadcasts a live ball to 50 simultaneous WebSocket clients within 1 second`
6. `Enforces prediction submission, duplicate blocking, idempotent scoring, and leaderboard`
7. `Moderates chat (HTTP 422), enforces rate limit (429), and blocks unmoderated WS chat`
8. `Answers grounded Ask the Match questions from MySQL stats`

### Operational Test Note
- With the port `3000` live server **stopped**, all **8/8 integration tests pass**.
- If the live server (`npm start`) is left running during `npm run test:integration`, its 3-second simulator writes concurrently to the shared `demo` match row and can cause timing races in tests 5 and 8 (e.g., an innings transition or an extra run bowled mid-test). Stop port `3000` when running deterministic integration suites, then restart `npm start` afterward.
