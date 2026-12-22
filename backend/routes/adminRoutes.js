'use strict';

const express = require('express');
const adminController = require('../controllers/adminController');
const { authenticate, requireRole } = require('../middleware/auth');

const router = express.Router();

router.get('/status', authenticate, requireRole('admin'), adminController.getAdminStatus);

module.exports = router;
