-- ==============================================================================
-- KETOKO POS — SUPABASE DATABASE SCHEMA
-- Arsitektur Hybrid: Sinkronisasi Cloud untuk Transaksi, Master Barang & Mitra
-- ==============================================================================

-- 1. EXTENSIONS
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 2. TABEL PROFIL & PENGATURAN TOKO
CREATE TABLE IF NOT EXISTS store_settings (
    id TEXT PRIMARY KEY DEFAULT 'default',
    store_id TEXT NOT NULL DEFAULT 'store-01',
    name TEXT NOT NULL DEFAULT 'Ketoko POS',
    branch_name TEXT DEFAULT 'Cabang Samarinda (BR-01)',
    tagline TEXT DEFAULT 'Solusi Belanja Hemat, Cepat & Terlengkap',
    address TEXT DEFAULT 'Jl. Pahlawan No. 45, Samarinda, Kalimantan Timur',
    phone TEXT DEFAULT '0812-3456-7890',
    npwp TEXT DEFAULT '01.234.567.8-721.000',
    footer_message TEXT DEFAULT 'Terima kasih atas kunjungan Anda!',
    logo_base64 TEXT,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_store_settings_store_id ON store_settings(store_id);

-- 3. TABEL MASTER PRODUK (MULTI-TENANT DENGAN STORE_ID)
CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    barcode TEXT,
    name TEXT NOT NULL,
    category TEXT DEFAULT 'Kebutuhan Umum',
    buy_price NUMERIC(15, 2) DEFAULT 0,
    retail_price NUMERIC(15, 2) DEFAULT 0,
    wholesale_price NUMERIC(15, 2) DEFAULT 0,
    stock INTEGER DEFAULT 0,
    unit TEXT DEFAULT 'Pcs',
    rack_location TEXT DEFAULT 'Rak Utama',
    image_url TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- Indeks Pencarian Cepat Produk di Cloud
CREATE INDEX IF NOT EXISTS idx_products_store_id ON products(store_id);
CREATE INDEX IF NOT EXISTS idx_products_barcode ON products(barcode);
CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
CREATE INDEX IF NOT EXISTS idx_products_updated_at ON products(updated_at);

-- 4. TABEL PELANGGAN (CUSTOMERS)
CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    store_name TEXT DEFAULT 'Cabang Utama',
    access_scope TEXT DEFAULT 'HOME_ONLY', -- 'HOME_ONLY' | 'ALL_STORES'
    code TEXT,
    name TEXT NOT NULL,
    phone TEXT,
    address TEXT,
    type TEXT DEFAULT 'RETAIL', -- 'RETAIL' | 'MEMBER' | 'WHOLESALE'
    credit_limit NUMERIC(15, 2) DEFAULT 0,
    current_debt NUMERIC(15, 2) DEFAULT 0,
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
ALTER TABLE customers ADD COLUMN IF NOT EXISTS store_name TEXT DEFAULT 'Cabang Utama';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS access_scope TEXT DEFAULT 'HOME_ONLY';
ALTER TABLE customers ADD COLUMN IF NOT EXISTS notes TEXT;
CREATE INDEX IF NOT EXISTS idx_customers_store_id ON customers(store_id);
CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone);
CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name);

