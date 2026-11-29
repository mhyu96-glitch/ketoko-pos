const fs = require('fs');
const path = require('path');
const os = require('os');

const scratchDir = 'C:/Users/borneo etam/.gemini/antigravity/brain/84f68666-b98d-4163-9f65-9f3f8f12c362/scratch';
const xlsx = require(path.join(scratchDir, 'node_modules', 'xlsx'));

const defaultXlsxPath =
  'C:/Users/borneo etam/.gemini/antigravity/brain/84f68666-b98d-4163-9f65-9f3f8f12c362/.user_uploaded/media_1795934412388_4bc5e0c4.xlsx';
const inputXlsxPath = process.argv[2] ? path.resolve(process.argv[2]) : defaultXlsxPath;

if (!fs.existsSync(inputXlsxPath)) {
  console.error('❌ File Excel tidak ditemukan:', inputXlsxPath);
  process.exit(1);
}

const STORE_ID = 'store-evsagrosir';
const SEED_TIMESTAMP = '2026-11-29T07:00:00.000Z';

console.log('========================================================');
console.log('  IMPORT MASTER PRODUK TOKO EVSA GROSIR (TANPA STOK / 0)');
console.log('========================================================');
console.log('\n[1/4] Membaca file Excel:', inputXlsxPath);

const wb = xlsx.readFile(inputXlsxPath);
const masterSheet = wb.Sheets['Master Barang'] || wb.Sheets[wb.SheetNames[0]];
const rows = xlsx.utils.sheet_to_json(masterSheet, { header: 1 });

const usedIds = new Set();
const productsList = [];
const categoryCounts = new Map();

for (let i = 1; i < rows.length; i++) {
  const row = rows[i];
  if (!row || row.length === 0) continue;

  const rawBarcode = String(row[1] ?? '').trim();
  const rawName = String(row[2] ?? '').trim();
  if (!rawBarcode && !rawName) continue;

  const name = rawName || `BARANG ${rawBarcode}`;
  const barcode = rawBarcode || `EVSA-${String(i).padStart(4, '0')}`;
  const category = String(row[3] || 'UMUM').trim().toUpperCase() || 'UMUM';
  const unit = String(row[4] || 'PCS').trim().toUpperCase() || 'PCS';

  const buyPrice = Math.max(0, Math.round(Number(row[8]) || 0));
  const retailPrice = Math.max(0, Math.round(Number(row[9]) || 0));
  const partaiPrice = Math.max(0, Math.round(Number(row[14]) || 0));
  const wholesalePrice = partaiPrice > 0 ? partaiPrice : retailPrice;

  const safeCode = barcode.replace(/[^a-zA-Z0-9_-]/g, '') || String(i);
  let prodId = `evsa-prd-${safeCode}`;
  let suffix = 2;
  while (usedIds.has(prodId)) {
    prodId = `evsa-prd-${safeCode}-${suffix}`;
    suffix++;
  }
  usedIds.add(prodId);

  categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);

  productsList.push({
    id: prodId,
    barcode,
    name,
    category,
    buy_price: buyPrice,
    retail_price: retailPrice,
    wholesale_price: wholesalePrice,
    min_wholesale_qty: 12,
    stock: 0, // Sesuai instruksi: tanpa stok (stok awal = 0)
    unit,
    rack_location: category,
    min_stock_alert: 5,
    image_url: '',
    store_id: STORE_ID,
    updated_at: SEED_TIMESTAMP
  });
}

console.log(
  `  ✅ Berhasil memproses ${productsList.length.toLocaleString('id-ID')} produk (${categoryCounts.size} kategori, seluruh stok = 0)`
);

// 2. Simpan ke public/data/evsagrosir_products.json
console.log('\n[2/4] Menyimpan seed katalog ke public/data/evsagrosir_products.json...');
const dataDir = path.join(__dirname, '..', 'public', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}
const outJsonPath = path.join(dataDir, 'evsagrosir_products.json');
fs.writeFileSync(outJsonPath, JSON.stringify(productsList, null, 2), 'utf8');
console.log(
  `  ✅ Tersimpan: ${outJsonPath} (${(fs.statSync(outJsonPath).size / (1024 * 1024)).toFixed(2)} MB)`
);

