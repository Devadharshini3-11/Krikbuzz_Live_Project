'use strict';

const matchService = require('../services/matchService');
const { AppError } = require('../middleware/errorHandler');

async function listMatches(_req, res, next) {
  try {
    const matches = await matchService.listMatches();
    return res.status(200).json({ matches });
  } catch (err) {
    return next(err);
  }
}

async function getMatch(req, res, next) {
  try {
    const match = await matchService.getMatchState(req.params.id);
    return res.status(200).json({ match });
  } catch (err) {
    return next(err);
  }
}

async function getMatchBalls(req, res, next) {
  try {
    const rawSince = req.query.since;
    let since = 0;

    if (rawSince !== undefined && rawSince !== '') {
      const parsed = Number.parseInt(rawSince, 10);
      if (!Number.isInteger(parsed) || parsed < 0) {
        return next(new AppError('Query parameter "since" must be a non-negative integer.', 400, 'INVALID_SINCE'));
      }
      since = parsed;
    }

    const limit = req.query.limit ? Number.parseInt(req.query.limit, 10) : 500;
    const balls = await matchService.getBallsSince(req.params.id, since, limit);
    return res.status(200).json({ balls });
  } catch (err) {
    return next(err);
  }
}

async function getMatchStats(req, res, next) {
  try {
    const stats = await matchService.getGroundedMatchStats(req.params.id);
    return res.status(200).json(stats);
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  listMatches,
  getMatch,
  getMatchBalls,
  getMatchStats,
};
