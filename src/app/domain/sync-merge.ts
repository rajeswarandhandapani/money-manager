// Pure domain chunking and multi-device merge logic for Money Manager E2EE cloud sync.

import { mergeRecordMap, type ExportedChunk, type PulledChunk } from '../kit/cloud-sync';
import { DEFAULT_CATEGORIES } from './classify';
import { TAXONOMY } from './migrate';
import type {
  BudgetMap,
  CategoryMap,
  CsvMapConfig,
  ImportBatch,
  MerchantRule,
  RuleMap,
  TransactionRow,
} from './models';

export const RULES_CHUNK_ID = 'rules';
export const SETTINGS_CHUNK_ID = 'settings';

const YYYY_MM_RE = /^\d{4}-\d{2}/;

export interface DeletedTxTombstone {
  chunkId: string;
  deletedAt: number;
}

export interface MoneyUiPrefs {
  theme?: string;
}

export interface MoneySyncLedger {
  tx: Record<string, number>;
  deletedTx: Record<string, DeletedTxTombstone>;
  rules: Record<string, number>;
  deletedRules: Record<string, number>;
  batches: Record<string, number>;
  deletedBatches: Record<string, number>;
  categoriesUpdatedAt: number;
  budgetsUpdatedAt: number;
  profilesUpdatedAt: number;
  deletedUpdatedAt: number;
  taxonomyUpdatedAt: number;
  uiPrefsUpdatedAt: number;
}

export interface MoneySnapshot {
  tx: TransactionRow[];
  rules: RuleMap;
  categories: CategoryMap;
  budgets: BudgetMap;
  profiles: CsvMapConfig[];
  batches: ImportBatch[];
  deleted: string[];
  taxonomy: number;
  ledger: MoneySyncLedger;
  uiPrefs?: MoneyUiPrefs;
}

interface SyncRecord<T> {
  item?: T;
  _updatedAt: number;
  _deleted?: boolean;
}

interface TxChunkPayload {
  v: 1;
  kind: 'tx';
  records: Record<string, SyncRecord<TransactionRow>>;
}

interface RulesChunkPayload {
  v: 1;
  kind: 'rules';
  records: Record<string, SyncRecord<MerchantRule>>;
}

interface SettingsChunkPayload {
  v: 1;
  kind: 'settings';
  categories: CategoryMap;
  categoriesUpdatedAt: number;
  budgets: BudgetMap;
  budgetsUpdatedAt: number;
  profiles: CsvMapConfig[];
  profilesUpdatedAt: number;
  deleted: string[];
  deletedUpdatedAt: number;
  taxonomy: number;
  taxonomyUpdatedAt: number;
  batches: Record<string, SyncRecord<ImportBatch>>;
  uiPrefs?: MoneyUiPrefs;
  uiPrefsUpdatedAt: number;
}

export function txChunkId(row: Pick<TransactionRow, 'date'>): string {
  const m = row.date?.match(YYYY_MM_RE);
  return m ? `tx-${m[0]}` : 'tx-other';
}

export function emptyMoneySyncLedger(): MoneySyncLedger {
  return {
    tx: {},
    deletedTx: {},
    rules: {},
    deletedRules: {},
    batches: {},
    deletedBatches: {},
    categoriesUpdatedAt: 0,
    budgetsUpdatedAt: 0,
    profilesUpdatedAt: 0,
    deletedUpdatedAt: 0,
    taxonomyUpdatedAt: 0,
    uiPrefsUpdatedAt: 0,
  };
}

function cleanNumMap(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    }
  }
  return out;
}

