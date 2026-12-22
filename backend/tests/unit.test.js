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
