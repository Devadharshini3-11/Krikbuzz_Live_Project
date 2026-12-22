# Krikbuzz Live

**Real-Time Cricket Match Centre with AI** — built for the **India AI Open for Work** Full Stack Developer challenge (Round 2).

Krikbuzz Live is a complete, database-backed, real-time cricket match centre powered by **Node.js, Express, MySQL 8, native WebSockets (`ws`), JWT authentication, optional Google Gemini AI**, and a responsive **HTML5, CSS3, and Vanilla JavaScript** frontend (no frontend frameworks).

> **AI Configuration Note:** Google Gemini integration is **optional**. When `GEMINI_API_KEY` is left blank (the current default setup in `backend/.env`), Krikbuzz Live runs in **Safe Fallback Mode** using deterministic fact-grounded commentary, SQL-backed Ask the Match answers, and local rule-based chat moderation — with zero interruption to the live scoreboard or real-time features.

---

## Table of Contents

- [Problem Statement](#problem-statement)
- [Project Objectives](#project-objectives)
- [Key Features (M1–M7)](#key-features-m1m7)
- [Technology Stack](#technology-stack)
- [Screenshots](#screenshots)
- [Project Structure](#project-structure)
- [Installation & Setup](#installation--setup)
- [Environment Variable Configuration](#environment-variable-configuration)
- [Running the Application](#running-the-application)
- [Running Automated Tests](#running-automated-tests)
- [Demo Walkthrough Instructions](#demo-walkthrough-instructions)
- [Detailed Technical Documentation](#detailed-technical-documentation)
- [Future Enhancements](#future-enhancements)

---

## Problem Statement

Cricket fans expect live scores, commentary, and interactive community features to stay synchronized within a second — even across unreliable mobile connections where disconnects frequently happen. At the same time, AI features in sports applications must remain **factually grounded** in real match data rather than inventing statistics or delaying live score updates, and fan chat requires strict rate limiting and moderation across both HTTP and WebSocket channels.

## Project Objectives

1. Deliver an **always-live demo cricket match** (`matchId: "demo"`) with realistic cricket scoring rules derived directly from persisted delivery records in MySQL.
2. Broadcast every ball over **native WebSockets** with strictly increasing sequence numbers and **gap-free, duplicate-free reconnect replay** backed by MySQL.
3. Enforce **server-side authentication and role-based access control** (`fan` vs `admin`) with `bcryptjs` password hashing, signed JWTs, and environment-based admin bootstrap.
4. Engage fans with **pre-over run predictions**, idempotent transactional scoring, real-time leaderboards, and a moderated live chat room.
5. Integrate **Google Gemini AI** safely on the backend for commentary, grounded Q&A, and chat moderation — with deterministic fallback behaviour whenever an API key is absent or unavailable.
6. Provide a polished, responsive, **dark sports-broadcast UI** built purely with HTML5, CSS3, and JavaScript.

---

## Key Features (M1–M7)

| Module | Feature | Implementation Highlights |
|---|---|---|
| **M1** | **Authentication & RBAC** | Signup/login with `bcryptjs` (10 rounds) and JWT (`{ token, user: { id, name, email, role } }`). Public signup always assigns `role = 'fan'`. Server-side `authenticate` + `requireRole('admin')` middleware protects admin routes. Admin account is bootstrapped from env vars. |
| **M2** | **Live Cricket Scoreboard & Simulator** | Continuous simulator (`ballSimulator.js`) generates a delivery every 3 seconds (configurable) with legal balls, wides, no-balls, wickets, overs in cricket notation (e.g., `15.3`), run rate, chase target/RRR, innings breaks, and automatic cycle restarts while keeping `seq` strictly increasing forever. |
| **M3** | **Real-Time WebSocket & Replay** | Native `ws` server at `/ws?matchId=demo&since=N`. Supports multiple concurrent clients, match-scoped rooms, heartbeat cleanup, early-frame buffering before async init, and MySQL-backed reconnect replay that transitions atomically to live broadcasts without gaps or duplicates. |
| **M4** | **Predictions & Leaderboard** | Authenticated fans predict upcoming over runs (`0-5`, `6-10`, `11+`). Predictions lock when the target over starts and reject duplicates (`409`). Completed overs are scored transactionally and idempotently via `over_evaluations` (`10` pts exact, `3` pts adjacent, `0` pts miss) and update `leaderboard`. |
| **M5** | **Fan Chat, Rate Limiting & Moderation** | Match-scoped real-time chat persisted in MySQL with username and timestamp. Shared per-user sliding-window limiter (`5` messages per `10s` → HTTP `429`) and mandatory moderation (`HTTP 422` / WS `error` with `statusCode: 422`) enforced identically on both HTTP and WebSocket paths. |
| **M6** | **AI Features & Safe Fallback Mode** | Backend-only Gemini REST API service (`geminiService.js`) for: (a) non-blocking ball-by-ball commentary, (b) SQL-grounded **Ask the Match** Q&A, and (c) chat moderation. Safely falls back to deterministic logic when `GEMINI_API_KEY` is not set (or fails closed with `503` when `MODERATION_FAIL_CLOSED=true`). |
| **M7** | **Admin Operations Console & Broadcast UI** | Protected `admin.html` console with live KPIs (score, simulator state, WS clients, registered fans, AI mode), DB/runtime snapshot, and authorized actions (`step`, `pause`, `resume`, `advance`, `reset`). Responsive dark navy/charcoal UI with dynamic team crests, innings progress bar, delivery color legend, password visibility toggles, profile modal, and PWA manifest (`manifest.json`). |

---

## Technology Stack

### Backend
- **Runtime & Framework:** Node.js (`>=18.0.0`), Express.js (`^4.21.2`)
- **Database:** MySQL 8+ via `mysql2` (`^3.12.0`, parameterized prepared statements + transactions)
- **Real-Time:** Native WebSocket via `ws` (`^8.18.0`) with modular in-process `EventEmitter` pub/sub (`eventBus.js`)
- **Auth & Security:** `jsonwebtoken` (`^9.0.2`), `bcryptjs` (`^2.4.3`), `helmet` (`^8.0.0`), `cors` (`^2.8.5`), `express-rate-limit` (`^7.5.0`)
- **Configuration:** `dotenv` (`^16.4.7`)
- **AI Provider (Optional):** Google Gemini REST API via Node's built-in `fetch` (uses Safe Fallback Mode when `GEMINI_API_KEY` is omitted)
- **Testing:** Node.js built-in test runner (`node --test`)

### Frontend
- **Core:** Plain HTML5, CSS3 (CSS custom properties, CSS Grid/Flexbox), Vanilla JavaScript (ES6+)
- **Typography & Assets:** `Barlow Condensed` & `Plus Jakarta Sans` (Google Fonts), custom inline SVG icons, geometric SVG favicon, PWA web manifest

---

## Screenshots

### 1. Landing Page & Live Match Preview
![Krikbuzz Live Landing Page and Live Match Preview](docs/screenshots/live_Dashboard.png)
*Homepage featuring the broadcast hero, real-time match preview scoreboard, sequence pointer, recent deliveries, and match information strip (`index.html`).*

### 2. Live Match Centre Scoreboard
![Krikbuzz Live Scoreboard Masthead](docs/screenshots/user_dashboard.png)
*Authenticated fan view of the live scoreboard masthead with dynamic team crests, innings progress bar, chase target & required run rate, key metrics, current over strip, and delivery legend (`dashboard.html`).*

### 3. Leaderboard & Over Prediction Console
![Leaderboard and Over Prediction](docs/screenshots/scorecard-leaderboard.png)
*Real-time prediction leaderboard paired with the Over Prediction console (`0-5`, `6-10`, `11+` run buckets) showing exact and adjacent scoring rules.*

### 4. Ball-by-Ball Commentary, Fan Chat & Ask the Match
![Commentary, Fan Chat and Ask the Match](docs/screenshots/chats-ai.png)
*Live ball-by-ball commentary feed alongside the moderated Fan Chat room and full-width SQL-grounded Ask the Match AI assistant with quick-question prompts.*

### 5. Admin Match Operations Console
![Admin Match Operations Console](docs/screenshots/Admin_dashboard.png)
*Role-protected admin console showing authorized simulation controls, live KPIs (match score, simulator state, WebSocket clients, registered fans, AI Safe Fallback Mode), and database snapshot (`admin.html`).*

### 6. Mobile Responsive View
![Mobile Responsive Live Match Centre](docs/screenshots/mobile-view.png)
*Responsive mobile layout of the Live Match Centre displaying stacked team crests, tabular scoreboard, overs progress track, metrics strip, and recent deliveries.*

---

## Project Structure

```text
Krikbuzz_Live_Project/
├── backend/
│   ├── config/
│   │   └── env.js                  # dotenv loading & centralized config
│   ├── controllers/
│   │   ├── adminController.js      # Simulate actions & admin status snapshot
│   │   ├── aiController.js         # Ask the Match handler
│   │   ├── authController.js       # Signup, login, and profile handlers
│   │   ├── chatController.js       # Recent chat & moderated submission handlers
│   │   ├── matchController.js      # Matches, state, balls replay, stats handlers
│   │   └── predictionController.js # Submit prediction, my predictions, leaderboard
│   ├── middleware/
│   │   ├── auth.js                 # JWT authenticate, optionalAuth, requireRole
│   │   ├── errorHandler.js         # AppError, 404 handler, centralized error handler
│   │   └── rateLimiter.js          # HTTP rate limiters (api, auth, askAi)
│   ├── routes/
│   │   ├── adminRoutes.js          # /api/admin/*
│   │   ├── authRoutes.js           # /api/auth/*
│   │   ├── healthRoutes.js         # /api/health
│   │   └── matchRoutes.js          # /api/matches/*
│   ├── services/
│   │   ├── authService.js          # Hashing, JWT signing, profile, admin bootstrap
│   │   ├── chatService.js          # 5/10s user limiter, moderation gate, MySQL chat
│   │   ├── geminiService.js        # Gemini API client + Safe Fallback Mode logic
│   │   ├── matchService.js         # Derived scoreboards, replay queries, SQL stats
│   │   └── predictionService.js    # Bucket rules, lock checks, idempotent evaluation
│   ├── simulator/
│   │   └── ballSimulator.js        # Always-live demo match ball generator & lifecycle
│   ├── tests/
│   │   ├── integration.test.js     # End-to-end API, WS, RBAC, chat & AI tests
│   │   └── unit.test.js            # Pure cricket, scoring, limiter & fallback tests
│   ├── websocket/
│   │   ├── eventBus.js             # Pub/Sub abstraction (Redis-ready)
│   │   └── wsServer.js             # Native ws server with replay & early-frame buffer
│   ├── .env.example                # Safe environment variable template
│   ├── db.js                       # mysql2 pool, transactions & schema/seed bootstrap
│   └── server.js                   # Express app, Helmet CSP, static assets, HTTP + WS
├── database/
│   ├── init.js                     # CLI database & admin initializer
│   ├── schema.sql                  # MySQL 8 schema (8 tables, FKs, unique keys, indexes)
│   └── seed.sql                    # Demo match & initial innings seed
├── docs/
│   └── README.md                   # Complete technical & architecture documentation
├── frontend/
│   ├── assets/favicon.svg          # Brand icon
│   ├── css/
│   │   ├── pages.css               # Page layouts & responsive breakpoints
│   │   └── styles.css              # Design tokens, shared components & theme
│   ├── js/
│   │   ├── admin.js                # Admin console controller
│   │   ├── api.js                  # REST API wrapper & JWT session storage
│   │   ├── auth.js                 # Login & signup handlers
│   │   ├── dashboard.js            # Live scoreboard, feed, predictions, chat, AI
│   │   ├── landing.js              # Homepage live preview & info strip
│   │   ├── ui.js                   # SVG icons, crests, toasts, header, password toggle
│   │   └── ws.js                   # Auto-reconnecting WS client (?since=lastSeq)
│   ├── admin.html                  # Admin Match Operations Console
│   ├── dashboard.html              # Live Match Centre
│   ├── index.html                  # Homepage / Live Preview
│   ├── login.html                  # Fan / Admin login
│   ├── manifest.json               # PWA web app manifest
│   └── signup.html                 # Fan registration
├── .gitignore
├── package.json
└── README.md
```

---

## Installation & Setup

### Prerequisites
- **Node.js** `18.0.0` or higher
- **MySQL Server** `8.0` or higher running locally (default `127.0.0.1:3306`)
- *(Optional)* A **Google Gemini API key** to enable live LLM commentary, nuanced Ask the Match responses, and Gemini chat moderation

### Steps

1. **Install dependencies** from the project root:
   ```bash
   npm install
   ```

2. **Create your environment file** by copying the template (never commit `.env` to Git):
   ```powershell
   copy backend\.env.example backend\.env
   ```
   *(The loader checks `backend/.env` first, then falls back to a root `.env` file if present.)*

3. **Fill in your values** in `backend/.env` — see [Environment Variable Configuration](#environment-variable-configuration).

4. **Initialize the MySQL database, schema, seed match, and admin account:**
   ```bash
   npm run db:init
   ```
   *(Running `npm start` also runs idempotent schema initialization and admin bootstrap automatically.)*

---

## Environment Variable Configuration

All variables are defined in [backend/.env.example](backend/.env.example) and parsed by [backend/config/env.js](backend/config/env.js). Never hardcode real credentials in source files or frontend code.

| Variable | Default | Required | Purpose |
|---|---|---|---|
| `NODE_ENV` | `development` | No | Runtime mode (`production` enforces non-default `JWT_SECRET`) |
| `PORT` | `3000` | No | HTTP & WebSocket server port |
| `HOST` | `0.0.0.0` | No | Bind interface |
| `CORS_ORIGIN` | `*` | No | Comma-separated allowed origins (template sets `http://localhost:3000`) |
| `DB_HOST` | `127.0.0.1` | Yes | MySQL host |
| `DB_PORT` | `3306` | No | MySQL port |
| `DB_USER` | `root` | Yes | MySQL username |
| `DB_PASSWORD` | `""` | Yes | MySQL password (set in your local `.env`) |
| `DB_NAME` | `krikbuzz_live` | No | Target MySQL database name |
| `DB_CONNECTION_LIMIT` | `15` | No | `mysql2` connection pool size |
| `JWT_SECRET` | dev fallback | Prod | Secret key for signing/verifying JWTs (use 32+ random characters in production) |
| `JWT_EXPIRES_IN` | `24h` | No | JWT lifetime |
| `ADMIN_NAME` | `Match Admin` | No | Display name for bootstrapped admin |
| `ADMIN_EMAIL` | `""` | Recommended | Email for env-based admin bootstrap |
| `ADMIN_PASSWORD` | `""` | Recommended | Password for env-based admin bootstrap (hashed with `bcryptjs` on creation) |
| `GEMINI_API_KEY` | `""` | Optional | Google Gemini API key. Leave blank to run in **Safe Fallback Mode** |
| `GEMINI_MODEL` | `gemini-2.0-flash` | No | Gemini model name used for REST calls |
| `GEMINI_TIMEOUT_MS` | `8000` | No | Timeout per Gemini HTTP call (ms) |
| `MODERATION_FAIL_CLOSED` | `false` | No | If `true`, returns HTTP `503` when Gemini moderation is unavailable; if `false`, applies local keyword/pattern moderation |
| `DEMO_MATCH_ID` | `demo` | No | Match ID controlled by the live simulator |
| `DEMO_BALL_INTERVAL_MS` | `3000` | No | Simulator interval between deliveries (minimum `1000` ms) |
| `DEMO_OVERS_PER_INNINGS` | `5` | No | Overs per innings (clamped between `1` and `50`) |
| `DEMO_INNINGS_BREAK_MS` | `6000` | No | Delay before automatically starting 2nd innings (ms) |
| `DEMO_MATCH_RESET_MS` | `8000` | No | Delay before automatically starting next match cycle (ms) |
| `AUTO_START_SIMULATOR` | `true` | No | Automatically start the demo match simulator on server boot |

---

## Running the Application

```bash
# Production / standard start
npm start

# Development auto-reload (Node watch mode)
npm run dev
```

Once running, open:
- **Homepage (Live Preview):** `http://localhost:3000/`
- **Live Match Centre:** `http://localhost:3000/dashboard.html`
- **Fan Login:** `http://localhost:3000/login.html`
- **Fan Sign Up:** `http://localhost:3000/signup.html`
- **Admin Operations Console:** `http://localhost:3000/admin.html`
- **Health Check:** `http://localhost:3000/api/health`
- **WebSocket Endpoint:** `ws://localhost:3000/ws?matchId=demo&since=0`

---

## Running Automated Tests

```bash
# Unit tests (no MySQL connection required)
npm test

# End-to-end integration tests (requires running MySQL + configured backend/.env)
npm run test:integration

# Run both unit and integration suites
npm run test:all
```

> **Important:** Stop any running `npm start` instance on port `3000` before executing `npm run test:integration`. Both the live server simulator and the integration suite operate on the `demo` match row in MySQL, so running them concurrently can cause ball-count or innings-transition races during deterministic assertions.

**Verified Test Suites:**
- **`npm test` (`backend/tests/unit.test.js`)** — **11/11 passing**: overs notation, run rate math, over/ball positioning, delivery labels, prediction bucket mapping & scoring, 5-per-10s rate limiter, fallback commentary, local moderation, and SQL-grounded Ask the Match rules.
- **`npm run test:integration` (`backend/tests/integration.test.js`)** — **8/8 passing** (when the live server on port `3000` is stopped): health check, signup/duplicate/login & privilege-escalation prevention, RBAC on `POST /api/matches/demo/simulate` (`401 AUTH_REQUIRED`, forged JWT `401 INVALID_TOKEN`, fan `403 FORBIDDEN`, admin `200`), reconnect replay without gaps/duplicates, **50 simultaneous WebSocket clients receiving a live ball within 1 second**, prediction locking & idempotent scoring, chat moderation (`422` HTTP + WS parity) & rate limiting (`429`), and grounded Ask the Match responses.

---

## Demo Walkthrough Instructions

1. **Start MySQL** and run `npm start`. Confirm the console prints `Krikbuzz Live Server Running` and either `Gemini AI: enabled (...)` or `Gemini AI: not set (safe fallback mode)`.
2. **Homepage (`/`):** Observe the live Match Preview Board and Match Information Strip updating every 3 seconds with team crests, score, overs, CRR, recent deliveries, and `seq #`.
3. **Sign Up (`/signup.html`):** Create a new fan account. Public signup always assigns the `fan` role.
4. **Live Match Centre (`/dashboard.html`):**
   - Watch the scoreboard, innings progress track, active over strip, recent deliveries, and ball-by-ball commentary update automatically over WebSocket (`WS LIVE` badge).
   - Switch to **Scorecard** to inspect batting (`SR`, `NOT OUT`/`OUT`, proportional run bars) and bowling figures (`O`, `R`, `W`, `Econ`, wicket bars).
   - Submit an **Over Prediction** (`0-5`, `6-10`, or `11+`) for the next unlocked over; wait for that over to finish and watch points post automatically to **Leaderboard**.
   - Send messages in **Fan Chat** — test sending >5 messages within 10 seconds to observe the `429` rate-limit message, or send abusive text to observe `422` moderation blocking.
   - Try **Ask the Match** quick prompts (*Current score*, *Top scorer*, *Last over runs*, *Last boundary*, *Run rate*) and an out-of-scope question (e.g., *What is the weather tomorrow?*) to confirm it replies `"I don't have enough match data to answer that question."`.
   - Click your name chip in the header to open the **Fan Profile** modal with total points and prediction accuracy.
5. **Admin Console (`/admin.html`):** Log in using your configured `ADMIN_EMAIL` / `ADMIN_PASSWORD` to monitor simulator status, connected WebSocket clients, AI mode, and database activity, and trigger authorized simulation controls (`Generate 1 Ball`, `Simulate 6 Balls`, `Pause`/`Resume`, `Advance Break / Cycle`, `Start Fresh Cycle`).
6. **Reconnect Replay Check:** Temporarily toggle browser DevTools Network offline for ~10 seconds on `/dashboard.html`, then reconnect. The client reconnects with `?matchId=demo&since=<lastSeq>` and replays every missed delivery in order before resuming live updates.

---

## Detailed Technical Documentation

See **[docs/README.md](docs/README.md)** for the full engineering reference covering:
- System architecture & Mermaid diagrams
- Backend, simulator, WebSocket, and frontend module breakdown
- Complete MySQL schema, constraints, indexes & ER diagram
- Full REST API contract & error codes
- WebSocket protocol, early-frame buffering & zero-gap replay algorithm
- Prediction locking & idempotent transactional scoring
- Chat rate limiting & mandatory moderation pipeline
- Gemini AI integration & Safe Fallback Mode
- Security & RBAC posture
- Horizontal scaling path with Redis Pub/Sub & load balancers
- Testing strategy

---

## Future Enhancements

- Replace in-process `eventBus.js` with **Redis Pub/Sub** and move the chat rate limiter to Redis for multi-instance horizontal scaling.
- Add **real-time DB role re-validation** (or short-lived access tokens + refresh tokens) so role downgrades take effect immediately without waiting for JWT expiry.
- Support **multiple concurrent matches** in the UI with a match selector synced to `GET /api/matches`.
- Add **service worker caching** for full offline PWA scorecard viewing alongside the existing `manifest.json`.
- Add browser **wicket push notifications**, **AI innings highlight summaries**, and **voice-based Ask the Match** input.
