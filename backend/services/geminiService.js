'use strict';

const config = require('../config/env');

const INSUFFICIENT_DATA_MSG = "I don't have enough match data to answer that question.";

// Generous output budgets so reasoning-capable models have room to emit complete responses
const TOKEN_LIMITS = {
  commentary: 350,
  askMatch: 600,
  inningsSummary: 750,
  moderation: 200,
};

// Local safety patterns used both as a fast pre-filter and as fallback moderation
const BLOCKED_PATTERNS = [
  /\b(fuck|fucking|fucker|shit|bullshit|bitch|asshole|bastard|dickhead|motherfucker|cunt|slut|whore)\b/i,
  /\b(idiot|moron|stupid\s+fool|loser|dumbass|scumbag|trash\s+human)\b/i,
  /\b(kill\s+yourself|kys|i\s+will\s+kill|die\s+you|go\s+die|murder\s+you|shoot\s+you|bomb\s+you)\b/i,
  /\b(nigger|nigga|faggot|retard|chink|spic|kike)\b/i,
  /\b(free\s+crypto|double\s+your\s+money|whatsapp\s+me\s+for|click\s+here\s+to\s+win)\b/i,
  /\b(cheat\s+fix|match\s+is\s+rigged\s+scam|send\s+otp|share\s+password)\b/i,
];

// Rate-limit & caching state for free-tier protection
let openrouterCooldownUntil = 0;
let lastCommentaryCallAt = 0;
const inningsSummaryCache = new Map();

function sanitizeErrorMessage(err) {
  let msg = err && err.message ? String(err.message) : String(err || 'Unknown AI error');
  if (config.openrouter.apiKey) {
    msg = msg.split(config.openrouter.apiKey).join('[REDACTED]');
  }
  if (config.gemini.apiKey) {
    msg = msg.split(config.gemini.apiKey).join('[REDACTED]');
  }
  msg = msg.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
  msg = msg.replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]');
  return msg.slice(0, 240);
}

function resetAiRuntimeState() {
  openrouterCooldownUntil = 0;
  lastCommentaryCallAt = 0;
  inningsSummaryCache.clear();
}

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

function isOpenRouterConfigured() {
  return Boolean(config.openrouter && config.openrouter.apiKey);
}

function isGeminiConfigured() {
  return Boolean(config.gemini && config.gemini.apiKey);
}

function getActiveProvider() {
  if (isOpenRouterConfigured()) return 'openrouter';
  if (isGeminiConfigured()) return 'gemini';
  return 'fallback';
}

function getActiveModel() {
  const provider = getActiveProvider();
  if (provider === 'openrouter') return config.openrouter.model;
  if (provider === 'gemini') return config.gemini.model;
  return null;
}

function isOpenRouterInCooldown(nowMs = Date.now()) {
  return nowMs < openrouterCooldownUntil;
}

function getAiStatus() {
  const provider = getActiveProvider();
  return {
    provider,
    model: getActiveModel(),
    openrouterConfigured: isOpenRouterConfigured(),
    geminiConfigured: isGeminiConfigured(),
    inCooldown: provider === 'openrouter' ? isOpenRouterInCooldown() : false,
    commentaryMinIntervalMs: config.openrouter.commentaryMinIntervalMs,
    moderationFailClosed: config.moderation.failClosed,
  };
}

function setOpenRouterCooldown(response, nowMs = Date.now()) {
  const fallbackCooldown = config.openrouter.cooldownMs || 60000;
  let durationMs = fallbackCooldown;

  if (response && response.headers && typeof response.headers.get === 'function') {
    const retryAfter = response.headers.get('retry-after');
    if (retryAfter) {
      const seconds = Number.parseFloat(retryAfter);
      if (Number.isFinite(seconds) && seconds > 0) {
        durationMs = Math.min(5 * 60 * 1000, Math.max(1000, Math.round(seconds * 1000)));
      }
    }
  }

  openrouterCooldownUntil = nowMs + durationMs;
}

