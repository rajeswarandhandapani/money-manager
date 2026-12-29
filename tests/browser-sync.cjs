// Saves an import at the exact moment a sync brings in another device's changes. Uses made-up data and a
// pretend cloud. Usage: npm run test:browser
const { chromium } = require('playwright');
const assert = require('assert/strict');
const path = require('path');
const { start } = require('../scripts/serve-dist.cjs');

const PORT = 4192;
const URL = `http://localhost:${PORT}/`;
const SYNC_URL = 'https://sync.rajeswarandhandapani.com';
const payroll = (name, id, amount) => ({
  name,
  mimeType: 'text/csv',
  buffer: Buffer.from(`Transaction Date,Transaction Description,Amount,Category
2026-10-05,PAYROLL DEPOSIT ACH CREDIT ${id},+ $${amount},Income
`),
});

/** One pretend cloud shared by every device. A device with `paused` set is told there is nothing new. */
function createCloud() {
  const chunks = new Map();
  let seq = 1000;
  const connect = async ctx => {
    const device = { paused: false };
    await ctx.route(`${SYNC_URL}/**`, route => {
      const req = route.request();
      const url = new globalThis.URL(req.url());
      const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname.endsWith('/auth/login')) {
        return json({ token: 'mock-jwt', userId: req.postDataJSON().userId, expiresAt: Date.now() + 90 * 86400_000 });
      }
      if (url.pathname.endsWith('/chunks') && req.method() === 'GET') {
        const since = Number(url.searchParams.get('since') || '0');
        const rows = device.paused ? [] : [...chunks.values()].filter(c => c.updatedAt > since);
        rows.sort((a, b) => a.updatedAt - b.updatedAt);
        return json({ appId: 'money-manager', serverTime: ++seq, cursor: rows.at(-1)?.updatedAt ?? since, chunks: rows });
      }
      if (url.pathname.endsWith('/chunks') && req.method() === 'PUT') {
        const updatedAt = ++seq;
        const sent = req.postDataJSON().chunks;
        for (const c of sent) {
          chunks.set(c.chunkId, { ...c, encrypted: Boolean(c.encrypted), deleted: Boolean(c.deleted), updatedAt });
        }
        return json({ appId: 'money-manager', serverTime: updatedAt, saved: sent.length });
      }
      return route.fulfill({ status: 404, body: '{"error":"Not found"}' });
    });
    return device;
  };
  return { chunks, connect };
}

/** Lets a test hold back the news that one chosen use of the transaction list has finished. */
function installHold() {
  const original = IDBDatabase.prototype.transaction;
  let wanted = null;
  let letGo = null;
  window.holdNext = (mode, nth) => { wanted = { mode, left: nth }; };
  window.isHeld = () => Boolean(letGo);
  window.release = () => { const go = letGo; letGo = null; go?.(); };
  IDBDatabase.prototype.transaction = function (stores, mode = 'readonly', ...rest) {
    const t = original.call(this, stores, mode, ...rest);
    if (wanted && stores === 'tx' && mode === wanted.mode && --wanted.left === 0) {
      wanted = null;
      let handler = null;
      Object.defineProperty(t, 'oncomplete', { get: () => handler, set: fn => { handler = fn; } });
      t.addEventListener('complete', e => { letGo = () => handler?.call(t, e); });
    }
    return t;
  };
}

async function openVault(page, label) {
  const gate = page.locator('[data-testid="auth-gate"]');
  await gate.waitFor();
  if (label === 'sign in') {
    await gate.getByLabel('User ID').fill('alex');
    await gate.getByLabel('Password').fill('test-pass');
  }
  await gate.getByLabel('Passphrase').fill('vault-secret-123');
  await gate.locator('kit-cloud-sync-card button[type="submit"]').click();
  await gate.waitFor({ state: 'detached' });
}

async function chooseFile(page, csv) {
  await page.waitForSelector('#drop');
  await page.setInputFiles('#file-input', [csv]);
  await page.locator('dialog .mapper').waitFor();
  await page.getByLabel('Account name').fill('Example Checking');
  await page.getByLabel('Account type').selectOption('checking');
  await page.getByRole('button', { name: 'Use this format' }).click();
  await page.locator('dialog .mapper').waitFor({ state: 'detached' });
  await page.locator('#save-import:not([disabled])').waitFor();
}

