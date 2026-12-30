// Uses made-up merchants in each bank's real layout. No real transactions belong in this repo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { PROFILES, readExport, accountNameFor, parseAmount, parseDate, dateOrder, parseCsv, looksFlipped, guessMapping, normalizeRows, decodeHtmlEntities } from '../src/app/domain/parse.ts';
import { classifyAll, learn, suggest, merchantKey, applyAmount, buildSplit, evaluateSplitDraft, assembleSplitParts, merchantOf, DEFAULT_CATEGORIES as CATS } from '../src/app/domain/classify.ts';
import { periodSummary, yearMatrix, previousMonth, missingCards, monthChoices, monthSeries, categoryStack, spendingPace, topBy, typicalMonthly, budgetSummary, monthlySavings, runningLeftOverYtd, runningTotalSavedYtd } from '../src/app/domain/report.ts';
import { createExclusive } from '../src/app/domain/exclusive.ts';
import { newRecoveryCode, hashCode } from '../src/app/domain/lock-crypto.ts';
import {
  categoryUsage,
  deleteCategory,
  deleteSubcategory,
  moveSubcategory,
  renameCategory,
  renameSubcategory,
} from '../src/app/domain/categories.ts';
import {
  RULES_CHUNK_ID,
  SETTINGS_CHUNK_ID,
  buildMoneyChunks,
  emptyMoneySyncLedger,
  mergeMoneyChunks,
  txChunkId,
} from '../src/app/domain/sync-merge.ts';

test('recovery codes are readable, differ each time, and match however they are typed', async () => {
  const code = newRecoveryCode();
  assert.match(code, /^([A-HJ-NP-Z2-9]{4}-){4}[A-HJ-NP-Z2-9]{4}$/);
  assert.notEqual(newRecoveryCode(), code);
  const salt = new Uint8Array(16).fill(7);
  const hash = await hashCode(code, salt);
  assert.equal(await hashCode(` ${code.toLowerCase().replaceAll('-', ' ')} `, salt), hash);
  assert.notEqual(await hashCode(newRecoveryCode(), salt), hash);
  assert.notEqual(await hashCode(code, new Uint8Array(16).fill(8)), hash);
});

const TEST_PROFILES = [
  {
    id: 'example-checking',
    account: 'Example Checking',
    accountType: 'checking',
    headers: ['transaction date', 'transaction description', 'amount', 'category'],
    date: 'Transaction Date',
    desc: 'Transaction Description',
    amountMode: 'signed',
    amount: 'Amount',
    spendSign: -1,
    category: 'Category',
  },
  {
    id: 'example-card',
    account: 'Example Card',
    accountType: 'card',
    headers: ['transaction date', 'post date', 'description', 'category', 'type', 'amount', 'memo'],
    date: 'Transaction Date',
    desc: 'Description',
    amountMode: 'signed',
    amount: 'Amount',
    spendSign: -1,
    category: 'Category',
    type: 'Type',
    appendFilenameLast4: true,
  },
  {
    id: 'example-dual-card',
    account: 'Example Dual Card',
    accountType: 'card',
    headers: ['transaction date', 'posted date', 'card no.', 'description', 'category', 'debit', 'credit'],
    date: 'Transaction Date',
    desc: 'Description',
    amountMode: 'debitCredit',
    debit: 'Debit',
    credit: 'Credit',
    category: 'Category',
    cardColumn: 'Card No.',
  },
  {
    id: 'example-simple-card',
    account: 'Example Simple Card',
    accountType: 'card',
    headers: ['date', 'description', 'amount'],
    date: 'Date',
    desc: 'Description',
    amountMode: 'signed',
    amount: 'Amount',
    spendSign: 1,
  },
];

const CHECKING = `Transaction Date,Transaction Description,Amount,Category
2026-10-30,ACME CREDIT CRD AUTOPAY ACH DEBIT xxxxxxxxxxx0001,- $100.5,Credit Card Payments
2026-10-13,ONLINE PAYMENT TO xxxxxx1111,- $20,Transfers
2026-10-07,CORNER RENT LLC ACH WEB-RECUR 2FMPQG,- $1200.25,Services and Supplies
2026-10-05,PAYROLL DEPOSIT ACH CREDIT 9931,+ $3000,Income
`;
const CARD_A = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
10/28/2026,10/28/2026,AUTOMATIC PAYMENT - THANK,,Payment,100.50,
10/26/2026,10/28/2026,SHOE SHOP  DOWNTOWN,Shopping,Return,18.18,
10/16/2026,10/18/2026,SHOE SHOP  DOWNTOWN,Shopping,Sale,-36.36,
10/13/2026,10/14/2026,FUEL STOP 8000653202,Gas,Sale,-65.27,
10/10/2026,10/11/2026,BUS FARE,Travel,Sale,-2.75,
10/10/2026,10/11/2026,BUS FARE,Travel,Sale,-2.75,
`;
const SIMPLE_CARD = `Date,Description,Amount
"10/24/2026","FUEL STOP 8000653202 ANYTOWN PA","$42.5"
"10/10/2026","THANK YOU FOR YOUR PMT 10 10 XXXX1111      ","$-20"
`;

const load = () => [
  readExport(CHECKING, 'accountActivityExport.csv', TEST_PROFILES),
  readExport(CARD_A, 'Card1234_Activity.csv', TEST_PROFILES),
  readExport(SIMPLE_CARD, 'CreditCardActivityExport.csv', TEST_PROFILES),
];

const DUAL_CARD = `Transaction Date,Posted Date,Card No.,Description,Category,Debit,Credit
2026-10-28,2026-10-28,1234,CREDIT-CASH BACK REWARD,Payment/Credit,,10.00
2026-10-24,2026-10-26,1234,SANDWICH SHOP 13958-0,Dining,17.80,
2026-10-11,2026-10-12,1234,SAMPLE BANK AUTOPAY PYMT,Payment/Credit,,100.23
`;

test('no built-in bank profiles are hardcoded, and unknown CSVs auto-guess columns', () => {
  assert.equal(PROFILES.length, 0);
  const unrec = readExport(DUAL_CARD, '2026-11-08_transaction_download.csv');
  assert.equal(unrec.recognized, false);
  assert.equal(unrec.map.cardColumn, 'Card No.');
  assert.equal(unrec.map.amountMode, 'debitCredit');
  assert.equal(unrec.map.debit, 'Debit');
  assert.equal(unrec.map.credit, 'Credit');
  assert.equal(unrec.map.accountType, 'card');
  assert.equal(unrec.map.appendFilenameLast4, false);

  const signedCard = readExport(CARD_A, 'Card1234_Activity.csv');
  assert.equal(signedCard.recognized, false);
  assert.equal(signedCard.map.type, 'Type');
  assert.equal(signedCard.map.amountMode, 'signed');
});

test('accountNameFor optionally appends 4-digit card number while ignoring YYYY-MM dates', () => {
  assert.equal(accountNameFor({ account: 'Example Card', appendFilenameLast4: false }, 'Card1234_Activity.csv'), 'Example Card');
  assert.equal(accountNameFor({ account: 'Example Card', appendFilenameLast4: true }, 'Card1234_Activity.csv'), 'Example Card 1234');
  assert.equal(accountNameFor({ account: 'Example Card', appendFilenameLast4: true }, '2026-10_statement_5678.csv'), 'Example Card 5678');
  assert.equal(accountNameFor({ account: 'Example Card 1234', appendFilenameLast4: true }, 'Card1234_Activity.csv'), 'Example Card 1234');
});

test('dual-card profile: debit and credit columns, with the card number in the account name', () => {
  const f = readExport(DUAL_CARD, '2026-11-08_transaction_download.csv', TEST_PROFILES);
  assert.equal(f.map.id, 'example-dual-card');
  assert.deepEqual(f.rows.map(r => r.cents), [-1000, 1780, -10023]);
  assert.equal(f.rows[0].account, 'Example Dual Card 1234');
  assert.equal(f.problems.length, 0);
});

test('dual-card profile: the payment is left out, even with no checking file to pair it with', () => {
  const rows = classifyAll(readExport(DUAL_CARD, 'x.csv', TEST_PROFILES).rows, {}, CATS);
  assert.equal(rows.find(r => r.desc.includes('AUTOPAY')).kind, 'transfer');
});

test('dual-card profile: both sides of a card payment are matched', () => {
  const checking = `Transaction Date,Transaction Description,Amount,Category