// 3. Injeksi ke SQLite lokal / LAN Server jika tersedia
console.log('\n[3/4] Injeksi ke SQLite Lokal / LAN Server...');
try {
  const { DatabaseSync } = require('node:sqlite');
  const possibleDbPaths = [
    path.join(os.homedir(), '.config', 'ketoko-pos', 'ketoko_central.sqlite'),
    path.join(os.homedir(), 'AppData', 'Roaming', 'ketoko-pos', 'ketoko_central.sqlite'),
    path.join(__dirname, '..', 'ketoko_central.sqlite'),
    path.join(__dirname, '..', 'ketoko_lan_database.sqlite'),
    path.join(__dirname, '..', 'electron', 'ketoko_central.sqlite')
  ];

  for (const dbPath of possibleDbPaths) {
    if (!fs.existsSync(dbPath)) continue;
    try {
      const sDb = new DatabaseSync(dbPath);
      const pInfo = sDb.prepare('PRAGMA table_info(products)').all();
      if (!pInfo || pInfo.length === 0) {
        sDb.close();
        continue;
      }
      const pCols = pInfo.map((c) => c.name);
      if (!pCols.includes('store_id')) {
        sDb.exec("ALTER TABLE products ADD COLUMN store_id TEXT DEFAULT 'store-01';");
      }

      const stmt = sDb.prepare(`
        INSERT INTO products (
          id, barcode, name, category, buy_price, retail_price,
          wholesale_price, min_wholesale_qty, stock, unit, rack_location,
          min_stock_alert, store_id, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          barcode = excluded.barcode,
          name = excluded.name,
          category = excluded.category,
          buy_price = excluded.buy_price,
          retail_price = excluded.retail_price,
          wholesale_price = excluded.wholesale_price,
          min_wholesale_qty = excluded.min_wholesale_qty,
          stock = excluded.stock,
          unit = excluded.unit,
          rack_location = excluded.rack_location,
          store_id = excluded.store_id,
          updated_at = excluded.updated_at
      `);

      sDb.exec('BEGIN TRANSACTION;');
      for (const p of productsList) {
        stmt.run(
          p.id,
          p.barcode,
          p.name,
          p.category,
          p.buy_price,
          p.retail_price,
          p.wholesale_price,
          p.min_wholesale_qty,
          0,
          p.unit,
          p.rack_location,
          p.min_stock_alert,
          STORE_ID,
          p.updated_at
        );
      }
      sDb.exec('COMMIT;');
      sDb.close();
      console.log(`  ✅ Berhasil menyimpan ${productsList.length.toLocaleString('id-ID')} produk ke SQLite: ${path.basename(dbPath)}`);
    } catch (innerErr) {
      console.warn(`  ⚠️ Lewati SQLite ${path.basename(dbPath)}:`, innerErr.message);
    }
  }
} catch (err) {
  console.warn('  ⚠️ Modul node:sqlite tidak aktif:', err.message);
}

// 4. Sinkronisasi ke Supabase Cloud bila tersedia & aktif
const envPath = path.join(__dirname, '..', '.env');
let supabaseUrl = process.env.VITE_SUPABASE_URL || '';
let supabaseKey = process.env.VITE_SUPABASE_ANON_KEY || '';
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const l of lines) {
    if (l.startsWith('VITE_SUPABASE_URL=')) supabaseUrl = l.split('=')[1].trim();
    if (l.startsWith('VITE_SUPABASE_ANON_KEY=')) supabaseKey = l.split('=')[1].trim();
  }
}

(async () => {
  if (supabaseUrl && supabaseKey) {
    console.log('\n[4/4] Sinkronisasi ke Supabase Cloud:', supabaseUrl);
    try {
      const { createClient } = require('@supabase/supabase-js');
      const supabase = createClient(supabaseUrl, supabaseKey, {
        auth: { persistSession: false },
        global: {
          fetch: (url, opts) => {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 6000);
            return fetch(url, { ...opts, signal: ctrl.signal }).finally(() => clearTimeout(timer));
          }
        }
      });

      const batchSize = 250;
      let uploaded = 0;
      let cloudSkippedReason = null;

      for (let i = 0; i < productsList.length; i += batchSize) {
        const chunk = productsList.slice(i, i + batchSize).map((p) => ({
          id: p.id,
          store_id: STORE_ID,
          barcode: p.barcode,
          name: p.name,
          category: p.category,
          buy_price: p.buy_price,
          retail_price: p.retail_price,
          wholesale_price: p.wholesale_price,
          stock: 0,
          unit: p.unit,
          rack_location: p.rack_location,
          image_url: '',
          updated_at: p.updated_at
        }));

        const { error } = await supabase.from('products').upsert(chunk, { onConflict: 'id' });
        if (error) {
          cloudSkippedReason = error.message || JSON.stringify(error);
          break;
        }
        uploaded += chunk.length;
        process.stdout.write(
          `\r  -> Terunggah ke Supabase: ${uploaded.toLocaleString('id-ID')} / ${productsList.length.toLocaleString('id-ID')}`
        );
      }

      if (cloudSkippedReason) {
        console.log(`\n  ℹ️ Catatan Supabase Cloud: ${cloudSkippedReason}`);
        console.log('  ✅ Produk tetap 100% aktif via seed otomatis public/data/evsagrosir_products.json & IndexedDB/SQLite.');
      } else {
        console.log('\n  ✅ Seluruh produk berhasil diunggah ke Supabase Cloud!');
      }
    } catch (err) {
      console.warn('  ℹ️ Supabase sync dilewati:', err.message);
    }
  }

  console.log('\n========================================================');
  console.log(`  SELESAI: ${productsList.length.toLocaleString('id-ID')} PRODUK EVSA GROSIR (STOK = 0) SIAP!`);
  console.log('========================================================');
})();
