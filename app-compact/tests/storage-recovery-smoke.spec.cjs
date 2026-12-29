const { test, expect } = require('@playwright/test');
const { openTab } = require('./helpers/journey-navigation.cjs');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://127.0.0.1:8903';
require('../../scripts/storage-recovery-smoke.cjs').storageRecovery(test, expect, origin, 'compact', openTab);
