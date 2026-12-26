'use strict';

/**
 * End-to-end integration tests for Krikbuzz Live (requires running MySQL & configured .env).
 * Tests:
 *  - GET /api/health
 *  - Signup, duplicate email rejection, login, server-enforced fan role, admin RBAC
 *  - Ball generation, strict seq ordering, GET /api/matches/demo/balls?since=...
 *  - WebSocket reconnect replay (/ws?matchId=demo&since=N) with zero gaps/duplicates
 *  - 50 simultaneous WebSocket clients receiving a live ball within 1 second
 *  - Prediction submission, lock enforcement, duplicate rejection, idempotent scoring & leaderboard
 *  - Chat moderation (HTTP 422), WS moderation parity, and rate limiting (5 msgs / 10s -> 429)
 *  - Ask the Match grounded SQL answer & out-of-scope refusal
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const WebSocket = require('ws');

const config = require('../config/env');
const db = require('../db');
const authService = require('../services/authService');
const ballSimulator = require('../simulator/ballSimulator');
const predictionService = require('../services/predictionService');
const chatService = require('../services/chatService');
const eventBus = require('../websocket/eventBus');
const wsServer = require('../websocket/wsServer');
const { createApp } = require('../server');

let server;
let baseUrl;
let wsBaseUrl;
let fanToken;
let fanUser;
let adminToken;
const uniqueSuffix = Date.now();
const testFanEmail = `fan_${uniqueSuffix}@example.com`;
const testAdminEmail = `admin_${uniqueSuffix}@example.com`;

async function httpJson(method, path, body = null, token = null) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const activeSockets = new Set();

function closeWs(ws) {
  return new Promise((resolve) => {
    if (!ws || ws.readyState === WebSocket.CLOSED) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { ws.terminate(); } catch (_err) { /* ignore */ }
      resolve();
    }, 500);
    if (typeof timer.unref === 'function') timer.unref();

    ws.once('close', () => {
      clearTimeout(timer);
      activeSockets.delete(ws);
      resolve();
    });
    try {
      ws.close();
    } catch (_err) {
      clearTimeout(timer);
      activeSockets.delete(ws);
      resolve();
    }
  });
}

function openWs(query) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws?${query}`);
    activeSockets.add(ws);
    const messages = [];
    ws.on('message', (raw) => {
      messages.push(JSON.parse(raw.toString('utf8')));
    });
    ws.on('close', () => {
      activeSockets.delete(ws);
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', (err) => {
      activeSockets.delete(ws);
      reject(err);
    });
  });
}

function waitForWsMessage(ws, messages, predicate, timeoutMs = 15000, label = 'matching WebSocket message') {
  const existing = messages.find(predicate);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.off('message', onMsg);
      reject(new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`));
    }, timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    function onMsg(raw) {
      const msg = JSON.parse(raw.toString('utf8'));
      if (predicate(msg)) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(msg);
      }
    }

    ws.on('message', onMsg);
  });
}