function cleanNum(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

export function cleanMoneySyncLedger(raw: unknown): MoneySyncLedger {
  const base = emptyMoneySyncLedger();
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<MoneySyncLedger>;

  base.tx = cleanNumMap(r.tx);
  if (r.deletedTx && typeof r.deletedTx === 'object') {
    for (const [k, v] of Object.entries(r.deletedTx)) {
      if (
        v &&
        typeof v === 'object' &&
        typeof v.chunkId === 'string' &&
        typeof v.deletedAt === 'number' &&
        Number.isFinite(v.deletedAt)
      ) {
        base.deletedTx[k] = { chunkId: v.chunkId, deletedAt: v.deletedAt };
      }
    }
  }
  base.rules = cleanNumMap(r.rules);
  base.deletedRules = cleanNumMap(r.deletedRules);
  base.batches = cleanNumMap(r.batches);
  base.deletedBatches = cleanNumMap(r.deletedBatches);
  base.categoriesUpdatedAt = cleanNum(r.categoriesUpdatedAt);
  base.budgetsUpdatedAt = cleanNum(r.budgetsUpdatedAt);
  base.profilesUpdatedAt = cleanNum(r.profilesUpdatedAt);
  base.deletedUpdatedAt = cleanNum(r.deletedUpdatedAt);
  base.taxonomyUpdatedAt = cleanNum(r.taxonomyUpdatedAt);
  base.uiPrefsUpdatedAt = cleanNum(r.uiPrefsUpdatedAt);
  return base;
}

function buildBatchRecords(
  batches: readonly ImportBatch[],
  ledger: MoneySyncLedger,
): Record<string, SyncRecord<ImportBatch>> {
  const records: Record<string, SyncRecord<ImportBatch>> = {};
  for (const b of batches) {
    records[b.id] = {
      item: b,
      _updatedAt: ledger.batches[b.id] ?? (Date.parse(b.at) || 1),
    };
  }
  for (const [id, deletedAt] of Object.entries(ledger.deletedBatches)) {
    if (!records[id]) {
      records[id] = { _deleted: true, _updatedAt: deletedAt };
    }
  }
  return records;
}

function buildRuleRecords(
  rules: RuleMap,
  ledger: MoneySyncLedger,
): Record<string, SyncRecord<MerchantRule>> {
  const records: Record<string, SyncRecord<MerchantRule>> = {};
  for (const [key, rule] of Object.entries(rules)) {
    records[key] = {
      item: rule,
      _updatedAt: ledger.rules[key] ?? 1,
    };
  }
  for (const [key, deletedAt] of Object.entries(ledger.deletedRules)) {
    if (!records[key]) {
      records[key] = { _deleted: true, _updatedAt: deletedAt };
    }
  }
  return records;
}

function buildSettingsPayload(snapshot: MoneySnapshot): SettingsChunkPayload {
  const { ledger } = snapshot;
  return {
    v: 1,
    kind: 'settings',
    categories: snapshot.categories,
    categoriesUpdatedAt: ledger.categoriesUpdatedAt || 1,
    budgets: snapshot.budgets,
    budgetsUpdatedAt: ledger.budgetsUpdatedAt || 1,
    profiles: snapshot.profiles,
    profilesUpdatedAt: ledger.profilesUpdatedAt || 1,
    deleted: snapshot.deleted,
    deletedUpdatedAt: ledger.deletedUpdatedAt || 1,
    taxonomy: snapshot.taxonomy || TAXONOMY,
    taxonomyUpdatedAt: ledger.taxonomyUpdatedAt || 1,
    batches: buildBatchRecords(snapshot.batches, ledger),
    ...(snapshot.uiPrefs ? { uiPrefs: snapshot.uiPrefs } : {}),
    uiPrefsUpdatedAt: ledger.uiPrefsUpdatedAt || 1,
  };
}

export function buildMoneyChunks(
  snapshot: MoneySnapshot,
  onlyChunkIds?: string[],
): ExportedChunk[] {
  const filterSet = onlyChunkIds ? new Set(onlyChunkIds) : null;
  const { ledger } = snapshot;

  const txChunks = new Map<string, Record<string, SyncRecord<TransactionRow>>>();
  const ensureTxChunk = (cid: string): Record<string, SyncRecord<TransactionRow>> => {
    let map = txChunks.get(cid);
    if (!map) {
      map = {};
      txChunks.set(cid, map);
    }
    return map;
  };

  for (const row of snapshot.tx) {
    const cid = txChunkId(row);
    ensureTxChunk(cid)[row.id] = {
      item: row,
      _updatedAt: ledger.tx[row.id] ?? 1,
    };
  }
  for (const [id, tomb] of Object.entries(ledger.deletedTx)) {
    const map = ensureTxChunk(tomb.chunkId);
    if (!map[id]) {
      map[id] = { _deleted: true, _updatedAt: tomb.deletedAt };
    }
  }

  const ruleRecords = buildRuleRecords(snapshot.rules, ledger);
  const out: ExportedChunk[] = [];

  if (filterSet) {
    for (const cid of filterSet) {
      if (cid.startsWith('tx-')) {
        out.push({
          chunkId: cid,
          data: {
            v: 1,
            kind: 'tx',
            records: txChunks.get(cid) ?? {},
          } satisfies TxChunkPayload,
        });
      } else if (cid === RULES_CHUNK_ID) {
        out.push({
          chunkId: RULES_CHUNK_ID,
          data: {
            v: 1,
            kind: 'rules',
            records: ruleRecords,
          } satisfies RulesChunkPayload,
        });
      } else if (cid === SETTINGS_CHUNK_ID) {
        out.push({
          chunkId: SETTINGS_CHUNK_ID,
          data: buildSettingsPayload(snapshot),
        });
      }
    }
    return out;
  }

  for (const [cid, records] of txChunks.entries()) {
    out.push({
      chunkId: cid,
      data: { v: 1, kind: 'tx', records } satisfies TxChunkPayload,
    });
  }
  if (Object.keys(ruleRecords).length > 0) {
    out.push({
      chunkId: RULES_CHUNK_ID,
      data: { v: 1, kind: 'rules', records: ruleRecords } satisfies RulesChunkPayload,
    });
  }
  out.push({
    chunkId: SETTINGS_CHUNK_ID,
    data: buildSettingsPayload(snapshot),
  });

  return out;
}

export function mergeMoneyChunks(
  local: MoneySnapshot,
  remoteChunks: PulledChunk[],
): {
  tx: TransactionRow[];
  rules: RuleMap;
  categories: CategoryMap;
  budgets: BudgetMap;
  profiles: CsvMapConfig[];
  batches: ImportBatch[];
  deleted: string[];
  taxonomy: number;
  uiPrefs?: MoneyUiPrefs;
  ledger: MoneySyncLedger;
  changed: boolean;
  localWinsChunks: string[];
} {
  const ledger = cleanMoneySyncLedger(local.ledger);
  const txMap = new Map<string, TransactionRow>(local.tx.map(r => [r.id, r]));
  const ruleMap: RuleMap = { ...local.rules };
  const batchMap = new Map<string, ImportBatch>(local.batches.map(b => [b.id, b]));
  let categories: CategoryMap = local.categories || structuredClone(DEFAULT_CATEGORIES);
  let budgets: BudgetMap = local.budgets || {};
  let profiles: CsvMapConfig[] = local.profiles || [];
  let deleted: string[] = local.deleted || [];
  let taxonomy: number = local.taxonomy || TAXONOMY;
  let uiPrefs: MoneyUiPrefs | undefined;
  let changed = false;
  const localWinsChunks = new Set<string>();

  for (const chunk of remoteChunks) {
    if (chunk.deleted || !chunk.data || typeof chunk.data !== 'object') continue;
    const payload = chunk.data as Partial<
      TxChunkPayload | RulesChunkPayload | SettingsChunkPayload
    >;

    if (payload.kind === 'tx' && payload.records && typeof payload.records === 'object') {
      const localRecs: Record<string, SyncRecord<TransactionRow>> = {};
      for (const row of txMap.values()) {
        if (txChunkId(row) === chunk.chunkId) {
          localRecs[row.id] = {
            item: row,
            _updatedAt: ledger.tx[row.id] ?? 1,
          };
        }
      }
      for (const [id, tomb] of Object.entries(ledger.deletedTx)) {
        if (tomb.chunkId === chunk.chunkId && !localRecs[id]) {
          localRecs[id] = { _deleted: true, _updatedAt: tomb.deletedAt };
        }
      }

      const res = mergeRecordMap(
        localRecs,
        payload.records as Record<string, SyncRecord<TransactionRow>>,
      );
      if (res.changed) changed = true;
      if (res.localWins.length > 0) localWinsChunks.add(chunk.chunkId);

      for (const [id, rec] of Object.entries(res.merged)) {
        if (rec._deleted) {
          txMap.delete(id);
          delete ledger.tx[id];
          ledger.deletedTx[id] = {
            chunkId: chunk.chunkId,
            deletedAt: rec._updatedAt || Date.now(),
          };
        } else if (rec.item) {
          txMap.set(id, rec.item);
          ledger.tx[id] = rec._updatedAt || 1;
          delete ledger.deletedTx[id];
        }
      }
    } else if (
      payload.kind === 'rules' &&
      payload.records &&
      typeof payload.records === 'object'
    ) {
      const localRecs = buildRuleRecords(ruleMap, ledger);
      const res = mergeRecordMap(
        localRecs,
        payload.records as Record<string, SyncRecord<MerchantRule>>,
      );
      if (res.changed) changed = true;
      if (res.localWins.length > 0) localWinsChunks.add(RULES_CHUNK_ID);

      for (const [key, rec] of Object.entries(res.merged)) {
        if (rec._deleted) {
          delete ruleMap[key];
          delete ledger.rules[key];
          ledger.deletedRules[key] = rec._updatedAt || Date.now();
        } else if (rec.item) {
          ruleMap[key] = rec.item;
          ledger.rules[key] = rec._updatedAt || 1;
          delete ledger.deletedRules[key];
        }
      }
    } else if (payload.kind === 'settings') {
      const remote = payload as Partial<SettingsChunkPayload>;
      let settingsLocalWins = false;

      const remoteCatTs = cleanNum(remote.categoriesUpdatedAt);
      const localCatTs = ledger.categoriesUpdatedAt || 0;
      if (remoteCatTs > localCatTs && remote.categories && typeof remote.categories === 'object') {
        categories = remote.categories;
        ledger.categoriesUpdatedAt = remoteCatTs;
        changed = true;
      } else if (localCatTs > remoteCatTs) {
        settingsLocalWins = true;
      }

      const remoteBudTs = cleanNum(remote.budgetsUpdatedAt);
      const localBudTs = ledger.budgetsUpdatedAt || 0;
      if (remoteBudTs > localBudTs && remote.budgets && typeof remote.budgets === 'object') {
        budgets = remote.budgets;
        ledger.budgetsUpdatedAt = remoteBudTs;
        changed = true;
      } else if (localBudTs > remoteBudTs) {
        settingsLocalWins = true;
      }

      const remoteProfTs = cleanNum(remote.profilesUpdatedAt);
      const localProfTs = ledger.profilesUpdatedAt || 0;
      if (remoteProfTs > localProfTs && Array.isArray(remote.profiles)) {
        profiles = remote.profiles;
        ledger.profilesUpdatedAt = remoteProfTs;
        changed = true;
      } else if (localProfTs > remoteProfTs) {
        settingsLocalWins = true;
      }

      const remoteDelTs = cleanNum(remote.deletedUpdatedAt);
      const localDelTs = ledger.deletedUpdatedAt || 0;
      if (remoteDelTs > localDelTs && Array.isArray(remote.deleted)) {
        deleted = remote.deleted;
        ledger.deletedUpdatedAt = remoteDelTs;
        changed = true;
      } else if (localDelTs > remoteDelTs) {
        settingsLocalWins = true;
      }

      const remoteTaxTs = cleanNum(remote.taxonomyUpdatedAt);
      const localTaxTs = ledger.taxonomyUpdatedAt || 0;
      if (remoteTaxTs > localTaxTs && typeof remote.taxonomy === 'number') {
        taxonomy = remote.taxonomy;
        ledger.taxonomyUpdatedAt = remoteTaxTs;
        changed = true;
      } else if (localTaxTs > remoteTaxTs) {
        settingsLocalWins = true;
      }

      const remoteUiTs = cleanNum(remote.uiPrefsUpdatedAt);
      const localUiTs = ledger.uiPrefsUpdatedAt || 0;
      if (remoteUiTs > localUiTs && remote.uiPrefs && typeof remote.uiPrefs === 'object') {
        const rawTheme = (remote.uiPrefs as Record<string, unknown>)['theme'];
        if (typeof rawTheme === 'string') {
          uiPrefs = { theme: rawTheme };
        }
        ledger.uiPrefsUpdatedAt = remoteUiTs;
        changed = true;
      } else if (localUiTs > remoteUiTs) {
        settingsLocalWins = true;
      }

      if (remote.batches && typeof remote.batches === 'object') {
        const localBatches = buildBatchRecords(Array.from(batchMap.values()), ledger);
        const batchRes = mergeRecordMap(localBatches, remote.batches);
        if (batchRes.changed) changed = true;
        if (batchRes.localWins.length > 0) settingsLocalWins = true;

        for (const [id, rec] of Object.entries(batchRes.merged)) {
          if (rec._deleted) {
            batchMap.delete(id);
            delete ledger.batches[id];
            ledger.deletedBatches[id] = rec._updatedAt || Date.now();
          } else if (rec.item) {
            batchMap.set(id, rec.item);
            ledger.batches[id] = rec._updatedAt || 1;
            delete ledger.deletedBatches[id];
          }
        }
      }

      if (settingsLocalWins) localWinsChunks.add(SETTINGS_CHUNK_ID);
    }
  }

  const sortedBatches = Array.from(batchMap.values()).sort((a, b) => b.at.localeCompare(a.at));

  return {
    tx: Array.from(txMap.values()),
    rules: ruleMap,
    categories,
    budgets,
    profiles,
    batches: sortedBatches,
    deleted,
    taxonomy,
    ...(uiPrefs ? { uiPrefs } : {}),
    ledger,
    changed,
    localWinsChunks: Array.from(localWinsChunks),
  };
}
