'use strict';

const http = require('http');
const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const config = require('./config/env');
const db = require('./db');
const authService = require('./services/authService');
const ballSimulator = require('./simulator/ballSimulator');
const wsServer = require('./websocket/wsServer');
const geminiService = require('./services/geminiService');

const healthRoutes = require('./routes/healthRoutes');
const authRoutes = require('./routes/authRoutes');
const matchRoutes = require('./routes/matchRoutes');
const adminRoutes = require('./routes/adminRoutes');
const { apiLimiter } = require('./middleware/rateLimiter');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  // Security headers (allow Google Fonts & WebSocket on same origin)
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
          fontSrc: ["'self'", 'https://fonts.gstatic.com'],
          imgSrc: ["'self'", 'data:'],
          connectSrc: ["'self'", 'ws:', 'wss:'],
        },
      },
      crossOriginEmbedderPolicy: false,
    })
  );

  app.use(
    cors({
      origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((o) => o.trim()),
      credentials: true,
    })
  );

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false }));

  // Apply general rate limit to /api
  app.use('/api', apiLimiter);

  // REST API routes
  app.use('/api/health', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/matches', matchRoutes);
  app.use('/api/admin', adminRoutes);

  // Serve plain HTML/CSS/JS frontend
  const frontendDir = path.resolve(__dirname, '..', 'frontend');
  app.use(express.static(frontendDir, { extensions: ['html'] }));

  // SPA-friendly fallback for non-API unknown paths
  app.use('/api', notFoundHandler);
  app.get('/', (_req, res) => {
    res.sendFile(path.join(frontendDir, 'index.html'));
  });
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

async function startServer({ startSimulator = config.simulator.autoStart, initDb = true } = {}) {
  if (initDb) {
    await db.ensureDatabaseExists();
    const admin = await authService.bootstrapAdmin();
    if (admin) {
      console.log(`[auth] Admin bootstrap active for ${admin.email}`);
    } else {
      console.log('[auth] No ADMIN_EMAIL/ADMIN_PASSWORD configured; admin bootstrap skipped.');
    }
  }

  const app = createApp();
  const server = http.createServer(app);
  wsServer.attach(server);

  await new Promise((resolve) => {
    server.listen(config.port, config.host, resolve);
  });

  console.log('===============================================');
  console.log('  Krikbuzz Live Server Running');
  console.log(`  URL:       http://localhost:${config.port}`);
  console.log(`  WebSocket: ws://localhost:${config.port}/ws?matchId=${config.simulator.matchId}`);
  const aiStatus = geminiService.getAiStatus();
  const aiLabel = aiStatus.provider === 'fallback'
    ? 'not set (safe fallback mode)'
    : `${aiStatus.provider} (${aiStatus.model})`;
  console.log(`  AI Mode:   ${aiLabel}`);
  console.log('===============================================');

  if (startSimulator) {
    ballSimulator.start(config.simulator.matchId, config.simulator.ballIntervalMs);
  }

  const shutdown = async (signal) => {
    console.log(`\n[server] Received ${signal}. Shutting down gracefully...`);
    ballSimulator.stopAll();
    wsServer.close();
    server.close(async () => {
      await db.closePool();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 5000).unref();
  };

  if (require.main === module) {
    process.on('SIGINT', () => shutdown('SIGINT'));
    process.on('SIGTERM', () => shutdown('SIGTERM'));
  }

  return { app, server };
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('[server] Fatal startup error:', err.message);
    process.exit(1);
  });
}

module.exports = { createApp, startServer };
