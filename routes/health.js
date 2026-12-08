'use strict';

const express = require('express');
const { HealthCheckService } = require('../services/observability/healthCheckService');
const { E2E_TEST_MODE } = require('../lib/serverConfig');

const router = express.Router();

router.get('/api/health', async (req, res) => {
    try {
        const status = await HealthCheckService.checkAll();
        if (status && typeof status === 'object') {
          status.e2e_test_mode = E2E_TEST_MODE;
        }
        res.json(status);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

module.exports = router;