/**
 * Extracts JSON safely even if a model wraps output in markdown fences.
 */
function parseJsonResponse(rawText) {
  const trimmed = String(rawText || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}

async function callOpenRouter(prompt, { systemInstruction = '', temperature = 0.2, maxTokens = 256, jsonMode = false } = {}) {
  if (!isOpenRouterConfigured()) {
    throw new Error('OPENROUTER_API_KEY is not configured.');
  }
  if (isOpenRouterInCooldown()) {
    throw new Error('OpenRouter is temporarily in rate-limit cooldown.');
  }

  const endpoint = `${config.openrouter.baseUrl}/chat/completions`;
  const messages = [];
  if (systemInstruction) {
    messages.push({ role: 'system', content: systemInstruction });
  }
  messages.push({ role: 'user', content: prompt });

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${config.openrouter.apiKey}`,
    'X-Title': config.openrouter.appName || 'Krikbuzz Live',
  };
  if (config.openrouter.siteUrl) {
    headers['HTTP-Referer'] = config.openrouter.siteUrl;
  }

  // Always use the exact configured model (never auto-switch to a paid model)
  // Use OpenRouter's documented unified `reasoning` parameter to disable reasoning where supported
  // and exclude any reasoning trace from responses.
  const body = {
    model: config.openrouter.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    reasoning: {
      effort: 'none',
      exclude: true,
    },
  };
  if (jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.openrouter.timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        setOpenRouterCooldown(response);
      }
      throw new Error(`OpenRouter API HTTP ${response.status}`);
    }

    const data = await response.json();
    const choice = data?.choices?.[0];
    const finishReason = choice?.finish_reason || null;
    const usage = data?.usage || null;
    const reasoningTokens = Number(usage?.completion_tokens_details?.reasoning_tokens || 0);
    const completionTokens = Number(usage?.completion_tokens || 0);

    // Extract ONLY visible assistant content — never read or expose reasoning fields
    const content = choice?.message?.content;
    const text = Array.isArray(content)
      ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('').trim()
      : (typeof content === 'string' ? content.trim() : '');

    if (finishReason === 'length') {
      throw new Error('OpenRouter response truncated (finish_reason=length).');
    }

    if (!text) {
      throw new Error('OpenRouter API returned an empty response.');
    }

    if (reasoningTokens > 0 && completionTokens > 0 && (completionTokens - reasoningTokens) < 10) {
      throw new Error('OpenRouter token budget exhausted by reasoning tokens.');
    }

    return text;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      setOpenRouterCooldown(null);
      throw new Error('OpenRouter API request timed out.');
    }
    throw new Error(sanitizeErrorMessage(err));
  } finally {
    clearTimeout(timeout);
  }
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
      throw new Error(`Gemini API HTTP ${response.status}`);
    }

    const data = await response.json();
    const candidate = data?.candidates?.[0];
    if (candidate?.finishReason === 'MAX_TOKENS') {
      throw new Error('Gemini response truncated (MAX_TOKENS).');
    }
    const text = candidate?.content?.parts?.[0]?.text;
    if (!text || typeof text !== 'string') {
      throw new Error('Gemini API returned an empty response.');
    }
    return text.trim();
  } catch (err) {
    throw new Error(sanitizeErrorMessage(err));
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Unified provider dispatcher: prioritizes OpenRouter, falls back to Gemini if configured.
 * Never switches OpenRouter to a different/paid model automatically.
 */
async function callActiveProvider(prompt, { systemInstruction = '', temperature = 0.2, maxTokens = 256, jsonMode = false } = {}) {
  const provider = getActiveProvider();
  if (provider === 'openrouter') {
    const text = await callOpenRouter(prompt, { systemInstruction, temperature, maxTokens, jsonMode });
    return { text, source: 'openrouter' };
  }
  if (provider === 'gemini') {
    const text = await callGemini(prompt, {
      systemInstruction,
      temperature,
      maxOutputTokens: maxTokens,
      responseMimeType: jsonMode ? 'application/json' : null,
    });
    return { text, source: 'gemini' };
  }
  throw new Error('No AI provider is configured.');
}

/**
 * Decides whether a delivery warrants a live AI commentary call.
 * Protects free-model rate limits by reserving API calls for key events
 * (wickets, boundaries, no-balls) and enforcing a minimum cooldown interval.
 */
function shouldUseAiForCommentary(ball, nowMs = Date.now()) {
  if (!ball) return false;
  const provider = getActiveProvider();
  if (provider === 'fallback') return false;
  if (provider === 'openrouter' && isOpenRouterInCooldown(nowMs)) return false;

  const isKeyEvent = Boolean(
    ball.wicket ||
    Number(ball.runs) === 4 ||
    Number(ball.runs) === 6 ||
    ball.extraType === 'no_ball'
  );
  if (!isKeyEvent) return false;

  const minInterval = provider === 'openrouter'
    ? config.openrouter.commentaryMinIntervalMs
    : 0;

  if (minInterval > 0 && nowMs - lastCommentaryCallAt < minInterval) {
    return false;
  }

  return true;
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
  const nowMs = Date.now();
  if (!shouldUseAiForCommentary(ball, nowMs)) {
    return {
      commentary: generateFallbackCommentary(ball),
      source: 'fallback',
    };
  }

  lastCommentaryCallAt = nowMs;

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

    const { text, source } = await callActiveProvider(
      `Write ONE short, energetic cricket commentary sentence (max 22 words) describing ONLY this delivery:\n${JSON.stringify(facts)}`,
      {
        systemInstruction:
          'You are a concise live cricket commentator. Use ONLY the exact names, runs, extras, and wicket facts provided. Do NOT invent shots not implied, extra events, crowd stories, records, or player statistics. Output plain text only.',
        temperature: 0.4,
        maxTokens: TOKEN_LIMITS.commentary,
      }
    );

    const clean = text.replace(/^["']|["']$/g, '').replace(/\s+/g, ' ').trim();
    if (!clean || clean.length < 8) {
      throw new Error('Incomplete commentary returned after cleanup.');
    }

    return {
      commentary: clean,
      source,
    };
  } catch (err) {
    console.warn(`[ai] Commentary fallback used for seq=${ball.seq}: ${sanitizeErrorMessage(err)}`);
    return {
      commentary: generateFallbackCommentary(ball),
      source: 'fallback',
    };
  }
}

/**
 * Deterministic SQL-backed answers for straightforward statistical queries.
 * Returns null if the question needs broader natural-language reasoning via AI.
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

  // Step 2: Nuanced questions go to active AI provider with strict grounding context
  const provider = getActiveProvider();
  if (provider === 'fallback' || (provider === 'openrouter' && isOpenRouterInCooldown())) {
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
    const { text, source } = await callActiveProvider(
      `Question: ${cleanQuestion}\n\nVerified Match Database Data:\n${JSON.stringify(contextPayload)}`,
      {
        systemInstruction:
          `You are Krikbuzz Live's factual match assistant. Answer concisely using ONLY the verified database JSON provided. Never invent, extrapolate, or override any statistic, player, event, or external fact. If the provided JSON does not contain enough information to answer the question, respond with EXACTLY: "${INSUFFICIENT_DATA_MSG}"`,
        temperature: 0.1,
        maxTokens: TOKEN_LIMITS.askMatch,
      }
    );
    return {
      answer: text || INSUFFICIENT_DATA_MSG,
      source,
    };
  } catch (err) {
    console.warn(`[ai] Ask-the-match fallback: ${sanitizeErrorMessage(err)}`);
    return {
      answer: INSUFFICIENT_DATA_MSG,
      source: 'fallback',
    };
  }
}

