'use strict';

const db = require('../db');
const { AppError } = require('../middleware/errorHandler');

/**
 * Pure cricket formatting helpers (reused by simulator, scoreboard, and unit tests).
 */
function formatOvers(legalBalls) {
  const safeBalls = Math.max(0, Number(legalBalls) || 0);
  const completedOvers = Math.floor(safeBalls / 6);
  const ballsInOver = safeBalls % 6;
  return `${completedOvers}.${ballsInOver}`;
}

function calculateRunRate(totalRuns, legalBalls) {
  const safeBalls = Math.max(0, Number(legalBalls) || 0);
  if (safeBalls === 0) return 0;
  const oversDecimal = safeBalls / 6;
  return Number((Number(totalRuns || 0) / oversDecimal).toFixed(2));
}

function computeNextBallPosition(legalBallsInCurrentInnings) {
  const safeLegal = Math.max(0, Number(legalBallsInCurrentInnings) || 0);
  return {
    overNumber: Math.floor(safeLegal / 6) + 1,
    ballNumber: (safeLegal % 6) + 1,
    isStartOfOver: safeLegal % 6 === 0,
  };
}

function formatBallLabel(ball) {
  if (ball.wicket) return 'W';
  if (ball.extra_type === 'wide' || ball.extraType === 'wide') {
    const total = Number(ball.runs || 0) + Number(ball.extras || 0);
    return total > 1 ? `${total}Wd` : 'Wd';
  }
  if (ball.extra_type === 'no_ball' || ball.extraType === 'no_ball') {
    const total = Number(ball.runs || 0) + Number(ball.extras || 0);
    return total > 1 ? `${total}Nb` : 'Nb';
  }
  return String(Number(ball.runs || 0));
}

