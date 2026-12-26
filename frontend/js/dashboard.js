(function () {
  'use strict';

  const MATCH_ID = 'demo';
  const { escapeHtml, formatMatchTitle, ballClass, formatTime, showToast, renderTeamCrest, renderHeader } = window.KrikUI;

  renderHeader('dashboard');

  const state = {
    match: null,
    balls: [], // newest first for commentary
    ballMap: new Map(), // seq -> ball
    chatMessages: [],
    myPredictions: [],
    leaderboard: [],
    selectedOver: null,
    ws: null,
    lastKnownSeq: 0,
  };

  // Elements
  const el = {
    statusBadge: document.getElementById('match-status-badge'),
    title: document.getElementById('match-title'),
    venue: document.getElementById('match-venue'),
    wsBadge: document.getElementById('ws-status-badge'),
    wsSeq: document.getElementById('ws-seq-label'),
    resultBanner: document.getElementById('match-result-banner'),
    battingTeam: document.getElementById('sb-batting-team'),
    battingCrest: document.getElementById('sb-batting-crest'),
    bowlingTeam: document.getElementById('sb-bowling-team'),
    bowlingCrest: document.getElementById('sb-bowling-crest'),
    progressFill: document.getElementById('innings-progress-fill'),
    progressLabel: document.getElementById('innings-progress-label'),
    progressLimit: document.getElementById('innings-progress-limit'),
    battingCountBadge: document.getElementById('batting-count-badge'),
    bowlingCountBadge: document.getElementById('bowling-count-badge'),
    inningsBadge: document.getElementById('sb-innings-badge'),
    score: document.getElementById('sb-score'),
    overs: document.getElementById('sb-overs'),
    rr: document.getElementById('sb-rr'),
    extras: document.getElementById('sb-extras'),
    boundaries: document.getElementById('sb-boundaries'),
    chase: document.getElementById('sb-chase'),
    currentOverTitle: document.getElementById('current-over-title'),
    currentOverRuns: document.getElementById('current-over-runs'),
    currentOverBalls: document.getElementById('current-over-balls'),
    recentBallsStrip: document.getElementById('recent-balls-strip'),
    overTimelineBody: document.getElementById('over-timeline-body'),
    overTimelineMeta: document.getElementById('ot-meta-badge'),
    commentaryFeed: document.getElementById('commentary-feed'),
    battingBody: document.getElementById('batting-table-body'),
    bowlingBody: document.getElementById('bowling-table-body'),
    leaderboardBody: document.getElementById('leaderboard-table-body'),
    leaderboardPodium: document.getElementById('leaderboard-podium'),
    leaderboardCountBadge: document.getElementById('leaderboard-count-badge'),
    predTargetBadge: document.getElementById('pred-target-badge'),
    predOverSelect: document.getElementById('pred-over-select'),
    predFeedback: document.getElementById('pred-feedback'),
    predAuthNote: document.getElementById('pred-auth-note'),
    predHistory: document.getElementById('pred-history'),
    chatMessages: document.getElementById('chat-messages'),
    chatError: document.getElementById('chat-error'),
    chatForm: document.getElementById('chat-form'),
    chatInput: document.getElementById('chat-input'),
    chatSendBtn: document.getElementById('chat-send-btn'),
    aiMessages: document.getElementById('ai-messages'),
    aiForm: document.getElementById('ai-form'),
    aiInput: document.getElementById('ai-input'),
    aiSendBtn: document.getElementById('ai-send-btn'),
    profileModal: document.getElementById('profile-modal'),
    profileBody: document.getElementById('profile-modal-body'),
    profileCloseBtn: document.getElementById('profile-close-btn'),
  };

  /* -------------------- Tabs -------------------- */
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.getAttribute('data-tab');
      document.querySelectorAll('.tab-btn').forEach((b) => {
        const active = b === btn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', String(active));
      });
      ['commentary', 'scorecard', 'leaderboard'].forEach((id) => {
        const panel = document.getElementById(`tab-${id}`);
        if (panel) panel.classList.toggle('hidden', id !== target);
      });
      if (target === 'scorecard') refreshStats();
      if (target === 'leaderboard') refreshLeaderboard();
    });
  });

  /* -------------------- Scoreboard Rendering -------------------- */
  function updateProgress(legalBalls, oversLimit) {
    if (!el.progressFill) return;
    const totalBalls = Math.max(1, Number(oversLimit || 5) * 6);
    const pct = Math.max(0, Math.min(100, Math.round((Number(legalBalls || 0) / totalBalls) * 100)));
    el.progressFill.style.width = `${pct}%`;
    if (el.progressLabel) el.progressLabel.textContent = `${pct}% completed`;
    if (el.progressLimit) el.progressLimit.textContent = `${oversLimit || 5} ov`;
  }

  function renderScoreboard(match) {
    if (!match || !match.scoreboard) return;
    state.match = match;
    const sb = match.scoreboard;

    el.title.textContent = formatMatchTitle(match.title);
    el.venue.textContent = match.venue ? `• ${match.venue}` : '';
    el.battingTeam.textContent = sb.battingTeam;
    if (el.battingCrest) el.battingCrest.innerHTML = renderTeamCrest(sb.battingTeam);
    el.bowlingTeam.textContent = sb.bowlingTeam;
    if (el.bowlingCrest) el.bowlingCrest.innerHTML = renderTeamCrest(sb.bowlingTeam);
    el.inningsBadge.textContent = sb.innings === 1 ? '1st Innings' : '2nd Innings';
    el.score.textContent = `${sb.runs}/${sb.wickets}`;
    el.overs.textContent = `(${sb.overs} / ${sb.oversLimit} ov)`;
    el.rr.textContent = Number(sb.runRate || 0).toFixed(2);
    el.extras.textContent = String(sb.extras || 0);
    el.boundaries.textContent = `${sb.fours || 0} / ${sb.sixes || 0}`;
    updateProgress(sb.legalBalls, sb.oversLimit);

    if (match.status === 'live') {
      el.statusBadge.className = 'badge badge-live';
      el.statusBadge.innerHTML = '<span class="live-dot"></span> LIVE';
    } else if (match.status === 'innings_break') {
      el.statusBadge.className = 'badge badge-warn';
      el.statusBadge.textContent = 'INNINGS BREAK';
    } else {
      el.statusBadge.className = 'badge badge-info';
      el.statusBadge.textContent = 'COMPLETED';
    }

    if (match.resultSummary) {
      el.resultBanner.textContent = `${match.resultSummary} — next demo match cycle starts automatically.`;
      el.resultBanner.classList.remove('hidden');
    } else if (match.status === 'innings_break' && sb.chase) {
      el.resultBanner.textContent = `Innings break! ${sb.bowlingTeam} will chase ${sb.chase.target}.`;
      el.resultBanner.classList.remove('hidden');
    } else {
      el.resultBanner.classList.add('hidden');
    }

    if (sb.chase && match.status !== 'completed') {
      el.chase.textContent = `Target ${sb.chase.target} • Need ${sb.chase.runsNeeded} off ${sb.chase.ballsRemaining} (RRR ${Number(sb.chase.requiredRunRate).toFixed(2)})`;
      el.chase.classList.remove('hidden');
    } else {
      el.chase.classList.add('hidden');
    }

    renderOverBalls(sb.currentOverBalls || []);
    renderRecentStrip();
    renderOverTimeline();
    syncPredictionControls();
  }

  function renderOverBalls(overBalls) {
    if (!overBalls.length) {
      el.currentOverTitle.textContent = 'This Over';
      el.currentOverRuns.textContent = '0 runs';
      el.currentOverBalls.innerHTML = '<span class="text-muted" style="font-size:0.82rem;">New over starting...</span>';
      return;
    }
    const overNum = overBalls[0].over;
    const total = overBalls.reduce((sum, b) => sum + Number(b.totalRuns || (b.runs + (b.extras || 0))), 0);
    el.currentOverTitle.textContent = `Over ${overNum}`;
    el.currentOverRuns.textContent = `${total} run${total === 1 ? '' : 's'}`;
    el.currentOverBalls.innerHTML = overBalls
      .map((b) => `<span class="ball-pill ${ballClass(b)}" title="${escapeHtml(b.batter)} vs ${escapeHtml(b.bowler)}">${escapeHtml(b.label)}</span>`)
      .join('');
  }

  function otBallClass(ball) {
    if (!ball) return 'ot-ball-0';
    if (Boolean(ball.wicket)) return 'ot-ball-w';
    const batRuns = Number(ball.runs || 0);
    if (batRuns === 6) return 'ot-ball-6';
    if (batRuns === 4) return 'ot-ball-4';
    if (ball.extraType && ball.extraType !== 'none') return 'ot-ball-extra';
    if (batRuns === 0) return 'ot-ball-0';
    return 'ot-ball-run';
  }

  function renderOverTimeline() {
    if (!el.overTimelineBody) return;

    if (!state.match || !state.match.scoreboard) {
      el.overTimelineBody.innerHTML = '<div class="ot-empty">Waiting for live match data...</div>';
      return;
    }

    const activeCycle = Number(state.match.matchCycle || 1);
    const activeInnings = Number(state.match.scoreboard.innings || 1);
    const matchEnded = state.match.status === 'innings_break' || state.match.status === 'completed';

    // Gather deliveries for active cycle & innings from existing frontend state only
    const inningsBalls = state.balls
      .filter((b) =>
        Number(b.innings) === activeInnings &&
        (!b.cycleNumber || Number(b.cycleNumber) === activeCycle)
      )
      .sort((a, b) => a.seq - b.seq);

    if (el.overTimelineMeta) {
      const uniqueOversCount = new Set(inningsBalls.map((b) => Number(b.over))).size;
      el.overTimelineMeta.textContent = `Innings ${activeInnings} • ${uniqueOversCount} Over${uniqueOversCount === 1 ? '' : 's'}`;
    }

    if (!inningsBalls.length) {
      el.overTimelineBody.innerHTML = '<div class="ot-empty">No deliveries bowled yet in this innings.</div>';
      return;
    }

    const latestSeq = inningsBalls[inningsBalls.length - 1].seq;

    // Group strictly by over number
    const overMap = new Map();
    for (const ball of inningsBalls) {
      const overNum = Number(ball.over);
      if (!overMap.has(overNum)) overMap.set(overNum, []);
      overMap.get(overNum).push(ball);
    }

    const sortedOvers = Array.from(overMap.keys()).sort((a, b) => b - a);
    const highestOver = sortedOvers[0];

    const completedGroups = [];
    let currentGroup = null;

    for (const overNum of sortedOvers) {
      const balls = overMap.get(overNum);
      const legalCount = balls.reduce((sum, b) => {
        const isLegal = b.isLegal !== undefined ? Boolean(b.isLegal) : (!b.extraType || b.extraType === 'none');
        return sum + (isLegal ? 1 : 0);
      }, 0);
      const totalRuns = balls.reduce((sum, b) => sum + Number(b.totalRuns !== undefined ? b.totalRuns : (Number(b.runs || 0) + Number(b.extras || 0))), 0);
      const wickets = balls.reduce((sum, b) => sum + (b.wicket ? 1 : 0), 0);
      const isComplete = matchEnded || overNum < highestOver || legalCount >= 6;
      const bowler = balls[0].bowler || '';

      const group = { overNum, balls, totalRuns, wickets, legalCount, bowler, isComplete };
      if (!currentGroup && overNum === highestOver && !isComplete) {
        currentGroup = group;
      } else {
        completedGroups.push(group);
      }
    }

    function renderBallToken(b, compact = false) {
      const isLatest = b.seq === latestSeq;
      const totalOnBall = b.totalRuns !== undefined ? b.totalRuns : (Number(b.runs || 0) + Number(b.extras || 0));
      const extraTag = b.extraType && b.extraType !== 'none' ? ` (${b.extraType})` : '';
      const tip = `Over ${b.over}.${b.ball} • ${b.batter} vs ${b.bowler} • ${b.wicket ? 'WICKET' : `${totalOnBall} run(s)`}${extraTag} • #${b.seq}`;
      const sizeCls = compact ? 'ot-ball-sm' : '';
      const latestCls = isLatest ? 'ot-latest' : '';
      return `<span class="ot-ball ${otBallClass(b)} ${sizeCls} ${latestCls}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${escapeHtml(b.label)}</span>`;
    }

    const currentHtml = currentGroup
      ? `
        <div class="ot-zone ot-zone-current">
          <div class="ot-zone-label">
            <span class="ot-live-tag"><span class="live-dot"></span> Current Over</span>
          </div>
          <article class="ot-over ot-over-current">
            <div class="ot-over-head">
              <div class="ot-over-title">
                <strong>Over ${currentGroup.overNum}</strong>
                ${currentGroup.bowler ? `<span class="ot-bowler">${escapeHtml(currentGroup.bowler)}</span>` : ''}
              </div>
              <span class="ot-over-summary mono">${currentGroup.totalRuns}R${currentGroup.wickets ? ` • <span class="ot-w-count">${currentGroup.wickets}W</span>` : ''}</span>
            </div>
            <div class="ot-balls-row">
              ${currentGroup.balls.map((b) => renderBallToken(b, false)).join('')}
            </div>
          </article>
        </div>
      `
      : '';

    const completedHtml = completedGroups.length
      ? `
        <div class="ot-zone ot-zone-completed">
          <div class="ot-zone-label">
            <span>Completed Overs</span>
            <span class="mono">${completedGroups.length}</span>
          </div>
          <div class="ot-completed-list">
            ${completedGroups.map((g) => `
              <article class="ot-over ot-over-done">
                <div class="ot-over-head">
                  <strong>Ov ${g.overNum}</strong>
                  <span class="ot-over-summary mono">${g.totalRuns}R${g.wickets ? ` <span class="ot-w-count">${g.wickets}W</span>` : ''}</span>
                </div>
                <div class="ot-balls-row">
                  ${g.balls.map((b) => renderBallToken(b, true)).join('')}
                </div>
              </article>
            `).join('')}
          </div>
        </div>
      `
      : '';

    el.overTimelineBody.innerHTML = `<div class="ot-grid">${currentHtml}${completedHtml}</div>`;
  }

  function renderRecentStrip() {
    const recent = state.balls.slice(0, 8).reverse();
    if (!recent.length) {
      el.recentBallsStrip.innerHTML = '<span class="text-muted" style="font-size:0.8rem;">No deliveries yet.</span>';
      return;
    }
    el.recentBallsStrip.innerHTML = recent
      .map((b) => `<span class="ball-pill ${ballClass(b)}" title="Seq #${b.seq}">${escapeHtml(b.label)}</span>`)
      .join('');
  }

  /* -------------------- Commentary Feed -------------------- */
  function upsertBall(ball, isNewLive = false) {
    if (!ball || typeof ball.seq !== 'number') return;
    if (ball.seq > state.lastKnownSeq) {
      state.lastKnownSeq = ball.seq;
      el.wsSeq.textContent = `seq #${ball.seq}`;
    }

    if (state.ballMap.has(ball.seq)) {
      const existing = state.ballMap.get(ball.seq);
      Object.assign(existing, ball);
    } else {
      state.ballMap.set(ball.seq, ball);
      state.balls.push(ball);
      state.balls.sort((a, b) => b.seq - a.seq);
      if (state.balls.length > 60) {
        const removed = state.balls.pop();
        state.ballMap.delete(removed.seq);
      }
    }

    renderCommentary();
    renderRecentStrip();
    renderOverTimeline();

    if (isNewLive && state.match && state.match.scoreboard) {
      const sb = state.match.scoreboard;
      if (ball.scoreSnapshot) {
        sb.runs = ball.scoreSnapshot.runs;
        sb.wickets = ball.scoreSnapshot.wickets;
        sb.overs = ball.scoreSnapshot.overs;
        sb.runRate = ball.scoreSnapshot.runRate;
        sb.legalBalls = ball.scoreSnapshot.legalBalls;
        sb.battingTeam = ball.scoreSnapshot.battingTeam;
        sb.bowlingTeam = ball.scoreSnapshot.bowlingTeam;
        sb.innings = ball.scoreSnapshot.innings;
        sb.currentOver = Math.floor(sb.legalBalls / 6) + 1;
        el.battingTeam.textContent = sb.battingTeam;
        el.bowlingTeam.textContent = sb.bowlingTeam;
        if (el.battingCrest) el.battingCrest.innerHTML = renderTeamCrest(sb.battingTeam);
        if (el.bowlingCrest) el.bowlingCrest.innerHTML = renderTeamCrest(sb.bowlingTeam);
        el.score.textContent = `${sb.runs}/${sb.wickets}`;
        el.overs.textContent = `(${sb.overs} / ${sb.oversLimit} ov)`;
        el.rr.textContent = Number(sb.runRate || 0).toFixed(2);
        updateProgress(sb.legalBalls, sb.oversLimit);
      }

      // Rebuild active over balls from state.balls in the same cycle & innings
      const overBalls = state.balls
        .filter((b) => b.innings === ball.innings && b.over === ball.over && (!b.cycleNumber || b.cycleNumber === state.match.matchCycle))
        .sort((a, b) => a.seq - b.seq);
      renderOverBalls(overBalls);

      if (ball.wicket) {
        showToast(`WICKET! ${ball.batter} dismissed by ${ball.bowler}`, 'warn');
      } else if (ball.runs === 6) {
        showToast(`SIX by ${ball.batter}!`);
      }

      syncPredictionControls();
    }
  }

  function renderCommentary() {
    if (!state.balls.length) {
      el.commentaryFeed.innerHTML = '<div class="empty-state">Waiting for the first delivery...</div>';
      return;
    }

    el.commentaryFeed.innerHTML = state.balls.slice(0, 35).map((b, idx) => {
      // Classify strictly from structured delivery fields (never from commentary text)
      const isWicket = Boolean(b.wicket);
      const batRuns = Number(b.runs || 0);
      const isSix = !isWicket && batRuns === 6;
      const isFour = !isWicket && batRuns === 4;

      const hi = isWicket ? 'highlight-w' : (isSix ? 'highlight-6' : (isFour ? 'highlight-4' : ''));
      const eventBadge = isWicket
        ? '<span class="comm-event-badge event-w">WICKET</span>'
        : (isSix
          ? '<span class="comm-event-badge event-6">SIX</span>'
          : (isFour
            ? '<span class="comm-event-badge event-4">FOUR</span>'
            : ''));
      const pop = idx === 0 ? 'pop' : '';
      const commText = b.commentary
        ? escapeHtml(b.commentary)
        : '<span class="text-muted">Generating commentary...</span>';
      const srcBadge = b.commentarySource === 'openrouter' || b.commentarySource === 'gemini'
        ? '<span class="badge badge-ai" style="font-size:0.62rem;padding:0.08rem 0.38rem;">AI</span>'
        : '';

      return `
        <article class="comm-item ${hi}">
          <div class="comm-left">
            <span class="comm-over mono">${escapeHtml(b.over)}.${escapeHtml(b.ball)}</span>
            <span class="ball-pill ${ballClass(b)} ${pop}">${escapeHtml(b.label)}</span>
          </div>
          <div>
            <div class="comm-meta">
              ${eventBadge}
              <strong>${escapeHtml(b.batter)}</strong>
              <span>to ${escapeHtml(b.bowler)}</span>
              <span class="text-muted mono">#${b.seq}</span>
              ${b.replayed ? '<span class="badge badge-info" style="font-size:0.6rem;padding:0.08rem 0.36rem;">REPLAY</span>' : ''}
              ${srcBadge}
            </div>
            <p class="comm-text">${commText}</p>
          </div>
        </article>
      `;
    }).join('');
  }

  /* -------------------- Stats & Leaderboard -------------------- */
  async function refreshStats() {
    try {
      const stats = await window.KrikAPI.getStats(MATCH_ID);
      const batters = stats.allBatters || [];
      const bowlers = stats.allBowlers || [];

      if (el.battingCountBadge) {
        el.battingCountBadge.textContent = `${batters.length} Batter${batters.length === 1 ? '' : 's'}`;
      }
      if (el.bowlingCountBadge) {
        el.bowlingCountBadge.textContent = `${bowlers.length} Bowler${bowlers.length === 1 ? '' : 's'}`;
      }

      if (batters.length) {
        const maxRuns = Math.max(1, ...batters.map((b) => Number(b.runs || 0)));
        el.battingBody.innerHTML = batters.map((b) => {
          const sr = Number(b.balls) > 0 ? ((Number(b.runs) / Number(b.balls)) * 100).toFixed(1) : '0.0';
          const barPct = Math.round((Number(b.runs || 0) / maxRuns) * 100);
          const statusTag = b.isOut
            ? '<span class="player-status status-out">OUT</span>'
            : '<span class="player-status status-in">NOT OUT</span>';
          return `
            <tr>
              <td>
                <div class="player-cell">
                  <div class="player-name-row">
                    <strong>${escapeHtml(b.name)}</strong>
                    ${statusTag}
                  </div>
                  <div class="stat-bar-track" aria-hidden="true"><div class="stat-bar-fill stat-bar-bat" style="width:${barPct}%"></div></div>
                </div>
              </td>
              <td class="num">${b.innings}</td>
              <td class="num stat-primary">${b.runs}</td>
              <td class="num text-secondary">${b.balls}</td>
              <td class="num">${b.fours}</td>
              <td class="num">${b.sixes}</td>
              <td class="num text-secondary">${sr}</td>
            </tr>
          `;
        }).join('');
      } else {
        el.battingBody.innerHTML = '<tr><td colspan="7" class="empty-state">No batting data yet.</td></tr>';
      }

      if (bowlers.length) {
        const maxWkts = Math.max(1, ...bowlers.map((b) => Number(b.wickets || 0)));
        el.bowlingBody.innerHTML = bowlers.map((b) => {
          const barPct = Number(b.wickets) > 0 ? Math.round((Number(b.wickets) / maxWkts) * 100) : 0;
          return `
            <tr>
              <td>
                <div class="player-cell">
                  <div class="player-name-row">
                    <strong>${escapeHtml(b.name)}</strong>
                  </div>
                  <div class="stat-bar-track" aria-hidden="true"><div class="stat-bar-fill stat-bar-bowl" style="width:${barPct}%"></div></div>
                </div>
              </td>
              <td class="num">${b.innings}</td>
              <td class="num text-secondary">${escapeHtml(b.overs)}</td>
              <td class="num">${b.runsConceded}</td>
              <td class="num stat-primary">${b.wickets}</td>
              <td class="num text-secondary">${Number(b.economy).toFixed(2)}</td>
            </tr>
          `;
        }).join('');
      } else {
        el.bowlingBody.innerHTML = '<tr><td colspan="6" class="empty-state">No bowling data yet.</td></tr>';
      }
    } catch (_err) {
      // ignore transient error
    }
  }

  function getUserInitials(name) {
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return 'F';
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function renderPodium(topThree, me) {
    if (!el.leaderboardPodium) return;
    if (!topThree.length) {
      el.leaderboardPodium.innerHTML = '';
      el.leaderboardPodium.classList.add('hidden');
      return;
    }

    const crownSvg = '<svg class="lb-crown" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18h18l-2-10-4.5 4L12 5 9.5 12 5 8Z"/></svg>';
    const medalLabel = { 1: '1st', 2: '2nd', 3: '3rd' };

    el.leaderboardPodium.innerHTML = topThree.map((row) => {
      const place = row.rank <= 3 ? row.rank : 3;
      const isMe = me && Number(me.id) === Number(row.userId);
      const total = Number(row.totalPredictions || 0);
      const correct = Number(row.correctPredictions || 0);
      const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

      return `
        <article class="lb-podium-card podium-${place} ${isMe ? 'is-me' : ''}">
          <div class="lb-podium-top">
            <span class="lb-medal">${medalLabel[place] || `#${row.rank}`}</span>
            ${place === 1 ? crownSvg : ''}
          </div>
          <div class="lb-avatar lb-avatar-${place}" aria-hidden="true">${escapeHtml(getUserInitials(row.username))}</div>
          <div class="lb-podium-name">
            <span title="${escapeHtml(row.username)}">${escapeHtml(row.username)}</span>
            ${isMe ? '<span class="badge badge-live lb-you-chip">YOU</span>' : ''}
          </div>
          <div class="lb-podium-pts mono">${row.totalPoints} <span>pts</span></div>
          <div class="lb-podium-sub mono">${correct}/${total} exact &bull; ${accuracy}%</div>
        </article>
      `;
    }).join('');
    el.leaderboardPodium.classList.remove('hidden');
  }

  async function refreshLeaderboard() {
    try {
      const { leaderboard } = await window.KrikAPI.getLeaderboard(MATCH_ID);
      state.leaderboard = leaderboard || [];
      const me = window.KrikAPI.getUser();

      if (el.leaderboardCountBadge) {
        const count = state.leaderboard.length;
        el.leaderboardCountBadge.textContent = `${count} Fan${count === 1 ? '' : 's'}`;
      }

      if (!state.leaderboard.length) {
        renderPodium([], me);
        el.leaderboardBody.innerHTML = '<tr><td colspan="6" class="empty-state">No scored predictions yet. Make a prediction!</td></tr>';
        return;
      }

      renderPodium(state.leaderboard.slice(0, 3), me);

      el.leaderboardBody.innerHTML = state.leaderboard.map((row) => {
        const isMe = me && Number(me.id) === Number(row.userId);
        const rankCls = row.rank <= 3 ? `rank-${row.rank}` : '';
        const total = Number(row.totalPredictions || 0);
        const correct = Number(row.correctPredictions || 0);
        const accuracy = total > 0 ? Math.round((correct / total) * 100) : 0;

        return `
          <tr class="${isMe ? 'is-me' : ''}">
            <td><span class="rank-pill ${rankCls}">${row.rank}</span></td>
            <td>
              <div class="lb-fan-cell">
                <span class="lb-mini-avatar ${row.rank <= 3 ? `lb-avatar-${row.rank}` : ''}" aria-hidden="true">${escapeHtml(getUserInitials(row.username))}</span>
                <strong>${escapeHtml(row.username)}</strong>
                ${isMe ? '<span class="badge badge-live lb-you-chip">YOU</span>' : ''}
              </div>
            </td>
            <td class="num"><strong class="lb-pts-val">${row.totalPoints}</strong></td>
            <td class="num">${correct}</td>
            <td class="num text-secondary">${total}</td>
            <td class="num">
              <div class="lb-acc-cell">
                <span class="mono">${accuracy}%</span>
                <div class="lb-acc-track" aria-hidden="true"><div class="lb-acc-fill" style="width:${accuracy}%"></div></div>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    } catch (_err) {
      // ignore
    }
  }

  /* -------------------- Predictions -------------------- */
  function showPredFeedback(msg, kind = 'info') {
    el.predFeedback.textContent = msg;
    el.predFeedback.className = `alert alert-${kind}`;
  }

  function syncPredictionControls() {
    if (!state.match || !state.match.scoreboard) return;
    const sb = state.match.scoreboard;
    const user = window.KrikAPI.getUser();
    const limit = Number(sb.oversLimit || 5);
    const activeInnings = Number(sb.innings);
    const nextPredictableOver = sb.legalBalls % 6 === 0 && (state.balls.filter((b) => b.innings === activeInnings && b.over === sb.currentOver).length === 0)
      ? sb.currentOver
      : sb.currentOver + 1;

    const options = [];
    for (let o = 1; o <= limit; o += 1) {
      const locked = o < nextPredictableOver || state.match.status === 'completed';
      options.push({ over: o, locked });
    }

    const currentVal = Number(el.predOverSelect.value) || 0;
    const desiredDefault = options.find((o) => !o.locked)?.over || limit;
    if (!currentVal || currentVal < desiredDefault || currentVal > limit) {
      state.selectedOver = desiredDefault;
    } else {
      state.selectedOver = currentVal;
    }

    el.predOverSelect.innerHTML = options
      .map((o) => `<option value="${o.over}" ${o.over === state.selectedOver ? 'selected' : ''}>Over ${o.over}${o.locked ? ' (Locked)' : ''}</option>`)
      .join('');

    const targetOverObj = options.find((o) => o.over === state.selectedOver);
    const targetLocked = !targetOverObj || targetOverObj.locked;

    el.predTargetBadge.textContent = `Innings ${activeInnings} • Over ${state.selectedOver}`;

    const existing = state.myPredictions.find(
      (p) => p.innings === activeInnings && p.over === state.selectedOver
    );

    document.querySelectorAll('.bucket-btn').forEach((btn) => {
      const bucket = btn.getAttribute('data-bucket');
      btn.classList.toggle('selected', Boolean(existing && existing.bucket === bucket));
      btn.disabled = !user || targetLocked || Boolean(existing);
    });

    if (!user) {
      el.predAuthNote.innerHTML = '<a href="/login.html" style="color:var(--emerald-bright);font-weight:600;">Log in</a> to submit predictions and earn leaderboard points.';
    } else if (existing) {
      el.predAuthNote.textContent = existing.status === 'scored'
        ? `Scored: predicted ${existing.bucket}, actual ${existing.actualRuns} runs (+${existing.points} pts)`
        : `Locked in: ${existing.bucket} for Innings ${existing.innings}, Over ${existing.over}`;
    } else if (targetLocked) {
      el.predAuthNote.textContent = `Over ${state.selectedOver} has started or ended. Pick an upcoming over.`;
    } else {
      el.predAuthNote.textContent = `Choose how many runs will be scored in Over ${state.selectedOver}.`;
    }

    renderPredictionHistory();
  }

  function renderPredictionHistory() {
    if (!state.myPredictions.length) {
      el.predHistory.innerHTML = '';
      return;
    }
    el.predHistory.innerHTML = state.myPredictions.slice(0, 6).map((p) => {
      const badge = p.status === 'scored'
        ? `<span class="badge ${p.points === 10 ? 'badge-live' : (p.points === 3 ? 'badge-warn' : 'badge-danger')}">+${p.points} pts</span>`
        : '<span class="badge badge-info">Pending</span>';
      return `
        <div class="pred-row">
          <span>Inn ${p.innings}, Ov ${p.over} &bull; <strong>${escapeHtml(p.bucket)}</strong>${p.actualRuns !== null ? ` (actual: ${p.actualRuns})` : ''}</span>
          ${badge}
        </div>
      `;
    }).join('');
  }

  async function refreshMyPredictions() {
    if (!window.KrikAPI.getToken()) return;
    try {
      const { predictions } = await window.KrikAPI.getMyPredictions(MATCH_ID);
      state.myPredictions = predictions || [];
      syncPredictionControls();
    } catch (_err) {
      // ignore if token expired
    }
  }

  el.predOverSelect.addEventListener('change', () => {
    state.selectedOver = Number(el.predOverSelect.value);
    syncPredictionControls();
  });

  document.querySelectorAll('.bucket-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.match || !state.match.scoreboard) return;
      const bucket = btn.getAttribute('data-bucket');
      const innings = state.match.scoreboard.innings;
      const over = Number(el.predOverSelect.value);

      try {
        const { prediction } = await window.KrikAPI.submitPrediction(MATCH_ID, { innings, over, bucket });
        state.myPredictions.unshift(prediction);
        showPredFeedback(`Prediction saved! ${bucket} runs for Innings ${innings}, Over ${over}.`, 'success');
        syncPredictionControls();
      } catch (err) {
        showPredFeedback(err.message || 'Could not submit prediction.', 'error');
      }
    });
  });

  /* -------------------- Fan Chat -------------------- */
  function appendChatMessage(msg) {
    if (state.chatMessages.some((m) => m.id === msg.id)) return;
    state.chatMessages.push(msg);
    if (state.chatMessages.length > 80) state.chatMessages.shift();
    renderChat();
  }

  function renderChat() {
    const me = window.KrikAPI.getUser();
    if (!state.chatMessages.length) {
      el.chatMessages.innerHTML = '<div class="empty-state">No fan messages yet. Start the conversation!</div>';
      return;
    }

    el.chatMessages.innerHTML = state.chatMessages.map((m) => {
      const own = me && Number(me.id) === Number(m.userId);
      return `
        <div class="chat-bubble ${own ? 'own' : ''}">
          <div class="chat-bubble-head">
            <span class="chat-user">${escapeHtml(m.username)}${m.role === 'admin' ? ' <span class="badge badge-warn" style="font-size:0.58rem;padding:0.08rem 0.35rem;">ADMIN</span>' : ''}</span>
            <span class="chat-time">${escapeHtml(formatTime(m.createdAt))}</span>
          </div>
          <p class="chat-text">${escapeHtml(m.text)}</p>
        </div>
      `;
    }).join('');
    el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
  }

  function showChatError(msg) {
    el.chatError.textContent = msg;
    el.chatError.classList.remove('hidden');
  }

  function clearChatError() {
    el.chatError.textContent = '';
    el.chatError.classList.add('hidden');
  }

  el.chatForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearChatError();

    if (!window.KrikAPI.getToken()) {
      showChatError('Please log in to send chat messages.');
      return;
    }

    const text = el.chatInput.value.trim();
    if (!text) return;

    el.chatSendBtn.disabled = true;
    try {
      const { message } = await window.KrikAPI.postChat(MATCH_ID, text);
      el.chatInput.value = '';
      appendChatMessage(message);
    } catch (err) {
      if (err.status === 422) {
        showChatError(`Moderation blocked: ${err.message}`);
      } else if (err.status === 429) {
        showChatError(`Rate limit: ${err.message}`);
      } else {
        showChatError(err.message || 'Unable to send message.');
      }
    } finally {
      el.chatSendBtn.disabled = false;
    }
  });

  /* -------------------- Ask the Match AI -------------------- */
  function appendAiBubble(text, who) {
    const div = document.createElement('div');
    div.className = `ai-bubble ${who}`;
    div.textContent = text;
    el.aiMessages.appendChild(div);
    el.aiMessages.scrollTop = el.aiMessages.scrollHeight;
    return div;
  }

  async function askQuestion(question) {
    const q = String(question || '').trim();
    if (!q) return;

    appendAiBubble(q, 'user');
    el.aiInput.value = '';
    const loadingBubble = appendAiBubble('Checking live match database...', 'bot');
    el.aiSendBtn.disabled = true;

    try {
      const res = await window.KrikAPI.askMatch(MATCH_ID, q);
      loadingBubble.textContent = res.answer || "I don't have enough match data to answer that question.";
    } catch (err) {
      loadingBubble.textContent = err.message || 'Could not reach Ask the Match service.';
    } finally {
      el.aiSendBtn.disabled = false;
    }
  }

  el.aiForm.addEventListener('submit', (e) => {
    e.preventDefault();
    askQuestion(el.aiInput.value);
  });

  document.querySelectorAll('.prompt-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      askQuestion(chip.getAttribute('data-q'));
    });
  });

  /* -------------------- Profile Modal -------------------- */
  window.openProfileModal = async function () {
    if (!window.KrikAPI.getToken()) {
      window.location.href = '/login.html';
      return;
    }
    el.profileModal.hidden = false;
    el.profileBody.innerHTML = '<div class="empty-state">Loading profile...</div>';
    try {
      const { user } = await window.KrikAPI.me();
      el.profileBody.innerHTML = `
        <div class="profile-head">
          <div class="user-avatar" style="width:48px;height:48px;font-size:1.35rem;">${escapeHtml(user.name[0].toUpperCase())}</div>
          <div>
            <div style="font-size:1.08rem;font-weight:700;">${escapeHtml(user.name)}</div>
            <div class="text-secondary" style="font-size:0.84rem;">${escapeHtml(user.email)}</div>
            <span class="badge ${user.role === 'admin' ? 'badge-warn' : 'badge-live'}" style="margin-top:0.35rem;">${escapeHtml(user.role)}</span>
          </div>
        </div>
        <div class="profile-stats-grid">
          <div class="profile-stat-box">
            <div class="kpi-label">Points</div>
            <div class="kpi-value text-live" style="font-size:1.65rem;">${user.stats.totalPoints}</div>
          </div>
          <div class="profile-stat-box">
            <div class="kpi-label">Exact</div>
            <div class="kpi-value" style="font-size:1.65rem;">${user.stats.exactPredictions}</div>
          </div>
          <div class="profile-stat-box">
            <div class="kpi-label">Total</div>
            <div class="kpi-value" style="font-size:1.65rem;">${user.stats.totalPredictions}</div>
          </div>
        </div>
      `;
    } catch (err) {
      el.profileBody.innerHTML = `<div class="alert alert-error">${escapeHtml(err.message)}</div>`;
    }
  };

  el.profileCloseBtn.addEventListener('click', () => { el.profileModal.hidden = true; });
  el.profileModal.addEventListener('click', (e) => {
    if (e.target === el.profileModal) el.profileModal.hidden = true;
  });

  /* -------------------- WebSocket Connection -------------------- */
  function startWebSocket() {
    state.ws = new window.KrikSocket(MATCH_ID, {
      onStatus: (status, lastSeq) => {
        if (status === 'connected') {
          el.wsBadge.className = 'badge badge-live';
          el.wsBadge.textContent = 'WS LIVE';
        } else if (status === 'reconnecting') {
          el.wsBadge.className = 'badge badge-warn';
          el.wsBadge.textContent = 'RECONNECTING';
        } else if (status === 'connecting') {
          el.wsBadge.className = 'badge badge-info';
          el.wsBadge.textContent = 'CONNECTING';
        } else {
          el.wsBadge.className = 'badge badge-danger';
          el.wsBadge.textContent = 'OFFLINE';
        }
        if (lastSeq > 0) el.wsSeq.textContent = `seq #${lastSeq}`;
      },
      onMessage: (data) => {
        switch (data.type) {
          case 'connected':
            if (data.match) {
              renderScoreboard(data.match);
              if (Array.isArray(data.match.recentBalls)) {
                data.match.recentBalls.forEach((b) => upsertBall(b, false));
              }
            }
            break;
          case 'ball':
            upsertBall(data, !data.replayed);
            break;
          case 'commentary':
            if (state.ballMap.has(data.seq)) {
              const target = state.ballMap.get(data.seq);
              target.commentary = data.commentary;
              target.commentarySource = data.source;
              renderCommentary();
            }
            break;
          case 'chat':
            appendChatMessage(data);
            break;
          case 'prediction_scored':
            showToast(`Over ${data.over} scored (${data.actualRuns} runs → ${data.actualBucket})!`);
            refreshLeaderboard();
            refreshMyPredictions();
            break;
          case 'match_state':
            if (data.match) {
              renderScoreboard(data.match);
              if (data.action === 'new_match_cycle' || data.action === 'admin_reset') {
                state.balls = [];
                state.ballMap.clear();
                renderCommentary();
                refreshMyPredictions();
                showToast('New demo match cycle started!');
              }
            }
            break;
          case 'replay_complete':
            if (data.replayedCount > 0) {
              showToast(`Replayed ${data.replayedCount} missed ball(s) on reconnect.`);
            }
            break;
          default:
            break;
        }
      },
    });

    if (state.lastKnownSeq > 0) state.ws.setLastSeq(state.lastKnownSeq);
    state.ws.connect();
  }

  /* -------------------- Initial Bootstrap -------------------- */
  async function init() {
    if (!window.KrikAPI.getToken()) {
      el.chatInput.placeholder = 'Log in to join the fan chat...';
      el.chatInput.disabled = true;
      el.chatSendBtn.disabled = true;
    }

    try {
      const [{ match }, { messages }] = await Promise.all([
        window.KrikAPI.getMatch(MATCH_ID),
        window.KrikAPI.getChat(MATCH_ID, 60),
      ]);
      renderScoreboard(match);
      if (Array.isArray(match.recentBalls)) {
        match.recentBalls.forEach((b) => upsertBall(b, false));
      }
      state.chatMessages = messages || [];
      renderChat();
    } catch (err) {
      el.commentaryFeed.innerHTML = `<div class="empty-state">Unable to load live match data: ${escapeHtml(err.message)}</div>`;
      el.chatMessages.innerHTML = '<div class="empty-state">Chat unavailable.</div>';
    }

    await Promise.all([refreshLeaderboard(), refreshMyPredictions(), refreshStats()]);
    startWebSocket();

    if (window.location.hash === '#profile' && window.KrikAPI.getToken()) {
      window.openProfileModal();
    }
  }

  init();
})();
