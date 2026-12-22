'use strict';

const config = require('../config/env');

const INSUFFICIENT_DATA_MSG = "I don't have enough match data to answer that question.";

// Local safety patterns used both as a fast pre-filter and as fallback moderation
const BLOCKED_PATTERNS = [
  /\b(fuck|fucking|fucker|shit|bullshit|bitch|asshole|bastard|dickhead|motherfucker|cunt|slut|whore)\b/i,
  /\b(idiot|moron|stupid\s+fool|loser|dumbass|scumbag|trash\s+human)\b/i,
  /\b(kill\s+yourself|kys|i\s+will\s+kill|die\s+you|go\s+die|murder\s+you|shoot\s+you|bomb\s+you)\b/i,
  /\b(nigger|nigga|faggot|retard|chink|spic|kike)\b/i,
  /\b(free\s+crypto|double\s+your\s+money|whatsapp\s+me\s+for|click\s+here\s+to\s+win)\b/i,
  /\b(cheat\s+fix|match\s+is\s+rigged\s+scam|send\s+otp|share\s+password)\b/i,
];

function normalizeForSafety(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[@4]/g, 'a')
    .replace(/[3]/g, 'e')
    .replace(/[1!|]/g, 'i')
    .replace(/[0]/g, 'o')
    .replace(/[5$]/g, 's')
    .replace(/(.)\1{2,}/g, '$1$1');
}

function runLocalModeration(text) {
  const raw = String(text || '');
  const normalized = normalizeForSafety(raw);

  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(raw) || pattern.test(normalized)) {
      return {
        allowed: false,
        reason: 'Message contains abusive, harmful, or prohibited language.',
        source: 'local_fallback',
      };
    }
  }

  return {
    allowed: true,
    reason: null,
    source: 'local_fallback',
  };
}

function isGeminiConfigured() {
  return Boolean(config.gemini.apiKey);
}

