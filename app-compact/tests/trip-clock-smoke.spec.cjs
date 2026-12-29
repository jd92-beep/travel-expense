const { test, expect } = require('@playwright/test');
const origin = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
require('../../scripts/trip-clock-smoke.cjs').tripClockScenarios(test, expect, origin + '/travel-expense/compact/', true);
