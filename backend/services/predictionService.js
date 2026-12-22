'use strict';

const db = require('../db');
const { AppError } = require('../middleware/errorHandler');
const matchService = require('./matchService');
const eventBus = require('../websocket/eventBus');

const VALID_BUCKETS = ['0-5', '6-10', '11+'];

function bucketForRuns(totalRuns) {
  const runs = Math.max(0, Number(totalRuns) || 0);
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function calculatePredictionPoints(predictedBucket, actualRuns) {
  const actualBucket = bucketForRuns(actualRuns);
  if (predictedBucket === actualBucket) return 10;

  const predIdx = VALID_BUCKETS.indexOf(predictedBucket);
  const actualIdx = VALID_BUCKETS.indexOf(actualBucket);
  if (predIdx === -1 || actualIdx === -1) return 0;

  if (Math.abs(predIdx - actualIdx) === 1) return 3;
  return 0;
}

async function submitPrediction({ userId, matchId, innings, over, bucket }) {
  const inningsNum = Number.parseInt(innings, 10);
  const overNum = Number.parseInt(over, 10);
  const cleanBucket = typeof bucket === 'string' ? bucket.trim() : '';

  if (!Number.isInteger(inningsNum) || (inningsNum !== 1 && inningsNum !== 2)) {
    throw new AppError('Innings must be 1 or 2.', 400, 'INVALID_INNINGS');
  }
  if (!Number.isInteger(overNum) || overNum < 1) {
    throw new AppError('Over must be a positive integer.', 400, 'INVALID_OVER');
  }
  if (!VALID_BUCKETS.includes(cleanBucket)) {
    throw new AppError('Bucket must be one of: 0-5, 6-10, 11+.', 400, 'INVALID_BUCKET');
  }

  const match = await matchService.getMatchRecord(matchId);
  if (overNum > Number(match.overs_limit)) {
    throw new AppError(
      `Over ${overNum} exceeds the match limit of ${match.overs_limit} overs.`,
      400,
      'OVER_OUT_OF_RANGE'
    );
  }

  if (match.status === 'completed') {
    throw new AppError('Cannot predict on a completed match.', 409, 'MATCH_COMPLETED');
  }

  const currentInnings = Number(match.current_innings);
  if (inningsNum < currentInnings) {
    throw new AppError('This innings has already finished. Predictions are locked.', 409, 'INNINGS_LOCKED');
  }

  // Check if any ball for the target innings & over has already been bowled
  const existingBalls = await db.query(
    `SELECT COUNT(*) AS cnt FROM balls
     WHERE match_id = ? AND cycle_number = ? AND innings_number = ? AND over_number = ?`,
    [matchId, match.match_cycle, inningsNum, overNum]
  );

  if (Number(existingBalls[0].cnt) > 0) {
    throw new AppError(
      `Over ${overNum} of innings ${inningsNum} has already started. Predictions are locked.`,
      409,
      'PREDICTION_LOCKED'
    );
  }

  // Prevent duplicate submission
  const duplicate = await db.query(
    `SELECT id FROM predictions
     WHERE user_id = ? AND match_id = ? AND cycle_number = ? AND innings = ? AND over_number = ?
     LIMIT 1`,
    [userId, matchId, match.match_cycle, inningsNum, overNum]
  );
  if (duplicate.length > 0) {
    throw new AppError(
      `You have already submitted a prediction for innings ${inningsNum}, over ${overNum}.`,
      409,
      'DUPLICATE_PREDICTION'
    );
  }

  const result = await db.query(
    `INSERT INTO predictions (user_id, match_id, cycle_number, innings, over_number, bucket, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [userId, matchId, match.match_cycle, inningsNum, overNum, cleanBucket]
  );

  return {
    id: Number(result.insertId),
    matchId,
    cycleNumber: Number(match.match_cycle),
    innings: inningsNum,
    over: overNum,
    bucket: cleanBucket,
    points: 0,
    status: 'pending',
  };
}

/**
 * Idempotently evaluates all pending predictions for a completed over inside a DB transaction.
 * Uses `over_evaluations` unique constraint to prevent duplicate scoring.
 */
async function evaluateCompletedOver({ matchId, cycleNumber, inningsNumber, overNumber }) {
  const evaluation = await db.withTransaction(async (conn) => {
    // Check if already evaluated
    const [alreadyRows] = await conn.execute(
      `SELECT id FROM over_evaluations
       WHERE match_id = ? AND cycle_number = ? AND innings = ? AND over_number = ?
       LIMIT 1 FOR UPDATE`,
      [matchId, cycleNumber, inningsNumber, overNumber]
    );
    if (alreadyRows.length > 0) {
      return null;
    }

    // Sum total runs (bat runs + extras) strictly from stored balls for this over
    const [runRows] = await conn.execute(
      `SELECT
         COALESCE(SUM(runs + extras), 0) AS total_runs,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls
       FROM balls
       WHERE match_id = ? AND cycle_number = ? AND innings_number = ? AND over_number = ?`,
      [matchId, cycleNumber, inningsNumber, overNumber]
    );

    const actualRuns = Number(runRows[0].total_runs || 0);
    const actualBucket = bucketForRuns(actualRuns);

    // Record evaluation atomically (UNIQUE KEY prevents any race duplicate)
    await conn.execute(
      `INSERT INTO over_evaluations (match_id, cycle_number, innings, over_number, actual_runs)
       VALUES (?, ?, ?, ?, ?)`,
      [matchId, cycleNumber, inningsNumber, overNumber, actualRuns]
    );

    // Lock pending predictions for this over
    const [preds] = await conn.execute(
      `SELECT id, user_id, bucket
       FROM predictions
       WHERE match_id = ? AND cycle_number = ? AND innings = ? AND over_number = ? AND status = 'pending'
       FOR UPDATE`,
      [matchId, cycleNumber, inningsNumber, overNumber]
    );

    const results = [];
    for (const pred of preds) {
      const points = calculatePredictionPoints(pred.bucket, actualRuns);
      const isExact = points === 10 ? 1 : 0;

      await conn.execute(
        `UPDATE predictions
         SET actual_runs = ?, points = ?, status = 'scored', scored_at = NOW()
         WHERE id = ?`,
        [actualRuns, points, pred.id]
      );

      // Update materialized leaderboard atomically
      await conn.execute(
        `INSERT INTO leaderboard (user_id, match_id, total_points, correct_predictions, total_predictions)
         VALUES (?, ?, ?, ?, 1)
         ON DUPLICATE KEY UPDATE
           total_points = total_points + VALUES(total_points),
           correct_predictions = correct_predictions + VALUES(correct_predictions),
           total_predictions = total_predictions + 1`,
        [pred.user_id, matchId, points, isExact]
      );

      results.push({
        predictionId: Number(pred.id),
        userId: Number(pred.user_id),
        bucket: pred.bucket,
        points,
      });
    }

    return {
      matchId,
      cycleNumber,
      innings: inningsNumber,
      over: overNumber,
      actualRuns,
      actualBucket,
      scoredCount: results.length,
      results,
    };
  });

  if (evaluation) {
    eventBus.publish(`match:${matchId}`, {
      type: 'prediction_scored',
      ...evaluation,
    });
  }

  return evaluation;
}

async function getLeaderboard(matchId, limit = 50) {
  await matchService.getMatchRecord(matchId);
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));

  const rows = await db.query(
    `SELECT
       l.user_id,
       u.name AS username,
       l.total_points,
       l.correct_predictions,
       l.total_predictions,
       l.updated_at
     FROM leaderboard l
     INNER JOIN users u ON u.id = l.user_id
     WHERE l.match_id = ?
     ORDER BY l.total_points DESC, l.correct_predictions DESC, l.total_predictions ASC, u.name ASC
     LIMIT ${safeLimit}`,
    [matchId]
  );

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: Number(row.user_id),
    username: row.username,
    totalPoints: Number(row.total_points),
    correctPredictions: Number(row.correct_predictions),
    totalPredictions: Number(row.total_predictions),
    updatedAt: row.updated_at,
  }));
}

async function getUserPredictions(userId, matchId) {
  const match = await matchService.getMatchRecord(matchId);
  const rows = await db.query(
    `SELECT id, cycle_number, innings, over_number, bucket, actual_runs, points, status, created_at, scored_at
     FROM predictions
     WHERE user_id = ? AND match_id = ? AND cycle_number = ?
     ORDER BY innings DESC, over_number DESC`,
    [userId, matchId, match.match_cycle]
  );

  return rows.map((r) => ({
    id: Number(r.id),
    cycleNumber: Number(r.cycle_number),
    innings: Number(r.innings),
    over: Number(r.over_number),
    bucket: r.bucket,
    actualRuns: r.actual_runs !== null ? Number(r.actual_runs) : null,
    points: Number(r.points),
    status: r.status,
    createdAt: r.created_at,
    scoredAt: r.scored_at,
  }));
}

module.exports = {
  VALID_BUCKETS,
  bucketForRuns,
  calculatePredictionPoints,
  submitPrediction,
  evaluateCompletedOver,
  getLeaderboard,
  getUserPredictions,
};
