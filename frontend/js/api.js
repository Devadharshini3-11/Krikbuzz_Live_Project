(function (window) {
  'use strict';

  const TOKEN_KEY = 'krikbuzz_token';
  const USER_KEY = 'krikbuzz_user';

  function getToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch (_err) {
      return '';
    }
  }

  function getUser() {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_err) {
      return null;
    }
  }

  function setSession(token, user) {
    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    } catch (_err) {
      // ignore storage quota errors
    }
  }

  function clearSession() {
    try {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(USER_KEY);
    } catch (_err) {
      // ignore
    }
  }

  async function request(path, options = {}) {
    const headers = Object.assign(
      { 'Content-Type': 'application/json' },
      options.headers || {}
    );

    const token = getToken();
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(path, {
      ...options,
      headers,
    });

    let data = null;
    try {
      data = await res.json();
    } catch (_err) {
      data = null;
    }

    if (!res.ok) {
      const err = new Error((data && data.error) || `Request failed (${res.status})`);
      err.status = res.status;
      err.code = data && data.code;
      err.data = data;
      throw err;
    }

    return data;
  }

  window.KrikAPI = {
    getToken,
    getUser,
    setSession,
    clearSession,
    request,

    health: () => request('/api/health'),
    signup: (payload) => request('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),
    login: (payload) => request('/api/auth/login', { method: 'POST', body: JSON.stringify(payload) }),
    me: () => request('/api/auth/me'),

    getMatches: () => request('/api/matches'),
    getMatch: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}`),
    getBallsSince: (id = 'demo', since = 0) =>
      request(`/api/matches/${encodeURIComponent(id)}/balls?since=${encodeURIComponent(since)}`),
    getStats: (id = 'demo') => request(`/api/matches/${encodeURIComponent(id)}/stats`),

    submitPrediction: (id, payload) =>
      request(`/api/matches/${encodeURIComponent(id)}/predictions`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    getMyPredictions: (id = 'demo') =>
      request(`/api/matches/${encodeURIComponent(id)}/predictions/me`),
    getLeaderboard: (id = 'demo') =>
      request(`/api/matches/${encodeURIComponent(id)}/leaderboard`),

    getChat: (id = 'demo', limit = 60) =>
      request(`/api/matches/${encodeURIComponent(id)}/chat?limit=${encodeURIComponent(limit)}`),
    postChat: (id, text) =>
      request(`/api/matches/${encodeURIComponent(id)}/chat`, {
        method: 'POST',
        body: JSON.stringify({ text }),
      }),

    askMatch: (id, question) =>
      request(`/api/matches/${encodeURIComponent(id)}/ask`, {
        method: 'POST',
        body: JSON.stringify({ question }),
      }),

    getAdminStatus: () => request('/api/admin/status'),
    simulate: (id, payload) =>
      request(`/api/matches/${encodeURIComponent(id)}/simulate`, {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
  };
})(window);
