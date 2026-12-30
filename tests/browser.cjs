// Runs the whole app in a real browser with made-up data. Usage: npm run test:browser
const { chromium } = require('playwright');
const assert = require('assert/strict');
const fs = require('fs');
const path = require('path');
const { start } = require('../scripts/serve-dist.cjs');

const PORT = 4182;
const URL = `http://localhost:${PORT}/`;
const SYNC_URL = 'https://sync.rajeswarandhandapani.com';
const DIST_ROOT = path.join(__dirname, '..', 'dist', 'money-manager', 'browser');
const OUT = path.join(__dirname, '..', 'test-output');
fs.mkdirSync(OUT, { recursive: true });
const file = (name, text) => ({ name, mimeType: 'text/csv', buffer: Buffer.from(text) });

const CHECKING = file('checking_export.csv', `Transaction Date,Transaction Description,Amount,Category
2026-10-30,ACME CREDIT CRD AUTOPAY ACH DEBIT xxxx0001,- $100.5,Credit Card Payments
2026-10-07,CORNER RENT LLC ACH WEB-RECUR 2FMPQG,- $1200.25,Services and Supplies
2026-10-05,PAYROLL DEPOSIT ACH CREDIT 9931,+ $3000,Income
`);
const CARD_A = file('card1234_oct.csv', `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
10/28/2026,10/28/2026,AUTOMATIC PAYMENT - THANK,,Payment,100.50,
10/26/2026,10/28/2026,SHOE SHOP  DOWNTOWN,Shopping,Return,18.18,
10/16/2026,10/18/2026,SHOE SHOP  DOWNTOWN,Shopping,Sale,-36.36,
10/13/2026,10/14/2026,<img src=x onerror=window.__xss=1>,Shopping,Sale,-1.00,
10/12/2026,10/13/2026,DELETE ME STORE,Shopping,Sale,-5.00,
`);
const NEXT_MONTH = file('card1234_nov.csv', `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
11/02/2026,11/03/2026,SHOE SHOP  DOWNTOWN,Shopping,Sale,-10.00,
`);
const UNKNOWN = file('card-export.csv', `Status,Date,Description,Debit,Credit
Cleared,10/02/2026,MYSTERY MART,12.50,
Cleared,10/03/2026,MYSTERY REFUND,,-5.00
`);

const EXTRA = file('card1234_dec.csv', `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
12/02/2026,12/03/2026,SPLIT STORE,Shopping,Sale,-100.00,
12/03/2026,12/04/2026,AMOUNT FIX,Shopping,Sale,-20.00,
`);

const rowFor = (page, text) => page.locator('.tx', { hasText: text }).first();

/** Opens a main tab the way a person does: scroll back up to the top bar, and on phones open its menu. */
async function openTab(page, label) {
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('.nav-collapsed').waitFor({ state: 'detached' });
  const menu = page.locator('[data-testid="nav-menu-btn"]');
  if (await menu.isVisible()) await menu.click();
  await page.locator('header nav button', { hasText: label }).click();
}

async function setupMockCloudSync(ctx) {
  const mockChunks = new Map();
  const putLog = [];
  let deleteCalls = 0;
  let serverSeq = 1000;

  await ctx.route(`${SYNC_URL}/**`, async route => {
    const req = route.request();
    const url = req.url();
    const method = req.method();

    if (url.endsWith('/auth/login') && method === 'POST') {
      const body = req.postDataJSON();
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          token: 'mock-jwt',
          userId: body.userId,
          expiresAt: Date.now() + 90 * 86400_000,
        }),
      });
    }

    if (url.includes('/sync/money-manager/chunks') && method === 'GET') {
      const parsed = new globalThis.URL(url);
      const since = Number(parsed.searchParams.get('since') || '0');
      const rows = [];
      for (const c of mockChunks.values()) {
        if (c.updatedAt > since) rows.push(c);
      }
      rows.sort((a, b) => a.updatedAt - b.updatedAt);
      const cursor = rows.length ? rows[rows.length - 1].updatedAt : since;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          appId: 'money-manager',
          serverTime: ++serverSeq,
          cursor,
          chunks: rows,
        }),
      });
    }

    if (url.endsWith('/sync/money-manager/chunks') && method === 'PUT') {
      const body = req.postDataJSON();
      const seq = ++serverSeq;
      for (const item of body.chunks) {
        mockChunks.set(item.chunkId, {
          chunkId: item.chunkId,
          payload: item.payload,
          encrypted: Boolean(item.encrypted),
          updatedAt: seq,
          deleted: Boolean(item.deleted),
        });
      }
      putLog.push(body.chunks);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          appId: 'money-manager',
          serverTime: seq,
          saved: body.chunks.length,
        }),
      });
    }

    if (url.endsWith('/sync/money-manager') && method === 'DELETE') {
      deleteCalls += 1;
      mockChunks.clear();
      return route.fulfill({ status: 200, body: '{"appId":"money-manager","deleted":true}' });
    }

    return route.fulfill({ status: 404, body: '{"error":"Not found"}' });
  });

  return { mockChunks, putLog, getDeleteCalls: () => deleteCalls };
}

async function signIn(pg, userId = 'alex', password = 'test-pass', passphrase = 'vault-secret-123') {
  const gate = pg.locator('[data-testid="auth-gate"]');
  await gate.waitFor();
  await gate.getByLabel('User ID').fill(userId);
  await gate.getByLabel('Password').fill(password);
  await gate.getByLabel('Passphrase').fill(passphrase);
  await gate.locator('kit-cloud-sync-card button[type="submit"]').click();
  await gate.waitFor({ state: 'detached', timeout: 10000 });
}

async function unlockVault(pg, passphrase = 'vault-secret-123') {
  const gate = pg.locator('[data-testid="auth-gate"]');
  await gate.waitFor();
  await gate.getByLabel('Passphrase').fill(passphrase);
  await gate.locator('kit-cloud-sync-card button[type="submit"]').click();
  await gate.waitFor({ state: 'detached', timeout: 10000 });
}

