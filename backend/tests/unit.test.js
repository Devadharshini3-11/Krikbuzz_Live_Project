'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const matchService = require('../services/matchService');
const predictionService = require('../services/predictionService');
const chatService = require('../services/chatService');
const geminiService = require('../services/geminiService');

describe('Cricket scoreboard & notation rules', () => {
  it('formats legal ball counts into cricket overs notation', () => {
    assert.equal(matchService.formatOvers(0), '0.0');
    assert.equal(matchService.formatOvers(5), '0.5');
    assert.equal(matchService.formatOvers(6), '1.0');
    assert.equal(matchService.formatOvers(93), '15.3');
    assert.equal(matchService.formatOvers(120), '20.0');
  });

  it('calculates run rate safely from runs and legal balls', () => {
    assert.equal(matchService.calculateRunRate(10, 0), 0);
    assert.equal(matchService.calculateRunRate(12, 6), 12);
    assert.equal(matchService.calculateRunRate(90, 60), 9);
    assert.equal(matchService.calculateRunRate(45, 33), 8.18);
  });

  it('computes 1-indexed over and ball position from legal balls', () => {
    assert.deepEqual(matchService.computeNextBallPosition(0), { overNumber: 1, ballNumber: 1, isStartOfOver: true });
    assert.deepEqual(matchService.computeNextBallPosition(5), { overNumber: 1, ballNumber: 6, isStartOfOver: false });
    assert.deepEqual(matchService.computeNextBallPosition(6), { overNumber: 2, ballNumber: 1, isStartOfOver: true });
  });

  it('formats delivery labels for wickets, extras, and runs', () => {
    assert.equal(matchService.formatBallLabel({ wicket: true, runs: 0, extras: 0, extra_type: 'none' }), 'W');
    assert.equal(matchService.formatBallLabel({ wicket: false, runs: 0, extras: 1, extra_type: 'wide' }), 'Wd');
    assert.equal(matchService.formatBallLabel({ wicket: false, runs: 4, extras: 1, extra_type: 'no_ball' }), '5Nb');
    assert.equal(matchService.formatBallLabel({ wicket: false, runs: 6, extras: 0, extra_type: 'none' }), '6');
  });
});

describe('Prediction bucket scoring rules', () => {
  it('maps total over runs into the correct bucket', () => {
    assert.equal(predictionService.bucketForRuns(0), '0-5');
    assert.equal(predictionService.bucketForRuns(5), '0-5');
    assert.equal(predictionService.bucketForRuns(6), '6-10');
    assert.equal(predictionService.bucketForRuns(10), '6-10');
    assert.equal(predictionService.bucketForRuns(11), '11+');
    assert.equal(predictionService.bucketForRuns(24), '11+');
  });

  it('awards 10 for exact, 3 for adjacent, and 0 for opposite bucket', () => {
    assert.equal(predictionService.calculatePredictionPoints('6-10', 8), 10);
    assert.equal(predictionService.calculatePredictionPoints('0-5', 5), 10);
    assert.equal(predictionService.calculatePredictionPoints('11+', 15), 10);

    assert.equal(predictionService.calculatePredictionPoints('0-5', 7), 3);
    assert.equal(predictionService.calculatePredictionPoints('6-10', 3), 3);
    assert.equal(predictionService.calculatePredictionPoints('6-10', 12), 3);
    assert.equal(predictionService.calculatePredictionPoints('11+', 8), 3);

    assert.equal(predictionService.calculatePredictionPoints('0-5', 11), 0);
    assert.equal(predictionService.calculatePredictionPoints('11+', 2), 0);
  });
});