async function callGemini(prompt, { systemInstruction = '', temperature = 0.2, maxOutputTokens = 256, responseMimeType = null } = {}) {
  if (!isGeminiConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }

  const endpoint = `${config.gemini.baseUrl}/${encodeURIComponent(config.gemini.model)}:generateContent?key=${encodeURIComponent(config.gemini.apiKey)}`;
  const body = {
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }],
      },
    ],
    generationConfig: {
      temperature,
      maxOutputTokens,
    },
  };

  if (systemInstruction) {
    body.systemInstruction = {
      parts: [{ text: systemInstruction }],
    };
  }
  if (responseMimeType) {
    body.generationConfig.responseMimeType = responseMimeType;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.gemini.timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Gemini API HTTP ${response.status}: ${errText.slice(0, 200)}`);
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text || typeof text !== 'string') {
      throw new Error('Gemini API returned an empty response.');
    }
    return text.trim();
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Deterministic fallback commentary grounded strictly in ball data.
 */
function generateFallbackCommentary(ball) {
  const { batter, bowler, runs, extras, extraType, wicket, wicketType, over, ball: ballNum } = ball;
  const total = Number(runs || 0) + Number(extras || 0);
  const tag = `(${over}.${ballNum})`;

  if (wicket) {
    const how = wicketType || 'out';
    const templates = [
      `WICKET! ${bowler} strikes — ${batter} is ${how}! Big moment in over ${over}.`,
      `Gone! ${batter} departs (${how}), bowled by ${bowler}. Crucial breakthrough ${tag}.`,
      `Out! ${bowler} gets the scalp of ${batter} (${how}). Massive cheer from the bowling side.`,
    ];
    return templates[Number(ball.seq || 0) % templates.length];
  }

  if (extraType === 'wide') {
    if (total > 1) {
      return `Wide ball from ${bowler}! Goes down the leg side and ${total} extra runs are added.`;
    }
    return `Wide ball signaled against ${bowler}. An extra run to the batting side; ball to be rebowled.`;
  }

  if (extraType === 'no_ball') {
    if (runs > 0) {
      return `No-ball from ${bowler} and ${batter} punishes it for ${runs}! Total ${total} runs added.`;
    }
    return `No-ball called against ${bowler}. Extra run conceded and free hit chance coming up.`;
  }

  if (runs === 6) {
    const templates = [
      `SIX! Massive strike by ${batter} off ${bowler} — sails cleanly over the boundary rope!`,
      `Launched for SIX! ${batter} connects sweetly against ${bowler} ${tag}.`,
      `Out of the park! ${batter} deposits ${bowler} into the stands for 6 runs!`,
    ];
    return templates[Number(ball.seq || 0) % templates.length];
  }

  if (runs === 4) {
    const templates = [
      `FOUR! Crisp shot from ${batter} off ${bowler} racing away to the boundary.`,
      `Boundary! ${batter} finds the gap cleanly off ${bowler} for 4 runs ${tag}.`,
      `Lovely timing by ${batter} — beats the field off ${bowler} for a cracking FOUR!`,
    ];
    return templates[Number(ball.seq || 0) % templates.length];
  }

  if (runs === 3) {
    return `Sharp running! ${batter} works ${bowler} into the gap and completes 3 well-run runs.`;
  }
  if (runs === 2) {
    return `Two runs taken by ${batter} off ${bowler}. Good placement and quick running between the wickets.`;
  }
  if (runs === 1) {
    return `Single taken! ${batter} rotates the strike comfortably off ${bowler} ${tag}.`;
  }

  const dotTemplates = [
    `Dot ball! Disciplined line from ${bowler}, keeping ${batter} quiet.`,
    `No run. ${batter} defends solidly against ${bowler} ${tag}.`,
    `Tight delivery by ${bowler} — ${batter} unable to score off this one.`,
  ];
  return dotTemplates[Number(ball.seq || 0) % dotTemplates.length];
}

async function generateBallCommentary(ball, scoreContext = null) {
  if (!isGeminiConfigured()) {
    return {
      commentary: generateFallbackCommentary(ball),
      source: 'fallback',
    };
  }

  try {
    const facts = {
      innings: ball.innings,
      over: ball.over,
      ball: ball.ball,
      batter: ball.batter,
      bowler: ball.bowler,
      batRuns: ball.runs,
      extras: ball.extras,
      extraType: ball.extraType,
      totalRunsOnBall: ball.totalRuns,
      isLegal: ball.isLegal,
      wicket: ball.wicket,
      wicketType: ball.wicketType,
      currentScore: scoreContext
        ? `${scoreContext.battingTeam} ${scoreContext.runs}/${scoreContext.wickets} (${scoreContext.overs} ov)`
        : null,
    };

    const text = await callGemini(
      `Write ONE short, energetic cricket commentary sentence (max 22 words) describing ONLY this delivery:\n${JSON.stringify(facts)}`,
      {
        systemInstruction:
          'You are a concise live cricket commentator. Use ONLY the exact names, runs, extras, and wicket facts provided. Do NOT invent shots not implied, extra events, crowd stories, records, or player statistics. Output plain text only.',
        temperature: 0.4,
        maxOutputTokens: 80,
      }
    );

    const clean = text.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) {
      throw new Error('Empty commentary after cleanup.');
    }

    return {
      commentary: clean,
      source: 'gemini',
    };
  } catch (err) {
    console.warn(`[gemini] Commentary fallback used for seq=${ball.seq}: ${err.message}`);
    return {
      commentary: generateFallbackCommentary(ball),
      source: 'fallback',
    };
  }
}

/**
 * Deterministic SQL-backed answers for straightforward statistical queries.
 * Returns null if the question needs broader natural-language reasoning via Gemini.
 */
function tryDeterministicAnswer(question, stats) {
  const q = String(question || '').toLowerCase().trim();
  const sb = stats.match.scoreboard;
  const hasBalls = stats.match.lastSeq > 0 && (stats.allBatters.length > 0 || sb.legalBalls > 0 || sb.extras > 0);

  // Explicit out-of-scope / unstored external facts
  if (/(weather|temperature|rain|ticket|price|stadium\s+capacity|umpire|coach|injury|world\s+cup\s+history|tomorrow|next\s+match|salary|age|wife|birthday)/.test(q)) {
    return INSUFFICIENT_DATA_MSG;
  }

  // Last boundary
  if (/(last|latest|recent|previous)\s+(boundary|four|six|4|6)/.test(q) || /who\s+(hit|scored)\s+the\s+last\s+(boundary|four|six)/.test(q)) {
    if (!stats.lastBoundary) return 'No boundary has been scored yet in the current match cycle.';
    const lb = stats.lastBoundary;
    return `The last boundary was a ${lb.runs} scored by ${lb.batter} off ${lb.bowler} in innings ${lb.innings} (${lb.over}.${lb.ball}).`;
  }

  // Last wicket
  if (/(last|latest|recent|previous)\s+wicket/.test(q) || /who\s+(got|took)\s+the\s+last\s+wicket/.test(q)) {
    if (!stats.lastWicket) return 'No wickets have fallen yet in the current match cycle.';
    const lw = stats.lastWicket;
    return `The last wicket was ${lw.batter} (${lw.wicketType || 'out'}), dismissed by ${lw.bowler} in innings ${lw.innings} (${lw.over}.${lw.ball}).`;
  }

  // Last over runs
  if (/(last|previous|completed)\s+over/.test(q)) {
    if (!sb.lastCompletedOver) {
      return 'No over has been completed yet in the current innings.';
    }
    return `In over ${sb.lastCompletedOver.over} of innings ${sb.innings}, ${sb.lastCompletedOver.runs} runs were scored with ${sb.lastCompletedOver.wickets} wicket(s).`;
  }

  // Top scorer / highest run getter
  if (/(top|highest|leading|best)\s+(run\s+)?(scorer|batter|batsman)|most\s+runs/.test(q)) {
    if (!hasBalls || !stats.topScorer) return INSUFFICIENT_DATA_MSG;
    const t = stats.topScorer;
    return `The top scorer in the current match is ${t.name} with ${t.runs} run(s) off ${t.balls} ball(s) (${t.fours} fours, ${t.sixes} sixes).`;
  }

  // Top wicket taker / best bowler
  if (/(top|highest|leading|best)\s+(wicket[\s-]?taker|bowler)|most\s+wickets/.test(q)) {
    if (!hasBalls || !stats.topWicketTaker) return INSUFFICIENT_DATA_MSG;
    const b = stats.topWicketTaker;
    return `The leading bowler is ${b.name} with ${b.wickets} wicket(s) for ${b.runsConceded} run(s) in ${b.overs} overs (economy ${b.economy}).`;
  }

  // Run rate
  if (/required\s+run\s+rate|rrr/.test(q)) {
    if (!sb.chase) return 'Required run rate is only applicable during the second innings chase.';
    return `The required run rate is ${sb.chase.requiredRunRate.toFixed(2)} (${sb.chase.runsNeeded} runs needed from ${sb.chase.ballsRemaining} balls).`;
  }
  if (/run\s+rate|crr/.test(q)) {
    return `The current run rate is ${sb.runRate.toFixed(2)} runs per over (${sb.battingTeam}: ${sb.runs}/${sb.wickets} in ${sb.overs} overs).`;
  }

  // Wickets fallen
  if (/how\s+many\s+wickets|wickets?\s+(fallen|down|lost)|total\s+wickets/.test(q)) {
    return `${sb.wickets} wicket(s) have fallen in the current innings (${sb.battingTeam}: ${sb.runs}/${sb.wickets} in ${sb.overs} overs).`;
  }

  // Extras
  if (/\bextras?\b|\bwides?\b|\bno[\s-]?balls?\b/.test(q)) {
    return `${sb.battingTeam} have received ${sb.extras} extra run(s) so far in innings ${sb.innings}.`;
  }

  // Target / chase
  if (/\btarget\b|\bneed\s+to\s+win\b|\bchase\b/.test(q)) {
    if (!sb.chase) return 'This is the first innings — no target has been set yet.';
    return `The target is ${sb.chase.target}. ${sb.battingTeam} need ${sb.chase.runsNeeded} run(s) from ${sb.chase.ballsRemaining} ball(s) (RRR ${sb.chase.requiredRunRate.toFixed(2)}).`;
  }

  // Current score / overs / match status
  if (/current\s+score|what.*score|score\s+now|how\s+many\s+runs|status|which\s+over|how\s+many\s+overs/.test(q)) {
    let ans = `Current score: ${sb.battingTeam} ${sb.runs}/${sb.wickets} in ${sb.overs} overs (RR ${sb.runRate.toFixed(2)}) vs ${sb.bowlingTeam}, innings ${sb.innings}.`;
    if (sb.chase) {
      ans += ` Target: ${sb.chase.target} (need ${sb.chase.runsNeeded} off ${sb.chase.ballsRemaining} balls).`;
    }
    return ans;
  }

  // Boundaries total
  if (/how\s+many\s+(fours|sixes|boundaries)/.test(q)) {
    return `In innings ${sb.innings}, ${sb.battingTeam} have hit ${sb.fours} four(s) and ${sb.sixes} six(es).`;
  }

  return null;
}

async function answerMatchQuestion(question, groundedStats) {
  const cleanQuestion = typeof question === 'string' ? question.trim() : '';

  // Step 1: Straightforward statistical questions are computed directly from SQL data
  const deterministic = tryDeterministicAnswer(cleanQuestion, groundedStats);
  if (deterministic !== null) {
    return {
      answer: deterministic,
      source: 'sql_grounded',
    };
  }

  // Step 2: Nuanced questions go to Gemini with strict grounding context
  if (!isGeminiConfigured()) {
    return {
      answer: INSUFFICIENT_DATA_MSG,
      source: 'fallback',
    };
  }

  const contextPayload = {
    matchTitle: groundedStats.match.title,
    status: groundedStats.match.status,
    currentInnings: groundedStats.match.currentInnings,
    oversLimit: groundedStats.match.oversLimit,
    scoreboard: {
      battingTeam: groundedStats.match.scoreboard.battingTeam,
      bowlingTeam: groundedStats.match.scoreboard.bowlingTeam,
      runs: groundedStats.match.scoreboard.runs,
      wickets: groundedStats.match.scoreboard.wickets,
      overs: groundedStats.match.scoreboard.overs,
      runRate: groundedStats.match.scoreboard.runRate,
      extras: groundedStats.match.scoreboard.extras,
      fours: groundedStats.match.scoreboard.fours,
      sixes: groundedStats.match.scoreboard.sixes,
      lastCompletedOver: groundedStats.match.scoreboard.lastCompletedOver,
      chase: groundedStats.match.scoreboard.chase,
    },
    topScorer: groundedStats.topScorer,
    topWicketTaker: groundedStats.topWicketTaker,
    batters: groundedStats.allBatters.slice(0, 12),
    bowlers: groundedStats.allBowlers.slice(0, 10),
    lastBoundary: groundedStats.lastBoundary,
    lastWicket: groundedStats.lastWicket,
    overs: groundedStats.overs,
    resultSummary: groundedStats.match.resultSummary,
  };

  try {
    const answer = await callGemini(
      `Question: ${cleanQuestion}\n\nVerified Match Database Data:\n${JSON.stringify(contextPayload)}`,
      {
        systemInstruction:
          `You are Krikbuzz Live's factual match assistant. Answer concisely using ONLY the verified database JSON provided. Never invent, extrapolate, or override any statistic, player, event, or external fact. If the provided JSON does not contain enough information to answer the question, respond with EXACTLY: "${INSUFFICIENT_DATA_MSG}"`,
        temperature: 0.1,
        maxOutputTokens: 200,
      }
    );
    return {
      answer: answer || INSUFFICIENT_DATA_MSG,
      source: 'gemini',
    };
  } catch (err) {
    console.warn(`[gemini] Ask-the-match fallback: ${err.message}`);
    return {
      answer: INSUFFICIENT_DATA_MSG,
      source: 'fallback',
    };
  }
}

