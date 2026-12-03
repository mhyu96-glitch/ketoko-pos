import { db } from '../db';
import { normalizeStoreId } from '../utils/customerAccess';

export interface AutoBackupConfig {
  enabled: boolean;
  intervalMinutes: number;
  backupAfterTransaction: boolean;
  keepDailyCopies: number;
  folderName?: string;
  lastBackupAt?: string;
  lastBackupFile?: string;
  lastBackupSizeKb?: number;
  lastBackupError?: string;
}

export type BackupPermissionState = 'granted' | 'prompt' | 'denied' | 'none';

export interface BackupFolderStatus {
  supported: boolean;
  hasFolder: boolean;
  folderName: string;
  permission: BackupPermissionState;
  config: AutoBackupConfig;
}

interface WritableFileStreamLike {
  write: (data: string | Blob | ArrayBuffer) => Promise<void>;
  close: () => Promise<void>;
}

interface FileHandleLike {
  createWritable: () => Promise<WritableFileStreamLike>;
}

interface DirectoryHandleLike {
  name: string;
  queryPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'prompt' | 'denied'>;
  requestPermission?: (desc?: { mode?: 'read' | 'readwrite' }) => Promise<'granted' | 'prompt' | 'denied'>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FileHandleLike>;
  removeEntry?: (name: string) => Promise<void>;
  keys?: () => AsyncIterableIterator<string>;
}

const HANDLE_DB_NAME = 'KetokoPOS_BackupHandles';
const HANDLE_STORE_NAME = 'handles';
const CFG_PREFIX = 'ketoko_autobackup_cfg_';
const EVENT_NAME = 'ketoko_autobackup_updated';

const DEFAULT_CONFIG: AutoBackupConfig = {
  enabled: true,
  intervalMinutes: 30,
  backupAfterTransaction: true,
  keepDailyCopies: 14,
};

export function isFolderBackupSupported(): boolean {
  return typeof window !== 'undefined' && typeof (window as any).showDirectoryPicker === 'function';
}

function getConfigKey(storeId: string): string {
  return `${CFG_PREFIX}${normalizeStoreId(storeId)}`;
}

export function loadAutoBackupConfig(storeId: string): AutoBackupConfig {
  try {
    const raw = localStorage.getItem(getConfigKey(storeId));
    if (raw) {
      return { ...DEFAULT_CONFIG, ...JSON.parse(raw) };
    }
  } catch {}
  return { ...DEFAULT_CONFIG };
}

export function saveAutoBackupConfig(storeId: string, patch: Partial<AutoBackupConfig>): AutoBackupConfig {
  const next = { ...loadAutoBackupConfig(storeId), ...patch };
  try {
    localStorage.setItem(getConfigKey(storeId), JSON.stringify(next));
  } catch {}
  dispatchBackupUpdated(storeId);
  return next;
}

function dispatchBackupUpdated(storeId: string): void {
  try {
    window.dispatchEvent(new CustomEvent(EVENT_NAME, { detail: { storeId: normalizeStoreId(storeId) } }));
  } catch {}
}

export function onAutoBackupUpdated(cb: () => void): () => void {
  window.addEventListener(EVENT_NAME, cb);
  return () => window.removeEventListener(EVENT_NAME, cb);
}

// --- Native IndexedDB tiny helper for storing FileSystemDirectoryHandle ---
function openHandleDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const idb = req.result;
      if (!idb.objectStoreNames.contains(HANDLE_STORE_NAME)) {
        idb.createObjectStore(HANDLE_STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandle(storeId: string, handle: DirectoryHandleLike): Promise<void> {
  const idb = await openHandleDb();
  return new Promise((resolve, reject) => {
    const tx = idb.transaction(HANDLE_STORE_NAME, 'readwrite');
    tx.objectStore(HANDLE_STORE_NAME).put(handle, normalizeStoreId(storeId));
    tx.oncomplete = () => { idb.close(); resolve(); };
    tx.onerror = () => { idb.close(); reject(tx.error); };
  });
}

async function loadDirHandle(storeId: string): Promise<DirectoryHandleLike | null> {
  try {
    const idb = await openHandleDb();
    return await new Promise((resolve, reject) => {
      const tx = idb.transaction(HANDLE_STORE_NAME, 'readonly');
      const req = tx.objectStore(HANDLE_STORE_NAME).get(normalizeStoreId(storeId));
      req.onsuccess = () => { idb.close(); resolve((req.result as DirectoryHandleLike) || null); };
      req.onerror = () => { idb.close(); reject(req.error); };
    });
  } catch {
    return null;
  }
}

async function deleteDirHandle(storeId: string): Promise<void> {
  try {
    const idb = await openHandleDb();
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(HANDLE_STORE_NAME, 'readwrite');
      tx.objectStore(HANDLE_STORE_NAME).delete(normalizeStoreId(storeId));
      tx.oncomplete = () => { idb.close(); resolve(); };
      tx.onerror = () => { idb.close(); reject(tx.error); };
    });
  } catch {}
}

