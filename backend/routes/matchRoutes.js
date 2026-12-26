'use strict';

const express = require('express');
const matchController = require('../controllers/matchController');
const predictionController = require('../controllers/predictionController');
const chatController = require('../controllers/chatController');
const aiController = require('../controllers/aiController');
const adminController = require('../controllers/adminController');
const { authenticate, requireRole } = require('../middleware/auth');
const { askAiLimiter } = require('../middleware/rateLimiter');

const router = express.Router();

// Matches & Scoreboard
router.get('/', matchController.listMatches);
router.get('/:id', matchController.getMatch);
router.get('/:id/balls', matchController.getMatchBalls);
router.get('/:id/stats', matchController.getMatchStats);

// Predictions & Leaderboard
router.post('/:id/predictions', authenticate, predictionController.submitPrediction);
router.get('/:id/predictions/me', authenticate, predictionController.getMyPredictions);
router.get('/:id/leaderboard', predictionController.getLeaderboard);

// Fan Chat
router.get('/:id/chat', chatController.getMessages);
router.post('/:id/chat', authenticate, chatController.postMessage);

// AI Ask the Match & Innings Summary
router.post('/:id/ask', askAiLimiter, aiController.askMatch);
router.get('/:id/summary', askAiLimiter, aiController.getInningsSummary);

// Admin Simulation Control
router.post('/:id/simulate', authenticate, requireRole('admin'), adminController.simulate);

module.exports = router;
