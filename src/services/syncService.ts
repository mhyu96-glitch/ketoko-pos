import { db, type PendingSyncItem } from '../db';
import { api } from '../api/client';
import { getSupabaseClient, getSupabaseConfig, isHomeLabEndpoint } from '../api/supabaseClient';
import { INITIAL_PRODUCTS } from '../api/mockData';
import type { Transaction, Product, Customer, MemberDepositMutation } from '../types';
import { lanService } from './lanService';
import { notifySaleToTelegram } from './telegramService';
import { resolveStoreFromCurrentHost } from './storeRegistry';
import {
  normalizeStoreId,
  normalizeAccessScope,
  getStoreDisplayName,
  getStoreClusterId,
  getClusterStoreIds,
  isCustomerBelongsToStoreOrCluster,
  isCooperativeStore,
  MAX_EMPLOYEE_ALLOWANCE,
  clampEmployeeAllowance,
  clampEmployeeBalance,
  parseEmployeeMeta,
  encodeEmployeeAddressWithReset,
  getEmployeePinVaultKey,
  extractEmployeePinHash,
  extractPinHashFromText,
  isCustomerCardBlocked,
  preserveCustomerSecurityMetadata
} from '../utils/customerAccess';

// UUID deterministik dari sebuah string (hash sinkron, format UUID v5).
// Dipakai sebagai id baris transaction_items supaya push yang sama berulang
// kali menimpa baris yang sama, bukan menambah salinan baru.
function deterministicUuid(seed: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
    h3 = Math.imul(h3 ^ ch, 2246822519);
    h4 = Math.imul(h4 ^ ch, 3266489917);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h3 ^ (h3 >>> 13), 3266489909);
  h3 = Math.imul(h3 ^ (h3 >>> 16), 2246822507) ^ Math.imul(h4 ^ (h4 >>> 13), 3266489909);
  h4 = Math.imul(h4 ^ (h4 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  const b = hex(h1) + hex(h2) + hex(h3) + hex(h4);
  // (h2 >>> 0) % 4, bukan h2 % 4: di JS, sisa bagi bilangan negatif ikut
  // negatif (mis. -5 % 4 = -1), sehingga '89ab'[-1] = undefined dan id-nya
  // bukan UUID valid -> upsert items gagal total. Dengan >>> 0 hasilnya
  // selalu 0..3. Aman: id yang tadinya valid tidak berubah, karena untuk
  // h2 >= 0 atau h2 % 4 == 0 hasilnya sama; yang berubah hanya seed yang
  // sebelumnya menghasilkan id tidak valid (tidak mungkin ada di DB).
  return `${b.slice(0, 8)}-${b.slice(8, 12)}-5${b.slice(13, 16)}-${'89ab'[(h2 >>> 0) % 4]}${b.slice(17, 20)}-${b.slice(20, 32)}`;
}

function hydrateCloudCustomer(c: Customer, fallbackStoreId: string, existing?: Customer): Customer {
  const sid = c.store_id ? String(c.store_id).trim() : fallbackStoreId;
  const meta = parseEmployeeMeta(c);
  const currentMonth = new Date().toISOString().slice(0, 7);
  const isEmployee = c.type === 'KARYAWAN' || existing?.type === 'KARYAWAN';

  const cloudPin = extractEmployeePinHash(c);
  const localPin = extractEmployeePinHash(existing);
  const pinWasExplicitlyReset = Boolean((c as any)?._pin_reset);
  const resolvedPin =
    cloudPin ||
    (!pinWasExplicitlyReset &&
    localPin &&
    String(existing?.updated_at || '') > String(c.updated_at || '')
      ? localPin
      : null);

  const cloudBlocked = isCustomerCardBlocked(c);
  const localBlocked = isCustomerCardBlocked(existing);
  const resolvedBlocked =
    cloudBlocked ||
    (localBlocked && String(existing?.updated_at || '') > String(c.updated_at || ''));

  const resolvedPhone =
    c.phone && c.phone !== '-'
      ? c.phone
      : existing?.phone && existing.phone !== '-'
        ? existing.phone
        : c.phone || '-';

  if (isEmployee) {
    const allowance = clampEmployeeAllowance(
      c.monthly_allowance ?? existing?.monthly_allowance ?? c.credit_limit ?? MAX_EMPLOYEE_ALLOWANCE
    );
    const resetMonth = meta.reset_month || existing?.last_allowance_reset || currentMonth;
    const isNewMonth = resetMonth !== currentMonth;
    const targetResetMonth = isNewMonth ? currentMonth : resetMonth;

    let balance = allowance;
    if (!isNewMonth) {
      if (c.deposit_balance !== undefined && c.deposit_balance !== null) {
        balance = clampEmployeeBalance(Number(c.deposit_balance), allowance);
      } else if (c.current_debt !== undefined && c.current_debt !== null) {
        balance = clampEmployeeBalance(allowance - (Number(c.current_debt) || 0), allowance);
      } else if (existing?.deposit_balance !== undefined) {
        balance = clampEmployeeBalance(existing.deposit_balance, allowance);
      }
    }

    const preservedAddress = encodeEmployeeAddressWithReset(
      meta.clean_address,
      targetResetMonth,
      true,
      {
        pinHash: resolvedPin,
        isBlocked: resolvedBlocked
      }
    );

    return {
      ...(existing || {}),
      ...c,
      type: 'KARYAWAN',
      store_id: sid,
      store_name: getStoreDisplayName(sid, c.store_name || existing?.store_name),
      access_scope: normalizeAccessScope(c.access_scope ?? existing?.access_scope ?? 'ALL_STORES'),
      phone: resolvedPhone,
      address: preservedAddress,
      pin_hash: resolvedPin || undefined,
      is_card_blocked: resolvedBlocked,
      credit_limit: allowance,
      current_debt: isNewMonth ? 0 : Math.max(0, allowance - balance),
      monthly_allowance: allowance,
      deposit_balance: balance,
      last_allowance_reset: targetResetMonth,
      unit_profile: c.unit_profile || meta.unit_profile || existing?.unit_profile,
      afdeling: c.afdeling || meta.afdeling || existing?.afdeling,
      job_code: c.job_code || meta.job_code || existing?.job_code,
      emp_status: c.emp_status || meta.emp_status || existing?.emp_status
    };
  }

  const preservedAddress = encodeEmployeeAddressWithReset(
    meta.clean_address,
    undefined,
    false,
    {
      pinHash: resolvedPin,
      isBlocked: resolvedBlocked
    }
  );

  return {
    ...(existing || {}),
    ...c,
    store_id: sid,
    store_name: getStoreDisplayName(sid, c.store_name || existing?.store_name),
    access_scope: normalizeAccessScope(c.access_scope ?? existing?.access_scope),
    phone: resolvedPhone,
    address: preservedAddress,
    pin_hash: resolvedPin || undefined,
    is_card_blocked: resolvedBlocked
  };
}

function buildCustomerCloudPayload(c: Customer, fallbackStoreId: string, includeExtended: boolean) {
  const storeId = normalizeStoreId(c.store_id || fallbackStoreId);
  const isEmployee = c.type === 'KARYAWAN';
  const currentMonth = new Date().toISOString().slice(0, 7);
  const allowance = isEmployee
    ? clampEmployeeAllowance(c.monthly_allowance ?? c.credit_limit ?? MAX_EMPLOYEE_ALLOWANCE)
    : (Number(c.credit_limit) || 0);
  const balance = isEmployee
    ? clampEmployeeBalance(c.deposit_balance ?? allowance, allowance)
    : Number(c.deposit_balance !== undefined ? c.deposit_balance : 0);
  const usedQuotaOrDebt = isEmployee
    ? Math.max(0, allowance - balance)
    : (Number(c.current_debt) || 0);
  const encodedAddress = encodeEmployeeAddressWithReset(
    c.address || '-',
    c.last_allowance_reset || currentMonth,
    isEmployee,
    {
      pinHash: extractEmployeePinHash(c),
      isBlocked: isCustomerCardBlocked(c)
    }
  );

  // 11 kolom inti yang 100% dijamin ada di tabel Supabase `customers`
  const core = {
    id: String(c.id).trim(),
    store_id: storeId,
    code: c.code || '',
    name: c.name,
    phone: c.phone || '-',
    address: encodedAddress,
    type: c.type || 'RETAIL',
    credit_limit: allowance,
    current_debt: usedQuotaOrDebt,
    created_at: c.created_at || new Date().toISOString(),
    updated_at: c.updated_at || new Date().toISOString()
  };
  if (!includeExtended) return core;
  return {
    ...core,
    deposit_balance: balance,
    monthly_allowance: isEmployee ? allowance : null,
    last_allowance_reset: isEmployee ? (c.last_allowance_reset || currentMonth) : null,
    store_name: getStoreDisplayName(storeId, c.store_name),
    access_scope: normalizeAccessScope(c.access_scope),
    notes: c.notes || ''
  };
}

async function upsertCustomerBatchWithFallback(supabase: any, rows: Customer[], fallbackStoreId: string) {
  // Tabel Supabase `customers` menggunakan 11 kolom inti standar (saldo dihitung presisi dari credit_limit - current_debt & tag [RST]/[PIN] di address).
  // Langsung kirim corePayload tanpa membuang 1 round-trip gagal 400 PGRST204 yang berisiko memicu timeout!
  const corePayload = rows.map((c) => buildCustomerCloudPayload(c, fallbackStoreId, false));
  return await supabase.from('customers').upsert(corePayload, { onConflict: 'id' });
}

export interface SyncStatusInfo {
  isConfigured: boolean;
  isSyncing: boolean;
  pendingCount: number;
  lastSyncTime: string | null;
  lastError: string | null;
}

export interface CloudRealtimeCallbacks {
  onProductUpdated?: (product: Product) => void;
  onProductDeleted?: (productId: string) => void;
  onCatalogRefreshed?: (info: any) => void;
  onStockUpdated?: (updatedStocks: Array<{ id: string; stock: number }>) => void;
  onTransactionCreated?: (data: any) => void;
  onTransactionDeleted?: (data: any) => void;
  onPurchaseCreated?: (purchase: any) => void;
  onDebtReceivableUpdated?: () => void;
  onReceivableCreated?: (receivable: any) => void;
  onCustomerUpdated?: (customer: Customer) => void;
  onCustomerDeleted?: (customerId: string) => void;
}

export class SyncService {
  private isSyncing = false;
  // Penjaga push transaksi: cegah dua push berjalan bersamaan (timer +
  // manual + antar mesin) yang dulu membuat items dobel karena delete+insert
  // balapan. Penelepon kedua ikut menunggu push yang sedang jalan.
  private pushTransactionsInFlight: Promise<{ pushedCount: number }> | null = null;
  private lastSyncTime: string | null = localStorage.getItem('ketoko_last_sync_time');
  private lastError: string | null = null;
  private cloudLiveChannel: any = null;
  private coopLiveChannel: any = null;
  private channelReadyPromise: Promise<void> | null = null;
  private realtimeCallbacks: CloudRealtimeCallbacks = {};
  private recentCustomerRefreshAt = new Map<string, number>();
  private reachabilityCache: { ok: boolean; expiresAt: number; reason?: string } | null = null;
  // Hemat egress: full pull pelanggan/produk hanya bila sudah lama tidak ditarik.
  // Perubahan antar mesin sudah dikirim instan lewat Realtime broadcast
  // (customer_updated / product_updated / catalog_refreshed), jadi full pull
  // tiap 45 detik hanya memboroskan kuota tanpa menambah data baru.
  private lastCustomerPullAt = 0;
  private lastProductPullAt = 0;
  private lastProductDeltaIso: string | null = null;
  private stockSyncChain: Promise<void> = Promise.resolve();

  public isUsingHomeLab(): boolean {
    return isHomeLabEndpoint(getSupabaseConfig().url);
  }

  private getPendingProductIds(): Set<string> {
    try {
      const raw = localStorage.getItem('ketoko_pending_product_ids');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.map(String));
      }
    } catch {}
    return new Set();
  }

  private markProductPendingSync(productId: string) {
    try {
      const cleanId = String(productId).trim();
      if (!cleanId) return;
      const set = this.getPendingProductIds();
      set.add(cleanId);
      localStorage.setItem('ketoko_pending_product_ids', JSON.stringify(Array.from(set).slice(-1000)));
    } catch {}
  }

  private clearProductPendingSync(productId: string) {
    try {
      const cleanId = String(productId).trim();
      if (!cleanId) return;
      const set = this.getPendingProductIds();
      if (set.delete(cleanId)) {
        localStorage.setItem('ketoko_pending_product_ids', JSON.stringify(Array.from(set)));
      }
    } catch {}
  }

  public getLastCloudIssue(): string | null {
    return this.reachabilityCache && !this.reachabilityCache.ok ? (this.reachabilityCache.reason || this.lastError) : null;
  }

  public invalidateReachabilityCache() {
    this.reachabilityCache = null;
    // Manual sync boleh mencoba lagi: hapus juga blokir kuota yang tersimpan.
    try { localStorage.removeItem('ketoko_supabase_quota_blocked_until'); } catch {}
  }

  public wasCustomerRecentlyRefreshed(idOrCode?: string | null, maxAgeMs = 20000): boolean {
    const key = String(idOrCode || '').trim().toLowerCase();
    if (!key) return false;
    const ts = this.recentCustomerRefreshAt.get(key);
    return Boolean(ts && Date.now() - ts <= maxAgeMs);
  }

  public getActiveStoreId(): string {
    return localStorage.getItem('ketoko_active_store_id') || resolveStoreFromCurrentHost().id || 'store-01';
  }

  public initCloudLiveChannel(callbacks?: CloudRealtimeCallbacks) {
    if (callbacks) {
      this.realtimeCallbacks = { ...this.realtimeCallbacks, ...callbacks };
    }

    const supabase = getSupabaseClient();
    if (!supabase) return null;

    // Server Home Lab memakai Postgres + PostgREST murni (tanpa Realtime WebSocket);
    // sinkronisasi antar komputer Home Lab ditangani oleh delta-sync ringan.
    if (this.isUsingHomeLab()) return null;

    if (this.cloudLiveChannel) {
      return this.cloudLiveChannel;
    }

    let resolveReady: () => void;
    this.channelReadyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    const activeStoreId = this.getActiveStoreId();
    const activeClusterId = getStoreClusterId(activeStoreId);
    const ch = supabase.channel(`ketoko_live_${activeStoreId}`, {
      config: { broadcast: { self: false } }
    });
    // Channel lintas cabang untuk Koperasi (agar Koperasi 1 & Koperasi 2 sinkron saldo karyawan seketika, tetap terisolasi dari store-01)
    const coopCh = activeStoreId !== 'store-01'
      ? supabase.channel(
          activeClusterId === 'cluster-koperasi-msl'
            ? 'ketoko_live_coop_central'
            : `ketoko_live_cluster_${activeClusterId}`,
          { config: { broadcast: { self: false } } }
        )
      : null;

    const setupChannelListeners = (targetChannel: any) => {
      targetChannel.on('broadcast', { event: 'product_updated' }, ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        const prod = payload as Product;
        if (prod && prod.id) {
          if (this.getDeletedProductIds().has(String(prod.id))) return;
          db.products.put(prod).catch(() => {});
          this.realtimeCallbacks.onProductUpdated?.(prod);
        }
      })
      .on('broadcast', { event: 'product_deleted' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        const prodId = String(payload?.id || payload?.product_id || '').trim();
        if (prodId) {
          this.markProductDeletedLocally(prodId);
          await db.products.delete(prodId).catch(() => {});
          this.realtimeCallbacks.onProductDeleted?.(prodId);
        }
      })
      .on('broadcast', { event: 'catalog_refreshed' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        console.log('[SyncService] Katalog diperbarui di Cloud oleh komputer lain:', payload);
        await this.pullFromSupabase().catch(() => {});
        this.realtimeCallbacks.onCatalogRefreshed?.(payload);
      })
      .on('broadcast', { event: 'purchase_created' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        if (payload && payload.id) {
          await db.purchases.put(payload).catch(() => {});
          this.realtimeCallbacks.onPurchaseCreated?.(payload);
        }
      })
      .on('broadcast', { event: 'transaction_created' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        const trx = payload?.transaction || (payload?.items ? payload : null);
        const trxStore = trx?.store_id || payload?.store_id || activeStore;
        const sameStore = trxStore === activeStore;
        const sameCluster = isCustomerBelongsToStoreOrCluster(trxStore, activeStore);
        if (!sameStore && !sameCluster) return;

        if (trx && trx.id) {
          await db.transactions.put(trx).catch(() => {});
        }
        // Stok fisik rak HANYA dikurangi jika terjadi di cabang toko yang persis sama
        if (sameStore && payload?.updated_stocks && Array.isArray(payload.updated_stocks)) {
          for (const s of payload.updated_stocks) {
            db.products.update(String(s.id), { stock: Number(s.stock) || 0 }).catch(() => {});
          }
        }
        if (sameStore) {
          this.realtimeCallbacks.onTransactionCreated?.(payload);
        } else if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ketoko_transactions_refreshed'));
        }
      })
      .on('broadcast', { event: 'transaction_updated' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        const trx = payload?.transaction || (payload?.items ? payload : null);
        const trxStore = trx?.store_id || payload?.store_id || activeStore;
        const sameStore = trxStore === activeStore;
        const sameCluster = isCustomerBelongsToStoreOrCluster(trxStore, activeStore);
        if (!sameStore && !sameCluster) return;

        if (trx && trx.id) {
          await db.transactions.put(trx).catch(() => {});
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ketoko_transaction_updated', { detail: { transaction: trx } }));
          }
        }
        if (sameStore && payload?.updated_stocks && Array.isArray(payload.updated_stocks)) {
          for (const s of payload.updated_stocks) {
            db.products.update(String(s.id), { stock: Number(s.stock) || 0 }).catch(() => {});
          }
          this.realtimeCallbacks.onStockUpdated?.(payload.updated_stocks);
        }
      })
      .on('broadcast', { event: 'transaction_deleted' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        const trxStore = payload?.store_id || activeStore;
        const sameStore = !payload?.store_id || trxStore === activeStore;
        const sameCluster = isCustomerBelongsToStoreOrCluster(trxStore, activeStore);
        if (!sameStore && !sameCluster) return;

        const trxId = payload?.transaction_id || payload?.id;
        if (trxId) {
          this.markTransactionDeletedLocally(trxId);
          await db.transactions.delete(trxId).catch(() => {});
          await db.syncQueue.delete(trxId).catch(() => {});
        }
        if (sameStore && payload?.updated_stocks && Array.isArray(payload.updated_stocks)) {
          for (const s of payload.updated_stocks) {
            db.products.update(String(s.id), { stock: Number(s.stock) || 0 }).catch(() => {});
          }
        }
        this.realtimeCallbacks.onTransactionDeleted?.(sameStore ? payload : { transaction_id: trxId });
      })
      .on('broadcast', { event: 'stock_updated' }, ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        const items = Array.isArray(payload) ? payload : payload?.stocks;
        if (Array.isArray(items)) {
          for (const s of items) {
            db.products.update(String(s.id), { stock: Number(s.stock) || 0 }).catch(() => {});
          }
          this.realtimeCallbacks.onStockUpdated?.(items);
        }
      })
      .on('broadcast', { event: 'debt_receivable_updated' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        await this.syncDebtsAndReceivables().catch(() => {});
        this.realtimeCallbacks.onDebtReceivableUpdated?.();
      })
      .on('broadcast', { event: 'receivable_created' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && payload.store_id !== activeStore) return;
        if (payload && payload.id) {
          await db.receivables.put(payload).catch(() => {});
          this.realtimeCallbacks.onReceivableCreated?.(payload);
        }
      })
      .on('broadcast', { event: 'customer_updated' }, async ({ payload }: any) => {
        const cust = payload as Customer;
        if (cust && cust.id) {
          const activeStore = this.getActiveStoreId();
          if (!isCustomerBelongsToStoreOrCluster(cust.store_id || activeStore, activeStore)) return;
          const existing = await db.customers.get(String(cust.id).trim()).catch(() => undefined);
          const normalizedCust = hydrateCloudCustomer(cust, activeStore, existing);
          await db.customers.put(normalizedCust).catch(() => {});
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: normalizedCust }));
          }
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              const bc = new BroadcastChannel('ketoko_customer_sync');
              bc.postMessage({ type: 'CUSTOMER_UPDATED', customer: normalizedCust });
              bc.close();
            }
          } catch {}
          this.realtimeCallbacks.onCustomerUpdated?.(normalizedCust);
        }
      })
      .on('broadcast', { event: 'member_deposit_updated' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        const cust = payload?.customer as Customer | undefined;
        if (cust && cust.id) {
          if (!isCustomerBelongsToStoreOrCluster(cust.store_id || payload?.store_id || activeStore, activeStore)) return;
          const existing = await db.customers.get(String(cust.id).trim()).catch(() => undefined);
          const normalizedCust = hydrateCloudCustomer(cust, activeStore, existing);
          await db.customers.put(normalizedCust).catch(() => {});
          if (payload?.mutation?.id) {
            await db.memberDeposits.put(payload.mutation).catch(() => {});
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: normalizedCust }));
            window.dispatchEvent(
              new CustomEvent('ketoko_member_deposit_updated', {
                detail: { customer: normalizedCust, mutation: payload?.mutation }
              })
            );
          }
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              const bc = new BroadcastChannel('ketoko_customer_sync');
              bc.postMessage({ type: 'CUSTOMER_UPDATED', customer: normalizedCust });
              bc.postMessage({ type: 'MEMBER_DEPOSIT_UPDATED', customer: normalizedCust, mutation: payload?.mutation });
              bc.close();
            }
          } catch {}
          this.realtimeCallbacks.onCustomerUpdated?.(normalizedCust);
        }
      })
      .on('broadcast', { event: 'customers_bulk_synced' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (!isCustomerBelongsToStoreOrCluster(payload?.store_id || activeStore, activeStore)) return;
        await this.pullCustomersFromSupabase().catch(() => {});
      })
      .on('broadcast', { event: 'customer_deleted' }, async ({ payload }: any) => {
        const activeStore = this.getActiveStoreId();
        if (payload?.store_id && !isCustomerBelongsToStoreOrCluster(payload.store_id, activeStore)) return;
        const custId = String(payload?.id || '').trim();
        if (custId) {
          await db.customers.delete(custId).catch(() => {});
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('ketoko_customer_deleted', { detail: { id: custId } }));
          }
          try {
            if (typeof BroadcastChannel !== 'undefined') {
              const bc = new BroadcastChannel('ketoko_customer_sync');
              bc.postMessage({ type: 'CUSTOMER_DELETED', id: custId });
              bc.close();
            }
          } catch {}
          this.realtimeCallbacks.onCustomerDeleted?.(custId);
        }
      });
    };

    setupChannelListeners(ch);
    if (coopCh) {
      setupChannelListeners(coopCh);
      coopCh.subscribe();
    }

    ch.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') {
        console.log('[SyncService] Supabase Realtime Channel terhubung (SUBSCRIBED):', `ketoko_live_${activeStoreId}`);
        resolveReady();
      }
    });

    this.coopLiveChannel = coopCh;
    (this as any).coopChannel = coopCh;
    this.cloudLiveChannel = ch;
    return ch;
  }

  public resetCloudLiveChannel() {
    const supabase = getSupabaseClient();
    if (this.cloudLiveChannel) {
      try {
        if (supabase) supabase.removeChannel(this.cloudLiveChannel);
      } catch {}
      this.cloudLiveChannel = null;
    }
    if (this.coopLiveChannel) {
      try {
        if (supabase) supabase.removeChannel(this.coopLiveChannel);
      } catch {}
      this.coopLiveChannel = null;
      (this as any).coopChannel = null;
    }
    this.channelReadyPromise = null;
  }

  public getCloudLiveChannel() {
    return this.initCloudLiveChannel();
  }

  public async broadcastCloudEvent(event: string, payload: any): Promise<boolean> {
    try {
      const ch = this.initCloudLiveChannel();
      if (!ch) return false;

      if (this.channelReadyPromise) {
        await Promise.race([
          this.channelReadyPromise,
          new Promise((r) => setTimeout(r, 1500))
        ]);
      }

      const activeStoreId = this.getActiveStoreId();
      let finalPayload = payload;
      if (payload && typeof payload === 'object') {
        if (Array.isArray(payload)) {
          finalPayload = { stocks: payload, store_id: activeStoreId };
        } else {
          finalPayload = { ...payload, store_id: payload.store_id || activeStoreId };
        }
      }

      const sendPromises = [
        ch.send({
          type: 'broadcast',
          event,
          payload: finalPayload
        })
      ];

      const coopCh = (this as any).coopChannel;
      if (coopCh) {
        sendPromises.push(
          coopCh.send({
            type: 'broadcast',
            event,
            payload: finalPayload
          }).catch(() => {})
        );
      }

      const results = await Promise.allSettled(sendPromises);
      return results.some((r) => r.status === 'fulfilled' && (r.value === 'ok' || r.value === undefined));
    } catch (err) {
      console.warn('[Sync] Broadcast cloud event error:', err);
      return false;
    }
  }

  /**
   * Pastikan customer tersimpan di Supabase sebelum digunakan sebagai foreign key.
   * PENTING: JANGAN PERNAH menimpa (upsert) baris customer yang sudah ada di Supabase saat sinkron transaksi,
   * karena akan menghapus PIN karyawan ([PIN:...]), status blokir kartu, atau saldo terbaru di Cloud!
   */
  async ensureCustomerExists(supabase: any, customerId: string, customerName?: string): Promise<string | null> {
    if (!customerId) return null;
    const cleanId = String(customerId).trim();
    if (!cleanId) return null;
    const storeId = this.getActiveStoreId();
    try {
      const localCust =
        (await db.customers.get(cleanId).catch(() => null)) ||
        (await db.customers.where('code').equalsIgnoreCase(cleanId).first().catch(() => null));

      const targetId = localCust?.id ? String(localCust.id).trim() : cleanId;

      // 1. Cek apakah customer sudah ada di Supabase berdasarkan ID (TANPA menimpa!)
      const { data: existingById } = await supabase
        .from('customers')
        .select('id')
        .eq('id', targetId)
        .maybeSingle();

      if (existingById?.id) {
        return String(existingById.id);
      }

      // 2. Cek berdasarkan kode NIK bila ada
      const targetCode = localCust?.code?.trim() || cleanId;
      if (targetCode) {
        const { data: existingByCode } = await supabase
          .from('customers')
          .select('id')
          .eq('code', targetCode)
          .limit(1)
          .maybeSingle();

        if (existingByCode?.id) {
          return String(existingByCode.id);
        }
      }

      // 3. Hanya insert jika benar-benar belum ada sama sekali di tabel customers Supabase
      if (localCust) {
        const { error } = await upsertCustomerBatchWithFallback(supabase, [localCust], storeId);
        if (!error) return targetId;
      } else {
        const custData = {
          id: targetId,
          store_id: storeId,
          code: cleanId,
          name: customerName || `Pelanggan ${cleanId}`,
          phone: '-',
          address: '-',
          type: 'RETAIL',
          credit_limit: 0,
          current_debt: 0,
          updated_at: new Date().toISOString()
        };
        const { data, error } = await supabase
          .from('customers')
          .insert(custData)
          .select('id')
          .maybeSingle();
        if (!error && data?.id) return String(data.id);
      }
    } catch {}
    return null;
  }

  /**
   * Pastikan supplier tersimpan di Supabase sebelum digunakan sebagai foreign key
   */
  async ensureSupplierExists(supabase: any, supplierId: string, supplierName?: string): Promise<string | null> {
    if (!supplierId) return null;
    const cleanId = String(supplierId).trim();
    if (!cleanId) return null;
    const storeId = this.getActiveStoreId();
    try {
      const { data, error } = await supabase.from('suppliers').upsert({
        id: cleanId,
        store_id: storeId,
        name: supplierName || `Supplier ${cleanId}`
      }, { onConflict: 'id' }).select('id').single();
      if (!error && data?.id) return String(data.id);
      if (!error) return cleanId;
    } catch {}
    return null;
  }

  getStatus(): SyncStatusInfo {
    const config = getSupabaseConfig();
    return {
      isConfigured: config.isConfigured,
      isSyncing: this.isSyncing,
      pendingCount: 0,
      lastSyncTime: this.lastSyncTime,
      lastError: this.lastError
    };
  }

  private notifyStatusChange() {
    this.getPendingCount().then((count) => {
      window.dispatchEvent(new CustomEvent('ketoko_sync_status_updated', {
        detail: {
          isConfigured: getSupabaseConfig().isConfigured,
          isSyncing: this.isSyncing,
          pendingCount: count,
          lastSyncTime: this.lastSyncTime,
          lastError: this.lastError
        }
      }));
    });
  }

  /**
   * Pre-flight health check cepat (maksimal 3.5 detik) dengan cache & circuit-breaker.
   * Mencegah sinkronisasi macet & menghentikan banjir request saat Supabase terkena 402 (exceed_egress_quota) / 522 / offline.
   */
  async isSupabaseReachable(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
    const supabase = getSupabaseClient();
    if (!supabase) return false;

    // Blokir kuota yang tersimpan (tetap berlaku walau halaman di-refresh),
    // supaya aplikasi tidak terus-menerus menghantam Supabase yang sedang 402.
    try {
      const blockedUntil = Number(localStorage.getItem('ketoko_supabase_quota_blocked_until') || 0);
      if (blockedUntil && Date.now() < blockedUntil) {
        this.lastError = 'Kuota Egress Supabase Cloud penuh (HTTP 402). Perlu project Supabase baru atau upgrade kuota.';
        this.reachabilityCache = { ok: false, expiresAt: blockedUntil, reason: this.lastError };
        return false;
      }
    } catch {}

    if (this.reachabilityCache && Date.now() < this.reachabilityCache.expiresAt) {
      return this.reachabilityCache.ok;
    }

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 3500);
      const res = await supabase
        .from('store_settings')
        .select('id', { count: 'exact', head: true })
        .abortSignal(controller.signal);
      clearTimeout(timeoutId);

      const errMsg = String(res.error?.message || '');
      if (
        res.error &&
        (res.status === 402 ||
          res.status === 522 ||
          res.status === 503 ||
          res.status === 502 ||
          res.status === 0 ||
          /exceed_egress_quota|restricted|spend cap/i.test(errMsg))
      ) {
        const isQuota = res.status === 402 || /exceed_egress_quota|restricted|spend cap/i.test(errMsg);
        const reason = isQuota
          ? 'Kuota Egress Supabase Cloud penuh (HTTP 402). Perlu project Supabase baru atau upgrade kuota.'
          : `Server Cloud sedang sibuk/offline (HTTP ${res.status}).`;
        this.lastError = reason;
        // Kuota 402 bukan gangguan sesaat: blokir 30 menit (dulu cuma 2 menit),
        // supaya sync tidak terus menghantam Supabase dan memperparah egress.
        // Manual sync (tombol Sinkron) tetap bisa mencoba lagi.
        const quotaBlockMs = isQuota ? 1800000 : 30000;
        if (isQuota) {
          try { localStorage.setItem('ketoko_supabase_quota_blocked_until', String(Date.now() + quotaBlockMs)); } catch {}
        }
        this.reachabilityCache = {
          ok: false,
          expiresAt: Date.now() + quotaBlockMs,
          reason
        };
        return false;
      }

      this.reachabilityCache = { ok: true, expiresAt: Date.now() + 25000 };
      return true;
    } catch {
      this.reachabilityCache = {
        ok: false,
        expiresAt: Date.now() + 20000,
        reason: 'Koneksi ke Supabase Cloud terputus/timeout.'
      };
      return false;
    }
  }

  async initCatalog(force = false): Promise<number> {
    const existingCount = await db.products.count();
    // Katalog Tumbuh Makmur AC yang benar = 1.503 item di /data/products.json
    // (sparepart AC). Angka lama 24.531 adalah katalog grosir/sembako
    // (src/data/importedProducts.json: Kebutuhan Umum, Makanan & Sembako, dll)
    // yang tidak sengaja ikut terhitung sebagai katalog AC.
    const EXPECTED_COUNT = 1503;
    
    if (!force && existingCount >= EXPECTED_COUNT) {
      return existingCount;
    }

    let products: Product[] = [];
    try {
      const res = await fetch('/data/products.json');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      products = await res.json();
    } catch (err) {
      console.warn('[SyncService] Gagal memuat /data/products.json, menggunakan INITIAL_PRODUCTS fallback:', err);
      products = INITIAL_PRODUCTS;
    }

    if (products.length > 0) {
      await db.products.clear();
      const chunkSize = 2500;
      for (let i = 0; i < products.length; i += chunkSize) {
        const chunk = products.slice(i, i + chunkSize);
        await db.products.bulkPut(chunk);
      }
    }
    
    if ((await db.users.count()) === 0) {
      await db.users.bulkPut([
        {
          id: 'usr-001',
          username: 'suciawati',
          name: 'suciawati Ramadhani',
          role: 'ADMIN',
          branch_id: 'BR-01'
        },
        {
          id: 'usr-002',
          username: 'noor',
          name: 'Noor Afifah',
          role: 'CASHIER',
          branch_id: 'BR-01'
        },
        {
          id: 'usr-003',
          username: 'admin',
          name: 'suciawati Ramadhani',
          role: 'ADMIN',
          branch_id: 'BR-01'
        },
        {
          id: 'usr-004',
          username: 'kasir',
          name: 'Noor Afifah',
          role: 'CASHIER',
          branch_id: 'BR-01'
        }
      ]);
    }
    
    return await db.products.count();
  }

  async saveTransactionOffline(
    transaction: Transaction,
    knownUpdatedStocks?: Array<{ id: string; stock: number }>
  ): Promise<void> {
    const updatedStocks: Array<{ id: string; stock: number }> = [];
    const activeStoreId = this.getActiveStoreId();
    const trxToSave: Transaction = {
      ...transaction,
      store_id: transaction.store_id || activeStoreId
    };

    const knownMap = knownUpdatedStocks && knownUpdatedStocks.length > 0
      ? new Map(knownUpdatedStocks.map((s) => [s.id, s.stock]))
      : null;

    const soldMap = new Map<string, number>();
    for (const item of trxToSave.items) {
      const pId = String(item.product_id).trim();
      const factor = Math.max(1, Number(item.unit_factor) || 1);
      soldMap.set(pId, (soldMap.get(pId) || 0) + (Number(item.qty) || 0) * factor);
    }
    const nowIso = new Date().toISOString();

    await db.transaction('rw', db.transactions, db.products, db.syncQueue, async () => {
      await db.transactions.put(trxToSave);

      for (const [prodId, qtyToDeduct] of soldMap.entries()) {
        const prod = await db.products.get(prodId);
        if (prod) {
          // Jika stok sudah dihitung pasti oleh LAN Server, gunakan nilai tersebut.
          // Cegah pengurangan ganda (double-deduct) saat checkout.
          const newStock = knownMap && knownMap.has(prodId)
            ? knownMap.get(prodId)!
            : Math.max(0, (Number(prod.stock) || 0) - qtyToDeduct);

          await db.products.update(prodId, {
            stock: newStock,
            updated_at: nowIso
          });
          updatedStocks.push({ id: prodId, stock: newStock });
        }
      }

      const queueItem: PendingSyncItem = {
        id: trxToSave.id,
        payload: trxToSave,
        status: 'pending',
        attempts: 0,
        created_at: nowIso
      };
      await db.syncQueue.put(queueItem);
    });

    // 1. Update stok di server (Home Lab / Supabase) berbasis stok terbaru di server
    //    (read-then-deduct berurutan) agar kasir TIDAK PERNAH menimpa stok baru
    //    yang baru saja diedit admin di komputer lain dengan angka lokal lama/0!
    if (navigator.onLine && updatedStocks.length > 0) {
      const entries = Array.from(soldMap.entries());
      const localStockMap = new Map(updatedStocks.map((s) => [s.id, s.stock]));
      this.stockSyncChain = this.stockSyncChain
        .then(async () => {
          const supabase = getSupabaseClient();
          if (!supabase) return;
          const serverReconciled: Array<{ id: string; stock: number }> = [];
          for (const [prodId, qtyToDeduct] of entries) {
            try {
              const { data: remoteRow, error: readErr } = await supabase
                .from('products')
                .select('stock')
                .eq('id', prodId)
                .eq('store_id', activeStoreId)
                .maybeSingle();

              const fallbackStock = localStockMap.get(prodId) ?? 0;
              const finalStock =
                !readErr && remoteRow && typeof remoteRow.stock === 'number'
                  ? Math.max(0, Number(remoteRow.stock) - qtyToDeduct)
                  : fallbackStock;

              const ts = new Date().toISOString();
              const { error: updErr } = await supabase
                .from('products')
                .update({ stock: finalStock, updated_at: ts })
                .eq('id', prodId)
                .eq('store_id', activeStoreId);

              if (!updErr) {
                if (finalStock !== fallbackStock) {
                  await db.products.update(prodId, { stock: finalStock, updated_at: ts }).catch(() => {});
                  serverReconciled.push({ id: prodId, stock: finalStock });
                }
              } else {
                this.markProductPendingSync(prodId);
              }
            } catch {
              this.markProductPendingSync(prodId);
            }
          }
          if (serverReconciled.length > 0 && typeof window !== 'undefined') {
            this.realtimeCallbacks.onStockUpdated?.(serverReconciled);
            window.dispatchEvent(new CustomEvent('ketoko_catalog_synced', { detail: { count: serverReconciled.length } }));
          }
        })
        .catch((err) => {
          console.warn('[Sync] Gagal update stok produk di server:', err);
        });
    }

    // 2. Siarkan ke tab/jendela lain di mesin yang sama via BroadcastChannel
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({
          type: 'transaction_created',
          transaction: trxToSave,
          updated_stocks: updatedStocks
        });
        bc.close();
      }
    } catch {}

    // 3. Dispatch DOM event untuk komponen lokal di window yang sama
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ketoko_transaction_created', {
          detail: { transaction: trxToSave, updated_stocks: updatedStocks }
        })
      );
    }

    // 4. Siarkan broadcast ke komputer kasir/admin di cloud (antar jaringan berbeda)
    this.broadcastCloudEvent('transaction_created', {
      transaction: trxToSave,
      ...trxToSave,
      store_id: activeStoreId,
      updated_stocks: updatedStocks
    });
    if (updatedStocks.length > 0) {
      this.broadcastCloudEvent('stock_updated', updatedStocks);
    }

    notifySaleToTelegram({
      receipt_number: trxToSave.receipt_number,
      grand_total: trxToSave.grand_total,
      cashier_name: trxToSave.cashier_name,
      payment_method: trxToSave.payment_method,
      total_items: trxToSave.items?.length || 1
    }).catch(() => {});

    this.notifyStatusChange();

    if (navigator.onLine) {
      this.reconcileQueue().catch(() => {});
    }
  }

  /**
   * Mengambil daftar ID transaksi yang telah dihapus agar tidak pernah ter-reupload kembali (Tombstone)
   */
  getDeletedTransactionIds(): Set<string> {
    try {
      const saved = localStorage.getItem('ketoko_deleted_trx_ids');
      if (saved) {
        const arr = JSON.parse(saved);
        if (Array.isArray(arr)) {
          return new Set(arr);
        }
      }
    } catch {}
    return new Set();
  }

  markTransactionDeletedLocally(trxId: string) {
    try {
      const set = this.getDeletedTransactionIds();
      set.add(trxId);
      const arr = Array.from(set).slice(-500);
      localStorage.setItem('ketoko_deleted_trx_ids', JSON.stringify(arr));
    } catch {}
  }

  /**
   * Mengambil daftar ID produk yang telah dihapus agar tidak pernah ditarik ulang oleh sync (Tombstone)
   */
  getDeletedProductIds(): Set<string> {
    try {
      const saved = localStorage.getItem('ketoko_deleted_product_ids');
      if (saved) {
        const arr = JSON.parse(saved);
        if (Array.isArray(arr)) {
          return new Set(arr.map(String));
        }
      }
    } catch {}
    return new Set();
  }

  markProductDeletedLocally(productId: string) {
    try {
      const cleanId = String(productId).trim();
      if (!cleanId) return;
      const set = this.getDeletedProductIds();
      set.add(cleanId);
      const arr = Array.from(set).slice(-1000);
      localStorage.setItem('ketoko_deleted_product_ids', JSON.stringify(arr));
    } catch {}
  }

  unmarkProductDeletedLocally(productId: string) {
    try {
      const cleanId = String(productId).trim();
      if (!cleanId) return;
      const set = this.getDeletedProductIds();
      if (set.has(cleanId)) {
        set.delete(cleanId);
        localStorage.setItem('ketoko_deleted_product_ids', JSON.stringify(Array.from(set)));
      }
    } catch {}
  }

  /**
   * Menghapus produk/item secara real-time ke seluruh terminal (Lokal, Tab lain, LAN, dan Cloud Supabase)
   */
  async deleteProduct(productId: string): Promise<boolean> {
    const cleanId = String(productId).trim();
    if (!cleanId) return false;

    // 1. Catat ke daftar tombstone lokal SEGERA agar tidak pernah ditarik ulang oleh auto-sync
    this.markProductDeletedLocally(cleanId);

    // 2. HAPUS DARI INDEXEDDB LOKAL SEKETIKA (0ms delay)
    await db.products.delete(cleanId).catch(() => {});

    // 3. DISPATCH DOM EVENT LOKAL SEKETIKA agar Dashboard, POS & List langsung berkurang tanpa delay
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_product_deleted', { detail: { id: cleanId } }));
    }

    // 4. Siarkan ke tab/jendela lain di mesin yang sama via BroadcastChannel
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({ type: 'product_deleted', product_id: cleanId });
        bc.close();
      }
    } catch {}

    // 5. Kirim perintah hapus ke LAN Server (jika aktif)
    lanService.deleteProduct(cleanId).catch(() => {});

    // 6. Hapus dari Cloud Supabase & Catat Tombstone di sync_logs
    if (navigator.onLine) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          const storeId = this.getActiveStoreId();
          await Promise.allSettled([
            supabase.from('products').delete().eq('id', cleanId).eq('store_id', storeId),
            supabase.from('sync_logs').insert({
              branch_id: 'BR-01',
              operation_type: 'DELETE_PRODUCT',
              error_message: cleanId,
              status: 'DELETED',
              synced_at: new Date().toISOString()
            })
          ]);
        }
      } catch (err) {
        console.warn('[Sync] Gagal hapus produk dari Supabase:', err);
      }
    }

    // 7. Siarkan realtime broadcast ke semua terminal kasir & admin di cloud (berbeda komputer)
    await this.broadcastCloudEvent('product_deleted', { id: cleanId, product_id: cleanId, store_id: this.getActiveStoreId() });

    this.notifyStatusChange();
    return true;
  }

  /**
   * Menghapus banyak produk sekaligus (Batch Delete) secara efisien & realtime ke Cloud & Lokal
   */
  async deleteProductsBatch(productIds: string[]): Promise<{ success: boolean; deletedCount: number }> {
    if (!productIds || productIds.length === 0) return { success: true, deletedCount: 0 };

    const cleanIds = Array.from(new Set(productIds.map(id => String(id).trim()).filter(Boolean)));
    if (cleanIds.length === 0) return { success: true, deletedCount: 0 };

    // 1. Catat ke daftar tombstone lokal
    cleanIds.forEach(id => this.markProductDeletedLocally(id));

    // 2. Hapus dari IndexedDB lokal
    await db.products.bulkDelete(cleanIds).catch(() => {});

    // 3. Dispatch DOM event lokal
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_product_deleted', { detail: { ids: cleanIds } }));
    }

    // 4. Siarkan via BroadcastChannel lokal
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({ type: 'catalog_refreshed', ids: cleanIds });
        bc.close();
      }
    } catch {}

    // 5. LAN service
    try {
      for (const id of cleanIds) {
        lanService.deleteProduct(id).catch(() => {});
      }
    } catch {}

    // 6. Hapus dari Cloud Supabase & Catat Tombstone di sync_logs
    if (navigator.onLine) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          const storeId = this.getActiveStoreId();
          const batchSize = 100;
          for (let i = 0; i < cleanIds.length; i += batchSize) {
            const batch = cleanIds.slice(i, i + batchSize);
            await supabase.from('products').delete().in('id', batch).eq('store_id', storeId);

            const logsToInsert = batch.map((bId) => ({
              branch_id: 'BR-01',
              operation_type: 'DELETE_PRODUCT',
              error_message: bId,
              status: 'DELETED',
              synced_at: new Date().toISOString()
            }));
            await supabase.from('sync_logs').insert(logsToInsert);
          }
        }
      } catch (err) {
        console.warn('[Sync] Gagal batch delete produk dari Supabase:', err);
      }
    }

    // 7. Siarkan realtime broadcast ke seluruh terminal kasir & admin di Cloud
    await this.broadcastCloudEvent('catalog_refreshed', {
      timestamp: new Date().toISOString(),
      deletedCount: cleanIds.length,
      store_id: this.getActiveStoreId()
    });

    this.notifyStatusChange();
    return { success: true, deletedCount: cleanIds.length };
  }

  /**
   * Dorong seluruh transaksi lokal yang belum ada di Supabase Cloud (sinkronisasi 2 arah otomatis)
   */
  /**
   * Tulis items satu transaksi ke cloud secara idempotent: tiap baris punya id
   * deterministik `${trxId}:${product_id}:${index}` sehingga push yang sama
   * berulang kali menimpa baris yang sama, bukan menambah salinan baru.
   * Baris lama yang tidak ada lagi di transaksi dihapus. (Dulu: delete +
   * insert tanpa id -> tiap push menambah salinan UUID baru; laporan
   * membengkak sampai 12x dan total item 2,3x lipat.)
   */
  private async syncTransactionItems(supabase: any, storeId: string, trxId: string, items: any[], createdAt?: string): Promise<void> {
    const itemsPayload = (items || []).map((it, idx) => ({
      id: deterministicUuid(`${trxId}:${String(it.product_id)}:${idx}`),
      transaction_id: trxId,
      store_id: storeId,
      product_id: String(it.product_id),
      product_name: it.product_name,
      qty: Number(it.qty) || 1,
      unit: it.unit || 'Pcs',
      cost_price: Number(it.buy_price) || 0,
      unit_price: Number(it.price_applied) || 0,
      subtotal: Number(it.subtotal_item) || 0,
      created_at: createdAt || new Date().toISOString()
    }));
    if (itemsPayload.length > 0) {
      const { error } = await supabase.from('transaction_items').upsert(itemsPayload, { onConflict: 'id' });
      if (error) console.warn('[SupabaseSync] Gagal upsert items:', error.message);
    }
    const newIds = new Set(itemsPayload.map((p) => p.id));
    const { data: existing } = await supabase.from('transaction_items').select('id').eq('transaction_id', trxId);
    const staleIds = (existing || []).map((r: any) => String(r.id)).filter((id: string) => !newIds.has(id));
    if (staleIds.length > 0) {
      await supabase.from('transaction_items').delete().in('id', staleIds);
    }
  }

  async pushLocalTransactionsToSupabase(): Promise<{ pushedCount: number }> {
    if (this.pushTransactionsInFlight) return this.pushTransactionsInFlight;
    const run = this.pushLocalTransactionsToSupabaseInner();
    this.pushTransactionsInFlight = run;
    try {
      return await run;
    } finally {
      if (this.pushTransactionsInFlight === run) this.pushTransactionsInFlight = null;
    }
  }

  private async pushLocalTransactionsToSupabaseInner(): Promise<{ pushedCount: number }> {
    const supabase = getSupabaseClient();
    if (!supabase || !navigator.onLine) return { pushedCount: 0 };
    if (!(await this.isSupabaseReachable())) return { pushedCount: 0 };

    try {
      const storeId = this.getActiveStoreId();

      // 1. Ambil daftar transaksi yang sudah dihapus dari tombstone lokal & Cloud
      const deletedIds = this.getDeletedTransactionIds();

      // Tarik tombstone dari Supabase sync_logs agar HP/Laptop sinkron mengetahui nota yang dihapus
      try {
        const { data: remoteDeleted } = await supabase
          .from('sync_logs')
          .select('error_message')
          .eq('operation_type', 'DELETE_TRANSACTION')
          .order('synced_at', { ascending: false })
          .limit(100);

        if (remoteDeleted && remoteDeleted.length > 0) {
          for (const item of remoteDeleted) {
            if (item.error_message) {
              deletedIds.add(item.error_message);
              this.markTransactionDeletedLocally(item.error_message);
            }
          }
        }
      } catch {}

      // Bersihkan transaksi lokal yang sudah tercatat dihapus (cegah zombie re-upload)
      for (const delId of deletedIds) {
        await db.transactions.delete(delId).catch(() => {});
        await db.syncQueue.delete(delId).catch(() => {});
      }

      const allLocal = await db.transactions.toArray();
      if (!allLocal || allLocal.length === 0) return { pushedCount: 0 };

      // Hanya proses transaksi aktif milik toko ini yang TIDAK ada di daftar terhapus
      const validLocal = allLocal.filter((t) => {
        if (deletedIds.has(String(t.id))) return false;
        if (storeId === 'store-01') return !t.store_id || t.store_id === 'store-01';
        return t.store_id === storeId;
      });
      if (validLocal.length === 0) return { pushedCount: 0 };

      // Cek ID transaksi yang sudah ada di Supabase Cloud untuk store ini
      let cloudIdsQuery = supabase.from('transactions').select('id');
      if (storeId === 'store-01') {
        cloudIdsQuery = cloudIdsQuery.or('store_id.eq.store-01,store_id.is.null');
      } else {
        cloudIdsQuery = cloudIdsQuery.eq('store_id', storeId);
      }
      const { data: cloudIdsData } = await cloudIdsQuery;
      const cloudIdSet = new Set((cloudIdsData || []).map((t: any) => String(t.id)));

      // Ambil transaksi yang belum ada di Cloud atau ditandai belum synced
      const toPush = validLocal.filter((t) => !cloudIdSet.has(String(t.id)) || !t.synced);
      if (toPush.length === 0) return { pushedCount: 0 };

      let pushed = 0;
      let consecutiveErrors = 0;
      for (const trx of toPush) {
        if (consecutiveErrors >= 2) {
          console.warn('[SyncService] Cloud server offline/unreachable, menghentikan sisa antrean push.');
          break;
        }
        try {
          let validCustomerId: string | null = null;
          if (trx.member_id) {
            validCustomerId = await this.ensureCustomerExists(supabase, trx.member_id, trx.customer_name);
          }

          const trxPayload: any = {
            id: String(trx.id),
            store_id: storeId,
            receipt_number: trx.receipt_number,
            branch_id: trx.branch_id || 'BR-01',
            cashier_id: trx.cashier_id || 'KASIR-01',
            cashier_name: trx.cashier_name || 'Kasir Toko',
            customer_id: validCustomerId,
            customer_name: trx.customer_name || (validCustomerId ? `Member #${validCustomerId}` : null),
            subtotal: Number(trx.subtotal) || 0,
            discount_amount: Number(trx.discount_amount) || 0,
            tax_amount: Number(trx.tax_amount) || 0,
            grand_total: Number(trx.grand_total) || 0,
            cash_given: Number(trx.cash_given) || Number(trx.grand_total) || 0,
            change_due: Number(trx.change_returned) || 0,
            payment_method: trx.payment_method || 'CASH',
            payment_status: trx.payment_method === 'TEMPO' ? (Number(trx.cash_given) >= Number(trx.grand_total) ? 'PAID' : 'PENDING') : 'PAID',
            notes: trx.notes || (trx.due_date ? `Jatuh Tempo: ${trx.due_date}` : null),
            created_at: trx.created_at || new Date().toISOString(),
            synced_at: new Date().toISOString()
          };

          let { error: headerErr } = await supabase.from('transactions').upsert(trxPayload, { onConflict: 'id' });
          if (headerErr && (headerErr.code === '23503' || headerErr.message?.includes('violates foreign key constraint'))) {
            trxPayload.customer_id = null;
            const retry = await supabase.from('transactions').upsert(trxPayload, { onConflict: 'id' });
            headerErr = retry.error;
          }

          if (!headerErr) {
            await this.syncTransactionItems(supabase, storeId, String(trx.id), trx.items || [], trx.created_at);

            await db.transactions.update(trx.id, {
              synced: true,
              synced_at: new Date().toISOString()
            });
            await db.syncQueue.delete(trx.id).catch(() => {});
            pushed++;
            consecutiveErrors = 0;
          }
        } catch (err) {
          consecutiveErrors++;
          console.warn('[SyncService] Gagal push transaksi ke Supabase:', trx.id, err);
        }
      }

      if (pushed > 0) {
        this.broadcastCloudEvent('transaction_created', { count: pushed, timestamp: new Date().toISOString(), store_id: storeId });
      }

      return { pushedCount: pushed };
    } catch (err: any) {
      console.warn('[SyncService] Gagal sinkronisasi transaksi lokal ke Cloud:', err.message);
      return { pushedCount: 0 };
    }
  }

  async reconcileQueue(branchId = 'BR-01'): Promise<{ syncedCount: number; failedCount: number }> {
    if (this.isSyncing) return { syncedCount: 0, failedCount: 0 };
    if (!(await this.isSupabaseReachable())) {
      return { syncedCount: 0, failedCount: 0 };
    }

    this.isSyncing = true;
    this.lastError = null;
    this.notifyStatusChange();

    try {
      const storeId = this.getActiveStoreId();
      const belongsToActiveStore = (trxStoreId?: string | null) =>
        storeId === 'store-01' ? !trxStoreId || trxStoreId === 'store-01' : trxStoreId === storeId;

      const pendingItems = (await db.syncQueue
        .where('status')
        .equals('pending')
        .or('status')
        .equals('failed')
        .or('status')
        .equals('syncing')
        .toArray()).filter((item) => belongsToActiveStore(item.payload?.store_id));

      // Kumpulkan juga transaksi di db.transactions milik toko aktif ini saja yang belum synced
      const unsyncedTransactions = await db.transactions
        .filter((t) => !t.synced && belongsToActiveStore(t.store_id))
        .toArray();

      const queueIds = new Set(pendingItems.map((p) => p.id));
      for (const trx of unsyncedTransactions) {
        if (!queueIds.has(trx.id)) {
          pendingItems.push({
            id: trx.id,
            payload: trx,
            status: 'pending',
            attempts: 0,
            created_at: trx.created_at || new Date().toISOString()
          });
        }
      }

      if (pendingItems.length === 0) {
        this.isSyncing = false;
        this.notifyStatusChange();
        return { syncedCount: 0, failedCount: 0 };
      }

      const transactionsToSync = pendingItems.map((item) => item.payload);

      for (const item of pendingItems) {
        await db.syncQueue.update(item.id, {
          status: 'syncing',
          last_attempt: new Date().toISOString()
        });
      }

      const supabase = getSupabaseClient();
      let syncedIds: string[] = [];
      let failedIds: string[] = [];

      let consecutiveErrors = 0;
      if (supabase) {
        for (const trx of transactionsToSync) {
          if (consecutiveErrors >= 2) {
            console.warn('[SupabaseSync] Cloud server offline/unreachable, menghentikan sisa antrean queue.');
            break;
          }
          try {
            let validCustomerId: string | null = null;
            if (trx.member_id) {
              validCustomerId = await this.ensureCustomerExists(supabase, trx.member_id, trx.customer_name);
            }

            const trxPayload: any = {
              id: String(trx.id),
              store_id: storeId,
              receipt_number: trx.receipt_number,
              branch_id: trx.branch_id || branchId,
              cashier_id: trx.cashier_id || 'KASIR-01',
              cashier_name: trx.cashier_name || 'Kasir Toko',
              customer_id: validCustomerId,
              customer_name: trx.customer_name || (validCustomerId ? `Member #${validCustomerId}` : null),
              subtotal: Number(trx.subtotal) || 0,
              discount_amount: Number(trx.discount_amount) || 0,
              tax_amount: Number(trx.tax_amount) || 0,
              grand_total: Number(trx.grand_total) || 0,
              cash_given: Number(trx.cash_given) || Number(trx.grand_total) || 0,
              change_due: Number(trx.change_returned) || 0,
              payment_method: trx.payment_method || 'CASH',
              payment_status: trx.payment_method === 'TEMPO' ? (Number(trx.cash_given) >= Number(trx.grand_total) ? 'PAID' : 'PENDING') : 'PAID',
              notes: trx.notes || (trx.due_date ? `Jatuh Tempo: ${trx.due_date}` : null),
              created_at: trx.created_at || new Date().toISOString(),
              synced_at: new Date().toISOString()
            };

            let { error: headerErr } = await supabase.from('transactions').upsert(trxPayload, { onConflict: 'id' });

            // If foreign key constraint violation on customer_id, fallback to customer_id = null
            if (headerErr && (headerErr.code === '23503' || headerErr.message?.includes('violates foreign key constraint'))) {
              trxPayload.customer_id = null;
              const retry = await supabase.from('transactions').upsert(trxPayload, { onConflict: 'id' });
              headerErr = retry.error;
            }

            if (headerErr) throw headerErr;

            await this.syncTransactionItems(supabase, storeId, String(trx.id), trx.items || [], trx.created_at);

            syncedIds.push(trx.id);
            consecutiveErrors = 0;
          } catch (err: any) {
            consecutiveErrors++;
            console.error(`[SupabaseSync] Gagal upload transaksi ${trx.receipt_number}:`, err);
            failedIds.push(trx.id);
          }
        }

        try {
          await supabase.from('sync_logs').insert({
            branch_id: branchId,
            operation_type: 'PUSH_TRANSACTIONS',
            synced_records_count: syncedIds.length,
            status: failedIds.length === 0 ? 'SUCCESS' : 'PARTIAL',
            error_message: failedIds.length > 0 ? `Failed IDs: ${failedIds.join(', ')}` : null,
            synced_at: new Date().toISOString()
          });
        } catch {
          // ignore
        }

      } else {
        const response = await api.syncBatchTransactions({
          branch_id: branchId,
          transactions: transactionsToSync
        });
        syncedIds = response.synced_ids || [];
        failedIds = response.failed_ids || [];
      }

      for (const trxId of syncedIds) {
        await db.transactions.update(trxId, {
          synced: true,
          synced_at: new Date().toISOString()
        });
        await db.syncQueue.delete(trxId);
      }

      for (const trxId of failedIds) {
        const item = await db.syncQueue.get(trxId);
        if (item) {
          await db.syncQueue.update(trxId, {
            status: 'failed',
            attempts: (item.attempts || 0) + 1,
            error: 'Server gagal memproses transaksi'
          });
        }
      }

      this.lastSyncTime = new Date().toISOString();
      localStorage.setItem('ketoko_last_sync_time', this.lastSyncTime);

      return { syncedCount: syncedIds.length, failedCount: failedIds.length };
    } catch (err: any) {
      console.warn('[SyncService] Sinkronisasi tertunda (Offline/Error):', err.message);
      this.lastError = err.message;
      
      const syncingItems = await db.syncQueue.where('status').equals('syncing').toArray();
      for (const item of syncingItems) {
        await db.syncQueue.update(item.id, {
          status: 'pending',
          attempts: (item.attempts || 0) + 1,
          error: err.message
        });
      }
      return { syncedCount: 0, failedCount: 0 };
    } finally {
      this.isSyncing = false;
      this.notifyStatusChange();
    }
  }

  /**
   * Helper internal untuk mengembalikan (REFUND) atau menyesuaikan (ADJUSTMENT) saldo kuota karyawan/member
   * saat transaksi SALDO dihapus atau diedit, sekaligus menyinkronkan ke Cloud & Koperasi Kedua secara real-time.
   */
  private async resolveAndAdjustMemberSaldo(params: {
    memberId?: string;
    customerName?: string;
    amountDelta: number; // positif = kembalikan saldo ke karyawan, negatif = potong saldo tambahan
    mutationType: 'REFUND' | 'ADJUSTMENT';
    receiptNumber?: string;
    notes: string;
    trxCreatedAt?: string;
    storeId?: string;
  }): Promise<Customer | null> {
    if (!params.amountDelta) return null;
    const activeStoreId = params.storeId || this.getActiveStoreId();

    try {
      let cust: Customer | undefined | null = null;
      const cleanMemberId = String(params.memberId || '').trim();
      if (cleanMemberId) {
        cust =
          (await db.customers.get(cleanMemberId).catch(() => undefined)) ||
          (await db.customers.where('code').equalsIgnoreCase(cleanMemberId).first().catch(() => undefined));
      }
      if (!cust && params.customerName) {
        const lowerName = params.customerName.trim().toLowerCase();
        const allLocal = await db.customers.toArray().catch(() => []);
        cust = allLocal.find(
          (c) =>
            isCustomerBelongsToStoreOrCluster(c.store_id, activeStoreId) &&
            String(c.name || '').trim().toLowerCase() === lowerName
        );
      }

      // Segarkan saldo terbaru dari Cloud (batas 1.5 detik) agar sinkron dengan transaksi di Koperasi Kedua
      if (navigator.onLine && (cust?.id || cleanMemberId)) {
        const fresh = await Promise.race([
          this.refreshSingleCustomerFromCloud(cust?.id || cleanMemberId),
          new Promise<null>((r) => setTimeout(() => r(null), 1500))
        ]).catch(() => null);
        if (fresh) cust = fresh;
      }

      if (!cust) return null;

      const isEmployee = cust.type === 'KARYAWAN';
      const currentMonth = new Date().toISOString().slice(0, 7);
      const trxMonth = String(params.trxCreatedAt || currentMonth).slice(0, 7);

      // Untuk karyawan kuota bulanan, hanya sesuaikan saldo aktif jika nota berasal dari bulan berjalan
      if (isEmployee && params.trxCreatedAt && trxMonth !== currentMonth) {
        return cust;
      }

      const allowance = isEmployee
        ? clampEmployeeAllowance(cust.monthly_allowance ?? cust.credit_limit ?? MAX_EMPLOYEE_ALLOWANCE)
        : 0;
      const oldBalance = isEmployee
        ? clampEmployeeBalance(cust.deposit_balance, allowance)
        : (Number(cust.deposit_balance) || 0);
      const newBalance = isEmployee
        ? clampEmployeeBalance(oldBalance + params.amountDelta, allowance)
        : Math.max(0, oldBalance + params.amountDelta);
      const newDebt = isEmployee
        ? Math.max(0, allowance - newBalance)
        : (Number(cust.current_debt) || 0);

      const nowIso = new Date().toISOString();
      const updatedCust: Customer = {
        ...cust,
        deposit_balance: newBalance,
        current_debt: newDebt,
        updated_at: nowIso
      };

      const syncedCust = await this.syncCustomerChange(updatedCust);

      const mutationRecord: MemberDepositMutation = {
        id: `dep-${params.mutationType.toLowerCase()}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        customer_id: syncedCust.id,
        customer_name: syncedCust.name,
        customer_code: syncedCust.code,
        type: params.mutationType,
        amount: Math.abs(params.amountDelta),
        balance_before: oldBalance,
        balance_after: newBalance,
        payment_method: 'SYSTEM',
        store_id: activeStoreId,
        store_name: getStoreDisplayName(activeStoreId),
        cashier_id: 'ADMIN',
        cashier_name: 'Admin',
        receipt_number: params.receiptNumber || '-',
        notes: params.notes,
        created_at: nowIso
      };

      await db.memberDeposits.put(mutationRecord).catch(() => {});
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('ketoko_member_deposit_updated', {
            detail: { customer: syncedCust, mutation: mutationRecord }
          })
        );
      }
      try {
        if (typeof BroadcastChannel !== 'undefined') {
          const bc = new BroadcastChannel('ketoko_customer_sync');
          bc.postMessage({ type: 'MEMBER_DEPOSIT_UPDATED', customer: syncedCust, mutation: mutationRecord });
          bc.close();
        }
      } catch {}
      this.broadcastCloudEvent('member_deposit_updated', {
        customer: syncedCust,
        mutation: mutationRecord,
        store_id: activeStoreId
      }).catch(() => {});

      return syncedCust;
    } catch (err) {
      console.warn('[Sync] Gagal sesuaikan saldo member/karyawan:', err);
      return null;
    }
  }

  /**
   * Menghapus transaksi secara real-time ke seluruh terminal (Lokal, Tab lain, LAN, dan Cloud Supabase)
   * Otomatis mengembalikan stok fisik produk ke rak toko & mengembalikan saldo kuota karyawan/member jika dibayar SALDO
   */
  async deleteTransaction(trxId: string): Promise<boolean> {
    // 1. Catat ke daftar tombstone lokal SEGERA agar tidak pernah di-re-upload lagi
    this.markTransactionDeletedLocally(trxId);

    // 2. Ambil data transaksi sebelum dihapus untuk restore stok & restore saldo karyawan
    const trx = await db.transactions.get(trxId);
    const updatedStocks: Array<{ id: string; stock: number }> = [];

    // 3. HAPUS DARI INDEXEDDB LOKAL & ANTREAN SYNC SEKETIKA (0ms delay)
    await db.transactions.delete(trxId);
    await db.syncQueue.delete(trxId);
    await db.receivables.where('transaction_id').equals(trxId).delete().catch(() => {});

    // 4. DISPATCH DOM EVENT LOKAL SEKETIKA agar Dashboard & Laporan langsung berkurang tanpa delay
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_transaction_deleted', { detail: { id: trxId } }));
    }

    // 4.b Kembalikan saldo kuota karyawan / simpanan member otomatis jika transaksi ini menggunakan SALDO
    if (trx && trx.payment_method === 'SALDO' && (trx.member_id || trx.customer_name)) {
      const refundAmount = Math.max(0, Number(trx.grand_total) || 0);
      if (refundAmount > 0) {
        await this.resolveAndAdjustMemberSaldo({
          memberId: trx.member_id,
          customerName: trx.customer_name,
          amountDelta: refundAmount,
          mutationType: 'REFUND',
          receiptNumber: trx.receipt_number || trxId,
          notes: `Pengembalian Saldo Otomatis (Hapus Nota ${trx.receipt_number || trxId})`,
          trxCreatedAt: trx.created_at,
          storeId: trx.store_id || this.getActiveStoreId()
        });
      }
    }

    // 5. Kembalikan stok fisik barang yang terjual di nota ini (update lokal cepat & broadcast cloud)
    if (trx && Array.isArray(trx.items)) {
      for (const item of trx.items) {
        const prodId = item.product_id || (item as any).id;
        const addQty = Number(item.qty) || 0;
        if (prodId && addQty > 0) {
          const prod = await db.products.get(prodId);
          if (prod) {
            const restoredStock = (prod.stock || 0) + addQty;
            db.products.update(prodId, { stock: restoredStock }).catch(() => {});
            this.syncProductChange({
              ...prod,
              stock: restoredStock
            }).catch(() => {});
            updatedStocks.push({ id: prodId, stock: restoredStock });
          }
        }
      }
    }

    // 6. Siarkan ke tab/jendela lain di mesin yang sama via BroadcastChannel
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({ type: 'transaction_deleted', transaction_id: trxId, updated_stocks: updatedStocks });
        bc.close();
      }
    } catch {}

    // 7. Kirim hapus ke LAN Server (jika aktif)
    lanService.deleteTransaction(trxId, trx?.items).catch(() => {});

    // 8. Hapus dari Cloud Supabase & Catat Tombstone di sync_logs (secara paralel dan non-blocking)
    if (navigator.onLine) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          Promise.allSettled([
            supabase.from('transaction_items').delete().eq('transaction_id', trxId),
            supabase.from('receivables').delete().eq('transaction_id', trxId),
            supabase.from('transactions').delete().eq('id', trxId),
            supabase.from('sync_logs').insert({
              branch_id: trx?.branch_id || 'BR-01',
              operation_type: 'DELETE_TRANSACTION',
              error_message: trxId,
              status: 'DELETED',
              synced_at: new Date().toISOString()
            })
          ]).catch(() => {});
        }
      } catch (err) {
        console.warn('[Sync] Gagal hapus transaksi dari Supabase:', err);
      }
    }

    // 9. Siarkan realtime broadcast ke semua terminal kasir & cabang Koperasi di cloud
    this.broadcastCloudEvent('transaction_deleted', {
      transaction_id: trxId,
      store_id: trx?.store_id || this.getActiveStoreId(),
      updated_stocks: updatedStocks
    });
    if (updatedStocks.length > 0) {
      this.broadcastCloudEvent('stock_updated', updatedStocks);
    }

    this.notifyStatusChange();
    return true;
  }

  /**
   * Memperbarui transaksi penjualan yang sudah terjadi (Edit Nota oleh Admin/Superadmin).
   * 1. Menghitung diferensial stok barang (delta = oldQty - newQty).
   *    - Jika qty baru lebih sedikit / item dihapus: selisih dikembalikan ke stok fisik rak toko.
   *    - Jika qty baru lebih banyak / item baru ditambahkan: selisih dipotong dari stok fisik.
   * 2. Menyimpan nota yang diperbarui ke IndexedDB lokal (db.transactions) & antrean sinkronisasi.
   * 3. Menyesuaikan piutang (db.receivables) jika metode bayar adalah TEMPO.
   * 4. Menyiarkan perubahan via DOM Event (ketoko_transaction_updated) & BroadcastChannel.
   * 5. Mengirim pembaruan ke Supabase Cloud (tabel transactions, transaction_items, dan products) jika online.
   * 6. Menyiarkan Cloud Broadcast agar terminal kasir lain langsung sinkron.
   */
  async updateTransaction(updatedTrx: Transaction, originalTrx?: Transaction): Promise<boolean> {
    const activeStoreId = this.getActiveStoreId();
    const finalTrx: Transaction = {
      ...updatedTrx,
      store_id: updatedTrx.store_id || activeStoreId,
      synced: false
    };

    // Ambil data transaksi lama jika tidak dipass
    const oldTrx = originalTrx || (await db.transactions.get(finalTrx.id));
    const updatedStocks: Array<{ id: string; stock: number }> = [];

    // 1. Kumpulkan semua product_id yang terlibat di nota lama dan nota baru
    const productIds = new Set<string>();
    if (oldTrx && Array.isArray(oldTrx.items)) {
      for (const it of oldTrx.items) {
        const pid = it.product_id || (it as any).id;
        if (pid) productIds.add(String(pid));
      }
    }
    if (Array.isArray(finalTrx.items)) {
      for (const it of finalTrx.items) {
        const pid = it.product_id || (it as any).id;
        if (pid) productIds.add(String(pid));
      }
    }

    // 2. Hitung delta stok untuk setiap produk dan perbarui stok di Dexie & Supabase
    for (const pId of productIds) {
      const oldQty = (oldTrx?.items || [])
        .filter((it) => String(it.product_id || (it as any).id) === pId)
        .reduce((sum, it) => sum + (Number(it.qty) || 0), 0);

      const newQty = (finalTrx.items || [])
        .filter((it) => String(it.product_id || (it as any).id) === pId)
        .reduce((sum, it) => sum + (Number(it.qty) || 0), 0);

      const stockDelta = oldQty - newQty; // Positif = kembalikan ke stok, Negatif = potong stok

      if (stockDelta !== 0) {
        const prod = await db.products.get(pId);
        if (prod) {
          const newStock = Math.max(0, (Number(prod.stock) || 0) + stockDelta);
          await db.products.update(pId, { stock: newStock });
          await this.syncProductChange({
            ...prod,
            stock: newStock
          }).catch(() => {});
          updatedStocks.push({ id: pId, stock: newStock });
        }
      }
    }

    // 3. Update transaksi di IndexedDB & Antrean Sync
    await db.transaction('rw', db.transactions, db.syncQueue, db.receivables, async () => {
      await db.transactions.put(finalTrx);

      const queueItem: PendingSyncItem = {
        id: finalTrx.id,
        payload: finalTrx,
        status: 'pending',
        attempts: 0,
        created_at: new Date().toISOString()
      };
      await db.syncQueue.put(queueItem);

      // Sesuaikan data piutang jika pembayaran TEMPO
      if (finalTrx.payment_method === 'TEMPO') {
        const existingRec = await db.receivables.where('transaction_id').equals(finalTrx.id).first();
        const remaining = Math.max(0, finalTrx.grand_total - (Number(finalTrx.cash_given) || 0));
        const status = remaining === 0 ? 'PAID' : ((Number(finalTrx.cash_given) || 0) > 0 ? 'PARTIAL' : 'UNPAID');

        if (existingRec) {
          await db.receivables.update(existingRec.id, {
            total_amount: finalTrx.grand_total,
            paid_amount: Number(finalTrx.cash_given) || 0,
            remaining_amount: remaining,
            status,
            customer_name: finalTrx.customer_name || existingRec.customer_name,
            notes: finalTrx.notes || existingRec.notes
          });
        } else {
          const newRec: any = {
            id: `REC-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
            customer_id: finalTrx.member_id || 'CUST-GENERAL',
            customer_name: finalTrx.customer_name || 'Pelanggan Umum',
            store_id: activeStoreId,
            receipt_number: finalTrx.receipt_number,
            transaction_id: finalTrx.id,
            invoice_date: new Date().toISOString().split('T')[0],
            total_amount: finalTrx.grand_total,
            paid_amount: Number(finalTrx.cash_given) || 0,
            remaining_amount: remaining,
            due_date: finalTrx.due_date || new Date().toISOString().split('T')[0],
            status,
            notes: finalTrx.notes || `Penjualan Bon Nota ${finalTrx.receipt_number}`,
            created_at: new Date().toISOString()
          };
          await db.receivables.put(newRec);
        }
      } else {
        // Jika sebelumnya TEMPO lalu diubah jadi CASH / QRIS / DEBIT / TRANSFER / SALDO, bersihkan piutang
        await db.receivables.where('transaction_id').equals(finalTrx.id).delete().catch(() => {});
      }
    });

    // 3.b Sesuaikan selisih saldo karyawan/member jika nota SALDO diedit nominal atau metode pembayarannya
    const oldSaldoUsed = oldTrx?.payment_method === 'SALDO' ? (Number(oldTrx.grand_total) || 0) : 0;
    const newSaldoUsed = finalTrx.payment_method === 'SALDO' ? (Number(finalTrx.grand_total) || 0) : 0;
    const saldoDelta = oldSaldoUsed - newSaldoUsed; // positif = kembalikan selisih ke karyawan, negatif = potong tambahan
    if (saldoDelta !== 0) {
      await this.resolveAndAdjustMemberSaldo({
        memberId: finalTrx.member_id || oldTrx?.member_id,
        customerName: finalTrx.customer_name || oldTrx?.customer_name,
        amountDelta: saldoDelta,
        mutationType: saldoDelta > 0 ? 'REFUND' : 'ADJUSTMENT',
        receiptNumber: finalTrx.receipt_number,
        notes: `Penyesuaian Saldo Edit Nota ${finalTrx.receipt_number}`,
        trxCreatedAt: finalTrx.created_at || oldTrx?.created_at,
        storeId: finalTrx.store_id || activeStoreId
      });
    }

    // 4. Siarkan via BroadcastChannel lokal ke seluruh tab di browser yang sama
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({
          type: 'transaction_updated',
          transaction: finalTrx,
          updated_stocks: updatedStocks
        });
        bc.close();
      }
    } catch {}

    // 5. Dispatch DOM Event untuk komponen di tab aktif (App.tsx, Modal, Dashboard)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('ketoko_transaction_updated', {
          detail: { transaction: finalTrx, updated_stocks: updatedStocks }
        })
      );
    }

    // 6. Siarkan broadcast Cloud ke seluruh komputer toko lain
    this.broadcastCloudEvent('transaction_updated', {
      transaction: finalTrx,
      store_id: activeStoreId,
      updated_stocks: updatedStocks
    });
    if (updatedStocks.length > 0) {
      this.broadcastCloudEvent('stock_updated', updatedStocks);
    }

    // 6.b Kirim update ke LAN Server (jika aktif)
    lanService.updateTransaction(finalTrx, oldTrx).catch(() => {});

    // 7. Jika online, langsung update ke tabel Supabase (transactions, transaction_items)
    if (navigator.onLine) {
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          let validCustomerId: string | null = null;
          if (finalTrx.member_id) {
            validCustomerId = await this.ensureCustomerExists(supabase, finalTrx.member_id, finalTrx.customer_name);
          }

          const trxPayload: any = {
            id: String(finalTrx.id),
            store_id: activeStoreId,
            receipt_number: finalTrx.receipt_number,
            branch_id: finalTrx.branch_id || 'BR-01',
            cashier_id: finalTrx.cashier_id || 'KASIR-01',
            cashier_name: finalTrx.cashier_name || 'Kasir Toko',
            customer_id: validCustomerId,
            customer_name: finalTrx.customer_name || (validCustomerId ? `Member #${validCustomerId}` : null),
            subtotal: Number(finalTrx.subtotal) || 0,
            discount_amount: Number(finalTrx.discount_amount) || 0,
            tax_amount: Number(finalTrx.tax_amount) || 0,
            grand_total: Number(finalTrx.grand_total) || 0,
            cash_given: Number(finalTrx.cash_given) || Number(finalTrx.grand_total) || 0,
            change_due: Number(finalTrx.change_returned) || 0,
            payment_method: finalTrx.payment_method || 'CASH',
            payment_status: finalTrx.payment_method === 'TEMPO' ? (Number(finalTrx.cash_given) >= Number(finalTrx.grand_total) ? 'PAID' : 'PENDING') : 'PAID',
            notes: finalTrx.notes || (finalTrx.due_date ? `Jatuh Tempo: ${finalTrx.due_date}` : null),
            created_at: finalTrx.created_at || new Date().toISOString(),
            synced_at: new Date().toISOString()
          };

          const { error: upsertErr } = await supabase.from('transactions').upsert(trxPayload, { onConflict: 'id' });
          if (!upsertErr) {
            await this.syncTransactionItems(supabase, activeStoreId, String(finalTrx.id), finalTrx.items || [], finalTrx.created_at);

            await db.transactions.update(finalTrx.id, {
              synced: true,
              synced_at: new Date().toISOString()
            });
            await db.syncQueue.delete(finalTrx.id).catch(() => {});
          }
        }
      } catch (err) {
        console.warn('[Sync] Gagal update transaksi ke Supabase:', err);
      }
    }

    this.notifyStatusChange();
    if (navigator.onLine) {
      this.reconcileQueue().catch(() => {});
    }

    return true;
  }

  /**
   * Menyinkronkan perubahan produk & stok secara menyeluruh ke seluruh terminal:
   * 1. Simpan ke IndexedDB lokal (Dexie)
   * 2. Broadcast ke tab lain di browser via BroadcastChannel
   * 3. Kirim ke LAN Server terpusat (agar langsung disiarkan via SSE 'product_updated' ke semua kasir)
   * 4. Kirim ke Supabase Cloud (agar kasir online menerima pembaruan secara real-time)
   */
  async syncProductChange(product: Product): Promise<void> {
    const storeId = this.getActiveStoreId();
    const cleanId = String(product.id).trim();
    this.unmarkProductDeletedLocally(cleanId);

    const updatedProd: Product = {
      ...product,
      id: cleanId,
      store_id: product.store_id || storeId,
      min_wholesale_qty: Number(product.min_wholesale_qty) || 1,
      min_stock_alert: product.min_stock_alert !== undefined ? Number(product.min_stock_alert) : 5,
      updated_at: new Date().toISOString()
    };

    // 1. Simpan langsung ke IndexedDB lokal (Dexie) - Eksekusi instan (< 5ms)
    await db.products.put(updatedProd);
    this.markProductPendingSync(cleanId);

    // 1.b Dispatch DOM event lokal seketika (0ms delay) agar UI langsung menampilkan produk baru/diubah
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_product_updated', { detail: { product: updatedProd } }));
    }

    // 2. Broadcast ke tab/jendela lain di mesin yang sama
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_product_sync');
        bc.postMessage({ type: 'product_updated', product: updatedProd });
        bc.close();
      }
    } catch {}

    // 3 & 4. Jalankan sinkronisasi LAN & Cloud Supabase di latar belakang (NON-BLOCKING)
    // agar modal simpan di UI selesai seketika (< 20ms) tanpa menunggu respon jaringan / cloud
    void (async () => {
      try {
        await lanService.submitProduct(updatedProd).catch(() => {});
      } catch {}

      if (navigator.onLine) {
        try {
          const supabase = getSupabaseClient();
          if (supabase) {
            // Bersihkan tombstone dari sync_logs jika produk ini pernah dihapus sebelumnya
            Promise.resolve(
              supabase
                .from('sync_logs')
                .delete()
                .eq('operation_type', 'DELETE_PRODUCT')
                .eq('error_message', cleanId)
            ).catch(() => {});

            // Bersihkan payload agar cocok 100% dengan kolom tabel Supabase
            const cloudPayload = {
              id: String(updatedProd.id),
              store_id: updatedProd.store_id || storeId,
              barcode: updatedProd.barcode || String(updatedProd.id),
              name: updatedProd.name,
              category: updatedProd.category || 'Kebutuhan Umum',
              buy_price: Number(updatedProd.buy_price) || 0,
              retail_price: Number(updatedProd.retail_price) || 0,
              wholesale_price: Number(updatedProd.wholesale_price) || 0,
              stock: Number(updatedProd.stock) || 0,
              unit: updatedProd.unit || 'Pcs',
              rack_location: updatedProd.rack_location || 'Rak Utama',
              image_url: updatedProd.image_url || '',
              updated_at: updatedProd.updated_at
            };

            const upsertPromise = supabase
              .from('products')
              .upsert(cloudPayload, { onConflict: 'id' });
            const timeoutPromise = new Promise<{ error: any }>((_, reject) =>
              setTimeout(() => reject(new Error('Cloud upsert timeout')), 8000)
            );

            let { error: upsertErr } = await Promise.race([upsertPromise, timeoutPromise]).catch((e) => ({ error: e }));

            if (upsertErr && cloudPayload.image_url) {
              const retryRes = await supabase
                .from('products')
                .upsert({ ...cloudPayload, image_url: '' }, { onConflict: 'id' });
              upsertErr = retryRes.error;
            }

            if (upsertErr) {
              console.warn('[Sync] Gagal upsert produk ke server (akan dicoba ulang otomatis):', upsertErr.message);
            } else {
              this.clearProductPendingSync(cleanId);
            }

            // Siarkan langsung event real-time ke seluruh komputer kasir di jaringan mana saja
            this.broadcastCloudEvent('product_updated', { ...updatedProd, store_id: updatedProd.store_id || storeId });
          }
        } catch (e) {
          console.warn('[Sync] Gagal push produk ke Supabase:', e);
        }
      }
    })();
  }

  /**
   * Menarik pembaruan 1 pelanggan spesifik dari Cloud Supabase (misal saat membuka PaymentModal
   * agar PIN yang baru diaktifkan karyawan di HP langsung terbaca di kasir tanpa harus full sync)
   */
  async refreshSingleCustomerFromCloud(idOrCode: string): Promise<Customer | null> {
    const q = String(idOrCode || '').trim();
    if (!q || !navigator.onLine) return null;
    const supabase = getSupabaseClient();
    if (!supabase) return null;

    try {
      const storeId = this.getActiveStoreId();
      const localExisting =
        (await db.customers.get(q).catch(() => undefined)) ||
        (await db.customers.where('code').equalsIgnoreCase(q).first().catch(() => undefined));

      let remoteRow: Customer | null = null;
      if (localExisting?.id) {
        const { data } = await supabase
          .from('customers')
          .select('*')
          .eq('id', localExisting.id)
          .maybeSingle();
        if (data) remoteRow = data as Customer;
      }
      if (!remoteRow) {
        const { data } = await supabase
          .from('customers')
          .select('*')
          .or(`id.eq.${q},code.ilike.${q}`)
          .limit(1)
          .maybeSingle();
        if (data) remoteRow = data as Customer;
      }

      if (!remoteRow) return localExisting || null;

      let hydrated = hydrateCloudCustomer(remoteRow, storeId, localExisting);

      // Tarik juga dari Brankas PIN Terpisah (`app_configurations`) agar 100% kebal bila kolom address sempat tertimpa
      const vaultKey = getEmployeePinVaultKey(hydrated);
      if (vaultKey) {
        try {
          const { data: vaultRow } = await supabase
            .from('app_configurations')
            .select('metadata')
            .eq('key_name', vaultKey)
            .maybeSingle();
          const vMeta = vaultRow?.metadata;
          if (vMeta) {
            const wasReset = Boolean(vMeta.reset_at && !vMeta.pin_hash);
            const vPin = !wasReset && vMeta.pin_hash ? String(vMeta.pin_hash).toLowerCase().trim() : null;
            const vBlocked = Boolean(vMeta.is_blocked);
            const vPhone = vMeta.phone && vMeta.phone !== '-' ? String(vMeta.phone) : undefined;
            hydrated = preserveCustomerSecurityMetadata(
              {
                ...hydrated,
                phone: (!hydrated.phone || hydrated.phone === '-') && vPhone ? vPhone : hydrated.phone
              },
              {
                pin_hash: vPin || undefined,
                is_card_blocked: vBlocked
              },
              {
                allowPinRemoval: wasReset,
                allowBlockChange: false
              }
            );
          }
        } catch {}
      }

      await db.customers.put(hydrated);
      const nowRefreshTs = Date.now();
      this.recentCustomerRefreshAt.set(String(hydrated.id).trim().toLowerCase(), nowRefreshTs);
      if (hydrated.code) {
        this.recentCustomerRefreshAt.set(String(hydrated.code).trim().toLowerCase(), nowRefreshTs);
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: hydrated }));
      }
      return hydrated;
    } catch {
      return null;
    }
  }

  /**
   * Menyelaraskan penambahan atau pembaruan pelanggan ke seluruh terminal kasir & admin
   * (Lokal Dexie, Tab lain via BroadcastChannel, Server LAN, dan Supabase Cloud Realtime)
   */
  async syncCustomerChange(
    customer: Customer,
    options?: {
      allowPinRemoval?: boolean;
      allowBlockChange?: boolean;
    }
  ): Promise<Customer> {
    const storeId = this.getActiveStoreId();
    const cleanId = String(customer.id).trim();
    const assignedStoreId = normalizeStoreId(customer.store_id || storeId);
    const existingLocal = await db.customers.get(cleanId).catch(() => undefined);

    const baseCust: Customer = {
      ...customer,
      id: cleanId,
      store_id: assignedStoreId,
      store_name: getStoreDisplayName(assignedStoreId, customer.store_name),
      access_scope: normalizeAccessScope(customer.access_scope),
      code: customer.code?.trim() || cleanId,
      name: customer.name.trim(),
      phone:
        customer.phone && customer.phone.trim() !== '-'
          ? customer.phone.trim()
          : existingLocal?.phone && existingLocal.phone !== '-'
            ? existingLocal.phone
            : '-',
      address: customer.address?.trim() || existingLocal?.address || '-',
      type: customer.type || existingLocal?.type || 'RETAIL',
      credit_limit: Number(customer.credit_limit) || 0,
      current_debt: Number(customer.current_debt) || 0,
      deposit_balance: Number(customer.deposit_balance !== undefined ? customer.deposit_balance : 0),
      updated_at: new Date().toISOString()
    };

    const updatedCust = preserveCustomerSecurityMetadata(baseCust, existingLocal, options);

    // 1. Simpan ke IndexedDB lokal (Dexie) seketika
    await db.customers.put(updatedCust);

    // 2. Dispatch DOM event lokal seketika (0ms delay)
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: updatedCust }));
    }

    // 3. Siarkan ke tab/jendela lain di mesin yang sama via BroadcastChannel
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_customer_sync');
        bc.postMessage({ type: 'CUSTOMER_UPDATED', customer: updatedCust });
        bc.close();
      }
    } catch {}

    // 4 & 5. Kirim ke LAN Server terpusat & Supabase Cloud di latar belakang (non-blocking)
    void (async () => {
      try {
        await lanService
          .submitCustomer({
            ...updatedCust,
            ...(options?.allowPinRemoval ? { _allow_pin_removal: true } : {}),
            ...(options?.allowBlockChange ? { _allow_block_change: true } : {})
          } as Customer)
          .catch(() => {});
      } catch {}

      if (navigator.onLine) {
        try {
          const supabase = getSupabaseClient();
          if (supabase) {
            // Bersihkan tombstone dari sync_logs jika pelanggan ini pernah dihapus sebelumnya
            Promise.resolve(
              supabase
                .from('sync_logs')
                .delete()
                .eq('operation_type', 'DELETE_CUSTOMER')
                .eq('error_message', cleanId)
            ).catch(() => {});

            let finalCustForCloud = updatedCust;
            const vaultKey = getEmployeePinVaultKey(finalCustForCloud);

            // Jaga agar PIN atau status blokir dari HP karyawan (Brankas `app_configurations` maupun `customers.address`)
            // TIDAK PERNAH tertimpa oleh transaksi kasir di komputer mana pun!
            if (!options?.allowPinRemoval || !options?.allowBlockChange) {
              try {
                const [custRes, vaultRes] = await Promise.all([
                  supabase.from('customers').select('address, phone').eq('id', cleanId).maybeSingle(),
                  vaultKey
                    ? supabase.from('app_configurations').select('metadata').eq('key_name', vaultKey).maybeSingle()
                    : Promise.resolve({ data: null })
                ]);

                const remoteRow = custRes?.data;
                const vMeta = (vaultRes as any)?.data?.metadata;
                const vaultWasReset = Boolean(vMeta?.reset_at && !vMeta?.pin_hash);
                const vaultPin = !vaultWasReset && vMeta?.pin_hash ? String(vMeta.pin_hash).toLowerCase().trim() : null;
                const addrPin = !vaultWasReset ? extractPinHashFromText(remoteRow?.address) : null;
                const remotePin = vaultPin || addrPin;

                const localHasPin = Boolean(extractEmployeePinHash(finalCustForCloud));
                const remoteBlocked =
                  Boolean(vMeta?.is_blocked) || /\[STATUS:BLOCKED\]/i.test(String(remoteRow?.address || ''));
                const localBlocked = isCustomerCardBlocked(finalCustForCloud);
                const remotePhone =
                  (remoteRow?.phone && remoteRow.phone !== '-' ? remoteRow.phone : null) ||
                  (vMeta?.phone && vMeta.phone !== '-' ? vMeta.phone : null);

                const needRemotePin = !options?.allowPinRemoval && Boolean(remotePin) && !localHasPin;
                const needRemoteBlock = !options?.allowBlockChange && remoteBlocked && !localBlocked;
                const needRemotePhone =
                  (!finalCustForCloud.phone || finalCustForCloud.phone === '-') && Boolean(remotePhone);

                if (needRemotePin || needRemoteBlock || needRemotePhone) {
                  finalCustForCloud = preserveCustomerSecurityMetadata(
                    {
                      ...finalCustForCloud,
                      phone: needRemotePhone && remotePhone ? remotePhone : finalCustForCloud.phone
                    },
                    {
                      address: remoteRow?.address,
                      pin_hash: remotePin || undefined,
                      is_card_blocked: remoteBlocked
                    },
                    options
                  );
                  await db.customers.put(finalCustForCloud).catch(() => {});
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('ketoko_customer_updated', { detail: finalCustForCloud })
                    );
                  }
                }
              } catch {}
            }

            // Sinkronkan juga ke Brankas PIN Terpisah (`app_configurations`) bila PIN dibuat/diubah/direset
            if (vaultKey) {
              const activePinAfterMerge = extractEmployeePinHash(finalCustForCloud);
              const activeBlockedAfterMerge = isCustomerCardBlocked(finalCustForCloud);
              const nowVaultIso = new Date().toISOString();
              if (options?.allowPinRemoval) {
                Promise.resolve(
                  supabase.from('app_configurations').upsert(
                    {
                      key_name: vaultKey,
                      last_sync_timestamp: nowVaultIso,
                      metadata: {
                        emp_id: cleanId,
                        code: finalCustForCloud.code,
                        name: finalCustForCloud.name,
                        phone: finalCustForCloud.phone || '-',
                        pin_hash: null,
                        is_blocked: activeBlockedAfterMerge,
                        reset_at: nowVaultIso,
                        updated_at: nowVaultIso
                      }
                    },
                    { onConflict: 'key_name' }
                  )
                ).catch(() => {});
              } else if (activePinAfterMerge || options?.allowBlockChange) {
                Promise.resolve(
                  supabase.from('app_configurations').upsert(
                    {
                      key_name: vaultKey,
                      last_sync_timestamp: nowVaultIso,
                      metadata: {
                        emp_id: cleanId,
                        code: finalCustForCloud.code,
                        name: finalCustForCloud.name,
                        phone: finalCustForCloud.phone || '-',
                        pin_hash: activePinAfterMerge || null,
                        is_blocked: activeBlockedAfterMerge,
                        reset_at: null,
                        updated_at: nowVaultIso
                      }
                    },
                    { onConflict: 'key_name' }
                  )
                ).catch(() => {});
              }
            }

            const upsertPromise = upsertCustomerBatchWithFallback(
              supabase,
              [finalCustForCloud],
              assignedStoreId
            );
            const timeoutPromise = new Promise<{ error: any }>((_, reject) =>
              setTimeout(() => reject(new Error('Customer upsert timeout')), 12000)
            );
            await Promise.race([upsertPromise, timeoutPromise]).catch(() => {});

            // Siarkan realtime broadcast ke semua terminal kasir & admin lintas cabang
            this.broadcastCloudEvent('customer_updated', {
              ...finalCustForCloud,
              ...(options?.allowPinRemoval ? { _pin_reset: true } : {})
            });
          }
        } catch (e) {
          console.warn('[Sync] Gagal push pelanggan ke Supabase:', e);
        }
      }
    })();

    return updatedCust;
  }

  /**
   * Menghapus pelanggan secara real-time ke seluruh terminal (Lokal, Tab lain, LAN, dan Cloud Supabase)
   */
  async deleteCustomer(customerId: string): Promise<boolean> {
    const cleanId = String(customerId).trim();
    if (!cleanId) return false;

    // 1. Hapus dari IndexedDB lokal
    await db.customers.delete(cleanId).catch(() => {});

    // 2. Dispatch DOM event lokal seketika
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_customer_deleted', { detail: { id: cleanId } }));
    }

    // 3. Siarkan ke tab/jendela lain di mesin yang sama via BroadcastChannel
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_customer_sync');
        bc.postMessage({ type: 'CUSTOMER_DELETED', id: cleanId });
        bc.close();
      }
    } catch {}

    // 4 & 5. Hapus dari LAN Server & Cloud Supabase di latar belakang (non-blocking)
    void (async () => {
      try {
        await lanService.deleteCustomerFromLan(cleanId).catch(() => {});
      } catch {}

      if (navigator.onLine) {
        try {
          const supabase = getSupabaseClient();
          if (supabase) {
            const storeId = this.getActiveStoreId();
            await Promise.allSettled([
              supabase.from('customers').delete().eq('id', cleanId),
              supabase.from('sync_logs').insert({
                branch_id: storeId,
                operation_type: 'DELETE_CUSTOMER',
                error_message: cleanId,
                status: 'DELETED',
                synced_at: new Date().toISOString()
              })
            ]);
          }
        } catch (err) {
          console.warn('[Sync] Gagal hapus pelanggan dari Supabase:', err);
        }
      }

      // Siarkan realtime broadcast ke semua terminal kasir & admin
      this.broadcastCloudEvent('customer_deleted', { id: cleanId, store_id: this.getActiveStoreId() });
    })();

    return true;
  }

  /**
   * Top-Up Saldo Simpanan / Deposit Member Terpusat (Bisa dari Toko A maupun Toko B)
   */
  async syncMemberTopup(payload: {
    customer_id: string;
    amount: number;
    payment_method?: string;
    store_id?: string;
    store_name?: string;
    cashier_id?: string;
    cashier_name?: string;
    notes?: string;
  }): Promise<{ success: boolean; customer?: Customer; mutation?: MemberDepositMutation; error?: string }> {
    let cust = await db.customers.get(payload.customer_id);
    if (navigator.onLine) {
      const fresh = await Promise.race([
        this.refreshSingleCustomerFromCloud(payload.customer_id),
        new Promise<null>((r) => setTimeout(() => r(null), 1500))
      ]).catch(() => null);
      if (fresh) cust = fresh;
    }
    if (!cust) {
      return { success: false, error: 'Member tidak ditemukan di database' };
    }

    const amount = Math.abs(Number(payload.amount) || 0);
    if (amount <= 0) {
      return { success: false, error: 'Nominal top up harus lebih besar dari 0' };
    }

    const balanceBefore = Number(cust.deposit_balance) || 0;
    if (cust.type === 'KARYAWAN') {
      const maxCap = clampEmployeeAllowance(cust.monthly_allowance ?? MAX_EMPLOYEE_ALLOWANCE);
      if (balanceBefore + amount > maxCap) {
        return {
          success: false,
          error: `Saldo kuota karyawan maksimal ${maxCap.toLocaleString('id-ID')} per bulan dan otomatis direset setiap Tanggal 1.`
        };
      }
    }
    const allowanceCap = cust.type === 'KARYAWAN'
      ? clampEmployeeAllowance(cust.monthly_allowance ?? MAX_EMPLOYEE_ALLOWANCE)
      : 0;
    const balanceAfter = cust.type === 'KARYAWAN'
      ? clampEmployeeBalance(balanceBefore + amount, allowanceCap)
      : balanceBefore + amount;
    const now = new Date().toISOString();
    const activeStoreId = payload.store_id || this.getActiveStoreId();
    const activeStoreName = payload.store_name || getStoreDisplayName(activeStoreId);

    const updatedCust: Customer = {
      ...cust,
      deposit_balance: balanceAfter,
      current_debt: cust.type === 'KARYAWAN' ? Math.max(0, allowanceCap - balanceAfter) : cust.current_debt,
      updated_at: now
    };

    const mutId = `topup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const mutationRecord: MemberDepositMutation = {
      id: mutId,
      customer_id: cust.id,
      customer_name: cust.name,
      customer_code: cust.code,
      type: 'TOPUP',
      amount,
      balance_before: balanceBefore,
      balance_after: balanceAfter,
      payment_method: (payload.payment_method as any) || 'CASH',
      store_id: activeStoreId,
      store_name: activeStoreName,
      cashier_id: payload.cashier_id || 'KASIR',
      cashier_name: payload.cashier_name || 'Kasir',
      receipt_number: mutId,
      notes: payload.notes || `Top Up Saldo di ${activeStoreName}`,
      created_at: now
    };

    // 1. Simpan mutasi & sinkronkan perubahan pelanggan ke Lokal, Tab lain, LAN, Cloud Supabase & Koperasi Kedua
    await db.memberDeposits.put(mutationRecord);
    const syncedCust = await this.syncCustomerChange(updatedCust);

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_member_deposit_updated', { detail: { customer: syncedCust, mutation: mutationRecord } }));
    }

    try {
      if (typeof BroadcastChannel !== 'undefined') {
        const bc = new BroadcastChannel('ketoko_customer_sync');
        bc.postMessage({ type: 'MEMBER_DEPOSIT_UPDATED', customer: syncedCust, mutation: mutationRecord });
        bc.close();
      }
    } catch {}

    void (async () => {
      try {
        await lanService.submitMemberTopup({
          customer_id: cust.id,
          amount,
          payment_method: payload.payment_method,
          store_id: activeStoreId,
          store_name: activeStoreName,
          cashier_id: payload.cashier_id,
          cashier_name: payload.cashier_name,
          notes: payload.notes
        }).catch(() => {});
      } catch {}

      try {
        await this.broadcastCloudEvent('member_deposit_updated', {
          customer: syncedCust,
          mutation: mutationRecord,
          store_id: activeStoreId
        });
      } catch {}
    })();

    return { success: true, customer: syncedCust, mutation: mutationRecord };
  }

  /**
   * Mengambil seluruh data pelanggan dari Supabase Cloud dan menyimpannya ke IndexedDB lokal
   */
  async pullCustomersFromSupabase(force = false): Promise<{ count: number; error?: string }> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { count: 0, error: 'Supabase belum dikonfigurasi.' };
    }
    if (!(await this.isSupabaseReachable())) {
      return { count: 0, error: 'Cloud offline' };
    }

    // Hemat egress di Supabase Cloud (10 menit); di Home Lab (lokal, gratis egress,
    // tanpa Realtime WebSocket) cukup jeda 10 detik agar pelanggan baru dari Admin/Kasir selalu sinkron instan.
    const customerPullCooldownMs = this.isUsingHomeLab() ? 10000 : 600000;
    if (!force && this.lastCustomerPullAt && Date.now() - this.lastCustomerPullAt < customerPullCooldownMs) {
      return { count: 0 };
    }

    try {
      // 1. Tarik log pelanggan yang telah dihapus (Tombstone)
      try {
        const { data: remoteDeleted } = await supabase
          .from('sync_logs')
          .select('error_message')
          .eq('operation_type', 'DELETE_CUSTOMER')
          .order('synced_at', { ascending: false })
          .limit(500);

        if (remoteDeleted && remoteDeleted.length > 0) {
          for (const item of remoteDeleted) {
            if (item.error_message) {
              const cId = String(item.error_message).trim();
              await db.customers.delete(cId).catch(() => {});
            }
          }
        }
      } catch (err) {
        console.warn('[Sync] Gagal tarik tombstone pelanggan:', err);
      }

      const activeStoreId = this.getActiveStoreId();

      // 1.b Tarik Brankas PIN Karyawan (`emp_pin_%`) HANYA jika toko aktif adalah Koperasi (hemat >95% kuota egress di Tumbuh Makmur AC & toko umum!)
      const pinVaultMap = new Map<string, any>();
      if (isCooperativeStore(activeStoreId)) {
        try {
          const { data: vaultRows } = await supabase
            .from('app_configurations')
            .select('key_name, metadata')
            .like('key_name', 'emp_pin_%')
            .limit(3000);
          if (Array.isArray(vaultRows)) {
            for (const vr of vaultRows) {
              if (vr?.key_name && vr.metadata) {
                pinVaultMap.set(String(vr.key_name), vr.metadata);
              }
            }
          }
        } catch {}
      }

      // 2. Tarik SELURUH pelanggan aktif dari DB terpusat Koperasi / Toko Aktif
      const localMap = new Map<string, Customer>();
      try {
        const existingLocal = await db.customers.toArray();
        for (const lc of existingLocal) {
          localMap.set(String(lc.id).trim(), lc);
        }
      } catch {}

      let allCloudCustomers: Customer[] = [];
      let fromCust = 0;
      const stepCust = 1000;

      while (true) {
        let query = supabase
          .from('customers')
          .select('*')
          .order('name', { ascending: true });

        // Isolasi penarikan data pelanggan dari Cloud Supabase per cluster toko (Koperasi 1 & Koperasi 2 berbagi 1 pool saldo)
        const clusterIds = getClusterStoreIds(activeStoreId);
        if (activeStoreId === 'store-01') {
          query = query.or('store_id.eq.store-01,store_id.is.null');
        } else if (clusterIds.length > 1) {
          query = query.in('store_id', clusterIds);
        } else {
          query = query.eq('store_id', activeStoreId);
        }

        const { data: cloudBatch, error: custErr } = await query
          .range(fromCust, fromCust + stepCust - 1);

        if (custErr) throw custErr;
        if (!cloudBatch || cloudBatch.length === 0) break;

        const activeIsCoop = isCooperativeStore(activeStoreId);
        const normalizedBatch: Customer[] = (cloudBatch as Customer[])
          .filter((c) => {
            // Hard-guard isolasi: member/karyawan Koperasi TIDAK PERNAH boleh masuk ke Tumbuh Makmur maupun Evsa Grosir
            if (!activeIsCoop) {
              const cid = String(c.id || '').toLowerCase();
              const cstore = String(c.store_id || '').toLowerCase();
              if (cstore.startsWith('store-koperasimsl') || cid.startsWith('cust-msl-') || cid.startsWith('emp-')) {
                return false;
              }
            }
            return isCustomerBelongsToStoreOrCluster(c.store_id || activeStoreId, activeStoreId);
          })
          .map((c) => {
            const existing = localMap.get(String(c.id).trim());
            const baseHydrated = hydrateCloudCustomer(c, activeStoreId, existing);
            const vKey = getEmployeePinVaultKey(baseHydrated);
            const vMeta = vKey ? pinVaultMap.get(vKey) : null;
            if (!vMeta) return baseHydrated;
            const wasReset = Boolean(vMeta.reset_at && !vMeta.pin_hash);
            const vPin = !wasReset && vMeta.pin_hash ? String(vMeta.pin_hash).toLowerCase().trim() : null;
            const vBlocked = Boolean(vMeta.is_blocked);
            const vPhone = vMeta.phone && vMeta.phone !== '-' ? String(vMeta.phone) : undefined;
            return preserveCustomerSecurityMetadata(
              {
                ...baseHydrated,
                phone: (!baseHydrated.phone || baseHydrated.phone === '-') && vPhone ? vPhone : baseHydrated.phone
              },
              {
                pin_hash: vPin || undefined,
                is_card_blocked: vBlocked
              },
              {
                allowPinRemoval: wasReset,
                allowBlockChange: false
              }
            );
          });

        allCloudCustomers = allCloudCustomers.concat(normalizedBatch);
        fromCust += stepCust;
        if (cloudBatch.length < stepCust) break;
      }

      if (allCloudCustomers.length > 0) {
        await db.customers.bulkPut(allCloudCustomers);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ketoko_customers_synced', { detail: { count: allCloudCustomers.length } }));
        }
        try {
          if (typeof BroadcastChannel !== 'undefined') {
            const bc = new BroadcastChannel('ketoko_customer_sync');
            bc.postMessage({ type: 'CUSTOMERS_SYNCED', count: allCloudCustomers.length });
            bc.close();
          }
        } catch {}
      }

      this.lastCustomerPullAt = Date.now();
      return { count: allCloudCustomers.length };
    } catch (err: any) {
      console.warn('[Sync] Gagal menarik pelanggan dari Supabase:', err);
      return { count: 0, error: err.message || 'Gagal sinkron pelanggan' };
    }
  }

  /**
   * Mengirim seluruh pelanggan lokal ke Supabase Cloud (Inisialisasi / Rekonsiliasi)
   * sambil menjaga tag [PIN:...] & [STATUS:BLOCKED] yang sudah diaktifkan karyawan di Cloud.
   */
  async pushCustomersToSupabase(): Promise<{ count: number }> {
    const supabase = getSupabaseClient();
    if (!supabase || !navigator.onLine) return { count: 0 };

    try {
      const storeId = this.getActiveStoreId();
      const activeIsCoop = isCooperativeStore(storeId);
      const allLocal = await db.customers.toArray();
      const valid = allLocal.filter((c) => {
        if (!c || !c.id || !c.name) return false;
        if (!activeIsCoop) {
          const cid = String(c.id).toLowerCase();
          const cstore = String(c.store_id || '').toLowerCase();
          if (cstore.startsWith('store-koperasimsl') || cid.startsWith('cust-msl-') || cid.startsWith('emp-')) {
            return false;
          }
        }
        return isCustomerBelongsToStoreOrCluster(c.store_id || storeId, storeId);
      });
      if (valid.length === 0) return { count: 0 };

      // Tarik peta ringkas address & phone dari Cloud agar PIN HP karyawan tidak pernah tertimpa saat batch push
      const remoteSecurityMap = new Map<string, { address?: string; phone?: string }>();
      try {
        let from = 0;
        const step = 1000;
        while (true) {
          let q = supabase.from('customers').select('id, address, phone');
          const clusterIds = getClusterStoreIds(storeId);
          if (storeId === 'store-01') {
            q = q.or('store_id.eq.store-01,store_id.is.null');
          } else if (clusterIds.length > 1) {
            q = q.in('store_id', clusterIds);
          } else {
            q = q.eq('store_id', storeId);
          }
          const { data: batch, error: qErr } = await q.range(from, from + step - 1);
          if (qErr || !batch || batch.length === 0) break;
          for (const row of batch as Array<{ id: string; address?: string; phone?: string }>) {
            if (row?.id) remoteSecurityMap.set(String(row.id).trim(), row);
          }
          from += step;
          if (batch.length < step) break;
        }
      } catch {}

      const mergedValid = valid.map((c) => {
        const remote = remoteSecurityMap.get(String(c.id).trim());
        if (!remote) return c;
        const mergedPhone =
          (!c.phone || c.phone === '-') && remote.phone && remote.phone !== '-'
            ? remote.phone
            : c.phone;
        return preserveCustomerSecurityMetadata(
          { ...c, phone: mergedPhone || '-' },
          { address: remote.address }
        );
      });

      // Cegah pelanggan dobel naik lagi ke cloud (khusus store-01): dua mesin
      // bisa membuat pelanggan yang sama (nama+telepon sama) dengan id lokal
      // berbeda. Hanya satu yang di-push: yang masih ada di cloud (hasil
      // merge), kalau dua-duanya ada, yang paling dulu dibuat. Yang tidak
      // di-push akan dihapus dari mesin lokal lewat tombstone DELETE_CUSTOMER
      // saat pull berikutnya. Koperasi dan toko lain tidak diubah perilakunya.
      let pushList = mergedValid;
      if (storeId === 'store-01') {
        const customerKey = (c: any) => {
          const phone = String(c.phone || '').trim();
          return `${String(c.name || '').trim().toLowerCase()}|${phone === '-' ? '' : phone}`;
        };
        const byKey = new Map<string, any[]>();
        for (const c of mergedValid) {
          const k = customerKey(c);
          const arr = byKey.get(k) || [];
          arr.push(c);
          byKey.set(k, arr);
        }
        pushList = [];
        for (const group of byKey.values()) {
          group.sort((a, b) => {
            const aInCloud = remoteSecurityMap.has(String(a.id).trim()) ? 0 : 1;
            const bInCloud = remoteSecurityMap.has(String(b.id).trim()) ? 0 : 1;
            if (aInCloud !== bInCloud) return aInCloud - bInCloud;
            const aT = a.created_at ? new Date(a.created_at).getTime() : 0;
            const bT = b.created_at ? new Date(b.created_at).getTime() : 0;
            return aT - bT;
          });
          pushList.push(group[0]);
        }
      }

      const chunkSize = 100;
      let pushed = 0;
      for (let i = 0; i < pushList.length; i += chunkSize) {
        const slice = pushList.slice(i, i + chunkSize);
        const { error } = await upsertCustomerBatchWithFallback(supabase, slice, storeId);
        if (!error) pushed += slice.length;
      }

      return { count: pushed };
    } catch (err) {
      console.warn('[Sync] Gagal push pelanggan ke Supabase:', err);
      return { count: 0 };
    }
  }

  /**
   * Kirim ulang perubahan produk/stok lokal yang sempat gagal terunggah ke server
   * (misal karena timeout / offline saat admin klik Simpan), agar edit stok
   * tidak pernah hilang diam-diam.
   */
  async pushPendingProductsToSupabase(): Promise<{ pushedCount: number }> {
    const pendingIds = Array.from(this.getPendingProductIds());
    if (pendingIds.length === 0 || !navigator.onLine) return { pushedCount: 0 };
    const supabase = getSupabaseClient();
    if (!supabase || !(await this.isSupabaseReachable())) return { pushedCount: 0 };

    const storeId = this.getActiveStoreId();
    let pushed = 0;
    for (const id of pendingIds) {
      try {
        const prod = await db.products.get(id);
        if (!prod) {
          this.clearProductPendingSync(id);
          continue;
        }
        const payload = {
          id: String(prod.id),
          store_id: prod.store_id || storeId,
          barcode: prod.barcode || String(prod.id),
          name: prod.name,
          category: prod.category || 'Umum',
          buy_price: Number(prod.buy_price) || 0,
          retail_price: Number(prod.retail_price) || 0,
          wholesale_price: Number(prod.wholesale_price) || 0,
          stock: Number(prod.stock) || 0,
          unit: prod.unit || 'Pcs',
          rack_location: prod.rack_location || 'Rak Utama',
          image_url: prod.image_url || '',
          updated_at: prod.updated_at || new Date().toISOString()
        };
        const { error } = await supabase.from('products').upsert(payload, { onConflict: 'id' });
        if (!error) {
          this.clearProductPendingSync(id);
          pushed++;
        }
      } catch {}
    }
    return { pushedCount: pushed };
  }

  /**
   * Tarik hanya produk yang baru berubah (delta by updated_at) dari server Home Lab.
   * Sangat ringan (0-5 baris per panggilan, 0 biaya egress) untuk menggantikan Realtime WebSocket
   * agar komputer Kasir dan Admin selalu melihat stok terbaru dalam hitungan detik.
   */
  async pullProductDeltas(): Promise<{ count: number }> {
    if (!navigator.onLine) return { count: 0 };
    const supabase = getSupabaseClient();
    if (!supabase || !(await this.isSupabaseReachable())) return { count: 0 };

    try {
      const storeId = this.getActiveStoreId();
      const sinceIso = this.lastProductDeltaIso
        ? new Date(Math.max(0, new Date(this.lastProductDeltaIso).getTime() - 5000)).toISOString()
        : new Date(Date.now() - 10 * 60 * 1000).toISOString();

      const { data: changed, error } = await supabase
        .from('products')
        .select('*')
        .eq('store_id', storeId)
        .gt('updated_at', sinceIso)
        .order('updated_at', { ascending: true })
        .limit(300);

      if (error || !changed || changed.length === 0) {
        this.lastProductDeltaIso = new Date().toISOString();
        return { count: 0 };
      }

      const deletedIds = this.getDeletedProductIds();
      const pendingIds = this.getPendingProductIds();
      const toPut: Product[] = [];
      let newestIso = this.lastProductDeltaIso || sinceIso;

      for (const cp of changed as Product[]) {
        const cId = String(cp.id).trim();
        if (!cId || deletedIds.has(cId)) continue;
        if (cp.updated_at && cp.updated_at > newestIso) newestIso = cp.updated_at;
        // Jangan timpa produk yang masih menunggu antrean push dari mesin ini
        if (pendingIds.has(cId)) continue;

        const local = await db.products.get(cId).catch(() => undefined);
        if (local && local.updated_at && cp.updated_at) {
          if (new Date(local.updated_at).getTime() > new Date(cp.updated_at).getTime()) {
            continue;
          }
        }
        toPut.push({
          ...cp,
          id: cId,
          store_id: cp.store_id || storeId,
          min_wholesale_qty: Number(cp.min_wholesale_qty ?? local?.min_wholesale_qty) || 1,
          min_stock_alert: Number(cp.min_stock_alert ?? local?.min_stock_alert) || 5,
          image_url: cp.image_url || local?.image_url || ''
        });
      }

      this.lastProductDeltaIso = newestIso;
      if (toPut.length > 0) {
        await db.products.bulkPut(toPut);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ketoko_catalog_synced', { detail: { count: toPut.length } }));
        }
      }
      return { count: toPut.length };
    } catch {
      return { count: 0 };
    }
  }

  async pullFromSupabase(force = false): Promise<{ count: number; error?: string; products?: Product[] }> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { count: 0, error: 'Supabase belum dikonfigurasi.' };
    }
    if (!(await this.isSupabaseReachable())) {
      return { count: 0, error: 'Cloud offline' };
    }

    // Hemat egress di Supabase Cloud (15 menit), sedangkan di Home Lab (lokal,
    // gratis egress & tanpa Realtime WebSocket) cukup jeda 60 detik.
    const pullCooldownMs = this.isUsingHomeLab() ? 60000 : 900000;
    if (!force && this.lastProductPullAt && Date.now() - this.lastProductPullAt < pullCooldownMs) {
      return { count: 0, products: [] };
    }

    try {
      this.isSyncing = true;
      this.notifyStatusChange();
      const storeId = this.getActiveStoreId();

      // 1. Tarik log produk terhapus terbaru dari Supabase sync_logs (Tombstone)
      const deletedProductIds = this.getDeletedProductIds();
      if (storeId === 'store-01') {
        try {
          const { data: remoteDeleted, error: logErr } = await supabase
            .from('sync_logs')
            .select('error_message')
            .eq('operation_type', 'DELETE_PRODUCT')
            .order('synced_at', { ascending: false })
            .limit(500);

          if (!logErr && remoteDeleted && remoteDeleted.length > 0) {
            for (const item of remoteDeleted) {
              if (item.error_message) {
                const pId = String(item.error_message).trim();
                // Jika produk ini sudah di-unmark/diaktifkan ulang di lokal, lewati (jangan hapus)
                const localDeleted = this.getDeletedProductIds();
                if (!localDeleted.has(pId)) {
                  continue;
                }
                deletedProductIds.add(pId);
                this.markProductDeletedLocally(pId);
                await db.products.delete(pId).catch(() => {});
              }
            }
          }
        } catch (err) {
          console.warn('[Sync] Gagal tarik tombstone sync_logs:', err);
        }
      }

      // Bersihkan produk lokal yang tercatat sudah terhapus
      for (const delId of deletedProductIds) {
        await db.products.delete(delId).catch(() => {});
      }

      // 2. Tarik SELURUH produk aktif dari Supabase untuk store aktif ini
      let allCloudProducts: Product[] = [];
      let fromProd = 0;
      const stepProd = 1000;
      while (true) {
        const { data: cloudBatch, error: prodErr } = await supabase
          .from('products')
          .select('*')
          .eq('store_id', storeId)
          .order('name', { ascending: true })
          .range(fromProd, fromProd + stepProd - 1);

        if (prodErr) throw prodErr;
        if (!cloudBatch || cloudBatch.length === 0) break;

        allCloudProducts = allCloudProducts.concat(cloudBatch as Product[]);
        fromProd += stepProd;
        if (cloudBatch.length < stepProd) break;
      }

      if (allCloudProducts.length > 0) {
        // Filter agar produk yang sudah dihapus TIDAK PERNAH dimasukkan kembali
        // + untuk store-01 (Tumbuh Makmur AC): buang produk grosir/sembako yang
        // tidak sengaja terunggah ke cloud (24.531 item importedProducts.json).
        // Katalog AC yang benar hanya berkategori 'Umum' (1.503 item).
        const GROSIR_CATEGORIES = new Set([
          'kebutuhan umum', 'perawatan & rumah tangga', 'makanan & sembako',
          'minuman', 'alat tulis & kantor', 'rokok & tembakau',
          'obat & kesehatan', 'peralatan & rumah'
        ]);
        const activeProducts = allCloudProducts.filter(
          (p) => !deletedProductIds.has(String(p.id).trim()) &&
            !(storeId === 'store-01' && GROSIR_CATEGORIES.has(String(p.category || '').toLowerCase().trim()))
        );

        if (activeProducts.length > 0) {
          // Gabungkan dengan data lokal (pertahankan min_wholesale_qty, min_stock_alert, image_url, dan item lokal yang lebih baru)
          const currentLocalProds = await db.products.toArray();
          const localMap = new Map<string, Product>();
          for (const lp of currentLocalProds) {
            localMap.set(String(lp.id).trim(), lp);
          }

          const pendingIds = this.getPendingProductIds();
          const mergedProducts: Product[] = activeProducts.map((cp) => {
            const cId = String(cp.id).trim();
            const local = localMap.get(cId);
            if (local && pendingIds.has(cId)) {
              return local;
            }
            if (local && local.updated_at && cp.updated_at) {
              const localTime = new Date(local.updated_at).getTime();
              const cloudTime = new Date(cp.updated_at).getTime();
              if (localTime > cloudTime) {
                return local;
              }
            }
            return {
              ...cp,
              id: cId,
              store_id: cp.store_id || storeId,
              min_wholesale_qty: Number(cp.min_wholesale_qty ?? local?.min_wholesale_qty) || 1,
              min_stock_alert: Number(cp.min_stock_alert ?? local?.min_stock_alert) || 5,
              unit_conversions: local?.unit_conversions,
              image_url: cp.image_url || local?.image_url || ''
            };
          });

          // Simpan produk aktif terbaru ke IndexedDB dalam batch (TANPA menghapus item baru lokal yang sedang disinkronkan)
          const chunkSize = 1000;
          for (let i = 0; i < mergedProducts.length; i += chunkSize) {
            await db.products.bulkPut(mergedProducts.slice(i, i + chunkSize));
          }
        }

        this.lastSyncTime = new Date().toISOString();
        this.lastProductDeltaIso = this.lastSyncTime;
        localStorage.setItem('ketoko_last_sync_time', this.lastSyncTime);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ketoko_catalog_synced', { detail: { count: activeProducts.length } }));
        }
        this.lastProductPullAt = Date.now();
        return { count: activeProducts.length, products: activeProducts };
      }

      return { count: 0, products: [] };
    } catch (err: any) {
      this.lastError = err.message;
      return { count: 0, error: err.message };
    } finally {
      this.isSyncing = false;
      this.notifyStatusChange();
    }
  }

  async pushCatalogToSupabase(
    onProgress?: (progress: { current: number; total: number; percent: number }) => void
  ): Promise<{ success: boolean; totalUploaded: number; totalDeleted: number; error?: string }> {
    const supabase = getSupabaseClient();
    if (!supabase) {
      return { success: false, totalUploaded: 0, totalDeleted: 0, error: 'Supabase belum dikonfigurasi.' };
    }

    try {
      this.isSyncing = true;
      this.notifyStatusChange();
      const storeId = this.getActiveStoreId();

      // 1. Ambil seluruh produk aktif milik toko ini di IndexedDB lokal (isolasi ketat antar toko!)
      const rawProducts = await db.products.toArray();
      const allProducts = rawProducts.filter((p) =>
        storeId === 'store-01' ? !p.store_id || p.store_id === 'store-01' : p.store_id === storeId
      );
      const total = allProducts.length;
      const chunkSize = 200;
      let current = 0;

      // 2. Upload / Upsert seluruh produk lokal ke Supabase
      for (let i = 0; i < total; i += chunkSize) {
        const chunk = allProducts.slice(i, i + chunkSize).map((p) => ({
          id: String(p.id),
          store_id: storeId,
          barcode: p.barcode || '',
          name: p.name,
          category: p.category || 'Umum',
          buy_price: Number(p.buy_price) || 0,
          retail_price: Number(p.retail_price) || 0,
          wholesale_price: Number(p.wholesale_price) || 0,
          stock: Number(p.stock) || 0,
          unit: p.unit || 'Pcs',
          rack_location: p.rack_location || 'Rak Utama',
          image_url: p.image_url || '',
          updated_at: p.updated_at || new Date().toISOString()
        }));

        const { error } = await supabase.from('products').upsert(chunk, { onConflict: 'id' });
        if (error) throw error;

        current += chunk.length;
        onProgress?.({
          current,
          total,
          percent: Math.round((current / total) * 100)
        });
      }

      // 3. Rekonsiliasi Ground Truth: Cari produk di Supabase store ini yang SUDAH DIHAPUS di komputer ini
      const localIdSet = new Set(allProducts.map((p) => String(p.id).trim()));
      const remoteIdsToDelete: string[] = [];
      let from = 0;
      const step = 1000;
      while (true) {
        const { data: cloudBatch, error: listErr } = await supabase
          .from('products')
          .select('id')
          .eq('store_id', storeId)
          .range(from, from + step - 1);

        if (listErr || !cloudBatch || cloudBatch.length === 0) break;

        for (const item of cloudBatch) {
          const cId = String(item.id).trim();
          if (!localIdSet.has(cId)) {
            remoteIdsToDelete.push(cId);
          }
        }

        from += step;
        if (cloudBatch.length < step) break;
      }

      // 4. Hapus produk usang tersebut dari Supabase & catat tombstone di sync_logs
      let deletedCount = 0;
      if (remoteIdsToDelete.length > 0) {
        const delBatchSize = 100;
        for (let i = 0; i < remoteIdsToDelete.length; i += delBatchSize) {
          const batch = remoteIdsToDelete.slice(i, i + delBatchSize);
          await supabase.from('products').delete().in('id', batch).eq('store_id', storeId);

          const logsToInsert = batch.map((bId) => ({
            branch_id: 'BR-01',
            operation_type: 'DELETE_PRODUCT',
            error_message: bId,
            status: 'DELETED',
            synced_at: new Date().toISOString()
          }));
          await supabase.from('sync_logs').insert(logsToInsert);
          deletedCount += batch.length;
        }
      }

      // 5. Broadcast ke seluruh komputer lain bahwa katalog telah di-refresh penuh
      await this.broadcastCloudEvent('catalog_refreshed', {
        timestamp: new Date().toISOString(),
        totalProducts: total,
        deletedProducts: deletedCount,
        store_id: storeId
      });

      this.lastSyncTime = new Date().toISOString();
      localStorage.setItem('ketoko_last_sync_time', this.lastSyncTime);

      return { success: true, totalUploaded: total, totalDeleted: deletedCount };
    } catch (err: any) {
      return { success: false, totalUploaded: 0, totalDeleted: 0, error: err.message };
    } finally {
      this.isSyncing = false;
      this.notifyStatusChange();
    }
  }

  async getPendingCount(): Promise<number> {
    return await db.syncQueue.count();
  }

  async getRecentTransactions(limit = 20): Promise<Transaction[]> {
    return await db.transactions.orderBy('created_at').reverse().limit(limit).toArray();
  }

  /**
   * Tarik transaksi kasir terbaru dari Cloud Supabase agar Admin bisa melihat penjualan kasir
   */
  async pullTransactionsFromSupabase(limit = 200): Promise<{ count: number; error?: string; transactions?: Transaction[] }> {
    const supabase = getSupabaseClient();
    if (!supabase) return { count: 0, error: 'Supabase tidak aktif' };
    if (!(await this.isSupabaseReachable())) return { count: 0, error: 'Cloud offline' };

    try {
      const storeId = this.getActiveStoreId();
      const clusterIds = getClusterStoreIds(storeId);
      let trxQuery = supabase
        .from('transactions')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (storeId === 'store-01') {
        trxQuery = trxQuery.or('store_id.eq.store-01,store_id.is.null');
      } else if (clusterIds.length > 1) {
        trxQuery = trxQuery.in('store_id', clusterIds);
      } else {
        trxQuery = trxQuery.eq('store_id', storeId);
      }
      const { data: cloudTrx, error: trxErr } = await trxQuery;

      if (trxErr) throw trxErr;
      if (!cloudTrx || cloudTrx.length === 0) return { count: 0 };

      // 1. Ambil daftar transaksi yang sudah dihapus (Tombstone) untuk store ini
      const deletedIds = this.getDeletedTransactionIds();
      try {
        const { data: remoteDeleted } = await supabase
          .from('sync_logs')
          .select('error_message')
          .eq('operation_type', 'DELETE_TRANSACTION')
          .order('synced_at', { ascending: false })
          .limit(60);

        if (remoteDeleted && remoteDeleted.length > 0) {
          for (const item of remoteDeleted) {
            if (item.error_message) {
              deletedIds.add(item.error_message);
              this.markTransactionDeletedLocally(item.error_message);
              await db.transactions.delete(item.error_message).catch(() => {});
              await db.syncQueue.delete(item.error_message).catch(() => {});
            }
          }
        }
      } catch {}

      // 2. Filter hanya transaksi yang tidak dihapus
      const activeCloudTrx = cloudTrx.filter(t => !deletedIds.has(String(t.id)));
      if (activeCloudTrx.length === 0) return { count: 0, transactions: [] };

      const trxIds = activeCloudTrx.map(t => String(t.id));

      // Ambil detail items transaksi dalam batch 100 ID (mencegah error HTTP 414 URI Too Long saat tarik 500 nota laporan!)
      const cloudItems: any[] = [];
      const itemChunkSize = 100;
      for (let i = 0; i < trxIds.length; i += itemChunkSize) {
        const batchIds = trxIds.slice(i, i + itemChunkSize);
        const { data: batchItems, error: itemsErr } = await supabase
          .from('transaction_items')
          .select('*')
          .in('transaction_id', batchIds);
        if (itemsErr) {
          console.warn('[SyncService] Gagal ambil items transaksi batch:', itemsErr);
        } else if (batchItems && batchItems.length > 0) {
          cloudItems.push(...batchItems);
        }
      }

      const itemsMap = new Map<string, any[]>();
      if (cloudItems) {
        for (const item of cloudItems) {
          const list = itemsMap.get(item.transaction_id) || [];
          const line = {
            product_id: String(item.product_id),
            product_name: item.product_name,
            qty: Number(item.qty) || 1,
            unit: item.unit || 'Pcs',
            buy_price: Number(item.cost_price) || 0,
            price_applied: Number(item.unit_price) || 0,
            is_wholesale: false,
            subtotal_item: Number(item.subtotal) || 0
          };
          // Pertahanan: bila cloud berisi salinan baris item yang sama
          // (pernah terjadi sampai 12x), jangan bawa semuanya ke laporan.
          const isDup = list.some((l) => l.product_id === line.product_id && l.qty === line.qty && l.price_applied === line.price_applied && l.subtotal_item === line.subtotal_item);
          if (!isDup) list.push(line);
          itemsMap.set(item.transaction_id, list);
        }
      }

      const formatted: Transaction[] = [];
      for (const t of activeCloudTrx) {
        const existing = await db.transactions.get(t.id);
        const cloudItemDetails = itemsMap.get(t.id);
        const resolvedItems = (cloudItemDetails && cloudItemDetails.length > 0)
          ? cloudItemDetails
          : (existing?.items && existing.items.length > 0 ? existing.items : []);

        formatted.push({
          id: String(t.id),
          store_id: t.store_id || storeId,
          receipt_number: t.receipt_number || `TRX-${t.id}`,
          branch_id: t.branch_id || 'BR-01',
          cashier_id: t.cashier_id || 'KASIR-01',
          cashier_name: t.cashier_name || 'Kasir',
          member_id: t.customer_id || undefined,
          customer_name: t.customer_name || (t.customer_id ? `Member #${t.customer_id}` : undefined),
          notes: t.notes || undefined,
          due_date: t.notes && t.notes.includes('Jatuh Tempo:') ? t.notes.split('Jatuh Tempo:')[1].trim() : undefined,
          items: resolvedItems,
          subtotal: Number(t.subtotal) || Number(t.grand_total) || 0,
          discount_amount: Number(t.discount_amount) || 0,
          tax_amount: Number(t.tax_amount) || 0,
          grand_total: Number(t.grand_total) || 0,
          cash_given: Number(t.cash_given) || Number(t.grand_total) || 0,
          change_returned: Number(t.change_due) || 0,
          payment_method: (t.payment_method || 'CASH') as any,
          created_at: t.created_at || new Date().toISOString(),
          synced: true,
          synced_at: t.synced_at || new Date().toISOString()
        });
      }

      await db.transactions.bulkPut(formatted);
      if (typeof window !== 'undefined' && formatted.length > 0) {
        window.dispatchEvent(new CustomEvent('ketoko_transactions_refreshed', { detail: { count: formatted.length } }));
      }
      return { count: formatted.length, transactions: formatted };
    } catch (err: any) {
      console.warn('[SyncService] Gagal tarik transaksi dari Supabase:', err.message);
      return { count: 0, error: err.message };
    }
  }

  /**
   * Upload faktur pembelian barang ke Cloud Supabase
   */
  async pushPurchaseToSupabase(purchase: any): Promise<boolean> {
    const storeId = this.getActiveStoreId();
    const purchaseWithStore = {
      ...purchase,
      store_id: purchase.store_id || storeId
    };

    // Siarkan event ke seluruh komputer kasir/admin di jaringan berbeda
    this.broadcastCloudEvent('purchase_created', purchaseWithStore);

    const supabase = getSupabaseClient();
    if (!supabase) return false;

    try {
      const { error } = await supabase.from('purchases').upsert({
        id: purchaseWithStore.id,
        store_id: storeId,
        invoice_number: purchaseWithStore.invoice_number,
        supplier_id: purchaseWithStore.supplier_id,
        supplier_name: purchaseWithStore.supplier_name,
        date: purchaseWithStore.date,
        payment_type: purchaseWithStore.payment_type || 'CASH',
        due_date: purchaseWithStore.due_date || null,
        subtotal: purchaseWithStore.subtotal || purchaseWithStore.total,
        discount: purchaseWithStore.discount || 0,
        total: purchaseWithStore.total,
        status: purchaseWithStore.status || 'RECEIVED',
        cashier_name: purchaseWithStore.cashier_name || 'Admin',
        notes: purchaseWithStore.notes || null,
        items: purchaseWithStore.items || [],
        created_at: purchaseWithStore.created_at || new Date().toISOString()
      });

      if (error) {
        console.warn('[SyncService] Gagal upload pembelian ke Supabase (tabel purchases mungkin belum ada):', error.message);
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Tarik data pembelian barang dari Cloud Supabase
   */
  async pullPurchasesFromSupabase(limit = 100): Promise<{ count: number }> {
    const supabase = getSupabaseClient();
    if (!supabase) return { count: 0 };
    if (!(await this.isSupabaseReachable())) return { count: 0 };

    try {
      const storeId = this.getActiveStoreId();
      const { data, error } = await supabase
        .from('purchases')
        .select('*')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .limit(limit);

      if (error || !data || data.length === 0) return { count: 0 };

      const parsedPurchases = data.map((p: any) => ({
        id: p.id,
        store_id: storeId,
        invoice_number: p.invoice_number,
        supplier_id: p.supplier_id,
        supplier_name: p.supplier_name,
        date: p.date,
        payment_type: p.payment_type,
        due_date: p.due_date,
        subtotal: p.subtotal,
        discount: p.discount,
        total: p.total,
        status: p.status,
        cashier_name: p.cashier_name,
        notes: p.notes,
        items: Array.isArray(p.items) ? p.items : (typeof p.items === 'string' ? JSON.parse(p.items) : []),
        created_at: p.created_at
      }));

      await db.purchases.bulkPut(parsedPurchases);
      return { count: parsedPurchases.length };
    } catch {
      return { count: 0 };
    }
  }

  /**
   * Sinkronisasi Hutang & Piutang dengan Supabase
   */
  async syncDebtsAndReceivables(): Promise<void> {
    const supabase = getSupabaseClient();
    if (!supabase) return;
    if (!(await this.isSupabaseReachable())) return;

    try {
      const storeId = this.getActiveStoreId();

      // 1. Push local debts milik toko aktif saja (cegah silang antar toko)
      const localDebts = (await db.debts.toArray()).filter((d) =>
        storeId === 'store-01' ? !d.store_id || d.store_id === 'store-01' : d.store_id === storeId
      );
      if (localDebts.length > 0) {
        for (const d of localDebts) {
          if (d.supplier_id) {
            await this.ensureSupplierExists(supabase, d.supplier_id, d.supplier_name);
          }
        }

        const debtsPayload = localDebts.map(d => ({
          id: d.id,
          store_id: storeId,
          supplier_id: d.supplier_id || null,
          supplier_name: d.supplier_name || 'Supplier Umum',
          invoice_number: d.invoice_number,
          amount: Number(d.total_amount) || 0,
          paid_amount: Number(d.paid_amount) || 0,
          due_date: d.due_date,
          status: d.status,
          notes: d.notes,
          created_at: d.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString()
        }));

        let { error: dErr } = await supabase.from('debts').upsert(debtsPayload, { onConflict: 'id' });
        if (dErr && (dErr.code === '23503' || dErr.message?.includes('violates foreign key constraint'))) {
          const fallbackDebts = debtsPayload.map(d => ({ ...d, supplier_id: null }));
          await supabase.from('debts').upsert(fallbackDebts, { onConflict: 'id' });
        }
      }

      // 2. Pull cloud debts for this store (strict store_id isolation)
      {
        let debtQuery = supabase.from('debts').select('*');
        if (storeId === 'store-01') {
          debtQuery = debtQuery.or('store_id.eq.store-01,store_id.is.null');
        } else {
          debtQuery = debtQuery.eq('store_id', storeId);
        }
        const { data: cloudDebts } = await debtQuery;
        if (cloudDebts && cloudDebts.length > 0) {
          await db.debts.bulkPut(cloudDebts.map((d: any) => ({
            id: d.id,
            store_id: d.store_id || storeId,
            supplier_id: d.supplier_id || undefined,
            supplier_name: d.supplier_name,
            invoice_number: d.invoice_number,
            total_amount: Number(d.amount) || 0,
            paid_amount: Number(d.paid_amount) || 0,
            remaining_amount: Math.max(0, (Number(d.amount) || 0) - (Number(d.paid_amount) || 0)),
            due_date: d.due_date,
            status: d.status,
            notes: d.notes,
            created_at: d.created_at
          })));
        }
      }

      // 3. Push local receivables milik toko aktif saja (cegah silang antar toko)
      const localRecs = (await db.receivables.toArray()).filter((r) =>
        storeId === 'store-01' ? !r.store_id || r.store_id === 'store-01' : r.store_id === storeId
      );
      if (localRecs.length > 0) {
        for (const r of localRecs) {
          if (r.customer_id) {
            await this.ensureCustomerExists(supabase, r.customer_id, r.customer_name);
          }
        }

        const recsPayload = localRecs.map(r => ({
          id: r.id,
          store_id: storeId,
          customer_id: r.customer_id || null,
          customer_name: r.customer_name || 'Pelanggan Umum',
          transaction_id: r.transaction_id || null,
          receipt_number: r.receipt_number,
          amount: Number(r.total_amount) || 0,
          paid_amount: Number(r.paid_amount) || 0,
          due_date: r.due_date,
          status: r.status,
          notes: r.notes,
          created_at: r.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString()
        }));

        let { error: rErr } = await supabase.from('receivables').upsert(recsPayload, { onConflict: 'id' });
        if (rErr && (rErr.code === '23503' || rErr.message?.includes('violates foreign key constraint'))) {
          const fallbackRecs = recsPayload.map(r => ({ ...r, customer_id: null }));
          await supabase.from('receivables').upsert(fallbackRecs, { onConflict: 'id' });
        }
      }

      // 4. Pull cloud receivables for this store (strict store_id isolation)
      {
        let recQuery = supabase.from('receivables').select('*');
        if (storeId === 'store-01') {
          recQuery = recQuery.or('store_id.eq.store-01,store_id.is.null');
        } else {
          recQuery = recQuery.eq('store_id', storeId);
        }
        const { data: cloudRecs } = await recQuery;
        if (cloudRecs && cloudRecs.length > 0) {
          await db.receivables.bulkPut(cloudRecs.map((r: any) => ({
            id: r.id,
            store_id: r.store_id || storeId,
            customer_id: r.customer_id || undefined,
            customer_name: r.customer_name,
            transaction_id: r.transaction_id || undefined,
            receipt_number: r.receipt_number,
            total_amount: Number(r.amount) || 0,
            paid_amount: Number(r.paid_amount) || 0,
            remaining_amount: Math.max(0, (Number(r.amount) || 0) - (Number(r.paid_amount) || 0)),
            due_date: r.due_date,
            status: r.status,
            notes: r.notes,
            created_at: r.created_at
          })));
        }
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ketoko_debt_receivable_updated'));
      }
      this.broadcastCloudEvent('debt_receivable_updated', { timestamp: new Date().toISOString(), store_id: storeId });
    } catch (err: any) {
      console.warn('[SyncService] Gagal sinkron hutang piutang:', err.message);
    }
  }

  /**
   * Sinkronkan seluruh data (Master Barang, Transaksi Kasir, Pembelian, Hutang Piutang)
   */
  async syncAllData(force = false): Promise<{ success: boolean; message: string }> {
    try {
      this.isSyncing = true;
      this.notifyStatusChange();

      // 0. Pre-flight health check (maks 3.5 detik). Jika cloud mati/522/kuota habis, langsung lewati tanpa macet!
      const isAlive = await this.isSupabaseReachable();
      if (!isAlive) {
        console.warn('[Sync] Server Supabase Cloud sedang tidak merespons (522/offline). Mode lokal aktif.');
        return { 
          success: false, 
          message: 'Server Cloud tidak merespons (Offline / Kuota Terlampaui). Transaksi tersimpan aman di database lokal kasir.' 
        };
      }

      // Jalankan seluruh modul sinkronisasi tanpa saling memblokir jika salah satu gagal
      await this.pushPendingProductsToSupabase().catch((err) => console.warn('[Sync] pushPendingProducts failed:', err));
      await this.pushLocalTransactionsToSupabase().catch((err) => console.warn('[Sync] pushLocal failed:', err));
      await this.reconcileQueue().catch((err) => console.warn('[Sync] reconcileQueue failed:', err));
      await this.pullTransactionsFromSupabase().catch((err) => console.warn('[Sync] pullTransactions failed:', err));
      await this.pullFromSupabase(force).catch((err) => console.warn('[Sync] pullProducts failed:', err));
      await this.pullPurchasesFromSupabase().catch((err) => console.warn('[Sync] pullPurchases failed:', err));
      await this.pullCustomersFromSupabase(force).catch((err) => console.warn('[Sync] pullCustomers failed:', err));
      await this.pushCustomersToSupabase().catch((err) => console.warn('[Sync] pushCustomers failed:', err));
      await this.syncDebtsAndReceivables().catch((err) => console.warn('[Sync] syncDebts failed:', err));

      this.lastSyncTime = new Date().toISOString();
      localStorage.setItem('ketoko_last_sync_time', this.lastSyncTime);
      this.notifyStatusChange();

      return { success: true, message: 'Semua data berhasil disinkronkan dengan Cloud' };
    } catch (err: any) {
      return { success: false, message: 'Sinkronisasi gagal: ' + err.message };
    } finally {
      this.isSyncing = false;
      this.notifyStatusChange();
    }
  }
}

export const syncService = new SyncService();