export async function getBackupFolderStatus(storeId: string): Promise<BackupFolderStatus> {
  const supported = isFolderBackupSupported();
  const config = loadAutoBackupConfig(storeId);
  if (!supported) {
    return { supported: false, hasFolder: false, folderName: '', permission: 'none', config };
  }
  const handle = await loadDirHandle(storeId);
  if (!handle) {
    return { supported: true, hasFolder: false, folderName: '', permission: 'none', config };
  }
  let permission: BackupPermissionState = 'prompt';
  try {
    if (typeof handle.queryPermission === 'function') {
      permission = await handle.queryPermission({ mode: 'readwrite' });
    } else {
      permission = 'granted';
    }
  } catch {
    permission = 'prompt';
  }
  return {
    supported: true,
    hasFolder: true,
    folderName: handle.name || config.folderName || 'Folder Backup',
    permission,
    config,
  };
}

export async function pickBackupFolder(storeId: string): Promise<{ ok: boolean; folderName?: string; message: string }> {
  if (!isFolderBackupSupported()) {
    return { ok: false, message: 'Browser ini belum mendukung pilihan folder langsung. Gunakan Chrome atau Microsoft Edge.' };
  }
  try {
    const handle: DirectoryHandleLike = await (window as any).showDirectoryPicker({
      id: 'ketoko-pos-backup',
      mode: 'readwrite',
      startIn: 'documents',
    });
    await saveDirHandle(storeId, handle);
    saveAutoBackupConfig(storeId, {
      enabled: true,
      folderName: handle.name,
      lastBackupError: undefined,
    });
    const run = await runBackupToFolder(storeId, 'manual');
    return {
      ok: run.ok,
      folderName: handle.name,
      message: run.ok
        ? `Folder "${handle.name}" berhasil dipilih & backup pertama tersimpan (${run.fileName}).`
        : `Folder "${handle.name}" terpilih, namun gagal menulis backup: ${run.message}`,
    };
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      return { ok: false, message: 'Pemilihan folder dibatalkan.' };
    }
    return { ok: false, message: err?.message || 'Gagal membuka pemilih folder.' };
  }
}

export async function requestBackupFolderPermission(storeId: string): Promise<{ ok: boolean; message: string }> {
  const handle = await loadDirHandle(storeId);
  if (!handle) {
    return { ok: false, message: 'Folder backup belum dipilih.' };
  }
  try {
    const state =
      typeof handle.requestPermission === 'function'
        ? await handle.requestPermission({ mode: 'readwrite' })
        : 'granted';
    dispatchBackupUpdated(storeId);
    if (state !== 'granted') {
      return { ok: false, message: 'Izin tulis ke folder backup ditolak.' };
    }
    const run = await runBackupToFolder(storeId, 'permission-resume');
    return {
      ok: run.ok,
      message: run.ok
        ? `Izin folder "${handle.name}" aktif & backup terbaru tersimpan.`
        : run.message,
    };
  } catch (err: any) {
    return { ok: false, message: err?.message || 'Gagal meminta izin folder.' };
  }
}

export async function clearBackupFolder(storeId: string): Promise<void> {
  await deleteDirHandle(storeId);
  saveAutoBackupConfig(storeId, {
    enabled: false,
    folderName: undefined,
    lastBackupError: undefined,
  });
}