/**
 * Mandatory AI chat moderation with safe fallback.
 */
async function moderateChatMessage(text) {
  const localResult = runLocalModeration(text);
  if (!localResult.allowed) {
    return localResult;
  }

  if (!isGeminiConfigured()) {
    if (config.moderation.failClosed) {
      return {
        allowed: false,
        unavailable: true,
        reason: 'AI moderation service is unavailable. Chat submission is temporarily disabled.',
        source: 'unavailable',
      };
    }
    return localResult;
  }

  try {
    const raw = await callGemini(
      `Classify whether the following live cricket fan chat message is safe to display publicly. Flag hate speech, slurs, harassment, threats, sexual/explicit content, severe profanity, doxxing, or spam/scams. Allow normal sports banter and excitement (e.g., "What a shot!", "Bowling is tough today", "Go Strikers!").\n\nReturn ONLY JSON: {"allowed": true|false, "reason": "short reason"}\n\nMessage: ${JSON.stringify(String(text))}`,
      {
        systemInstruction:
          'You are a strict content moderation classifier for a family-friendly sports fan chat. Output valid JSON only.',
        temperature: 0,
        maxOutputTokens: 100,
        responseMimeType: 'application/json',
      }
    );

    const parsed = JSON.parse(raw);
    if (typeof parsed.allowed !== 'boolean') {
      throw new Error('Moderation JSON missing boolean "allowed".');
    }

    return {
      allowed: parsed.allowed,
      reason: parsed.allowed ? null : (parsed.reason || 'Message violates community safety guidelines.'),
      source: 'gemini',
    };
  } catch (err) {
    console.warn(`[gemini] Moderation fallback triggered: ${err.message}`);
    if (config.moderation.failClosed) {
      return {
        allowed: false,
        unavailable: true,
        reason: 'Moderation service is temporarily unavailable. Please try again shortly.',
        source: 'unavailable',
      };
    }
    return localResult;
  }
}

module.exports = {
  INSUFFICIENT_DATA_MSG,
  isGeminiConfigured,
  generateFallbackCommentary,
  generateBallCommentary,
  tryDeterministicAnswer,
  answerMatchQuestion,
  runLocalModeration,
  moderateChatMessage,
};
