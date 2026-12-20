// One-time move of saved data from the first category list to the current one.

import { DEFAULT_CATEGORIES } from './classify';
import type { BudgetMap, CategoryMap, MerchantRule, RuleMap, TransactionRow } from './models';

export const TAXONOMY = 4;

const CLOTHING = 'Clothing & Accessories';
const VT = 'Vacation & Travel';
const GL = 'Government & Legal';
const ADULT: [string, string] = [CLOTHING, 'Adult Clothing & Shoes'];
const KIDS: [string, string] = [CLOTHING, 'Kids Clothing & Shoes'];
const JEWELRY: [string, string] = [CLOTHING, 'Jewelry & Watches'];
const OFFICE: [string, string] = ['Household', 'Office & Postage'];
const SERVICE: [string, string] = ['Car', 'Service & Repairs'];
const LICENSES: [string, string] = [GL, 'Licenses & IDs'];
const INDIA: [string, string] = ['Savings', 'India Remittance'];

const MOVES: Record<string, Record<string, [string, string]>> = {
  HousingUtilities: {
    Electricity: ['Housing', 'Electricity'],
    Gas: ['Housing', 'Gas'],
    WaterSewer: ['Housing', 'Water & Sewer'],
    Internet: ['Housing', 'Internet'],
    Telephone: ['Housing', 'Phone'],
    HomeRent: ['Housing', 'Rent'],
    SecurityDeposit: ['Housing', 'Rent'],
    Print: OFFICE,
    Postage: OFFICE,
  },
  HomeOfficeTech: {
    Electronics: ['Household', 'Electronics'],
    Furniture: ['Household', 'Furniture'],
    OfficeSupplies: OFFICE,
    'PhoneCase/Photos': ['Household', 'Electronics'],
  },
  Food: {
    'Groceries(Meat,Fish,Produce)': ['Food', 'Groceries'],
    'Snacks/IceCream': ['Food', 'Snacks & Ice Cream'],
    Beverages: ['Food', 'Groceries'],
    TempleFood: ['Food', 'Temple Food'],
  },
  Automobile: {
    LoanEMI: SERVICE,
    Fuel: ['Transport', 'Fuel'],
    'Service/Maintenance': SERVICE,
    CarWash: SERVICE,
    Registration: ['Car', 'Registration'],
    'Tolls/Parking': ['Transport', 'Parking & Tolls'],
    TrafficTickets: LICENSES,
    AutoInsurance: ['Car', 'Auto Insurance'],
  },
  Travel: {
    Flights: [VT, 'Flights'],
    Hotels: [VT, 'Hotels'],
    RentalCars: [VT, 'Rental Cars'],
    Bus: ['Transport', 'Bus'],
  },
  Vacation: {
    VacationFood: [VT, 'Food'],
    Souvenirs: [VT, 'Souvenirs'],
    "Souvenirs(IncludesParents'USVacation)": [VT, 'Souvenirs'],
    Hotels: [VT, 'Hotels'],
    'Tolls/Parking': [VT, 'Parking & Tolls'],
    Camping: [VT, 'Camping'],
    'Attraction Fee': [VT, 'Attractions'],
  },
  Health: {
    HSAContributions: ['Health', 'HSA Contribution'],
    MedicalConsultations: ['Health', 'Doctor & Dental'],
  },
  Wellness: {
    'Gym/Fitness': ['Wellness', 'Gym'],
    Nutrition: ['Food', 'Groceries'],
    Moisturizer: ['Household', 'Toiletries & Skincare'],
  },
  PersonalCare: {
    AdultClothing: ADULT,
    Shoes: ADULT,
    'Jewelry/Watches': JEWELRY,
    Laundry: ['Household', 'Supplies'],
    'Salon/Haircuts': ['Personal Care', 'Haircuts'],
    'Salon/Haircuts(GreatClips)': ['Personal Care', 'Haircuts'],
  },
  Family: {
    Consumables: ['Household', 'Supplies'],
    'Garden/IndoorPlants': ['Household', 'Home & Garden'],
    Storage: ['Household', 'Furniture'],
    'Toiletries(Shampoo,BodyWash)': ['Household', 'Toiletries & Skincare'],
  },
  Children: {
    'Schooling/Tuition': ['Children', 'School'],
    'Academy/Classes(Dance,Swim)': ['Children', 'Classes'],
    SportsGear: ['Children', 'Sports Gear'],
    BirthdayCelebrations: ['Children', 'Birthday Parties'],
    Clothing: KIDS,
    KidsShoes: KIDS,
  },
  Entertainment: {
    'Streaming(Netflix/etc.)': ['Entertainment', 'Streaming'],
    ComputerGames: ['Entertainment', 'Games'],
    GameCenters: ['Entertainment', 'Play Centers'],
    'LocalOutings(Circus,FarmPicking)': ['Entertainment', 'Local Outings'],
  },
  Gifts: {
    Birthdays: ['Gifts & Giving', 'Birthdays'],
    GeneralGifting: ['Gifts & Giving', 'Gifts'],
  },
  WorkEducation: {
    Certifications: ['Work & Education', 'Certifications'],
    OnlineCourses: ['Work & Education', 'Courses & Books'],
    Textbooks: ['Work & Education', 'Courses & Books'],
    WebsiteDNS: ['Work & Education', 'Website'],
    ResumeServices: ['Work & Education', 'Resume'],
    SoftwareLicenses: ['Work & Education', 'Software'],
    TaxFiling: [GL, 'Tax Filing'],
  },
  IdentityLegal: {
    VisaFees: [GL, 'Visa'],
    PassportRenewal: [GL, 'Passport'],
    DrivingLicense: LICENSES,
    GovernmentIDServices: LICENSES,
  },
  Insurance: {
    'Home/RentersInsurance': ['Housing', 'Renters Insurance'],
    LifeInsurance: ['Health', 'Life Insurance'],
  },
  Remittances: {
    RemitlyTransfer: INDIA,
    RiaTransfer: INDIA,
    BankWire: INDIA,
    TransferFees: INDIA,
    ExchangeRateAdjustments: INDIA,
  },
};

