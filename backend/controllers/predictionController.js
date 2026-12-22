'use strict';

const predictionService = require('../services/predictionService');

async function submitPrediction(req, res, next) {
  try {
    const { innings, over, bucket } = req.body || {};
    const prediction = await predictionService.submitPrediction({
      userId: req.user.id,
      matchId: req.params.id,
      innings,
      over,
      bucket,
    });
    return res.status(201).json({ prediction });
  } catch (err) {
    return next(err);
  }
}

async function getLeaderboard(req, res, next) {
  try {
    const leaderboard = await predictionService.getLeaderboard(req.params.id);
    return res.status(200).json({ leaderboard });
  } catch (err) {
    return next(err);
  }
}

async function getMyPredictions(req, res, next) {
  try {
    const predictions = await predictionService.getUserPredictions(req.user.id, req.params.id);
    return res.status(200).json({ predictions });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  submitPrediction,
  getLeaderboard,
  getMyPredictions,
};
