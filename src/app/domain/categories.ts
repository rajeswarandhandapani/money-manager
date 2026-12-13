// Pure category and subcategory management operations: add, rename, move, and
// safe delete (with optional reassignment of existing transactions and learned rules).

import type { BudgetMap, CategoryMap, RuleMap, TransactionRow } from './models';

export interface CategoryDataState {
  tx: readonly TransactionRow[];
  rules: RuleMap;
  categories: CategoryMap;
  budgets: BudgetMap;
}

export interface CategoryMutationResult {
  tx: TransactionRow[];
  changedTx: TransactionRow[];
  rules: RuleMap;
  rulesChanged: boolean;
  categories: CategoryMap;
  budgets: BudgetMap;
  budgetsChanged: boolean;
}

export interface CategoryUsage {
  byCat: Record<string, number>;
  bySub: Record<string, Record<string, number>>;
}

export interface ReassignTarget {
  cat: string;
  sub: string;
}

const sameName = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

export function categoryUsage(tx: readonly TransactionRow[]): CategoryUsage {
  const byCat: Record<string, number> = {};
  const bySub: Record<string, Record<string, number>> = {};
  for (const r of tx) {
    if (r.kind !== 'expense' && r.kind !== 'savings') continue;
    if (!r.cat) continue;
    byCat[r.cat] = (byCat[r.cat] || 0) + 1;
    if (r.sub) {
      const subMap = bySub[r.cat] || (bySub[r.cat] = {});
      subMap[r.sub] = (subMap[r.sub] || 0) + 1;
    }
  }
  return { byCat, bySub };
}

function mapRows(
  tx: readonly TransactionRow[],
  mapper: (r: TransactionRow) => { cat: string; sub: string } | null,
): { tx: TransactionRow[]; changedTx: TransactionRow[] } {
  const changedTx: TransactionRow[] = [];
  const nextTx = tx.map(row => {
    let next = row;
    let changed = false;
    const mapped = mapper(row);
    if (mapped && (mapped.cat !== row.cat || mapped.sub !== row.sub)) {
      next = { ...next, cat: mapped.cat, sub: mapped.sub };
      changed = true;
    }
    if (row.splitParent) {
      const parentMapped = mapper(row.splitParent);
      if (
        parentMapped &&
        (parentMapped.cat !== row.splitParent.cat || parentMapped.sub !== row.splitParent.sub)
      ) {
        next = {
          ...next,
          splitParent: { ...row.splitParent, cat: parentMapped.cat, sub: parentMapped.sub },
        };
        changed = true;
      }
    }
    if (changed) changedTx.push(next);
    return next;
  });
  return { tx: nextTx, changedTx };
}

function mapRules(
  rules: RuleMap,
  mapper: (cat: string, sub: string) => { cat: string; sub: string } | 'drop' | null,
): { rules: RuleMap; rulesChanged: boolean } {
  let rulesChanged = false;
  const nextRules: RuleMap = {};

  for (const [key, rule] of Object.entries(rules || {})) {
    let modified = false;
    const nextVotes: Record<string, number> = {};
    for (const [vote, n] of Object.entries(rule.votes || {})) {
      const [cat, sub] = vote.split('\u0000');
      const res = mapper(cat, sub || '');
      if (res === 'drop') {
        modified = true;
      } else if (res && (res.cat !== cat || res.sub !== (sub || ''))) {
        const nextVote = `${res.cat}\u0000${res.sub}`;
        nextVotes[nextVote] = (nextVotes[nextVote] || 0) + n;
        modified = true;
      } else {
        nextVotes[vote] = (nextVotes[vote] || 0) + n;
      }
    }

    let nextManual = rule.manual;
    if (rule.manual && (rule.manual.kind === 'expense' || rule.manual.kind === 'savings')) {
      const res = mapper(rule.manual.cat, rule.manual.sub);
      if (res === 'drop') {
        nextManual = null;
        modified = true;
      } else if (res && (res.cat !== rule.manual.cat || res.sub !== rule.manual.sub)) {
        nextManual = { ...rule.manual, cat: res.cat, sub: res.sub };
        modified = true;
      }
    }

    if (modified) {
      rulesChanged = true;
      nextRules[key] = { ...rule, votes: nextVotes, manual: nextManual };
    } else {
      nextRules[key] = rule;
    }
  }

  return { rules: nextRules, rulesChanged };
}

