export interface ProductUnitConversion {
  unit: string;
  factor: number; // Isi per 1 satuan konversi dalam satuan dasar (misal 1 Dus = 40 Pcs -> factor = 40)
  retail_price: number;
  wholesale_price?: number;
  barcode?: string;
}

export interface Product {
  id: string;
  barcode: string;
  name: string;
  category: string;
  buy_price: number;
  retail_price: number;
  wholesale_price: number;
  min_wholesale_qty: number;
  stock: number;
  unit: string;
  unit_conversions?: ProductUnitConversion[];
  rack_location: string;
  min_stock_alert: number;
  image_url?: string;
  badge_type?: string;
  discount_percent?: number;
  weight_label?: string;
  rating?: number;
  store_id?: string;
  updated_at?: string;
}

export interface CartItem {
  product_id: string;
  product_name: string;
  barcode: string;
  buy_price: number;
  retail_price: number;
  wholesale_price: number;
  min_wholesale_qty: number;
  stock: number;
  unit: string;
  base_unit?: string;
  base_retail_price?: number;
  base_wholesale_price?: number;
  unit_factor?: number; // Jumlah satuan dasar yang dipotong dari stok per 1 qty satuan terpilih
  unit_conversions?: ProductUnitConversion[];
  qty: number;
  price_applied: number;
  is_wholesale: boolean;
  subtotal_item: number;
}

export interface TransactionItem {
  product_id: string;
  product_name: string;
  barcode?: string;
  unit?: string;
  unit_factor?: number;
  qty: number;
  buy_price?: number;
  price_applied: number;
  is_wholesale: boolean;
  subtotal_item: number;
}

export interface Transaction {
  id: string;
  receipt_number: string;
  cashier_id: string;
  cashier_name?: string;
  store_id?: string;
  branch_id?: string;
  member_id?: string;
  member_code?: string;
  member_afdeling?: string;
  member_unit?: string;
  member_balance_before?: number;
  member_remaining_balance?: number;
  items: TransactionItem[];
  subtotal: number;
  discount_amount: number;
  tax_amount: number;
  grand_total: number;
  payment_method: 'CASH' | 'QRIS' | 'DEBIT' | 'TRANSFER' | 'TEMPO' | 'SALDO';
  cash_given: number;
  change_returned: number;
  customer_name?: string;
  due_date?: string;
  notes?: string;
  shift?: 'PAGI' | 'SORE';
  created_at: string;
  synced: boolean;
  synced_at?: string;
}

export interface User {
  id: string;
  username?: string;
  name: string;
  password?: string;
  role: 'SUPERADMIN' | 'ADMIN' | 'CASHIER' | 'MANAGER';
  branch_id: string;
  store_id?: string;
  token?: string;
}

export interface AuthResponse {
  status: 'success' | 'error';
  message?: string;
  data?: {
    user: User;
    token: string;
  };
}

export interface SyncResponse {
  status: 'success' | 'partial' | 'error';
  synced_count?: number;
  synced_ids?: string[];
  failed_ids?: string[];
  timestamp?: string;
  conflicts?: Array<{
    transaction_id: string;
    reason: string;
  }>;
}

export type SyncBatchResponse = SyncResponse;

export interface SyncBatchPayload {
  branch_id?: string;
  transactions: Transaction[];
}

export interface CatalogResponse {
  status: 'success' | 'error';
  timestamp: string;
  data: Product[];
}

export type ProductSyncResponse = CatalogResponse;

export interface OperationalExpense {
  id: string;
  category: 'OPERASIONAL' | 'GAJI' | 'LISTRIK_AIR' | 'SEWA' | 'PERLENGKAPAN' | 'LAINNYA';
  title: string;
  amount: number;
  date: string;
  notes?: string;
}