2026-10-13,SAMPLE BANK CRCARDPMT ACH WEB CA0D8F,- $100.23,Credit Card Payments
`;
  const rows = classifyAll(
    [
      ...readExport(DUAL_CARD, 'x.csv', TEST_PROFILES).rows,
      ...readExport(checking, 'y.csv', TEST_PROFILES).rows,
    ],
    {},
    CATS,
  );
  const payments = rows.filter(r => r.kind === 'transfer');
  assert.equal(payments.length, 2);
  assert.equal(missingCards(rows, '2026-10').length, 0);
});

test('cash back is income for you to confirm, not a payment or spending', () => {
  const [cash, food] = classifyAll(readExport(DUAL_CARD, 'x.csv', TEST_PROFILES).rows, {}, CATS);
  assert.equal(cash.kind, 'income');
  assert.equal(cash.sub, 'Cash back');
  assert.equal(cash.needsReview, true);
  assert.equal(food.sub, 'Restaurants');
  assert.equal(food.needsReview, true);
});

test('every icon exists at its declared size and is saved for offline use', () => {
  const root = new URL('../', import.meta.url);
  const pngSize = file => { const b = readFileSync(new URL(file, root)); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
  const manifest = JSON.parse(readFileSync(new URL('public/manifest.webmanifest', root), 'utf8'));
  for (const icon of manifest.icons) {
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(`public/${icon.src}`), [w, h], icon.src);
  }
  for (const size of ['192x192', '512x512']) {
    for (const purpose of ['any', 'maskable']) {
      assert.ok(manifest.icons.some(i => i.sizes === size && i.purpose === purpose), `${size} ${purpose}`);
    }
  }
  assert.deepEqual(pngSize('public/icons/apple-touch-icon.png'), [180, 180]);
  const ngsw = readFileSync(new URL('ngsw-config.json', root), 'utf8');
  assert.ok(ngsw.includes('/icons/*.png'));
  assert.ok(readdirSync(new URL('public/icons/', root)).length >= 6);
});

test('amounts in every style the banks use', () => {
  assert.equal(parseAmount('- $1413.82'), -141382);
  assert.equal(parseAmount('+ $5'), 500);
  assert.equal(parseAmount('$-151.16'), -15116);
  assert.equal(parseAmount('$42.5'), 4250);
  assert.equal(parseAmount('(45.00)'), -4500);
  assert.equal(parseAmount('1,234.56'), 123456);
  assert.equal(parseAmount('-12.65'), -1265);
  assert.equal(parseAmount(''), null);
  assert.equal(parseAmount('n/a'), null);
});

test('dates in every style', () => {
  assert.equal(parseDate('2026-10-30'), '2026-10-30');
  assert.equal(parseDate('10/03/2026'), '2026-10-03');
  assert.equal(parseDate('1/5/26'), '2026-01-05');
  assert.equal(parseDate('Oct 3, 2026'), '2026-10-03');
  assert.equal(parseDate('46023'), '2026-01-01');
  assert.equal(parseDate('13/45/2026'), null);
  assert.equal(parseDate('02/30/2026'), null);
  assert.equal(dateOrder(['01/02/2026', '25/02/2026']), 'dmy');
  assert.equal(parseDate('03/02/2026', 'dmy'), '2026-02-03');
  assert.equal(dateOrder(['01/02/2026', '02/25/2026']), 'mdy');
});

test('quoted commas and BOM', () => {
  assert.deepEqual(parseCsv('﻿a,b\n"x, y","say ""hi"""\n'), [['a', 'b'], ['x, y', 'say "hi"']]);
});

test('each export is recognized and spend comes out positive', () => {
  const [checking, cardA, simpleCard] = load();
  assert.equal(checking.map.id, 'example-checking');
  assert.equal(cardA.map.id, 'example-card');
  assert.equal(cardA.map.account, 'Example Card');
  assert.equal(cardA.rows[0].account, 'Example Card 1234');
  assert.equal(simpleCard.map.id, 'example-simple-card');
  assert.equal(checking.rows[2].cents, 120025);
  assert.equal(checking.rows[3].cents, -300000);
  assert.equal(cardA.rows[2].cents, 3636);
  assert.equal(cardA.rows[1].cents, -1818);
  assert.equal(simpleCard.rows[0].cents, 4250);
});

test('identical same-day rows both stay, and a re-import gives the same ids', () => {
  const a = readExport(CARD_A, 'Card1234.csv', TEST_PROFILES).rows;
  const b = readExport(CARD_A, 'Card1234.csv', TEST_PROFILES).rows;
  const fares = a.filter(r => r.desc === 'BUS FARE');
  assert.equal(fares.length, 2);
  assert.notEqual(fares[0].id, fares[1].id);
  assert.deepEqual(a.map(r => r.id), b.map(r => r.id));
});

test('summary lines above the header are skipped', () => {
  const r = readExport(`Account summary,,,\nBalance,,,\n${CHECKING}`, 'x.csv', TEST_PROFILES);
  assert.equal(r.map.id, 'example-checking');
  assert.equal(r.rows.length, 4);
});

test('card payments never count as spending, on either side', () => {
  const rows = classifyAll(load().flatMap(f => f.rows), {}, CATS);
  const transfers = rows.filter(r => r.kind === 'transfer').map(r => r.desc);
  assert.equal(transfers.length, 4);
  assert.ok(transfers.some(d => d.startsWith('ONLINE PAYMENT TO')), 'matched by pairing');
  assert.ok(transfers.some(d => d.startsWith('THANK YOU')));
});

test('without its matching card file, an unknown transfer waits for review', () => {
  const rows = classifyAll(readExport(CHECKING, 'x.csv', TEST_PROFILES).rows, {}, CATS);
  const r = rows.find(x => x.desc.startsWith('ONLINE PAYMENT TO'));
  assert.equal(r.kind, 'expense');
  assert.equal(r.needsReview, true);
});

test('checking deposit is income, card return reduces spending', () => {
  const rows = classifyAll(load().flatMap(f => f.rows), {}, CATS);
  assert.equal(rows.find(r => r.desc.startsWith('PAYROLL')).kind, 'income');
  const ret = rows.find(r => r.bankType === 'Return');
  assert.equal(ret.kind, 'expense');
  assert.equal(ret.cents, -1818);
});

test('merchant names ignore store numbers and reference codes', () => {
  assert.equal(merchantKey('COSTCO WHSE #0649'), 'COSTCO WHSE');
  assert.equal(merchantKey('COSTCO GAS #0649'), 'COSTCO GAS');
  assert.equal(merchantKey('AMAZON MKTPL*H25XO65P3'), 'AMAZON MKTPL');
  assert.equal(merchantKey("RITA'S # 247"), 'RITAS');
  assert.equal(merchantKey('SAMPLE INSURER PAYMENT ACH DEBIT AOVxxxxxxx0000'), 'SAMPLE INSURER PAYMENT');
});

test('learning: history suggests, and a manual change beats history', () => {
  const rules = {};
  learn(rules, { desc: 'COSTCO WHSE #0332', kind: 'expense', cat: 'Food', sub: 'Groceries' });
  learn(rules, { desc: 'COSTCO GAS #0332', kind: 'expense', cat: 'Automobile', sub: 'Fuel' });
  assert.equal(suggest(rules, 'COSTCO WHSE #0649').sub, 'Groceries');
  assert.equal(suggest(rules, 'COSTCO GAS #0649 PITTSBURGH PA').sub, 'Fuel');
  assert.equal(suggest(rules, 'COSTCO GAS #0649 PITTSBURGH PA').sure, true);

  learn(rules, { desc: 'COSTCO WHSE #1', kind: 'expense', cat: 'Family', sub: 'Consumables' }, { manual: true });
  assert.equal(suggest(rules, 'COSTCO WHSE #0649').cat, 'Family');
});

test('a merchant split across categories is flagged rather than guessed silently', () => {
  const rules = {};
  learn(rules, { desc: 'BIG STORE', kind: 'expense', cat: 'Food', sub: 'A' });
  learn(rules, { desc: 'BIG STORE', kind: 'expense', cat: 'Family', sub: 'B' });
  assert.equal(suggest(rules, 'BIG STORE').sure, false);
});

test('marking a merchant as a transfer sticks', () => {
  const rules = {};
  learn(rules, { desc: 'ZELLE TO A FRIEND', kind: 'transfer' }, { manual: true });
  const [r] = classifyAll([{ desc: 'ZELLE TO A FRIEND', cents: 500, accountType: 'checking' }], rules, CATS);
  assert.equal(r.kind, 'transfer');
  assert.equal(r.needsReview, false);
});

test('unknown format: first guess covers debit and credit columns', () => {
  const headers = ['Status', 'Date', 'Description', 'Debit', 'Credit'];
  const map = { ...guessMapping(headers), account: 'Other Card' };
  assert.equal(map.amountMode, 'debitCredit');
  const { rows } = normalizeRows([['Cleared', '10/02/2026', 'SHOP', '12.50', ''], ['Cleared', '10/03/2026', 'REFUND', '', '-5.00']], headers, map);
  assert.deepEqual(rows.map(r => r.cents), [1250, -500]);
});

test('a backwards card file is detected', () => {
  assert.equal(looksFlipped([{ cents: -1 }, { cents: -2 }, { cents: 3 }], 'card'), true);
  assert.equal(looksFlipped([{ cents: 1 }, { cents: 2 }, { cents: -3 }], 'card'), false);
});

test('a merchant given different categories on different rows stays flagged', () => {
  const rules = {};
  learn(rules, { id: 'a', desc: 'AMAZON MKTPL*1', kind: 'expense', cat: 'Family', sub: 'Consumables' }, { manual: true });
  assert.equal(suggest(rules, 'AMAZON MKTPL*2').sure, true);
  learn(rules, { id: 'b', desc: 'AMAZON MKTPL*3', kind: 'expense', cat: 'Children', sub: 'Toys' }, { manual: true });
  assert.equal(suggest(rules, 'AMAZON MKTPL*4').sure, false);
});

test('picking a category then a subcategory on one row is not a conflict', () => {
  const rules = {};
  learn(rules, { id: 'a', desc: 'SHOP', kind: 'expense', cat: 'Family', sub: '' }, { manual: true });
  learn(rules, { id: 'a', desc: 'SHOP', kind: 'expense', cat: 'Family', sub: 'Storage' }, { manual: true });
  assert.equal(suggest(rules, 'SHOP').sure, true);
});

test('payments to people are always flagged unless you pinned that person', () => {
  const rules = {};
  learn(rules, { desc: 'ZELLE TO PERSON A', kind: 'expense', cat: 'Entertainment', sub: 'Movies' });
  assert.equal(suggest(rules, 'ZELLE TO PERSON A').sure, false);
  assert.equal(suggest(rules, 'ZELLE TO PERSON B'), null);
  learn(rules, { id: 'x', desc: 'ZELLE TO PERSON A', kind: 'expense', cat: 'Gifts', sub: 'GeneralGifting' }, { manual: true });
  assert.equal(suggest(rules, 'ZELLE TO PERSON A').sure, true);
});

test('a reworded description still teaches the bank merchant name', () => {
  const rules = {};
  learn(rules, { id: 'a', desc: 'School shoes', origDesc: 'SHOE SHOP #12', kind: 'expense', cat: 'Children', sub: 'KidsShoes' }, { manual: true });
  assert.equal(suggest(rules, 'SHOE SHOP #99').sub, 'KidsShoes');
  assert.equal(rules['SCHOOL SHOES'], undefined);
});

const CHART_ROWS = [
  { date: '2026-09-30', kind: 'expense', cents: 900, cat: 'Rent', sub: 'Home', desc: 'LANDLORD' },
  { date: '2026-10-01', kind: 'expense', cents: 1000, cat: 'Rent', sub: 'Home', desc: 'LANDLORD' },
  { date: '2026-10-03', kind: 'expense', cents: 300, cat: 'Food', sub: 'Grocery', desc: 'MARKET' },
  { date: '2026-10-03', kind: 'expense', cents: -100, cat: 'Food', sub: 'Grocery', desc: 'MARKET' },
  { date: '2026-10-05', kind: 'expense', cents: 50, cat: 'Toys', sub: 'Lego', desc: 'SHOP' },
  { date: '2026-10-06', kind: 'income', cents: -5000, cat: 'Income', sub: 'Salary', desc: 'PAY' },
  { date: '2026-10-07', kind: 'transfer', cents: 9999, cat: '', sub: '', desc: 'CARD' },
];

test('chart series: income and expense by month, transfers left out', () => {
  assert.deepEqual(monthSeries(CHART_ROWS, ['2026-09', '2026-10']), { income: [0, 5000], expense: [900, 1250] });
});

test('chart series: categories outside the biggest fold into Other, order is stable', () => {
  const s = categoryStack(CHART_ROWS, ['2026-09', '2026-10'], 2);
  assert.deepEqual(s.names, ['Rent', 'Food']);
  assert.deepEqual(s.values, [[900, 1000], [0, 200]]);
  assert.deepEqual(s.other, [0, 50]);
  assert.deepEqual(categoryStack(CHART_ROWS, ['2026-09'], 2).names, ['Rent', 'Food']);
});

test('spending pace runs the whole month, and stops at today for the current one', () => {
  const full = spendingPace(CHART_ROWS, '2026-10', '2026-11-08');
  assert.equal(full.length, 31);
  assert.deepEqual(full.slice(0, 5), [1000, 1000, 1200, 1200, 1250]);
  assert.equal(full[30], 1250);
  // The $50 dated after "today" lands on the last day shown, so the line still ends at the month's total.
  assert.deepEqual(spendingPace(CHART_ROWS, '2026-10', '2026-10-04'), [1000, 1000, 1200, 1250]);
  assert.equal(spendingPace([], '2026-02', '2026-11-08').length, 28);
});

test('top lists rank spending and skip anything netted to zero or below', () => {
  const rows = [...CHART_ROWS, { date: '2026-10-08', kind: 'expense', cents: -50, cat: 'Toys', sub: 'Lego', desc: 'SHOP' }];
  assert.deepEqual(topBy(rows, '2026-10', r => r.desc), [{ name: 'LANDLORD', cents: 1000 }, { name: 'MARKET', cents: 200 }]);
  assert.equal(topBy(rows, '2026-10', r => r.desc, 1).length, 1);
});

test('typical amount is the middle month, so one big bill does not skew it', () => {
  const rows = ['01', '02', '03'].map((m, i) => ({ date: `2026-${m}-05`, kind: 'expense', cents: [10000, 12000, 90000][i], cat: 'Auto' }));
  rows.push({ date: '2026-01-06', kind: 'income', cents: -50000, cat: 'Income' }, { date: '2026-02-06', kind: 'income', cents: -70000, cat: 'Income' });
  const t = typicalMonthly(rows);
  assert.equal(t.categories.Auto, 12000);
  assert.equal(t.income, 50000);
});

test('budget totals: only budgeted categories count, and unspent budgets are included', () => {
  const cats = [{ name: 'Food', cents: 12000 }, { name: 'Fun', cents: 9000 }, { name: 'Other', cents: 5000 }];
  assert.deepEqual(budgetSummary(cats, { Food: 10000, Fun: 20000, Travel: 3000 }), { budgeted: 33000, spent: 21000, left: 12000, overCount: 1 });
  assert.deepEqual(budgetSummary(cats, { Food: 10000 }, 3), { budgeted: 30000, spent: 12000, left: 18000, overCount: 0 });
  assert.equal(budgetSummary(cats, {}).budgeted, 0);
});

test('savings are not spending, and are subtracted from leftOver', () => {
  const rows = [
    { date: '2026-10-02', kind: 'expense', cents: 1000, cat: 'Food', sub: 'A', account: 'X', desc: 'SHOP' },
    { date: '2026-10-03', kind: 'savings', cents: 300, cat: 'Savings', sub: 'India Remittance', account: 'X', desc: 'SEND' },
    { date: '2026-10-05', kind: 'income', cents: -5000, cat: 'Income', sub: 'Salary', account: 'X', desc: 'PAY' },
  ];
  const s = periodSummary(rows, '2026-10');
  assert.equal(s.spent, 1000);
  assert.equal(s.setAside, 300);
  assert.equal(s.leftOver, 3700);
  assert.equal(s.totalSaved, 4000);
  assert.deepEqual(s.categories.map(c => c.name), ['Food']);
  assert.deepEqual(monthSeries(rows, ['2026-10']).expense, [1000]);
  assert.equal(yearMatrix(rows, '2026', { Food: [], Savings: [] }).spent, 1000);

  const shortfall = periodSummary([
    { date: '2026-11-02', kind: 'expense', cents: 710892, cat: 'Food', sub: 'A', account: 'X', desc: 'SHOP' },
    { date: '2026-11-03', kind: 'savings', cents: 139999, cat: 'Savings', sub: 'India Remittance', account: 'X', desc: 'SEND' },
    { date: '2026-11-05', kind: 'income', cents: -823658, cat: 'Income', sub: 'Salary', account: 'X', desc: 'PAY' },
  ], '2026-11');
  assert.equal(shortfall.earned, 823658);
  assert.equal(shortfall.spent, 710892);
  assert.equal(shortfall.setAside, 139999);
  assert.equal(shortfall.leftOver, -27233);
  assert.equal(shortfall.totalSaved, 112766);
});

test('an edited amount remembers the original, and typing it back clears that', () => {
  const row = { id: 'bank|1', cents: 2000 };
  applyAmount(row, 2500);
  assert.deepEqual(row, { id: 'bank|1', cents: 2500, origCents: 2000 });
  applyAmount(row, 3000);
  assert.equal(row.origCents, 2000);
  applyAmount(row, 2000);
  assert.deepEqual(row, { id: 'bank|1', cents: 2000 });
  const manual = { id: 'Manual|x', cents: 100 };
  applyAmount(manual, 200);
  assert.equal(manual.origCents, undefined);
});

test('split parts keep the original row and still group under the merchant', () => {
  const parent = { id: 'bank|1', desc: 'SAMPLE LANDLORD WEB PMTS', cents: 10000, kind: 'expense', cat: 'Housing', sub: 'Rent', account: 'Example Checking', date: '2026-08-02' };
  const parts = buildSplit(parent, [
    { desc: 'SAMPLE LANDLORD WEB PMTS', cents: 9000, cat: 'Housing', sub: 'Rent' },
    { desc: 'Water bill', cents: 1000, cat: 'Housing', sub: 'Water' },
  ]);
  assert.deepEqual(parts.map(p => p.id), ['bank|1|split|1', 'bank|1|split|2']);
  assert.deepEqual(parts.map(p => p.cents), [9000, 1000]);
  assert.equal(parts[1].account, 'Example Checking');
  assert.equal(parts[1].date, '2026-08-02');
  assert.equal(parts[0].origDesc, undefined);
  assert.equal(parts[1].origDesc, 'SAMPLE LANDLORD WEB PMTS');
  assert.equal(merchantOf(parts[1]), 'SAMPLE LANDLORD');
  assert.equal(parts[1].splitOf, 'bank|1');
  assert.equal(parts[1].splitParent.cents, 10000);
  assert.equal(parts[1].splitParent.splitParent, undefined);
  const again = buildSplit(parts[0].splitParent, [{ desc: 'A', cents: 10000, cat: 'X', sub: 'Y' }]);
  assert.equal(again[0].splitParent.cents, 10000);
});

test('split draft keeps base at top and adjusts base amount as split items are added', () => {
  const base = { desc: 'WAL-MART', cat: 'Food', sub: 'Groceries' };
  const initial = evaluateSplitDraft(10000, base, [{ desc: 'WAL-MART', cents: null, cat: '', sub: '' }]);
  assert.equal(initial.baseCents, 10000);
  assert.equal(initial.splitsCents, 0);
  assert.equal(initial.valid, false);

  const oneItem = evaluateSplitDraft(10000, base, [
    { desc: 'Toys', cents: 2500, cat: 'Children', sub: 'Toys' },
  ]);
  assert.equal(oneItem.baseCents, 7500);
  assert.equal(oneItem.splitsCents, 2500);
  assert.equal(oneItem.valid, true);

  const twoItems = evaluateSplitDraft(10000, base, [
    { desc: 'Toys', cents: 2500, cat: 'Children', sub: 'Toys' },
    { desc: 'Supplies', cents: 1500, cat: 'Household', sub: 'Supplies' },
  ]);
  assert.equal(twoItems.baseCents, 6000);
  assert.equal(twoItems.splitsCents, 4000);
  assert.equal(twoItems.valid, true);

  const zeroBase = evaluateSplitDraft(10000, base, [
    { desc: 'All', cents: 10000, cat: 'Household', sub: 'Supplies' },
  ]);
  assert.equal(zeroBase.baseCents, 0);
  assert.equal(zeroBase.valid, false);

  const overTotal = evaluateSplitDraft(10000, base, [
    { desc: 'Too much', cents: 11000, cat: 'Household', sub: 'Supplies' },
  ]);
  assert.equal(overTotal.baseCents, -1000);
  assert.equal(overTotal.valid, false);

  const assembled = assembleSplitParts(10000, base, [
    { desc: 'Toys', cents: 2500, cat: 'Children', sub: 'Toys' },
    { desc: 'Supplies', cents: 1500, cat: 'Household', sub: 'Supplies' },
  ]);
  assert.deepEqual(
    assembled.map(p => [p.desc, p.cents, p.cat, p.sub]),
    [
      ['WAL-MART', 6000, 'Food', 'Groceries'],
      ['Toys', 2500, 'Children', 'Toys'],
      ['Supplies', 1500, 'Household', 'Supplies'],
    ],
  );

  // Refund / negative parent keeps negative sign across base and split items
  const refundParts = assembleSplitParts(-10000, base, [
    { desc: 'Toys refund', cents: 2500, cat: 'Children', sub: 'Toys' },
  ]);
  assert.deepEqual(refundParts.map(p => p.cents), [-7500, -2500]);
});

test('savings add up by month and by subcategory', () => {
  const rows = [
    { date: '2026-01-06', kind: 'savings', cents: 100, sub: 'India Remittance', desc: 'A' },
    { date: '2026-03-06', kind: 'savings', cents: 250, sub: 'India Remittance', desc: 'B' },
    { date: '2026-03-07', kind: 'savings', cents: 50, sub: 'Emergency', desc: 'C' },
    { date: '2026-03-08', kind: 'expense', cents: 999, sub: 'Food', desc: 'D' },
  ];
  assert.deepEqual(monthlySavings(rows, ['2026-01', '2026-02', '2026-03']), [100, 0, 300]);
  assert.deepEqual(topBy(rows, '2026', r => r.sub, 8, 'savings'), [{ name: 'India Remittance', cents: 350 }, { name: 'Emergency', cents: 50 }]);
  assert.deepEqual(topBy(rows, '2026-03', r => r.sub), [{ name: 'Food', cents: 999 }]);
});

test('savings need a subcategory, and a merchant moved to savings stays there', () => {
  const pending = { kind: 'savings', cat: 'Savings', sub: '' };
  const done = { kind: 'savings', cat: 'Savings', sub: 'India Remittance' };
  const rules = {};
  learn(rules, { desc: 'RIAMONEYTRANSFER CUST TRANS ACH WEB US1', kind: 'expense', cat: 'Remittances', sub: 'RiaTransfer' });
  learn(rules, { id: 'a', desc: 'RIAMONEYTRANSFER CUST TRANS ACH WEB US1', ...done }, { manual: true });
  const [r] = classifyAll([{ desc: 'RIAMONEYTRANSFER CUST TRANS ACH WEB US9', cents: 99999, accountType: 'checking' }], rules, CATS);
  assert.equal(r.kind, 'savings');
  assert.equal(r.sub, 'India Remittance');
  assert.equal(r.needsReview, false);
  assert.equal(classifyAll([{ desc: 'X', cents: 1, accountType: 'card' }], { X: { key: 'X', votes: {}, manual: pending } }, CATS)[0].needsReview, true);
});

test('month choices include months with no data', () => {
  const months = monthChoices([{ date: '2026-03-05' }], '2026-11-08');
  assert.equal(months[0], '2026-11');
  assert.equal(months[months.length - 1], '2026-01');
  assert.equal(months.length, 11);
  assert.deepEqual(monthChoices([], '2026-02-01'), ['2026-02', '2026-01']);
  assert.equal(monthChoices([{ date: '2025-11-05' }], '2026-02-01').pop(), '2025-01');
});

test('warns when a card you paid has no export that month', () => {
  const rows = [
    { date: '2026-10-13', kind: 'transfer', cents: 100, desc: 'DISCOVER AUTOPAY PAYMENT', account: 'Example Checking' },
    { date: '2026-10-30', kind: 'transfer', cents: 100, desc: 'AMEX EPAYMENT', account: 'Example Checking' },
    { date: '2026-10-28', kind: 'expense', cents: 100, desc: 'SHOP', account: 'American Express 1234' },
  ];
  assert.deepEqual(missingCards(rows, '2026-10'), ['Discover']);
});

test('report totals exclude transfers and keep years apart', () => {
  const rows = [
    { date: '2026-10-02', kind: 'expense', cents: 1000, cat: 'Food', sub: 'A', account: 'X' },
    { date: '2026-10-03', kind: 'expense', cents: -250, cat: 'Food', sub: 'A', account: 'X' },
    { date: '2026-10-04', kind: 'transfer', cents: 9999, cat: '', sub: '', account: 'X' },
    { date: '2026-10-05', kind: 'income', cents: -5000, cat: 'Income', sub: 'Salary', account: 'X' },
    { date: '2027-10-05', kind: 'expense', cents: 700, cat: 'Food', sub: 'A', account: 'X' },
  ];
  const s = periodSummary(rows, '2026-10');
  assert.equal(s.spent, 750);
  assert.equal(s.earned, 5000);
  assert.equal(s.leftOver, 4250);
  assert.equal(periodSummary(rows, '2026').spent, 750);
  assert.equal(periodSummary(rows, '2027').spent, 700);
  const y = yearMatrix(rows, '2026', { Food: [] });
  assert.equal(y.table[0].months[9], 750);
  assert.equal(y.spent, 750);
  assert.equal(previousMonth('2026-01'), '2025-12');
});

test('category upgrade moves rows, learned merchants and budgets to the new names', async () => {
  const { migrateData } = await import('../src/app/domain/migrate.ts');
  const row = (id, desc, cat, sub, extra = {}) => ({ id, desc, kind: 'expense', cat, sub, cents: 100, ...extra });
  const out = migrateData({
    tx: [
      row('a', 'SAMPLE BURGER', 'Dining', 'DiningOut'),
      row('b', 'WENDYS 1', 'Dining', 'DiningOut'),
      row('c', 'DENTAQUEST', 'Insurance', 'Health/DentalInsurance'),
      row('d', 'SAMPLE HEALTH PLAN', 'Insurance', 'Health/DentalInsurance'),
      row('e', 'SAMPLE TIRES', 'Automobile', 'Service/Maintenance'),
      row('f', 'SUNOCO', 'Automobile', 'Fuel'),
      row('g', 'MY OWN', 'Hobbies', 'Knitting'),
      row('h', 'split part', 'Family', 'Consumables', { splitParent: row('p', 'WHOLE', 'Family', 'Storage') }),
      { id: 'i', desc: 'ACME PAYROLL ACH CREDIT', kind: 'income', cat: 'Income', sub: 'Other', cents: -100 },
      { id: 'j', desc: 'REFUND CHECK', kind: 'income', cat: 'Income', sub: 'Other', cents: -100 },
    ],
    rules: { SUNOCO: { key: 'SUNOCO', votes: { 'Automobile\u0000Fuel': 3 }, manual: null } },
    categories: { Family: ['Consumables'], Hobbies: ['Knitting'] },
    budgets: { Family: 100, HomeOfficeTech: 50, Food: 300 },
  });
  const pair = id => { const r = out.tx.find(x => x.id === id); return `${r.cat}/${r.sub}`; };
  assert.equal(pair('a'), 'Dining/Restaurants');
  assert.equal(pair('b'), 'Dining/Fast Food');
  assert.equal(pair('c'), 'Health/Dental Insurance');
  assert.equal(pair('d'), 'Health/Health Insurance');
  assert.equal(pair('e'), 'Car/Service & Repairs');
  assert.equal(pair('f'), 'Transport/Fuel');
  assert.equal(pair('g'), 'Hobbies/Knitting');
  assert.equal(out.tx.find(x => x.id === 'h').splitParent.cat, 'Household');
  assert.equal(pair('i'), 'Income/Salary');
  assert.equal(pair('j'), 'Income/Other');
  assert.deepEqual(out.rules.SUNOCO.votes, { 'Transport\u0000Fuel': 3 });
  assert.equal(out.rules['WAL MART'].manual.sub, 'Mixed Store Run');
  assert.equal(out.rules['WAL MART'].mixed, true);
  assert.deepEqual(out.categories.Hobbies, ['Knitting']);
  assert.equal(out.categories.Family, undefined);
  assert.deepEqual(out.budgets, { Household: 150, Food: 300 });
});

test('category upgrade leaves already-moved data alone when run twice', async () => {
  const { migrateData } = await import('../src/app/domain/migrate.ts');
  const first = migrateData({ tx: [{ id: 'a', desc: 'X', kind: 'expense', cat: 'Family', sub: 'Consumables', cents: 1 }], rules: {}, categories: CATS, budgets: {} });
  const second = migrateData(first);
  assert.deepEqual(second.tx, first.tx);
  assert.deepEqual(second.categories, first.categories);
});

test('every category has a name the new list knows, and there is one Savings home', () => {
  assert.equal(Object.keys(CATS).length, 17);
  assert.equal(Object.values(CATS).flat().length, 69);
  assert.deepEqual(CATS['Clothing & Accessories'], [
    'Adult Clothing & Shoes',
    'Kids Clothing & Shoes',
    'Jewelry & Watches',
    'Bags & Accessories',
  ]);
  assert.deepEqual(CATS.Savings, ['India Remittance']);
});

test('v4 upgrade renames Clothing to Clothing & Accessories across rows, rules, categories, and budgets', async () => {
  const { migrateClothingCategory } = await import('../src/app/domain/migrate.ts');
  const row = (id, desc, cat, sub, extra = {}) => ({ id, desc, kind: 'expense', cat, sub, cents: 100, ...extra });
  const out = migrateClothingCategory({
    tx: [
      row('a', 'GAP', 'Clothing', 'Adult Clothing & Shoes'),
      row('b', 'CARTERS', 'Clothing', 'Kids Clothing & Shoes'),
      row('c', 'MARKET', 'Food', 'Groceries'),
      row('d', 'SPLIT PART', 'Household', 'Supplies', {
        splitParent: row('p', 'DEPT STORE', 'Clothing', 'Adult Clothing & Shoes'),
      }),
    ],
    rules: {
      GAP: { key: 'GAP', votes: { 'Clothing\u0000Adult Clothing & Shoes': 2 }, manual: { kind: 'expense', cat: 'Clothing', sub: 'Adult Clothing & Shoes', rowId: 'a' } },
      MARKET: { key: 'MARKET', votes: { 'Food\u0000Groceries': 5 }, manual: null },
    },
    categories: {
      Household: ['Supplies'],
      Clothing: ['Adult Clothing & Shoes', 'Kids Clothing & Shoes', 'Sarees'],
      'Personal Care': ['Haircuts'],
    },
    budgets: { Clothing: 20000, Food: 50000 },
  });

  assert.equal(out.changedTx.length, 3);
  assert.deepEqual(out.changedTx.map(r => r.id), ['a', 'b', 'd']);
  assert.equal(out.tx.find(r => r.id === 'a').cat, 'Clothing & Accessories');
  assert.equal(out.tx.find(r => r.id === 'b').cat, 'Clothing & Accessories');
  assert.equal(out.tx.find(r => r.id === 'c').cat, 'Food');
  assert.equal(out.tx.find(r => r.id === 'd').splitParent.cat, 'Clothing & Accessories');

  assert.equal(out.rulesChanged, true);
  assert.deepEqual(out.rules.GAP.votes, { 'Clothing & Accessories\u0000Adult Clothing & Shoes': 2 });
  assert.equal(out.rules.GAP.manual.cat, 'Clothing & Accessories');
  assert.deepEqual(out.rules.MARKET.votes, { 'Food\u0000Groceries': 5 });

  assert.equal(out.categoriesChanged, true);
  assert.deepEqual(Object.keys(out.categories), ['Household', 'Clothing & Accessories', 'Personal Care']);
  assert.deepEqual(out.categories['Clothing & Accessories'], [
    'Adult Clothing & Shoes',
    'Kids Clothing & Shoes',
    'Sarees',
    'Jewelry & Watches',
    'Bags & Accessories',
  ]);

  assert.equal(out.budgetsChanged, true);
  assert.deepEqual(out.budgets, { 'Clothing & Accessories': 20000, Food: 50000 });

  const again = migrateClothingCategory(out);
  assert.equal(again.changedTx.length, 0);
  assert.equal(again.rulesChanged, false);
  assert.equal(again.categoriesChanged, false);
  assert.equal(again.budgetsChanged, false);
});

test('a choice on one Walmart purchase does not change the other Walmart purchases', async () => {
  const { pinMixedStores } = await import('../src/app/domain/migrate.ts');
  const rules = pinMixedStores({});
  learn(rules, { id: 'a', desc: 'WAL-MART #5040', kind: 'expense', cat: 'Children', sub: 'Toys' }, { manual: true });
  const next = suggest(rules, 'WAL-MART #5088');
  assert.equal(next.sub, 'Mixed Store Run');
  assert.equal(next.sure, false);
});

test('income split treats each month of income as 100%', async () => {
  const { incomeSplit } = await import('../src/app/domain/report.ts');
  const row = (date, kind, cents) => ({ date, kind, cents });
  const [normal, over, none] = incomeSplit([
    row('2026-01-05', 'income', -100000), row('2026-01-06', 'expense', 60000), row('2026-01-07', 'savings', 15000),
    row('2026-01-08', 'transfer', 90000),
    row('2026-02-05', 'income', -100000), row('2026-02-06', 'expense', 90000), row('2026-02-07', 'savings', 30000),
    row('2026-03-06', 'expense', 5000),
  ], ['2026-01', '2026-02', '2026-03']);
  assert.deepEqual([normal.expensePct, normal.savingsPct, normal.leftPct], [60, 15, 25]);
  assert.equal(normal.left, 25000);
  assert.deepEqual([over.expensePct, over.savingsPct, over.leftPct], [90, 30, 0]);
  assert.deepEqual([none.income, none.expensePct, none.leftPct], [0, 0, 0]);
});

test('sync-merge.ts: chunks transactions monthly and merges multi-device edits, tombstones, rules, budgets, and theme', () => {
  const row = (id, date, desc, cents = 2500) => ({
    id,
    account: 'Example Card',
    accountType: 'card',
    date,
    desc,
    cents,
    bankCategory: 'Shopping',
    bankType: 'Sale',
    kind: 'expense',
    cat: 'Household',
    sub: 'Supplies',
    needsReview: false,
    edited: true,
  });

  const t1Local = row('tx1', '2026-10-05', 'LOCAL NEWER', 4500);
  const t2Local = row('tx2', '2026-10-08', 'TO BE DELETED ON PHONE', 1500);
  const t4LocalNov = row('tx4', '2026-11-02', 'NOVEMBER ITEM', 900);

  const ledger = emptyMoneySyncLedger();
  ledger.tx = { tx1: 500, tx2: 100, tx4: 300 };
  ledger.rules = { COFFEE: 400 };
  ledger.budgetsUpdatedAt = 500; // Local budget newer than remote (200)
  ledger.categoriesUpdatedAt = 100; // Remote category newer than local (600)
  ledger.uiPrefsUpdatedAt = 100;
  ledger.batches = { b1: 200 };

  const localSnapshot = {
    tx: [t1Local, t2Local, t4LocalNov],
    rules: { COFFEE: { key: 'COFFEE', votes: { 'Dining\u0000Coffee & Tea': 2 }, manual: null } },
    categories: { ...CATS },
    budgets: { Household: 25000 },
    profiles: [],
    batches: [{ id: 'b1', at: '2026-10-05T10:00:00Z', files: ['card.csv'], count: 2 }],
    deleted: ['del-1'],
    taxonomy: 3,
    ledger,
    uiPrefs: { theme: 'system' },
  };

  assert.equal(txChunkId(t1Local), 'tx-2026-10');
  assert.equal(txChunkId(t4LocalNov), 'tx-2026-11');
  const exported = buildMoneyChunks(localSnapshot);
  assert.deepEqual(
    exported.map(c => c.chunkId).sort(),
    ['rules', 'settings', 'tx-2026-10', 'tx-2026-11'],
  );

  const t1RemoteOlder = row('tx1', '2026-10-05', 'REMOTE OLDER', 4000);
  const t3RemoteNew = row('tx3', '2026-10-12', 'ADDED ON PHONE', 3200);
  const merged = mergeMoneyChunks(localSnapshot, [
    {
      chunkId: 'tx-2026-10',
      updatedAt: 900,
      deleted: false,
      data: {
        v: 1,
        kind: 'tx',
        records: {
          tx1: { item: t1RemoteOlder, _updatedAt: 100 },
          tx2: { _deleted: true, _updatedAt: 600 },
          tx3: { item: t3RemoteNew, _updatedAt: 700 },
        },
      },
    },
    {
      chunkId: RULES_CHUNK_ID,
      updatedAt: 900,
      deleted: false,
      data: {
        v: 1,
        kind: 'rules',
        records: {
          MARKET: {
            item: { key: 'MARKET', votes: {}, manual: { kind: 'expense', cat: 'Food', sub: 'Groceries', rowId: 'tx3' } },
            _updatedAt: 800,
          },
        },
      },
    },
    {
      chunkId: SETTINGS_CHUNK_ID,
      updatedAt: 900,
      deleted: false,
      data: {
        v: 1,
        kind: 'settings',
        categories: { ...CATS, TravelLocal: ['Trips'] },
        categoriesUpdatedAt: 600,
        budgets: { Household: 10000 },
        budgetsUpdatedAt: 200,
        profiles: [],
        profilesUpdatedAt: 100,
        deleted: ['del-1'],
        deletedUpdatedAt: 100,
        taxonomy: 3,
        taxonomyUpdatedAt: 100,
        batches: {
          b1: { item: localSnapshot.batches[0], _updatedAt: 200 },
          b2: {
            item: { id: 'b2', at: '2026-10-12T10:00:00Z', files: ['phone.csv'], count: 1 },
            _updatedAt: 700,
          },
        },
        uiPrefs: { theme: 'dim' },
        uiPrefsUpdatedAt: 650,
      },
    },
  ]);

  assert.equal(merged.changed, true);
  assert.ok(merged.localWinsChunks.includes('tx-2026-10'));
  assert.ok(merged.localWinsChunks.includes(RULES_CHUNK_ID));
  assert.ok(merged.localWinsChunks.includes(SETTINGS_CHUNK_ID));
  assert.equal(merged.tx.find(r => r.id === 'tx1')?.desc, 'LOCAL NEWER');
  assert.equal(merged.tx.find(r => r.id === 'tx2'), undefined);
  assert.equal(merged.ledger.deletedTx['tx2']?.chunkId, 'tx-2026-10');
  assert.equal(merged.tx.find(r => r.id === 'tx3')?.desc, 'ADDED ON PHONE');
  assert.equal(merged.tx.find(r => r.id === 'tx4')?.desc, 'NOVEMBER ITEM');
  assert.ok(merged.rules['COFFEE']);
  assert.equal(merged.rules['MARKET']?.manual?.cat, 'Food');
  assert.deepEqual(merged.budgets, { Household: 25000 });
  assert.deepEqual(merged.categories['TravelLocal'], ['Trips']);
  assert.equal(merged.batches.length, 2);
  assert.equal(merged.uiPrefs?.theme, 'dim');
});

test('categories domain: usage, rename, move, merge, and delete with reassignment', () => {
  const row = (id, cat, sub, kind = 'expense', extra = {}) => ({
    id,
    account: 'Example Card',
    accountType: 'card',
    date: '2026-10-05',
    desc: id.toUpperCase(),
    cents: 1000,
    bankCategory: '',
    bankType: '',
    kind,
    cat,
    sub,
    needsReview: false,
    edited: true,
    ...extra,
  });

  const baseState = () => ({
    tx: [
      row('t1', 'Food', 'Groceries'),
      row('t2', 'Food', 'Snacks'),
      row('t3', 'Household', 'Supplies', 'expense', { splitParent: row('p1', 'Food', 'Snacks') }),
      row('t4', 'Savings', 'India Remittance', 'savings'),
      row('t5', '', '', 'transfer'),
    ],
    rules: {
      MKT: {
        key: 'MKT',
        votes: { 'Food\u0000Groceries': 3, 'Food\u0000Snacks': 1 },
        manual: { kind: 'expense', cat: 'Food', sub: 'Snacks', rowId: 't2' },
      },
      SEND: {
        key: 'SEND',
        votes: {},
        manual: { kind: 'savings', cat: 'Savings', sub: 'India Remittance', rowId: 't4' },
      },
    },
    categories: {
      Food: ['Groceries', 'Snacks'],
      Household: ['Supplies'],
      Unused: ['EmptySub'],
      Savings: ['India Remittance', 'Emergency'],
    },
    budgets: { Food: 40000, Unused: 5000 },
  });

  // Usage counts expenses and savings, ignores transfers
  const usage = categoryUsage(baseState().tx);
  assert.deepEqual(usage.byCat, { Food: 2, Household: 1, Savings: 1 });
  assert.deepEqual(usage.bySub, {
    Food: { Groceries: 1, Snacks: 1 },
    Household: { Supplies: 1 },
    Savings: { 'India Remittance': 1 },
  });

  // Rename category cascades to tx, splitParent, rules, budgets, preserving key order
  const renamedCat = renameCategory(baseState(), 'Food', 'Groceries & Food');
  assert.deepEqual(Object.keys(renamedCat.categories), ['Groceries & Food', 'Household', 'Unused', 'Savings']);
  assert.deepEqual(renamedCat.changedTx.map(r => r.id), ['t1', 't2', 't3']);
  assert.equal(renamedCat.tx.find(r => r.id === 't1').cat, 'Groceries & Food');
  assert.equal(renamedCat.tx.find(r => r.id === 't3').splitParent.cat, 'Groceries & Food');
  assert.equal(renamedCat.rules.MKT.manual.cat, 'Groceries & Food');
  assert.equal(renamedCat.rules.MKT.votes['Groceries & Food\u0000Groceries'], 3);
  assert.deepEqual(renamedCat.budgets, { 'Groceries & Food': 40000, Unused: 5000 });
  assert.throws(() => renameCategory(baseState(), 'Savings', 'Reserve'));
  assert.throws(() => renameCategory(baseState(), 'Food', 'household'));

  // Rename subcategory cascades to tx, splitParent, rules
  const renamedSub = renameSubcategory(baseState(), 'Food', 'Snacks', 'Treats');
  assert.deepEqual(renamedSub.categories.Food, ['Groceries', 'Treats']);
  assert.deepEqual(renamedSub.changedTx.map(r => r.id), ['t2', 't3']);
  assert.equal(renamedSub.tx.find(r => r.id === 't2').sub, 'Treats');
  assert.equal(renamedSub.tx.find(r => r.id === 't3').splitParent.sub, 'Treats');
  assert.equal(renamedSub.rules.MKT.manual.sub, 'Treats');
  assert.equal(renamedSub.rules.MKT.votes['Food\u0000Treats'], 1);
  assert.throws(() => renameSubcategory(baseState(), 'Food', 'Snacks', 'groceries'));

  // Move subcategory across expense categories (and merge if target already has it)
  const moved = moveSubcategory(baseState(), 'Food', 'Snacks', 'Household');
  assert.deepEqual(moved.categories.Food, ['Groceries']);
  assert.deepEqual(moved.categories.Household, ['Supplies', 'Snacks']);
  assert.deepEqual(moved.changedTx.map(r => r.id), ['t2', 't3']);
  assert.equal(moved.tx.find(r => r.id === 't2').cat, 'Household');
  assert.equal(moved.rules.MKT.manual.cat, 'Household');
  assert.equal(moved.rules.MKT.votes['Household\u0000Snacks'], 1);
  assert.throws(() => moveSubcategory(baseState(), 'Food', 'Snacks', 'Savings'));

  // Delete unused subcategory drops it and cleans up stale rules
  const delUnusedSub = deleteSubcategory(baseState(), 'Unused', 'EmptySub');
  assert.deepEqual(delUnusedSub.categories.Unused, []);
  assert.equal(delUnusedSub.changedTx.length, 0);

  // Delete in-use subcategory requires reassignment
  assert.throws(() => deleteSubcategory(baseState(), 'Food', 'Snacks'));
  const delInUseSub = deleteSubcategory(baseState(), 'Food', 'Snacks', { cat: 'Household', sub: 'Supplies' });
  assert.deepEqual(delInUseSub.categories.Food, ['Groceries']);
  assert.equal(delInUseSub.tx.find(r => r.id === 't2').cat, 'Household');
  assert.equal(delInUseSub.tx.find(r => r.id === 't2').sub, 'Supplies');
  assert.equal(delInUseSub.rules.MKT.manual.cat, 'Household');
  assert.equal(delInUseSub.rules.MKT.manual.sub, 'Supplies');

  // Savings subcategory delete with reassignment, and blocking last Savings sub
  const delSavingsSub = deleteSubcategory(baseState(), 'Savings', 'India Remittance', {
    cat: 'Savings',
    sub: 'Emergency',
  });
  assert.deepEqual(delSavingsSub.categories.Savings, ['Emergency']);
  assert.equal(delSavingsSub.tx.find(r => r.id === 't4').sub, 'Emergency');
  assert.equal(delSavingsSub.rules.SEND.manual.sub, 'Emergency');
  assert.throws(() => deleteSubcategory(delSavingsSub, 'Savings', 'Emergency'));

  // Delete unused category drops budget; delete in-use category reassigns tx & rules
  const delUnusedCat = deleteCategory(baseState(), 'Unused');
  assert.equal(delUnusedCat.categories.Unused, undefined);
  assert.equal(delUnusedCat.budgets.Unused, undefined);
  assert.throws(() => deleteCategory(baseState(), 'Food'));
  assert.throws(() => deleteCategory(baseState(), 'Savings'));
  const delInUseCat = deleteCategory(baseState(), 'Food', { cat: 'Household', sub: 'Supplies' });
  assert.equal(delInUseCat.categories.Food, undefined);
  assert.equal(delInUseCat.budgets.Food, undefined);
  assert.equal(delInUseCat.tx.filter(r => r.cat === 'Food').length, 0);
  assert.equal(delInUseCat.tx.filter(r => r.cat === 'Household' && r.sub === 'Supplies').length, 3);
  assert.equal(delInUseCat.rules.MKT.manual.cat, 'Household');
});

test('HTML entities are decoded in helpers and on CSV import', () => {
  assert.equal(
    decodeHtmlEntities('A &amp; B &apos;C&#39; &quot;D&quot; &lt;E&gt;'),
    `A & B 'C' "D" <E>`,
  );
  const cardCsv = `Transaction Date,Post Date,Description,Category,Type,Amount,Memo