describe('Fan chat rate limiting (5 messages per 10 seconds)', () => {
  beforeEach(() => {
    chatService.resetRateLimits();
  });

  it('allows 5 messages within 10s and blocks the 6th', () => {
    const base = 1_700_000_000_000;
    for (let i = 0; i < 5; i += 1) {
      const res = chatService.checkUserRateLimit(42, base + i * 500);
      assert.equal(res.allowed, true);
    }
    const blocked = chatService.checkUserRateLimit(42, base + 3000);
    assert.equal(blocked.allowed, false);
    assert.ok(blocked.retryAfterMs > 0);

    // After 10 seconds slide past the first message, allow again
    const allowedAgain = chatService.checkUserRateLimit(42, base + 10_001);
    assert.equal(allowedAgain.allowed, true);
  });

  it('tracks rate limits independently per user', () => {
    const base = 1_700_000_000_000;
    for (let i = 0; i < 5; i += 1) {
      chatService.checkUserRateLimit(1, base);
    }
    assert.equal(chatService.checkUserRateLimit(1, base + 100).allowed, false);
    assert.equal(chatService.checkUserRateLimit(2, base + 100).allowed, true);
  });
});

describe('Gemini AI fallbacks, grounding & moderation', () => {
  it('generates deterministic fallback commentary grounded in ball facts', () => {
    const fourText = geminiService.generateFallbackCommentary({
      seq: 1, over: 1, ball: 2, batter: 'A. Sharma', bowler: 'M. Siraj',
      runs: 4, extras: 0, extraType: 'none', wicket: false, wicketType: null,
    });
    assert.match(fourText, /A\. Sharma/);
    assert.match(fourText, /M\. Siraj/);
    assert.match(fourText, /FOUR|Boundary/i);

    const wicketText = geminiService.generateFallbackCommentary({
      seq: 2, over: 1, ball: 3, batter: 'R. Verma', bowler: 'M. Siraj',
      runs: 0, extras: 0, extraType: 'none', wicket: true, wicketType: 'bowled',
    });
    assert.match(wicketText, /R\. Verma/);
    assert.match(wicketText, /bowled/i);

    const wideText = geminiService.generateFallbackCommentary({
      seq: 3, over: 1, ball: 4, batter: 'K. Nair', bowler: 'H. Patel',
      runs: 0, extras: 1, extraType: 'wide', wicket: false, wicketType: null,
    });
    assert.match(wideText, /wide/i);
  });

  it('blocks abusive or scam chat messages with local fallback moderation', () => {
    assert.equal(geminiService.runLocalModeration('What a fantastic six!').allowed, true);
    assert.equal(geminiService.runLocalModeration('Go Strikers, great bowling!').allowed, true);
    assert.equal(geminiService.runLocalModeration('You are a fucking idiot').allowed, false);
    assert.equal(geminiService.runLocalModeration('I will kill you').allowed, false);
    assert.equal(geminiService.runLocalModeration('Click here to win free crypto').allowed, false);
  });

  it('answers grounded statistical questions from DB stats and refuses unstored questions', () => {
    const mockStats = {
      match: {
        lastSeq: 12,
        scoreboard: {
          innings: 1,
          battingTeam: 'India AI Strikers',
          bowlingTeam: 'Royal Challengers XI',
          runs: 22,
          wickets: 1,
          overs: '2.0',
          runRate: 11,
          extras: 2,
          fours: 2,
          sixes: 1,
          lastCompletedOver: { over: 2, runs: 12, wickets: 0 },
          chase: null,
        },
      },
      allBatters: [{ name: 'A. Sharma', runs: 14, balls: 7, fours: 2, sixes: 1 }],
      topScorer: { name: 'A. Sharma', runs: 14, balls: 7, fours: 2, sixes: 1 },
      topWicketTaker: { name: 'M. Siraj', wickets: 1, runsConceded: 8, overs: '1.0', economy: 8 },
      lastBoundary: { runs: 6, batter: 'A. Sharma', bowler: 'H. Patel', innings: 1, over: 2, ball: 5 },
      lastWicket: { batter: 'R. Verma', wicketType: 'caught', bowler: 'M. Siraj', innings: 1, over: 1, ball: 4 },
    };

    assert.match(geminiService.tryDeterministicAnswer('Who is the top scorer?', mockStats), /A\. Sharma.*14/);
    assert.match(geminiService.tryDeterministicAnswer('What is the current score?', mockStats), /22\/1.*2\.0/);
    assert.match(geminiService.tryDeterministicAnswer('How many runs were scored in the last over?', mockStats), /12 runs/);
    assert.match(geminiService.tryDeterministicAnswer('Who scored the last boundary?', mockStats), /6.*A\. Sharma/);
    assert.match(geminiService.tryDeterministicAnswer('What is the current run rate?', mockStats), /11\.00/);
    assert.equal(
      geminiService.tryDeterministicAnswer('What is the weather forecast tomorrow?', mockStats),
      geminiService.INSUFFICIENT_DATA_MSG
    );
  });
});