// 1. Pelanggan & Supplier
export interface Customer {
  id: string;
  code: string; // e.g. "PLG-001"
  name: string;
  phone: string;
  address: string;
  store_id?: string;
  store_name?: string;
  access_scope?: 'HOME_ONLY' | 'ALL_STORES';
  type?: 'RETAIL' | 'WHOLESALE' | 'MEMBER' | 'KARYAWAN';
  credit_limit?: number;
  current_receivable?: number;
  current_debt?: number;
  deposit_balance?: number; // Saldo Simpanan / Deposit Anggota Terpusat (Karyawan maks Rp 2.000.000)
  monthly_allowance?: number; // Plafon Saldo Karyawan Bulanan (maks Rp 2.000.000, reset tiap tgl 1)
  last_allowance_reset?: string; // Format "YYYY-MM" (misal "2026-11")
  unit_profile?: string; // Unit kebun/pabrik, misal "MSL INTI-1", "MSL PLASMA MUNGGU", "MSL MILL-1"
  afdeling?: string; // Afdeling / Divisi, misal "A".."L", "UMUM", "MUNGGU", "TOYU", "TUALAN", "MILL"
  job_code?: string; // Jabatan karyawan, misal "MANDOR PANEN", "PEMANEN", "SATPAM"
  emp_status?: string; // Status kepegawaian, misal "KT", "KK", "KP"
  discount_percent?: number; // Persentase diskon member (misal 5 untuk 5%)
  pin_hash?: string; // SHA-256 hash PIN portal karyawan (disimpan juga dalam tag [PIN:hash] di address)
  is_card_blocked?: boolean; // Status kartu fisik diblokir/hilang (disimpan juga dalam tag [STATUS:BLOCKED] di address)
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface MemberDepositMutation {
  id: string;
  customer_id: string;
  customer_name?: string;
  customer_code?: string;
  type: 'TOPUP' | 'PAYMENT' | 'REFUND' | 'ADJUSTMENT' | 'MONTHLY_RESET';
  amount: number;
  balance_before: number;
  balance_after: number;
  payment_method?: 'CASH' | 'TRANSFER' | 'QRIS' | 'DEBIT' | 'SYSTEM';
  store_id: string;
  store_name?: string;
  cashier_id?: string;
  cashier_name?: string;
  receipt_number?: string;
  notes?: string;
  created_at: string;
}

export interface Supplier {
  id: string;
  code: string; // e.g. "SUP-001"
  name: string;
  sales_contact: string;
  phone: string;
  address: string;
  store_id?: string;
  payment_term_days?: number; // e.g. 14 or 30 days
  current_debt?: number;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

// 2. Hutang & Piutang
export interface DebtItem {
  id: string;
  store_id?: string;
  supplier_id: string;
  supplier_code?: string;
  supplier_name: string;
  invoice_number: string;
  invoice_date?: string;
  transaction_date?: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  due_date: string; // YYYY-MM-DD
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
  created_at?: string;
  notes?: string;
}

export type DebtRecord = DebtItem;

export interface ReceivableItem {
  id: string;
  store_id?: string;
  customer_id: string;
  customer_code?: string;
  customer_name: string;
  receipt_number: string;
  transaction_id?: string;
  invoice_date?: string;
  transaction_date?: string;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  due_date: string; // YYYY-MM-DD
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
  created_at?: string;
  notes?: string;
}

export type ReceivableRecord = ReceivableItem;

// 3. Pembelian & Retur
export interface PurchaseItem {
  product_id: string;
  product_name: string;
  barcode?: string;
  buy_price: number;
  qty: number;
  subtotal: number;
}

export interface PurchaseRecord {
  id: string;
  store_id?: string;
  invoice_number: string;
  supplier_id: string;
  supplier_name: string;
  date: string; // YYYY-MM-DD
  payment_type: 'CASH' | 'TEMPO';
  due_date?: string;
  items: PurchaseItem[];
  subtotal?: number;
  discount?: number;
  total: number;
  status?: string;
  cashier_name?: string;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export type Purchase = PurchaseRecord;

export interface PurchaseReturn {
  id: string;
  return_number: string;
  invoice_number?: string;
  purchase_invoice?: string;
  supplier_id: string;
  supplier_name: string;
  date: string;
  items: {
    product_id: string;
    product_name: string;
    qty: number;
    buy_price?: number;
    price?: number;
    subtotal: number;
    reason: string;
  }[];
  total_return: number;
  action: 'POTONG_HUTANG' | 'KEMBALI_TUNAI';
  created_at?: string;
}

export interface SalesReturn {
  id: string;
  return_number: string;
  receipt_number: string;
  customer_name: string;
  date: string;
  items: {
    product_id: string;
    product_name: string;
    qty: number;
    price?: number;
    buy_price?: number;
    subtotal: number;
    reason: string;
  }[];
  total_refund: number;
  refund_method: 'CASH' | 'POTONG_PIUTANG';
  created_at?: string;
}

// 4. Mutasi Item Masuk / Keluar & Stok Opname
export interface StockMovement {
  id: string;
  type: 'IN' | 'OUT' | 'OPNAME';
  product_id: string;
  product_name: string;
  barcode: string;
  qty: number;
  previous_stock?: number;
  current_stock: number;
  reason_category: 'BONUS_SALES' | 'SAMPLE' | 'HADIAH_ORANG' | 'RUSAK' | 'EXPIRED' | 'OPNAME_ADJUSTMENT' | 'LAINNYA';
  notes?: string;
  date: string;
  created_by?: string;
  created_at?: string;
}

// 5. Store Profile
export interface StoreProfile {
  name: string;
  pos_title?: string;
  branch_name?: string;
  tagline: string;
  address: string;
  city?: string;
  phone: string;
  npwp?: string;
  footer_message: string;
  logo_base64?: string;
  tax_rate?: number;
}

