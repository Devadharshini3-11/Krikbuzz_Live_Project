'use strict';

const express = require('express');
const db = require('../db');

const router = express.Router();

router.get('/', async (_req, res) => {
  try {
    await db.ping();
    return res.status(200).json({ status: 'ok' });
  } catch (_err) {
    return res.status(503).json({ status: 'error', db: 'unreachable' });
  }
});

module.exports = router;