(async () => {
  assert.ok(fs.existsSync(path.join(DIST_ROOT, 'ngsw-worker.js')), 'ngsw-worker.js missing from dist');
  assert.ok(fs.existsSync(path.join(DIST_ROOT, 'ngsw.json')), 'ngsw.json missing from dist');
  const manifest = JSON.parse(fs.readFileSync(path.join(DIST_ROOT, 'manifest.webmanifest'), 'utf8'));
  for (const icon of manifest.icons) {
    assert.ok(fs.existsSync(path.join(DIST_ROOT, icon.src)), `${icon.src} missing from dist`);
  }

  const server = await start(PORT);
  const browser = await chromium.launch()
    .catch(() => chromium.launch({ channel: 'chrome' }))
    .catch(() => chromium.launch({ channel: 'msedge' }));
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 }, acceptDownloads: true });
  const cloud = await setupMockCloudSync(context);
  const page = await context.newPage();
  const errors = [];
  const external = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  page.on('request', r => { if (!/^(http:\/\/localhost|https:\/\/sync\.rajeswarandhandapani\.com|blob:|data:)/.test(r.url())) external.push(r.url()); });
  const NAV_LABELS = { dashboard: 'Overview', tx: 'Transactions', import: 'Import', categories: 'Categories', data: 'Settings' };
  const nav = v => openTab(page, NAV_LABELS[v]);
  const kpi = id => page.locator(`#kpi-${id} b`).textContent();
  // Row actions sit behind one menu button.
  const rowAction = async (row, name) => {
    await row.getByRole('button', { name: /^Actions for/ }).click();
    await row.locator('.row-menu').getByRole('button', { name, exact: typeof name === 'string' }).click();
  };
  const step = name => console.log(`  ok  ${name}`);

  await page.goto(URL);
  assert.equal(await page.locator('header nav').count(), 0, 'nav hidden before sign in');
  await signIn(page);
  await page.waitForSelector('#drop');
  await page.setInputFiles('#file-input', [CHECKING, CARD_A]);
  await page.locator('dialog .mapper h3', { hasText: 'checking_export.csv' }).waitFor();
  await page.getByLabel('Account name').fill('Example Checking');
  await page.getByLabel('Account type').selectOption('checking');
  await page.getByRole('button', { name: 'Use this format' }).click();
  await page.locator('dialog .mapper h3', { hasText: 'card1234_oct.csv' }).waitFor();
  await page.getByLabel('Account name').fill('Example Card');
  await page.getByLabel('Account type').selectOption('card');
  await page.getByLabel('Append 4-digit card number from filename').check();
  await page.getByRole('button', { name: 'Use this format' }).click();
  await page.locator('dialog .mapper').waitFor({ state: 'detached' });
  await page.waitForSelector('#review-list .tx');
  assert.match(await page.locator('.files').textContent(), /Example Checking/);
  assert.match(await page.locator('.files').textContent(), /Example Card 1234/);
  assert.equal(await page.evaluate(() => window.__xss), undefined);
  assert.equal(await page.locator('.tx strong', { hasText: '<img' }).count(), 1);
  step('bank formats are mapped on first import, and bank text is shown as text, never run');

  await page.click('[data-tab=all]');
  const shoe = rowFor(page, 'SHOE SHOP');
  await shoe.getByLabel('Category', { exact: true }).selectOption('Household');
  await rowFor(page, 'SHOE SHOP').getByLabel('Subcategory').selectOption('Furniture');
  await page.getByRole('button', { name: 'Apply to 1 other' }).click();
  const shoes = page.locator('.tx', { hasText: 'SHOE SHOP' });
  await page.waitForFunction(() => [...document.querySelectorAll('.tx')].filter(el => el.textContent.includes('SHOE SHOP')).every(el => el.querySelector('select[aria-label="Category"]')?.value === 'Household'));
  for (let i = 0; i < 2; i++) assert.equal(await shoes.nth(i).getByLabel('Category', { exact: true }).inputValue(), 'Household');
  step('category and subcategory can be changed before saving, and applied to the same merchant');

  const renamed = page.locator('.tx', { hasText: 'SHOE SHOP' }).nth(1);
  await rowAction(renamed, 'Edit description');
  const descInput = page.getByLabel('New description');
  const descSave = page.locator('.desc-edit').getByRole('button', { name: 'Save', exact: true });
  await descInput.fill('Returned school shoes');
  await descSave.click();
  await page.waitForSelector('.tx strong:has-text("Returned school shoes")');
  assert.match(await rowFor(page, 'Returned school shoes').textContent(), /originally: SHOE SHOP DOWNTOWN/);
  step('a description can be edited during import, and the original is kept');

  await rowFor(page, 'CORNER RENT').getByLabel('Type').selectOption('transfer');
  await rowFor(page, 'CORNER RENT').getByLabel('Type').selectOption('expense');
  await rowFor(page, 'CORNER RENT').getByLabel('Category', { exact: true }).selectOption('Housing');
  await rowFor(page, 'CORNER RENT').getByLabel('Subcategory').selectOption('Rent');
  const del = text => rowAction(rowFor(page, text), /^Delete/);
  await del('DELETE ME STORE');
  await page.locator('.tx', { hasText: 'DELETE ME STORE' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForSelector('.tx:has-text("DELETE ME STORE")');
  await page.click('[data-tab=all]');
  await page.waitForSelector('.tx:has-text("DELETE ME STORE")');
  await del('DELETE ME STORE');
  await page.locator('.tx', { hasText: 'DELETE ME STORE' }).waitFor({ state: 'detached' });
  step('a row can be deleted during import, and the delete undone');

  assert.equal(await page.locator('#save-import').isDisabled(), true);
  await rowFor(page, '<img').getByLabel('Category', { exact: true }).selectOption('Household');
  await rowFor(page, '<img').getByText('Choose a subcategory to save').waitFor();
  assert.equal(await page.locator('#save-import').isDisabled(), true);
  assert.match(await rowFor(page, '<img').textContent(), /Choose a subcategory to save/);
  await rowFor(page, '<img').getByLabel('Subcategory').selectOption('Furniture');
  await page.locator('#save-import:not([disabled])').waitFor();
  assert.equal(await page.locator('#save-import').isDisabled(), false);
  step('saving is blocked until every expense has a category and subcategory');

  await page.click('#save-import');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$1,219.43');
  assert.equal(await kpi('income'), '$0.00'.replace('0.00', '3,000.00'));
  step('totals leave out card payments and net the return');

  // Verify zero-knowledge E2EE: all uploaded chunks are ciphertext with zero plaintext financial leaks
  await page.waitForTimeout(1500);
  const allUploaded = cloud.putLog.flat();
  assert.ok(allUploaded.length >= 2, 'cloud sync uploaded encrypted chunks after saving');
  for (const chunk of allUploaded) {
    assert.equal(chunk.encrypted, true, `chunk ${chunk.chunkId} must be encrypted`);
    for (const secret of ['PAYROLL', 'SHOE SHOP', 'CORNER RENT', 'Household', 'Groceries']) {
      assert.equal(chunk.payload.includes(secret), false, `encrypted payload leaked plaintext "${secret}"`);
    }
  }
  step('cloud sync encrypts all financial chunks before leaving the browser');

  await page.reload();
  await page.locator('[data-testid="auth-gate"]').waitFor();
  assert.equal(await page.locator('#kpi-spent').count(), 0, 'vault locked after reload');
  await page.locator('[data-testid="auth-gate"]').getByLabel('Passphrase').fill('wrong-pass');
  await page.locator('[data-testid="auth-gate"] button[type="submit"]').click();
  await page.locator('[data-testid="auth-gate"] [role="alert"]', { hasText: 'Wrong encryption passphrase' }).waitFor();
  await unlockVault(page);
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$1,219.43');
  step('wrong passphrase is refused on reload unlock and valid passphrase restores data');

  await page.waitForSelector('.dash .chart-plot svg');
  assert.equal(await page.locator('nav button').count(), 5);
  assert.equal(await page.locator('.dash .chart').count(), 5);
  for (const title of ['Income and expense', 'Share of income, last 12 months', 'Running total saved, 2026', 'Where the money went over time', 'Spending pace through the month', 'By category', 'By account', 'Top merchants', 'Top subcategories']) {
    assert.equal(await page.getByRole('heading', { name: title }).count(), 1, title);
  }
  await page.locator('.dash .chart-plot svg rect[fill=transparent]').nth(11).hover();
  await page.waitForSelector('.chart-tip:not([hidden])');
  assert.match(await page.locator('.chart-tip:not([hidden])').textContent(), /October 2026.*Income \$3,000\.00.*Expense \$1,219\.43.*Total saved \$1,780\.57/);
  step('the dashboard is the landing page, with charts and hover details');

  await page.click('.seg [data-scope=year]');
  await page.waitForSelector('#year');
  await page.waitForSelector('.matrix .link');
  await page.waitForSelector('.dash .chart-plot svg');
  assert.equal(await kpi('spent'), '$1,219.43');
  assert.equal(await page.getByRole('heading', { name: 'Net saved each month' }).count(), 1);
  await page.locator('.matrix thead').getByRole('button', { name: 'Oct', exact: true }).click();
  await page.waitForSelector('#month');
  assert.equal(await page.inputValue('#month'), '2026-10');
  step('Year view is a switch on the dashboard, and a month in its table opens that month');

  await page.locator('.bar-row', { hasText: 'Household' }).click();
  await page.getByRole('button', { name: /See or change these/ }).click();
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await page.getByLabel('Month', { exact: true }).inputValue(), '2026-10');
  assert.equal(await page.getByLabel('Category', { exact: true }).first().inputValue(), 'Household');
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  step('a category on the dashboard drills into its transactions');

  assert.equal(await page.locator('#kpi-budget').count(), 0);
  await page.click('#edit-budgets');
  const budgetInput = name => page.getByLabel(`Budget for ${name}`, { exact: true });
  await budgetInput('Household').fill('-5');
  await page.locator('#budgets-save[disabled]').waitFor();
  await budgetInput('Household').fill('50');
  await budgetInput('Housing').fill('1000');
  await page.locator('#budget-total', { hasText: 'Total $1,050.00 a month' }).waitFor();
  await page.click('#budgets-save');
  await page.locator('#edit-budgets', { hasText: 'Edit budgets' }).waitFor();
  assert.equal(await page.locator('#kpi-budget').count(), 0);
  assert.match(await page.locator('.bar-row', { hasText: 'Housing' }).textContent(), /\$200\.25 over \$1,000\.00 budget/);
  assert.match(await page.locator('.bar-row', { hasText: 'Household' }).textContent(), /\$30\.82 left of \$50\.00/);
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.locator('#edit-budgets', { hasText: 'Edit budgets' }).waitFor();
  await page.click('.seg [data-scope=year]');
  await page.waitForSelector('#year');
  assert.match(await page.locator('.bar-row', { hasText: 'Housing' }).textContent(), /\$200\.25 over \$1,000\.00 budget/);
  await page.click('.seg [data-scope=month]');
  await page.waitForSelector('#month');
  await page.click('#edit-budgets');
  assert.equal(await budgetInput('Household').inputValue(), '50');
  await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
  step('budgets can be set, show spent against target, and survive a reload');

  await nav('tx');
  await page.waitForSelector('#tx-list .tx');
  await rowFor(page, 'CORNER RENT').getByLabel('Subcategory').selectOption('Internet');
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await rowFor(page, 'CORNER RENT').getByLabel('Subcategory').inputValue(), 'Internet');
  step('saved transactions can be recategorized later');

  assert.equal(await page.locator('.tx strong:has-text("Returned school shoes")').count(), 1);

  const corner = () => rowFor(page, 'CORNER RENT');
  await rowAction(corner(), 'Edit description');
  await descInput.fill('Cancelled wording');
  await page.keyboard.press('Escape');
  await page.locator('.desc-edit').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.tx strong:has-text("Cancelled wording")').count(), 0);
  await rowAction(corner(), 'Edit description');
  await descInput.fill('   ');
  await descSave.click();
  await page.waitForTimeout(50);
  assert.equal(await descInput.count(), 1);
  await descInput.fill('Apartment rent');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.tx strong:has-text("Apartment rent")');
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await page.locator('.tx strong:has-text("Apartment rent")').count(), 1);
  await page.getByLabel('Search transactions').fill('corner rent');
  await page.waitForSelector('.tx strong:has-text("Apartment rent")');
  await page.getByLabel('Search transactions').fill('');
  step('a saved description can be edited, cancelled, can\'t be blank, and search finds the original');

  await rowFor(page, 'CORNER RENT').getByLabel('Category', { exact: true }).selectOption('Food');
  await rowFor(page, 'CORNER RENT').getByText('Choose a subcategory to save').waitFor();
  assert.match(await rowFor(page, 'CORNER RENT').textContent(), /Choose a subcategory to save/);
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await rowFor(page, 'CORNER RENT').getByLabel('Category', { exact: true }).inputValue(), 'Housing');
  step('a category with no subcategory is not saved on the Transactions screen');

  await rowAction(rowFor(page, '<img'), /^Delete/);
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.waitForSelector('.tx:has-text("<img")');
  await rowAction(rowFor(page, '<img'), /^Delete/);
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list');
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$1,218.43');
  step('a saved transaction can be deleted, and the delete undone');

  await nav('import');
  await page.setInputFiles('#file-input', [CARD_A]);
  await page.waitForSelector('.files .card');
  assert.equal(await page.locator('dialog .mapper').count(), 0);
  const card = () => page.locator('.files .card').textContent();
  assert.match(await card(), /No new rows/);
  assert.match(await card(), /3 already imported/);
  assert.match(await card(), /2 you deleted earlier/);
  step('importing the same file twice adds nothing, and deleted rows stay deleted');

  await page.getByRole('button', { name: 'Bring back' }).click();
  await page.waitForSelector('.tx:has-text("DELETE ME STORE")');
  await page.getByRole('button', { name: 'Discard' }).click();
  step('deleted rows can be brought back from the file');

  await page.setInputFiles('#file-input', [NEXT_MONTH]);
  await page.waitForSelector('#review-list .tx');
  const learned = rowFor(page, 'SHOE SHOP');
  assert.equal(await learned.getByLabel('Category', { exact: true }).inputValue(), 'Household');
  assert.equal(await learned.getByLabel('Subcategory').inputValue(), 'Furniture');
  assert.equal(await page.locator('.tx.review').count(), 0);
  await page.click('#save-import');
  await page.waitForSelector('#kpi-spent');
  step('next month, a corrected merchant is categorized automatically');

  await nav('import');
  await page.setInputFiles('#file-input', [UNKNOWN]);
  await page.waitForSelector('dialog .mapper');
  assert.match(await page.locator('.map-preview').textContent(), /spent \$12\.50/);
  assert.match(await page.locator('.map-preview').textContent(), /received \$5\.00/);
  await page.getByLabel('Account name').fill('Sample Card');
  await page.getByRole('button', { name: 'Use this format' }).click();
  await page.locator('dialog .mapper').waitFor({ state: 'detached' });
  await page.waitForSelector('#review-list .tx');
  assert.match(await page.locator('.files .card').textContent(), /Sample Card/);
  await page.getByRole('button', { name: 'Discard' }).click();
  await page.setInputFiles('#file-input', [UNKNOWN]);
  await page.waitForSelector('#review-list .tx');
  assert.equal(await page.locator('dialog .mapper').count(), 0);
  await page.getByRole('button', { name: 'Discard' }).click();
  step('a new bank format is set up once and remembered');

  await nav('data');
  await page.locator('#saved-formats', { hasText: 'Sample Card' }).waitFor();
  await page.locator('#saved-formats').getByRole('button', { name: 'Remove format Sample Card' }).click();
  await page.locator('#saved-formats', { hasText: 'Sample Card' }).waitFor({ state: 'detached' });
  step('saved bank formats can be removed from Data & Settings');

  await nav('data');
  const downloadP = page.waitForEvent('download', { timeout: 30000 });
  await page.getByRole('button', { name: 'Save backup' }).click();
  await page.locator('dialog h3', { hasText: 'Encrypt backup' }).waitFor();
  await page.locator('dialog input').fill('correct horse');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog h3', { hasText: 'Confirm passphrase' }).waitFor();
  await page.locator('dialog input').fill('correct horse');
  await page.getByRole('button', { name: 'Save backup' }).last().click();
  const download = await downloadP;
  const backupPath = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'me-')), 'test.backup');
  await download.saveAs(backupPath);
  const backupText = fs.readFileSync(backupPath, 'utf8');
  assert.ok(!backupText.includes('SHOE') && !backupText.includes('Household'));
  step('backup file is encrypted');

  await page.getByRole('button', { name: 'Erase all data on this device' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Erase' }).click();
  await page.waitForSelector('#drop');
  await nav('data');
  const restoreInput = page.locator('input[type=file]');
  await restoreInput.setInputFiles(backupPath);
  await page.locator('dialog input').fill('wrong words');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Wrong passphrase'));
  await restoreInput.setInputFiles(backupPath);
  await page.locator('dialog input').fill('correct horse');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog').getByRole('button', { name: 'Replace' }).click();
  await page.waitForSelector('#kpi-spent');
  await page.selectOption('#month', '2026-10');
  await page.waitForFunction(() => document.querySelector('#kpi-spent b')?.textContent === '$1,218.43');
  assert.equal(await kpi('spent'), '$1,218.43');
  assert.match(await page.locator('.bar-row', { hasText: 'Housing' }).textContent(), /\$1,000\.00 budget/);
  assert.equal((await page.locator('#edit-budgets').textContent()).trim(), 'Edit budgets');
  step('backup restores, and a wrong passphrase is refused');

  await nav('data');
  await page.getByRole('button', { name: 'Undo' }).first().click();
  await page.locator('dialog').getByRole('button', { name: 'Undo import' }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Import removed'));
  step('an import can be undone');

  await nav('tx');
  await page.getByLabel('Month', { exact: true }).selectOption('2026-07');
  await page.click('#add-tx');
  const box = page.locator('dialog');
  assert.equal(await box.getByLabel('Date').inputValue(), '2026-07-01');
  const addButton = page.locator('#add-confirm');
  assert.equal(await addButton.isDisabled(), true);
  await box.getByLabel('Date').fill('2026-07-15');
  await box.getByLabel('Description').fill('Cash at farmers market');
  await box.getByLabel('Amount').fill('23.40');
  await box.getByLabel('Category', { exact: true }).selectOption('Food');
  await page.waitForTimeout(50);
  assert.equal(await addButton.isDisabled(), true);
  await box.getByLabel('Subcategory').selectOption('Snacks & Ice Cream');
  await page.locator('#add-confirm:not([disabled])').waitFor();
  await addButton.click();
  await page.waitForSelector('#tx-list .tx:has-text("Cash at farmers market")');
  assert.equal(await page.getByLabel('Month', { exact: true }).inputValue(), '2026-07');
  step('a transaction can be added to a month with no data, and needs a category and subcategory');

  await page.click('#add-tx');
  await box.getByLabel('Payment method').selectOption('card');
  await box.getByLabel('Account', { exact: true }).fill('Travel Card');
  await box.getByLabel('Date').fill('2026-07-20');
  await box.getByLabel('Description').fill('Card coffee');
  await box.getByLabel('Amount').fill('4.50');
  await box.getByLabel('Category', { exact: true }).selectOption('Food');
  await box.getByLabel('Subcategory').selectOption('Snacks & Ice Cream');
  await page.locator('#add-confirm:not([disabled])').waitFor();
  await addButton.click();
  await page.waitForSelector('#tx-list .tx:has-text("Card coffee")');
  assert.match(await rowFor(page, 'Card coffee').textContent(), /Travel Card/);

  await page.click('#add-tx');
  await box.getByLabel('Payment method').selectOption('checking');
  await box.getByLabel('Account', { exact: true }).fill('Main Checking');
  await box.getByLabel('Type').selectOption('income');
  await box.getByLabel('Description').fill('Side job');
  await box.getByLabel('Amount').fill('-5');
  await page.waitForTimeout(50);
  assert.equal(await addButton.isDisabled(), true);
  await box.getByLabel('Amount').fill('100');
  await page.locator('#add-confirm:not([disabled])').waitFor();
  await addButton.click();
  await page.waitForSelector('#tx-list .tx:has-text("Side job")');
  const savedManualTypes = await page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('monthly-expense', 1);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('tx', 'readonly');
      tx.objectStore('tx').getAll().onsuccess = e => {
        db.close();
        const rows = e.target.result;
        resolve({
          coffee: rows.find(r => r.desc === 'Card coffee')?.accountType,
          sideJob: rows.find(r => r.desc === 'Side job')?.accountType,
        });
      };
      tx.onerror = () => reject(tx.error);
    };
    req.onerror = () => reject(req.error);
  }));
  assert.deepEqual(savedManualTypes, { coffee: 'card', sideJob: 'checking' });
  await page.waitForTimeout(150);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list');
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  await page.selectOption('#month', '2026-07');
  assert.equal(await kpi('spent'), '$27.90');
  assert.equal(await kpi('income'), '$100.00');
  step('added expenses and income (with bank/card payment method) appear in that month and survive a reload');

  await nav('tx');
  await page.waitForSelector('#tx-list .tx');
  await rowAction(rowFor(page, 'Card coffee'), /^Delete/);
  await page.waitForTimeout(150);
  await rowFor(page, 'Cash at farmers market').getByLabel('Type').selectOption('savings');
  await rowFor(page, 'Cash at farmers market').getByLabel('Savings subcategory').waitFor();
  assert.equal(await rowFor(page, 'Cash at farmers market').getByLabel('Savings subcategory').inputValue(), 'India Remittance');
  await page.waitForTimeout(150);
  await nav('dashboard');
  await page.waitForSelector('#month');
  await page.selectOption('#month', '2026-07');
  await page.waitForFunction(() => document.querySelector('#kpi-spent b')?.textContent === '$0.00');
  assert.equal(await kpi('spent'), '$0.00');
  assert.equal(await kpi('leftover'), '$76.60');
  assert.match(await page.locator('#kpi-leftover').textContent(), /Left over\$76\.60.*After \$23\.40 set aside \(1 entry\)/);
  assert.equal(await kpi('saved'), '$100.00');
  assert.match(await page.locator('#kpi-saved').textContent(), /Total saved.*\$100\.00.*\$76\.60 left over \+ \$23\.40 set aside.*100% of income · YTD: \$100\.00/);
  step('moving a transaction to Savings takes it out of spending and keeps it in saved');

  await page.waitForSelector('.savings-card .chart-plot svg');
  assert.match(await page.locator('.savings-total').textContent(), /\$23\.40 set aside in July 2026/);
  assert.match(await page.locator('.savings-card').textContent(), /India Remittance\$23\.40/);
  assert.equal(await page.locator('.savings-card .legend').count(), 0);
  assert.equal(await page.locator('.legend', { hasText: 'Income' }).filter({ hasText: 'Expense' }).filter({ hasText: 'Set aside' }).count(), 1);
  assert.match(await page.locator('.share-chart .legend').textContent(), /Expense.*Set aside.*Cash left/);
  await page.waitForSelector('.share-chart svg');
  assert.match(await page.locator('.share-chart .seg-label').first().textContent(), /^\d+%?$/);
  await page.click('.seg [data-scope=year]');
  await page.waitForSelector('#year');
  await page.waitForSelector('.savings-card .chart-plot svg');
  assert.match(await page.locator('.savings-total').textContent(), /\$23\.40 set aside in 2026/);
  await page.click('.seg [data-scope=month]');
  await page.waitForSelector('#month');
  await page.getByRole('button', { name: 'See this transaction', exact: true }).waitFor();
  await page.getByRole('button', { name: 'See this transaction', exact: true }).click();
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await page.locator('#tx-count').textContent(), '1 shown · $23.40 savings');
  assert.equal(await page.getByLabel('Show', { exact: true }).inputValue(), 'savings');
  step('the Savings card shows the total, each month and each subcategory, and links to the rows');

  await nav('import');
  await page.setInputFiles('#file-input', [EXTRA]);
  await page.waitForSelector('#review-list .tx');
  await page.click('[data-tab=all]');
  await page.waitForSelector('.tx:has-text("AMOUNT FIX")');
  const amountInput = page.getByLabel('New amount');
  const amountSave = page.locator('.amt-edit').getByRole('button', { name: 'Save', exact: true });
  await rowAction(rowFor(page, 'AMOUNT FIX'), 'Edit amount');
  await amountInput.fill('0');
  await amountSave.click();
  await page.waitForTimeout(50);
  assert.equal(await amountInput.count(), 1);
  await amountInput.fill('25');
  await amountSave.click();
  await rowFor(page, 'AMOUNT FIX').getByText('original amount: $20.00').waitFor();
  assert.match(await rowFor(page, 'AMOUNT FIX').textContent(), /\$25\.00.*original amount: \$20\.00|original amount: \$20\.00.*\$25\.00/);
  await rowFor(page, 'AMOUNT FIX').getByLabel('Category', { exact: true }).selectOption('Household');
  await rowFor(page, 'AMOUNT FIX').getByLabel('Subcategory').selectOption('Furniture');
  step('an amount can be edited during import, zero is refused, and the original is kept');

  await rowAction(rowFor(page, 'SPLIT STORE'), 'Split');
  const splitSave = page.locator('#split-save');
  const splitBaseAmt = () => page.locator('#split-base-amount').textContent();
  const splitSummary = () => page.locator('#split-summary').textContent();
  const splitItem = (n, what) => page.getByLabel(`Split ${n} ${what}`, { exact: true });
  assert.equal((await splitBaseAmt()).trim(), '$100.00');
  await page.getByLabel('Base category', { exact: true }).selectOption('Food');
  await page.getByLabel('Base subcategory', { exact: true }).selectOption('Snacks & Ice Cream');
  await splitItem(1, 'amount').fill('30');
  await page.locator('#split-base-amount', { hasText: '$70.00' }).waitFor();
  await splitItem(1, 'category').selectOption('Household');
  await splitItem(1, 'subcategory').selectOption('Furniture');
  await page.getByRole('button', { name: '+ Add split' }).click();
  await splitItem(2, 'amount').fill('80');
  await page.locator('#split-summary', { hasText: '$10.00 over total' }).waitFor();
  assert.match(await splitSummary(), /\$10\.00 over total/);
  assert.equal(await splitSave.isDisabled(), true);
  await page.getByLabel('Remove split 2', { exact: true }).click();
  await page.locator('#split-base-amount', { hasText: '$70.00' }).waitFor();
  await splitItem(1, 'amount').fill('100');
  await page.locator('#split-summary', { hasText: 'Base expense must be more than $0.00' }).waitFor();
  assert.equal(await splitSave.isDisabled(), true);
  await splitItem(1, 'amount').fill('40');
  await page.locator('#split-base-amount', { hasText: '$60.00' }).waitFor();
  await splitItem(1, 'description').fill('Household part');
  await page.locator('#split-save:not([disabled])').waitFor();
  await splitSave.click();
  await page.waitForSelector('.tx strong:has-text("Household part")');
  assert.match(await rowFor(page, 'Household part').textContent(), /originally: SPLIT STORE.*part 2 of a \$100\.00 transaction/);
  assert.match(await page.locator('.savebar').textContent(), /\$125\.00 spending/);
  await page.locator('#save-import:not([disabled])').waitFor();
  await page.click('#save-import');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$125.00');
  step('a transaction can be split during import with base expense auto-adjusting at top');

  await nav('tx');
  await page.waitForSelector('.tx:has-text("AMOUNT FIX")');
  await rowAction(rowFor(page, 'AMOUNT FIX'), 'Edit amount');
  await amountInput.fill('30');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Amount saved'));
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#tx-list');
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$130.00');
  step('a saved amount can be edited, and the totals follow');

  await nav('import');
  await page.setInputFiles('#file-input', [EXTRA]);
  await page.waitForSelector('.files .card');
  assert.match(await page.locator('.files .card').textContent(), /No new rows/);
  assert.match(await page.locator('.files .card').textContent(), /2 already imported/);
  await page.getByRole('button', { name: 'Discard' }).click();
  step('edited and split rows are still recognized when the same file is imported again');

  await nav('tx');
  await page.waitForSelector('.tx:has-text("Household part")');
  await rowAction(rowFor(page, 'Household part'), 'Edit split');
  assert.equal(await splitItem(1, 'description').inputValue(), 'Household part');
  assert.equal((await splitBaseAmt()).trim(), '$60.00');
  await splitItem(1, 'amount').fill('30');
  await page.locator('#split-base-amount', { hasText: '$70.00' }).waitFor();
  await splitSave.click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Split saved'));
  assert.match(await rowFor(page, 'Household part').textContent(), /\$30\.00/);
  await rowAction(rowFor(page, 'Household part'), 'Undo split');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Split undone'));
  await page.locator('.tx strong:has-text("Household part")').waitFor({ state: 'detached' });
  assert.equal(await page.locator('.tx strong:has-text("Household part")').count(), 0);
  assert.match(await rowFor(page, 'SPLIT STORE').textContent(), /\$100\.00/);
  await rowAction(rowFor(page, 'SPLIT STORE'), 'Split');
  await splitItem(1, 'amount').fill('10');
  await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await kpi('spent'), '$130.00');
  step('a saved split can be edited and undone, and the total stays the same');

  await nav('categories');
  await page.waitForSelector('#category-list');
  await page.click('#add-category-btn');
  await page.locator('dialog input').fill('Pets');
  await page.locator('dialog').getByRole('button', { name: 'Add' }).click();
  await page.locator('[data-category="Pets"]').waitFor();
  await page.getByLabel('New subcategory in Pets', { exact: true }).fill('Vet');
  await page.getByLabel('Add subcategory to Pets', { exact: true }).click();
  await page.locator('[data-category="Pets"]', { hasText: 'Vet' }).waitFor();
  await page.getByLabel('Actions for Vet in Pets', { exact: true }).click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.row-menu').count(), 0, 'Escape closes the menu');
  await page.getByLabel('Actions for Vet in Pets', { exact: true }).click();
  await page.getByLabel('Rename Vet in Pets', { exact: true }).click();
  await page.locator('dialog input').fill('Vet Care');
  await page.locator('dialog').getByRole('button', { name: 'Rename' }).click();
  await page.locator('[data-category="Pets"]', { hasText: 'Vet Care' }).waitFor();
  await page.getByLabel('Actions for Vet Care in Pets', { exact: true }).click();
  await page.getByLabel('Move Vet Care from Pets', { exact: true }).click();
  await page.getByLabel('Destination category', { exact: true }).selectOption('Household');
  await page.click('#move-sub-confirm');
  await page.locator('[data-category="Household"]', { hasText: 'Vet Care' }).waitFor();
  await page.getByLabel('Actions for Pets', { exact: true }).click();
  await page.getByLabel('Delete Pets', { exact: true }).click();
  await page.locator('dialog').getByRole('button', { name: 'Delete' }).click();
  await page.locator('[data-category="Pets"]').waitFor({ state: 'detached' });
  step('Categories tab adds, renames, moves, and deletes categories and subcategories');

  await nav('data');
  await page.getByRole('button', { name: 'Remove Vacation & Travel', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Removed Vacation'));
  assert.equal(await page.getByRole('button', { name: 'Remove Vacation & Travel', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Remove Housing', exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Remove Savings', exact: true }).count(), 0);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#lock-card');
  await nav('tx');
  await page.waitForSelector('#tx-list .tx');
  assert.equal(await page.locator('option', { hasText: /^Vacation & Travel$/ }).count(), 0);
  step('an unused category can be removed, and categories in use cannot');

  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('nav');
  await context.setOffline(true);
  await page.reload();
  await unlockVault(page);
  await page.waitForSelector('#kpi-spent', { timeout: 15000 });
  await context.setOffline(false);
  step('works with no internet');

  await page.screenshot({ path: path.join(OUT, 'dashboard.png'), fullPage: true });
  await nav('tx');
  await page.waitForSelector('#tx-list');
  await page.screenshot({ path: path.join(OUT, 'transactions.png'), fullPage: true });
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');

  await page.setViewportSize({ width: 360, height: 740 });
  for (const v of ['dashboard', 'tx', 'import', 'categories', 'data']) {
    await nav(v);
    await page.waitForTimeout(200);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 0, `${v} overflows by ${overflow}px on a phone`);
    // Controls meet touch size: compact inline controls >= 36px, full-size controls >= 44px (excluding shared account card).
    const small = await page.evaluate(() => [...document.querySelectorAll('button, a[href], select, input')]
      .filter(e => {
        if (e.closest('kit-cloud-sync-card')) return false;
        const h = e.getBoundingClientRect().height;
        if (h <= 0) return false;
        const compact = e.matches('.input-sm, .select-sm, .input-xs, .btn-sm, .btn-xs, .seg button');
        return compact ? h < 35.5 : h < 43.5;
      })
      .map(e => e.getAttribute('aria-label') || e.textContent.trim()));
    assert.deepEqual(small, [], `${v} has controls under minimum touch size`);
    const cut = await page.evaluate(() => [...document.querySelectorAll('.app-tab > span')].filter(e => e.scrollWidth > e.clientWidth).map(e => e.textContent));
    assert.deepEqual(cut, [], `tab names are cut off on ${v}`);
  }
  await nav('dashboard');
  await page.waitForSelector('.seg [data-scope=year]');
  await page.click('.seg [data-scope=year]');
  await page.waitForSelector('#year');
  await page.waitForTimeout(150);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, 'year view overflows on a phone');

  await page.setViewportSize({ width: 1900, height: 900 });
  await page.waitForSelector('mm-dashboard-page');
  const mainWidth = () => page.evaluate(() => document.querySelector('main').getBoundingClientRect().width);
  assert.equal(await mainWidth(), 1360);
  await nav('tx');
  await page.waitForSelector('#tx-list');
  assert.equal(await mainWidth(), 1360);
  await nav('dashboard');
  await page.setViewportSize({ width: 360, height: 740 });
  step('every page has the same width as the top bar');
  step('no sideways scrolling at phone width');

  await nav('categories');
  const lowRow = page.getByRole('button', { name: /^Actions for/ }).nth(6);
  await lowRow.evaluate(el => window.scrollBy(0, el.getBoundingClientRect().bottom - (innerHeight - 70)));
  await lowRow.click();
  const menuBox = await page.locator('.row-menu').boundingBox();
  assert.ok(menuBox.y + menuBox.height <= 740, 'a menu opened low on a phone stays on the screen');
  await page.keyboard.press('Escape');
  step('row menus stay on the screen');

  for (const [width, height] of [[390, 844], [820, 1180], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => scrollTo(0, 0));
    await page.waitForTimeout(300);
    const bar = await page.locator('.app-header').boundingBox();
    assert.ok(bar.x === 0 && bar.y === 0 && bar.width === width && bar.height < 72, `the bar runs across the top at ${width}px`);
    assert.equal(await page.locator('[data-testid="nav-menu-btn"]').isVisible(), width < 640, `menu button at ${width}px`);
    assert.equal(await page.locator('nav.app-nav').isVisible(), width >= 640, `links at ${width}px`);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth) <= 0, `overview overflows at ${width}px`);
  }
  await page.setViewportSize({ width: 360, height: 740 });
  step('navigation is a menu button on phones and links across the top elsewhere');

  // Theme switcher check
  await nav('data');
  await page.getByLabel('Color theme').selectOption('dark');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'dark');
  await nav('dashboard');
  await page.waitForSelector('#kpi-spent');
  await page.setViewportSize({ width: 1100, height: 800 });
  await page.screenshot({ path: path.join(OUT, 'dashboard-dark.png'), fullPage: true });
  await nav('data');
  await page.getByLabel('Color theme').selectOption('light');
  await page.waitForTimeout(1500);

  // Verify logout wipes local IDB + resets theme, and re-login decrypts & restores transactions and theme
  const countMainTx = () => page.evaluate(() => new Promise((resolve, reject) => {
    const req = indexedDB.open('monthly-expense', 1);
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const c = db.transaction('tx', 'readonly').objectStore('tx').count();
      c.onsuccess = () => { db.close(); resolve(c.result); };
      c.onerror = () => reject(c.error);
    };
  }));
  // Phones keep Sign out in Settings, so use the wider top bar here.
  const before = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('[data-testid="nav-logout-btn"]').isVisible(), false, 'no Sign out in the phone bar');
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('[data-testid="nav-logout-btn"]').click();
  await page.setViewportSize(before);
  await page.locator('[data-testid="auth-gate"]').waitFor();
  assert.equal(await countMainTx(), 0, 'local transactions wiped on logout');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), null, 'theme reset on logout');
  assert.equal(cloud.getDeleteCalls(), 0, 'cloud data preserved on logout');

  await signIn(page, 'alex', 'test-pass', 'vault-secret-123');
  await page.waitForSelector('#kpi-spent');
  assert.equal(await page.evaluate(() => document.documentElement.getAttribute('data-theme')), 'light', 'theme restored from E2EE cloud');
  await nav('data');
  await page.getByLabel('Color theme').selectOption('system');
  await page.waitForTimeout(1500);
  step('DaisyUI theme switcher updates live, logout wipes locally, and re-login decrypts from cloud');

  // A simulated passkey device stands in for Face ID, which a test browser doesn't have.
  const lockContext = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
  await setupMockCloudSync(lockContext);
  const lp = await lockContext.newPage();
  lp.on('pageerror', e => errors.push(e.message));
  lp.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const cdp = await lockContext.newCDPSession(lp);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  const faceMatches = isUserVerified => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified });
  const idbPutTx = row => lp.evaluate(async r => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('monthly-expense', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('tx')) db.createObjectStore('tx', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('tx', 'readwrite');
        tx.objectStore('tx').put(r);
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, row);
  const idbGetKv = key => lp.evaluate(async k => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('monthly-expense', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction('kv', 'readonly');
        const g = tx.objectStore('kv').get(k);
        g.onsuccess = () => { db.close(); resolve(g.result); };
        g.onerror = () => reject(g.error);
      };
      req.onerror = () => reject(req.error);
    });
  }, key);
  const lpNav = v => openTab(lp, NAV_LABELS[v]);
  const seedRow = { id: 'Manual|lock', account: 'Cash', accountType: 'cash', date: '2026-10-05', desc: 'PRIVATE ROW', cents: 1234, kind: 'expense', cat: 'Food', sub: 'Groceries', needsReview: false, edited: true };
  const awayFor = minutes => lp.evaluate(m => {
    Object.defineProperty(document, 'hidden', { get: () => true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    const realNow = Date.now;
    Date.now = () => realNow() + m * 60000;
    Object.defineProperty(document, 'hidden', { get: () => false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Date.now = realNow;
  }, minutes);
  const appShowing = () => lp.locator('#main').isVisible();

  await lp.goto(URL);
  await idbPutTx(seedRow);
  await lp.reload();
  await signIn(lp, 'alex', 'test-pass', 'vault-secret-123');
  await lpNav('data');
  await lp.click('#lock-on');
  const code = await lp.locator('#recovery-code').textContent();
  assert.match(code, /^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
  await lp.getByRole('button', { name: 'Cancel' }).click();
  await lp.waitForSelector('#lock-on');
  await lp.click('#lock-on');
  const savedCode = await lp.locator('#recovery-code').textContent();
  assert.notEqual(savedCode, code);
  await lp.click('#lock-confirm');
  await lp.waitForSelector('#lock-off');
  step('the lock turns on only after the recovery code is confirmed');

  // Verify encrypted backup does not leak credentialId / lock record.
  const dlP = lp.waitForEvent('download', { timeout: 30000 });
  await lp.getByRole('button', { name: 'Save backup' }).click();
  await lp.locator('dialog h3', { hasText: 'Encrypt backup' }).waitFor();
  await lp.locator('dialog input').fill('lock test pass');
  await lp.getByRole('button', { name: 'Continue' }).click();
  await lp.locator('dialog h3', { hasText: 'Confirm passphrase' }).waitFor();
  await lp.locator('dialog input').fill('lock test pass');
  await lp.getByRole('button', { name: 'Save backup' }).last().click();
  const lockBackupDl = await dlP;
  const lockBackupPath = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'me-lock-')), 'lock.backup');
  await lockBackupDl.saveAs(lockBackupPath);
  const lockBackupJson = fs.readFileSync(lockBackupPath, 'utf8');
  assert.ok(!lockBackupJson.includes('credentialId'));
  step('a backup leaves out this device\'s lock');

  await lp.reload();
  await lp.waitForSelector('#unlock');
  assert.equal(await appShowing(), false);
  assert.equal(await lp.locator('#main').textContent(), '');
  assert.equal(await lp.locator('header').isVisible(), false);
  await faceMatches(false);
  await lp.click('#unlock');
  await lp.locator('.lock-message', { hasText: 'try again' }).waitFor();
  assert.equal(await lp.locator('#main').textContent(), '');
  await faceMatches(true);
  await lp.click('#unlock');
  await unlockVault(lp);
  await lp.waitForSelector('#main .dash, #main h1');
  await lpNav('tx');
  await lp.locator('.tx', { hasText: 'PRIVATE ROW' }).waitFor();
  step('nothing is loaded until the person is confirmed');

  await awayFor(2);
  assert.equal(await lp.locator('#lock').count(), 0);
  await awayFor(4);
  await lp.waitForSelector('#unlock');
  assert.equal(await appShowing(), false);
  await lp.click('#unlock');
  await lp.waitForSelector('#lock', { state: 'detached' });
  assert.equal(await appShowing(), true);
  await lp.locator('.tx', { hasText: 'PRIVATE ROW' }).waitFor();
  step('the app locks again after 3 minutes away and keeps its place');

  await lp.reload();
  await lp.getByRole('button', { name: 'Use recovery code' }).click();
  await lp.getByLabel('Recovery code').fill('AAAA-BBBB-CCCC-DDDD-EEEE');
  await lp.getByRole('button', { name: 'Unlock with code' }).click();
  await lp.locator('.lock-message', { hasText: 'doesn’t match' }).waitFor();
  await lp.getByLabel('Recovery code').fill(savedCode.toLowerCase().replaceAll('-', ''));
  await lp.getByRole('button', { name: 'Unlock with code' }).click();
  await lp.waitForSelector('#lock', { state: 'detached' });
  await unlockVault(lp);
  step('the recovery code gets in, typed in any case, and a wrong one doesn\'t');

  await lpNav('data');
  await lp.getByRole('button', { name: 'Erase all data on this device' }).click();
  await lp.locator('dialog').getByRole('button', { name: 'Erase' }).click();
  await lp.waitForSelector('#drop');
  assert.ok((await idbGetKv('lock')).credentialId);
  step('erasing data leaves the lock on');

  await lp.reload();
  await lp.click('#unlock');
  await lp.waitForSelector('#lock', { state: 'detached' });
  await unlockVault(lp);
  await lpNav('data');
  await faceMatches(false);
  await lp.click('#lock-off');
  await lp.locator('#toast', { hasText: 'still on' }).waitFor();
  await faceMatches(true);
  await lp.click('#lock-off');
  await lp.waitForSelector('#lock-on');
  await lp.reload();
  await unlockVault(lp);
  await lp.waitForSelector('#main h1');
  assert.equal(await lp.locator('#lock').count(), 0);
  step('turning the lock off needs the same check');
  await lockContext.close();

  // Legacy v1 IndexedDB + Pre-v3 Taxonomy + Encrypted Backup Compatibility Test
  const v1Ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  await setupMockCloudSync(v1Ctx);
  const v1Page = await v1Ctx.newPage();
  v1Page.on('pageerror', e => errors.push(e.message));
  v1Page.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  await v1Page.goto(URL);
  await v1Page.evaluate(async () => {
    await new Promise((resolve, reject) => {
      const req = indexedDB.open('monthly-expense', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('tx')) db.createObjectStore('tx', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['tx', 'kv'], 'readwrite');
        const txStore = tx.objectStore('tx');
        txStore.clear();
        txStore.put({
          id: 'v1-fam-1',
          account: 'Example Credit Card',
          accountType: 'card',
          date: '2026-09-14',
          desc: 'TARGET SUPPLIES',
          cents: 4520,
          bankCategory: 'Shopping',
          bankType: 'Sale',
          kind: 'expense',
          cat: 'Family',
          sub: 'Consumables',
          needsReview: false,
          edited: true,
        });
        txStore.put({
          id: 'v1-din-1',
          account: 'Example Credit Card',
          accountType: 'card',
          date: '2026-09-18',
          desc: 'APARTMENT CO',
          cents: 6000,
          bankCategory: 'Bills',
          bankType: 'Sale',
          kind: 'expense',
          cat: 'HousingUtilities',
          sub: 'HomeRent',
          needsReview: false,
          edited: true,
        });
        txStore.put({
          id: 'v1-inc-1',
          account: 'Example Checking',
          accountType: 'checking',
          date: '2026-09-01',
          desc: 'EMPLOYER PAYROLL',
          cents: -400000,
          bankCategory: 'Income',
          bankType: 'Credit',
          kind: 'income',
          cat: '',
          sub: 'Salary',
          needsReview: false,
          edited: false,
        });
        const kv = tx.objectStore('kv');
        kv.clear();
        kv.put(1, 'taxonomy');
        kv.put({ Family: ['Consumables'], HousingUtilities: ['HomeRent'] }, 'categories');
        kv.put({ Family: 30000, HousingUtilities: 20000 }, 'budgets');
        kv.put({
          'TARGET SUPPLIES': {
            key: 'TARGET SUPPLIES',
            votes: {},
            manual: { kind: 'expense', cat: 'Family', sub: 'Consumables', rowId: 'v1-fam-1' },
          },
        }, 'rules');
        tx.oncomplete = () => { db.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
  });

  await v1Page.reload();
  await signIn(v1Page, 'alex', 'test-pass', 'vault-secret-123');
  await v1Page.waitForSelector('#kpi-spent');
  assert.equal(await v1Page.locator('#kpi-spent b').textContent(), '$105.20');
  assert.equal(await v1Page.locator('#kpi-income b').textContent(), '$4,000.00');
  const upgraded = await v1Page.evaluate(async () => {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('monthly-expense', 1);
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['tx', 'kv'], 'readonly');
        const out = {};
        tx.objectStore('tx').getAll().onsuccess = e => { out.tx = e.target.result; };
        tx.objectStore('kv').get('taxonomy').onsuccess = e => { out.taxonomy = e.target.result; };
        tx.objectStore('kv').get('beforeTaxonomy2').onsuccess = e => { out.snapshot = e.target.result; };
        tx.objectStore('kv').get('budgets').onsuccess = e => { out.budgets = e.target.result; };
        tx.objectStore('kv').get('rules').onsuccess = e => { out.rules = e.target.result; };
        tx.oncomplete = () => { db.close(); resolve(out); };
        tx.onerror = () => reject(tx.error);
      };
    });
  });
  assert.equal(upgraded.taxonomy, 4);
  assert.ok(upgraded.snapshot && upgraded.snapshot.tx.length === 3, 'beforeTaxonomy2 rollback snapshot kept');
  const famRow = upgraded.tx.find(r => r.id === 'v1-fam-1');
  const houseRow = upgraded.tx.find(r => r.id === 'v1-din-1');
  assert.equal(famRow.cat, 'Household');
  assert.equal(famRow.sub, 'Supplies');
  assert.equal(houseRow.cat, 'Housing');
  assert.equal(houseRow.sub, 'Rent');
  assert.equal(upgraded.budgets.Household, 30000);
  assert.equal(upgraded.budgets.Housing, 20000);
  assert.equal(upgraded.rules['TARGET SUPPLIES'].manual.cat, 'Household');

  // Verify encrypted backup created cleanly restores in migrated app too.
  await openTab(v1Page, 'Settings');
  await v1Page.locator('input[type=file]').setInputFiles(backupPath);
  await v1Page.locator('dialog input').fill('correct horse');
  await v1Page.getByRole('button', { name: 'Continue' }).click();
  await v1Page.locator('dialog').getByRole('button', { name: 'Replace' }).click();
  await v1Page.waitForSelector('#kpi-spent');
  await v1Page.selectOption('#month', '2026-10');
  await v1Page.waitForFunction(() => document.querySelector('#kpi-spent b')?.textContent === '$1,218.43');
  assert.equal(await v1Page.locator('#kpi-spent b').textContent(), '$1,218.43');
  step('legacy v1 IndexedDB data, pre-v3 taxonomy, budgets, rules, and encrypted backups migrate seamlessly');
  await v1Ctx.close();

  assert.deepEqual(errors, []);
  assert.deepEqual(external, []);
  step('no console errors and no requests to any other site');

  await browser.close();
  server.close();
  console.log('All browser checks passed.');
})().catch(err => { console.error(err); process.exit(1); });