function mapBallRow(row) {
  const runs = Number(row.runs || 0);
  const extras = Number(row.extras || 0);
  const totalRuns = runs + extras;
  const extraType = row.extra_type || 'none';
  const wicket = Boolean(row.wicket);
  const isLegal = Boolean(row.is_legal);

  return {
    type: 'ball',
    seq: Number(row.seq),
    matchId: row.match_id,
    cycleNumber: Number(row.cycle_number || 1),
    innings: Number(row.innings_number),
    over: Number(row.over_number),
    ball: Number(row.ball_number),
    isLegal,
    runs,
    extras,
    extraType,
    totalRuns,
    wicket,
    wicketType: row.wicket_type || null,
    batter: row.batter_name,
    bowler: row.bowler_name,
    label: formatBallLabel(row),
    commentary: row.commentary || null,
    commentarySource: row.commentary_source || 'pending',
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

async function getMatchRecord(matchId) {
  const rows = await db.query('SELECT * FROM matches WHERE id = ? LIMIT 1', [matchId]);
  if (rows.length === 0) {
    throw new AppError(`Match '${matchId}' not found.`, 404, 'MATCH_NOT_FOUND');
  }
  return rows[0];
}

async function getInningsRecords(matchId, cycleNumber) {
  return db.query(
    `SELECT * FROM innings
     WHERE match_id = ? AND cycle_number = ?
     ORDER BY innings_number ASC`,
    [matchId, cycleNumber]
  );
}

/**
 * Computes scoreboard strictly from persisted ball rows in MySQL.
 */
async function computeInningsScore(matchId, cycleNumber, inningsNumber) {
  const [summaryRows, currentOverRows, lastOverRows] = await Promise.all([
    db.query(
      `SELECT
         COALESCE(SUM(runs + extras), 0) AS total_runs,
         COALESCE(SUM(extras), 0) AS total_extras,
         COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls,
         COALESCE(SUM(CASE WHEN runs = 4 THEN 1 ELSE 0 END), 0) AS fours,
         COALESCE(SUM(CASE WHEN runs = 6 THEN 1 ELSE 0 END), 0) AS sixes,
         COUNT(*) AS deliveries
       FROM balls
       WHERE match_id = ? AND cycle_number = ? AND innings_number = ?`,
      [matchId, cycleNumber, inningsNumber]
    ),
    db.query(
      `SELECT over_number
       FROM balls
       WHERE match_id = ? AND cycle_number = ? AND innings_number = ?
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, cycleNumber, inningsNumber]
    ),
    db.query(
      `SELECT
         over_number,
         COALESCE(SUM(runs + extras), 0) AS over_runs,
         COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS over_wickets,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls
       FROM balls
       WHERE match_id = ? AND cycle_number = ? AND innings_number = ?
       GROUP BY over_number
       HAVING legal_balls >= 6
       ORDER BY over_number DESC
       LIMIT 1`,
      [matchId, cycleNumber, inningsNumber]
    ),
  ]);

  const s = summaryRows[0] || {};
  const totalRuns = Number(s.total_runs || 0);
  const wickets = Number(s.wickets || 0);
  const legalBalls = Number(s.legal_balls || 0);
  const position = computeNextBallPosition(legalBalls);
  const latestBallOver = currentOverRows[0] ? Number(currentOverRows[0].over_number) : 0;

  let activeOverBalls = [];
  const activeOverNumber = latestBallOver > 0 ? latestBallOver : 1;
  if (latestBallOver > 0) {
    const ballRows = await db.query(
      `SELECT * FROM balls
       WHERE match_id = ? AND cycle_number = ? AND innings_number = ? AND over_number = ?
       ORDER BY seq ASC`,
      [matchId, cycleNumber, inningsNumber, activeOverNumber]
    );
    activeOverBalls = ballRows.map(mapBallRow);
  }

  return {
    inningsNumber,
    totalRuns,
    totalExtras: Number(s.total_extras || 0),
    wickets,
    legalBalls,
    deliveries: Number(s.deliveries || 0),
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(totalRuns, legalBalls),
    fours: Number(s.fours || 0),
    sixes: Number(s.sixes || 0),
    currentOver: position.overNumber,
    nextBallInOver: position.ballNumber,
    activeOverNumber,
    activeOverBalls,
    lastCompletedOver: lastOverRows[0]
      ? {
          over: Number(lastOverRows[0].over_number),
          runs: Number(lastOverRows[0].over_runs),
          wickets: Number(lastOverRows[0].over_wickets),
        }
      : null,
  };
}

async function getMatchState(matchId) {
  const match = await getMatchRecord(matchId);
  const inningsList = await getInningsRecords(matchId, match.match_cycle);

  const enrichedInnings = [];
  for (const inn of inningsList) {
    const score = await computeInningsScore(matchId, match.match_cycle, inn.innings_number);
    enrichedInnings.push({
      id: inn.id,
      inningsNumber: inn.innings_number,
      battingTeam: inn.batting_team,
      bowlingTeam: inn.bowling_team,
      status: inn.status,
      targetRuns: inn.target_runs !== null ? Number(inn.target_runs) : null,
      ...score,
    });
  }

  const currentInnings = enrichedInnings.find(
    (inn) => inn.inningsNumber === Number(match.current_innings)
  ) || enrichedInnings[0] || {
    inningsNumber: 1,
    battingTeam: match.team_a,
    bowlingTeam: match.team_b,
    status: 'in_progress',
    targetRuns: null,
    totalRuns: 0,
    totalExtras: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
    fours: 0,
    sixes: 0,
    currentOver: 1,
    nextBallInOver: 1,
    activeOverBalls: [],
    lastCompletedOver: null,
  };

  const recentRows = await db.query(
    `SELECT * FROM balls
     WHERE match_id = ? AND cycle_number = ?
     ORDER BY seq DESC
     LIMIT 12`,
    [matchId, match.match_cycle]
  );

  // Target calculation for 2nd innings chase
  let chase = null;
  if (currentInnings.targetRuns !== null && currentInnings.inningsNumber === 2) {
    const runsNeeded = Math.max(0, currentInnings.targetRuns - currentInnings.totalRuns);
    const ballsRemaining = Math.max(0, Number(match.overs_limit) * 6 - currentInnings.legalBalls);
    const requiredRunRate = ballsRemaining > 0
      ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2))
      : 0;
    chase = {
      target: currentInnings.targetRuns,
      runsNeeded,
      ballsRemaining,
      requiredRunRate,
    };
  }

  return {
    id: match.id,
    title: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
    venue: match.venue,
    status: match.status,
    currentInnings: Number(match.current_innings),
    matchCycle: Number(match.match_cycle),
    oversLimit: Number(match.overs_limit),
    lastSeq: Number(match.last_seq || 0),
    resultSummary: match.result_summary || null,
    scoreboard: {
      innings: currentInnings.inningsNumber,
      battingTeam: currentInnings.battingTeam,
      bowlingTeam: currentInnings.bowlingTeam,
      runs: currentInnings.totalRuns,
      extras: currentInnings.totalExtras,
      wickets: currentInnings.wickets,
      legalBalls: currentInnings.legalBalls,
      overs: currentInnings.overs,
      oversLimit: Number(match.overs_limit),
      runRate: currentInnings.runRate,
      fours: currentInnings.fours,
      sixes: currentInnings.sixes,
      currentOver: currentInnings.currentOver,
      nextBallInOver: currentInnings.nextBallInOver,
      currentOverBalls: currentInnings.activeOverBalls,
      lastCompletedOver: currentInnings.lastCompletedOver,
      chase,
      status: match.status,
    },
    innings: enrichedInnings,
    recentBalls: recentRows.map(mapBallRow),
  };
}

async function listMatches() {
  const rows = await db.query('SELECT id FROM matches ORDER BY id ASC');
  const results = [];
  for (const row of rows) {
    results.push(await getMatchState(row.id));
  }
  return results;
}

async function getBallsSince(matchId, sinceSeq = 0, limit = 500) {
  await getMatchRecord(matchId);
  const safeSince = Number.isFinite(Number(sinceSeq)) && Number(sinceSeq) >= 0
    ? Math.floor(Number(sinceSeq))
    : 0;
  const safeLimit = Math.min(1000, Math.max(1, Number(limit) || 500));

  const rows = await db.query(
    `SELECT * FROM balls
     WHERE match_id = ? AND seq > ?
     ORDER BY seq ASC
     LIMIT ${safeLimit}`,
    [matchId, safeSince]
  );

  return rows.map(mapBallRow);
}

/**
 * Rich grounded statistics used by Ask the Match AI assistant and scoreboard panels.
 * All numbers come directly from MySQL aggregations.
 */
async function getGroundedMatchStats(matchId) {
  const state = await getMatchState(matchId);
  const cycle = state.matchCycle;
  const currentInnings = state.currentInnings;

  const [batters, bowlers, lastBoundaryRows, lastWicketRows, overBreakdownRows] = await Promise.all([
    db.query(
      `SELECT
         batter_name,
         innings_number,
         COALESCE(SUM(runs), 0) AS runs,
         COALESCE(SUM(CASE WHEN extra_type != 'wide' THEN 1 ELSE 0 END), 0) AS balls_faced,
         COALESCE(SUM(CASE WHEN runs = 4 THEN 1 ELSE 0 END), 0) AS fours,
         COALESCE(SUM(CASE WHEN runs = 6 THEN 1 ELSE 0 END), 0) AS sixes,
         COALESCE(MAX(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS is_out
       FROM balls
       WHERE match_id = ? AND cycle_number = ?
       GROUP BY batter_name, innings_number
       ORDER BY runs DESC, balls_faced ASC`,
      [matchId, cycle]
    ),
    db.query(
      `SELECT
         bowler_name,
         innings_number,
         COALESCE(SUM(runs + extras), 0) AS runs_conceded,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls,
         COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets
       FROM balls
       WHERE match_id = ? AND cycle_number = ?
       GROUP BY bowler_name, innings_number
       ORDER BY wickets DESC, runs_conceded ASC`,
      [matchId, cycle]
    ),
    db.query(
      `SELECT * FROM balls
       WHERE match_id = ? AND cycle_number = ? AND runs IN (4, 6)
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, cycle]
    ),
    db.query(
      `SELECT * FROM balls
       WHERE match_id = ? AND cycle_number = ? AND wicket = 1
       ORDER BY seq DESC
       LIMIT 1`,
      [matchId, cycle]
    ),
    db.query(
      `SELECT
         innings_number,
         over_number,
         COALESCE(SUM(runs + extras), 0) AS runs,
         COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets,
         COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls
       FROM balls
       WHERE match_id = ? AND cycle_number = ?
       GROUP BY innings_number, over_number
       ORDER BY innings_number ASC, over_number ASC`,
      [matchId, cycle]
    ),
  ]);

  const currentInningsBatters = batters
    .filter((b) => Number(b.innings_number) === currentInnings)
    .map((b) => ({
      name: b.batter_name,
      innings: Number(b.innings_number),
      runs: Number(b.runs),
      balls: Number(b.balls_faced),
      fours: Number(b.fours),
      sixes: Number(b.sixes),
      strikeRate: Number(b.balls_faced) > 0
        ? Number(((Number(b.runs) / Number(b.balls_faced)) * 100).toFixed(1))
        : 0,
      isOut: Boolean(b.is_out),
    }));

  const allBatters = batters.map((b) => ({
    name: b.batter_name,
    innings: Number(b.innings_number),
    runs: Number(b.runs),
    balls: Number(b.balls_faced),
    fours: Number(b.fours),
    sixes: Number(b.sixes),
    isOut: Boolean(b.is_out),
  }));

  const allBowlers = bowlers.map((b) => ({
    name: b.bowler_name,
    innings: Number(b.innings_number),
    wickets: Number(b.wickets),
    runsConceded: Number(b.runs_conceded),
    overs: formatOvers(b.legal_balls),
    economy: calculateRunRate(b.runs_conceded, b.legal_balls),
  }));

  const topScorerOverall = allBatters.length > 0 ? allBatters[0] : null;
  const topWicketTaker = allBowlers.length > 0 ? allBowlers[0] : null;
  const lastBoundary = lastBoundaryRows[0] ? mapBallRow(lastBoundaryRows[0]) : null;
  const lastWicket = lastWicketRows[0] ? mapBallRow(lastWicketRows[0]) : null;

  return {
    match: state,
    currentInningsBatters,
    allBatters,
    allBowlers,
    topScorer: topScorerOverall,
    topWicketTaker,
    lastBoundary,
    lastWicket,
    overs: overBreakdownRows.map((o) => ({
      innings: Number(o.innings_number),
      over: Number(o.over_number),
      runs: Number(o.runs),
      wickets: Number(o.wickets),
      legalBalls: Number(o.legal_balls),
      completed: Number(o.legal_balls) >= 6,
    })),
  };
}

module.exports = {
  formatOvers,
  calculateRunRate,
  computeNextBallPosition,
  formatBallLabel,
  mapBallRow,
  getMatchRecord,
  getInningsRecords,
  computeInningsScore,
  getMatchState,
  listMatches,
  getBallsSince,
  getGroundedMatchStats,
};
