const { expect } = require('@playwright/test');

async function openTab(page, name) {
  const nav = page.getByRole('navigation', { name: '主要分頁', exact: true });
  await expect(nav).toBeVisible();
  const direct = nav.getByRole('button', { name, exact: true });
  await expect(direct).toHaveCount(1);
  await direct.click();
}
async function expectCurrentTab(page, tab) {
  await expect(page.locator('.journey-shell')).toHaveAttribute('data-active-tab', tab);
}
async function openTripTools(page) {
  await openTab(page, '設定');
  await expectCurrentTab(page, 'settings');
  const toggle = page.locator('[aria-controls="settings-trip-tools-panel"]');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') {
    await toggle.click();
  }
  const panel = page.locator('#settings-trip-tools-panel');
  await expect(panel).toBeVisible();
  return panel;
}
module.exports = { openTab, expectCurrentTab, openTripTools };