const BUDGET_MOVES: Record<string, string> = {
  HousingUtilities: 'Housing',
  HomeOfficeTech: 'Household',
  Family: 'Household',
  Automobile: 'Transport',
  Travel: VT,
  Vacation: VT,
  PersonalCare: 'Personal Care',
  Clothing: CLOTHING,
  Gifts: 'Gifts & Giving',
  WorkEducation: 'Work & Education',
  IdentityLegal: GL,
  Insurance: 'Health',
};

const FAST_FOOD =
  /MCDONALD|WENDY|\bKFC\b|BURGER KING|TACO BELL|CHICK.?FIL|SUBWAY|POPEYE|PIZZA HUT|DOMINO|ARBY|DAIRY QUEEN|\bMOE.?S\b|CHIPOTLE/i;
const COFFEE = /STARBUCKS|DUNKIN|COFFEE|\bCAFE\b|CAFE$/i;

function target(cat: string, sub: string, text: string): [string, string] | null {
  if (cat === 'Clothing') return [CLOTHING, sub];
  if (cat === 'Dining' && sub === 'DiningOut') {
    return ['Dining', FAST_FOOD.test(text) ? 'Fast Food' : COFFEE.test(text) ? 'Coffee & Tea' : 'Restaurants'];
  }
  if (cat === 'Insurance' && sub === 'Health/DentalInsurance') {
    return ['Health', /DENTA/i.test(text) ? 'Dental Insurance' : 'Health Insurance'];
  }
  if (cat === 'Gifts' && sub?.startsWith('SpecificBirthdays')) return ['Gifts & Giving', 'Birthdays'];
  if (cat === 'Gifts' && sub === 'GeneralGifting' && /DONATION/i.test(text)) return ['Gifts & Giving', 'Donations'];
  return MOVES[cat]?.[sub] || null;
}

function moveRow(row: TransactionRow): TransactionRow {
  const out: TransactionRow = { ...row };
  const moved = target(row.cat, row.sub, row.origDesc || row.desc || '');
  if (moved) [out.cat, out.sub] = moved;
  if (row.kind === 'income' && row.sub === 'Other' && (/PAYROLL/i.test(row.desc || '') || /paycheck/i.test(row.bankCategory || ''))) {
    out.sub = 'Salary';
  }
  if (row.splitParent) out.splitParent = moveRow(row.splitParent);
  return out;
}

function moveRule(rule: MerchantRule): MerchantRule {
  const out: MerchantRule = { ...rule, votes: {} };
  for (const [vote, n] of Object.entries(rule.votes || {})) {
    const [cat, sub] = vote.split('\u0000');
    const [c, s] = target(cat, sub, rule.key) || [cat, sub];
    const next = `${c}\u0000${s}`;
    out.votes[next] = (out.votes[next] || 0) + n;
  }
  if (rule.manual) {
    const moved = target(rule.manual.cat, rule.manual.sub, rule.key);
    out.manual = moved ? { ...rule.manual, cat: moved[0], sub: moved[1] } : rule.manual;
  }
  return out;
}

const MIXED_STORES = ['WAL MART', 'WM SUPERCENTER', 'WALMART COM', 'AMAZON MKTPL', 'AMAZON MKTPLACE', 'AMAZON COM'];

export function pinMixedStores(rules: RuleMap): RuleMap {
  const next: RuleMap = { ...rules };
  for (const key of MIXED_STORES) {
    next[key] = {
      ...(next[key] || { key, votes: {} }),
      manual: { kind: 'expense', cat: 'Household', sub: 'Mixed Store Run', rowId: 'taxonomy-2' },
      mixed: true,
      storeDefault: true,
    };
  }
  return next;
}

