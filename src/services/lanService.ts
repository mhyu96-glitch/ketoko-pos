import type { Product, Transaction, Customer, User } from '../types';
import { db } from '../db';

export type LanMode = 'SERVER' | 'CLIENT' | 'STANDALONE';

export interface LanConfig {
  mode: LanMode;
  serverUrl: string; // e.g. "http://192.168.1.100:5858"
  terminalId: string; // e.g. "KASIR-01"
  terminalName: string; // e.g. "Kasir Depan"
  autoSync: boolean;
}

export interface LanServerStatus {
  status?: string;
  running: boolean;
  port: number;
  ips: Array<{ iface: string; address: string; url: string }>;
  connectedClients?: number;
  total_products?: number;
  total_transactions?: number;
  store_profile?: any;
  tunnel?: {
    status: 'stopped' | 'starting' | 'running' | 'error';
    url: string | null;
    error: string | null;
  };
}

const STORAGE_KEY = 'ketoko_lan_config';

const DEFAULT_CONFIG: LanConfig = {
  mode: 'STANDALONE',
  serverUrl: 'http://192.168.1.100:5858',
  terminalId: 'KASIR-01',
  terminalName: 'Kasir Utama',
  autoSync: true
};

class LanService {
  private config: LanConfig;
  private eventSource: EventSource | null = null;
  private isOnlineWithServer = false;

