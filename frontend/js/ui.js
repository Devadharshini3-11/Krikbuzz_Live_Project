(function (window) {
  'use strict';

  const ICON_PATHS = {
    signal: '<path d="M2 12a10 10 0 0 1 10-10"/><path d="M5 12a7 7 0 0 1 7-7"/><path d="M8 12a4 4 0 0 1 4-4"/><circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none"/>',
    activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
    ball: '<circle cx="12" cy="12" r="9"/><path d="M6.5 6.5c4.5 2 6.5 6.5 11 11"/>',
    trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
    chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    spark: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="2.5"/>',
    stats: '<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
    list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="4" cy="6" r="1" fill="currentColor"/><circle cx="4" cy="12" r="1" fill="currentColor"/><circle cx="4" cy="18" r="1" fill="currentColor"/>',
    eye: '<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 2 12s3 7 10 7a9.74 9.74 0 0 0 5.39-1.61"/><line x1="2" y1="2" x2="22" y2="22"/>',
    arrowRight: '<line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    play: '<polygon points="6 4 20 12 6 20 6 4"/>',
    pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><polyline points="21 3 21 8 16 8"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    close: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>',
  };

  function icon(name, cls = '') {
    const path = ICON_PATHS[name] || '';
    const classes = cls ? `icon ${cls}` : 'icon';
    return `<svg class="${classes}" viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
  }

  function formatMatchTitle(title) {
    const clean = String(title || '').trim();
    if (clean === 'India AI Strikers vs Royal Challengers XI') {
      return 'India Strikers vs Royal Challengers';
    }
    return clean;
  }

  function escapeHtml(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function teamCode(name) {
    const cleaned = String(name || '').trim();
    if (!cleaned) return 'TM';
    const words = cleaned.split(/\s+/).filter(Boolean);
    if (words.length >= 3) {
      return words.slice(0, 3).map((w) => w[0]).join('').toUpperCase();
    }
    if (words.length === 2) {
      return (words[0].slice(0, 2) + words[1][0]).toUpperCase();
    }
    return words[0].slice(0, 3).toUpperCase();
  }

  function teamCrestClass(name) {
    const s = String(name || '');
    let hash = 0;
    for (let i = 0; i < s.length; i += 1) {
      hash = (hash + s.charCodeAt(i)) % 3;
    }
    return ['crest-a', 'crest-b', 'crest-c'][hash];
  }

  function renderTeamCrest(name, size = '') {
    const sizeCls = size === 'sm' ? ' team-crest-sm' : '';
    return `<span class="team-crest ${teamCrestClass(name)}${sizeCls}" aria-hidden="true">${escapeHtml(teamCode(name))}</span>`;
  }

  function ballClass(ball) {
    if (!ball) return 'ball-0';
    if (ball.wicket) return 'ball-wicket';
    if (ball.extraType && ball.extraType !== 'none') return 'ball-extra';
    const runs = Number(ball.runs || 0);
    if (runs === 6) return 'ball-6';
    if (runs === 4) return 'ball-4';
    if (runs >= 1 && runs <= 3) return `ball-${runs}`;
    return 'ball-0';
  }

  function formatTime(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast ${type}`;
    toast.setAttribute('role', 'status');
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  function attachPasswordToggle(buttonId, inputId) {
    const btn = document.getElementById(buttonId);
    const input = document.getElementById(inputId);
    if (!btn || !input) return;

    btn.innerHTML = icon('eye');
    btn.addEventListener('click', () => {
      const showing = input.type === 'text';
      input.type = showing ? 'password' : 'text';
      btn.setAttribute('aria-label', showing ? 'Show password' : 'Hide password');
      btn.setAttribute('aria-pressed', String(!showing));
      btn.innerHTML = icon(showing ? 'eye' : 'eyeOff');
      input.focus();
    });
  }

  function renderHeader(activePage = '') {
    const mount = document.getElementById('site-header');
    if (!mount) return;

    const user = window.KrikAPI.getUser();
    const initial = user && user.name ? user.name.trim()[0].toUpperCase() : 'F';

    const authSection = user
      ? `
        <button type="button" class="user-chip" id="header-profile-btn" title="View profile">
          <span class="user-avatar">${escapeHtml(initial)}</span>
          <span class="user-name-label">${escapeHtml(user.name)}</span>
        </button>
        <button type="button" class="btn btn-outline btn-sm" id="header-logout-btn" title="Log out">
          ${icon('logout', 'icon-sm')}
          <span>Logout</span>
        </button>
      `
      : `
        <a href="/login.html" class="btn btn-ghost btn-sm">Login</a>
        <a href="/signup.html" class="btn btn-primary btn-sm">Sign Up</a>
      `;

    const adminLink = user && user.role === 'admin'
      ? `<a href="/admin.html" class="nav-link ${activePage === 'admin' ? 'active' : ''}">${icon('shield', 'icon-sm')}<span>Admin</span></a>`
      : '';

    const brandMark = activePage === 'home'
      ? `<svg class="brand-ball-icon" viewBox="0 0 32 32" width="28" height="28" aria-hidden="true">
           <circle cx="16" cy="16" r="14" fill="#10b981" stroke="rgba(236, 253, 245, 0.25)" stroke-width="1"/>
           <path d="M8.5 7.5 C15 11.5, 18.5 18, 23.5 24.5" fill="none" stroke="#f8fafc" stroke-width="1.8" stroke-linecap="round"/>
           <path d="M6.8 10.6 C12.8 14.2, 16.2 20.5, 20.8 26.2" fill="none" stroke="#ecfdf5" stroke-width="1.25" stroke-dasharray="2.1 2.2" stroke-linecap="round" opacity="0.92"/>
           <path d="M11.2 5.8 C17 9.8, 20.6 15.8, 25.2 21.8" fill="none" stroke="#ecfdf5" stroke-width="1.25" stroke-dasharray="2.1 2.2" stroke-linecap="round" opacity="0.92"/>
         </svg>`
      : `<img src="/assets/favicon.svg" alt="" width="28" height="28">`;

    mount.innerHTML = `
      <header class="site-header">
        <div class="container header-inner">
          <div class="header-left">
            <a href="/index.html" class="brand" aria-label="Krikbuzz Live Home">
              ${brandMark}
              <span>KRIKBUZZ <span class="brand-live">LIVE</span></span>
            </a>
            <nav class="nav-links" aria-label="Main navigation">
              <a href="/index.html" class="nav-link ${activePage === 'home' ? 'active' : ''}">Overview</a>
              <a href="/dashboard.html" class="nav-link ${activePage === 'dashboard' ? 'active' : ''}">
                <span class="nav-live-pip" aria-hidden="true"></span>
                <span>Live Centre</span>
              </a>
              ${adminLink}
            </nav>
          </div>
          <div class="header-actions">${authSection}</div>
        </div>
        <nav class="mobile-nav" aria-label="Mobile navigation">
          <a href="/index.html" class="nav-link ${activePage === 'home' ? 'active' : ''}">Overview</a>
          <a href="/dashboard.html" class="nav-link ${activePage === 'dashboard' ? 'active' : ''}">Live Centre</a>
          ${adminLink}
        </nav>
      </header>
    `;

    const logoutBtn = document.getElementById('header-logout-btn');
    if (logoutBtn) {
      logoutBtn.addEventListener('click', () => {
        window.KrikAPI.clearSession();
        showToast('Logged out successfully.');
        setTimeout(() => {
          window.location.href = '/index.html';
        }, 250);
      });
    }

    const profileBtn = document.getElementById('header-profile-btn');
    if (profileBtn) {
      profileBtn.addEventListener('click', () => {
        if (typeof window.openProfileModal === 'function') {
          window.openProfileModal();
        } else {
          window.location.href = '/dashboard.html#profile';
        }
      });
    }
  }

  window.KrikUI = {
    icon,
    formatMatchTitle,
    escapeHtml,
    teamCode,
    renderTeamCrest,
    ballClass,
    formatTime,
    showToast,
    attachPasswordToggle,
    renderHeader,
  };
})(window);