describe('Krikbuzz Live End-to-End Integration', () => {
  before(async () => {
    await db.ensureDatabaseExists();

    // Seed temporary admin user for test
    const bcrypt = require('bcryptjs');
    const hash = await bcrypt.hash('AdminPass123!', 10);
    const res = await db.query(
      'INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)',
      ['Test Admin', testAdminEmail, hash, 'admin']
    );
    adminToken = authService.signToken({
      id: res.insertId,
      name: 'Test Admin',
      email: testAdminEmail,
      role: 'admin',
    });

    const app = createApp();
    server = http.createServer(app);
    wsServer.attach(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  after(async () => {
    ballSimulator.stopAll();
    await Promise.all(Array.from(activeSockets).map((ws) => closeWs(ws)));
    wsServer.close();
    if (server) {
      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
      await new Promise((resolve) => server.close(resolve));
    }
    // Clean up test users
    await db.query('DELETE FROM users WHERE email IN (?, ?)', [testFanEmail, testAdminEmail]).catch(() => {});
    await db.closePool();
  });

  it('GET /api/health returns { status: "ok" }', async () => {
    const res = await httpJson('GET', '/api/health');
    assert.equal(res.status, 200);
    assert.deepEqual(res.data, { status: 'ok' });
  });

  it('Signup creates a fan account (never self-assigned admin), prevents duplicates, and Login works', async () => {
    const signup = await httpJson('POST', '/api/auth/signup', {
      name: 'Test Fan',
      email: testFanEmail,
      password: 'password123',
      role: 'admin', // Attempt privilege escalation — must be ignored!
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'fan');
    assert.equal(signup.data.user.email, testFanEmail);

    fanToken = signup.data.token;
    fanUser = signup.data.user;

    const dup = await httpJson('POST', '/api/auth/signup', {
      name: 'Test Fan 2',
      email: testFanEmail,
      password: 'password123',
    });
    assert.equal(dup.status, 409);

    const login = await httpJson('POST', '/api/auth/login', {
      email: testFanEmail,
      password: 'password123',
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);
    assert.equal(login.data.user.id, fanUser.id);
  });

  it('Blocks fan from admin simulate endpoint and allows admin', async () => {
    const jwt = require('jsonwebtoken');
    const unauth = await httpJson('POST', '/api/matches/demo/simulate', { action: 'step' });
    assert.equal(unauth.status, 401);
    assert.equal(unauth.data.code, 'AUTH_REQUIRED');

    const forgedAdminToken = jwt.sign(
      { sub: fanUser.id, name: fanUser.name, email: fanUser.email, role: 'admin' },
      'wrong-secret-key'
    );
    const withForgedToken = await httpJson(
      'POST',
      '/api/matches/demo/simulate',
      { action: 'step' },
      forgedAdminToken
    );
    assert.equal(withForgedToken.status, 401);
    assert.equal(withForgedToken.data.code, 'INVALID_TOKEN');

    const asFan = await httpJson('POST', '/api/matches/demo/simulate', { action: 'step' }, fanToken);
    assert.equal(asFan.status, 403);
    assert.equal(asFan.data.code, 'FORBIDDEN');

    const asAdmin = await httpJson('POST', '/api/matches/demo/simulate', { action: 'step', count: 1 }, adminToken);
    assert.equal(asAdmin.status, 200);
    assert.equal(asAdmin.data.ok, true);
  });

  it('Replays missed balls strictly in order without gaps or duplicates on WS reconnect', async () => {
    // Reset to a fresh cycle while keeping seq increasing
    const beforeReset = await httpJson('GET', '/api/matches/demo');
    const baselineSeq = beforeReset.data.match.lastSeq;

    // Generate 3 balls while disconnected
    const b1 = await ballSimulator.step('demo', { forceAdvanceIfPaused: true, forcedOutcome: { runs: 1, extras: 0, extraType: 'none', wicket: false, wicketType: null } });
    const b2 = await ballSimulator.step('demo', { forceAdvanceIfPaused: true, forcedOutcome: { runs: 4, extras: 0, extraType: 'none', wicket: false, wicketType: null } });
    const b3 = await ballSimulator.step('demo', { forceAdvanceIfPaused: true, forcedOutcome: { runs: 2, extras: 0, extraType: 'none', wicket: false, wicketType: null } });

    assert.ok(b1.seq > baselineSeq);
    assert.equal(b2.seq, b1.seq + 1);
    assert.equal(b3.seq, b2.seq + 1);

    // REST replay check
    const restReplay = await httpJson('GET', `/api/matches/demo/balls?since=${baselineSeq}`);
    assert.equal(restReplay.status, 200);
    const restSeqs = restReplay.data.balls.map((b) => b.seq);
    assert.deepEqual(restSeqs, [b1.seq, b2.seq, b3.seq]);

    // WebSocket reconnect replay check
    const { ws, messages } = await openWs(`matchId=demo&since=${baselineSeq}`);
    try {
      // Wait for MySQL replay to complete and transition to live mode
      await waitForWsMessage(
        ws,
        messages,
        (m) => m.type === 'replay_complete',
        20000,
        'replay_complete'
      );

      // Now generate a live ball while connected
      const b4 = await ballSimulator.step('demo', { forceAdvanceIfPaused: true, forcedOutcome: { runs: 6, extras: 0, extraType: 'none', wicket: false, wicketType: null } });
      await waitForWsMessage(
        ws,
        messages,
        (m) => m.type === 'ball' && m.seq === b4.seq,
        10000,
        `live ball #${b4.seq}`
      );

      const ballMsgs = messages.filter((m) => m.type === 'ball').map((m) => m.seq);
      assert.deepEqual(ballMsgs, [b1.seq, b2.seq, b3.seq, b4.seq]);
    } finally {
      await closeWs(ws);
    }
  });

  it('Broadcasts a live ball to 50 simultaneous WebSocket clients within 1 second', async () => {
    const clients = [];
    const received = new Map();
    let publishedAt = 0;

    try {
      // Open all 50 clients simultaneously and wait for server registration ('connected')
      await Promise.all(
        Array.from({ length: 50 }, (_, i) =>
          openWs('matchId=demo').then(async ({ ws, messages }) => {
            clients.push(ws);
            ws.on('message', (raw) => {
              const msg = JSON.parse(raw.toString('utf8'));
              if (msg.type === 'ball') {
                received.set(i, { seq: msg.seq, time: Date.now() });
              }
            });
            await waitForWsMessage(
              ws,
              messages,
              (m) => m.type === 'connected',
              25000,
              `connected handshake for client ${i}`
            );
          })
        )
      );

      // Capture exact timestamp when the ball is published to the room
      const unsub = eventBus.subscribe('match:demo', (evt) => {
        if (evt && evt.type === 'ball' && publishedAt === 0) {
          publishedAt = Date.now();
        }
      });

      let sentBall;
      try {
        sentBall = await ballSimulator.step('demo', { forceAdvanceIfPaused: true });
      } finally {
        unsub();
      }
      assert.ok(sentBall && typeof sentBall.seq === 'number', 'Expected simulator to generate a live ball');

      // Allow up to 1s from publish for all 50 clients to receive the ball
      const deadline = publishedAt + 1000;
      while (Date.now() < deadline) {
        if (received.size === 50) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      let deliveredCount = 0;
      for (let i = 0; i < 50; i += 1) {
        const rec = received.get(i);
        if (rec && rec.seq === sentBall.seq && rec.time - publishedAt <= 1000) {
          deliveredCount += 1;
        }
      }

      assert.equal(deliveredCount, 50, `Expected all 50 clients to receive ball #${sentBall.seq} within 1s, got ${deliveredCount}`);
    } finally {
      await Promise.all(clients.map((ws) => closeWs(ws)));
    }
  });

  it('Enforces prediction submission, duplicate blocking, idempotent scoring, and leaderboard', async () => {
    const reset = await httpJson('POST', '/api/matches/demo/simulate', { action: 'reset' }, adminToken);
    assert.equal(reset.status, 200);
    const cycle = reset.data.match.matchCycle;

    // Submit prediction for Innings 1, Over 1 -> bucket '6-10'
    const pred = await httpJson(
      'POST',
      '/api/matches/demo/predictions',
      { innings: 1, over: 1, bucket: '6-10' },
      fanToken
    );
    assert.equal(pred.status, 201);

    // Duplicate prediction rejected
    const dup = await httpJson(
      'POST',
      '/api/matches/demo/predictions',
      { innings: 1, over: 1, bucket: '0-5' },
      fanToken
    );
    assert.equal(dup.status, 409);

    // Bowl 6 legal deliveries totalling 8 runs (exact match for 6-10 -> 10 pts)
    const runsPlan = [1, 2, 0, 4, 1, 0];
    for (const runs of runsPlan) {
      await ballSimulator.step('demo', {
        forceAdvanceIfPaused: true,
        forcedOutcome: { runs, extras: 0, extraType: 'none', wicket: false, wicketType: null },
      });
    }

    // Over 1 is now locked
    const latePred = await httpJson(
      'POST',
      '/api/matches/demo/predictions',
      { innings: 1, over: 1, bucket: '11+' },
      fanToken
    );
    assert.equal(latePred.status, 409);

    // Wait briefly for async evaluation and call again to verify idempotency
    await new Promise((resolve) => setTimeout(resolve, 300));
    const reEval = await predictionService.evaluateCompletedOver({
      matchId: 'demo',
      cycleNumber: cycle,
      inningsNumber: 1,
      overNumber: 1,
    });
    assert.equal(reEval, null, 'Duplicate over evaluation must be skipped idempotently');

    const lb = await httpJson('GET', '/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    const fanEntry = lb.data.leaderboard.find((r) => r.userId === fanUser.id);
    assert.ok(fanEntry);
    assert.equal(fanEntry.totalPoints, 10);
  });

  it('Moderates chat (HTTP 422), enforces rate limit (429), and blocks unmoderated WS chat', async () => {
    chatService.resetRateLimits();

    const abusive = await httpJson(
      'POST',
      '/api/matches/demo/chat',
      { text: 'You are a fucking idiot' },
      fanToken
    );
    assert.equal(abusive.status, 422);

    // Ensure WS also enforces moderation (and never broadcasts rejected text)
    const { ws, messages } = await openWs(`matchId=demo&token=${encodeURIComponent(fanToken)}`);
    try {
      ws.send(JSON.stringify({ type: 'chat', text: 'I will kill you' }));
      const errMsg = await waitForWsMessage(
        ws,
        messages,
        (m) => m.type === 'error' && m.statusCode === 422,
        20000,
        'WebSocket 422 moderation error'
      );
      assert.ok(errMsg, 'Expected WebSocket chat moderation to reject abusive text with 422');
      const leaked = messages.find((m) => m.type === 'chat' && m.text === 'I will kill you');
      assert.equal(leaked, undefined, 'Abusive WebSocket chat message must never be broadcast');
    } finally {
      await closeWs(ws);
    }

    // Reset rate limits and send 5 valid messages, then confirm 6th gets 429
    chatService.resetRateLimits();
    for (let i = 1; i <= 5; i += 1) {
      const ok = await httpJson('POST', '/api/matches/demo/chat', { text: `Great shot number ${i}!` }, fanToken);
      assert.equal(ok.status, 201);
    }
    const limited = await httpJson('POST', '/api/matches/demo/chat', { text: 'Message 6 too fast' }, fanToken);
    assert.equal(limited.status, 429);
  });

  it('Answers grounded Ask the Match questions from MySQL stats', async () => {
    const scoreQ = await httpJson('POST', '/api/matches/demo/ask', { question: 'What is the current score?' });
    assert.equal(scoreQ.status, 200);
    assert.match(scoreQ.data.answer, /8\/0/);

    const unknownQ = await httpJson('POST', '/api/matches/demo/ask', { question: 'What is the weather tomorrow?' });
    assert.equal(unknownQ.status, 200);
    assert.equal(unknownQ.data.answer, "I don't have enough match data to answer that question.");
  });
});

// Keep unused reference lint-clean
void config;
