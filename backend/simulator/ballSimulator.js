'use strict';

const db = require('../db');
const config = require('../config/env');
const matchService = require('../services/matchService');
const predictionService = require('../services/predictionService');
const geminiService = require('../services/geminiService');
const eventBus = require('../websocket/eventBus');

const TEAM_ROSTERS = {
  'India AI Strikers': {
    batters: [
      'A. Sharma', 'R. Verma', 'K. Nair', 'V. Iyer', 'S. Patel',
      'D. Kulkarni', 'P. Rao', 'H. Singh', 'N. Joshi', 'M. Reddy', 'T. Das',
    ],
    bowlers: ['J. Menon', 'B. Thakur', 'S. Yadav', 'A. Khan', 'R. Chahar'],
  },
  'Royal Challengers XI': {
    batters: [
      'M. Gowda', 'L. Fernandez', 'D. Karthik', 'G. Maxwell', 'R. Patidar',
      'A. Rawat', 'W. Hasaranga', 'S. Ahmed', 'M. Siraj', 'H. Patel', 'Y. Dayal',
    ],
    bowlers: ['M. Siraj', 'H. Patel', 'W. Hasaranga', 'Y. Dayal', 'S. Ahmed'],
  },
};

const WICKET_TYPES = ['caught', 'bowled', 'lbw', 'run out', 'stumped'];

function getRoster(teamName, side) {
  const roster = TEAM_ROSTERS[teamName];
  if (roster) return roster[side];
  return side === 'batters'
    ? ['Batter 1', 'Batter 2', 'Batter 3', 'Batter 4', 'Batter 5', 'Batter 6', 'Batter 7', 'Batter 8', 'Batter 9', 'Batter 10', 'Batter 11']
    : ['Bowler 1', 'Bowler 2', 'Bowler 3', 'Bowler 4', 'Bowler 5'];
}

/**
 * Generates a realistic cricket delivery outcome using weighted probabilities.
 */
function sampleDeliveryOutcome(rng = Math.random) {
  const r = rng();
  if (r < 0.24) return { runs: 0, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.56) return { runs: 1, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.69) return { runs: 2, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.72) return { runs: 3, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.84) return { runs: 4, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.90) return { runs: 6, extras: 0, extraType: 'none', wicket: false, wicketType: null };
  if (r < 0.935) {
    return {
      runs: 0,
      extras: 1,
      extraType: 'wide',
      wicket: false,
      wicketType: null,
    };
  }
  if (r < 0.955) {
    const batRuns = rng() < 0.4 ? 1 : rng() < 0.7 ? 4 : 0;
    return {
      runs: batRuns,
      extras: 1,
      extraType: 'no_ball',
      wicket: false,
      wicketType: null,
    };
  }
  const wicketType = WICKET_TYPES[Math.floor(rng() * WICKET_TYPES.length)];
  return { runs: 0, extras: 0, extraType: 'none', wicket: true, wicketType };
}

class BallSimulator {
  constructor() {
    this.timers = new Map();
    this.pausedMatches = new Set();
    this.inFlight = new Set();
    this.transitionInFlight = new Set();
    this.transitionTimers = new Map();
    this.stats = {
      ballsGenerated: 0,
      lastBallAt: null,
      startedAt: null,
    };
  }