export function renameCategory(
  state: CategoryDataState,
  oldCat: string,
  rawNewCat: string,
): CategoryMutationResult {
  const newCat = rawNewCat.trim();
  if (!oldCat || !(oldCat in state.categories)) {
    throw new Error(`Category "${oldCat}" does not exist.`);
  }
  if (oldCat === 'Savings') {
    throw new Error('The Savings category cannot be renamed.');
  }
  if (!newCat) {
    throw new Error('Category name cannot be empty.');
  }
  if (sameName(newCat, 'Savings')) {
    throw new Error('Cannot use "Savings" as an expense category name.');
  }
  if (newCat === oldCat) {
    return {
      tx: [...state.tx],
      changedTx: [],
      rules: state.rules,
      rulesChanged: false,
      categories: state.categories,
      budgets: state.budgets,
      budgetsChanged: false,
    };
  }
  const conflict = Object.keys(state.categories).find(c => c !== oldCat && sameName(c, newCat));
  if (conflict) {
    throw new Error(`Category "${conflict}" already exists.`);
  }

  const nextCategories: CategoryMap = {};
  for (const [cat, subs] of Object.entries(state.categories)) {
    nextCategories[cat === oldCat ? newCat : cat] = [...subs];
  }

  const { tx, changedTx } = mapRows(state.tx, r =>
    r.cat === oldCat ? { cat: newCat, sub: r.sub } : null,
  );
  const { rules, rulesChanged } = mapRules(state.rules, (cat, sub) =>
    cat === oldCat ? { cat: newCat, sub } : null,
  );

  let budgetsChanged = false;
  const budgets: BudgetMap = { ...state.budgets };
  if (oldCat in budgets) {
    budgets[newCat] = (budgets[newCat] || 0) + budgets[oldCat];
    delete budgets[oldCat];
    budgetsChanged = true;
  }

  return { tx, changedTx, rules, rulesChanged, categories: nextCategories, budgets, budgetsChanged };
}

export function renameSubcategory(
  state: CategoryDataState,
  cat: string,
  oldSub: string,
  rawNewSub: string,
): CategoryMutationResult {
  const newSub = rawNewSub.trim();
  const subs = state.categories[cat];
  if (!subs || !subs.includes(oldSub)) {
    throw new Error(`Subcategory "${oldSub}" does not exist in "${cat}".`);
  }
  if (!newSub) {
    throw new Error('Subcategory name cannot be empty.');
  }
  if (newSub === oldSub) {
    return {
      tx: [...state.tx],
      changedTx: [],
      rules: state.rules,
      rulesChanged: false,
      categories: state.categories,
      budgets: state.budgets,
      budgetsChanged: false,
    };
  }
  const conflict = subs.find(s => s !== oldSub && sameName(s, newSub));
  if (conflict) {
    throw new Error(`Subcategory "${conflict}" already exists in "${cat}".`);
  }

  const nextCategories: CategoryMap = {
    ...state.categories,
    [cat]: subs.map(s => (s === oldSub ? newSub : s)),
  };

  const { tx, changedTx } = mapRows(state.tx, r =>
    r.cat === cat && r.sub === oldSub ? { cat, sub: newSub } : null,
  );
  const { rules, rulesChanged } = mapRules(state.rules, (c, s) =>
    c === cat && s === oldSub ? { cat, sub: newSub } : null,
  );

  return {
    tx,
    changedTx,
    rules,
    rulesChanged,
    categories: nextCategories,
    budgets: state.budgets,
    budgetsChanged: false,
  };
}

export function moveSubcategory(
  state: CategoryDataState,
  fromCat: string,
  sub: string,
  toCat: string,
): CategoryMutationResult {
  if (fromCat === 'Savings' || toCat === 'Savings') {
    throw new Error('Cannot move subcategories into or out of Savings.');
  }
  if (fromCat === toCat) {
    return {
      tx: [...state.tx],
      changedTx: [],
      rules: state.rules,
      rulesChanged: false,
      categories: state.categories,
      budgets: state.budgets,
      budgetsChanged: false,
    };
  }
  const fromSubs = state.categories[fromCat];
  const toSubs = state.categories[toCat];
  if (!fromSubs || !fromSubs.includes(sub)) {
    throw new Error(`Subcategory "${sub}" does not exist in "${fromCat}".`);
  }
  if (!toSubs) {
    throw new Error(`Destination category "${toCat}" does not exist.`);
  }

  const existingInTarget = toSubs.find(s => sameName(s, sub));
  const targetSub = existingInTarget || sub;
  const nextCategories: CategoryMap = {
    ...state.categories,
    [fromCat]: fromSubs.filter(s => s !== sub),
    [toCat]: existingInTarget ? [...toSubs] : [...toSubs, targetSub],
  };

  const { tx, changedTx } = mapRows(state.tx, r =>
    r.cat === fromCat && r.sub === sub ? { cat: toCat, sub: targetSub } : null,
  );
  const { rules, rulesChanged } = mapRules(state.rules, (c, s) =>
    c === fromCat && s === sub ? { cat: toCat, sub: targetSub } : null,
  );

  return {
    tx,
    changedTx,
    rules,
    rulesChanged,
    categories: nextCategories,
    budgets: state.budgets,
    budgetsChanged: false,
  };
}

