import { Injectable, inject } from '@angular/core';
import type { ExportedChunk, PulledChunk } from '../kit/cloud-sync';
import { CloudSyncService } from '../kit/cloud-sync.service';
import { ThemeService } from '../kit/theme.service';
import { DEFAULT_CATEGORIES } from '../domain/classify';
import { TAXONOMY } from '../domain/migrate';
import type {
  BudgetMap,
  CategoryMap,
  CsvMapConfig,
  ImportBatch,
  RuleMap,
} from '../domain/models';
import {
  RULES_CHUNK_ID,
  SETTINGS_CHUNK_ID,
  buildMoneyChunks,
  cleanMoneySyncLedger,
  mergeMoneyChunks,
  txChunkId,
  type MoneySnapshot,
  type MoneySyncLedger,
} from '../domain/sync-merge';
import { LockService } from './lock.service';
import { MoneyStateService } from './money-state.service';
import { MoneyStoreService, type MoneyStoreMutation } from './money-store.service';

@Injectable({ providedIn: 'root' })
export class MoneySyncService {
  private readonly cloudSync = inject(CloudSyncService);
  private readonly store = inject(MoneyStoreService);
  private readonly state = inject(MoneyStateService);
  private readonly lock = inject(LockService);
  private readonly themeSvc = inject(ThemeService);

  private ledgerQueue: Promise<void> = Promise.resolve();
  private lastRulesJson: Record<string, string> = {};
  private lastBatchesJson: Record<string, string> = {};
  private started = false;

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    this.store.setMutationListener(mutation => {
      this.queueMutation(mutation);
    });
    this.themeSvc.setChangeListener(() => {
      this.queueThemeChange();
    });