/**
 * Builds 3 deterministic, DB-grounded highlights for an innings.
 */
function buildFallbackInningsSummary(groundedStats, inningsNumber) {
  const inningsList = (groundedStats && groundedStats.match && groundedStats.match.innings) || [];
  const inn = inningsList.find((item) => Number(item.inningsNumber) === Number(inningsNumber)) || inningsList[0];

  if (!inn) {
    return [
      'No innings data is currently available in the database.',
      'Play will begin automatically when the live simulator posts deliveries.',
      'Check back once balls have been bowled for full statistical highlights.',
    ];
  }

  const batters = (groundedStats.allBatters || [])
    .filter((b) => Number(b.innings) === Number(inn.inningsNumber));
  const bowlers = (groundedStats.allBowlers || [])
    .filter((b) => Number(b.innings) === Number(inn.inningsNumber));

  const topBat = batters[0];
  const topBowl = bowlers[0];

  const h1 = `${inn.battingTeam} posted ${inn.totalRuns}/${inn.wickets} in ${inn.overs} overs (RR ${Number(inn.runRate || 0).toFixed(2)}), with ${inn.fours} four(s), ${inn.sixes} six(es), and ${inn.totalExtras} extra(s).`;
  const h2 = topBat
    ? `Top batting effort: ${topBat.name} scored ${topBat.runs} run(s) off ${topBat.balls} ball(s) (${topBat.fours}x4, ${topBat.sixes}x6).`
    : 'No batter statistics have been recorded yet in this innings.';
  const h3 = topBowl
    ? `Leading bowler: ${topBowl.name} returned figures of ${topBowl.wickets}/${topBowl.runsConceded} in ${topBowl.overs} overs (economy ${Number(topBowl.economy || 0).toFixed(2)}).`
    : 'No bowler statistics have been recorded yet in this innings.';

  return [h1, h2, h3];
}