  start(matchId = config.simulator.matchId, intervalMs = config.simulator.ballIntervalMs) {
    if (this.timers.has(matchId)) {
      return;
    }
    this.pausedMatches.delete(matchId);
    this.stats.startedAt = new Date().toISOString();

    const timer = setInterval(() => {
      if (this.pausedMatches.has(matchId)) return;
      this.step(matchId).catch((err) => {
        console.error(`[simulator] Tick error for match=${matchId}:`, err.message);
      });
    }, intervalMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    this.timers.set(matchId, { timer, intervalMs });
    console.log(`[simulator] Started continuous live simulator for '${matchId}' (interval=${intervalMs}ms)`);
  }

  stop(matchId = config.simulator.matchId) {
    const entry = this.timers.get(matchId);
    if (entry) {
      clearInterval(entry.timer);
      this.timers.delete(matchId);
    }
    const trans = this.transitionTimers.get(matchId);
    if (trans) {
      clearTimeout(trans);
      this.transitionTimers.delete(matchId);
    }
  }

  stopAll() {
    for (const matchId of Array.from(this.timers.keys())) {
      this.stop(matchId);
    }
  }

  pause(matchId = config.simulator.matchId) {
    this.pausedMatches.add(matchId);
  }

  resume(matchId = config.simulator.matchId) {
    this.pausedMatches.delete(matchId);
    if (!this.timers.has(matchId)) {
      this.start(matchId);
    }
  }

  getStatus(matchId = config.simulator.matchId) {
    const entry = this.timers.get(matchId);
    return {
      matchId,
      running: Boolean(entry) && !this.pausedMatches.has(matchId),
      paused: this.pausedMatches.has(matchId),
      intervalMs: entry ? entry.intervalMs : config.simulator.ballIntervalMs,
      oversPerInnings: config.simulator.oversPerInnings,
      ballsGenerated: this.stats.ballsGenerated,
      lastBallAt: this.stats.lastBallAt,
      startedAt: this.stats.startedAt,
    };
  }

  getTransitionDelayMs(status) {
    if (status === 'innings_break') return config.simulator.inningsBreakMs;
    if (status === 'completed') return config.simulator.matchResetMs;
    return null;
  }

  scheduleTransition(matchId, delayMs, fn) {
    if (this.transitionTimers.has(matchId) || this.transitionInFlight.has(matchId)) {
      return false;
    }
    const t = setTimeout(async () => {
      if (this.transitionTimers.get(matchId) !== t) return;
      try {
        await fn();
      } catch (err) {
        console.error(`[simulator] Transition error for match=${matchId}:`, err.message);
      } finally {
        if (this.transitionTimers.get(matchId) === t) {
          this.transitionTimers.delete(matchId);
        }
      }
    }, delayMs);
    if (typeof t.unref === 'function') t.unref();
    this.transitionTimers.set(matchId, t);
    return true;
  }

  scheduleAutoTransition(matchId, status, { isRecovery = false } = {}) {
    const delayMs = this.getTransitionDelayMs(status);
    if (delayMs === null) return false;

    const scheduled = this.scheduleTransition(matchId, delayMs, () => {
      if (this.pausedMatches.has(matchId)) return undefined;
      return this.advanceMatchState(matchId);
    });

    if (scheduled && isRecovery) {
      console.log(`[simulator] Recovering '${matchId}' from '${status}' in ${delayMs}ms`);
    }
    return scheduled;
  }

  /**
   * Forces transition out of innings_break or completed status (used by timers or admin controls).
   */
  async advanceMatchState(matchId) {
    if (this.transitionInFlight.has(matchId)) {
      return null;
    }
    this.transitionInFlight.add(matchId);

    try {
      const result = await db.withTransaction(async (conn) => {
        const [matchRows] = await conn.execute(
          'SELECT * FROM matches WHERE id = ? LIMIT 1 FOR UPDATE',
          [matchId]
        );
        if (matchRows.length === 0) {
          throw new Error(`Match '${matchId}' not found.`);
        }
        const match = matchRows[0];

        if (match.status === 'innings_break') {
          const nextInnings = 2;
          await conn.execute(
            'UPDATE matches SET status = ?, current_innings = ? WHERE id = ?',
            ['live', nextInnings, matchId]
          );
          return { action: 'started_innings_2', cycle: match.match_cycle, innings: nextInnings };
        }

        if (match.status === 'completed') {
          const nextCycle = Number(match.match_cycle) + 1;
          await conn.execute(
            `INSERT INTO innings (match_id, cycle_number, innings_number, batting_team, bowling_team, status, target_runs)
             VALUES (?, ?, 1, ?, ?, 'in_progress', NULL)`,
            [matchId, nextCycle, match.team_a, match.team_b]
          );
          await conn.execute(
            `UPDATE matches
             SET status = 'live', current_innings = 1, match_cycle = ?, result_summary = NULL
             WHERE id = ?`,
            [nextCycle, matchId]
          );
          return { action: 'new_match_cycle', cycle: nextCycle, innings: 1 };
        }

        return null;
      });

      if (result) {
        const state = await matchService.getMatchState(matchId);
        eventBus.publish(`match:${matchId}`, {
          type: 'match_state',
          matchId,
          action: result.action,
          match: state,
        });
      }
      return result;
    } finally {
      this.transitionInFlight.delete(matchId);
    }
  }

  /**
   * Transactionally generates and stores the next single delivery, updates innings/match state,
   * publishes the ball via WebSocket immediately, triggers over prediction scoring, and
   * asynchronously generates AI commentary without blocking the scoreboard.
   */
  async step(matchId = config.simulator.matchId, { forceAdvanceIfPaused = false, forcedOutcome = null } = {}) {
    if (this.inFlight.has(matchId)) {
      return null;
    }
    this.inFlight.add(matchId);

    try {
      const outcomeData = await db.withTransaction(async (conn) => {
        const [matchRows] = await conn.execute(
          'SELECT * FROM matches WHERE id = ? LIMIT 1 FOR UPDATE',
          [matchId]
        );
        if (matchRows.length === 0) {
          throw new Error(`Match '${matchId}' not found.`);
        }
        const match = matchRows[0];

        if (match.status !== 'live') {
          return { skippedStatus: match.status };
        }

        const cycleNumber = Number(match.match_cycle);
        const inningsNumber = Number(match.current_innings);
        const oversLimit = Number(match.overs_limit);

        // Fetch or create active innings row
        let [inningsRows] = await conn.execute(
          `SELECT * FROM innings
           WHERE match_id = ? AND cycle_number = ? AND innings_number = ?
           LIMIT 1 FOR UPDATE`,
          [matchId, cycleNumber, inningsNumber]
        );

        if (inningsRows.length === 0) {
          const battingTeam = inningsNumber === 1 ? match.team_a : match.team_b;
          const bowlingTeam = inningsNumber === 1 ? match.team_b : match.team_a;
          const [ins] = await conn.execute(
            `INSERT INTO innings (match_id, cycle_number, innings_number, batting_team, bowling_team, status, target_runs)
             VALUES (?, ?, ?, ?, ?, 'in_progress', NULL)`,
            [matchId, cycleNumber, inningsNumber, battingTeam, bowlingTeam]
          );
          inningsRows = [{
            id: ins.insertId,
            match_id: matchId,
            cycle_number: cycleNumber,
            innings_number: inningsNumber,
            batting_team: battingTeam,
            bowling_team: bowlingTeam,
            status: 'in_progress',
            target_runs: null,
          }];
        }

        const innings = inningsRows[0];

        // Compute current innings totals strictly from persisted balls
        const [aggRows] = await conn.execute(
          `SELECT
             COALESCE(SUM(runs + extras), 0) AS total_runs,
             COALESCE(SUM(CASE WHEN wicket = 1 THEN 1 ELSE 0 END), 0) AS wickets,
             COALESCE(SUM(CASE WHEN is_legal = 1 THEN 1 ELSE 0 END), 0) AS legal_balls
           FROM balls
           WHERE match_id = ? AND cycle_number = ? AND innings_number = ?`,
          [matchId, cycleNumber, inningsNumber]
        );

        const prevRuns = Number(aggRows[0].total_runs || 0);
        const prevWickets = Number(aggRows[0].wickets || 0);
        const prevLegalBalls = Number(aggRows[0].legal_balls || 0);

        const position = matchService.computeNextBallPosition(prevLegalBalls);
        const overNumber = position.overNumber;

        // Deterministic batter & bowler selection based on match state
        const batters = getRoster(innings.batting_team, 'batters');
        const bowlers = getRoster(innings.bowling_team, 'bowlers');
        const batterIndex = Math.min(batters.length - 1, prevWickets + (prevLegalBalls % 2));
        const batterName = batters[batterIndex];
        const bowlerName = bowlers[(overNumber - 1) % bowlers.length];

        const outcome = forcedOutcome || sampleDeliveryOutcome();
        const isLegal = outcome.extraType === 'none' ? 1 : 0;
        const nextSeq = Number(match.last_seq || 0) + 1;

        // Legal balls advance ball_number (1..6); wides/no-balls record the pending slot (1..6)
        const ballNumber = position.ballNumber;

        const [insertRes] = await conn.execute(
          `INSERT INTO balls
             (match_id, innings_id, cycle_number, innings_number, seq, over_number, ball_number,
              is_legal, runs, extras, extra_type, wicket, wicket_type, batter_name, bowler_name, commentary_source)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
          [
            matchId,
            innings.id,
            cycleNumber,
            inningsNumber,
            nextSeq,
            overNumber,
            ballNumber,
            isLegal,
            outcome.runs,
            outcome.extras,
            outcome.extraType,
            outcome.wicket ? 1 : 0,
            outcome.wicketType,
            batterName,
            bowlerName,
          ]
        );

        await conn.execute('UPDATE matches SET last_seq = ? WHERE id = ?', [nextSeq, matchId]);

        const newTotalRuns = prevRuns + outcome.runs + outcome.extras;
        const newWickets = prevWickets + (outcome.wicket ? 1 : 0);
        const newLegalBalls = prevLegalBalls + isLegal;

        const overCompleted = isLegal === 1 && newLegalBalls % 6 === 0;
        const targetReached = innings.target_runs !== null && newTotalRuns >= Number(innings.target_runs);
        const maxBallsReached = newLegalBalls >= oversLimit * 6;
        const allOut = newWickets >= 10;
        const inningsEnded = targetReached || maxBallsReached || allOut;

        let transition = null;
        let resultSummary = null;

        if (inningsEnded) {
          await conn.execute(
            `UPDATE innings SET status = 'completed', completed_at = NOW() WHERE id = ?`,
            [innings.id]
          );

          if (inningsNumber === 1) {
            const targetRuns = newTotalRuns + 1;
            await conn.execute(
              `INSERT IGNORE INTO innings (match_id, cycle_number, innings_number, batting_team, bowling_team, status, target_runs)
               VALUES (?, ?, 2, ?, ?, 'in_progress', ?)`,
              [matchId, cycleNumber, innings.bowling_team, innings.batting_team, targetRuns]
            );
            await conn.execute(
              `UPDATE matches SET status = 'innings_break' WHERE id = ?`,
              [matchId]
            );
            transition = { type: 'innings_break', targetRuns };
          } else {
            const targetRuns = Number(innings.target_runs || 0);
            if (newTotalRuns >= targetRuns) {
              const wicketsLeft = Math.max(1, 10 - newWickets);
              resultSummary = `${innings.batting_team} won by ${wicketsLeft} wicket(s)`;
            } else if (newTotalRuns === targetRuns - 1) {
              resultSummary = 'Match tied!';
            } else {
              const runMargin = targetRuns - 1 - newTotalRuns;
              resultSummary = `${innings.bowling_team} won by ${runMargin} run(s)`;
            }
            await conn.execute(
              `UPDATE matches SET status = 'completed', result_summary = ? WHERE id = ?`,
              [resultSummary, matchId]
            );
            transition = { type: 'completed', resultSummary };
          }
        }

        const ballEvent = matchService.mapBallRow({
          id: insertRes.insertId,
          match_id: matchId,
          cycle_number: cycleNumber,
          innings_number: inningsNumber,
          seq: nextSeq,
          over_number: overNumber,
          ball_number: ballNumber,
          is_legal: isLegal,
          runs: outcome.runs,
          extras: outcome.extras,
          extra_type: outcome.extraType,
          wicket: outcome.wicket ? 1 : 0,
          wicket_type: outcome.wicketType,
          batter_name: batterName,
          bowler_name: bowlerName,
          commentary: null,
          commentary_source: 'pending',
          created_at: new Date(),
        });

        return {
          ballEvent,
          cycleNumber,
          inningsNumber,
          overNumber,
          overCompleted,
          transition,
          battingTeam: innings.batting_team,
          bowlingTeam: innings.bowling_team,
          newTotalRuns,
          newWickets,
          newLegalBalls,
          oversLimit,
          targetRuns: innings.target_runs !== null ? Number(innings.target_runs) : null,
        };
      });

      if (outcomeData && outcomeData.skippedStatus) {
        if (forceAdvanceIfPaused) {
          await this.advanceMatchState(matchId);
          return this.step(matchId, { forceAdvanceIfPaused: false, forcedOutcome });
        }

        // Self-heal missing transition timers (e.g. after restart or transient transition failure)
        if (
          !this.pausedMatches.has(matchId) &&
          this.timers.has(matchId) &&
          (outcomeData.skippedStatus === 'innings_break' || outcomeData.skippedStatus === 'completed')
        ) {
          this.scheduleAutoTransition(matchId, outcomeData.skippedStatus, { isRecovery: true });
        }
        return null;
      }

      this.stats.ballsGenerated += 1;
      this.stats.lastBallAt = new Date().toISOString();

      const scoreSnapshot = {
        innings: outcomeData.inningsNumber,
        battingTeam: outcomeData.battingTeam,
        bowlingTeam: outcomeData.bowlingTeam,
        runs: outcomeData.newTotalRuns,
        wickets: outcomeData.newWickets,
        legalBalls: outcomeData.newLegalBalls,
        overs: matchService.formatOvers(outcomeData.newLegalBalls),
        oversLimit: outcomeData.oversLimit,
        runRate: matchService.calculateRunRate(outcomeData.newTotalRuns, outcomeData.newLegalBalls),
        status: outcomeData.transition ? outcomeData.transition.type : 'live',
      };

      // 1. Immediately publish ball event to WebSocket subscribers (NEVER blocked by AI!)
      const wsPayload = {
        ...outcomeData.ballEvent,
        scoreSnapshot,
      };
      eventBus.publish(`match:${matchId}`, wsPayload);

      // 2. Evaluate predictions if the over just completed (or ended mid-over? Wait: only completed overs!)
      if (outcomeData.overCompleted) {
        predictionService
          .evaluateCompletedOver({
            matchId,
            cycleNumber: outcomeData.cycleNumber,
            inningsNumber: outcomeData.inningsNumber,
            overNumber: outcomeData.overNumber,
          })
          .catch((err) => {
            console.error(`[simulator] Prediction scoring failed for over ${outcomeData.overNumber}:`, err.message);
          });
      }

      // 3. Fire-and-forget AI commentary generation (updates DB + broadcasts commentary event)
      this.attachCommentaryAsync(outcomeData.ballEvent, scoreSnapshot);

      // 4. Schedule automatic continuation BEFORE non-critical DB read / WebSocket broadcast
      if (outcomeData.transition) {
        this.scheduleAutoTransition(matchId, outcomeData.transition.type);

        try {
          const state = await matchService.getMatchState(matchId);
          eventBus.publish(`match:${matchId}`, {
            type: 'match_state',
            matchId,
            action: outcomeData.transition.type,
            match: state,
          });
        } catch (err) {
          console.error(
            `[simulator] Failed broadcasting transition '${outcomeData.transition.type}' for match=${matchId}:`,
            err.message
          );
        }
      }

      return wsPayload;
    } finally {
      this.inFlight.delete(matchId);
    }
  }

  attachCommentaryAsync(ballEvent, scoreSnapshot) {
    geminiService
      .generateBallCommentary(ballEvent, scoreSnapshot)
      .then(async ({ commentary, source }) => {
        // Map 'openrouter' into existing ENUM('pending','gemini','fallback') to avoid a schema change;
        // the live WebSocket event still carries the exact provider name.
        const dbSource = source === 'openrouter' || source === 'gemini' ? 'gemini' : 'fallback';
        await db.query(
          'UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?',
          [commentary, dbSource, ballEvent.matchId, ballEvent.seq]
        );
        eventBus.publish(`match:${ballEvent.matchId}`, {
          type: 'commentary',
          matchId: ballEvent.matchId,
          seq: ballEvent.seq,
          commentary,
          source,
        });
      })
      .catch((err) => {
        console.warn(`[simulator] Failed saving commentary for seq=${ballEvent.seq}:`, err.message);
      });
  }

  /**
   * Admin manual reset: starts a fresh match cycle while keeping `seq` strictly increasing.
   */
  async resetMatchCycle(matchId = config.simulator.matchId) {
    const trans = this.transitionTimers.get(matchId);
    if (trans) {
      clearTimeout(trans);
      this.transitionTimers.delete(matchId);
    }

    const nextCycle = await db.withTransaction(async (conn) => {
      const [matchRows] = await conn.execute(
        'SELECT * FROM matches WHERE id = ? LIMIT 1 FOR UPDATE',
        [matchId]
      );
      if (matchRows.length === 0) {
        throw new Error(`Match '${matchId}' not found.`);
      }
      const match = matchRows[0];
      const cycle = Number(match.match_cycle) + 1;

      await conn.execute(
        `UPDATE innings SET status = 'completed', completed_at = NOW()
         WHERE match_id = ? AND cycle_number = ? AND status = 'in_progress'`,
        [matchId, match.match_cycle]
      );
      await conn.execute(
        `INSERT INTO innings (match_id, cycle_number, innings_number, batting_team, bowling_team, status, target_runs)
         VALUES (?, ?, 1, ?, ?, 'in_progress', NULL)`,
        [matchId, cycle, match.team_a, match.team_b]
      );
      await conn.execute(
        `UPDATE matches
         SET status = 'live', current_innings = 1, match_cycle = ?, result_summary = NULL
         WHERE id = ?`,
        [cycle, matchId]
      );
      return cycle;
    });

    const state = await matchService.getMatchState(matchId);
    eventBus.publish(`match:${matchId}`, {
      type: 'match_state',
      matchId,
      action: 'admin_reset',
      matchCycle: nextCycle,
      match: state,
    });
    return state;
  }
}

module.exports = new BallSimulator();