describe('OpenRouter AI provider (mocked fetch — zero live API calls)', () => {
  const config = require('../config/env');
  let origFetch;
  let origOr;
  let origGemini;

  beforeEach(() => {
    origFetch = global.fetch;
    origOr = { ...config.openrouter };
    origGemini = { ...config.gemini };
    geminiService.resetAiRuntimeState();
    config.openrouter.apiKey = 'test-or-placeholder-key';
    config.openrouter.model = 'openrouter/free';
    config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';
    config.openrouter.commentaryMinIntervalMs = 15000;
    config.openrouter.cooldownMs = 60000;
    config.gemini.apiKey = 'test-gemini-placeholder-key';
  });

  function restoreEnv() {
    global.fetch = origFetch;
    Object.assign(config.openrouter, origOr);
    Object.assign(config.gemini, origGemini);
    geminiService.resetAiRuntimeState();
  }

  it('prioritizes OpenRouter over Gemini when both keys are configured', () => {
    try {
      assert.equal(geminiService.getActiveProvider(), 'openrouter');
      assert.equal(geminiService.getActiveModel(), 'openrouter/free');
    } finally {
      restoreEnv();
    }
  });

  it('calls /chat/completions for key deliveries and throttles routine/rapid balls', async () => {
    const calls = [];
    global.fetch = async (url, opts) => {
      calls.push({ url, body: JSON.parse(opts.body), auth: opts.headers.Authorization });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: 'FOUR! A. Sharma drives M. Siraj cleanly to the rope.' } }],
        }),
      };
    };

    try {
      // Routine dot ball must NOT trigger an API call
      const dotRes = await geminiService.generateBallCommentary({
        seq: 1, innings: 1, over: 1, ball: 1, batter: 'A. Sharma', bowler: 'M. Siraj',
        runs: 0, extras: 0, extraType: 'none', totalRuns: 0, isLegal: true, wicket: false, wicketType: null,
      });
      assert.equal(dotRes.source, 'fallback');
      assert.equal(calls.length, 0);

      // Boundary ball DOES trigger OpenRouter
      const fourRes = await geminiService.generateBallCommentary({
        seq: 2, innings: 1, over: 1, ball: 2, batter: 'A. Sharma', bowler: 'M. Siraj',
        runs: 4, extras: 0, extraType: 'none', totalRuns: 4, isLegal: true, wicket: false, wicketType: null,
      });
      assert.equal(fourRes.source, 'openrouter');
      assert.match(fourRes.commentary, /FOUR/);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
      assert.equal(calls[0].body.model, 'openrouter/free');
      assert.equal(calls[0].body.max_tokens, geminiService.TOKEN_LIMITS.commentary);
      assert.deepEqual(calls[0].body.reasoning, { effort: 'none', exclude: true });
      assert.equal(calls[0].auth, 'Bearer test-or-placeholder-key');

      // Immediate second boundary within min interval is throttled to fallback
      const sixRes = await geminiService.generateBallCommentary({
        seq: 3, innings: 1, over: 1, ball: 3, batter: 'A. Sharma', bowler: 'M. Siraj',
        runs: 6, extras: 0, extraType: 'none', totalRuns: 6, isLegal: true, wicket: false, wicketType: null,
      });
      assert.equal(sixRes.source, 'fallback');
      assert.equal(calls.length, 1);
    } finally {
      restoreEnv();
    }
  });

  it('falls back safely on empty response, finish_reason truncation, and reasoning token exhaustion', async () => {
    const sampleBall = {
      seq: 10, innings: 1, over: 2, ball: 4, batter: 'K. Nair', bowler: 'H. Patel',
      runs: 4, extras: 0, extraType: 'none', totalRuns: 4, isLegal: true, wicket: false, wicketType: null,
    };

    try {
      // 1. Empty visible content (HTTP 200)
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: '', reasoning: 'SECRET_THOUGHT' } }],
          usage: { completion_tokens: 120, completion_tokens_details: { reasoning_tokens: 120 } },
        }),
      });
      const emptyRes = await geminiService.generateBallCommentary(sampleBall);
      assert.equal(emptyRes.source, 'fallback');
      assert.match(emptyRes.commentary, /K\. Nair/);
      assert.ok(!emptyRes.commentary.includes('SECRET_THOUGHT'));

      // 2. Truncated response (finish_reason === 'length')
      geminiService.resetAiRuntimeState();
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: 'length', message: { content: 'What a gorgeous stroke — that raced away for a' } }],
          usage: { completion_tokens: 300, completion_tokens_details: { reasoning_tokens: 288 } },
        }),
      });
      const truncRes = await geminiService.generateBallCommentary(sampleBall);
      assert.equal(truncRes.source, 'fallback');
      assert.match(truncRes.commentary, /FOUR|Boundary/i);

      // 3. Reasoning consumed almost entire completion budget (even with finish_reason: 'stop')
      geminiService.resetAiRuntimeState();
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: 'Four!', reasoning: 'HIDDEN_CHAIN' } }],
          usage: { completion_tokens: 292, completion_tokens_details: { reasoning_tokens: 288 } },
        }),
      });
      const exhaustedRes = await geminiService.generateBallCommentary(sampleBall);
      assert.equal(exhaustedRes.source, 'fallback');
      assert.ok(!exhaustedRes.commentary.includes('HIDDEN_CHAIN'));
    } finally {
      restoreEnv();
    }
  });

  it('falls back cleanly on invalid JSON for innings summary and chat moderation', async () => {
    const stats = {
      match: {
        id: 'demo', matchCycle: 1, currentInnings: 1, lastSeq: 12,
        innings: [{
          inningsNumber: 1, battingTeam: 'India AI Strikers', bowlingTeam: 'Royal Challengers XI',
          status: 'in_progress', totalRuns: 24, wickets: 1, overs: '2.0', runRate: 12,
          fours: 2, sixes: 1, totalExtras: 1, targetRuns: null,
        }],
      },
      allBatters: [{ name: 'A. Sharma', innings: 1, runs: 15, balls: 6, fours: 2, sixes: 1 }],
      allBowlers: [{ name: 'M. Siraj', innings: 1, wickets: 1, runsConceded: 10, overs: '1.0', economy: 10 }],
      overs: [],
    };

    try {
      global.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ finish_reason: 'stop', message: { content: '{not valid json...' } }],
          usage: { completion_tokens: 40 },
        }),
      });

      const summary = await geminiService.generateInningsSummary(stats, 1);
      assert.equal(summary.source, 'fallback');
      assert.equal(summary.highlights.length, 3);
      assert.match(summary.highlights[0], /24\/1/);

      const mod = await geminiService.moderateChatMessage('Nice bowling today!');
      assert.equal(mod.allowed, true);
      assert.equal(mod.source, 'local_fallback');
    } finally {
      restoreEnv();
    }
  });

  it('activates rate-limit cooldown on HTTP 429 and falls back safely without retrying paid models', async () => {
    let fetchCount = 0;
    global.fetch = async () => {
      fetchCount += 1;
      return {
        ok: false,
        status: 429,
        headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? '30' : null) },
      };
    };

    try {
      const res1 = await geminiService.generateBallCommentary({
        seq: 4, innings: 1, over: 1, ball: 4, batter: 'A. Sharma', bowler: 'M. Siraj',
        runs: 0, extras: 0, extraType: 'none', totalRuns: 0, isLegal: true, wicket: true, wicketType: 'bowled',
      });
      assert.equal(res1.source, 'fallback');
      assert.equal(fetchCount, 1);
      assert.equal(geminiService.isOpenRouterInCooldown(), true);

      // Next call during cooldown skips HTTP completely
      const res2 = await geminiService.answerMatchQuestion('Summarize momentum so far', {
        match: {
          id: 'demo', title: 'Demo', status: 'live', currentInnings: 1, oversLimit: 5, lastSeq: 4,
          scoreboard: { battingTeam: 'A', bowlingTeam: 'B', runs: 10, wickets: 1, overs: '0.4', runRate: 15, extras: 0, fours: 1, sixes: 0, lastCompletedOver: null, chase: null },
        },
        allBatters: [], allBowlers: [], topScorer: null, topWicketTaker: null, lastBoundary: null, lastWicket: null, overs: [],
      });
      assert.equal(res2.answer, geminiService.INSUFFICIENT_DATA_MSG);
      assert.equal(res2.source, 'fallback');
      assert.equal(fetchCount, 1);
    } finally {
      restoreEnv();
    }
  });

  it('supports mocked OpenRouter innings summary with 3 highlights and caching', async () => {
    let fetchCount = 0;
    global.fetch = async () => {
      fetchCount += 1;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{
            message: {
              content: JSON.stringify({
                highlights: [
                  'India AI Strikers scored 42/2 in 5.0 overs.',
                  'A. Sharma led the batting with 24 off 12 balls.',
                  'M. Siraj claimed 2/14 in 2.0 overs.',
                ],
              }),
            },
          }],
        }),
      };
    };

    const stats = {
      match: {
        id: 'demo', matchCycle: 1, currentInnings: 1, lastSeq: 30,
        innings: [{
          inningsNumber: 1, battingTeam: 'India AI Strikers', bowlingTeam: 'Royal Challengers XI',
          status: 'completed', totalRuns: 42, wickets: 2, overs: '5.0', runRate: 8.4,
          fours: 3, sixes: 2, totalExtras: 2, targetRuns: null,
        }],
      },
      allBatters: [{ name: 'A. Sharma', innings: 1, runs: 24, balls: 12, fours: 2, sixes: 2 }],
      allBowlers: [{ name: 'M. Siraj', innings: 1, wickets: 2, runsConceded: 14, overs: '2.0', economy: 7 }],
      overs: [],
    };

    try {
      const first = await geminiService.generateInningsSummary(stats, 1);
      assert.equal(first.source, 'openrouter');
      assert.equal(first.highlights.length, 3);
      assert.equal(fetchCount, 1);

      // Repeated call uses cache
      const second = await geminiService.generateInningsSummary(stats, 1);
      assert.equal(second.source, 'openrouter');
      assert.equal(fetchCount, 1);
    } finally {
      restoreEnv();
    }
  });

  it('moderates chat via OpenRouter JSON response and redacts secrets in error messages', async () => {
    global.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: '{"allowed": false, "reason": "Inappropriate content"}' } }],
      }),
    });

    try {
      const mod = await geminiService.moderateChatMessage('Borderline rude message');
      assert.equal(mod.allowed, false);
      assert.equal(mod.source, 'openrouter');

      const sanitized = geminiService.sanitizeErrorMessage(
        new Error('Failed with Bearer test-or-placeholder-key and ?key=test-gemini-placeholder-key')
      );
      assert.ok(!sanitized.includes('test-or-placeholder-key'));
      assert.ok(!sanitized.includes('test-gemini-placeholder-key'));
      assert.match(sanitized, /\[REDACTED\]/);
    } finally {
      restoreEnv();
    }
  });
});
