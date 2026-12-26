(function () {
  'use strict';

  const { escapeHtml, showToast, renderHeader } = window.KrikUI;
  renderHeader('admin');

  const guardMsg = document.getElementById('admin-guard-msg');
  const content = document.getElementById('admin-content');
  const feedback = document.getElementById('admin-action-feedback');

  function showDenied(msg) {
    guardMsg.innerHTML = `${escapeHtml(msg)} <a href="/login.html" style="text-decoration:underline;font-weight:700;">Log in as Admin</a> or <a href="/dashboard.html" style="text-decoration:underline;">return to Live Match</a>.`;
    guardMsg.classList.remove('hidden');
    content.classList.add('hidden');
  }

  function showFeedback(msg, kind = 'success') {
    feedback.textContent = msg;
    feedback.className = `alert alert-${kind}`;
  }

  function renderStatus(data) {
    const sb = data.match.scoreboard;
    document.getElementById('kpi-score').textContent = `${sb.runs}/${sb.wickets}`;
    document.getElementById('kpi-overs').textContent = `${sb.battingTeam} • ${sb.overs}/${sb.oversLimit} ov • Inn ${sb.innings}`;
    document.getElementById('kpi-sim-status').textContent = data.simulator.running ? 'RUNNING' : 'PAUSED';
    document.getElementById('kpi-sim-interval').textContent = `Interval: ${data.simulator.intervalMs}ms`;
    document.getElementById('kpi-ws-clients').textContent = String(data.websocket.totalClients);
    document.getElementById('kpi-last-seq').textContent = `Last seq #${data.match.lastSeq}`;
    document.getElementById('kpi-users').textContent = String(data.metrics.totalUsers);
    const aiLabel = data.ai.provider === 'openrouter'
      ? `OpenRouter: ${data.ai.model}${data.ai.inCooldown ? ' (cooldown)' : ''}`
      : (data.ai.geminiConfigured ? `Gemini: ${data.ai.model}` : 'AI: Safe Fallback Mode');
    document.getElementById('kpi-ai-mode').textContent = aiLabel;

    const details = [
      ['Match ID', data.match.id],
      ['Match Title', data.match.title],
      ['Match Status', data.match.status],
      ['Current Cycle', String(data.match.matchCycle)],
      ['Total Stored Balls', String(data.metrics.totalBalls)],
      ['Total Predictions', String(data.metrics.totalPredictions)],
      ['Total Chat Messages', String(data.metrics.totalChatMessages)],
      ['Moderation Fail-Closed', data.ai.moderationFailClosed ? 'Enabled (strict 503)' : 'Fallback (local rules)'],
    ];

    document.getElementById('admin-details-body').innerHTML = details
      .map(([k, v]) => `<tr><th style="width:240px;">${escapeHtml(k)}</th><td class="mono">${escapeHtml(v)}</td></tr>`)
      .join('');
  }

  async function loadStatus() {
    try {
      const data = await window.KrikAPI.getAdminStatus();
      guardMsg.classList.add('hidden');
      content.classList.remove('hidden');
      renderStatus(data);
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        showDenied('Access denied. Admin privileges are required to view this dashboard.');
      } else {
        showDenied(`Unable to load admin status: ${err.message}`);
      }
    }
  }

  document.querySelectorAll('[data-sim]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const action = btn.getAttribute('data-sim');
      const count = Number(btn.getAttribute('data-count')) || 1;
      btn.disabled = true;
      try {
        await window.KrikAPI.simulate('demo', { action, count });
        showFeedback(`Action '${action}' executed successfully.`, 'success');
        showToast(`Admin action '${action}' completed.`);
        await loadStatus();
      } catch (err) {
        showFeedback(err.message || 'Action failed.', 'error');
      } finally {
        btn.disabled = false;
      }
    });
  });

  document.getElementById('admin-refresh-btn').addEventListener('click', loadStatus);

  const user = window.KrikAPI.getUser();
  if (!window.KrikAPI.getToken() || !user || user.role !== 'admin') {
    showDenied('Admin authentication required.');
  } else {
    loadStatus();
    setInterval(loadStatus, 5000);
  }
})();