08/04/2026,08/05/2026,TST*DEMO MARKET &amp; GRILL,Food &amp; Drink,Sale,-14.95,
08/06/2026,08/07/2026,DEMO &apos;CAFE&#39; &quot;WEST&quot;,Dining,Sale,-9.50,`;
  const parsed = readExport(cardCsv, 'Card2860_Activity.csv', TEST_PROFILES);
  assert.equal(parsed.recognized, true);
  assert.equal(parsed.rows[0].desc, 'TST*DEMO MARKET & GRILL');
  assert.equal(parsed.rows[1].desc, `DEMO 'CAFE' "WEST"`);
});

test('topBy groups ACH confirmation variants under normalized merchantKey', () => {
  const rows = [
    { date: '2026-10-01', kind: 'expense', cents: 175685, desc: 'DEMO LANDLORD WEB PMTS ACH WEB-RECUR T9K0VG' },
    { date: '2026-11-01', kind: 'expense', cents: 175015, desc: 'DEMO LANDLORD WEB PMTS ACH WEB-RECUR MD2DNG' },
    { date: '2026-10-05', kind: 'expense', cents: 100000, desc: 'DEMO BENEFIT PLAN CONTR ACH WEB EXCHxxxxxxx5701' },
    { date: '2026-11-05', kind: 'expense', cents: 40000, desc: 'DEMO BENEFIT PLAN CONTR ACH WEB-RECUR EXCHxxxxxxx5701' },
    { date: '2026-11-06', kind: 'expense', cents: 1495, desc: 'TST*DEMO MARKET &amp; GRILL' },
    { date: '2026-11-07', kind: 'expense', cents: 2779, desc: 'TST*DEMO MARKET & GRILL' },
  ];
  const grouped = topBy(
    rows,
    '2026',
    r => {
      const clean = decodeHtmlEntities(r.desc);
      return merchantKey(clean) || clean;
    },
    8,
    'expense',
  );
  assert.deepEqual(grouped, [
    { name: 'DEMO LANDLORD', cents: 350700 },
    { name: 'DEMO BENEFIT PLAN CONTR', cents: 140000 },
    { name: 'TST DEMO MARKET GRILL', cents: 4274 },
  ]);
});

