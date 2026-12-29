// Everything is kept in this browser's IndexedDB. Backups and cloud sync payloads are encrypted before leaving it.

import { Injectable } from '@angular/core';
import { createDb, requestPersist } from '../kit/idb';
import type {
  BudgetMap,
  CategoryMap,
  CsvMapConfig,
  ImportBatch,
  LockRecord,
  RuleMap,
  TransactionRow,
} from '../domain/models';
import { createExclusive } from '../domain/exclusive';
import { txChunkId, type MoneySyncLedger } from '../domain/sync-merge';

export const KV_KEYS = [
  'rules',
  'categories',
  'profiles',
  'batches',
  'deleted',
  'budgets',
  'taxonomy',
] as const;

export type SyncedKvKey = (typeof KV_KEYS)[number];
const SYNCED_KV_SET = new Set<string>(KV_KEYS);

export type MoneyStoreMutation =
  | { kind: 'tx'; upserted: TransactionRow[]; deleted: Array<{ id: string; chunkId: string }> }
  | { kind: 'kv'; key: SyncedKvKey; value: unknown }
  | {
      kind: 'replaceAll';
      prevTx: Array<{ id: string; chunkId: string }>;
      prevRuleKeys: string[];
      prevBatchIds: string[];
      nextTx: TransactionRow[];
      nextRuleKeys: string[];
      nextBatchIds: string[];
    };

const ITERATIONS = 600000;

const b64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, b => String.fromCharCode(b)).join(''));

const unb64 = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function keyFrom(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: KeyUsage,
): Promise<CryptoKey> {
  const raw = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    raw,
    { name: 'AES-GCM', length: 256 },
    false,
    [usage],
  );
}

export interface BackupPayload {
  tx?: TransactionRow[];
  rules?: unknown;
  categories?: unknown;
  profiles?: unknown;
  batches?: unknown;
  deleted?: unknown;
  budgets?: unknown;
  taxonomy?: unknown;
}

@Injectable({ providedIn: 'root' })
export class MoneyStoreService {
  // Internal id kept from the app's first name so existing data and backups still open.
  private readonly db = createDb({
    name: 'monthly-expense',
    version: 1,
    stores: [{ name: 'tx', keyPath: 'id' }, { name: 'kv' }],
  });

  /**
   * Changes on this device and changes arriving from a sync take turns. Without this, a sync that has read the
   * data but not yet written it back would erase anything saved in between.
   */
  readonly exclusive = createExclusive();

  private onMutation: ((mutation: MoneyStoreMutation) => void) | null = null;

  setMutationListener(listener: (mutation: MoneyStoreMutation) => void): void {
    this.onMutation = listener;
  }

  allTx(): Promise<TransactionRow[]> {
    return this.db.getAll<TransactionRow>('tx');
  }

  async putTx(rows: TransactionRow[]): Promise<void> {
    if (!rows.length) return;
    requestPersist();
    await this.db.putMany('tx', rows);
    this.onMutation?.({ kind: 'tx', upserted: rows, deleted: [] });
  }

  async deleteTx(ids: string[]): Promise<void> {
    if (!ids.length) return;
    const deleted: Array<{ id: string; chunkId: string }> = [];
    await this.db.run('tx', 'readwrite', tx => {
      const store = tx.objectStore('tx');
      for (const id of ids) {
        const req = store.get(id) as IDBRequest<TransactionRow | undefined>;
        req.onsuccess = () => {
          if (req.result) deleted.push({ id, chunkId: txChunkId(req.result) });
          store.delete(id);
        };
      }
    });
    if (deleted.length) {
      this.onMutation?.({ kind: 'tx', upserted: [], deleted });
    }
  }

  getKv<T>(key: string): Promise<T | undefined> {
    return this.db.getKv<T>(key);
  }

  async setKv<T>(key: string, value: T): Promise<void> {
    await this.db.setKv(key, value);
    if (SYNCED_KV_SET.has(key)) {
      this.onMutation?.({ kind: 'kv', key: key as SyncedKvKey, value });
    }
  }

  async exportAll(): Promise<Record<string, unknown>> {
    const data: Record<string, unknown> = { tx: await this.allTx() };
    for (const k of KV_KEYS) data[k] = await this.getKv(k);
    return data;
  }

  /** Clears every local record. Preserves this device's lock unless clearLock is true (sign-out / user switch). */
  eraseAll(opts?: { silent?: boolean; clearLock?: boolean }): Promise<void> {
    const clearLock = Boolean(opts?.clearLock);
    return this.db.run(['tx', 'kv'], 'readwrite', t => {
      t.objectStore('tx').clear();
      const kv = t.objectStore('kv');
      if (clearLock) {
        kv.clear();
        return;
      }
      const lockReq = kv.get('lock') as IDBRequest<LockRecord | undefined>;
      lockReq.onsuccess = () => {
        kv.clear();
        if (lockReq.result) kv.put(lockReq.result, 'lock');
      };
    });
  }