function matchesStore(row: any, targetStoreId: string): boolean {
  const raw = row?.store_id ? normalizeStoreId(String(row.store_id)) : 'store-01';
  return raw === targetStoreId;
}

export async function buildStoreBackupPayload(storeId: string) {
  const normStore = normalizeStoreId(storeId);
  const [
    prods,
    trxs,
    custs,
    sups,
    debts,
    recs,
    purchases,
    pReturns,
    sReturns,
    movements,
    dbUsers,
    memberDeposits,
  ] = await Promise.all([
    db.products.toArray(),
    db.transactions.toArray(),
    db.customers.toArray(),
    db.suppliers.toArray(),
    db.debts.toArray(),
    db.receivables.toArray(),
    db.purchases.toArray(),
    db.purchaseReturns.toArray(),
    db.salesReturns.toArray(),
    db.stockMovements.toArray(),
    db.users.toArray(),
    db.memberDeposits.toArray(),
  ]);

  let storeProfile: any = null;
  try {
    const rawProfile = localStorage.getItem('ketoko_store_profile');
    if (rawProfile) storeProfile = JSON.parse(rawProfile);
  } catch {}

  return {
    app: 'KetokoPOS',
    version: '2.0.0',
    store_id: normStore,
    timestamp: new Date().toISOString(),
    storeProfile,
    data: {
      products: prods.filter((r) => matchesStore(r, normStore)),
      transactions: trxs.filter((r) => matchesStore(r, normStore)),
      customers: custs.filter((r) => matchesStore(r, normStore)),
      suppliers: sups.filter((r) => matchesStore(r, normStore)),
      debts: debts.filter((r) => matchesStore(r, normStore)),
      receivables: recs.filter((r) => matchesStore(r, normStore)),
      purchases: purchases.filter((r) => matchesStore(r, normStore)),
      purchaseReturns: pReturns.filter((r) => matchesStore(r, normStore)),
      salesReturns: sReturns.filter((r) => matchesStore(r, normStore)),
      stockMovements: movements.filter((r) => matchesStore(r, normStore)),
      users: dbUsers,
      memberDeposits: memberDeposits.filter((r) => matchesStore(r, normStore)),
    },
  };
}

