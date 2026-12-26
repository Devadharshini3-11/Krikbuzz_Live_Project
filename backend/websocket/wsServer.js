'use strict';

const { WebSocketServer, WebSocket } = require('ws');
const { URL } = require('url');
const matchService = require('../services/matchService');
const chatService = require('../services/chatService');
const { verifyTokenString } = require('../middleware/auth');
const eventBus = require('./eventBus');

function safeSend(ws, data) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(data));
    return true;
  } catch (_err) {
    return false;
  }
}

function parseSinceParam(rawSince) {
  if (rawSince === null || rawSince === undefined || rawSince === '') {
    return { provided: false, value: null };
  }
  const parsed = Number.parseInt(rawSince, 10);
  if (!Number.isInteger(parsed) || parsed < 0) {
    return { provided: true, invalid: true, value: null };
  }
  return { provided: true, invalid: false, value: parsed };
}

class MatchWebSocketServer {
  constructor() {
    this.wss = null;
    this.rooms = new Map(); // matchId -> Set<clientState>
    this.roomUnsubscribers = new Map(); // matchId -> unsubscribe fn
    this.matchStateCache = new Map(); // matchId -> { state, expiresAt }
    this.inFlightMatchState = new Map(); // matchId -> Promise<matchState>
    this.heartbeatTimer = null;
  }

  /**
   * Coalesces concurrent handshake snapshot reads so N simultaneous WS clients
   * issue 1 DB query instead of N * 6 queries (crucial with remote cloud DBs like TiDB).
   * Historical replay (?since=N) always queries MySQL directly via getBallsSince().
   */
  async getCachedMatchState(matchId) {
    const now = Date.now();
    const cached = this.matchStateCache.get(matchId);
    if (cached && cached.expiresAt > now) {
      return cached.state;
    }

    const inFlight = this.inFlightMatchState.get(matchId);
    if (inFlight) {
      return inFlight;
    }

    const promise = matchService.getMatchState(matchId)
      .then((state) => {
        this.matchStateCache.set(matchId, {
          state,
          expiresAt: Date.now() + 2000,
        });
        return state;
      })
      .finally(() => {
        this.inFlightMatchState.delete(matchId);
      });

    this.inFlightMatchState.set(matchId, promise);
    return promise;
  }

  invalidateMatchStateCache(matchId) {
    this.matchStateCache.delete(matchId);
  }