export function migrateData({
  tx = [],
  rules,
  categories,
  budgets,
}: {
  tx?: TransactionRow[];
  rules?: RuleMap;
  categories?: CategoryMap;
  budgets?: BudgetMap;
}): { tx: TransactionRow[]; rules: RuleMap; categories: CategoryMap; budgets: BudgetMap } {
  const nextRules = pinMixedStores(
    Object.fromEntries(Object.entries(rules || {}).map(([k, r]) => [k, moveRule(r)])),
  );

  const nextCategories = structuredClone(DEFAULT_CATEGORIES);
  for (const [cat, subs] of Object.entries(categories || {})) {
    for (const sub of subs) {
      const mapped = target(cat, sub, '');
      const destCat = mapped ? mapped[0] : cat;
      const destSub = mapped ? mapped[1] : sub;
      if (nextCategories[destCat]?.includes(destSub)) continue;
      nextCategories[destCat] = nextCategories[destCat] || [];
      nextCategories[destCat].push(destSub);
    }
  }

  const nextBudgets: BudgetMap = {};
  for (const [cat, cents] of Object.entries(budgets || {})) {
    const name = BUDGET_MOVES[cat] || cat;
    nextBudgets[name] = (nextBudgets[name] || 0) + cents;
  }

  return { tx: tx.map(moveRow), rules: nextRules, categories: nextCategories, budgets: nextBudgets };
}

function renameClothingRow(row: TransactionRow): { row: TransactionRow; changed: boolean } {
  let changed = false;
  let next = row;
  if (row.cat === 'Clothing') {
    next = { ...next, cat: CLOTHING };
    changed = true;
  }
  if (row.splitParent?.cat === 'Clothing') {
    next = { ...next, splitParent: { ...row.splitParent, cat: CLOTHING } };
    changed = true;
  }
  return { row: next, changed };
}

/** Incremental v3 -> v4 upgrade: renames "Clothing" to "Clothing & Accessories" and adds accessory subcategories. */
export function migrateClothingCategory({
  tx = [],
  rules,
  categories,
  budgets,
}: {
  tx?: TransactionRow[];
  rules?: RuleMap;
  categories?: CategoryMap;
  budgets?: BudgetMap;
}): {
  tx: TransactionRow[];
  changedTx: TransactionRow[];
  rules: RuleMap;
  rulesChanged: boolean;
  categories: CategoryMap | undefined;
  categoriesChanged: boolean;
  budgets: BudgetMap;
  budgetsChanged: boolean;
} {
  const changedTx: TransactionRow[] = [];
  const nextTx = tx.map(r => {
    const res = renameClothingRow(r);
    if (res.changed) changedTx.push(res.row);
    return res.row;
  });

  let rulesChanged = false;
  const nextRules: RuleMap = {};
  for (const [key, rule] of Object.entries(rules || {})) {
    let ruleModified = false;
    const nextVotes: Record<string, number> = {};
    for (const [vote, n] of Object.entries(rule.votes || {})) {
      const [cat, sub] = vote.split('\u0000');
      if (cat === 'Clothing') {
        const mapped = `${CLOTHING}\u0000${sub}`;
        nextVotes[mapped] = (nextVotes[mapped] || 0) + n;
        ruleModified = true;
      } else {
        nextVotes[vote] = (nextVotes[vote] || 0) + n;
      }
    }
    let nextManual = rule.manual;
    if (rule.manual?.cat === 'Clothing') {
      nextManual = { ...rule.manual, cat: CLOTHING };
      ruleModified = true;
    }
    if (ruleModified) {
      rulesChanged = true;
      nextRules[key] = { ...rule, votes: nextVotes, manual: nextManual };
    } else {
      nextRules[key] = rule;
    }
  }

  let categoriesChanged = false;
  let nextCategories: CategoryMap | undefined = categories;
  if (categories && ('Clothing' in categories || CLOTHING in categories)) {
    const mergedSubs: string[] = [];
    const addSub = (s: string) => {
      if (s && !mergedSubs.includes(s)) mergedSubs.push(s);
    };
    for (const s of categories['Clothing'] || []) addSub(s);
    for (const s of categories[CLOTHING] || []) addSub(s);
    for (const s of DEFAULT_CATEGORIES[CLOTHING] || []) addSub(s);

    const rebuilt: CategoryMap = {};
    let inserted = false;
    for (const [cat, subs] of Object.entries(categories)) {
      if (cat === 'Clothing' || cat === CLOTHING) {
        if (!inserted) {
          rebuilt[CLOTHING] = mergedSubs;
          inserted = true;
        }
      } else {
        rebuilt[cat] = subs;
      }
    }
    const prevSubs = categories[CLOTHING] || [];
    if ('Clothing' in categories || mergedSubs.length !== prevSubs.length || mergedSubs.some((s, i) => s !== prevSubs[i])) {
      categoriesChanged = true;
      nextCategories = rebuilt;
    }
  }

  let budgetsChanged = false;
  const nextBudgets: BudgetMap = { ...(budgets || {}) };
  if ('Clothing' in nextBudgets) {
    nextBudgets[CLOTHING] = (nextBudgets[CLOTHING] || 0) + nextBudgets['Clothing'];
    delete nextBudgets['Clothing'];
    budgetsChanged = true;
  }

  return {
    tx: nextTx,
    changedTx,
    rules: nextRules,
    rulesChanged,
    categories: nextCategories,
    categoriesChanged,
    budgets: nextBudgets,
    budgetsChanged,
  };
}
