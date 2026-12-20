// Decides what each transaction is: an expense in which category, income, or a
// transfer that must not count. Learns from the person's own corrections.

import type { CategoryMap, MerchantRule, RuleMap, TransactionRow, TxKind } from './models';

export const DEFAULT_CATEGORIES: CategoryMap = {
  Housing: ['Rent', 'Electricity', 'Gas', 'Water & Sewer', 'Internet', 'Phone', 'Renters Insurance'],
  Food: ['Groceries', 'Snacks & Ice Cream', 'Temple Food'],
  Dining: ['Restaurants', 'Fast Food', 'Coffee & Tea'],
  Household: ['Supplies', 'Toiletries & Skincare', 'Mixed Store Run', 'Home & Garden', 'Furniture', 'Electronics', 'Office & Postage'],
  'Clothing & Accessories': ['Adult Clothing & Shoes', 'Kids Clothing & Shoes', 'Jewelry & Watches', 'Bags & Accessories'],
  'Personal Care': ['Haircuts'],
  Children: ['School', 'Classes', 'Sports Gear', 'Toys', 'Birthday Parties'],
  Transport: ['Fuel', 'Bus', 'Parking & Tolls'],
  Car: ['Service & Repairs', 'Auto Insurance', 'Registration'],
  Health: ['Doctor & Dental', 'Pharmacy', 'HSA Contribution', 'Health Insurance', 'Dental Insurance', 'Life Insurance'],
  Wellness: ['Gym'],
  'Vacation & Travel': ['Flights', 'Hotels', 'Rental Cars', 'Food', 'Parking & Tolls', 'Attractions', 'Camping', 'Souvenirs'],
  Entertainment: ['Local Outings', 'Streaming', 'Games', 'Movies', 'Play Centers'],
  'Gifts & Giving': ['Birthdays', 'Gifts', 'Donations'],
  'Work & Education': ['Certifications', 'Courses & Books', 'Software', 'Website', 'Resume'],
  'Government & Legal': ['Visa', 'Passport', 'Licenses & IDs', 'Tax Filing'],
  Savings: ['India Remittance'],
};

/** Expenses and savings can't be saved without both. Income and "Not counted" rows don't use them. */
export const isComplete = (row: { kind: TxKind; cat?: string; sub?: string }): boolean =>
  (row.kind !== 'expense' && row.kind !== 'savings') || Boolean(row.cat && row.sub);

const PERSON_PAYMENT = /^(ZELLE|VENMO|CASH APP|CASHAPP|PAYPAL)\b/;
const NOISE = new Set(['ACH', 'WEB', 'RECUR', 'DEBIT', 'PMTS', 'PMT', 'POS', 'THE', 'INC', 'LLC']);