  constructor() {
    this.config = this.loadConfig();
    // Deteksi sinkron instan jika dibuka lewat port LAN Server (:5858) agar SSE langsung aktif saat mount
    if (this.isRunningOnLanServerPort()) {
      const origin = window.location.origin.replace(/\/+$/, '');
      const nextMode: LanMode = this.config.mode === 'SERVER' ? 'SERVER' : 'CLIENT';
      const changed = this.config.mode !== nextMode || this.config.serverUrl !== origin;
      this.config = { ...this.config, mode: nextMode, serverUrl: origin };
      this.isOnlineWithServer = true;
      if (changed) {
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
        } catch {}
      }
    }
    this.autoDetectServerIfBrowser().catch(() => {});
  }

  private isRunningOnLanServerPort(): boolean {
    if (typeof window === 'undefined' || !window.location) return false;
    return window.location.port === '5858';
  }

  /**
   * Mengembalikan alamat LAN Server yang paling akurat:
   * - Saat dibuka lewat port :5858 (baik PC Server localhost:5858 maupun PC Client 192.168.x.x:5858),
   *   SELALU pakai window.location.origin agar tidak salah tembak IP default 192.168.1.100!
   * - Saat mode SERVER di luar port 5858, pakai http://127.0.0.1:5858.
   */
  public getEffectiveServerUrl(explicitUrl?: string): string {
    if (explicitUrl && explicitUrl.trim()) {
      return explicitUrl.trim().replace(/\/+$/, '');
    }
    if (this.isRunningOnLanServerPort()) {
      return window.location.origin.replace(/\/+$/, '');
    }
    if (this.config.mode === 'SERVER') {
      return 'http://127.0.0.1:5858';
    }
    return (this.config.serverUrl || 'http://127.0.0.1:5858').replace(/\/+$/, '');
  }

  /**
   * Otomatis mendeteksi jika aplikasi dibuka melalui domain/IP yang menyediakan API LAN Server
   */
  public async autoDetectServerIfBrowser(): Promise<boolean> {
    if (typeof window === 'undefined' || !window.location || !window.location.origin) return false;
    const origin = window.location.origin.replace(/\/+$/, '');
    if (origin.startsWith('file:') || origin === 'null') return false;

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${origin}/api/lan/status`, {
        signal: controller.signal,
        headers: { 'Cache-Control': 'no-cache' }
      });
      clearTimeout(timeoutId);

      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && (data.running || data.port !== undefined || data.ips || data.ip_addresses)) {
          this.isOnlineWithServer = true;
          const nextMode: LanMode = this.config.mode === 'SERVER' ? 'SERVER' : 'CLIENT';
          if (this.config.mode !== nextMode || this.config.serverUrl !== origin) {
            console.log('[LanService] Berhasil mendeteksi server Ketoko pada domain/origin:', origin);
            this.saveConfig({ mode: nextMode, serverUrl: origin });
          }
          return true;
        }
      }
    } catch {}
    return false;
  }

  public loadConfig(): LanConfig {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        return { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
      }
    } catch {}
    return { ...DEFAULT_CONFIG };
  }

  public normalizeServerUrl(raw: string): string {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^https?:\/\//i.test(s)) {
      s = 'http://' + s;
    }
    s = s.replace(/\/+$/, '');
    // Jika alamat IP/host tidak menyertakan port, otomatis tambahkan :5858
    try {
      const u = new URL(s);
      if (!u.port && /^(localhost|\d{1,3}(?:\.\d{1,3}){3})$/i.test(u.hostname)) {
        u.port = '5858';
        return u.origin;
      }
      return u.origin;
    } catch {
      return s;
    }
  }

  public saveConfig(updates: Partial<LanConfig>): LanConfig {
    const cleanUpdates = { ...updates };
    if (cleanUpdates.serverUrl) {
      cleanUpdates.serverUrl = this.normalizeServerUrl(cleanUpdates.serverUrl);
    }
    this.config = { ...this.config, ...cleanUpdates };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.config));
      window.dispatchEvent(new CustomEvent('ketoko_lan_config_updated', { detail: this.config }));
    } catch {}
    return this.config;
  }

  public getConfig(): LanConfig {
    return { ...this.config };
  }

  public isServerMode(): boolean {
    return this.config.mode === 'SERVER';
  }

  public isClientMode(): boolean {
    return this.config.mode === 'CLIENT';
  }

  public isLanActive(): boolean {
    return this.isRunningOnLanServerPort() || this.config.mode === 'CLIENT' || this.config.mode === 'SERVER' || this.isOnlineWithServer;
  }

  public getIsConnected(): boolean {
    return this.isOnlineWithServer;
  }

  /**
   * Tes koneksi ke Server LAN dengan menghitung latency (ping)
   */
  public async testConnection(serverUrl: string = this.config.serverUrl): Promise<{
    success: boolean;
    latencyMs: number;
    status?: any;
    error?: string;
  }> {
    const cleanUrl = this.normalizeServerUrl(serverUrl) || this.getEffectiveServerUrl();
    const startTime = performance.now();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 4000);

      const res = await fetch(`${cleanUrl}/api/lan/status`, {
        signal: controller.signal,
        headers: { 'Cache-Control': 'no-cache' }
      });

      clearTimeout(timeoutId);
      const latencyMs = Math.round(performance.now() - startTime);

      if (!res.ok) {
        throw new Error(`HTTP Error ${res.status}`);
      }

      const data = await res.json();
      this.isOnlineWithServer = true;
      return { success: true, latencyMs, status: data };
    } catch (err: any) {
      this.isOnlineWithServer = false;
      const latencyMs = Math.round(performance.now() - startTime);
      return {
        success: false,
        latencyMs,
        error: err.name === 'AbortError' ? 'Koneksi timeout (Server tidak merespons / Firewall Port 5858 tertutup)' : err.message
      };
    }
  }

  /**
   * Mengambil status server lokal dari Electron main process ATAU langsung via HTTP /api/lan/status (Chrome/Browser)
   */
  public async getLocalElectronServerStatus(): Promise<LanServerStatus | null> {
    try {
      const electronApi = (window as any).electronAPI;
      if (electronApi && electronApi.lan && typeof electronApi.lan.getStatus === 'function') {
        const raw = await electronApi.lan.getStatus();
        return {
          running: !!raw.running,
          port: raw.port || 5858,
          ips: raw.ips || [],
          connectedClients: raw.connectedClients || 0
        };
      }
    } catch (err) {
      console.warn('[LanService] Error fetching electron lan status:', err);
    }

    // Fallback HTTP langsung ke LAN Server (:5858) agar Chrome/Browser juga menampilkan IP & jumlah kasir terhubung!
    try {
      const baseUrl = this.getEffectiveServerUrl();
      if (baseUrl && !baseUrl.startsWith('file:')) {
        const controller = new AbortController();
        const tid = setTimeout(() => controller.abort(), 3000);
        const res = await fetch(`${baseUrl}/api/lan/status`, {
          signal: controller.signal,
          headers: { 'Cache-Control': 'no-cache' }
        });
        clearTimeout(tid);
        if (res.ok) {
          const data = await res.json();
          const rawIps = Array.isArray(data.ip_addresses) ? data.ip_addresses : (Array.isArray(data.ips) ? data.ips : []);
          return {
            status: data.status || 'online',
            running: true,
            port: data.port || 5858,
            ips: rawIps,
            connectedClients: Number(data.connected_clients ?? data.connectedClients ?? 0),
            total_products: data.total_products,
            total_transactions: data.total_transactions,
            store_profile: data.store_profile
          };
        }
      }
    } catch {}
    return null;
  }

  /**
   * Ambil stok & harga ringan dari server pusat (~40KB gzipped, <5ms!) tanpa download ulang 4.900 produk penuh
   */
  public async fetchCentralStocks(
    serverUrl?: string,
    storeId?: string
  ): Promise<Array<{ id: string; stock: number; retail_price?: number; wholesale_price?: number }>> {
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || '' : '');
    const query = activeStore ? `?store_id=${encodeURIComponent(activeStore)}` : '';
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${cleanUrl}/api/lan/stocks${query}`, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal
      });
      clearTimeout(tid);
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json.data) ? json.data : [];
    } catch {
      return [];
    }
  }

  /**
   * Ambil seluruh produk dari server pusat (untuk mode Klien & sinkron awal)
   */
  public async fetchCentralProducts(serverUrl?: string, storeId?: string): Promise<Product[]> {
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || '' : '');
    const query = activeStore ? `?store_id=${encodeURIComponent(activeStore)}` : '';
    const res = await fetch(`${cleanUrl}/api/lan/products${query}`, {
      headers: { 'Cache-Control': 'no-cache' }
    });

    if (!res.ok) {
      throw new Error(`Gagal mengambil data produk dari server: HTTP ${res.status}`);
    }

    const json = await res.json();
    return json.data || [];
  }

  /**
   * Kirim transaksi kasir langsung ke Server Pusat (Atomic Checkout)
   */
  public async submitTransaction(
    trx: Transaction,
    config: LanConfig = this.config
  ): Promise<{
    success: boolean;
    error?: string;
    updatedStocks?: Array<{ id: string; stock: number }>;
  }> {
    // Jangan pernah mencoba menembak IP LAN (dan menunggu timeout 6 detik!) jika mode LAN tidak aktif!
    if (!this.isLanActive()) {
      return { success: false, error: 'LAN mode tidak aktif (Standalone/Cloud)' };
    }

    const cleanUrl = this.getEffectiveServerUrl(config !== this.config ? config.serverUrl : undefined);

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 5000);

      const payload = {
        ...trx,
        terminal_id: config.terminalId,
        cashier_name: trx.cashier_name || config.terminalName
      };

      const res = await fetch(`${cleanUrl}/api/lan/transactions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Terminal-Id': config.terminalId
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }

      const result = await res.json();
      this.isOnlineWithServer = true;
      this.markLanPushed([trx.id]);
      return {
        success: true,
        updatedStocks: result.updated_stocks || []
      };
    } catch (err: any) {
      this.isOnlineWithServer = false;
      return {
        success: false,
        error: err.name === 'AbortError' ? 'Koneksi ke Server terputus saat checkout' : err.message
      };
    }
  }

  /**
   * Kirim batch transaksi offline ke Server setelah reconnect
   */
  public async pushOfflineTransactions(
    transactions: Transaction[],
    serverUrl?: string
  ): Promise<{ success: boolean; count: number; error?: string }> {
    if (!transactions || transactions.length === 0) {
      return { success: true, count: 0 };
    }

    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const res = await fetch(`${cleanUrl}/api/lan/sync/push`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transactions })
      });

      if (!res.ok) {
        throw new Error(`HTTP Error ${res.status}`);
      }

      const data = await res.json();
      return { success: true, count: data.synced_count || 0 };
    } catch (err: any) {
      return { success: false, count: 0, error: err.message };
    }
  }

  private getLanPushedSet(): Set<string> {
    try {
      const raw = localStorage.getItem('ketoko_lan_pushed_ids');
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return new Set(arr.map(String));
      }
    } catch {}
    return new Set();
  }

  private markLanPushed(ids: string[]): void {
    try {
      const set = this.getLanPushedSet();
      for (const id of ids) {
        if (id) set.add(String(id));
      }
      localStorage.setItem('ketoko_lan_pushed_ids', JSON.stringify(Array.from(set).slice(-600)));
    } catch {}
  }

  /**
   * Dorong otomatis seluruh transaksi lokal yang belum tersinkron ke PC Server LAN (:5858)
   * agar nota kasir langsung masuk ke Dashboard Admin, TANPA menghapus antrean db.syncQueue
   * milik Home Lab / Cloud (sehingga transaksi tetap otomatis tersinkron ke Home Lab saat online!).
   */
  public async pushPendingLocalTransactionsToLan(activeStoreId?: string): Promise<number> {
    if (!this.isLanActive()) return 0;
    try {
      const storeFilter =
        activeStoreId ||
        (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || '' : '');

      const alreadyLanPushed = this.getLanPushedSet();
      const pendingMap = new Map<string, Transaction>();

      // 1. Ambil dari antrean syncQueue yang belum pernah dikirim ke LAN Server
      const queueRows = await db.syncQueue.toArray().catch(() => []);
      for (const q of queueRows) {
        const tid = q?.payload?.id ? String(q.payload.id) : '';
        if (tid && !alreadyLanPushed.has(tid)) {
          if (!storeFilter || !q.payload.store_id || q.payload.store_id === storeFilter) {
            pendingMap.set(tid, q.payload);
          }
        }
      }

      // 2. Ambil juga transaksi lokal terbaru yang belum tercatat di LAN Server (kecuali seed historis)
      const recentLocal = await db.transactions.orderBy('created_at').reverse().limit(150).toArray().catch(() => []);
      for (const t of recentLocal) {
        const tid = String(t.id || '');
        if (!tid || alreadyLanPushed.has(tid) || tid.startsWith('trx-evsa-') || tid.startsWith('trx-evsam-') || tid.startsWith('trx-raffasya-')) continue;
        if (storeFilter && t.store_id && t.store_id !== storeFilter) continue;
        if (!pendingMap.has(tid)) {
          pendingMap.set(tid, t);
        }
      }

      const toPush = Array.from(pendingMap.values());
      if (toPush.length === 0) return 0;

      const res = await this.pushOfflineTransactions(toPush);
      if (res.success && res.count > 0) {
        // Tandai sudah sampai LAN Server SAJA; biarkan db.syncQueue & synced=false
        // tetap utuh sampai Home Lab (:3006) / Cloud benar-benar menerima transaksinya!
        this.markLanPushed(toPush.map((t) => String(t.id)));
        return res.count;
      }
    } catch {}
    return 0;
  }

  /**
   * Listen Real-Time Stock Updates & Events dari Server via SSE
   */
  public initEventSource(
    onStockUpdate: (stocks: Array<{ id: string; stock: number }>) => void,
    onProductUpdate?: (prod: Product) => void,
    onTransactionCreated?: (data: any) => void,
    onTransactionDeleted?: (trxId: string) => void,
    onCustomerUpdate?: (cust: Customer) => void,
    onCustomerDelete?: (id: string) => void
  ): () => void {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }

    if (!this.isLanActive()) {
      return () => {};
    }

    const cleanUrl = this.getEffectiveServerUrl();
    const sseUrl = `${cleanUrl}/api/lan/events`;

    try {
      const es = new EventSource(sseUrl);
      this.eventSource = es;

      es.onopen = () => {
        this.isOnlineWithServer = true;
        window.dispatchEvent(new CustomEvent('ketoko_lan_status_changed', { detail: { connected: true } }));
        // Otomatis dorong transaksi lokal tertunda & tarik daftar kasir + jam shift terbaru dari PC Server LAN!
        this.pushPendingLocalTransactionsToLan().catch(() => {});
        this.syncUsersAndShiftFromLan().catch(() => {});
      };

      es.onerror = () => {
        this.isOnlineWithServer = false;
        window.dispatchEvent(new CustomEvent('ketoko_lan_status_changed', { detail: { connected: false } }));
      };

      es.addEventListener('clients_changed', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && typeof data.connected_clients === 'number') {
            this.isOnlineWithServer = true;
            window.dispatchEvent(
              new CustomEvent('ketoko_lan_status_changed', {
                detail: { connected: true, connectedClients: data.connected_clients }
              })
            );
          }
        } catch {}
      });

      es.addEventListener('batch_sync_completed', () => {
        if (onTransactionCreated) {
          onTransactionCreated(null);
        }
      });

      es.addEventListener('transaction_created', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && data.updated_stocks) {
            onStockUpdate(data.updated_stocks);
          }
          if (onTransactionCreated) {
            onTransactionCreated(data);
          }
        } catch {}
      });

      es.addEventListener('transaction_deleted', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && data.updated_stocks) {
            onStockUpdate(data.updated_stocks);
          }
          if (onTransactionDeleted && data?.transaction_id) {
            onTransactionDeleted(data.transaction_id);
          }
        } catch {}
      });

      es.addEventListener('transaction_updated', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && data.updated_stocks) {
            onStockUpdate(data.updated_stocks);
          }
          if (data?.transaction) {
            db.transactions.put(data.transaction).catch(() => {});
            window.dispatchEvent(new CustomEvent('ketoko_transaction_updated', { detail: data.transaction }));
          }
        } catch {}
      });

      es.addEventListener('stock_updated', (e: MessageEvent) => {
        try {
          const stocks = JSON.parse(e.data);
          if (Array.isArray(stocks)) {
            onStockUpdate(stocks);
          }
        } catch {}
      });

      es.addEventListener('product_updated', (e: MessageEvent) => {
        try {
          const prod = JSON.parse(e.data);
          if (prod && onProductUpdate) {
            onProductUpdate(prod);
          }
        } catch {}
      });

      es.addEventListener('product_deleted', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          const id = data?.product_id || data?.id;
          if (id) {
            db.products.delete(id).catch(() => {});
            window.dispatchEvent(new CustomEvent('ketoko_product_deleted', { detail: { id } }));
          }
        } catch {}
      });

      es.addEventListener('purchase_created', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && data.updated_stocks) {
            onStockUpdate(data.updated_stocks);
          }
        } catch {}
      });

      es.addEventListener('customer_updated', (e: MessageEvent) => {
        try {
          const cust = JSON.parse(e.data);
          if (cust && cust.id) {
            db.customers.put(cust).catch(() => {});
            window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: cust }));
            if (onCustomerUpdate) onCustomerUpdate(cust);
          }
        } catch {}
      });

      es.addEventListener('customer_deleted', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data && data.id) {
            db.customers.delete(data.id).catch(() => {});
            window.dispatchEvent(new CustomEvent('ketoko_customer_deleted', { detail: { id: data.id } }));
            if (onCustomerDelete) onCustomerDelete(data.id);
          }
        } catch {}
      });

      es.addEventListener('member_deposit_updated', async (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data?.customer) {
            await db.customers.put(data.customer).catch(() => {});
            window.dispatchEvent(new CustomEvent('ketoko_customer_updated', { detail: data.customer }));
          }
          if (data?.mutation) {
            await db.memberDeposits.put(data.mutation).catch(() => {});
          }
          window.dispatchEvent(new CustomEvent('ketoko_member_deposit_updated', { detail: data }));
        } catch {}
      });

      es.addEventListener('users_updated', () => {
        this.syncUsersFromLan().catch(() => {});
      });

      es.addEventListener('shift_config_updated', (e: MessageEvent) => {
        try {
          const data = JSON.parse(e.data);
          if (data?.store_id && data?.config) {
            localStorage.setItem(`ketoko_shift_config_${data.store_id}`, JSON.stringify(data.config));
            window.dispatchEvent(new CustomEvent('ketoko_shift_config_changed', { detail: { storeId: data.store_id, config: data.config } }));
          }
        } catch {}
      });

      return () => {
        es.close();
        if (this.eventSource === es) {
          this.eventSource = null;
        }
      };
    } catch {
      return () => {};
    }
  }

  /**
   * Kirim / Update Customer ke Central LAN Server
   */
  public async submitCustomer(cust: Customer): Promise<{ success: boolean; data?: any }> {
    if (!this.isLanActive()) return { success: false };
    try {
      const cleanUrl = this.getEffectiveServerUrl();
      const res = await fetch(`${cleanUrl}/api/lan/customers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cust)
      });
      if (res.ok) {
        const data = await res.json();
        return { success: true, data: data.data };
      }
    } catch {}
    return { success: false };
  }

  /**
   * Hapus Customer di Central LAN Server
   */
  public async deleteCustomerFromLan(id: string): Promise<boolean> {
    if (!this.isLanActive()) return false;
    try {
      const cleanUrl = this.getEffectiveServerUrl();
      const res = await fetch(`${cleanUrl}/api/lan/customers/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id })
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Ambil daftar Customer dari Central LAN Server dan simpan ke IndexedDB lokal (terisolasi per toko/cluster)
   */
  public async fetchCustomersFromLan(storeId?: string): Promise<Customer[]> {
    if (!this.isLanActive()) return [];
    try {
      const cleanUrl = this.getEffectiveServerUrl();
      const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || 'store-01' : 'store-01');
      const res = await fetch(`${cleanUrl}/api/lan/customers?store_id=${encodeURIComponent(activeStore)}`, {
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (res.ok) {
        const json = await res.json();
        if (json.data && Array.isArray(json.data)) {
          await db.customers.bulkPut(json.data);
          window.dispatchEvent(new CustomEvent('ketoko_customers_synced', { detail: { count: json.data.length } }));
          return json.data;
        }
      }
    } catch {}
    return [];
  }

  /**
   * Kirim Transaksi Top Up Saldo Member ke Server Terpusat
   */
  public async submitMemberTopup(payload: {
    customer_id: string;
    amount: number;
    payment_method?: string;
    store_id?: string;
    store_name?: string;
    cashier_id?: string;
    cashier_name?: string;
    notes?: string;
  }): Promise<{ success: boolean; data?: any; error?: string }> {
    if (!this.isLanActive()) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    try {
      const candidates = [
        this.config.serverUrl,
        typeof window !== 'undefined' ? window.location.origin : '',
        'http://127.0.0.1:5858',
        'http://localhost:5858'
      ].filter(u => u && !u.startsWith('file:') && u !== 'null');
      const uniqueCandidates = Array.from(new Set(candidates.map(u => u.replace(/\/+$/, ''))));

      for (const base of uniqueCandidates) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000);
          const res = await fetch(`${base}/api/lan/members/topup`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-cache'
            },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (res.ok) {
            const json = await res.json();
            return { success: true, data: json.data };
          } else {
            const errJson = await res.json().catch(() => ({}));
            return { success: false, error: errJson.error || 'Server menolak transaksi top up' };
          }
        } catch {}
      }
    } catch (e: any) {
      return { success: false, error: e.message };
    }
    return { success: false, error: 'Tidak dapat terhubung ke server terpusat' };
  }

  /**
   * Reset Saldo Kuota Karyawan Bulanan ke Plafon (Rp 2.000.000)
   */
  public async resetEmployeeAllowance(customerId?: string, amount?: number): Promise<{ success: boolean; data?: any; error?: string }> {
    if (!this.isLanActive()) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    try {
      const candidates = [
        this.config.serverUrl,
        typeof window !== 'undefined' ? window.location.origin : '',
        'http://127.0.0.1:5858',
        'http://localhost:5858'
      ].filter(u => u && !u.startsWith('file:') && u !== 'null');
      const uniqueCandidates = Array.from(new Set(candidates.map(u => u.replace(/\/+$/, ''))));

      for (const base of uniqueCandidates) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000);
          const res = await fetch(`${base}/api/lan/employees/reset-allowance`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-cache'
            },
            body: JSON.stringify({ customer_id: customerId, amount }),
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (res.ok) {
            const json = await res.json();
            return { success: true, data: json.data };
          }
        } catch {}
      }
    } catch (e: any) {
      return { success: false, error: e.message };
    }
    return { success: false, error: 'Tidak dapat terhubung ke server terpusat' };
  }

  /**
   * Edit / Sesuaikan Saldo atau Plafon Karyawan
   */
  public async adjustEmployeeAllowance(customerId: string, data: { deposit_balance?: number; monthly_allowance?: number; notes?: string }): Promise<{ success: boolean; data?: any; error?: string }> {
    if (!this.isLanActive()) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    try {
      const candidates = [
        this.config.serverUrl,
        typeof window !== 'undefined' ? window.location.origin : '',
        'http://127.0.0.1:5858',
        'http://localhost:5858'
      ].filter(u => u && !u.startsWith('file:') && u !== 'null');
      const uniqueCandidates = Array.from(new Set(candidates.map(u => u.replace(/\/+$/, ''))));

      for (const base of uniqueCandidates) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 4000);
          const res = await fetch(`${base}/api/lan/employees/adjust-allowance`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Cache-Control': 'no-cache'
            },
            body: JSON.stringify({ customer_id: customerId, ...data }),
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (res.ok) {
            const json = await res.json();
            return { success: true, data: json.data };
          }
        } catch {}
      }
    } catch (e: any) {
      return { success: false, error: e.message };
    }
    return { success: false, error: 'Tidak dapat terhubung ke server terpusat' };
  }

  /**
   * Ambil Riwayat Mutasi Saldo Member dari Server
   */
  public async fetchMemberDeposits(customerId?: string): Promise<any[]> {
    if (!this.isLanActive()) return [];
    try {
      const candidates = [
        this.config.serverUrl,
        typeof window !== 'undefined' ? window.location.origin : '',
        'http://127.0.0.1:5858',
        'http://localhost:5858'
      ].filter(u => u && !u.startsWith('file:') && u !== 'null');
      const uniqueCandidates = Array.from(new Set(candidates.map(u => u.replace(/\/+$/, ''))));
      const query = customerId ? `?customer_id=${encodeURIComponent(customerId)}` : '';

      for (const base of uniqueCandidates) {
        try {
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 3500);
          const res = await fetch(`${base}/api/lan/members/deposits${query}`, {
            headers: { 'Cache-Control': 'no-cache' },
            signal: controller.signal
          });
          clearTimeout(timeoutId);
          if (res.ok) {
            const json = await res.json();
            if (json.data && Array.isArray(json.data)) {
              return json.data;
            }
          }
        } catch {}
      }
    } catch {}
    return [];
  }

  /**
   * Mengambil status Cloudflare Tunnel (Akses Online Publik)
   */
  public async getTunnelStatus(serverUrl: string = ''): Promise<{
    active: boolean;
    url: string | null;
    status: string;
    error: string | null;
  }> {
    try {
      const base = serverUrl.replace(/\/+$/, '') || (typeof window !== 'undefined' ? window.location.origin : '');
      const res = await fetch(`${base}/api/lan/tunnel`, {
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (!res.ok) return { active: false, url: null, status: 'stopped', error: `HTTP ${res.status}` };
      const data = await res.json();
      const t = data.tunnel || {};
      return {
        active: t.status === 'running' && Boolean(t.url),
        url: t.url || null,
        status: t.status || 'stopped',
        error: t.error || null
      };
    } catch (err: any) {
      return { active: false, url: null, status: 'stopped', error: err.message };
    }
  }

  /**
   * Menyalakan Cloudflare Tunnel untuk membuka akses online HP konsumen dari luar
   */
  public async startTunnel(serverUrl: string = ''): Promise<{ success: boolean; message?: string; tunnel?: any }> {
    try {
      const base = serverUrl.replace(/\/+$/, '') || (typeof window !== 'undefined' ? window.location.origin : '');
      const res = await fetch(`${base}/api/lan/tunnel/start`, { method: 'POST' });
      const data = await res.json();
      return { success: true, ...data };
    } catch (err: any) {
      return { success: false, message: err.message };
    }
  }

  /**
   * Mematikan Cloudflare Tunnel
   */
  public async stopTunnel(serverUrl: string = ''): Promise<{ success: boolean }> {
    try {
      const base = serverUrl.replace(/\/+$/, '') || (typeof window !== 'undefined' ? window.location.origin : '');
      await fetch(`${base}/api/lan/tunnel/stop`, { method: 'POST' });
      return { success: true };
    } catch {
      return { success: false };
    }
  }

  /**
   * Mengambil riwayat transaksi dari Server LAN terpusat
   */
  public async fetchCentralTransactions(limit = 100, serverUrl?: string, storeId?: string): Promise<Transaction[]> {
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const activeStore = storeId || (typeof window !== 'undefined' ? (localStorage.getItem('ketoko_active_store_id') || 'store-01') : undefined);
      const url = activeStore 
        ? `${cleanUrl}/api/lan/transactions?limit=${limit}&store_id=${encodeURIComponent(activeStore)}`
        : `${cleanUrl}/api/lan/transactions?limit=${limit}`;
      const res = await fetch(url, {
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (!res.ok) return [];
      const json = await res.json();
      return json.data || [];
    } catch (err) {
      console.warn('[LanService] Gagal fetch transaksi dari server:', err);
      return [];
    }
  }

  /**
   * Mengambil data pembelian barang dari Server LAN terpusat
   */
  public async fetchCentralPurchases(serverUrl?: string): Promise<any[]> {
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const res = await fetch(`${cleanUrl}/api/lan/purchases`, {
        headers: { 'Cache-Control': 'no-cache' }
      });
      if (!res.ok) return [];
      const json = await res.json();
      return json.data || [];
    } catch {
      return [];
    }
  }

  /**
   * Kirim faktur pembelian baru ke Server LAN terpusat
   */
  public async submitPurchase(purchase: any, serverUrl?: string): Promise<{ success: boolean; updatedStocks?: any[]; error?: string }> {
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const res = await fetch(`${cleanUrl}/api/lan/purchases`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(purchase)
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      return { success: true, updatedStocks: data.updated_stocks || [] };
    } catch (err: any) {
      return { success: false, error: err.message };
    }
  }

  /**
   * Kirim perubahan produk / stok ke Server LAN terpusat
   * Otomatis memicu broadcast SSE 'product_updated' ke semua kasir yang terhubung
   */
  public async submitProduct(
    prod: Partial<Product> & { id: string },
    serverUrl?: string
  ): Promise<{ success: boolean; data?: any; error?: string }> {
    if (!this.isLanActive() && !serverUrl) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    const urlsToTry: string[] = [this.getEffectiveServerUrl(serverUrl)];
    if (typeof window !== 'undefined' && window.location.origin && !window.location.origin.startsWith('file:')) {
      urlsToTry.push(window.location.origin);
    }
    urlsToTry.push('http://127.0.0.1:5858', 'http://localhost:5858');

    const uniqueUrls = Array.from(new Set(urlsToTry.map(u => u.replace(/\/+$/, ''))));

    for (const base of uniqueUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const res = await fetch(`${base}/api/lan/products`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Terminal-Id': this.config.terminalId
          },
          body: JSON.stringify(prod),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          const json = await res.json();
          return { success: true, data: json.data };
        }
      } catch {}
    }

    return { success: false, error: 'Tidak dapat terhubung ke LAN Server' };
  }

  /**
   * Kirim perintah hapus transaksi ke Server LAN terpusat
   */
  public async deleteTransaction(
    trxId: string,
    items?: any[],
    serverUrl?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.isLanActive() && !serverUrl) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    const urlsToTry: string[] = [this.getEffectiveServerUrl(serverUrl)];
    if (typeof window !== 'undefined' && window.location.origin && !window.location.origin.startsWith('file:')) {
      urlsToTry.push(window.location.origin);
    }
    urlsToTry.push('http://127.0.0.1:5858', 'http://localhost:5858');

    const uniqueUrls = Array.from(new Set(urlsToTry.map(u => u.replace(/\/+$/, ''))));

    for (const base of uniqueUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const res = await fetch(`${base}/api/lan/transactions/delete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Terminal-Id': this.config.terminalId
          },
          body: JSON.stringify({ transaction_id: trxId, items }),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          return { success: true };
        }
      } catch {}
    }

    return { success: false, error: 'Tidak dapat terhubung ke LAN Server' };
  }

  /**
   * Kirim perintah update/edit transaksi ke Server LAN terpusat
   */
  public async updateTransaction(
    updatedTrx: any,
    originalTrx?: any,
    serverUrl?: string
  ): Promise<{ success: boolean; updatedStocks?: Array<{ id: string; stock: number }>; error?: string }> {
    if (!this.isLanActive() && !serverUrl) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    const urlsToTry: string[] = [this.getEffectiveServerUrl(serverUrl)];
    if (typeof window !== 'undefined' && window.location.origin && !window.location.origin.startsWith('file:')) {
      urlsToTry.push(window.location.origin);
    }
    urlsToTry.push('http://127.0.0.1:5858', 'http://localhost:5858');

    const uniqueUrls = Array.from(new Set(urlsToTry.map(u => u.replace(/\/+$/, ''))));
    const payload = JSON.stringify({
      transaction: updatedTrx,
      original_transaction: originalTrx
    });

    for (const base of uniqueUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const res = await fetch(`${base}/api/lan/transactions/update`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Terminal-Id': this.config.terminalId
          },
          body: payload,
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          const data = await res.json();
          return { success: true, updatedStocks: data.updated_stocks };
        }
      } catch {}
    }

    return { success: false, error: 'Tidak dapat terhubung ke LAN Server' };
  }

  /**
   * Kirim perintah hapus produk ke Server LAN terpusat
   */
  public async deleteProduct(
    productId: string,
    serverUrl?: string
  ): Promise<{ success: boolean; error?: string }> {
    if (!this.isLanActive() && !serverUrl) {
      return { success: false, error: 'LAN mode tidak aktif' };
    }
    const urlsToTry: string[] = [this.getEffectiveServerUrl(serverUrl)];
    if (typeof window !== 'undefined' && window.location.origin && !window.location.origin.startsWith('file:')) {
      urlsToTry.push(window.location.origin);
    }
    urlsToTry.push('http://127.0.0.1:5858', 'http://localhost:5858');

    const uniqueUrls = Array.from(new Set(urlsToTry.map(u => u.replace(/\/+$/, ''))));

    for (const base of uniqueUrls) {
      try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 3500);

        const res = await fetch(`${base}/api/lan/products/delete`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Terminal-Id': this.config.terminalId
          },
          body: JSON.stringify({ product_id: productId }),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          return { success: true };
        }
      } catch {}
    }

    return { success: false, error: 'Tidak dapat terhubung ke LAN Server' };
  }

  /**
   * Ambil daftar akun kasir & admin terpusat dari Server LAN (:5858)
   */
  public async fetchCentralUsers(storeId?: string, serverUrl?: string): Promise<User[]> {
    if (!this.isLanActive() && !serverUrl) return [];
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || '' : '');
    const query = activeStore ? `?store_id=${encodeURIComponent(activeStore)}` : '';
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${cleanUrl}/api/lan/users${query}`, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal
      });
      clearTimeout(tid);
      if (!res.ok) return [];
      const json = await res.json();
      return Array.isArray(json.data) ? json.data : [];
    } catch {
      return [];
    }
  }

  /**
   * Sinkronkan daftar akun kasir/admin dari Server LAN ke Dexie lokal (menghapus akun yang dihapus di PC lain)
   */
  public async syncUsersFromLan(storeId?: string): Promise<User[]> {
    if (!this.isLanActive()) return [];
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || '' : '');
    const serverUsers = await this.fetchCentralUsers(activeStore);
    if (serverUsers.length === 0) return [];
    try {
      const localAll = await db.users.toArray();
      const serverIds = new Set(serverUsers.map((u) => String(u.id)));
      const staleIds = localAll
        .filter((u) => u.role !== 'SUPERADMIN' && (!activeStore || !u.store_id || u.store_id === activeStore) && !serverIds.has(String(u.id)))
        .map((u) => u.id);
      if (staleIds.length > 0) {
        await db.users.bulkDelete(staleIds).catch(() => {});
      }
      await db.users.bulkPut(serverUsers);
      if (activeStore === 'store-evsamarket') {
        localStorage.setItem('ketoko_evsamarket_users_seeded_v1', '1');
      }
      window.dispatchEvent(new CustomEvent('ketoko_users_updated'));
    } catch {}
    return serverUsers;
  }

  /**
   * Kirim tambah / edit akun kasir ke Server LAN agar semua komputer kasir langsung ter-update
   */
  public async upsertCentralUser(user: User, serverUrl?: string): Promise<boolean> {
    if (!this.isLanActive() && !serverUrl) return false;
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${cleanUrl}/api/lan/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user),
        signal: controller.signal
      });
      clearTimeout(tid);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Hapus akun kasir di Server LAN agar ikut terhapus di seluruh komputer kasir
   */
  public async deleteCentralUser(userId: string, storeId?: string, serverUrl?: string): Promise<boolean> {
    if (!this.isLanActive() && !serverUrl) return false;
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${cleanUrl}/api/lan/users/delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: userId, store_id: storeId || '' }),
        signal: controller.signal
      });
      clearTimeout(tid);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Ambil jadwal Shift Pagi & Shift Sore terpusat dari Server LAN
   */
  public async fetchCentralShiftConfig(storeId?: string, serverUrl?: string): Promise<any | null> {
    if (!this.isLanActive() && !serverUrl) return null;
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || 'store-01' : 'store-01');
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3000);
      const res = await fetch(`${cleanUrl}/api/lan/shift-config?store_id=${encodeURIComponent(activeStore)}`, {
        headers: { 'Cache-Control': 'no-cache' },
        signal: controller.signal
      });
      clearTimeout(tid);
      if (!res.ok) return null;
      const json = await res.json();
      return json.data || null;
    } catch {
      return null;
    }
  }

  /**
   * Simpan jadwal Shift Pagi & Shift Sore ke Server LAN agar otomatis sinkron ke seluruh komputer
   */
  public async saveCentralShiftConfig(storeId: string, config: any, serverUrl?: string): Promise<boolean> {
    if (!this.isLanActive() && !serverUrl) return false;
    const cleanUrl = this.getEffectiveServerUrl(serverUrl);
    try {
      const controller = new AbortController();
      const tid = setTimeout(() => controller.abort(), 3500);
      const res = await fetch(`${cleanUrl}/api/lan/shift-config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ store_id: storeId, config }),
        signal: controller.signal
      });
      clearTimeout(tid);
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Sinkronkan sekaligus daftar kasir & jadwal shift dari Server LAN
   */
  public async syncUsersAndShiftFromLan(storeId?: string): Promise<void> {
    if (!this.isLanActive()) return;
    const activeStore = storeId || (typeof window !== 'undefined' ? localStorage.getItem('ketoko_active_store_id') || 'store-01' : 'store-01');
    await this.syncUsersFromLan(activeStore).catch(() => {});
    const cfg = await this.fetchCentralShiftConfig(activeStore).catch(() => null);
    if (cfg && typeof cfg === 'object') {
      try {
        localStorage.setItem(`ketoko_shift_config_${activeStore}`, JSON.stringify(cfg));
        window.dispatchEvent(new CustomEvent('ketoko_shift_config_changed', { detail: { storeId: activeStore, config: cfg } }));
      } catch {}
    }
  }

}

export const lanService = new LanService();

