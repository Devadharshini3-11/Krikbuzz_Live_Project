(function () {
  'use strict';

  const { escapeHtml, ballClass, renderTeamCrest, renderHeader } = window.KrikUI;
  renderHeader('home');

  const els = {
    title: document.getElementById('preview-title'),
    teams: document.getElementById('preview-teams'),
    crest: document.getElementById('preview-crest'),
    statusTag: document.getElementById('preview-status-tag'),
    score: document.getElementById('preview-score'),
    meta: document.getElementById('preview-meta'),
    seq: document.getElementById('preview-seq'),
    balls: document.getElementById('preview-balls'),
    infoFormat: document.getElementById('info-format'),
    infoVenue: document.getElementById('info-venue'),
    infoStatus: document.getElementById('info-status'),
    infoSeq: document.getElementById('info-seq'),
  };

  let recentBalls = [];

  function formatStatusLabel(status) {
    if (status === 'innings_break') return 'INNINGS BREAK';
    if (status === 'completed') return 'COMPLETED';
    return 'LIVE';
  }

  function formatPreviewTitle(match) {
    if (match && match.teamA && match.teamB) {
      return `${match.teamA} VS ${match.teamB}`;
    }
    return String((match && match.title) || '').replace(/\bvs\b/i, 'VS');
  }

  function renderMatch(match) {
    if (!match || !match.scoreboard) return;
    const sb = match.scoreboard;
    const statusText = formatStatusLabel(match.status);

    els.title.textContent = formatPreviewTitle(match);
    els.teams.textContent = `${sb.battingTeam} VS ${sb.bowlingTeam}`;
    if (els.crest) els.crest.innerHTML = renderTeamCrest(sb.battingTeam);
    if (els.statusTag) els.statusTag.textContent = statusText;
    els.score.textContent = `${sb.runs}/${sb.wickets}`;
    els.meta.innerHTML = `
      <span>Overs <strong>${escapeHtml(sb.overs)}/${escapeHtml(sb.oversLimit)}</strong></span>
      <span>CRR <strong>${Number(sb.runRate || 0).toFixed(2)}</strong></span>
      <span>Innings <strong>${escapeHtml(sb.innings)}</strong></span>
    `;
    els.seq.textContent = `seq #${match.lastSeq}`;

    if (els.infoFormat) els.infoFormat.textContent = `${sb.oversLimit} Overs / Innings`;
    if (els.infoVenue) els.infoVenue.textContent = match.venue || 'Demo Stadium';
    if (els.infoStatus) els.infoStatus.textContent = statusText;
    if (els.infoSeq) els.infoSeq.textContent = `seq #${match.lastSeq}`;

    if (Array.isArray(match.recentBalls)) {
      recentBalls = match.recentBalls.slice(0, 6);
      renderBalls();
    }
  }

  function renderBalls() {
    if (!recentBalls.length) {
      els.balls.innerHTML = '<span class="text-muted" style="font-size:0.8rem;">Waiting for next ball...</span>';
      return;
    }
    els.balls.innerHTML = recentBalls
      .slice(0, 6)
      .reverse()
      .map((b) => `<span class="ball-pill ${ballClass(b)}" title="Seq #${b.seq}">${escapeHtml(b.label)}</span>`)
      .join('');
  }

  async function init() {
    try {
      const { match } = await window.KrikAPI.getMatch('demo');
      renderMatch(match);
    } catch (_err) {
      els.title.textContent = 'Demo match currently unavailable';
      els.teams.textContent = 'Start the backend & MySQL database to view live scores.';
      if (els.infoVenue) els.infoVenue.textContent = 'Unavailable';
      if (els.infoStatus) els.infoStatus.textContent = 'Offline';
    }

    const socket = new window.KrikSocket('demo', {
      onMessage: (data) => {
        if (data.type === 'connected' && data.match) {
          renderMatch(data.match);
        } else if (data.type === 'match_state' && data.match) {
          renderMatch(data.match);
        } else if (data.type === 'ball') {
          if (data.scoreSnapshot) {
            const s = data.scoreSnapshot;
            if (els.crest) els.crest.innerHTML = renderTeamCrest(s.battingTeam);
            els.score.textContent = `${s.runs}/${s.wickets}`;
            els.meta.innerHTML = `
              <span>Overs <strong>${escapeHtml(s.overs)}/${escapeHtml(s.oversLimit)}</strong></span>
              <span>CRR <strong>${Number(s.runRate || 0).toFixed(2)}</strong></span>
              <span>Innings <strong>${escapeHtml(s.innings)}</strong></span>
            `;
            els.teams.textContent = `${s.battingTeam} VS ${s.bowlingTeam}`;
          }
          els.seq.textContent = `seq #${data.seq}`;
          if (els.infoSeq) els.infoSeq.textContent = `seq #${data.seq}`;
          recentBalls.unshift(data);
          recentBalls = recentBalls.slice(0, 6);
          renderBalls();
        }
      },
    });
    socket.connect();
  }

  init();
})();
