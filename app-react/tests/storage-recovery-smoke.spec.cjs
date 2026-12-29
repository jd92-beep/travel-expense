const { test, expect } = require('@playwright/test');
const openTab = (page, name) => page.getByLabel('主要分頁').getByRole('button', { name, exact: true }).click();
const origin = process.env.REACT_TEST_ORIGIN || 'http://127.0.0.1:8902';
require('../../scripts/storage-recovery-smoke.cjs').storageRecovery(test, expect, origin, 'react', openTab);