/** Reduces a bank description to a stable merchant name by dropping store numbers and reference codes. */
export function merchantKey(desc: string): string {
  const words = String(desc || '')
    .toUpperCase()
    .replace(/['’]/g, '')
    .split(/[^A-Z0-9]+/)
    .filter(w => w && !/\d/.test(w) && !/^X+$/.test(w) && !NOISE.has(w));
  return words.join(' ');
}

/** Always the bank's wording, so a description you reworded still matches next month's export. */
export const merchantOf = (row: { origDesc?: string; desc: string }): string =>
  merchantKey(row.origDesc || row.desc);

const CARD_PAYMENT =
  /CRCARDPMT|CREDIT CRD AUTOPAY|CARDMEMBER SERV|(?:CITI|CHASE|DISCOVER|AMEX|BANK OF AMERICA|WELLS FARGO|BARCLAYS) (?:AUTOPAY|MOBILE|ONLINE)? ?(?:PAYMENT|PYMT|PMT)|AUTOMATIC PAYMENT|THANK YOU FOR YOUR PMT|PAYMENT,? THANK YOU|CAPITAL ONE (MOBILE|ONLINE) PMT|AUTOPAY (PAYMENT|PYMT)/i;

export function isCardPayment(row: { bankCategory?: string; bankType?: string; desc: string }): boolean {
  if (/^credit card payments?$/i.test(row.bankCategory || '')) return true;
  if (/^payment$/i.test(row.bankType || '')) return true;
  return CARD_PAYMENT.test(row.desc);
}

const BANK_HINTS: Record<string, [string, string]> = {
  gas: ['Transport', 'Fuel'],
  groceries: ['Food', 'Groceries'],
  'food & drink': ['Dining', 'Restaurants'],
  'food and drink': ['Dining', 'Restaurants'],
  dining: ['Dining', 'Restaurants'],
  restaurants: ['Dining', 'Restaurants'],
  utilities: ['Housing', 'Electricity'],
  cable: ['Housing', 'Internet'],
};

export function learn(
  rules: RuleMap,
  row: { id?: string; desc: string; origDesc?: string; kind: TxKind; cat?: string; sub?: string },
  { manual = false }: { manual?: boolean } = {},
): MerchantRule | null {
  const key = merchantOf(row);
  if (!key) return null;
  const rule = rules[key] || (rules[key] = { key, votes: {}, manual: null });
  if (rule.storeDefault) return rule;
  if (manual) {
    const next = { kind: row.kind, cat: row.cat || '', sub: row.sub || '', rowId: row.id || '' };
    const prev = rule.manual;
    if (
      prev &&
      prev.rowId !== next.rowId &&
      prev.sub &&
      (prev.kind !== next.kind || prev.cat !== next.cat || prev.sub !== next.sub)
    ) {
      rule.mixed = true;
    }
    rule.manual = next;
  } else if (row.kind === 'expense' && row.cat) {
    const v = `${row.cat}\u0000${row.sub || ''}`;
    rule.votes[v] = (rule.votes[v] || 0) + 1;
  }
  return rule;
}

function tally(entries: MerchantRule[]): { cat: string; sub: string; share: number } | null {
  const votes: Record<string, number> = {};
  for (const e of entries) {
    for (const [v, n] of Object.entries(e.votes)) votes[v] = (votes[v] || 0) + n;
  }
  const total = Object.values(votes).reduce((a, b) => a + b, 0);
  if (!total) return null;
  const [top, n] = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  const [cat, sub] = top.split('\u0000');
  return { cat, sub, share: n / total };
}

export interface Suggestion {
  kind: TxKind;
  cat: string;
  sub: string;
  rowId?: string;
  sure: boolean;
}

export function suggest(rules: RuleMap, desc: string): Suggestion | null {
  const key = merchantKey(desc);
  if (!key) return null;
  const exact = rules[key];
  if (exact?.manual) return { ...exact.manual, sure: !exact.mixed };

  if (PERSON_PAYMENT.test(key)) {
    const t = exact ? tally([exact]) : null;
    return t ? { kind: 'expense', cat: t.cat, sub: t.sub, sure: false } : null;
  }

  const all = Object.values(rules);
  const words = key.split(' ');
  let matches: MerchantRule[] = exact ? [exact] : [];
  let sureWhenClear = true;

  if (!matches.length) {
    for (let n = words.length - 1; n >= 1 && !matches.length; n--) {
      if (n === 1 && words[0].length < 4) break;
      const shorter = rules[words.slice(0, n).join(' ')];
      if (shorter) matches = [shorter];
    }
    if (matches[0]?.manual) return { ...matches[0].manual, sure: !matches[0].mixed };
  }
  if (!matches.length) matches = all.filter(r => r.key.startsWith(`${key} `));
  if (!matches.length && words[0].length >= 5) {
    matches = all.filter(r => r.key.split(' ')[0] === words[0]);
    sureWhenClear = false;
  }
  const manual = matches.find(m => m.manual);
  if (manual?.manual && matches.every(m => !m.manual || m.manual.cat === manual.manual!.cat)) {
    return { ...manual.manual, sure: sureWhenClear && !manual.mixed };
  }
  const t = tally(matches);
  if (!t) return null;
  return { kind: 'expense', cat: t.cat, sub: t.sub, sure: sureWhenClear && t.share >= 0.75 };
}

export function applyAmount(
  row: { id: string; cents: number; origCents?: number },
  cents: number,
): void {
  const original = row.origCents ?? row.cents;
  if (row.id.startsWith('Manual|') || cents === original) delete row.origCents;
  else row.origCents = original;
  row.cents = cents;
}

export interface SplitPartInput {
  desc: string;
  cents: number;
  kind?: TxKind;
  cat: string;
  sub: string;
}

export interface SplitDraftBase {
  desc: string;
  cat: string;
  sub: string;
}

export interface SplitDraftItem {
  desc: string;
  cents: number | null;
  cat: string;
  sub: string;
}

export interface SplitDraftEvaluation {
  totalCents: number;
  splitsCents: number;
  baseCents: number;
  valid: boolean;
}

export function evaluateSplitDraft(
  parentCents: number,
  base: SplitDraftBase,
  items: readonly SplitDraftItem[],
): SplitDraftEvaluation {
  const totalCents = Math.abs(parentCents);
  const splitsCents = items.reduce(
    (sum, item) => sum + (item.cents !== null && item.cents > 0 ? item.cents : 0),
    0,
  );
  const baseCents = totalCents - splitsCents;
  const baseValid = Boolean(base.desc.trim() && base.cat && base.sub && baseCents > 0);
  const itemsValid =
    items.length > 0 &&
    items.every(
      item => Boolean(item.desc.trim() && item.cat && item.sub && item.cents !== null && item.cents > 0),
    );
  return { totalCents, splitsCents, baseCents, valid: baseValid && itemsValid };
}

export function assembleSplitParts(
  parentCents: number,
  base: SplitDraftBase,
  items: readonly SplitDraftItem[],
): SplitPartInput[] {
  const sign = parentCents < 0 ? -1 : 1;
  const { baseCents } = evaluateSplitDraft(parentCents, base, items);
  return [
    {
      desc: base.desc.trim(),
      cents: sign * baseCents,
      kind: 'expense',
      cat: base.cat,
      sub: base.sub,
    },
    ...items.map(item => ({
      desc: item.desc.trim(),
      cents: sign * (item.cents || 0),
      kind: 'expense' as const,
      cat: item.cat,
      sub: item.sub,
    })),
  ];
}

export function buildSplit(parent: TransactionRow, parts: SplitPartInput[]): TransactionRow[] {
  const { splitParent: _ignored, ...snapshot } = parent;
  const bankText = parent.origDesc || parent.desc;
  return parts.map((part, i) => {
    const child: TransactionRow = {
      ...snapshot,
      id: `${parent.id}|split|${i + 1}`,
      desc: part.desc,
      cents: part.cents,
      kind: part.kind || 'expense',
      cat: part.cat,
      sub: part.sub,
      needsReview: false,
      edited: true,
      splitOf: parent.id,
      splitIndex: i,
      splitParent: snapshot,
    };
    delete child.origCents;
    if (!parent.id.startsWith('Manual|') && part.desc !== bankText) child.origDesc = bankText;
    else delete child.origDesc;
    return child;
  });
}

function finish(
  row: Omit<TransactionRow, 'kind' | 'cat' | 'sub' | 'needsReview' | 'edited'> & Partial<TransactionRow>,
  kind: TxKind,
  cat: string,
  sub: string,
  needsReview: boolean,
): TransactionRow {
  return {
    ...(row as TransactionRow),
    kind,
    cat,
    sub,
    needsReview: needsReview || !isComplete({ kind, cat, sub }),
    edited: false,
  };
}

export function classify(
  row: Omit<TransactionRow, 'kind' | 'cat' | 'sub' | 'needsReview' | 'edited'> & Partial<TransactionRow>,
  rules: RuleMap,
  categories: CategoryMap,
): TransactionRow {
  const learned = suggest(rules, row.desc);
  if (learned?.sure && learned.kind) return finish(row, learned.kind, learned.cat, learned.sub, false);
  if (isCardPayment(row)) return finish(row, 'transfer', '', '', false);
  if (row.cents < 0 && row.accountType === 'card' && /CASH ?BACK|REWARD/i.test(row.desc)) {
    return finish(row, 'income', 'Income', 'Cash back', true);
  }
  if (row.cents < 0 && row.accountType === 'checking') {
    return finish(row, 'income', 'Income', 'Other', true);
  }
  if (learned) return finish(row, learned.kind || 'expense', learned.cat, learned.sub, !learned.sure);

  const hint = BANK_HINTS[(row.bankCategory || '').toLowerCase()];
  if (hint && categories[hint[0]]?.includes(hint[1])) return finish(row, 'expense', hint[0], hint[1], true);
  return finish(row, 'expense', '', '', true);
}

export function pairTransfers(rows: TransactionRow[], windowDays = 7): TransactionRow[] {
  const day = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86400000;
  const used = new Set<TransactionRow>();
  const incoming = rows.filter(r => r.accountType === 'card' && r.cents < 0 && /PMT|PYMT|PAYMENT/i.test(r.desc));
  for (const inn of incoming) {
    const out = rows.find(
      r =>
        !used.has(r) &&
        r.accountType === 'checking' &&
        r.account !== inn.account &&
        r.cents === -inn.cents &&
        Math.abs(day(r.date) - day(inn.date)) <= windowDays,
    );
    if (!out) continue;
    used.add(out);
    for (const r of [out, inn]) {
      if (r.edited) continue;
      Object.assign(r, { kind: 'transfer' as TxKind, cat: '', sub: '', needsReview: false });
    }
  }
  return rows;
}

export function classifyAll(
  rows: Array<Omit<TransactionRow, 'kind' | 'cat' | 'sub' | 'needsReview' | 'edited'> & Partial<TransactionRow>>,
  rules: RuleMap,
  categories: CategoryMap,
): TransactionRow[] {
  return pairTransfers(rows.map(r => classify(r, rules, categories)));
}
