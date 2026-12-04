const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const zlib = require('node:zlib');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

let serverInstance = null;
let sqliteDb = null;
let runAutoMonthlyAllowanceReset = () => {};
let sseClients = [];
let currentPort = 5858;
let currentDistPath = '';
let currentDataDir = '';

// ================= AUTOMATIC HOME LAB UPSTREAM SYNC (:3006) =================
const HOMELAB_API_URL = (process.env.KETOKO_HOMELAB_URL || 'http://100.76.165.88:3006').replace(/\/+$/, '');
const HOMELAB_API_KEY =
  process.env.KETOKO_HOMELAB_KEY ||
  'eyJhbGciOiAiSFMyNTYiLCAidHlwIjogIkpXVCJ9.eyJyb2xlIjogImFub24iLCAiaWF0IjogMTc5NjE4MTQ1MiwgImV4cCI6IDIxMTE1NDE0NTJ9.6jjdYjPjMHDdPDRjy0p4VY4AAMl27c4H79znV0NlKrQ';
// Hanya toko di cluster Home Lab utama (:3006); Koperasi PT. MSL (:3007/Cloud) tetap terisolasi penuh
const HOMELAB_ALLOWED_STORES = new Set(['store-evsagrosir', 'store-evsamarket', 'store-01', 'store-raffasya']);

const homeLabSyncState = {
  url: HOMELAB_API_URL,
  reachable: false,
  last_sync_at: null,
  last_check_at: null,
  synced_total: 0,
  last_error: null,
  in_flight: false
};
let homeLabDebounceTimer = null;

// UUID v5 deterministik identik dengan src/services/syncService.ts agar item transaksi tidak pernah ganda
function deterministicUuid(seed) {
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
  const hex = (n) => (n >>> 0).toString(16).padStart(8, '0');
  const b = hex(h1) + hex(h2) + hex(h3) + hex(h4);
  return `${b.slice(0, 8)}-${b.slice(8, 12)}-5${b.slice(13, 16)}-${'89ab'[(h2 >>> 0) % 4]}${b.slice(17, 20)}-${b.slice(20, 32)}`;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4000) {
  const controller = new AbortController();
  const tid = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(tid);
  }
}

function scheduleHomeLabSync(delayMs = 3000) {
  if (homeLabDebounceTimer) clearTimeout(homeLabDebounceTimer);
  homeLabDebounceTimer = setTimeout(() => {
    homeLabDebounceTimer = null;
    syncPendingTransactionsToHomeLab().catch(() => {});
  }, delayMs);
}

async function syncPendingTransactionsToHomeLab() {
  if (!sqliteDb || homeLabSyncState.in_flight || typeof fetch !== 'function') {
    return { skipped: true };
  }
  homeLabSyncState.in_flight = true;
  const nowIso = new Date().toISOString();
  try {
    const authHeaders = {
      apikey: HOMELAB_API_KEY,
      Authorization: `Bearer ${HOMELAB_API_KEY}`
    };

    // 1. Cek cepat apakah Home Lab (:3006) sedang hidup (timeout 2.5 detik, 0 dampak ke kasir)
    const probeRes = await fetchWithTimeout(
      `${HOMELAB_API_URL}/rest/v1/transactions?select=id&limit=1`,
      { method: 'GET', headers: authHeaders },
      2500
    );
    homeLabSyncState.last_check_at = nowIso;
    if (!probeRes.ok) {
      homeLabSyncState.reachable = false;
      homeLabSyncState.last_error = `HTTP ${probeRes.status}`;
      return { reachable: false, pushed: 0, error: homeLabSyncState.last_error };
    }
    homeLabSyncState.reachable = true;
    homeLabSyncState.last_error = null;

    // 2. Ambil transaksi SQLite yang belum naik ke Home Lab (maks 50 per siklus)
    const pendingRows = sqliteDb
      .prepare(`
        SELECT * FROM transactions
        WHERE COALESCE(cloud_synced, 0) = 0
          AND id NOT LIKE 'trx-evsa-%'
          AND id NOT LIKE 'trx-evsam-%'
          AND id NOT LIKE 'trx-raffasya-%'
        ORDER BY created_at ASC
        LIMIT 50
      `)
      .all()
      .filter((r) => HOMELAB_ALLOWED_STORES.has(r.store_id || 'store-01'));

    // 2b. Sinkronkan juga produk baru / hasil edit di SQLite LAN ke Home Lab (:3006)
    let pendingProducts = [];
    try {
      pendingProducts = sqliteDb
        .prepare(`
          SELECT * FROM products
          WHERE COALESCE(cloud_synced, 1) = 0
          ORDER BY updated_at ASC
          LIMIT 50
        `)
        .all()
        .filter((p) => {
          const sid = p.store_id || (String(process.env.KETOKO_SEED_STORE || '').toLowerCase() === 'evsamarket' ? 'store-evsamarket' : 'store-evsagrosir');
          return HOMELAB_ALLOWED_STORES.has(sid);
        });
    } catch {}

    let pushedProducts = 0;
    if (pendingProducts.length > 0) {
      const markProdSyncedStmt = sqliteDb.prepare('UPDATE products SET cloud_synced = 1 WHERE id = ?');
      const fallbackStore = String(process.env.KETOKO_SEED_STORE || '').toLowerCase() === 'evsamarket' ? 'store-evsamarket' : 'store-evsagrosir';
      for (const p of pendingProducts) {
        try {
          const sid = p.store_id || fallbackStore;
          const prodPayload = {
            id: String(p.id),
            store_id: sid,
            barcode: String(p.barcode || p.id || ''),
            name: String(p.name || 'Produk'),
            category: String(p.category || 'Umum'),
            buy_price: Number(p.buy_price) || 0,
            retail_price: Number(p.retail_price) || 0,
            wholesale_price: Number(p.wholesale_price) || Number(p.retail_price) || 0,
            min_wholesale_qty: Number(p.min_wholesale_qty) || 1,
            stock: Number(p.stock) || 0,
            unit: String(p.unit || 'Pcs'),
            rack_location: String(p.rack_location || ''),
            min_stock_alert: Number(p.min_stock_alert) || 5,
            image_url: String(p.image_url || ''),
            created_at: p.updated_at || nowIso,
            updated_at: p.updated_at || nowIso
          };
          const pRes = await fetchWithTimeout(
            `${HOMELAB_API_URL}/rest/v1/products`,
            {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal'
              },
              body: JSON.stringify(prodPayload)
            },
            5000
          );
          if (pRes.ok) {
            markProdSyncedStmt.run(p.id);
            pushedProducts++;
          } else {
            const errTxt = await pRes.text().catch(() => '');
            homeLabSyncState.last_error = `Upsert produk gagal (${pRes.status}): ${errTxt.slice(0, 120)}`;
          }
        } catch (pErr) {
          homeLabSyncState.last_error = pErr.message;
          break;
        }
      }
      if (pushedProducts > 0) {
        homeLabSyncState.last_sync_at = new Date().toISOString();
        console.log(`[HomeLab Auto-Sync] Berhasil kirim ${pushedProducts} produk baru/edit ke Home Lab (${HOMELAB_API_URL})`);
      }
    }

    if (pendingRows.length === 0) {
      return { reachable: true, pushed: 0, pushed_products: pushedProducts };
    }

    const markSyncedStmt = sqliteDb.prepare('UPDATE transactions SET cloud_synced = 1 WHERE id = ?');
    const getProdStockStmt = sqliteDb.prepare('SELECT id, stock FROM products WHERE id = ?');
    let pushed = 0;
    let consecutiveErrors = 0;

    for (const row of pendingRows) {
      if (consecutiveErrors >= 2) break;
      try {
        const storeId = row.store_id || 'store-01';
        let items = [];
        try {
          items = row.items_json ? JSON.parse(row.items_json) : [];
        } catch {}

        const trxPayload = {
          id: String(row.id),
          store_id: storeId,
          receipt_number: row.receipt_number || String(row.id),
          branch_id: 'BR-01',
          cashier_id: row.cashier_id || 'KASIR-01',
          cashier_name: row.cashier_name || 'Kasir Toko',
          customer_id: null,
          customer_name: row.customer_name || null,
          subtotal: Number(row.subtotal) || 0,
          discount_amount: Number(row.discount_amount) || 0,
          tax_amount: Number(row.tax_amount) || 0,
          grand_total: Number(row.grand_total) || 0,
          cash_given: Number(row.cash_given) || Number(row.grand_total) || 0,
          change_due: Number(row.change_returned) || 0,
          payment_method: row.payment_method || 'CASH',
          payment_status:
            row.payment_method === 'TEMPO'
              ? Number(row.cash_given) >= Number(row.grand_total)
                ? 'PAID'
                : 'PENDING'
              : 'PAID',
          notes: row.notes || (row.due_date ? `Jatuh Tempo: ${row.due_date}` : null),
          created_at: row.created_at || nowIso,
          synced_at: nowIso
        };

        const trxRes = await fetchWithTimeout(
          `${HOMELAB_API_URL}/rest/v1/transactions`,
          {
            method: 'POST',
            headers: {
              ...authHeaders,
              'Content-Type': 'application/json',
              Prefer: 'resolution=merge-duplicates,return=minimal'
            },
            body: JSON.stringify(trxPayload)
          },
          5000
        );

        if (!trxRes.ok) {
          const errTxt = await trxRes.text().catch(() => '');
          throw new Error(`Upsert transaksi gagal (${trxRes.status}): ${errTxt.slice(0, 120)}`);
        }

        if (Array.isArray(items) && items.length > 0) {
          const itemsPayload = items.map((it, idx) => {
            const prodId = String(it.product_id || it.id || 'UNKNOWN');
            return {
              id: deterministicUuid(`${row.id}:${prodId}:${idx}`),
              transaction_id: String(row.id),
              store_id: storeId,
              product_id: prodId,
              product_name: it.product_name || it.name || 'Produk',
              qty: Number(it.qty) || 1,
              unit: it.unit || 'Pcs',
              cost_price: Number(it.buy_price) || 0,
              unit_price: Number(it.price_applied ?? it.retail_price ?? 0) || 0,
              subtotal: Number(it.subtotal_item ?? it.subtotal ?? 0) || 0,
              created_at: row.created_at || nowIso
            };
          });

          await fetchWithTimeout(
            `${HOMELAB_API_URL}/rest/v1/transaction_items`,
            {
              method: 'POST',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/json',
                Prefer: 'resolution=merge-duplicates,return=minimal'
              },
              body: JSON.stringify(itemsPayload)
            },
            5000
          ).catch(() => {});

          // Best-effort sinkronkan stok produk terbaru di Home Lab agar laporan stok Owner ikut akurat
          for (const it of items) {
            const prodId = String(it.product_id || it.id || '').trim();
            if (!prodId) continue;
            const cur = getProdStockStmt.get(prodId);
            if (cur && cur.stock !== undefined) {
              await fetchWithTimeout(
                `${HOMELAB_API_URL}/rest/v1/products?id=eq.${encodeURIComponent(prodId)}&store_id=eq.${encodeURIComponent(storeId)}`,
                {
                  method: 'PATCH',
                  headers: {
                    ...authHeaders,
                    'Content-Type': 'application/json',
                    Prefer: 'return=minimal'
                  },
                  body: JSON.stringify({ stock: Number(cur.stock) || 0, updated_at: nowIso })
                },
                3000
              ).catch(() => {});
            }
          }
        }

        markSyncedStmt.run(row.id);
        pushed++;
        homeLabSyncState.synced_total++;
        consecutiveErrors = 0;
      } catch (err) {
        consecutiveErrors++;
        homeLabSyncState.last_error = err.message;
      }
    }

    if (pushed > 0) {
      homeLabSyncState.last_sync_at = new Date().toISOString();
      console.log(`[HomeLab Auto-Sync] Berhasil kirim ${pushed} transaksi ke Home Lab (${HOMELAB_API_URL})`);
    }
    return { reachable: true, pushed };
  } catch (err) {
    homeLabSyncState.reachable = false;
    homeLabSyncState.last_check_at = nowIso;
    homeLabSyncState.last_error = err.name === 'AbortError' ? 'Home Lab tidak merespons (offline)' : err.message;
    return { reachable: false, pushed: 0, error: homeLabSyncState.last_error };
  } finally {
    homeLabSyncState.in_flight = false;
  }
}

// ================= CLOUDFLARE TUNNEL (ONLINE ACCESS) =================
let tunnelProcess = null;
let tunnelUrl = null;
let tunnelError = null;
let tunnelStatus = 'stopped'; // 'stopped' | 'starting' | 'running' | 'error'

function startCloudflareTunnel(port = currentPort) {
  if (tunnelProcess) {
    return { status: tunnelStatus, url: tunnelUrl };
  }
  tunnelStatus = 'starting';
  tunnelError = null;
  tunnelUrl = null;

  try {
    tunnelProcess = spawn('npx', ['--yes', 'cloudflared', 'tunnel', '--url', `http://localhost:${port}`], {
      stdio: ['ignore', 'pipe', 'pipe']
    });

    const urlRegex = /https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/;

    const onData = (chunk) => {
      const text = chunk.toString();
      const match = text.match(urlRegex);
      if (match && !tunnelUrl) {
        tunnelUrl = match[0];
        tunnelStatus = 'running';
        console.log('\n=============================================================');
        console.log('  🌐 CLOUDFLARE TUNNEL AKTIF (ONLINE INTERNET PUBLIK)');
        console.log('  🔗 URL:', tunnelUrl);
        console.log('=============================================================\n');
        broadcastSseEvent('tunnel_updated', { status: tunnelStatus, url: tunnelUrl });
      }
    };

    tunnelProcess.stdout.on('data', onData);
    tunnelProcess.stderr.on('data', onData);

    tunnelProcess.on('close', (code) => {
      console.log('[Cloudflare Tunnel] Ditutup dengan kode:', code);
      tunnelProcess = null;
      tunnelStatus = 'stopped';
      tunnelUrl = null;
      broadcastSseEvent('tunnel_updated', { status: 'stopped', url: null });
    });

    tunnelProcess.on('error', (err) => {
      console.error('[Cloudflare Tunnel] Error:', err);
      tunnelError = err.message;
      tunnelStatus = 'error';
      tunnelProcess = null;
      tunnelUrl = null;
      broadcastSseEvent('tunnel_updated', { status: 'error', error: err.message });
    });

    return { status: 'starting' };
  } catch (err) {
    tunnelStatus = 'error';
    tunnelError = err.message;
    return { status: 'error', error: err.message };
  }
}

