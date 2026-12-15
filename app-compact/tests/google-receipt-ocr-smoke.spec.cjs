const { test, expect } = require('@playwright/test');
const APP_ORIGIN = process.env.COMPACT_TEST_ORIGIN || 'http://localhost:8903';
test.use({viewport:{width:390,height:844}});

test('Google OCR is explicit and opens the existing review form without saving', async ({page}, testInfo) => {
  await page.addInitScript(() => {
    window.__disable_supabase_configured = true;
    localStorage.setItem('travel-expense-react:device-trust:v1', JSON.stringify({ok:true,exp:Date.now()+60000}));
    localStorage.setItem('travel-expense:supabase-auth:v1', JSON.stringify({
      user:{id:'97000000-0000-4000-8000-000000000001'},
      access_token:'synthetic-test-token',expires_at:Math.floor(Date.now()/1000)+300
    }));
  });
  let calls = 0;
  let beforeReply;
  let expectedUpload;
  await page.route('**/receipt-ocr', async route => {
    calls++;
    expect(route.request().headers()['x-supabase-auth']).toBe('Bearer synthetic-test-token');
    const payload = route.request().postDataJSON();
    expect(Object.keys(payload)).toEqual(['image']);
    expect(payload.image).not.toBe(expectedUpload);
    expect(Buffer.from(payload.image, 'base64').includes(Buffer.from('SYNTHETIC-GPS-METADATA'))).toBe(false);
    await beforeReply?.();
    await route.fulfill({status:200,json:{ok:true,text:'Merchant: Test Cafe\n2026-12-07\nSubtotal HKD 44.00\nTOTAL HKD 49.50',remaining:199}});
  });
  await page.goto(APP_ORIGIN + '/travel-expense/compact/');
  const skip = page.getByRole('button',{name:/跳過，直接入 App/});
  await expect(skip).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await skip.click();
  const nav = page.getByLabel('主要分頁');
  await nav.getByRole('button',{name:'記帳',exact:true}).click();
  const trigger = page.locator('.google-ocr-card').locator('summary').first();
  await expect(trigger).toHaveAccessibleName('Google Cloud Vision');
  await expect(trigger).toBeVisible();
  const calculator = page.getByRole('button',{name:/貨幣計數機/});
  await expect(calculator).toBeVisible();
  expect(await trigger.evaluate((element) => Boolean(element.closest('details').nextElementSibling?.matches('.scan-calc-launch')))).toBe(true);
  await expect(page.getByRole('button',{name:'送去 Google 讀取'})).toBeHidden();
  await trigger.evaluate((element) => element.scrollIntoView({block:'center', behavior:'instant'}));
  await page.screenshot({path:testInfo.outputPath('google-cloud-vision-location.png'), animations:'disabled'});
  await trigger.focus();
  await trigger.press('Enter');
  await expect(page.getByRole('button',{name:'送去 Google 讀取'})).toBeDisabled();
  const camera = page.getByLabel('Google OCR 相機');
  const gallery = page.getByLabel('Google OCR 相簿');
  await expect(camera).toHaveAttribute('capture','environment');
  expect(await gallery.getAttribute('capture')).toBeNull();
  await page.locator('.google-ocr-card').evaluate((element) => element.scrollIntoView({block:'center', behavior:'instant'}));
  await page.locator('.google-ocr-card').screenshot({path:testInfo.outputPath('google-cloud-vision-actions.png'), animations:'disabled'});
  expectedUpload = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 490;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ebe7df'; ctx.fillRect(0, 0, 320, 490);
    ctx.fillStyle = '#fffdf7'; ctx.fillRect(22, 20, 276, 450);
    ctx.fillStyle = '#202f32'; ctx.font = 'bold 33px monospace';
    ctx.fillText('TEST CAFE', 60, 85);
    ctx.font = '18px monospace';
    ['SYNTHETIC RECEIPT','-------------------','2026-12-07','', 'Subtotal      44.00', 'Tax            5.50','-------------------','TOTAL HKD     49.50'].forEach((line, i) => ctx.fillText(line, 45, 130 + i * 33));
    return canvas.toDataURL('image/png').split(',')[1];
  });
  // Valid PNG tEXt chunk models ancillary metadata without real location data.
  const original = Buffer.from(expectedUpload, 'base64');
  const metadata = Buffer.from('Comment\0SYNTHETIC-GPS-METADATA');
  const chunk = Buffer.alloc(metadata.length + 12);
  chunk.writeUInt32BE(metadata.length, 0); chunk.write('tEXt', 4); metadata.copy(chunk, 8);
  let crc = 0xffffffff;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE((crc ^ 0xffffffff) >>> 0, chunk.length - 4);
  const image = Buffer.concat([original.subarray(0, -12), chunk, original.subarray(-12)]);
  expectedUpload = image.toString('base64');
  const oversizedImage = Buffer.concat([image, Buffer.alloc(2_500_000)]);

  const cameraChooser = page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'即時影相'}).click();
  const cameraPicker = await cameraChooser;
  expect(await cameraPicker.element().getAttribute('capture')).toBe('environment');
  await cameraPicker.setFiles({name:'camera-receipt.png', mimeType:'image/png', buffer:oversizedImage});
  await expect(page.getByText('已喺裝置縮細')).toBeVisible();
  await expect(page.getByRole('img',{name:'收據相預覽'})).toBeVisible();
  expect(calls).toBe(0);
  const galleryChooser = page.waitForEvent('filechooser');
  await page.getByRole('button',{name:'從相簿選擇'}).click();
  const galleryPicker = await galleryChooser;
  expect(await galleryPicker.element().getAttribute('capture')).toBeNull();
  await galleryPicker.setFiles({name:'gallery-receipt.png', mimeType:'image/png', buffer:image});
  await expect(page.getByText('receipt.png')).toBeVisible();
  await expect(page.getByText('receipt.jpg')).toHaveCount(0);
  await page.locator('.google-ocr-card').evaluate((element) => element.scrollIntoView({block:'center', behavior:'instant'}));
  await page.locator('.google-ocr-card').screenshot({path:testInfo.outputPath('google-cloud-vision-preview.png'), animations:'disabled'});
  expect(calls).toBe(0);
  const send = page.getByRole('button',{name:'送去 Google 讀取'});
  const authKey = 'travel-expense:supabase-auth:v1';
  const originalAuth = await page.evaluate(key => localStorage.getItem(key), authKey);
  const switchAccount = () => page.evaluate(key => {
    const auth = JSON.parse(localStorage.getItem(key));
    auth.user.id = '97000000-0000-4000-8000-000000000002';
    auth.access_token = 'other-account-fixture-token';
    localStorage.setItem(key, JSON.stringify(auth));
  }, authKey);
  const restoreAccount = () => page.evaluate(([key,value]) => localStorage.setItem(key,value), [authKey,originalAuth]);
  await switchAccount();
  await send.click();
  await expect(page.getByText('請重新登入先用 Google OCR。')).toBeVisible();
  expect(calls).toBe(0); // The other account's token and the selected receipt never leave.
  await restoreAccount();
  beforeReply = switchAccount;
  await send.click();
  await expect(page.getByText('請重新登入先用 Google OCR。')).toBeVisible();
  await expect(page.getByRole('button',{name:'開啟確認表'})).toHaveCount(0); // Stale response never shown.
  expect(calls).toBe(1);
  beforeReply = undefined;
  await restoreAccount();
  await send.click();
  await expect(page.getByText('讀取完成，今月剩 199 次。')).toBeVisible();
  await expect(send).toBeDisabled();
  await page.getByRole('button',{name:'開啟確認表'}).scrollIntoViewIfNeeded();
  await page.locator('.google-ocr-card').evaluate((element) => element.scrollIntoView({block:'center', behavior:'instant'}));
  await page.locator('.google-ocr-card').screenshot({path:testInfo.outputPath('google-cloud-vision-expanded.png'), animations:'disabled'});
  await page.getByRole('button',{name:'開啟確認表'}).click();
  await expect(page.getByLabel('店名 / 項目')).toHaveValue('Test Cafe');
  await expect(page.getByLabel('金額',{exact:true})).toHaveValue('49.5');
  await page.locator('.receipt-editor-sheet').getByRole('button',{name:'金額計數機',exact:true}).click();
  await page.keyboard.type('+10%=');
  await expect(page.locator('#receipt-total')).toHaveValue('49.5');
  await page.getByRole('button',{name:'確認填入',exact:true}).click();
  await expect(page.getByLabel('金額',{exact:true})).toHaveValue('54.45');
  await expect(page.getByLabel('可見度')).toHaveValue('private');
  await page.getByRole('button',{name:'取消',exact:true}).click();
  await nav.getByRole('button',{name:'紀錄',exact:true}).click();
  await expect(page.getByText('Test Cafe',{exact:true})).toHaveCount(0);
  expect(calls).toBe(2);
});