const syncNow = page => page.evaluate(() => { window.dispatchEvent(new Event('online')); });
const income = page => page.locator('#kpi-income b').textContent({ timeout: 5000 }).catch(() => 'no Overview');
const savedIds = page => page.evaluate(() => new Promise((resolve, reject) => {
  const req = indexedDB.open('monthly-expense', 1);
  req.onerror = () => reject(req.error);
  req.onsuccess = () => {
    const all = req.result.transaction(['tx'], 'readonly').objectStore('tx').getAll();
    all.onsuccess = () => { req.result.close(); resolve(all.result.map(r => r.desc.match(/\d{4}$/)?.[0]).sort()); };
  };
}));

const CASES = [
  { name: 'an import saved while a sync is merging is kept', mode: 'readonly', nth: 1, first: 'sync' },
  { name: 'an import saved while a sync refreshes the screen stays on it', mode: 'readonly', nth: 2, first: 'sync' },
  { name: 'a sync that arrives halfway through a save does not count it twice', mode: 'readwrite', nth: 1, first: 'save' },
  { name: 'an open import notices when another device has already saved the same rows', sameFile: true },
];

async function run(browser, { mode, nth, first, sameFile }) {
  const cloud = createCloud();
  const errors = [];
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } });
    ctx.setDefaultTimeout(10000);
    const device = await cloud.connect(ctx);
    await ctx.addInitScript(installHold);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(URL);
    await openVault(page, 'sign in');
    return { ctx, device, page };
  };
  const here = await open();
  const other = await open();
  try {
    here.device.paused = true;
    await chooseFile(here.page, payroll('here.csv', 1111, 100));

    const before = cloud.chunks.size;
    await chooseFile(other.page, sameFile ? payroll('here.csv', 1111, 100) : payroll('other.csv', 2222, 20));
    await other.page.click('#save-import');
    await other.page.waitForSelector('#kpi-income');
    for (let i = 0; i < 50 && ![...cloud.chunks.keys()].some(id => /2026/.test(id)); i++) await other.page.waitForTimeout(100);
    assert.ok(cloud.chunks.size > before, 'the other device uploaded its import');

    if (sameFile) {
      here.device.paused = false;
      await syncNow(here.page);
      await here.page.locator('#save-import[disabled]').waitFor();
      assert.deepEqual(await savedIds(here.page), ['1111']);
      assert.deepEqual(errors, []);
      return;
    }

    // Stop the first action partway, start the second, then let the first one finish.
    here.device.paused = false;
    await here.page.evaluate(([m, n]) => window.holdNext(m, n), [mode, nth]);
    const save = () => here.page.click('#save-import');
    const [begin, then] = first === 'sync' ? [() => syncNow(here.page), save] : [save, () => syncNow(here.page)];
    await begin();
    await here.page.waitForFunction(() => window.isHeld());
    await then();
    await here.page.waitForTimeout(600);
    await here.page.evaluate(() => window.release());
    await here.page.waitForTimeout(1500);

    const got = { screen: await income(here.page), saved: await savedIds(here.page) };
    await here.page.reload();
    await openVault(here.page, 'unlock');
    await here.page.waitForTimeout(500);
    got.afterReload = await income(here.page);
    await syncNow(other.page);
    await other.page.waitForTimeout(1000);
    got.otherDevice = await income(other.page);
    assert.deepEqual(got, { screen: '$120.00', saved: ['1111', '2222'], afterReload: '$120.00', otherDevice: '$120.00' });
    assert.deepEqual(errors, []);
  } finally {
    await here.ctx.close();
    await other.ctx.close();
  }
}

(async () => {
  const server = await start(PORT);
  const browser = await chromium.launch()
    .catch(() => chromium.launch({ channel: 'chrome' }))
    .catch(() => chromium.launch({ channel: 'msedge' }));
  const results = await Promise.allSettled(CASES.map(c => run(browser, c)));
  await browser.close();
  server.close();
  results.forEach((r, i) => {
    console.log(`  ${r.status === 'fulfilled' ? 'ok ' : 'FAILED '} ${CASES[i].name}`);
    if (r.status === 'rejected') console.error(r.reason);
  });
  if (results.some(r => r.status === 'rejected')) process.exit(1);
  console.log('All sync timing checks passed.');
})().catch(err => { console.error(err); process.exit(1); });
