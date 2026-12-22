(function (window) {
  'use strict';

  /**
   * Resilient WebSocket client supporting automatic reconnect with MySQL-backed ?since=lastSeq replay.
   */
  class KrikSocket {
    constructor(matchId, handlers = {}) {
      this.matchId = matchId || 'demo';
      this.handlers = handlers;
      this.ws = null;
      this.lastSeq = 0;
      this.hasConnectedOnce = false;
      this.closedByUser = false;
      this.reconnectAttempts = 0;
      this.reconnectTimer = null;
    }

    buildUrl() {
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({ matchId: this.matchId });
      if (this.hasConnectedOnce && this.lastSeq > 0) {
        params.set('since', String(this.lastSeq));
      }
      const token = window.KrikAPI && window.KrikAPI.getToken();
      if (token) {
        params.set('token', token);
      }
      return `${protocol}//${window.location.host}/ws?${params.toString()}`;
    }

    setLastSeq(seq) {
      const num = Number(seq) || 0;
      if (num > this.lastSeq) {
        this.lastSeq = num;
      }
    }

    connect() {
      this.closedByUser = false;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      this.emitStatus('connecting');

      let ws;
      try {
        ws = new WebSocket(this.buildUrl());
      } catch (_err) {
        this.scheduleReconnect();
        return;
      }

      this.ws = ws;

      ws.addEventListener('open', () => {
        this.reconnectAttempts = 0;
        this.hasConnectedOnce = true;
        this.emitStatus('connected');
      });

      ws.addEventListener('message', (event) => {
        let data;
        try {
          data = JSON.parse(event.data);
        } catch (_err) {
          return;
        }

        if (data.type === 'connected' && typeof data.latestSeq === 'number') {
          if (data.replayingSince === null) {
            this.setLastSeq(data.latestSeq);
          }
        }
        if (data.type === 'ball' && typeof data.seq === 'number') {
          this.setLastSeq(data.seq);
        }
        if (typeof this.handlers.onMessage === 'function') {
          this.handlers.onMessage(data);
        }
      });

      ws.addEventListener('close', () => {
        if (!this.closedByUser) {
          this.emitStatus('reconnecting');
          this.scheduleReconnect();
        } else {
          this.emitStatus('disconnected');
        }
      });

      ws.addEventListener('error', () => {
        // close event follows immediately
      });
    }

    scheduleReconnect() {
      const delay = Math.min(8000, 1000 * Math.pow(1.6, this.reconnectAttempts));
      this.reconnectAttempts += 1;
      this.reconnectTimer = setTimeout(() => {
        if (!this.closedByUser) this.connect();
      }, delay);
    }

    emitStatus(state) {
      if (typeof this.handlers.onStatus === 'function') {
        this.handlers.onStatus(state, this.lastSeq);
      }
    }

    send(payload) {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        return false;
      }
      this.ws.send(JSON.stringify(payload));
      return true;
    }

    disconnect() {
      this.closedByUser = true;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      if (this.ws) {
        this.ws.close(1000, 'Client closed');
        this.ws = null;
      }
    }
  }

  window.KrikSocket = KrikSocket;
})(window);