test('runningLeftOverYtd resets each January, ignores transfers, and tracks shortfalls', () => {
  const rows = [
    // Prior year should be excluded
    { date: '2025-12-15', kind: 'income', cents: -500000 },
    // January 2026: 1000 - 400 - 200 = +400 (YTD +400)
    { date: '2026-01-05', kind: 'income', cents: -100000 },
    { date: '2026-01-10', kind: 'expense', cents: 40000 },
    { date: '2026-01-15', kind: 'savings', cents: 20000 },
    { date: '2026-01-20', kind: 'transfer', cents: 99999 },
    // February 2026: 500 - 600 - 150 = -250 (YTD +150)
    { date: '2026-02-05', kind: 'income', cents: -50000 },
    { date: '2026-02-10', kind: 'expense', cents: 60000 },
    { date: '2026-02-15', kind: 'savings', cents: 15000 },
    // March 2026: 0 - 300 - 0 = -300 (YTD -150)
    { date: '2026-03-10', kind: 'expense', cents: 30000 },
  ];
  assert.deepEqual(runningLeftOverYtd(rows, '2026', 3), [
    { ym: '2026-01', monthly: 40000, balance: 40000 },
    { ym: '2026-02', monthly: -25000, balance: 15000 },
    { ym: '2026-03', monthly: -30000, balance: -15000 },
  ]);
  // Next year resets to 0
  assert.deepEqual(runningLeftOverYtd(rows, '2027', 1), [
    { ym: '2027-01', monthly: 0, balance: 0 },
  ]);
});

