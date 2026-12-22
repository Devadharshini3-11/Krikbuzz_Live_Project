'use strict';

const db = require('../db');
const matchService = require('../services/matchService');
const ballSimulator = require('../simulator/ballSimulator');
const wsServer = require('../websocket/wsServer');
const geminiService = require('../services/geminiService');
const config = require('../config/env');
const { AppError } = require('../middleware/errorHandler');

async function simulate(req, res, next) {
  try {
    const matchId = req.params.id;
    await matchService.getMatchRecord(matchId);

    const action = (req.body && typeof req.body.action === 'string'
      ? req.body.action.toLowerCase().trim()
      : 'step');

    let result = null;

    switch (action) {
      case 'step': {
        const count = Math.min(10, Math.max(1, Number.parseInt(req.body?.count, 10) || 1));
        const balls = [];
        for (let i = 0; i < count; i += 1) {
          const b = await ballSimulator.step(matchId, { forceAdvanceIfPaused: true });
          if (b) balls.push(b);
        }
        result = { action: 'step', generatedCount: balls.length, balls };
        break;
      }
      case 'pause':
        ballSimulator.pause(matchId);
        result = { action: 'pause', simulator: ballSimulator.getStatus(matchId) };
        break;
      case 'resume':
        ballSimulator.resume(matchId);
        result = { action: 'resume', simulator: ballSimulator.getStatus(matchId) };
        break;
      case 'advance':
        result = {
          action: 'advance',
          transition: await ballSimulator.advanceMatchState(matchId),
        };
        break;
      case 'reset':
        result = {
          action: 'reset',
          match: await ballSimulator.resetMatchCycle(matchId),
        };
        break;
      default:
        return next(
          new AppError(
            `Unknown simulation action '${action}'. Valid actions: step, pause, resume, advance, reset.`,
            400,
            'INVALID_ACTION'
          )
        );
    }

    const match = await matchService.getMatchState(matchId);
    return res.status(200).json({
      ok: true,
      ...result,
      simulator: ballSimulator.getStatus(matchId),
      match,
    });
  } catch (err) {
    return next(err);
  }
}

async function getAdminStatus(_req, res, next) {
  try {
    const matchId = config.simulator.matchId;
    const [match, countsRows] = await Promise.all([
      matchService.getMatchState(matchId),
      db.query(
        `SELECT
           (SELECT COUNT(*) FROM users) AS total_users,
           (SELECT COUNT(*) FROM balls WHERE match_id = ?) AS total_balls,
           (SELECT COUNT(*) FROM predictions WHERE match_id = ?) AS total_predictions,
           (SELECT COUNT(*) FROM chat_messages WHERE match_id = ?) AS total_chat_messages`,
        [matchId, matchId, matchId]
      ),
    ]);

    const counts = countsRows[0] || {};
    return res.status(200).json({
      match,
      simulator: ballSimulator.getStatus(matchId),
      websocket: {
        totalClients: wsServer.getTotalClientCount(),
        matchClients: wsServer.getRoomClientCount(matchId),
      },
      ai: {
        geminiConfigured: geminiService.isGeminiConfigured(),
        model: config.gemini.model,
        moderationFailClosed: config.moderation.failClosed,
      },
      metrics: {
        totalUsers: Number(counts.total_users || 0),
        totalBalls: Number(counts.total_balls || 0),
        totalPredictions: Number(counts.total_predictions || 0),
        totalChatMessages: Number(counts.total_chat_messages || 0),
      },
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  simulate,
  getAdminStatus,
};