function stopCloudflareTunnel() {
  if (tunnelProcess) {
    try {
      tunnelProcess.kill('SIGTERM');
    } catch {}
    tunnelProcess = null;
  }
  tunnelStatus = 'stopped';
  tunnelUrl = null;
  broadcastSseEvent('tunnel_updated', { status: 'stopped', url: null });
  return { status: 'stopped' };
}

function getTunnelInfo() {
  return {
    status: tunnelStatus,
    url: tunnelUrl,
    error: tunnelError
  };
}

/**
 * Deteksi seluruh alamat IPv4 lokal non-internal (LAN / Wi-Fi)
 */
function getLanIpAddresses() {
  const ifaces = os.networkInterfaces();
  const ips = [];
  for (const dev in ifaces) {
    for (const details of ifaces[dev]) {
      if (details.family === 'IPv4' && !details.internal) {
        ips.push({
          iface: dev,
          address: details.address,
          url: `http://${details.address}:${currentPort}`
        });
      }
    }
  }
  return ips;
}

/**
 * Inisialisasi Database SQLite Terpusat di Server
 */
function initCentralDatabase(dataDir) {
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }

  const dbPath = path.join(dataDir, 'ketoko_central.sqlite');
  console.log('[LAN Server] Menggunakan Database Terpusat:', dbPath);

  sqliteDb = new DatabaseSync(dbPath);

  // Performance & Concurrency optimizations (WAL Mode for high concurrency & multi-cashier lock resilience)
  sqliteDb.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    PRAGMA cache_size = -64000;
    PRAGMA temp_store = MEMORY;
  `);

  // Tabel Master Produk & Live Stock
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      barcode TEXT,
      name TEXT NOT NULL,
      category TEXT DEFAULT 'Umum',
      buy_price REAL DEFAULT 0,
      retail_price REAL DEFAULT 0,
      wholesale_price REAL DEFAULT 0,
      min_wholesale_qty INTEGER DEFAULT 1,
      stock REAL DEFAULT 0,
      unit TEXT DEFAULT 'Pcs',
      rack_location TEXT DEFAULT '',
      min_stock_alert INTEGER DEFAULT 5,
      image_url TEXT,
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
    CREATE INDEX IF NOT EXISTS idx_products_name ON products(name);
  `);

  try {
    const prodCols = sqliteDb.prepare("PRAGMA table_info(products)").all().map(c => c.name);
    if (!prodCols.includes('store_id')) {
      sqliteDb.exec("ALTER TABLE products ADD COLUMN store_id TEXT DEFAULT '';");
    }
    if (!prodCols.includes('unit_conversions_json')) {
      sqliteDb.exec("ALTER TABLE products ADD COLUMN unit_conversions_json TEXT;");
    }
    if (!prodCols.includes('cloud_synced')) {
      sqliteDb.exec("ALTER TABLE products ADD COLUMN cloud_synced INTEGER DEFAULT 1;");
    }
  } catch {}

  // Tabel Transaksi Penjualan Terpusat
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS transactions (
      id TEXT PRIMARY KEY,
      receipt_number TEXT NOT NULL,
      cashier_id TEXT,
      cashier_name TEXT,
      terminal_id TEXT DEFAULT 'SERVER',
      customer_name TEXT,
      member_id TEXT,
      due_date TEXT,
      notes TEXT,
      store_id TEXT DEFAULT 'store-01',
      subtotal REAL DEFAULT 0,
      discount_amount REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      grand_total REAL DEFAULT 0,
      payment_method TEXT DEFAULT 'CASH',
      cash_given REAL DEFAULT 0,
      change_returned REAL DEFAULT 0,
      items_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      synced INTEGER DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_trx_created_at ON transactions(created_at);
    CREATE INDEX IF NOT EXISTS idx_trx_receipt ON transactions(receipt_number);
    CREATE INDEX IF NOT EXISTS idx_trx_store_id ON transactions(store_id);
    CREATE INDEX IF NOT EXISTS idx_trx_member_id ON transactions(member_id);
  `);

  // Safe migration for existing SQLite database
  try {
    const trxCols = sqliteDb.prepare("PRAGMA table_info(transactions)").all().map(c => c.name);
    if (!trxCols.includes('customer_name')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN customer_name TEXT;");
    }
    if (!trxCols.includes('member_id')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN member_id TEXT;");
    }
    if (!trxCols.includes('due_date')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN due_date TEXT;");
    }
    if (!trxCols.includes('notes')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN notes TEXT;");
    }
    if (!trxCols.includes('store_id')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN store_id TEXT DEFAULT 'store-01';");
    }
    if (!trxCols.includes('cloud_synced')) {
      sqliteDb.exec("ALTER TABLE transactions ADD COLUMN cloud_synced INTEGER DEFAULT 0;");
      sqliteDb.exec("UPDATE transactions SET cloud_synced = 1 WHERE id LIKE 'trx-evsa-%' OR id LIKE 'trx-evsam-%' OR id LIKE 'trx-raffasya-%';");
    }
  } catch (migErr) {
    console.warn('[LAN Server] Migration notice on transactions table:', migErr.message);
  }

  // Tabel Pembelian Barang (Restock / Faktur Supplier) Terpusat
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS purchases (
      id TEXT PRIMARY KEY,
      invoice_number TEXT NOT NULL,
      supplier_id TEXT,
      supplier_name TEXT NOT NULL,
      date TEXT NOT NULL,
      payment_type TEXT DEFAULT 'CASH',
      due_date TEXT,
      subtotal REAL DEFAULT 0,
      discount REAL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      status TEXT DEFAULT 'RECEIVED',
      cashier_name TEXT,
      notes TEXT,
      items_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_pur_created_at ON purchases(created_at);
  `);

  // Tabel Pelanggan Terpusat
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      code TEXT,
      name TEXT NOT NULL,
      phone TEXT,
      address TEXT,
      credit_limit REAL DEFAULT 0,
      current_debt REAL DEFAULT 0,
      deposit_balance REAL DEFAULT 0,
      store_id TEXT DEFAULT 'store-01',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customers_code ON customers(code);
    CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);

    CREATE TABLE IF NOT EXISTS member_deposits (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL,
      customer_name TEXT,
      customer_code TEXT,
      type TEXT NOT NULL,
      amount REAL NOT NULL,
      balance_before REAL NOT NULL,
      balance_after REAL NOT NULL,
      payment_method TEXT DEFAULT 'CASH',
      store_id TEXT NOT NULL,
      store_name TEXT,
      cashier_id TEXT,
      cashier_name TEXT,
      receipt_number TEXT,
      notes TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_member_dep_cust ON member_deposits(customer_id);
    CREATE INDEX IF NOT EXISTS idx_member_dep_created ON member_deposits(created_at);
  `);

  try {
    const custCols = sqliteDb.prepare("PRAGMA table_info(customers)").all().map(c => c.name);
    if (!custCols.includes('store_id')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN store_id TEXT DEFAULT 'store-01';");
    }
    if (!custCols.includes('store_name')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN store_name TEXT DEFAULT 'Cabang Utama';");
    }
    if (!custCols.includes('access_scope')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN access_scope TEXT DEFAULT 'ALL_STORES';");
    }
    if (!custCols.includes('deposit_balance')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN deposit_balance REAL DEFAULT 0;");
    }
    if (!custCols.includes('notes')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN notes TEXT DEFAULT '';");
    }
    if (!custCols.includes('type')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN type TEXT DEFAULT 'MEMBER';");
    }
    if (!custCols.includes('monthly_allowance')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN monthly_allowance REAL DEFAULT 2000000;");
    }
    if (!custCols.includes('last_allowance_reset')) {
      sqliteDb.exec("ALTER TABLE customers ADD COLUMN last_allowance_reset TEXT DEFAULT '';");
    }
  } catch {}

  // Fungsi Auto-Reset Saldo Karyawan Bulanan (Maks Rp 2.000.000 setiap Tanggal 1 awal bulan)
  runAutoMonthlyAllowanceReset = function () {
    try {
      const currentMonth = new Date().toISOString().slice(0, 7);
      const unresetEmps = sqliteDb.prepare(`
        SELECT * FROM customers 
        WHERE type = 'KARYAWAN' AND (last_allowance_reset IS NULL OR last_allowance_reset != ?)
      `).all(currentMonth);

      if (unresetEmps.length > 0) {
        console.log(`[LAN Server] Tanggal 1 Bulan Baru (${currentMonth}): Mereset kuota ${unresetEmps.length} karyawan ke maks Rp 2.000.000...`);
        const now = new Date().toISOString();
        sqliteDb.exec('BEGIN TRANSACTION;');
        const updateStmt = sqliteDb.prepare(`
          UPDATE customers SET deposit_balance = ?, monthly_allowance = ?, current_debt = 0, last_allowance_reset = ?, updated_at = ? WHERE id = ?
        `);
        const mutStmt = sqliteDb.prepare(`
          INSERT INTO member_deposits (
            id, customer_id, customer_name, customer_code, type, amount,
            balance_before, balance_after, payment_method, store_id, store_name,
            cashier_id, cashier_name, receipt_number, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const emp of unresetEmps) {
          const allowance = Math.min(2000000, Math.max(0, Number(emp.monthly_allowance) || 2000000));
          updateStmt.run(allowance, allowance, currentMonth, now, emp.id);
          mutStmt.run(
            `dep-auto-${emp.id}-${Date.now()}`,
            emp.id,
            emp.name,
            emp.code,
            'MONTHLY_RESET',
            allowance,
            Number(emp.deposit_balance) || 0,
            allowance,
            'SYSTEM',
            emp.store_id || 'store-01',
            emp.store_name || 'Cabang Utama',
            'SYSTEM',
            'Auto Reset Tgl 1',
            `RESET-${currentMonth}`,
            `Auto Reset Kuota Saldo Karyawan Tanggal 1 (${currentMonth})`,
            now
          );
        }
        sqliteDb.exec('COMMIT;');
        console.log(`[LAN Server] Berhasil auto-reset kuota saldo ${unresetEmps.length} karyawan ke Rp 2.000.000.`);
      }
    } catch (err) {
      try { sqliteDb.exec('ROLLBACK;'); } catch {}
      console.warn('[LAN Server] Auto-reset notice:', err.message);
    }
  }

  runAutoMonthlyAllowanceReset();
  // Cek berkala setiap 15 menit agar tepat pukul 00:00 setiap Tanggal 1 otomatis kereset tanpa perlu restart server
  setInterval(runAutoMonthlyAllowanceReset, 15 * 60 * 1000);

  // Tabel Profil Toko & Pengaturan
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS store_profile (
      key TEXT PRIMARY KEY,
      value_json TEXT
    );
  `);

  // Tabel Akun Kasir & Admin Terpusat (Sinkron Real-time Antar-PC LAN!)
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      store_id TEXT DEFAULT '',
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      password TEXT,
      role TEXT DEFAULT 'CASHIER',
      branch_id TEXT DEFAULT 'BR-01',
      updated_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_users_store_id ON users(store_id);
  `);

  // Inisialisasi Profil Toko Default jika kosong (mendukung KETOKO_SEED_STORE=evsamarket | evsagrosir)
  const seedStoreEnv = String(process.env.KETOKO_SEED_STORE || '').trim().toLowerCase();
  const isEvsaMarketSeed = seedStoreEnv === 'evsamarket' || seedStoreEnv === 'store-evsamarket';

  // Seed akun kasir bawaan EVSA Market (Tari, Vika, Ridho, Feni + Admin) ke SQLite jika masih kosong
  try {
    const userCount = sqliteDb.prepare('SELECT COUNT(*) as count FROM users').get().count;
    if (userCount === 0 && isEvsaMarketSeed) {
      const nowUserIso = new Date().toISOString();
      const seedUsers = [
        { id: 'usr-evsam-admin', store_id: 'store-evsamarket', username: 'admin', name: 'Admin EVSA Market', role: 'ADMIN', branch_id: 'EVSA-02' },
        { id: 'usr-evsam-tari', store_id: 'store-evsamarket', username: 'tari', name: 'Tari', role: 'CASHIER', branch_id: 'EVSA-02' },
        { id: 'usr-evsam-vika', store_id: 'store-evsamarket', username: 'vika', name: 'Vika', role: 'CASHIER', branch_id: 'EVSA-02' },
        { id: 'usr-evsam-ridho', store_id: 'store-evsamarket', username: 'ridho', name: 'Ridho', role: 'CASHIER', branch_id: 'EVSA-02' },
        { id: 'usr-evsam-feni', store_id: 'store-evsamarket', username: 'feni', name: 'Feni', role: 'CASHIER', branch_id: 'EVSA-02' }
      ];
      const uStmt = sqliteDb.prepare(
        'INSERT OR REPLACE INTO users (id, store_id, username, name, password, role, branch_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      for (const u of seedUsers) {
        uStmt.run(u.id, u.store_id, u.username, u.name, null, u.role, u.branch_id, nowUserIso);
      }
      console.log('[LAN Server] Berhasil inisialisasi 5 akun bawaan TOKO EVSA MARKET (Admin, Tari, Vika, Ridho, Feni).');
    }
  } catch (uErr) {
    console.warn('[LAN Server] Notice inisialisasi users:', uErr.message);
  }
  const checkProfile = sqliteDb.prepare("SELECT value_json FROM store_profile WHERE key = 'profile'").get();
  if (!checkProfile) {
    const defaultProfile = isEvsaMarketSeed
      ? {
          name: 'TOKO EVSA MARKET',
          branch_name: 'Kota Bangun (EVSA-02)',
          tagline: 'Minimarket & Kebutuhan Harian Lengkap',
          address: 'Jln. K.H. Dewantara No.60 Rt.11, Kota Bangun Ulu, Kec. Kota Bangun',
          phone: '0821 5757 3131',
          footer_message: 'Terima kasih telah berbelanja di Toko Evsa Market!',
          logo_base64: '',
          npwp: ''
        }
      : {
          name: 'CV. Tumbuh Makmur Air Conindo',
          branch_name: 'Cabang Samarinda',
          tagline: 'Solusi Pendingin Ruangan & Elektronik Terpercaya',
          address: 'Jl. P Antasari No.106, Air Putih, Kec. Samarinda Ulu, Kota Samarinda, Kalimantan Timur 75243',
          phone: '0811 5121 215',
          footer_message: 'Terima kasih telah berbelanja di CV. Tumbuh Makmur Air Conindo!',
          logo_base64: '',
          npwp: '01.234.567.8-721.000'
        };
    sqliteDb.prepare("INSERT INTO store_profile (key, value_json) VALUES ('profile', ?)").run(JSON.stringify(defaultProfile));
  }

  // Jika produk masih kosong, muat seed data sesuai KETOKO_SEED_STORE (evsamarket / evsagrosir / default)
  const prodCount = sqliteDb.prepare('SELECT COUNT(*) as count FROM products').get().count;
  if (prodCount === 0) {
    try {
      const candidates = isEvsaMarketSeed
        ? [
            path.join(__dirname, '../dist/data/evsamarket_products.json'),
            path.join(process.cwd(), 'dist/data/evsamarket_products.json'),
            path.join(__dirname, '../public/data/evsamarket_products.json'),
            path.join(process.cwd(), 'public/data/evsamarket_products.json')
          ]
        : [
            path.join(__dirname, '../dist/data/evsagrosir_products.json'),
            path.join(process.cwd(), 'dist/data/evsagrosir_products.json'),
            path.join(__dirname, '../public/data/products.json'),
            path.join(__dirname, '../dist/data/products.json'),
            path.join(process.cwd(), 'public/data/products.json'),
            path.join(process.cwd(), 'dist/data/products.json')
          ];
      let seedFile = candidates.find(f => fs.existsSync(f));
      if (seedFile) {
        const raw = fs.readFileSync(seedFile, 'utf-8');
        const prods = JSON.parse(raw);
        if (Array.isArray(prods) && prods.length > 0) {
          console.log(`[LAN Server] Mengimpor ${prods.length} produk awal dari ${path.basename(seedFile)} ke SQLite terpusat...`);
          sqliteDb.exec('BEGIN TRANSACTION;');
          const insertStmt = sqliteDb.prepare(`
            INSERT OR REPLACE INTO products (
              id, store_id, barcode, name, category, buy_price, retail_price,
              wholesale_price, min_wholesale_qty, stock, unit, unit_conversions_json, rack_location, min_stock_alert, image_url, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `);
          const fallbackStoreId = isEvsaMarketSeed ? 'store-evsamarket' : 'store-evsagrosir';
          for (const p of prods) {
            insertStmt.run(
              p.id || `BRG-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              p.store_id || fallbackStoreId,
              p.barcode || '',
              p.name || 'Produk',
              p.category || 'Umum',
              Number(p.buy_price) || 0,
              Number(p.retail_price) || 0,
              Number(p.wholesale_price) || Number(p.retail_price) || 0,
              Number(p.min_wholesale_qty) || 1,
              Number(p.stock) || 0,
              p.unit || 'Pcs',
              Array.isArray(p.unit_conversions) && p.unit_conversions.length > 0 ? JSON.stringify(p.unit_conversions) : null,
              p.rack_location || '',
              Number(p.min_stock_alert) || 5,
              p.image_url || '',
              p.updated_at || new Date().toISOString()
            );
          }
          sqliteDb.exec('COMMIT;');
          console.log('[LAN Server] Berhasil mengimpor produk ke database terpusat!');
        }
      }
    } catch (err) {
      console.warn('[LAN Server] Peringatan saat inisialisasi produk awal:', err.message);
    }
  }
}

/**
 * Broadcast event ke seluruh koneksi kasir klien via Server-Sent Events (SSE)
 */
function broadcastSseEvent(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  sseClients = sseClients.filter((res) => {
    try {
      res.write(payload);
      return true;
    } catch {
      return false;
    }
  });
}

/**
 * Handle HTTP Requests
 */
function handleHttpRequest(req, res) {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = urlObj.pathname;

  // CORS Headers untuk akses dari browser klien LAN
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Terminal-Id');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // Helper untuk kirim JSON response (otomatis Gzip untuk payload > 1KB -> 8x lebih cepat di Wi-Fi/LAN!)
  const sendJson = (statusCode, data) => {
    const raw = Buffer.from(JSON.stringify(data), 'utf8');
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (raw.length > 1024 && acceptEnc.includes('gzip')) {
      zlib.gzip(raw, (err, gz) => {
        if (!err && gz) {
          res.writeHead(statusCode, {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Encoding': 'gzip',
            'Vary': 'Accept-Encoding',
            'Cache-Control': 'no-cache'
          });
          res.end(gz);
        } else {
          res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(raw);
        }
      });
      return;
    }
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(raw);
  };

  // Helper untuk membaca request body JSON
  const readJsonBody = (cb) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 10 * 1024 * 1024) { // Max 10MB
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Payload terlalu besar' }));
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const parsed = body ? JSON.parse(body) : {};
        cb(parsed);
      } catch (err) {
        sendJson(400, { error: 'Format JSON tidak valid: ' + err.message });
      }
    });
  };

  // ================= API ENDPOINTS =================

  // 1. Status Server & Informasi Jaringan
  if (pathname === '/api/lan/status' && req.method === 'GET') {
    const prodCount = sqliteDb.prepare('SELECT COUNT(*) as count FROM products').get().count;
    const trxCount = sqliteDb.prepare('SELECT COUNT(*) as count FROM transactions').get().count;
    let pendingHomeLab = 0;
    let pendingHomeLabProducts = 0;
    try {
      pendingHomeLab = sqliteDb
        .prepare("SELECT COUNT(*) as count FROM transactions WHERE COALESCE(cloud_synced, 0) = 0 AND id NOT LIKE 'trx-evsa-%' AND id NOT LIKE 'trx-evsam-%' AND id NOT LIKE 'trx-raffasya-%'")
        .get().count;
      pendingHomeLabProducts = sqliteDb
        .prepare("SELECT COUNT(*) as count FROM products WHERE COALESCE(cloud_synced, 1) = 0")
        .get().count;
    } catch {}
    const profileRow = sqliteDb.prepare("SELECT value_json FROM store_profile WHERE key = 'profile'").get();
    const profile = profileRow ? JSON.parse(profileRow.value_json) : null;

    return sendJson(200, {
      status: 'online',
      server_name: 'Ketoko POS Central LAN Server',
      version: '1.0.0',
      port: currentPort,
      ip_addresses: getLanIpAddresses(),
      connected_clients: sseClients.length,
      total_products: prodCount,
      total_transactions: trxCount,
      homelab_sync: {
        url: homeLabSyncState.url,
        reachable: homeLabSyncState.reachable,
        pending_transactions: pendingHomeLab,
        pending_products: pendingHomeLabProducts,
        synced_total: homeLabSyncState.synced_total,
        last_sync_at: homeLabSyncState.last_sync_at,
        last_check_at: homeLabSyncState.last_check_at,
        last_error: homeLabSyncState.last_error
      },
      store_profile: profile,
      timestamp: new Date().toISOString()
    });
  }

  // 1.0b Trigger Manual Sinkronisasi PC Server LAN -> Home Lab (:3006)
  if (pathname === '/api/lan/homelab-sync' && req.method === 'POST') {
    syncPendingTransactionsToHomeLab()
      .then((result) => sendJson(200, { status: 'ok', ...result, homelab_sync: homeLabSyncState }))
      .catch((err) => sendJson(500, { status: 'error', error: err.message }));
    return;
  }

  // 1.1 Health & Diagnostics Endpoint
  if (pathname === '/api/lan/health' && req.method === 'GET') {
    return sendJson(200, {
      status: 'healthy',
      uptime_seconds: Math.floor(process.uptime()),
      memory: process.memoryUsage(),
      active_connections: sseClients.length,
      node_version: process.version,
      timestamp: new Date().toISOString()
    });
  }

  // 1.2 Direct Windows RAW ESC/POS Print Endpoint (persis cara cetak iPos 5: tanpa grafis bitmap, anti-bergaris, tanpa pop-up, otomatis bisa sharing dari Client!)
  if (pathname === '/api/lan/print-raw' && req.method === 'POST') {
    return readJsonBody((payload) => {
      try {
        const b64 = payload && payload.base64 ? String(payload.base64) : '';
        if (!b64) {
          return sendJson(400, { status: 'error', error: 'Data RAW base64 kosong' });
        }
        const rawBuf = Buffer.from(b64, 'base64');
        const printerName = payload && payload.printerName ? String(payload.printerName).trim() : '';

        if (process.platform !== 'win32') {
          return sendJson(501, { status: 'error', error: 'RAW spooler bawaan saat ini khusus Windows Server' });
        }

        const psScript = path.join(__dirname, '../runtime/raw-print.ps1');
        if (!fs.existsSync(psScript)) {
          return sendJson(500, { status: 'error', error: 'Script runtime/raw-print.ps1 tidak ditemukan di server' });
        }

        const tmpFile = path.join(os.tmpdir(), `ketoko-raw-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.bin`);
        fs.writeFileSync(tmpFile, rawBuf);

        const psArgs = [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-File', psScript,
          '-FilePath', tmpFile
        ];
        if (printerName) {
          psArgs.push('-PrinterName', printerName);
        }

        const child = spawn('powershell.exe', psArgs, { windowsHide: true });
        let out = '';
        let errOut = '';
        child.stdout.on('data', (d) => { out += d.toString(); });
        child.stderr.on('data', (d) => { errOut += d.toString(); });
        child.on('close', (code) => {
          try { fs.unlinkSync(tmpFile); } catch {}
          if (code === 0) {
            const usedPrinter = out.trim().replace(/^OK:/, '') || printerName || 'Default Printer';
            console.log(`[LAN RAW Print] Berhasil cetak ${rawBuf.length} byte ke "${usedPrinter}"`);
            return sendJson(200, { status: 'success', printer: usedPrinter, bytes: rawBuf.length });
          }
          console.error('[LAN RAW Print] Gagal:', errOut || out);
          return sendJson(500, { status: 'error', error: (errOut || out || `Exit code ${code}`).trim() });
        });
        child.on('error', (err) => {
          try { fs.unlinkSync(tmpFile); } catch {}
          return sendJson(500, { status: 'error', error: err.message });
        });
      } catch (err) {
        return sendJson(500, { status: 'error', error: err.message });
      }
    });
  }

  // 2. Real-time Event Stream (Server-Sent Events)
  if (pathname === '/api/lan/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*'
    });
    res.write(`data: ${JSON.stringify({ type: 'connected', time: Date.now() })}\n\n`);

    sseClients.push(res);
    const remoteIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : 'unknown';
    console.log(`[LAN SSE] Terminal tersambung dari ${remoteIp} (Total aktif: ${sseClients.length})`);
    // Broadcast langsung jumlah terminal aktif ke PC Server & semua PC Client (<20ms!)
    broadcastSseEvent('clients_changed', { connected_clients: sseClients.length });
    // Keepalive heartbeat tiap 25 detik agar Windows/router tidak memutus koneksi SSE LAN
    const pingTimer = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(pingTimer);
      }
    }, 25000);
    req.on('close', () => {
      clearInterval(pingTimer);
      sseClients = sseClients.filter(c => c !== res);
      console.log(`[LAN SSE] Terminal terputus (${remoteIp}). Sisa aktif: ${sseClients.length}`);
      broadcastSseEvent('clients_changed', { connected_clients: sseClients.length });
    });
    return;
  }

  // 2.b Endpoint Super-Ringan Live Stock & Harga (hanya ~40KB gzipped, <5ms!)
  if (pathname === '/api/lan/stocks' && req.method === 'GET') {
    const storeId = urlObj.searchParams.get('store_id');
    const rows = storeId
      ? sqliteDb.prepare("SELECT id, stock, retail_price, wholesale_price FROM products WHERE store_id = ? OR store_id IS NULL OR store_id = ''").all(storeId)
      : sqliteDb.prepare('SELECT id, stock, retail_price, wholesale_price FROM products').all();
    return sendJson(200, {
      status: 'success',
      count: rows.length,
      data: rows
    });
  }

  // 3. Mengambil Semua Produk & Live Stock (mendukung filter store_id)
  if (pathname === '/api/lan/products' && req.method === 'GET') {
    const storeId = urlObj.searchParams.get('store_id');
    let products;
    if (storeId) {
      products = sqliteDb
        .prepare("SELECT * FROM products WHERE store_id = ? OR store_id IS NULL OR store_id = '' ORDER BY name ASC")
        .all(storeId);
    } else {
      products = sqliteDb.prepare('SELECT * FROM products ORDER BY name ASC').all();
    }
    const parsedProducts = products.map((p) => {
      if (p.unit_conversions_json) {
        try {
          return { ...p, unit_conversions: JSON.parse(p.unit_conversions_json) };
        } catch {}
      }
      return p;
    });
    return sendJson(200, {
      status: 'success',
      count: parsedProducts.length,
      data: parsedProducts
    });
  }

  // 4. Tambah / Update Produk Terpusat
  if (pathname === '/api/lan/products' && req.method === 'POST') {
    return readJsonBody((product) => {
      if (!product || (!product.id && !product.name)) {
        return sendJson(400, { error: 'Data produk tidak lengkap' });
      }

      const id = product.id || `BRG-${Date.now()}`;
      const existing = sqliteDb.prepare('SELECT * FROM products WHERE id = ?').get(id);

      const name = product.name || (existing ? existing.name : 'Produk');
      const barcode = product.barcode !== undefined ? product.barcode : (existing ? existing.barcode : '');
      const category = product.category || (existing ? existing.category : 'Umum');
      const buy_price = product.buy_price !== undefined ? Number(product.buy_price) : (existing ? existing.buy_price : 0);
      const retail_price = product.retail_price !== undefined ? Number(product.retail_price) : (existing ? existing.retail_price : 0);
      const wholesale_price = product.wholesale_price !== undefined ? Number(product.wholesale_price) : (existing ? existing.wholesale_price : retail_price);
      const min_wholesale_qty = product.min_wholesale_qty !== undefined ? Number(product.min_wholesale_qty) : (existing ? existing.min_wholesale_qty : 1);
      const stock = product.stock !== undefined ? Number(product.stock) : (existing ? existing.stock : 0);
      const unit = product.unit || (existing ? existing.unit : 'Pcs');
      const rack_location = product.rack_location !== undefined ? product.rack_location : (existing ? existing.rack_location : '');
      const min_stock_alert = product.min_stock_alert !== undefined ? Number(product.min_stock_alert) : (existing ? existing.min_stock_alert : 5);
      const image_url = product.image_url !== undefined ? product.image_url : (existing ? existing.image_url : '');
      const store_id = product.store_id !== undefined ? product.store_id : (existing ? existing.store_id : '');
      const unit_conversions_json =
        product.unit_conversions !== undefined
          ? (Array.isArray(product.unit_conversions) && product.unit_conversions.length > 0
              ? JSON.stringify(product.unit_conversions)
              : null)
          : (existing ? existing.unit_conversions_json || null : null);
      const updated_at = product.updated_at || new Date().toISOString();

      const stmt = sqliteDb.prepare(`
        INSERT OR REPLACE INTO products (
          id, barcode, name, category, buy_price, retail_price, 
          wholesale_price, min_wholesale_qty, stock, unit, rack_location, min_stock_alert, image_url, updated_at, store_id, unit_conversions_json, cloud_synced
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)
      `);

      stmt.run(
        id,
        barcode,
        name,
        category,
        buy_price,
        retail_price,
        wholesale_price,
        min_wholesale_qty,
        stock,
        unit,
        rack_location,
        min_stock_alert,
        image_url,
        updated_at,
        store_id,
        unit_conversions_json
      );

      const saved = sqliteDb.prepare('SELECT * FROM products WHERE id = ?').get(id);
      let parsedConvs;
      try { if (saved && saved.unit_conversions_json) parsedConvs = JSON.parse(saved.unit_conversions_json); } catch {}
      const broadcastProd = {
        ...saved,
        unit_conversions: parsedConvs,
        store_id: product.store_id || (saved && saved.store_id) || undefined
      };

      // Broadcast update ke semua kasir klien & PC Server via SSE
      broadcastSseEvent('product_updated', broadcastProd);
      // Dorong otomatis produk baru/edit ke Home Lab (:3006) di latar belakang
      scheduleHomeLabSync(2500);

      return sendJson(200, { status: 'success', data: broadcastProd });
    });
  }

  // 4b. Manajemen Akun Kasir & Admin Terpusat Antar-PC LAN
  if (pathname === '/api/lan/users' && req.method === 'GET') {
    const storeId = urlObj.searchParams.get('store_id');
    const rows = storeId
      ? sqliteDb.prepare("SELECT * FROM users WHERE store_id = ? OR store_id IS NULL OR store_id = '' ORDER BY role ASC, name ASC").all(storeId)
      : sqliteDb.prepare('SELECT * FROM users ORDER BY role ASC, name ASC').all();
    return sendJson(200, { status: 'success', count: rows.length, data: rows });
  }

  if (pathname === '/api/lan/users' && req.method === 'POST') {
    return readJsonBody((body) => {
      const list = Array.isArray(body?.users) ? body.users : (body && body.id ? [body] : []);
      if (list.length === 0) {
        return sendJson(400, { error: 'Data user tidak valid' });
      }
      const nowIso = new Date().toISOString();
      const stmt = sqliteDb.prepare(
        'INSERT OR REPLACE INTO users (id, store_id, username, name, password, role, branch_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      );
      let lastStoreId = '';
      for (const u of list) {
        if (!u || !u.id || !u.name) continue;
        const sid = String(u.store_id || body?.store_id || '');
        lastStoreId = sid;
        const uname = String(u.username || u.name.toLowerCase().replace(/\s+/g, '')).trim().toLowerCase();
        stmt.run(
          String(u.id),
          sid,
          uname,
          String(u.name).trim(),
          u.password ? String(u.password) : null,
          String(u.role || 'CASHIER'),
          String(u.branch_id || 'BR-01'),
          u.updated_at || nowIso
        );
      }
      broadcastSseEvent('users_updated', { store_id: lastStoreId, count: list.length });
      return sendJson(200, { status: 'success', count: list.length });
    });
  }

  if (pathname === '/api/lan/users/delete' && req.method === 'POST') {
    return readJsonBody((body) => {
      const id = body?.id ? String(body.id) : '';
      if (!id) return sendJson(400, { error: 'ID user wajib diisi' });
      sqliteDb.prepare('DELETE FROM users WHERE id = ?').run(id);
      broadcastSseEvent('users_updated', { store_id: body?.store_id || '', deleted_id: id });
      return sendJson(200, { status: 'success', deleted_id: id });
    });
  }

  // 4c. Jadwal Shift Pagi & Shift Sore Terpusat Antar-PC LAN
  if (pathname === '/api/lan/shift-config' && req.method === 'GET') {
    const storeId = urlObj.searchParams.get('store_id') || 'store-01';
    const row = sqliteDb.prepare('SELECT value_json FROM store_profile WHERE key = ?').get(`shift_config:${storeId}`);
    let config = null;
    try { if (row && row.value_json) config = JSON.parse(row.value_json); } catch {}
    return sendJson(200, { status: 'success', store_id: storeId, data: config });
  }

  if (pathname === '/api/lan/shift-config' && req.method === 'POST') {
    return readJsonBody((body) => {
      const storeId = String(body?.store_id || 'store-01');
      const config = body?.config;
      if (!config || typeof config !== 'object') {
        return sendJson(400, { error: 'Konfigurasi shift tidak valid' });
      }
      sqliteDb.prepare('INSERT OR REPLACE INTO store_profile (key, value_json) VALUES (?, ?)').run(
        `shift_config:${storeId}`,
        JSON.stringify(config)
      );
      broadcastSseEvent('shift_config_updated', { store_id: storeId, config });
      return sendJson(200, { status: 'success', store_id: storeId, data: config });
    });
  }

  // 5. Simpan Transaksi Penjualan dari Kasir Klien (Atomic Stock Deduction)
  if (pathname === '/api/lan/transactions' && req.method === 'POST') {
    return readJsonBody((trx) => {
      if (!trx || !trx.items || !Array.isArray(trx.items) || trx.items.length === 0) {
        return sendJson(400, { error: 'Data transaksi atau item belanja tidak valid' });
      }

      const trxId = trx.id || `TRX-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const terminalId = req.headers['x-terminal-id'] || trx.terminal_id || 'KASIR-LAN';
      const createdAt = trx.created_at || new Date().toISOString();

      try {
        sqliteDb.exec('BEGIN TRANSACTION;');

        // 1. Simpan Transaksi Header (OR REPLACE agar retry tidak pernah gagal duplikat)
        const insertTrx = sqliteDb.prepare(`
          INSERT OR REPLACE INTO transactions (
            id, receipt_number, cashier_id, cashier_name, terminal_id,
            customer_name, member_id, due_date, notes, store_id,
            subtotal, discount_amount, tax_amount, grand_total, payment_method,
            cash_given, change_returned, items_json, created_at, synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `);

        insertTrx.run(
          trxId,
          trx.receipt_number || `NOTA-${Date.now().toString().slice(-6)}`,
          trx.cashier_id || 'KASIR-01',
          trx.cashier_name || 'Kasir Toko',
          terminalId,
          trx.customer_name || null,
          trx.member_id || null,
          trx.due_date || null,
          trx.notes || null,
          trx.store_id || 'store-01',
          Number(trx.subtotal) || 0,
          Number(trx.discount_amount) || 0,
          Number(trx.tax_amount) || 0,
          Number(trx.grand_total) || 0,
          trx.payment_method || 'CASH',
          Number(trx.cash_given) || Number(trx.grand_total) || 0,
          Number(trx.change_returned) || 0,
          JSON.stringify(trx.items),
          createdAt
        );

        // 1.b Jika Pembayaran dengan Saldo Member, Potong Saldo Member secara Atomik
        let updatedCustomer = null;
        const targetCustId = trx.customer_id || trx.member_id || trx.customer_code;
        if (trx.payment_method === 'SALDO' && (targetCustId || trx.customer_name)) {
          let custRow = null;
          if (targetCustId) {
            custRow = sqliteDb.prepare('SELECT * FROM customers WHERE id = ? OR code = ?').get(targetCustId, targetCustId);
          }
          if (!custRow && trx.customer_name) {
            custRow = sqliteDb.prepare('SELECT * FROM customers WHERE LOWER(name) = LOWER(?)').get(trx.customer_name.trim());
          }
          if (custRow) {
            const grandTotal = Number(trx.grand_total) || 0;
            const oldBalance = Number(custRow.deposit_balance) || 0;
            const newBalance = Math.max(0, oldBalance - grandTotal);
            sqliteDb.prepare('UPDATE customers SET deposit_balance = ?, updated_at = ? WHERE id = ?')
              .run(newBalance, createdAt, custRow.id);

            const mutId = `dep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            sqliteDb.prepare(`
              INSERT INTO member_deposits (
                id, customer_id, customer_name, customer_code, type, amount,
                balance_before, balance_after, payment_method, store_id, store_name,
                cashier_id, cashier_name, receipt_number, notes, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              mutId,
              custRow.id,
              custRow.name,
              custRow.code,
              'PAYMENT',
              grandTotal,
              oldBalance,
              newBalance,
              'SALDO',
              trx.store_id || 'store-01',
              trx.store_id === 'store-02' ? 'Cabang Balikpapan' : 'Cabang Utama',
              trx.cashier_id || 'KASIR-01',
              trx.cashier_name || 'Kasir Toko',
              trx.receipt_number || trxId,
              `Pembayaran Belanja Nota ${trx.receipt_number || trxId}`,
              createdAt
            );
            updatedCustomer = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(custRow.id);
          }
        }

        // 2. Potong Stok Produk secara Atomik (dikonsolidasi per product_id)
        const updateStockStmt = sqliteDb.prepare(`
          UPDATE products 
          SET stock = MAX(0, stock - ?), updated_at = ?
          WHERE id = ?
        `);

        const getStockStmt = sqliteDb.prepare('SELECT id, stock FROM products WHERE id = ?');
        const updatedStocks = [];
        const qtyByProdId = new Map();
        for (const item of (trx.items || [])) {
          const prodId = item.product_id || item.id;
          if (prodId) {
            const factor = Math.max(1, Number(item.unit_factor) || 1);
            qtyByProdId.set(prodId, (qtyByProdId.get(prodId) || 0) + (Number(item.qty) || 1) * factor);
          }
        }

        for (const [prodId, qty] of qtyByProdId.entries()) {
          updateStockStmt.run(qty, createdAt, prodId);
          const current = getStockStmt.get(prodId);
          if (current) {
            updatedStocks.push({ id: prodId, stock: current.stock });
          }
        }

        sqliteDb.exec('COMMIT;');

        // 3. Broadcast Real-time Event ke seluruh kasir yang terhubung
        broadcastSseEvent('transaction_created', {
          transaction: {
            id: trxId,
            receipt_number: trx.receipt_number || `NOTA-${Date.now().toString().slice(-6)}`,
            cashier_id: trx.cashier_id || 'KASIR-01',
            cashier_name: trx.cashier_name || 'Kasir Toko',
            terminal_id: terminalId,
            customer_name: trx.customer_name || null,
            member_id: trx.member_id || null,
            due_date: trx.due_date || null,
            notes: trx.notes || null,
            store_id: trx.store_id || 'store-01',
            subtotal: Number(trx.subtotal) || 0,
            discount_amount: Number(trx.discount_amount) || 0,
            tax_amount: Number(trx.tax_amount) || 0,
            grand_total: Number(trx.grand_total) || 0,
            payment_method: trx.payment_method || 'CASH',
            cash_given: Number(trx.cash_given) || Number(trx.grand_total) || 0,
            change_returned: Number(trx.change_returned) || 0,
            items: trx.items,
            created_at: createdAt,
            synced: true
          },
          transaction_id: trxId,
          receipt_number: trx.receipt_number,
          terminal_id: terminalId,
          cashier_name: trx.cashier_name,
          customer_name: trx.customer_name || null,
          grand_total: trx.grand_total,
          updated_stocks: updatedStocks
        });

        if (updatedCustomer) {
          broadcastSseEvent('customer_updated', updatedCustomer);
          broadcastSseEvent('member_deposit_updated', {
            customer: updatedCustomer,
            customer_id: updatedCustomer.id,
            deposit_balance: updatedCustomer.deposit_balance
          });
        }

        console.log(`[LAN TRX] Nota ${trx.receipt_number || trxId} (Rp ${Number(trx.grand_total) || 0}) dari ${terminalId} -> Broadcast live ke ${sseClients.length} terminal`);
        scheduleHomeLabSync(2500);
        return sendJson(200, {
          status: 'success',
          message: 'Transaksi berhasil disimpan ke database terpusat',
          transaction_id: trxId,
          updated_stocks: updatedStocks
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        console.error('[LAN Server] Gagal memproses transaksi:', err);
        return sendJson(500, { error: 'Gagal memproses transaksi di server: ' + err.message });
      }
    });
  }

  // 6. Mengambil Riwayat Transaksi Terpusat
  if (pathname === '/api/lan/transactions' && req.method === 'GET') {
    const limit = parseInt(urlObj.searchParams.get('limit') || '50', 10);
    const storeId = urlObj.searchParams.get('store_id');
    let transactions;
    if (storeId) {
      if (storeId === 'store-01') {
        transactions = sqliteDb.prepare(`
          SELECT * FROM transactions 
          WHERE (store_id = ? OR store_id IS NULL OR store_id = '')
            AND (cashier_name NOT LIKE '%toko b%' AND cashier_name NOT LIKE '%koperasi b%')
          ORDER BY created_at DESC 
          LIMIT ?
        `).all(storeId, limit);
      } else {
        transactions = sqliteDb.prepare(`
          SELECT * FROM transactions 
          WHERE store_id = ?
          ORDER BY created_at DESC 
          LIMIT ?
        `).all(storeId, limit);
      }
    } else {
      transactions = sqliteDb.prepare(`
        SELECT * FROM transactions 
        ORDER BY created_at DESC 
        LIMIT ?
      `).all(limit);
    }

    // Parse items_json
    const parsed = transactions.map(t => ({
      ...t,
      items: t.items_json ? JSON.parse(t.items_json) : []
    }));

    return sendJson(200, {
      status: 'success',
      count: parsed.length,
      data: parsed
    });
  }

  // 6.b Hapus Transaksi Terpusat oleh Admin & Kembalikan Stok Produk
  if (pathname === '/api/lan/transactions/delete' && req.method === 'POST') {
    return readJsonBody((payload) => {
      const trxId = payload.transaction_id || payload.id;
      if (!trxId) {
        return sendJson(400, { error: 'ID Transaksi wajib diisi' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const trx = sqliteDb.prepare('SELECT * FROM transactions WHERE id = ?').get(trxId);
        const updatedStocks = [];

        if (trx && trx.items_json) {
          try {
            const items = JSON.parse(trx.items_json);
            const updateStockStmt = sqliteDb.prepare(`
              UPDATE products 
              SET stock = stock + ?, updated_at = ?
              WHERE id = ?
            `);
            const getStockStmt = sqliteDb.prepare('SELECT id, stock FROM products WHERE id = ?');
            const now = new Date().toISOString();

            for (const item of items) {
              const prodId = item.product_id || item.id;
              const qty = (Number(item.qty) || 0) * Math.max(1, Number(item.unit_factor) || 1);
              if (prodId && qty > 0) {
                updateStockStmt.run(qty, now, prodId);
                const current = getStockStmt.get(prodId);
                if (current) {
                  updatedStocks.push({ id: prodId, stock: current.stock });
                }
              }
            }
          } catch {}
        }

        // Kembalikan saldo member jika pembayaran menggunakan SALDO
        let updatedCustomer = null;
        if (trx && trx.payment_method === 'SALDO') {
          let custRow = null;
          if (trx.member_id) {
            custRow = sqliteDb.prepare('SELECT * FROM customers WHERE id = ? OR code = ?').get(trx.member_id, trx.member_id);
          }
          if (!custRow && trx.customer_name) {
            custRow = sqliteDb.prepare('SELECT * FROM customers WHERE LOWER(name) = LOWER(?)').get(trx.customer_name.trim());
          }
          if (custRow) {
            const refundAmount = Math.max(0, Number(trx.grand_total) || 0);
            const isEmp = custRow.type === 'KARYAWAN';
            const allowance = isEmp ? Math.min(2000000, Math.max(0, Number(custRow.monthly_allowance || custRow.credit_limit) || 2000000)) : 0;
            const currentMonth = new Date().toISOString().slice(0, 7);
            const trxMonth = String(trx.created_at || currentMonth).slice(0, 7);
            const oldBalance = Number(custRow.deposit_balance) || 0;
            const shouldRefundActiveQuota = !isEmp || trxMonth === currentMonth;
            const newBalance = shouldRefundActiveQuota
              ? (isEmp ? Math.min(allowance, Math.max(0, oldBalance + refundAmount)) : (oldBalance + refundAmount))
              : oldBalance;
            const newDebt = isEmp ? Math.max(0, allowance - newBalance) : (Number(custRow.current_debt) || 0);
            const nowTime = new Date().toISOString();

            sqliteDb.prepare('UPDATE customers SET deposit_balance = ?, current_debt = ?, updated_at = ? WHERE id = ?')
              .run(newBalance, newDebt, nowTime, custRow.id);

            const mutId = `dep-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            sqliteDb.prepare(`
              INSERT INTO member_deposits (
                id, customer_id, customer_name, customer_code, type, amount,
                balance_before, balance_after, payment_method, store_id, store_name,
                cashier_id, cashier_name, receipt_number, notes, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(
              mutId,
              custRow.id,
              custRow.name,
              custRow.code,
              'REFUND',
              refundAmount,
              oldBalance,
              newBalance,
              'SALDO',
              trx.store_id || 'store-01',
              'Cabang',
              trx.cashier_id || 'ADMIN',
              trx.cashier_name || 'Admin',
              trx.receipt_number || trxId,
              `Pengembalian Saldo Nota Batal/Hapus ${trx.receipt_number || trxId}`,
              nowTime
            );
            updatedCustomer = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(custRow.id);
          }
        }

        sqliteDb.prepare('DELETE FROM transactions WHERE id = ?').run(trxId);
        sqliteDb.exec('COMMIT;');

        // Broadcast Real-time Event ke seluruh kasir yang terhubung
        broadcastSseEvent('transaction_deleted', {
          transaction_id: trxId,
          updated_stocks: updatedStocks
        });
        if (updatedStocks.length > 0) {
          broadcastSseEvent('stock_updated', updatedStocks);
        }
        if (updatedCustomer) {
          broadcastSseEvent('customer_updated', updatedCustomer);
          broadcastSseEvent('member_deposit_updated', {
            customer: updatedCustomer,
            customer_id: updatedCustomer.id,
            deposit_balance: updatedCustomer.deposit_balance
          });
        }

        return sendJson(200, {
          status: 'success',
          message: 'Transaksi berhasil dihapus dari server pusat',
          transaction_id: trxId,
          updated_stocks: updatedStocks
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal menghapus transaksi di server: ' + err.message });
      }
    });
  }

  // 6.c Update/Edit Transaksi Terpusat & Sesuaikan Delta Stok Produk secara Atomik
  if (pathname === '/api/lan/transactions/update' && req.method === 'POST') {
    return readJsonBody((payload) => {
      const trx = payload.transaction || payload;
      const originalTrx = payload.original_transaction;
      const trxId = trx.id;
      if (!trxId) {
        return sendJson(400, { error: 'ID Transaksi wajib diisi' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const existingRow = sqliteDb.prepare('SELECT * FROM transactions WHERE id = ?').get(trxId);
        let oldItems = [];
        if (originalTrx && Array.isArray(originalTrx.items)) {
          oldItems = originalTrx.items;
        } else if (existingRow && existingRow.items_json) {
          try {
            oldItems = JSON.parse(existingRow.items_json);
          } catch {}
        }

        const newItems = Array.isArray(trx.items) ? trx.items : [];
        const now = new Date().toISOString();
        const updatedStocks = [];

        // Kumpulkan semua product_id yang terlibat
        const productIds = new Set();
        for (const it of oldItems) {
          const pid = it.product_id || it.id;
          if (pid) productIds.add(String(pid));
        }
        for (const it of newItems) {
          const pid = it.product_id || it.id;
          if (pid) productIds.add(String(pid));
        }

        const updateStockStmt = sqliteDb.prepare(`
          UPDATE products 
          SET stock = MAX(0, stock + ?), updated_at = ?
          WHERE id = ?
        `);
        const getStockStmt = sqliteDb.prepare('SELECT id, stock FROM products WHERE id = ?');

        for (const pId of productIds) {
          const oldQty = oldItems
            .filter(it => String(it.product_id || it.id) === pId)
            .reduce((sum, it) => sum + (Number(it.qty) || 0), 0);

          const newQty = newItems
            .filter(it => String(it.product_id || it.id) === pId)
            .reduce((sum, it) => sum + (Number(it.qty) || 0), 0);

          const delta = oldQty - newQty; // delta > 0: barang dikurangi di nota -> kembalikan ke stok; delta < 0: barang ditambah di nota -> potong stok
          if (delta !== 0) {
            updateStockStmt.run(delta, now, pId);
            const current = getStockStmt.get(pId);
            if (current) {
              updatedStocks.push({ id: pId, stock: current.stock });
            }
          }
        }

        // Sesuaikan selisih saldo member/karyawan jika transaksi menggunakan SALDO dan nominal/metode berubah
        let updatedSaldoCustomer = null;
        if (existingRow) {
          const oldSaldo = existingRow.payment_method === 'SALDO' ? (Number(existingRow.grand_total) || 0) : 0;
          const newSaldo = (trx.payment_method || 'CASH') === 'SALDO' ? (Number(trx.grand_total) || 0) : 0;
          const saldoDelta = oldSaldo - newSaldo; // positif = kembalikan saldo, negatif = potong tambahan saldo
          if (saldoDelta !== 0) {
            const targetMember = trx.member_id || existingRow.member_id;
            const targetName = trx.customer_name || existingRow.customer_name;
            let custRow = null;
            if (targetMember) {
              custRow = sqliteDb.prepare('SELECT * FROM customers WHERE id = ? OR code = ?').get(targetMember, targetMember);
            }
            if (!custRow && targetName) {
              custRow = sqliteDb.prepare('SELECT * FROM customers WHERE LOWER(name) = LOWER(?)').get(String(targetName).trim());
            }
            if (custRow) {
              const isEmp = custRow.type === 'KARYAWAN';
              const allowance = isEmp ? Math.min(2000000, Math.max(0, Number(custRow.monthly_allowance || custRow.credit_limit) || 2000000)) : 0;
              const oldBal = Number(custRow.deposit_balance) || 0;
              const newBal = isEmp
                ? Math.min(allowance, Math.max(0, oldBal + saldoDelta))
                : Math.max(0, oldBal + saldoDelta);
              const newDebt = isEmp ? Math.max(0, allowance - newBal) : (Number(custRow.current_debt) || 0);
              sqliteDb.prepare('UPDATE customers SET deposit_balance = ?, current_debt = ?, updated_at = ? WHERE id = ?')
                .run(newBal, newDebt, now, custRow.id);
              updatedSaldoCustomer = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(custRow.id);
            }
          }
        }

        // Perbarui baris transaksi di SQLite jika sudah ada
        if (existingRow) {
          const updateTrxStmt = sqliteDb.prepare(`
            UPDATE transactions SET
              customer_name = ?,
              member_id = ?,
              due_date = ?,
              notes = ?,
              subtotal = ?,
              discount_amount = ?,
              tax_amount = ?,
              grand_total = ?,
              payment_method = ?,
              cash_given = ?,
              change_returned = ?,
              items_json = ?,
              synced = 1,
              cloud_synced = 0
            WHERE id = ?
          `);

          updateTrxStmt.run(
            trx.customer_name || null,
            trx.member_id || null,
            trx.due_date || null,
            trx.notes || null,
            Number(trx.subtotal) || 0,
            Number(trx.discount_amount) || 0,
            Number(trx.tax_amount) || 0,
            Number(trx.grand_total) || 0,
            trx.payment_method || 'CASH',
            Number(trx.cash_given) || Number(trx.grand_total) || 0,
            Number(trx.change_returned) || 0,
            JSON.stringify(newItems),
            trxId
          );
        }

        sqliteDb.exec('COMMIT;');

        // Broadcast Real-time Event ke seluruh kasir yang terhubung
        broadcastSseEvent('transaction_updated', {
          transaction: trx,
          transaction_id: trxId,
          updated_stocks: updatedStocks
        });
        if (updatedStocks.length > 0) {
          broadcastSseEvent('stock_updated', updatedStocks);
        }
        if (updatedSaldoCustomer) {
          broadcastSseEvent('customer_updated', updatedSaldoCustomer);
          broadcastSseEvent('member_deposit_updated', {
            customer: updatedSaldoCustomer,
            customer_id: updatedSaldoCustomer.id,
            deposit_balance: updatedSaldoCustomer.deposit_balance
          });
        }
        scheduleHomeLabSync(2500);

        return sendJson(200, {
          status: 'success',
          message: 'Transaksi dan stok berhasil diperbarui di server pusat',
          transaction_id: trxId,
          updated_stocks: updatedStocks
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal memperbarui transaksi di server: ' + err.message });
      }
    });
  }

  // 7. Push Batch Transaksi Offline dari Klien yang Baru Saja Reconnect
  if (pathname === '/api/lan/sync/push' && req.method === 'POST') {
    return readJsonBody((payload) => {
      const transactions = payload.transactions || [];
      if (!Array.isArray(transactions) || transactions.length === 0) {
        return sendJson(200, { status: 'success', synced_count: 0 });
      }

      let successCount = 0;
      const syncedIds = [];

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const checkTrxStmt = sqliteDb.prepare('SELECT id FROM transactions WHERE id = ?');
        const insertTrx = sqliteDb.prepare(`
          INSERT OR REPLACE INTO transactions (
            id, receipt_number, cashier_id, cashier_name, terminal_id,
            customer_name, member_id, due_date, notes, store_id,
            subtotal, discount_amount, tax_amount, grand_total, payment_method,
            cash_given, change_returned, items_json, created_at, synced
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
        `);

        const updateStockStmt = sqliteDb.prepare(`
          UPDATE products 
          SET stock = MAX(0, stock - ?), updated_at = ?
          WHERE id = ?
        `);

        const getStockStmt = sqliteDb.prepare('SELECT id, stock FROM products WHERE id = ?');
        const affectedProdIds = new Set();

        const newlyCreatedTrx = [];
        for (const trx of transactions) {
          const isNewTrx = !checkTrxStmt.get(trx.id);

          insertTrx.run(
            trx.id,
            trx.receipt_number,
            trx.cashier_id || 'KASIR-01',
            trx.cashier_name || 'Kasir',
            trx.terminal_id || 'KASIR-OFFLINE',
            trx.customer_name || null,
            trx.member_id || null,
            trx.due_date || null,
            trx.notes || null,
            trx.store_id || 'store-01',
            Number(trx.subtotal) || 0,
            Number(trx.discount_amount) || 0,
            Number(trx.tax_amount) || 0,
            Number(trx.grand_total) || 0,
            trx.payment_method || 'CASH',
            Number(trx.cash_given) || 0,
            Number(trx.change_returned) || 0,
            JSON.stringify(trx.items || []),
            trx.created_at || new Date().toISOString()
          );

          // Hanya potong stok jika transaksi ini benar-benar baru (cegah stok terkurang ganda)
          if (isNewTrx) {
            newlyCreatedTrx.push({ ...trx, synced: true });
            if (Array.isArray(trx.items)) {
              for (const item of trx.items) {
                const prodId = item.product_id || item.id;
                if (prodId) {
                  const factor = Math.max(1, Number(item.unit_factor) || 1);
                  updateStockStmt.run((Number(item.qty) || 1) * factor, trx.created_at, prodId);
                  affectedProdIds.add(prodId);
                }
              }
            }
          }

          syncedIds.push(trx.id);
          successCount++;
        }

        const updatedStocks = [];
        for (const pid of affectedProdIds) {
          const current = getStockStmt.get(pid);
          if (current) updatedStocks.push({ id: pid, stock: current.stock });
        }

        sqliteDb.exec('COMMIT;');
        console.log(`[LAN SYNC PUSH] Menerima ${successCount} transaksi (${newlyCreatedTrx.length} baru) -> Broadcast live ke ${sseClients.length} terminal`);
        for (const nt of newlyCreatedTrx.slice(0, 20)) {
          broadcastSseEvent('transaction_created', { transaction: nt, updated_stocks: updatedStocks });
        }
        broadcastSseEvent('batch_sync_completed', { count: successCount });
        if (updatedStocks.length > 0) {
          broadcastSseEvent('stock_updated', updatedStocks);
        }
        scheduleHomeLabSync(2500);

        return sendJson(200, {
          status: 'success',
          synced_count: successCount,
          synced_ids: syncedIds
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal sync batch: ' + err.message });
      }
    });
  }

  // 8. Ambil Riwayat Pembelian Barang Terpusat
  if (pathname === '/api/lan/purchases' && req.method === 'GET') {
    const purchases = sqliteDb.prepare(`
      SELECT * FROM purchases 
      ORDER BY date DESC, created_at DESC 
      LIMIT 100
    `).all();

    const parsed = purchases.map(p => ({
      ...p,
      items: p.items_json ? JSON.parse(p.items_json) : []
    }));

    return sendJson(200, {
      status: 'success',
      count: parsed.length,
      data: parsed
    });
  }

  // 9. Input Faktur Pembelian Barang (Restock) Terpusat
  if (pathname === '/api/lan/purchases' && req.method === 'POST') {
    return readJsonBody((pur) => {
      if (!pur || !pur.invoice_number) {
        return sendJson(400, { error: 'Data pembelian tidak lengkap' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const purId = pur.id || `pur-${Date.now()}`;
        const items = pur.items || [];

        sqliteDb.prepare(`
          INSERT OR REPLACE INTO purchases (
            id, invoice_number, supplier_id, supplier_name, date,
            payment_type, due_date, subtotal, discount, total,
            status, cashier_name, notes, items_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          purId,
          pur.invoice_number,
          pur.supplier_id || '',
          pur.supplier_name || 'Supplier',
          pur.date || new Date().toISOString().split('T')[0],
          pur.payment_type || 'CASH',
          pur.due_date || null,
          Number(pur.subtotal) || Number(pur.total) || 0,
          Number(pur.discount) || 0,
          Number(pur.total) || 0,
          pur.status || 'RECEIVED',
          pur.cashier_name || 'Admin',
          pur.notes || '',
          JSON.stringify(items),
          pur.created_at || new Date().toISOString()
        );

        // Tambah stok barang di server
        const updatedStocks = [];
        const updateStockStmt = sqliteDb.prepare(`
          UPDATE products 
          SET stock = stock + ?, updated_at = ?
          WHERE id = ?
        `);
        const getStockStmt = sqliteDb.prepare(`SELECT id, stock FROM products WHERE id = ?`);

        for (const it of items) {
          const prodId = it.product_id || it.id;
          const qty = Number(it.qty) || 0;
          if (prodId && qty > 0) {
            updateStockStmt.run(qty, new Date().toISOString(), prodId);
            const current = getStockStmt.get(prodId);
            if (current) {
              updatedStocks.push({ id: current.id, stock: current.stock });
            }
          }
        }

        sqliteDb.exec('COMMIT;');

        // Broadcast event ke seluruh kasir agar stok langsung bertambah
        broadcastSseEvent('purchase_created', {
          purchase_id: purId,
          invoice_number: pur.invoice_number,
          updated_stocks: updatedStocks
        });
        if (updatedStocks.length > 0) {
          broadcastSseEvent('stock_updated', updatedStocks);
        }

        return sendJson(200, {
          status: 'success',
          message: 'Faktur pembelian berhasil disimpan ke server pusat',
          purchase_id: purId,
          updated_stocks: updatedStocks
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal memproses pembelian di server: ' + err.message });
      }
    });
  }

  // 10. Laporan Rekap Penjualan Hari Ini
  if (pathname === '/api/lan/reports/daily' && req.method === 'GET') {
    const today = new Date().toISOString().split('T')[0];
    const summary = sqliteDb.prepare(`
      SELECT 
        COUNT(*) as total_orders,
        COALESCE(SUM(grand_total), 0) as total_revenue,
        COALESCE(SUM(CASE WHEN payment_method = 'CASH' THEN grand_total ELSE 0 END), 0) as total_cash,
        COALESCE(SUM(CASE WHEN payment_method != 'CASH' THEN grand_total ELSE 0 END), 0) as total_non_cash
      FROM transactions 
      WHERE created_at LIKE ?
    `).get(`${today}%`);

    const perTerminal = sqliteDb.prepare(`
      SELECT 
        terminal_id, 
        COUNT(*) as order_count, 
        COALESCE(SUM(grand_total), 0) as revenue 
      FROM transactions 
      WHERE created_at LIKE ? 
      GROUP BY terminal_id
    `).all(`${today}%`);

    return sendJson(200, {
      status: 'success',
      date: today,
      summary,
      per_terminal: perTerminal
    });
  }

  // 8.b Mengambil Semua Pelanggan (Terisolasi per Toko / Cluster Bisnis)
  if (pathname === '/api/lan/customers' && req.method === 'GET') {
    runAutoMonthlyAllowanceReset();
    const targetStoreId = (urlObj.searchParams.get('store_id') || '').trim();
    let custs = [];
    if (targetStoreId) {
      if (targetStoreId.startsWith('store-koperasimsl')) {
        custs = sqliteDb.prepare("SELECT * FROM customers WHERE store_id IN ('store-koperasimsl', 'store-koperasimsl-cabang') ORDER BY name ASC").all();
      } else if (targetStoreId === 'store-01') {
        custs = sqliteDb.prepare("SELECT * FROM customers WHERE store_id = 'store-01' OR store_id IS NULL OR store_id = '' ORDER BY name ASC").all();
      } else {
        custs = sqliteDb.prepare("SELECT * FROM customers WHERE store_id = ? ORDER BY name ASC").all(targetStoreId);
      }
    } else {
      custs = sqliteDb.prepare('SELECT * FROM customers ORDER BY name ASC').all();
    }
    return sendJson(200, {
      status: 'success',
      count: custs.length,
      data: custs
    });
  }

  // 8.c Tambah / Update Pelanggan Terpusat
  if (pathname === '/api/lan/customers' && req.method === 'POST') {
    return readJsonBody((cust) => {
      if (!cust || (!cust.id && !cust.name)) {
        return sendJson(400, { error: 'Data pelanggan tidak lengkap' });
      }

      const id = String(cust.id || `cust-${Date.now()}`);
      const existingRow = sqliteDb.prepare('SELECT address, phone, created_at FROM customers WHERE id = ?').get(id);

      const code = cust.code || '';
      const name = cust.name || 'Pelanggan';
      const rawPhone = String(cust.phone || '').trim();
      const phone = (!rawPhone || rawPhone === '-') && existingRow && existingRow.phone && existingRow.phone !== '-'
        ? existingRow.phone
        : (rawPhone || '-');

      let address = String(cust.address || '-').trim();
      if (existingRow && existingRow.address) {
        const existingPinMatch = String(existingRow.address).match(/\[PIN:([a-f0-9]{32,64})\]/i);
        const incomingHasPin = /\[PIN:[a-f0-9]{32,64}\]/i.test(address);
        if (existingPinMatch && !incomingHasPin && cust._allow_pin_removal !== true) {
          address = `${address} [PIN:${existingPinMatch[1].toLowerCase()}]`.trim();
        }
        const existingBlocked = /\[STATUS:BLOCKED\]/i.test(String(existingRow.address));
        const incomingBlocked = /\[STATUS:BLOCKED\]/i.test(address);
        if (existingBlocked && !incomingBlocked && cust._allow_block_change !== true) {
          address = `${address} [STATUS:BLOCKED]`.trim();
        }
      }

      const type = cust.type || 'MEMBER';
      const credit_limit = Number(cust.credit_limit) || 0;
      const current_debt = Number(cust.current_debt) || 0;
      const rawAllowance = cust.monthly_allowance !== undefined ? Number(cust.monthly_allowance) : (type === 'KARYAWAN' ? 2000000 : null);
      const monthly_allowance = type === 'KARYAWAN' ? Math.min(2000000, Math.max(0, rawAllowance || 2000000)) : rawAllowance;
      const last_allowance_reset = cust.last_allowance_reset || (type === 'KARYAWAN' ? new Date().toISOString().slice(0, 7) : '');
      const rawDeposit = Number(cust.deposit_balance !== undefined ? cust.deposit_balance : (type === 'KARYAWAN' ? (monthly_allowance || 2000000) : 0));
      const deposit_balance = type === 'KARYAWAN' ? Math.min(monthly_allowance || 2000000, Math.max(0, rawDeposit)) : rawDeposit;
      const created_at = cust.created_at || (existingRow && existingRow.created_at) || new Date().toISOString();
      const updated_at = new Date().toISOString();

      const store_id = String(cust.store_id || '').trim() || 'store-01';
      const store_name = String(cust.store_name || '').trim() || (store_id === 'store-01' ? 'Cabang Utama' : store_id);
      const access_scope = cust.access_scope === 'HOME_ONLY' ? 'HOME_ONLY' : 'ALL_STORES';
      const notes = cust.notes || '';

      const stmt = sqliteDb.prepare(`
        INSERT OR REPLACE INTO customers (
          id, code, name, phone, address, type, credit_limit, current_debt, deposit_balance, monthly_allowance, last_allowance_reset, store_id, store_name, access_scope, notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      stmt.run(id, code, name, phone, address, type, credit_limit, current_debt, deposit_balance, monthly_allowance, last_allowance_reset, store_id, store_name, access_scope, notes, created_at, updated_at);
      const saved = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(id);

      broadcastSseEvent('customer_updated', saved);
      return sendJson(200, { status: 'success', data: saved });
    });
  }

  // 8.d Hapus Pelanggan Terpusat
  if (pathname === '/api/lan/customers/delete' && req.method === 'POST') {
    return readJsonBody((body) => {
      if (!body || !body.id) {
        return sendJson(400, { error: 'ID pelanggan wajib disertakan' });
      }
      sqliteDb.prepare('DELETE FROM customers WHERE id = ?').run(body.id);
      broadcastSseEvent('customer_deleted', { id: body.id });
      return sendJson(200, { status: 'success', deletedId: body.id });
    });
  }

  // 8.e Top-Up Saldo Simpanan / Deposit Member Terpusat (Bisa dari Toko A maupun Toko B)
  if (pathname === '/api/lan/members/topup' && req.method === 'POST') {
    return readJsonBody((body) => {
      if (!body || !body.customer_id || !body.amount) {
        return sendJson(400, { error: 'Customer ID dan nominal topup wajib disertakan' });
      }

      const custId = String(body.customer_id);
      const amount = Math.abs(Number(body.amount) || 0);
      if (amount <= 0) {
        return sendJson(400, { error: 'Nominal top up harus lebih besar dari 0' });
      }

      const cust = sqliteDb.prepare('SELECT * FROM customers WHERE id = ? OR code = ?').get(custId, custId);
      if (!cust) {
        return sendJson(404, { error: 'Member tidak ditemukan di database pusat' });
      }

      const balanceBefore = Number(cust.deposit_balance) || 0;
      if (cust.type === 'KARYAWAN') {
        const cap = Math.min(2000000, Number(cust.monthly_allowance) || 2000000);
        if (balanceBefore + amount > cap) {
          return sendJson(400, { error: 'Saldo kuota karyawan maksimal Rp 2.000.000 per bulan (otomatis direset setiap Tanggal 1).' });
        }
      }
      const balanceAfter = cust.type === 'KARYAWAN' ? Math.min(2000000, balanceBefore + amount) : (balanceBefore + amount);
      const now = new Date().toISOString();
      const storeId = String(body.store_id || 'store-01');
      const storeName = String(body.store_name || (storeId === 'store-02' ? 'Cabang Balikpapan' : 'Cabang Utama'));
      const cashierId = String(body.cashier_id || 'KASIR');
      const cashierName = String(body.cashier_name || 'Kasir Toko');
      const paymentMethod = String(body.payment_method || 'CASH');
      const notes = String(body.notes || `Top Up Saldo di ${storeName}`);
      const mutId = `topup-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      try {
        sqliteDb.exec('BEGIN TRANSACTION;');
        sqliteDb.prepare('UPDATE customers SET deposit_balance = ?, updated_at = ? WHERE id = ?')
          .run(balanceAfter, now, cust.id);

        sqliteDb.prepare(`
          INSERT INTO member_deposits (
            id, customer_id, customer_name, customer_code, type, amount,
            balance_before, balance_after, payment_method, store_id, store_name,
            cashier_id, cashier_name, receipt_number, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          mutId,
          cust.id,
          cust.name,
          cust.code,
          'TOPUP',
          amount,
          balanceBefore,
          balanceAfter,
          paymentMethod,
          storeId,
          storeName,
          cashierId,
          cashierName,
          mutId,
          notes,
          now
        );

        sqliteDb.exec('COMMIT;');

        const updatedCust = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(cust.id);
        const mutationRecord = sqliteDb.prepare('SELECT * FROM member_deposits WHERE id = ?').get(mutId);

        broadcastSseEvent('customer_updated', updatedCust);
        broadcastSseEvent('member_deposit_updated', {
          customer: updatedCust,
          mutation: mutationRecord,
          store_id: storeId
        });

        return sendJson(200, {
          status: 'success',
          message: `Top Up saldo sebesar Rp ${amount.toLocaleString('id-ID')} berhasil`,
          balance_after: balanceAfter,
          balance_before: balanceBefore,
          customer: updatedCust,
          mutation: mutationRecord,
          data: {
            customer: updatedCust,
            mutation: mutationRecord
          }
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        console.error('[LAN Server] Gagal proses top up member:', err);
        return sendJson(500, { error: 'Gagal memproses top up member: ' + (err.message || String(err)) });
      }
    });
  }

  // 8.f Ambil Riwayat Mutasi Saldo Member
  if (pathname === '/api/lan/members/deposits' && req.method === 'GET') {
    const custId = urlObj.searchParams.get('customer_id');
    const limit = parseInt(urlObj.searchParams.get('limit') || '50', 10);
    let rows;
    if (custId) {
      rows = sqliteDb.prepare(`
        SELECT * FROM member_deposits 
        WHERE customer_id = ? OR customer_code = ?
        ORDER BY created_at DESC 
        LIMIT ?
      `).all(custId, custId, limit);
    } else {
      rows = sqliteDb.prepare(`
        SELECT * FROM member_deposits 
        ORDER BY created_at DESC 
        LIMIT ?
      `).all(limit);
    }
    return sendJson(200, { status: 'success', count: rows.length, data: rows });
  }

  // 8.g Reset Saldo Kuota Karyawan Bulanan (Plafon Rp 2 Juta per bulan)
  if (pathname === '/api/lan/employees/reset-allowance' && req.method === 'POST') {
    return readJsonBody((body) => {
      const targetCustId = body?.customer_id;
      const customAmount = body?.amount !== undefined ? Number(body.amount) : null;
      const currentMonth = new Date().toISOString().slice(0, 7); // "YYYY-MM"
      const now = new Date().toISOString();

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        let employees = [];
        if (targetCustId) {
          employees = sqliteDb.prepare("SELECT * FROM customers WHERE (id = ? OR code = ?) AND type = 'KARYAWAN'").all(targetCustId, targetCustId);
        } else {
          employees = sqliteDb.prepare("SELECT * FROM customers WHERE type = 'KARYAWAN'").all();
        }

        const updatedEmployees = [];
        const updateCustStmt = sqliteDb.prepare(`
          UPDATE customers SET 
            deposit_balance = ?, 
            last_allowance_reset = ?, 
            updated_at = ? 
          WHERE id = ?
        `);

        const insertMutStmt = sqliteDb.prepare(`
          INSERT INTO member_deposits (
            id, customer_id, customer_name, customer_code, type, amount,
            balance_before, balance_after, payment_method, store_id, store_name,
            cashier_id, cashier_name, receipt_number, notes, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        for (const emp of employees) {
          const oldBalance = Number(emp.deposit_balance) || 0;
          const rawTarget = customAmount !== null ? customAmount : (Number(emp.monthly_allowance) || 2000000);
          const targetAllowance = Math.min(2000000, Math.max(0, rawTarget));
          const newBalance = targetAllowance;

          updateCustStmt.run(newBalance, currentMonth, now, emp.id);

          const mutId = `dep-reset-${emp.id}-${Date.now()}`;
          insertMutStmt.run(
            mutId,
            emp.id,
            emp.name,
            emp.code,
            'MONTHLY_RESET',
            targetAllowance,
            oldBalance,
            newBalance,
            'SYSTEM',
            emp.store_id || 'store-01',
            emp.store_name || 'Cabang Utama',
            body?.cashier_id || 'ADMIN',
            body?.cashier_name || 'Admin',
            `RESET-${currentMonth}`,
            `Reset Kuota Saldo Karyawan Bulanan (${currentMonth})`,
            now
          );

          const savedEmp = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(emp.id);
          updatedEmployees.push(savedEmp);
        }

        sqliteDb.exec('COMMIT;');

        for (const emp of updatedEmployees) {
          broadcastSseEvent('customer_updated', emp);
          broadcastSseEvent('member_deposit_updated', {
            customer: emp,
            customer_id: emp.id,
            deposit_balance: emp.deposit_balance
          });
        }

        return sendJson(200, {
          status: 'success',
          message: `Berhasil mereset saldo ${updatedEmployees.length} karyawan`,
          count: updatedEmployees.length,
          data: updatedEmployees
        });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal mereset saldo karyawan: ' + err.message });
      }
    });
  }

  // 8.h Edit / Ubah Saldo atau Plafon Karyawan
  if (pathname === '/api/lan/employees/adjust-allowance' && req.method === 'POST') {
    return readJsonBody((body) => {
      const custId = body?.customer_id;
      if (!custId) {
        return sendJson(400, { error: 'Customer ID wajib disertakan' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const emp = sqliteDb.prepare("SELECT * FROM customers WHERE id = ? OR code = ?").get(custId, custId);
        if (!emp) {
          sqliteDb.exec('ROLLBACK;');
          return sendJson(404, { error: 'Karyawan tidak ditemukan' });
        }

        const now = new Date().toISOString();
        const oldBalance = Number(emp.deposit_balance) || 0;
        const MAX_ALLOWANCE = 2000000;
        const newBalance = body.deposit_balance !== undefined ? Math.min(MAX_ALLOWANCE, Math.max(0, Number(body.deposit_balance))) : Math.min(MAX_ALLOWANCE, oldBalance);
        const newAllowance = body.monthly_allowance !== undefined ? Math.min(MAX_ALLOWANCE, Math.max(0, Number(body.monthly_allowance))) : Math.min(MAX_ALLOWANCE, (Number(emp.monthly_allowance) || 2000000));

        sqliteDb.prepare(`
          UPDATE customers SET
            deposit_balance = ?,
            monthly_allowance = ?,
            updated_at = ?
          WHERE id = ?
        `).run(newBalance, newAllowance, now, emp.id);

        if (newBalance !== oldBalance) {
          const mutId = `dep-adj-${emp.id}-${Date.now()}`;
          sqliteDb.prepare(`
            INSERT INTO member_deposits (
              id, customer_id, customer_name, customer_code, type, amount,
              balance_before, balance_after, payment_method, store_id, store_name,
              cashier_id, cashier_name, receipt_number, notes, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            mutId,
            emp.id,
            emp.name,
            emp.code,
            'ADJUSTMENT',
            Math.abs(newBalance - oldBalance),
            oldBalance,
            newBalance,
            'SYSTEM',
            emp.store_id || 'store-01',
            emp.store_name || 'Cabang Utama',
            body?.cashier_id || 'ADMIN',
            body?.cashier_name || 'Admin',
            body?.notes || 'Koreksi / Penyesuaian Saldo Karyawan',
            body?.notes || `Penyesuaian Saldo oleh Admin`,
            now
          );
        }

        sqliteDb.exec('COMMIT;');
        const updatedEmp = sqliteDb.prepare('SELECT * FROM customers WHERE id = ?').get(emp.id);

        broadcastSseEvent('customer_updated', updatedEmp);
        broadcastSseEvent('member_deposit_updated', {
          customer: updatedEmp,
          customer_id: updatedEmp.id,
          deposit_balance: updatedEmp.deposit_balance
        });

        return sendJson(200, { status: 'success', data: updatedEmp });
      } catch (err) {
        try { sqliteDb.exec('ROLLBACK;'); } catch {}
        return sendJson(500, { error: 'Gagal memperbarui saldo karyawan: ' + err.message });
      }
    });
  }

  // 8.i Self-Service Portal Karyawan (Cek Saldo Mandiri, Kartu Digital, & Riwayat Belanja)
  if (pathname === '/api/lan/employee/portal' && req.method === 'GET') {
    const query = (urlObj.searchParams.get('q') || '').trim();
    const targetStoreId = (urlObj.searchParams.get('store_id') || '').trim();
    if (!query) {
      return sendJson(400, { error: 'NIK, Kode Karyawan, atau Nomor HP wajib diisi' });
    }

    let emp = null;
    if (targetStoreId.startsWith('store-koperasimsl')) {
      emp = sqliteDb.prepare(`
        SELECT * FROM customers 
        WHERE (LOWER(id) = LOWER(?) OR LOWER(code) = LOWER(?) OR phone = ? OR LOWER(name) = LOWER(?))
          AND type = 'KARYAWAN'
          AND store_id IN ('store-koperasimsl', 'store-koperasimsl-cabang')
      `).get(query, query, query, query);
    } else {
      emp = sqliteDb.prepare(`
        SELECT * FROM customers 
        WHERE (LOWER(id) = LOWER(?) OR LOWER(code) = LOWER(?) OR phone = ? OR LOWER(name) = LOWER(?))
          AND type = 'KARYAWAN'
      `).get(query, query, query, query);
    }

    if (!emp) {
      return sendJson(404, { error: 'Data karyawan tidak ditemukan. Pastikan NIK atau No HP sesuai yang terdaftar.' });
    }

    const currentMonth = new Date().toISOString().slice(0, 7);

    // Auto Reset Kuota Bulanan ke Rp 2.000.000 setiap tanggal 1 awal bulan
    if (!emp.last_allowance_reset || emp.last_allowance_reset !== currentMonth) {
      try {
        const resetNow = new Date().toISOString();
        const oldBal = Number(emp.deposit_balance) || 0;
        sqliteDb.prepare(`
          UPDATE customers 
          SET deposit_balance = 2000000, monthly_allowance = 2000000, last_allowance_reset = ?, updated_at = ?
          WHERE id = ?
        `).run(currentMonth, resetNow, emp.id);

        sqliteDb.prepare(`
          INSERT INTO member_deposits (
            id, customer_id, customer_name, customer_code, type, amount,
            balance_before, balance_after, payment_method, store_id, store_name,
            cashier_id, cashier_name, receipt_number, notes, created_at
          ) VALUES (?, ?, ?, ?, 'MONTHLY_RESET', 2000000, ?, 2000000, 'SYSTEM', ?, ?, 'SYSTEM', 'Auto Reset Bulanan', ?, ?, ?)
        `).run(
          `dep-reset-${emp.id}-${Date.now()}`,
          emp.id, emp.name, emp.code,
          oldBal,
          emp.store_id || 'store-koperasimsl',
          emp.store_name || 'Koperasi MSL',
          `RESET-${currentMonth}`,
          `Auto Reset Kuota Saldo Karyawan Bulanan (${currentMonth})`,
          resetNow
        );

        emp.deposit_balance = 2000000;
        emp.monthly_allowance = 2000000;
        emp.last_allowance_reset = currentMonth;
      } catch (e) {
        console.warn('[LAN Server] Auto-reset allowance warning:', e.message);
      }
    }

    const allowance = Math.min(2000000, Number(emp.monthly_allowance) || 2000000);
    const balance = Math.min(2000000, Number(emp.deposit_balance) || 0);

    // Ambil riwayat belanja menggunakan SALDO bulan ini
    const transactions = sqliteDb.prepare(`
      SELECT id, receipt_number, cashier_name, store_id, grand_total, payment_method, items_json, created_at 
      FROM transactions 
      WHERE (member_id = ? OR member_id = ? OR LOWER(customer_name) = LOWER(?))
        AND payment_method = 'SALDO'
        AND created_at LIKE ?
      ORDER BY created_at DESC 
      LIMIT 20
    `).all(emp.id, emp.code || emp.id, emp.name, `${currentMonth}%`);

    const parsedTrx = transactions.map(t => ({
      ...t,
      items: t.items_json ? JSON.parse(t.items_json) : []
    }));

    const spentThisMonth = parsedTrx.reduce((sum, t) => sum + (Number(t.grand_total) || 0), 0);

    // Format detail barang & nominal transaksi belanja terakhir (lintas bulan bila awal bulan baru belum belanja)
    let topTrx = parsedTrx.length > 0 ? parsedTrx[0] : null;
    if (!topTrx) {
      const latestAnyRow = sqliteDb.prepare(`
        SELECT id, receipt_number, cashier_name, store_id, grand_total, payment_method, items_json, created_at 
        FROM transactions 
        WHERE (member_id = ? OR member_id = ? OR LOWER(customer_name) = LOWER(?))
        ORDER BY created_at DESC 
        LIMIT 1
      `).get(emp.id, emp.code || emp.id, emp.name);
      if (latestAnyRow) {
        topTrx = {
          ...latestAnyRow,
          items: latestAnyRow.items_json ? JSON.parse(latestAnyRow.items_json) : []
        };
      }
    }

    let lastTransaction = null;
    if (topTrx) {
      lastTransaction = {
        id: topTrx.id,
        receipt_number: topTrx.receipt_number,
        cashier_name: topTrx.cashier_name || 'Kasir Koperasi',
        store_id: topTrx.store_id,
        payment_method: topTrx.payment_method || 'SALDO',
        grand_total: Number(topTrx.grand_total) || 0,
        created_at: topTrx.created_at,
        items: (topTrx.items || []).map(it => ({
          name: it.product_name || it.name || 'Barang',
          qty: Number(it.qty) || 1,
          unit: it.unit || 'Pcs',
          price: Number(it.price_applied || it.unit_price || it.price) || 0,
          subtotal: Number(it.subtotal_item || it.subtotal) || ((Number(it.qty) || 1) * (Number(it.price_applied || it.unit_price || it.price) || 0))
        }))
      };
    }

    // Ambil mutasi saldo terakhir
    const mutations = sqliteDb.prepare(`
      SELECT * FROM member_deposits 
      WHERE customer_id = ? OR customer_code = ?
      ORDER BY created_at DESC 
      LIMIT 10
    `).all(emp.id, emp.code);

    const rawEmpAddr = String(emp.address || '');
    const pinMatch = rawEmpAddr.match(/\[PIN:([a-f0-9]{32,64})\]/i);
    const pinHash = pinMatch ? pinMatch[1].toLowerCase() : null;
    const isBlocked = /\[STATUS:BLOCKED\]/i.test(rawEmpAddr);
    const cleanAddr = rawEmpAddr
      .replace(/\s*\[RST:\d{4}-\d{2}\]\s*/gi, '')
      .replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '')
      .replace(/\s*\[STATUS:BLOCKED\]\s*/gi, '')
      .trim() || 'Koperasi PT. MSL';

    return sendJson(200, {
      status: 'success',
      data: {
        employee: {
          id: emp.id,
          code: emp.code,
          name: emp.name,
          phone: emp.phone,
          address: cleanAddr,
          raw_address: rawEmpAddr,
          has_pin: Boolean(pinHash),
          pin_hash: pinHash,
          is_blocked: isBlocked,
          store_id: emp.store_id,
          store_name: emp.store_name,
          type: emp.type || 'KARYAWAN',
          monthly_allowance: allowance,
          deposit_balance: balance,
          spent_this_month: spentThisMonth,
          current_month: currentMonth,
          last_allowance_reset: emp.last_allowance_reset
        },
        last_transaction: lastTransaction,
        transactions: parsedTrx,
        mutations
      }
    });
  }

  // 8.j Atur / Ubah PIN Karyawan
  if (pathname === '/api/lan/employee/set-pin' && req.method === 'POST') {
    return readJsonBody((body) => {
      const code = String(body?.code || '').trim();
      const pinHash = String(body?.pin_hash || '').toLowerCase().trim();
      const phone = String(body?.phone || '').trim();
      if (!code || !pinHash) {
        return sendJson(400, { error: 'NIK dan Hash PIN wajib diisi' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const emp = sqliteDb.prepare("SELECT * FROM customers WHERE id = ? OR LOWER(code) = LOWER(?)").get(code, code);
        if (!emp) {
          sqliteDb.exec('ROLLBACK;');
          return sendJson(404, { error: 'Karyawan tidak ditemukan' });
        }

        const baseAddr = String(emp.address || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
        const newAddr = `${baseAddr} [PIN:${pinHash}]`.trim();
        const newPhone = (phone && phone !== '-') ? phone : emp.phone;
        const now = new Date().toISOString();

        sqliteDb.prepare(`
          UPDATE customers 
          SET address = ?, phone = ?, updated_at = ?
          WHERE id = ?
        `).run(newAddr, newPhone, now, emp.id);

        sqliteDb.exec('COMMIT;');
        return sendJson(200, { status: 'success', message: 'PIN berhasil diatur' });
      } catch (e) {
        sqliteDb.exec('ROLLBACK;');
        return sendJson(500, { error: 'Gagal mengatur PIN: ' + e.message });
      }
    });
  }

  // 8.k Reset PIN Karyawan (Oleh Kasir/Admin)
  if (pathname === '/api/lan/employee/reset-pin' && req.method === 'POST') {
    return readJsonBody((body) => {
      const code = String(body?.code || body?.customer_id || '').trim();
      if (!code) {
        return sendJson(400, { error: 'NIK atau ID Karyawan wajib diisi' });
      }

      sqliteDb.exec('BEGIN TRANSACTION;');
      try {
        const emp = sqliteDb.prepare("SELECT * FROM customers WHERE id = ? OR LOWER(code) = LOWER(?)").get(code, code);
        if (!emp) {
          sqliteDb.exec('ROLLBACK;');
          return sendJson(404, { error: 'Karyawan tidak ditemukan' });
        }

        const newAddr = String(emp.address || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
        const now = new Date().toISOString();

        sqliteDb.prepare(`
          UPDATE customers 
          SET address = ?, updated_at = ?
          WHERE id = ?
        `).run(newAddr, now, emp.id);

        sqliteDb.exec('COMMIT;');
        return sendJson(200, { status: 'success', message: 'PIN berhasil di-reset' });
      } catch (e) {
        sqliteDb.exec('ROLLBACK;');
        return sendJson(500, { error: 'Gagal reset PIN: ' + e.message });
      }
    });
  }

  // 9. Status Cloudflare Tunnel (Akses Online Luar Rumah)
  if (pathname === '/api/lan/tunnel' && req.method === 'GET') {
    return sendJson(200, {
      status: 'success',
      tunnel: getTunnelInfo()
    });
  }

  // 10. Mulai Cloudflare Tunnel
  if (pathname === '/api/lan/tunnel/start' && req.method === 'POST') {
    const resStart = startCloudflareTunnel();
    return sendJson(200, {
      status: 'success',
      message: 'Cloudflare Tunnel sedang menghubungkan...',
      tunnel: getTunnelInfo()
    });
  }

  // 11. Hentikan Cloudflare Tunnel
  if (pathname === '/api/lan/tunnel/stop' && req.method === 'POST') {
    stopCloudflareTunnel();
    return sendJson(200, {
      status: 'success',
      message: 'Cloudflare Tunnel dimatikan',
      tunnel: getTunnelInfo()
    });
  }

  // ================= CUSTOMER DISPLAY ROUTE =================
  if (pathname === '/display' || pathname === '/customer-display') {
    const displayHtmlDist = path.join(currentDistPath, 'customer-display.html');
    const displayHtmlPublic = path.join(__dirname, '../public/customer-display.html');
    const targetDisplayPath = fs.existsSync(displayHtmlDist) ? displayHtmlDist : (fs.existsSync(displayHtmlPublic) ? displayHtmlPublic : null);

    if (targetDisplayPath) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(targetDisplayPath).pipe(res);
      return;
    }
  }

  // ================= PORTAL CEK SALDO & KARTU KARYAWAN DIGITAL =================
  if (pathname === '/karyawan' || pathname === '/cek-saldo' || pathname === '/kartu-karyawan' || pathname === '/member') {
    const portalDist = path.join(currentDistPath, 'karyawan.html');
    const portalPublic = path.join(__dirname, '../public/karyawan.html');
    const targetPortalPath = fs.existsSync(portalDist) ? portalDist : (fs.existsSync(portalPublic) ? portalPublic : null);

    if (targetPortalPath) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      fs.createReadStream(targetPortalPath).pipe(res);
      return;
    }
  }

  // ================= STATIC FILE SERVING (WEB CLIENT SPA) =================
  if (!currentDistPath || !fs.existsSync(currentDistPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Static dist path not found on server');
    return;
  }

  let sanitizedPath = path.normalize(pathname).replace(/^(\.\.[\/\\])+/, '');
  let filePath = path.join(currentDistPath, sanitizedPath === '/' ? 'index.html' : sanitizedPath);

  // Jika file aset JS lama dari cache browser klien sudah terganti hash baru -> kirim auto-reload JS agar layar tidak pernah blank putih!
  const reqExt = path.extname(pathname).toLowerCase();
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    if (pathname.startsWith('/assets/') && reqExt === '.js') {
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0'
      });
      res.end(
        "if(typeof caches!=='undefined'){caches.keys().then(function(k){return Promise.all(k.map(function(n){return caches.delete(n);}));}).finally(function(){location.reload();});}else{location.reload();}"
      );
      return;
    }
    if (reqExt && reqExt !== '.html') {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
      res.end('Asset not found');
      return;
    }
    const fallbackPath = path.join(currentDistPath, 'index.html');
    if (fs.existsSync(fallbackPath)) {
      filePath = fallbackPath;
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('File not found');
      return;
    }
  }

  const mimeMap = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.wasm': 'application/wasm'
  };

  const ext = path.extname(filePath).toLowerCase();
  const contentType = mimeMap[ext] || 'application/octet-stream';
  const isNoCacheFile = ext === '.html' || path.basename(filePath).toLowerCase() === 'sw.js';
  const isHashedAsset = pathname.startsWith('/assets/');
  const isCompressible = ext === '.js' || ext === '.css' || ext === '.json' || ext === '.html' || ext === '.svg';
  const acceptEnc = String(req.headers['accept-encoding'] || '');

  try {
    const headers = { 'Content-Type': contentType };
    if (isNoCacheFile) {
      headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0';
      headers['Pragma'] = 'no-cache';
    } else if (isHashedAsset) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
    }

    const stream = fs.createReadStream(filePath);
    if (isCompressible && acceptEnc.includes('gzip')) {
      headers['Content-Encoding'] = 'gzip';
      headers['Vary'] = 'Accept-Encoding';
      res.writeHead(200, headers);
      stream.pipe(zlib.createGzip()).pipe(res);
    } else {
      res.writeHead(200, headers);
      stream.pipe(res);
    }
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error: ' + err.message);
  }
}

/**
 * Menjalankan Server LAN
 */
function startLanServer(options = {}) {
  if (serverInstance) {
    return {
      success: true,
      alreadyRunning: true,
      port: currentPort,
      ips: getLanIpAddresses()
    };
  }

  currentPort = options.port || 5858;
  currentDistPath = options.distPath || path.join(__dirname, '../dist');
  currentDataDir = options.dataDir || path.join(os.homedir(), '.config', 'ketoko-pos');

  try {
    initCentralDatabase(currentDataDir);

    serverInstance = http.createServer(handleHttpRequest);

    // Keep-alive heartbeat interval untuk SSE
    const heartbeatTimer = setInterval(() => {
      broadcastSseEvent('ping', { time: Date.now() });
    }, 20000);

    // Worker otomatis: dorong transaksi lokal PC Server -> Home Lab (:3006) setiap 45 detik jika Home Lab menyala
    const homeLabSyncTimer = setInterval(() => {
      syncPendingTransactionsToHomeLab().catch(() => {});
    }, 45000);
    setTimeout(() => {
      syncPendingTransactionsToHomeLab().catch(() => {});
    }, 5000);

    serverInstance.on('close', () => {
      clearInterval(heartbeatTimer);
      clearInterval(homeLabSyncTimer);
      if (homeLabDebounceTimer) clearTimeout(homeLabDebounceTimer);
    });

    serverInstance.listen(currentPort, '0.0.0.0', () => {
      console.log(`[LAN Server] Berjalan di 0.0.0.0:${currentPort} (Semua Kabel LAN, Wi-Fi & Tailscale)`);
      const ips = getLanIpAddresses();
      console.log('[LAN Server] Alamat yang dapat diakses oleh kasir lain:');
      ips.forEach(ip => console.log(`  -> ${ip.iface}: ${ip.url}`));
    });

    return {
      success: true,
      port: currentPort,
      ips: getLanIpAddresses()
    };
  } catch (err) {
    console.error('[LAN Server] Gagal menjalankan server:', err);
    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Menghentikan Server LAN
 */
function stopLanServer() {
  if (!serverInstance) {
    return { success: true, notRunning: true };
  }

  try {
    // Tutup koneksi SSE
    for (const client of sseClients) {
      try {
        client.end();
      } catch {}
    }
    sseClients = [];

    serverInstance.close();
    serverInstance = null;
    console.log('[LAN Server] Server LAN dihentikan.');
    return { success: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

/**
 * Cek status server
 */
function getLanServerStatus() {
  return {
    running: !!serverInstance,
    port: currentPort,
    ips: getLanIpAddresses(),
    connectedClients: sseClients.length,
    tunnel: getTunnelInfo()
  };
}

module.exports = {
  startLanServer,
  stopLanServer,
  getLanServerStatus,
  getLanIpAddresses,
  startCloudflareTunnel,
  stopCloudflareTunnel,
  getTunnelInfo
};

