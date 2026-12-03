const { expect } = require('@playwright/test');

async function openTab(page, name) {
  const nav = page.getByRole('navigation', { name: '主要分頁', exact: true });
  await expect(nav).toBeVisible();
  const direct = nav.getByRole('button', { name, exact: true });
  if (await direct.count()) await direct.click();
  else {
    await nav.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('dialog', { name: '更多旅程工具' }).getByRole('button', { name: new RegExp(`^${name}`) }).click();
  }
}
async function expectCurrentTab(page, tab) {
  await expect(page.locator('.journey-shell')).toHaveAttribute('data-active-tab', tab);
}
async function openTripTools(page) {
  const direct = page.locator('.journey-topbar').getByRole('button', { name: '旅程工具', exact: true });
  if (await direct.isVisible()) {
    await direct.click();
  } else {
    await page.getByRole('button', { name: '更多', exact: true }).click();
    await page.getByRole('dialog', { name: '更多旅程工具' }).getByRole('button', { name: '旅程工具', exact: true }).click();
  }
  const sheet = page.getByRole('dialog', { name: '旅程工具面板' });
  await expect(sheet).toBeVisible();
  return sheet;
}
module.exports = { openTab, expectCurrentTab, openTripTools };