  async replaceAll(data: BackupPayload): Promise<void> {
    const prevRows = await this.allTx();
    const prevRules = (await this.getKv<Record<string, unknown>>('rules')) || {};
    const prevBatches = (await this.getKv<Array<{ id: string }>>('batches')) || [];
    const nextTx = data.tx || [];

    requestPersist();
    await this.db.run(['tx', 'kv'], 'readwrite', t => {
      const txStore = t.objectStore('tx');
      txStore.clear();
      for (const row of nextTx) txStore.put(row);

      const kv = t.objectStore('kv');
      const lockReq = kv.get('lock') as IDBRequest<LockRecord | undefined>;
      const ledgerReq = kv.get('syncLedger') as IDBRequest<MoneySyncLedger | undefined>;
      lockReq.onsuccess = () => {
        ledgerReq.onsuccess = () => {
          kv.clear();
          if (lockReq.result) kv.put(lockReq.result, 'lock');
          if (ledgerReq.result) kv.put(ledgerReq.result, 'syncLedger');
          const map = data as Record<string, unknown>;
          for (const k of KV_KEYS) {
            if (map[k] !== undefined) kv.put(map[k], k);
          }
        };
      };
    });

    const nextRules = (data.rules as Record<string, unknown> | undefined) || {};
    const nextBatches = (data.batches as Array<{ id: string }> | undefined) || [];
    this.onMutation?.({
      kind: 'replaceAll',
      prevTx: prevRows.map(r => ({ id: r.id, chunkId: txChunkId(r) })),
      prevRuleKeys: Object.keys(prevRules),
      prevBatchIds: prevBatches.map(b => b.id),
      nextTx,
      nextRuleKeys: Object.keys(nextRules),
      nextBatchIds: nextBatches.map(b => b.id),
    });
  }

  async applySyncMerge(data: {
    tx: TransactionRow[];
    rules: RuleMap;
    categories: CategoryMap;
    budgets: BudgetMap;
    profiles: CsvMapConfig[];
    batches: ImportBatch[];
    deleted: string[];
    taxonomy: number;
    ledger: MoneySyncLedger;
  }): Promise<void> {
    requestPersist();
    await this.db.run(['tx', 'kv'], 'readwrite', t => {
      const txStore = t.objectStore('tx');
      txStore.clear();
      for (const row of data.tx) txStore.put(row);

      const kv = t.objectStore('kv');
      const lockReq = kv.get('lock') as IDBRequest<LockRecord | undefined>;
      const backupTaxReq = kv.get('beforeTaxonomy2') as IDBRequest<unknown>;
      lockReq.onsuccess = () => {
        backupTaxReq.onsuccess = () => {
          kv.clear();
          if (lockReq.result) kv.put(lockReq.result, 'lock');
          if (backupTaxReq.result !== undefined) kv.put(backupTaxReq.result, 'beforeTaxonomy2');
          kv.put(data.rules, 'rules');
          kv.put(data.categories, 'categories');
          kv.put(data.budgets, 'budgets');
          kv.put(data.profiles, 'profiles');
          kv.put(data.batches, 'batches');
          kv.put(data.deleted, 'deleted');
          kv.put(data.taxonomy, 'taxonomy');
          kv.put(data.ledger, 'syncLedger');
        };
      };
    });
  }

  async encryptBackup(data: Record<string, unknown>, passphrase: string): Promise<string> {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await keyFrom(passphrase, salt, ITERATIONS, 'encrypt');
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      new TextEncoder().encode(JSON.stringify(data)),
    );
    return JSON.stringify({
      app: 'monthly-expense',
      version: 1,
      iterations: ITERATIONS,
      salt: b64(salt),
      iv: b64(iv),
      data: b64(new Uint8Array(cipher)),
    });
  }

  async decryptBackup(text: string, passphrase: string): Promise<BackupPayload> {
    let file: Record<string, unknown>;
    try {
      file = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error('That file is not a Money Manager backup.');
    }
    if (!file || file['app'] !== 'monthly-expense' || !file['data']) {
      throw new Error('That file is not a Money Manager backup.');
    }
    try {
      const salt = unb64(String(file['salt']));
      const iterations = Number(file['iterations']);
      const iv = unb64(String(file['iv']));
      const payload = unb64(String(file['data']));
      const key = await keyFrom(passphrase, salt, iterations, 'decrypt');
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: iv as BufferSource },
        key,
        payload as BufferSource,
      );
      return JSON.parse(new TextDecoder().decode(plain)) as BackupPayload;
    } catch {
      throw new Error('Wrong passphrase, or the backup file is damaged.');
    }
  }
}
