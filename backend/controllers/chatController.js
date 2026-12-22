'use strict';

const chatService = require('../services/chatService');

async function postMessage(req, res, next) {
  try {
    const { text, message } = req.body || {};
    const content = text !== undefined ? text : message;
    const saved = await chatService.submitChatMessage({
      user: req.user,
      matchId: req.params.id,
      text: content,
    });
    return res.status(201).json({ message: saved });
  } catch (err) {
    return next(err);
  }
}

async function getMessages(req, res, next) {
  try {
    const limit = req.query.limit ? Number.parseInt(req.query.limit, 10) : 50;
    const messages = await chatService.getRecentMessages(req.params.id, limit);
    return res.status(200).json({ messages });
  } catch (err) {
    return next(err);
  }
}

module.exports = {
  postMessage,
  getMessages,
};