export function deleteSubcategory(
  state: CategoryDataState,
  cat: string,
  sub: string,
  reassignTo?: ReassignTarget,
): CategoryMutationResult {
  const subs = state.categories[cat];
  if (!subs || !subs.includes(sub)) {
    throw new Error(`Subcategory "${sub}" does not exist in "${cat}".`);
  }
  if (cat === 'Savings' && subs.length <= 1) {
    throw new Error('Keep at least one Savings subcategory.');
  }

  const usedCount = categoryUsage(state.tx).bySub[cat]?.[sub] || 0;
  if (usedCount > 0 && !reassignTo) {
    throw new Error(`"${sub}" is used by ${usedCount} transaction(s); choose a replacement first.`);
  }

  if (reassignTo) {
    if (cat === 'Savings' && reassignTo.cat !== 'Savings') {
      throw new Error('Savings subcategories can only be reassigned to another Savings subcategory.');
    }
    if (cat !== 'Savings' && reassignTo.cat === 'Savings') {
      throw new Error('Expense subcategories cannot be reassigned to Savings.');
    }
    if (reassignTo.cat === cat && reassignTo.sub === sub) {
      throw new Error('Choose a different subcategory to reassign to.');
    }
    if (!state.categories[reassignTo.cat]?.includes(reassignTo.sub)) {
      throw new Error('Selected replacement subcategory does not exist.');
    }
  }

  const nextCategories: CategoryMap = {
    ...state.categories,
    [cat]: subs.filter(s => s !== sub),
  };

  const { tx, changedTx } = reassignTo
    ? mapRows(state.tx, r =>
        r.cat === cat && r.sub === sub ? { cat: reassignTo.cat, sub: reassignTo.sub } : null,
      )
    : { tx: [...state.tx], changedTx: [] };

  const { rules, rulesChanged } = mapRules(state.rules, (c, s) => {
    if (c !== cat || s !== sub) return null;
    return reassignTo ? { cat: reassignTo.cat, sub: reassignTo.sub } : 'drop';
  });

  return {
    tx,
    changedTx,
    rules,
    rulesChanged,
    categories: nextCategories,
    budgets: state.budgets,
    budgetsChanged: false,
  };
}

export function deleteCategory(
  state: CategoryDataState,
  cat: string,
  reassignTo?: ReassignTarget,
): CategoryMutationResult {
  if (cat === 'Savings') {
    throw new Error('The Savings category cannot be removed.');
  }
  if (!(cat in state.categories)) {
    throw new Error(`Category "${cat}" does not exist.`);
  }

  const usedCount = categoryUsage(state.tx).byCat[cat] || 0;
  if (usedCount > 0 && !reassignTo) {
    throw new Error(`"${cat}" is used by ${usedCount} transaction(s); choose a replacement first.`);
  }

  if (reassignTo) {
    if (reassignTo.cat === cat || reassignTo.cat === 'Savings') {
      throw new Error('Choose a different expense category to reassign to.');
    }
    if (!state.categories[reassignTo.cat]?.includes(reassignTo.sub)) {
      throw new Error('Selected replacement subcategory does not exist.');
    }
  }

  const { [cat]: _dropped, ...nextCategories } = state.categories;

  const { tx, changedTx } = reassignTo
    ? mapRows(state.tx, r =>
        r.cat === cat ? { cat: reassignTo.cat, sub: reassignTo.sub } : null,
      )
    : { tx: [...state.tx], changedTx: [] };

  const { rules, rulesChanged } = mapRules(state.rules, c => {
    if (c !== cat) return null;
    return reassignTo ? { cat: reassignTo.cat, sub: reassignTo.sub } : 'drop';
  });

  let budgetsChanged = false;
  const budgets: BudgetMap = { ...state.budgets };
  if (cat in budgets) {
    delete budgets[cat];
    budgetsChanged = true;
  }

  return { tx, changedTx, rules, rulesChanged, categories: nextCategories, budgets, budgetsChanged };
}