function getLocalDateStamp(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function slugifyStore(storeId: string): string {
  return normalizeStoreId(storeId).replace(/^store-/, '').replace(/[^a-z0-9_-]/gi, '') || 'toko';
}

async function writeTextFile(dir: DirectoryHandleLike, fileName: string, content: string): Promise<void> {
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  await writable.write(content);
  await writable.close();
}

async function pruneOldDailyBackups(dir: DirectoryHandleLike, prefix: string, keepDays: number): Promise<void> {
  if (!dir.keys || !dir.removeEntry || keepDays <= 0) return;
  try {
    const dailyPattern = new RegExp(`^${prefix}-(\\d{4}-\\d{2}-\\d{2})\\.json$`);
    const matches: string[] = [];
    for await (const name of dir.keys()) {
      if (dailyPattern.test(name)) matches.push(name);
    }
    if (matches.length <= keepDays) return;
    matches.sort(); // oldest YYYY-MM-DD first
    const toRemove = matches.slice(0, matches.length - keepDays);
    for (const oldName of toRemove) {
      await dir.removeEntry(oldName).catch(() => {});
    }
  } catch {}
}

let backupInFlight = false;

export async function runBackupToFolder(
  storeId: string,
  _reason: 'manual' | 'interval' | 'transaction' | 'permission-resume' = 'manual'
): Promise<{ ok: boolean; fileName?: string; sizeKb?: number; message: string }> {
  if (backupInFlight) {
    return { ok: false, message: 'Proses backup sebelumnya masih berjalan...' };
  }
  const handle = await loadDirHandle(storeId);
  if (!handle) {
    return { ok: false, message: 'Folder tujuan backup belum dipilih.' };
  }

  try {
    const perm =
      typeof handle.queryPermission === 'function'
        ? await handle.queryPermission({ mode: 'readwrite' })
        : 'granted';
    if (perm !== 'granted') {
      return { ok: false, message: 'Izin tulis ke folder belum aktif. Klik "Aktifkan Izin Folder Backup".' };
    }

    backupInFlight = true;
    const payload = await buildStoreBackupPayload(storeId);
    const json = JSON.stringify(payload);
    const sizeKb = Math.max(1, Math.round(new Blob([json]).size / 1024));
    const slug = slugifyStore(storeId);
    const prefix = `ketoko-backup-${slug}`;
    const dailyFile = `${prefix}-${getLocalDateStamp()}.json`;
    const latestFile = `${prefix}-TERBARU.json`;

    await writeTextFile(handle, latestFile, json);
    await writeTextFile(handle, dailyFile, json);

    const cfg = loadAutoBackupConfig(storeId);
    await pruneOldDailyBackups(handle, prefix, cfg.keepDailyCopies || 14);

    saveAutoBackupConfig(storeId, {
      folderName: handle.name || cfg.folderName,
      lastBackupAt: new Date().toISOString(),
      lastBackupFile: dailyFile,
      lastBackupSizeKb: sizeKb,
      lastBackupError: undefined,
    });

    return {
      ok: true,
      fileName: dailyFile,
      sizeKb,
      message: `Backup tersimpan di folder "${handle.name}" (${dailyFile} • ${(sizeKb / 1024).toFixed(2)} MB).`,
    };
  } catch (err: any) {
    const msg = err?.message || 'Gagal menulis file ke folder backup.';
    saveAutoBackupConfig(storeId, { lastBackupError: msg });
    return { ok: false, message: msg };
  } finally {
    backupInFlight = false;
  }
}

/**
 * Jalankan penjadwalan backup otomatis di background:
 * 1) Interval berkala (default 30 menit)
 * 2) Debounced otomatis setelah transaksi kasir (maksimal 1x setiap 5 menit agar kasir tidak pernah terbebani)
 */
export function startAutoBackupScheduler(getActiveStoreId: () => string): () => void {
  let trxDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastTrxAutoBackupMs = 0;

  const checkIntervalBackup = async () => {
    const storeId = getActiveStoreId();
    if (!storeId) return;
    const status = await getBackupFolderStatus(storeId);
    if (!status.hasFolder || !status.config.enabled || status.permission !== 'granted') return;

    const intervalMs = Math.max(5, status.config.intervalMinutes || 30) * 60 * 1000;
    const lastMs = status.config.lastBackupAt ? new Date(status.config.lastBackupAt).getTime() : 0;
    if (!lastMs || Date.now() - lastMs >= intervalMs) {
      await runBackupToFolder(storeId, 'interval');
    }
  };

  const handleTransactionCreated = () => {
    const storeId = getActiveStoreId();
    if (!storeId) return;
    const cfg = loadAutoBackupConfig(storeId);
    if (!cfg.enabled || !cfg.backupAfterTransaction) return;

    if (trxDebounceTimer) clearTimeout(trxDebounceTimer);
    const minCooldownMs = 5 * 60 * 1000; // minimal jeda 5 menit antar auto-backup pasca transaksi
    const waitMs = Math.max(20_000, minCooldownMs - (Date.now() - lastTrxAutoBackupMs));
    trxDebounceTimer = setTimeout(async () => {
      const currentStore = getActiveStoreId();
      const status = await getBackupFolderStatus(currentStore);
      if (!status.hasFolder || !status.config.enabled || status.permission !== 'granted') return;
      const res = await runBackupToFolder(currentStore, 'transaction');
      if (res.ok) lastTrxAutoBackupMs = Date.now();
    }, waitMs);
  };

  const intervalId = setInterval(() => {
    checkIntervalBackup().catch(() => {});
  }, 60_000);

  // Cek 15 detik setelah app siap (kalau izin sudah granted dan jadwal lewat)
  const bootTimer = setTimeout(() => {
    checkIntervalBackup().catch(() => {});
  }, 15_000);

  window.addEventListener('ketoko_transaction_created', handleTransactionCreated);

  return () => {
    clearInterval(intervalId);
    clearTimeout(bootTimer);
    if (trxDebounceTimer) clearTimeout(trxDebounceTimer);
    window.removeEventListener('ketoko_transaction_created', handleTransactionCreated);
  };
}
