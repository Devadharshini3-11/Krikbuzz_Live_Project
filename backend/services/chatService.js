'use strict';

const db = require('../db');
const { AppError } = require('../middleware/errorHandler');
const matchService = require('./matchService');
const geminiService = require('./geminiService');
const eventBus = require('../websocket/eventBus');

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10 * 1000;
const MAX_MESSAGE_LENGTH = 400;

// Sliding window timestamps per userId (shared across HTTP + WebSocket)
const userMessageWindows = new Map();

function checkUserRateLimit(userId, nowMs = Date.now()) {
  const key = String(userId);
  const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
  const timestamps = (userMessageWindows.get(key) || []).filter((ts) => ts > cutoff);

  if (timestamps.length >= RATE_LIMIT_MAX) {
    const retryAfterMs = Math.max(200, timestamps[0] + RATE_LIMIT_WINDOW_MS - nowMs);
    userMessageWindows.set(key, timestamps);
    return { allowed: false, retryAfterMs, remaining: 0 };
  }

  timestamps.push(nowMs);
  userMessageWindows.set(key, timestamps);

  // Opportunistic cleanup so idle entries never accumulate indefinitely
  if (userMessageWindows.size > 1000) {
    for (const [uid, list] of userMessageWindows.entries()) {
      if (list.every((ts) => ts <= cutoff)) {
        userMessageWindows.delete(uid);
      }
    }
  }

  return {
    allowed: true,
    retryAfterMs: 0,
    remaining: RATE_LIMIT_MAX - timestamps.length,
  };
}

function resetRateLimits() {
  userMessageWindows.clear();
}

async function submitChatMessage({ user, matchId, text }) {
  if (!user || !user.id) {
    throw new AppError('Authentication required to send chat messages.', 401, 'AUTH_REQUIRED');
  }

  const cleanText = typeof text === 'string' ? text.trim() : '';
  if (!cleanText) {
    throw new AppError('Chat message cannot be empty.', 400, 'EMPTY_MESSAGE');
  }
  if (cleanText.length > MAX_MESSAGE_LENGTH) {
    throw new AppError(
      `Chat message cannot exceed ${MAX_MESSAGE_LENGTH} characters.`,
      400,
      'MESSAGE_TOO_LONG'
    );
  }

  await matchService.getMatchRecord(matchId);

  // Enforce 5 messages per 10 seconds per user
  const limit = checkUserRateLimit(user.id);
  if (!limit.allowed) {
    throw new AppError(
      `Rate limit exceeded: max ${RATE_LIMIT_MAX} messages per 10 seconds. Try again in ${Math.ceil(limit.retryAfterMs / 1000)}s.`,
      429,
      'CHAT_RATE_LIMITED',
      { retryAfterMs: limit.retryAfterMs }
    );
  }

  // Mandatory moderation check BEFORE persisting or broadcasting
  const moderation = await geminiService.moderateChatMessage(cleanText);
  if (!moderation.allowed) {
    if (moderation.unavailable) {
      throw new AppError(moderation.reason, 503, 'MODERATION_UNAVAILABLE');
    }
    throw new AppError(
      moderation.reason || 'Your message was blocked by moderation guidelines.',
      422,
      'MESSAGE_MODERATION_FAILED'
    );
  }

  const result = await db.query(
    'INSERT INTO chat_messages (user_id, match_id, message) VALUES (?, ?, ?)',
    [user.id, matchId, cleanText]
  );

  const payload = {
    type: 'chat',
    id: Number(result.insertId),
    matchId,
    userId: Number(user.id),
    username: user.name,
    role: user.role,
    text: cleanText,
    createdAt: new Date().toISOString(),
    moderationSource: moderation.source,
  };

  eventBus.publish(`match:${matchId}`, payload);
  return payload;
}

async function getRecentMessages(matchId, limit = 50) {
  await matchService.getMatchRecord(matchId);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));

  const rows = await db.query(
    `SELECT c.id, c.match_id, c.user_id, u.name AS username, u.role, c.message, c.created_at
     FROM chat_messages c
     INNER JOIN users u ON u.id = c.user_id
     WHERE c.match_id = ?
     ORDER BY c.id DESC
     LIMIT ${safeLimit}`,
    [matchId]
  );

  return rows.reverse().map((r) => ({
    type: 'chat',
    id: Number(r.id),
    matchId: r.match_id,
    userId: Number(r.user_id),
    username: r.username,
    role: r.role,
    text: r.message,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  }));
}

module.exports = {
  RATE_LIMIT_MAX,
  RATE_LIMIT_WINDOW_MS,
  checkUserRateLimit,
  resetRateLimits,
  submitChatMessage,
  getRecentMessages,
};