test('runningTotalSavedYtd combines explicit savings and cash left over, resets each January, and ignores transfers', () => {
  const rows = [
    { date: '2025-12-15', kind: 'income', cents: -500000 },
    // January 2026: income 1000 - expense 400 = +600 (setAside 200, leftOver +400)
    { date: '2026-01-05', kind: 'income', cents: -100000 },
    { date: '2026-01-10', kind: 'expense', cents: 40000 },
    { date: '2026-01-15', kind: 'savings', cents: 20000 },
    { date: '2026-01-20', kind: 'transfer', cents: 99999 },
    // February 2026: income 500 - expense 600 = -100 (setAside 150, leftOver -250, YTD +500)
    { date: '2026-02-05', kind: 'income', cents: -50000 },
    { date: '2026-02-10', kind: 'expense', cents: 60000 },
    { date: '2026-02-15', kind: 'savings', cents: 15000 },
    // March 2026: income 8236.58 - expense 7108.92 = +1127.66 (setAside 1399.99, leftOver -272.33, YTD +1627.66)
    { date: '2026-03-01', kind: 'income', cents: -823658 },
    { date: '2026-03-02', kind: 'expense', cents: 710892 },
    { date: '2026-03-03', kind: 'savings', cents: 139999 },
  ];
  assert.deepEqual(runningTotalSavedYtd(rows, '2026', 3), [
    { ym: '2026-01', monthly: 60000, balance: 60000, setAside: 20000, leftOver: 40000 },
    { ym: '2026-02', monthly: -10000, balance: 50000, setAside: 15000, leftOver: -25000 },
    { ym: '2026-03', monthly: 112766, balance: 162766, setAside: 139999, leftOver: -27233 },
  ]);
  assert.deepEqual(runningTotalSavedYtd(rows, '2027', 1), [
    { ym: '2027-01', monthly: 0, balance: 0, setAside: 0, leftOver: 0 },
  ]);
});

test('saves and syncs take turns, in order, even when one fails', async () => {
  const exclusive = createExclusive();
  const log = [];
  let finishFirst;
  const first = exclusive(async () => {
    log.push('first starts');
    await new Promise(resolve => { finishFirst = resolve; });
    log.push('first ends');
  });
  assert.deepEqual(log, ['first starts'], 'work starts at once when nothing else is running');
  const second = exclusive(async () => { log.push('second'); throw new Error('disk full'); });
  const third = exclusive(async () => { log.push('third'); return 3; });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(log, ['first starts']);
  finishFirst();
  await first;
  await assert.rejects(second, /disk full/);
  assert.equal(await third, 3);
  assert.deepEqual(log, ['first starts', 'first ends', 'second', 'third']);
});