    await this.cloudSync.configure({
      appId: 'money-manager',
      requireEncryption: true,
      exportChunks: chunkIds => this.exportChunks(chunkIds),
      mergeChunks: chunks => this.mergeChunks(chunks),
      clearLocalData: async () => {
        this.themeSvc.setTheme('system', { silent: true });
        this.lock.clearLockState();
        await this.state.clearLocalOnSignOut();
        this.lastRulesJson = {};
        this.lastBatchesJson = {};
      },
    });
  }

  private collectDirtyChunks(mutation: MoneyStoreMutation): string[] {
    const dirty = new Set<string>();
    if (mutation.kind === 'tx') {
      for (const r of mutation.upserted) dirty.add(txChunkId(r));
      for (const d of mutation.deleted) dirty.add(d.chunkId);
    } else if (mutation.kind === 'kv') {
      dirty.add(mutation.key === 'rules' ? RULES_CHUNK_ID : SETTINGS_CHUNK_ID);
    } else if (mutation.kind === 'replaceAll') {
      for (const d of mutation.prevTx) dirty.add(d.chunkId);
      for (const r of mutation.nextTx) dirty.add(txChunkId(r));
      dirty.add(RULES_CHUNK_ID);
      dirty.add(SETTINGS_CHUNK_ID);
    }
    return Array.from(dirty);
  }

  private queueThemeChange(): void {
    const now = Date.now();
    this.ledgerQueue = this.ledgerQueue
      .then(async () => {
        const rawLedger = await this.store.getKv<unknown>('syncLedger');
        const ledger = cleanMoneySyncLedger(rawLedger);
        ledger.uiPrefsUpdatedAt = now;
        await this.store.setKv('syncLedger', ledger);
      })
      .catch(() => {});
    this.cloudSync.markDirty([SETTINGS_CHUNK_ID]);
  }

  private queueMutation(mutation: MoneyStoreMutation): void {
    const now = Date.now();
    const dirtyChunks = this.collectDirtyChunks(mutation);

    this.ledgerQueue = this.ledgerQueue
      .then(async () => {
        const rawLedger = await this.store.getKv<unknown>('syncLedger');
        const ledger = cleanMoneySyncLedger(rawLedger);

        if (mutation.kind === 'tx') {
          for (const r of mutation.upserted) {
            ledger.tx[r.id] = now;
            delete ledger.deletedTx[r.id];
          }
          for (const d of mutation.deleted) {
            delete ledger.tx[d.id];
            ledger.deletedTx[d.id] = { chunkId: d.chunkId, deletedAt: now };
          }
        } else if (mutation.kind === 'kv') {
          if (mutation.key === 'rules') {
            const nextRules = (mutation.value as RuleMap | undefined) || {};
            const nextJson: Record<string, string> = {};
            for (const key of Object.keys(ledger.rules)) {
              if (!(key in nextRules)) {
                delete ledger.rules[key];
                ledger.deletedRules[key] = now;
              }
            }
            for (const [key, rule] of Object.entries(nextRules)) {
              const serialized = JSON.stringify(rule);
              nextJson[key] = serialized;
              if (this.lastRulesJson[key] !== serialized || ledger.rules[key] === undefined) {
                ledger.rules[key] = now;
                delete ledger.deletedRules[key];
              }
            }
            this.lastRulesJson = nextJson;
          } else if (mutation.key === 'batches') {
            const nextBatches = (mutation.value as ImportBatch[] | undefined) || [];
            const nextMap = new Map(nextBatches.map(b => [b.id, b]));
            const nextJson: Record<string, string> = {};
            for (const id of Object.keys(ledger.batches)) {
              if (!nextMap.has(id)) {
                delete ledger.batches[id];
                ledger.deletedBatches[id] = now;
              }
            }
            for (const b of nextBatches) {
              const serialized = JSON.stringify(b);
              nextJson[b.id] = serialized;
              if (this.lastBatchesJson[b.id] !== serialized || ledger.batches[b.id] === undefined) {
                ledger.batches[b.id] = now;
                delete ledger.deletedBatches[b.id];
              }
            }
            this.lastBatchesJson = nextJson;
          } else if (mutation.key === 'categories') {
            ledger.categoriesUpdatedAt = now;
          } else if (mutation.key === 'budgets') {
            ledger.budgetsUpdatedAt = now;
          } else if (mutation.key === 'profiles') {
            ledger.profilesUpdatedAt = now;
          } else if (mutation.key === 'deleted') {
            ledger.deletedUpdatedAt = now;
          } else if (mutation.key === 'taxonomy') {
            ledger.taxonomyUpdatedAt = now;
          }
        } else if (mutation.kind === 'replaceAll') {
          const nextTxIds = new Set(mutation.nextTx.map(r => r.id));
          for (const d of mutation.prevTx) {
            if (!nextTxIds.has(d.id)) {
              delete ledger.tx[d.id];
              ledger.deletedTx[d.id] = { chunkId: d.chunkId, deletedAt: now };
            }
          }
          for (const r of mutation.nextTx) {
            ledger.tx[r.id] = now;
            delete ledger.deletedTx[r.id];
          }

          const nextRuleSet = new Set(mutation.nextRuleKeys);
          for (const k of mutation.prevRuleKeys) {
            if (!nextRuleSet.has(k)) {
              delete ledger.rules[k];
              ledger.deletedRules[k] = now;
            }
          }
          for (const k of mutation.nextRuleKeys) {
            ledger.rules[k] = now;
            delete ledger.deletedRules[k];
          }

          const nextBatchSet = new Set(mutation.nextBatchIds);
          for (const id of mutation.prevBatchIds) {
            if (!nextBatchSet.has(id)) {
              delete ledger.batches[id];
              ledger.deletedBatches[id] = now;
            }
          }
          for (const id of mutation.nextBatchIds) {
            ledger.batches[id] = now;
            delete ledger.deletedBatches[id];
          }

          ledger.categoriesUpdatedAt = now;
          ledger.budgetsUpdatedAt = now;
          ledger.profilesUpdatedAt = now;
          ledger.deletedUpdatedAt = now;
          ledger.taxonomyUpdatedAt = now;
        }

        await this.store.setKv('syncLedger', ledger);
      })
      .catch(() => {});

    if (dirtyChunks.length > 0) {
      this.cloudSync.markDirty(dirtyChunks);
    }
  }

  private runSerialized<T>(work: () => Promise<T>): Promise<T> {
    const next = this.ledgerQueue.then(work, work);
    this.ledgerQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readSnapshot(): Promise<MoneySnapshot> {
    const [tx, rules, categories, budgets, profiles, batches, deleted, taxonomy, rawLedger] =
      await Promise.all([
        this.store.allTx(),
        this.store.getKv<RuleMap>('rules'),
        this.store.getKv<CategoryMap>('categories'),
        this.store.getKv<BudgetMap>('budgets'),
        this.store.getKv<CsvMapConfig[]>('profiles'),
        this.store.getKv<ImportBatch[]>('batches'),
        this.store.getKv<string[]>('deleted'),
        this.store.getKv<number>('taxonomy'),
        this.store.getKv<MoneySyncLedger>('syncLedger'),
      ]);

    const resolvedRules = rules || {};
    const resolvedBatches = batches || [];
    this.lastRulesJson = Object.fromEntries(
      Object.entries(resolvedRules).map(([k, v]) => [k, JSON.stringify(v)]),
    );
    this.lastBatchesJson = Object.fromEntries(
      resolvedBatches.map(b => [b.id, JSON.stringify(b)]),
    );

    return {
      tx,
      rules: resolvedRules,
      categories: categories || structuredClone(DEFAULT_CATEGORIES),
      budgets: budgets || {},
      profiles: profiles || [],
      batches: resolvedBatches,
      deleted: deleted || [],
      taxonomy: typeof taxonomy === 'number' ? taxonomy : TAXONOMY,
      ledger: cleanMoneySyncLedger(rawLedger),
      uiPrefs: {
        theme: this.themeSvc.theme(),
      },
    };
  }

  private async exportChunks(chunkIds?: string[]): Promise<ExportedChunk[]> {
    const snapshot = await this.runSerialized(() => this.readSnapshot());
    return buildMoneyChunks(snapshot, chunkIds);
  }

  private async mergeChunks(remoteChunks: PulledChunk[]): Promise<string[]> {
    if (remoteChunks.length === 0) return [];
    return this.store.exclusive(() => this.mergeAndShow(remoteChunks));
  }

  private async mergeAndShow(remoteChunks: PulledChunk[]): Promise<string[]> {
    const res = await this.runSerialized(async () => {
      const snapshot = await this.readSnapshot();
      const merged = mergeMoneyChunks(snapshot, remoteChunks);
      if (merged.changed) {
        await this.store.applySyncMerge({
          tx: merged.tx,
          rules: merged.rules,
          categories: merged.categories,
          budgets: merged.budgets,
          profiles: merged.profiles,
          batches: merged.batches,
          deleted: merged.deleted,
          taxonomy: merged.taxonomy,
          ledger: merged.ledger,
        });
        this.lastRulesJson = Object.fromEntries(
          Object.entries(merged.rules).map(([k, v]) => [k, JSON.stringify(v)]),
        );
        this.lastBatchesJson = Object.fromEntries(
          merged.batches.map(b => [b.id, JSON.stringify(b)]),
        );
      }
      return merged;
    });
    if (res.changed) {
      if (res.uiPrefs?.theme) {
        this.themeSvc.setTheme(res.uiPrefs.theme, { silent: true });
      }
      await this.state.reloadFromStore();
    }
    return res.localWinsChunks;
  }
}