/**
 * Generates an innings summary with exactly 3 highlights.
 * Results are cached per match cycle, innings, and status to protect free-tier rate limits.
 */
async function generateInningsSummary(groundedStats, inningsNumber = null) {
  const match = groundedStats && groundedStats.match;
  if (!match) {
    return {
      innings: 1,
      highlights: buildFallbackInningsSummary(groundedStats, 1),
      source: 'fallback',
    };
  }

  const targetInnings = Number.parseInt(inningsNumber, 10) || Number(match.currentInnings || 1);
  const inn = (match.innings || []).find((item) => Number(item.inningsNumber) === targetInnings);
  const cacheKey = `${match.id}:${match.matchCycle}:${targetInnings}:${match.lastSeq}:${inn ? inn.status : 'none'}`;
  const cached = inningsSummaryCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const fallbackHighlights = buildFallbackInningsSummary(groundedStats, targetInnings);
  const provider = getActiveProvider();
  if (!inn || provider === 'fallback' || (provider === 'openrouter' && isOpenRouterInCooldown())) {
    return {
      innings: targetInnings,
      battingTeam: inn ? inn.battingTeam : null,
      bowlingTeam: inn ? inn.bowlingTeam : null,
      status: inn ? inn.status : null,
      highlights: fallbackHighlights,
      source: 'fallback',
    };
  }

  const inningsBatters = (groundedStats.allBatters || [])
    .filter((b) => Number(b.innings) === targetInnings)
    .slice(0, 6);
  const inningsBowlers = (groundedStats.allBowlers || [])
    .filter((b) => Number(b.innings) === targetInnings)
    .slice(0, 5);
  const inningsOvers = (groundedStats.overs || [])
    .filter((o) => Number(o.innings) === targetInnings);

  const facts = {
    innings: targetInnings,
    battingTeam: inn.battingTeam,
    bowlingTeam: inn.bowlingTeam,
    status: inn.status,
    totalRuns: inn.totalRuns,
    wickets: inn.wickets,
    overs: inn.overs,
    runRate: inn.runRate,
    extras: inn.totalExtras,
    fours: inn.fours,
    sixes: inn.sixes,
    targetRuns: inn.targetRuns,
    topBatters: inningsBatters,
    topBowlers: inningsBowlers,
    oversBreakdown: inningsOvers,
  };

  try {
    const { text, source } = await callActiveProvider(
      `Summarize this cricket innings in EXACTLY 3 concise factual highlights using ONLY the JSON data below.\nReturn ONLY valid JSON: {"highlights": ["...", "...", "..."]}\n\n${JSON.stringify(facts)}`,
      {
        systemInstruction:
          'You are a factual cricket analyst. Output ONLY valid JSON with a "highlights" array of exactly 3 short sentences. Use ONLY numbers, teams, and player names from the provided JSON. Never invent stats or events.',
        temperature: 0.2,
        maxTokens: TOKEN_LIMITS.inningsSummary,
        jsonMode: true,
      }
    );

    const parsed = parseJsonResponse(text);
    const highlights = Array.isArray(parsed && parsed.highlights)
      ? parsed.highlights.map((h) => String(h || '').trim()).filter(Boolean).slice(0, 3)
      : [];

    if (highlights.length !== 3) {
      throw new Error('Innings summary did not return 3 highlights.');
    }

    const result = {
      innings: targetInnings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      status: inn.status,
      highlights,
      source,
    };

    if (inningsSummaryCache.size > 50) {
      const oldestKey = inningsSummaryCache.keys().next().value;
      inningsSummaryCache.delete(oldestKey);
    }
    inningsSummaryCache.set(cacheKey, result);
    return result;
  } catch (err) {
    console.warn(`[ai] Innings summary fallback: ${sanitizeErrorMessage(err)}`);
    return {
      innings: targetInnings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      status: inn.status,
      highlights: fallbackHighlights,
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

  const provider = getActiveProvider();
  if (provider === 'fallback' || (provider === 'openrouter' && isOpenRouterInCooldown())) {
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
    const { text: raw, source } = await callActiveProvider(
      `Classify whether the following live cricket fan chat message is safe to display publicly. Flag hate speech, slurs, harassment, threats, sexual/explicit content, severe profanity, doxxing, or spam/scams. Allow normal sports banter and excitement (e.g., "What a shot!", "Bowling is tough today", "Go Strikers!").\n\nReturn ONLY JSON: {"allowed": true|false, "reason": "short reason"}\n\nMessage: ${JSON.stringify(String(text))}`,
      {
        systemInstruction:
          'You are a strict content moderation classifier for a family-friendly sports fan chat. Output valid JSON only.',
        temperature: 0,
        maxTokens: TOKEN_LIMITS.moderation,
        jsonMode: true,
      }
    );

    const parsed = parseJsonResponse(raw);
    if (typeof parsed.allowed !== 'boolean') {
      throw new Error('Moderation JSON missing boolean "allowed".');
    }

    return {
      allowed: parsed.allowed,
      reason: parsed.allowed ? null : (parsed.reason || 'Message violates community safety guidelines.'),
      source,
    };
  } catch (err) {
    console.warn(`[ai] Moderation fallback triggered: ${sanitizeErrorMessage(err)}`);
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
  TOKEN_LIMITS,
  isOpenRouterConfigured,
  isGeminiConfigured,
  getActiveProvider,
  getActiveModel,
  getAiStatus,
  isOpenRouterInCooldown,
  shouldUseAiForCommentary,
  sanitizeErrorMessage,
  resetAiRuntimeState,
  generateFallbackCommentary,
  generateBallCommentary,
  tryDeterministicAnswer,
  answerMatchQuestion,
  buildFallbackInningsSummary,
  generateInningsSummary,
  runLocalModeration,
  moderateChatMessage,
};