-- 5. TABEL SUPPLIER
CREATE TABLE IF NOT EXISTS suppliers (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    code TEXT,
    name TEXT NOT NULL,
    contact_person TEXT,
    phone TEXT,
    address TEXT,
    current_payable NUMERIC(15, 2) DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_suppliers_store_id ON suppliers(store_id);
CREATE INDEX IF NOT EXISTS idx_suppliers_name ON suppliers(name);

-- 6. TABEL TRANSAKSI KASIR (HEADER)
CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    receipt_number TEXT NOT NULL,
    branch_id TEXT DEFAULT 'BR-01',
    cashier_id TEXT,
    cashier_name TEXT,
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT,
    subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
    discount_amount NUMERIC(15, 2) DEFAULT 0,
    tax_amount NUMERIC(15, 2) DEFAULT 0,
    grand_total NUMERIC(15, 2) NOT NULL DEFAULT 0,
    cash_given NUMERIC(15, 2) DEFAULT 0,
    change_due NUMERIC(15, 2) DEFAULT 0,
    payment_method TEXT DEFAULT 'CASH', -- 'CASH' | 'QRIS' | 'TRANSFER' | 'DEBT'
    payment_status TEXT DEFAULT 'PAID',  -- 'PAID' | 'PARTIAL' | 'UNPAID'
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_transactions_store_id ON transactions(store_id);
CREATE INDEX IF NOT EXISTS idx_transactions_receipt_number ON transactions(receipt_number);
CREATE INDEX IF NOT EXISTS idx_transactions_created_at ON transactions(created_at);
CREATE INDEX IF NOT EXISTS idx_transactions_payment_method ON transactions(payment_method);
CREATE INDEX IF NOT EXISTS idx_transactions_customer_id ON transactions(customer_id);

-- 7. TABEL ITEM TRANSAKSI (DETAIL PENJUALAN)
CREATE TABLE IF NOT EXISTS transaction_items (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_id TEXT NOT NULL DEFAULT 'store-01',
    transaction_id TEXT NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL,
    product_name TEXT NOT NULL,
    barcode TEXT,
    qty INTEGER NOT NULL DEFAULT 1,
    unit TEXT DEFAULT 'Pcs',
    cost_price NUMERIC(15, 2) DEFAULT 0,
    unit_price NUMERIC(15, 2) NOT NULL DEFAULT 0,
    subtotal NUMERIC(15, 2) NOT NULL DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_trx_items_store_id ON transaction_items(store_id);
CREATE INDEX IF NOT EXISTS idx_trx_items_transaction_id ON transaction_items(transaction_id);
CREATE INDEX IF NOT EXISTS idx_trx_items_product_id ON transaction_items(product_id);

-- 8. TABEL HUTANG KE SUPPLIER (DEBTS / ACCOUNTS PAYABLE)
CREATE TABLE IF NOT EXISTS debts (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    supplier_id TEXT REFERENCES suppliers(id) ON DELETE SET NULL,
    supplier_name TEXT NOT NULL,
    invoice_number TEXT,
    amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
    paid_amount NUMERIC(15, 2) DEFAULT 0,
    due_date DATE,
    status TEXT DEFAULT 'UNPAID', -- 'UNPAID' | 'PARTIAL' | 'PAID'
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_debts_store_id ON debts(store_id);
CREATE INDEX IF NOT EXISTS idx_debts_supplier_id ON debts(supplier_id);
CREATE INDEX IF NOT EXISTS idx_debts_due_date ON debts(due_date);
CREATE INDEX IF NOT EXISTS idx_debts_status ON debts(status);

-- 9. TABEL PIUTANG PELANGGAN (RECEIVABLES / ACCOUNTS RECEIVABLE)
CREATE TABLE IF NOT EXISTS receivables (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    transaction_id TEXT REFERENCES transactions(id) ON DELETE SET NULL,
    receipt_number TEXT,
    amount NUMERIC(15, 2) NOT NULL DEFAULT 0,
    paid_amount NUMERIC(15, 2) DEFAULT 0,
    due_date DATE,
    status TEXT DEFAULT 'UNPAID', -- 'UNPAID' | 'PARTIAL' | 'PAID'
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_receivables_store_id ON receivables(store_id);
CREATE INDEX IF NOT EXISTS idx_receivables_customer_id ON receivables(customer_id);
CREATE INDEX IF NOT EXISTS idx_receivables_due_date ON receivables(due_date);
CREATE INDEX IF NOT EXISTS idx_receivables_status ON receivables(status);

-- 9.b TABEL PEMBELIAN BARANG (PURCHASES / RESTOCK FAKTUR SUPPLIER)
CREATE TABLE IF NOT EXISTS purchases (
    id TEXT PRIMARY KEY,
    store_id TEXT NOT NULL DEFAULT 'store-01',
    invoice_number TEXT NOT NULL,
    supplier_id TEXT,
    supplier_name TEXT NOT NULL,
    date TEXT NOT NULL,
    payment_type TEXT DEFAULT 'CASH',
    due_date TEXT,
    subtotal NUMERIC(15, 2) DEFAULT 0,
    discount NUMERIC(15, 2) DEFAULT 0,
    total NUMERIC(15, 2) NOT NULL DEFAULT 0,
    status TEXT DEFAULT 'RECEIVED',
    cashier_name TEXT,
    notes TEXT,
    items JSONB DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_purchases_store_id ON purchases(store_id);
CREATE INDEX IF NOT EXISTS idx_purchases_created_at ON purchases(created_at);

-- 10. TABEL AUDIT LOG SINKRONISASI (SYNC_LOGS)
CREATE TABLE IF NOT EXISTS sync_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    store_id TEXT NOT NULL DEFAULT 'store-01',
    branch_id TEXT DEFAULT 'BR-01',
    device_id TEXT,
    operation_type TEXT NOT NULL, -- 'PUSH_TRANSACTIONS' | 'PULL_CATALOG' | 'MANUAL_SYNC'
    synced_records_count INTEGER DEFAULT 0,
    status TEXT DEFAULT 'SUCCESS', -- 'SUCCESS' | 'PARTIAL' | 'FAILED'
    error_message TEXT,
    synced_at TIMESTAMP WITH TIME ZONE DEFAULT timezone('utc'::text, now()) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_logs_store_id ON sync_logs(store_id);
CREATE INDEX IF NOT EXISTS idx_sync_logs_synced_at ON sync_logs(synced_at);
CREATE INDEX IF NOT EXISTS idx_sync_logs_op_type ON sync_logs(operation_type, synced_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_store_name ON products(store_id, name);

-- 11. ROW LEVEL SECURITY (RLS) POLICIES
ALTER TABLE store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE transaction_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE debts ENABLE ROW LEVEL SECURITY;
ALTER TABLE receivables ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE sync_logs ENABLE ROW LEVEL SECURITY;

-- Kebijakan akses Anon / Public untuk POS Client
CREATE POLICY "Allow public read/write store_settings" ON store_settings FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write products" ON products FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write customers" ON customers FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write suppliers" ON suppliers FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write transactions" ON transactions FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write transaction_items" ON transaction_items FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write debts" ON debts FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write receivables" ON receivables FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write purchases" ON purchases FOR ALL USING (true) WITH CHECK (true);
CREATE POLICY "Allow public read/write sync_logs" ON sync_logs FOR ALL USING (true) WITH CHECK (true);

-- 12. PENTING: JANGAN AKTIFKAN TRIGGER AUTO DEDUCT STOCK DI SUPABASE
-- Pengurangan stok barang sudah dikelola dan dihitung secara terpusat dan akurat
-- di level aplikasi POS (IndexedDB & LAN Server). Mengaktifkan trigger INSERT di Supabase
-- menyebabkan double-deduction (stok berkurang 2x) dan stok terpotong berkali-kali saat antrean sync retry.
DROP TRIGGER IF EXISTS trg_deduct_stock ON transaction_items;
DROP FUNCTION IF EXISTS deduct_product_stock_on_sale();

-- ==============================================================================
-- 13. CLOUDFLARE WORKER & TELEGRAM KEEP-ALIVE (ANTI-PAUSE SUPABASE FREE TIER)
-- Menjaga project Supabase tetap aktif 24/7 dan mengirim laporan ke Telegram
-- ==============================================================================
CREATE TABLE IF NOT EXISTS public.app_configurations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    key_name TEXT NOT NULL UNIQUE,
    last_sync_timestamp TIMESTAMPTZ NOT NULL DEFAULT now(),
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE public.app_configurations ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Allow public read/write app_configurations" ON public.app_configurations FOR ALL USING (true) WITH CHECK (true);

DROP FUNCTION IF EXISTS public.sync_application_data();

CREATE OR REPLACE FUNCTION public.sync_application_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    affected_rows integer;
    db_size_bytes bigint;
    db_size_mb numeric;
    quota_mb numeric := 500.0;
    percent_used numeric;
BEGIN
    BEGIN
        SELECT pg_database_size(current_database()) INTO db_size_bytes;
        db_size_mb := ROUND((db_size_bytes::numeric / (1024 * 1024)), 2);
        percent_used := ROUND((db_size_mb / quota_mb) * 100, 1);
    EXCEPTION WHEN OTHERS THEN
        db_size_mb := 0;
        percent_used := 0;
    END;

    INSERT INTO public.app_configurations (
        key_name,
        last_sync_timestamp,
        metadata
    )
    VALUES (
        'system_sync_service',
        now(),
        jsonb_build_object(
            'service', 'supabase_sync_worker',
            'version', '2.1.0',
            'last_status', 'success',
            'db_size_mb', db_size_mb,
            'percent_used', percent_used
        )
    )
    ON CONFLICT (key_name) DO UPDATE
    SET last_sync_timestamp = excluded.last_sync_timestamp,
        metadata = coalesce(public.app_configurations.metadata, '{}'::jsonb)
            || excluded.metadata;

    GET DIAGNOSTICS affected_rows = row_count;

    RETURN jsonb_build_object(
        'status', 'synchronized',
        'timestamp', now(),
        'affected_rows', affected_rows,
        'version', '2.1.0',
        'db_size_mb', db_size_mb,
        'quota_mb', quota_mb,
        'percent_used', percent_used
    );
END;
$$;

REVOKE ALL ON FUNCTION public.sync_application_data() FROM public;
GRANT EXECUTE ON FUNCTION public.sync_application_data() TO anon, authenticated;