  attach(httpServer) {
    this.wss = new WebSocketServer({
      server: httpServer,
      path: '/ws',
      maxPayload: 16 * 1024, // 16 KB max incoming frame
    });

    this.wss.on('connection', (ws, req) => {
      this.handleConnection(ws, req).catch((err) => {
        console.error('[ws] Connection setup error:', err.message);
        safeSend(ws, { type: 'error', code: 'CONNECTION_ERROR', message: 'Unable to initialize WebSocket session.' });
        ws.close(1011, 'Internal server error');
      });
    });

    this.wss.on('error', (err) => {
      console.error('[ws] Server error:', err.message);
    });

    // Heartbeat to detect and clean up stale TCP connections
    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.wss.clients) {
        if (ws.isAlive === false) {
          ws.terminate();
          continue;
        }
        ws.isAlive = false;
        ws.ping();
      }
    }, 30000);

    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }

    return this.wss;
  }

  ensureRoomSubscription(matchId) {
    if (this.rooms.has(matchId)) return this.rooms.get(matchId);

    const clients = new Set();
    this.rooms.set(matchId, clients);

    const unsubscribe = eventBus.subscribe(`match:${matchId}`, (event) => {
      if (event && (event.type === 'ball' || event.type === 'match_state')) {
        this.invalidateMatchStateCache(matchId);
      }
      this.broadcastToRoom(matchId, event);
    });
    this.roomUnsubscribers.set(matchId, unsubscribe);
    return clients;
  }

  removeClientFromRoom(client) {
    if (!client.matchId) return;
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);

    if (room.size === 0) {
      const unsub = this.roomUnsubscribers.get(client.matchId);
      if (unsub) unsub();
      this.roomUnsubscribers.delete(client.matchId);
      this.rooms.delete(client.matchId);
    }
  }

  /**
   * Broadcasts an event to every subscriber in the room.
   * Ball events respect per-client replay buffering so reconnects never miss or duplicate balls.
   */
  broadcastToRoom(matchId, event) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const isBall = event && event.type === 'ball';
    const serialized = JSON.stringify(event);

    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;

      if (isBall) {
        if (client.replaying) {
          client.pendingLiveBalls.push(event);
          continue;
        }
        if (event.seq <= client.lastSentSeq) {
          continue;
        }
        client.lastSentSeq = event.seq;
      }

      try {
        client.ws.send(serialized);
      } catch (_err) {
        // Closed socket will be cleaned up on 'close' / heartbeat
      }
    }
  }

  async handleConnection(ws, req) {
    // Attach message listener synchronously BEFORE any async DB work so frames
    // sent immediately after WS open are never silently dropped.
    let initializedClient = null;
    const earlyMessages = [];
    const dispatchMessage = (raw) => {
      this.handleIncomingMessage(initializedClient, raw).catch((err) => {
        safeSend(ws, {
          type: 'error',
          code: err.code || 'MESSAGE_ERROR',
          statusCode: err.statusCode || 400,
          message: err.message || 'Could not process message.',
        });
      });
    };

    ws.on('message', (raw) => {
      if (!initializedClient) {
        if (earlyMessages.length < 32) {
          earlyMessages.push(raw);
        }
        return;
      }
      dispatchMessage(raw);
    });

    const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const matchId = (reqUrl.searchParams.get('matchId') || 'demo').trim();
    const sinceParam = parseSinceParam(reqUrl.searchParams.get('since'));
    const tokenParam = reqUrl.searchParams.get('token');

    if (!matchId || !/^[a-zA-Z0-9_-]{1,64}$/.test(matchId)) {
      safeSend(ws, { type: 'error', code: 'INVALID_MATCH_ID', message: 'Invalid matchId parameter.' });
      ws.close(1008, 'Invalid matchId');
      return;
    }

    if (sinceParam.invalid) {
      safeSend(ws, { type: 'error', code: 'INVALID_SINCE', message: 'The since parameter must be a non-negative integer.' });
      ws.close(1008, 'Invalid since');
      return;
    }

    let matchState;
    try {
      matchState = await this.getCachedMatchState(matchId);
    } catch (_err) {
      safeSend(ws, { type: 'error', code: 'MATCH_NOT_FOUND', message: `Match '${matchId}' not found.` });
      ws.close(1008, 'Match not found');
      return;
    }

    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }

    ws.isAlive = true;
    ws.on('pong', () => {
      ws.isAlive = true;
    });

    const user = tokenParam ? verifyTokenString(tokenParam) : null;

    const client = {
      ws,
      matchId,
      user,
      replaying: sinceParam.provided,
      lastSentSeq: sinceParam.provided ? sinceParam.value : matchState.lastSeq,
      pendingLiveBalls: [],
    };

    // Register BEFORE any async replay query so live balls emitted during replay are buffered!
    const room = this.ensureRoomSubscription(matchId);
    room.add(client);

    ws.on('close', () => {
      this.removeClientFromRoom(client);
    });

    ws.on('error', () => {
      this.removeClientFromRoom(client);
    });

    initializedClient = client;

    safeSend(ws, {
      type: 'connected',
      matchId,
      latestSeq: matchState.lastSeq,
      replayingSince: sinceParam.provided ? sinceParam.value : null,
      authenticated: Boolean(user),
      clientCount: room.size,
      match: matchState,
    });

    // Process any frames that arrived while the connection was initializing
    while (earlyMessages.length > 0 && ws.readyState === WebSocket.OPEN) {
      dispatchMessage(earlyMessages.shift());
    }

    // Perform MySQL-backed reconnect replay with gap-free, duplicate-free handoff
    if (sinceParam.provided) {
      try {
        const missedBalls = await matchService.getBallsSince(matchId, sinceParam.value, 1000);

        // Send historical balls strictly in ascending seq order
        for (const ball of missedBalls) {
          if (ws.readyState !== WebSocket.OPEN) break;
          if (ball.seq > client.lastSentSeq) {
            safeSend(ws, { ...ball, replayed: true });
            client.lastSentSeq = ball.seq;
          }
        }

        // Atomic drain of buffered live balls (no await between drain and flipping replaying=false)
        client.pendingLiveBalls.sort((a, b) => a.seq - b.seq);
        for (const liveBall of client.pendingLiveBalls) {
          if (ws.readyState !== WebSocket.OPEN) break;
          if (liveBall.seq > client.lastSentSeq) {
            safeSend(ws, liveBall);
            client.lastSentSeq = liveBall.seq;
          }
        }
        client.pendingLiveBalls = [];
        client.replaying = false;

        safeSend(ws, {
          type: 'replay_complete',
          matchId,
          since: sinceParam.value,
          replayedCount: missedBalls.length,
          lastSeq: client.lastSentSeq,
        });
      } catch (err) {
        client.pendingLiveBalls = [];
        client.replaying = false;
        console.error('[ws] Replay failed:', err.message);
        safeSend(ws, {
          type: 'error',
          code: 'REPLAY_FAILED',
          message: 'Failed to replay missed deliveries from database.',
        });
      }
    }
  }

  async handleIncomingMessage(client, rawBuffer) {
    let msg;
    try {
      msg = JSON.parse(rawBuffer.toString('utf8'));
    } catch (_err) {
      safeSend(client.ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: 'WebSocket messages must be valid JSON.',
      });
      return;
    }

    if (!msg || typeof msg !== 'object' || !msg.type) {
      safeSend(client.ws, {
        type: 'error',
        code: 'INVALID_MESSAGE',
        message: 'WebSocket message must include a "type" field.',
      });
      return;
    }

    switch (msg.type) {
      case 'ping':
        safeSend(client.ws, { type: 'pong', timestamp: Date.now() });
        break;

      case 'auth': {
        const verified = verifyTokenString(msg.token);
        if (!verified) {
          safeSend(client.ws, { type: 'error', code: 'INVALID_TOKEN', message: 'Invalid or expired token.' });
          return;
        }
        client.user = verified;
        safeSend(client.ws, { type: 'auth_ok', user: { id: verified.id, name: verified.name, role: verified.role } });
        break;
      }

      case 'chat': {
        if (!client.user) {
          safeSend(client.ws, {
            type: 'error',
            code: 'AUTH_REQUIRED',
            statusCode: 401,
            message: 'Please log in before sending chat messages.',
          });
          return;
        }
        // SECURITY: Always route WS chat through the exact same rate-limit + AI moderation service!
        await chatService.submitChatMessage({
          user: client.user,
          matchId: client.matchId,
          text: msg.text,
        });
        break;
      }

      default:
        safeSend(client.ws, {
          type: 'error',
          code: 'UNKNOWN_TYPE',
          message: `Unsupported WebSocket message type: ${msg.type}`,
        });
    }
  }

  getRoomClientCount(matchId) {
    const room = this.rooms.get(matchId);
    return room ? room.size : 0;
  }

  getTotalClientCount() {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  close() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    for (const unsub of this.roomUnsubscribers.values()) {
      unsub();
    }
    this.roomUnsubscribers.clear();
    this.rooms.clear();
    this.matchStateCache.clear();
    this.inFlightMatchState.clear();
    if (this.wss) {
      for (const client of this.wss.clients) {
        try {
          client.terminate();
        } catch (_err) {
          // ignore
        }
      }
      this.wss.close();
      this.wss = null;
    }
  }
}

module.exports = new MatchWebSocketServer();
