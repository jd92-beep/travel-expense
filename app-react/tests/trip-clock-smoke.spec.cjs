const { test, expect } = require('@playwright/test');
const origin = process.env.REACT_TEST_ORIGIN || 'http://localhost:8902';
require('../../scripts/trip-clock-smoke.cjs').tripClockScenarios(test, expect, origin + '/travel-expense/react/', false);
