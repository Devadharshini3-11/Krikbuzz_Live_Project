'use strict';

const matchService = require('../services/matchService');
const geminiService = require('../services/geminiService');
const { AppError } = require('../middleware/errorHandler');

async function askMatch(req, res, next) {
  try {
    const rawQuestion = req.body && typeof req.body.question === 'string'
      ? req.body.question.trim()
      : '';

    if (!rawQuestion) {
      return next(new AppError('Please provide a question about the match.', 400, 'EMPTY_QUESTION'));
    }
    if (rawQuestion.length > 300) {
      return next(new AppError('Question must be 300 characters or fewer.', 400, 'QUESTION_TOO_LONG'));
    }

    const groundedStats = await matchService.getGroundedMatchStats(req.params.id);
    const result = await geminiService.answerMatchQuestion(rawQuestion, groundedStats);

    return res.status(200).json({
      answer: result.answer,
      source: result.source,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  askMatch,
};
