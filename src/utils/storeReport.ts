/**
 * storeReport.ts — Rumus laporan toko (dipakai Dashboard Gabungan EVSA).
 *
 * Rumus di sini SAMA PERSIS dengan yang dipakai FullReportsCenterModal
 * (totalGrossRevenue, totalNetRevenue, totalCOGS/HPP, laba kotor, produk
 * terlaris). Jangan ubah rumus di sini tanpa mengubah FullReportsCenter
 * juga — satu sumber kebenaran untuk laporan.
 *
 * Semua angka dari Supabase/Dexie di-Normalisasi pakai Number() karena
 * kolom NUMERIC bisa datang sebagai string.
 */
import type { Product, Transaction, TransactionItem } from '../types';

/** Dua toko EVSA yang digabung di dashboard owner. */
export const EVSA_STORE_IDS = ['store-evsagrosir', 'store-evsamarket'] as const;
export type EvsaStoreId = (typeof EVSA_STORE_IDS)[number];

export const EVSA_STORES: { id: EvsaStoreId; name: string; short: string; address: string }[] = [
  { id: 'store-evsagrosir', name: 'TOKO EVSA GROSIR', short: 'EVSA Grosir', address: 'Jln. Sri Bangun Rt.19 Kec. Kota Bangun' },
  { id: 'store-evsamarket', name: 'EVSA MARKET', short: 'EVSA Market', address: 'Jln. Kihajar Dewantara Rt.11 no.60 Kec. Kota Bangun' },
];

export type EvsaPeriod = 'today' | '7days' | '30days' | 'month';

export const EVSA_PERIOD_LABELS: Record<EvsaPeriod, string> = {
  today: 'Hari Ini',
  '7days': '7 Hari Terakhir',
  '30days': '30 Hari Terakhir',
  month: 'Bulan Ini',
};

const getLocalDateKey = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

const parseLocalDateStart = (yyyyMmDd: string): Date => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  if (!y || !m || !d) return new Date(0);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
};

const parseLocalDateEnd = (yyyyMmDd: string): Date => {
  const [y, m, d] = yyyyMmDd.split('-').map(Number);
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d, 23, 59, 59, 999);
};

/** Batas tanggal lokal untuk satu periode (inklusif). */
export function getPeriodRange(period: EvsaPeriod): { start: Date; end: Date; label: string } {
  const now = new Date();
  const todayEnd = parseLocalDateEnd(getLocalDateKey(now));
  if (period === 'today') {
    return { start: parseLocalDateStart(getLocalDateKey(now)), end: todayEnd, label: 'Hari Ini' };
  }
  if (period === '7days') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
    return { start, end: todayEnd, label: '7 Hari Terakhir' };
  }
  if (period === '30days') {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29, 0, 0, 0, 0);
    return { start, end: todayEnd, label: '30 Hari Terakhir' };
  }
  const firstDay = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  return { start: firstDay, end: todayEnd, label: 'Bulan Ini' };
}

export interface RankedProduct {
  productId: string;
  name: string;
  category: string;
  qty: number;
  totalSales: number;
  totalCost: number;
  profit: number;
}

export interface DailyPoint {
  key: string;
  label: string;
  total: number;
  trxCount: number;
}

export interface StoreMetrics {
  storeId: string;
  totalTrx: number;
  totalGrossRevenue: number;
  totalDiscount: number;
  totalNetRevenue: number;
  totalTax: number;
  totalItems: number;
  totalCOGS: number;
  grossProfit: number;
  grossProfitMarginPercent: number;
  avgPerTrx: number;
  rankedProducts: RankedProduct[];
  dailyTrend: DailyPoint[];
  totalStockQty: number;
  totalInventoryAssetValue: number;
  totalRetailAssetValue: number;
  criticalStockCount: number;
  outOfStockCount: number;
}

const emptyMetrics = (storeId: string): StoreMetrics => ({
  storeId,
  totalTrx: 0,
  totalGrossRevenue: 0,
  totalDiscount: 0,
  totalNetRevenue: 0,
  totalTax: 0,
  totalItems: 0,
  totalCOGS: 0,
  grossProfit: 0,
  grossProfitMarginPercent: 0,
  avgPerTrx: 0,
  rankedProducts: [],
  dailyTrend: [],
  totalStockQty: 0,
  totalInventoryAssetValue: 0,
  totalRetailAssetValue: 0,
  criticalStockCount: 0,
  outOfStockCount: 0,
});

/**
 * Hitung metrik satu toko dari transaksi + produk pada rentang tanggal.
 * Rumus identik dengan FullReportsCenterModal.metrics.
 */
export function computeStoreMetrics(
  allTransactions: Transaction[],
  allProducts: Product[],
  storeId: string,
  start: Date,
  end: Date
): StoreMetrics {
  const transactions = allTransactions.filter((t) => {
    if (t.store_id && t.store_id !== storeId) return false;
    if (!t.store_id && storeId !== 'store-01') return false;
    const tDate = new Date(t.created_at);
    return tDate >= start && tDate <= end;
  });
  const products = allProducts.filter((p) => {
    if (p.store_id && p.store_id !== storeId) return false;
    if (!p.store_id && storeId !== 'store-01') return false;
    return true;
  });

  if (transactions.length === 0 && products.length === 0) {
    return emptyMetrics(storeId);
  }

  const productMap = new Map<string, Product>();
  products.forEach((p) => productMap.set(p.id, p));

  let totalGrossRevenue = 0;
  let totalDiscount = 0;
  let totalNetRevenue = 0;
  let totalTax = 0;
  let totalItems = 0;
  let totalCOGS = 0;

  const productSalesMap = new Map<string, { name: string; category: string; qty: number; totalSales: number; totalCost: number }>();
  const dailyMap = new Map<string, { total: number; trxCount: number }>();

  transactions.forEach((trx) => {
    const items = Array.isArray(trx.items) ? trx.items : [];
    const itemsSum = items.reduce(
      (s, it) => s + (Number(it.subtotal_item) || (Number(it.price_applied) || 0) * (Number(it.qty) || 1)),
      0
    );
    const effSubtotal = Number(trx.subtotal) > 0 ? Number(trx.subtotal) : itemsSum;
    const effGrandTotal =
      Number(trx.grand_total) > 0
        ? Number(trx.grand_total)
        : Math.max(0, effSubtotal - (Number(trx.discount_amount) || 0) + (Number(trx.tax_amount) || 0));

    totalGrossRevenue += effSubtotal;
    totalDiscount += Number(trx.discount_amount) || 0;
    totalNetRevenue += effGrandTotal;
    totalTax += Number(trx.tax_amount) || 0;

    const dayKey = getLocalDateKey(new Date(trx.created_at));
    const curDay = dailyMap.get(dayKey) || { total: 0, trxCount: 0 };
    curDay.total += effGrandTotal;
    curDay.trxCount += 1;
    dailyMap.set(dayKey, curDay);

    items.forEach((item: TransactionItem) => {
      const qty = Number(item.qty) || 0;
      totalItems += qty;
      const prod = productMap.get(item.product_id);
      const buyPrice = prod ? Number(prod.buy_price) || 0 : Number(item.buy_price) || (Number(item.price_applied) || 0) * 0.7;
      const itemCOGS = buyPrice * qty;
      totalCOGS += itemCOGS;

      const curProd = productSalesMap.get(item.product_id) || {
        name: prod ? prod.name : item.product_name || '-',
        category: prod ? prod.category : 'Umum',
        qty: 0,
        totalSales: 0,
        totalCost: 0,
      };
      curProd.qty += qty;
      curProd.totalSales += Number(item.subtotal_item) || 0;
      curProd.totalCost += itemCOGS;
      productSalesMap.set(item.product_id, curProd);
    });
  });

  const grossProfit = totalNetRevenue - totalCOGS;
  const grossProfitMarginPercent = totalNetRevenue > 0 ? (grossProfit / totalNetRevenue) * 100 : 0;

  const rankedProducts: RankedProduct[] = Array.from(productSalesMap.entries())
    .map(([productId, data]) => ({
      productId,
      name: data.name,
      category: data.category,
      qty: data.qty,
      totalSales: data.totalSales,
      totalCost: data.totalCost,
      profit: data.totalSales - data.totalCost,
    }))
    .sort((a, b) => b.qty - a.qty);

  // Tren harian: isi semua hari dalam rentang (0 bila tidak ada transaksi)
  const dailyTrend: DailyPoint[] = [];
  const cursor = new Date(start.getFullYear(), start.getMonth(), start.getDate(), 0, 0, 0, 0);
  const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate(), 0, 0, 0, 0);
  while (cursor <= endDay) {
    const key = getLocalDateKey(cursor);
    const day = dailyMap.get(key) || { total: 0, trxCount: 0 };
    dailyTrend.push({
      key,
      label: cursor.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }),
      total: day.total,
      trxCount: day.trxCount,
    });
    cursor.setDate(cursor.getDate() + 1);
  }

  let totalStockQty = 0;
  let totalInventoryAssetValue = 0;
  let totalRetailAssetValue = 0;
  let criticalStockCount = 0;
  let outOfStockCount = 0;
  products.forEach((p) => {
    const stock = Number(p.stock) || 0;
    totalStockQty += stock;
    totalInventoryAssetValue += stock * (Number(p.buy_price) || 0);
    totalRetailAssetValue += stock * (Number(p.retail_price) || 0);
    if (stock <= (Number(p.min_stock_alert) || 0)) criticalStockCount++;
    if (stock <= 0) outOfStockCount++;
  });

  return {
    storeId,
    totalTrx: transactions.length,
    totalGrossRevenue,
    totalDiscount,
    totalNetRevenue,
    totalTax,
    totalItems,
    totalCOGS,
    grossProfit,
    grossProfitMarginPercent,
    avgPerTrx: transactions.length > 0 ? totalNetRevenue / transactions.length : 0,
    rankedProducts,
    dailyTrend,
    totalStockQty,
    totalInventoryAssetValue,
    totalRetailAssetValue,
    criticalStockCount,
    outOfStockCount,
  };
}

/** Gabungkan metrik 2 toko menjadi metrik gabungan (jumlah langsung). */
export function combineMetrics(a: StoreMetrics, b: StoreMetrics): StoreMetrics {
  const productMap = new Map<string, RankedProduct>();
  [...a.rankedProducts, ...b.rankedProducts].forEach((p) => {
    const cur = productMap.get(p.productId) || { ...p, qty: 0, totalSales: 0, totalCost: 0, profit: 0 };
    cur.qty += p.qty;
    cur.totalSales += p.totalSales;
    cur.totalCost += p.totalCost;
    cur.profit += p.profit;
    productMap.set(p.productId, cur);
  });

  const dayMap = new Map<string, DailyPoint>();
  [...a.dailyTrend, ...b.dailyTrend].forEach((d) => {
    const cur = dayMap.get(d.key) || { key: d.key, label: d.label, total: 0, trxCount: 0 };
    cur.total += d.total;
    cur.trxCount += d.trxCount;
    dayMap.set(d.key, cur);
  });

  const totalNetRevenue = a.totalNetRevenue + b.totalNetRevenue;
  const totalCOGS = a.totalCOGS + b.totalCOGS;
  const grossProfit = totalNetRevenue - totalCOGS;
  const totalTrx = a.totalTrx + b.totalTrx;

  return {
    storeId: 'evsa-combined',
    totalTrx,
    totalGrossRevenue: a.totalGrossRevenue + b.totalGrossRevenue,
    totalDiscount: a.totalDiscount + b.totalDiscount,
    totalNetRevenue,
    totalTax: a.totalTax + b.totalTax,
    totalItems: a.totalItems + b.totalItems,
    totalCOGS,
    grossProfit,
    grossProfitMarginPercent: totalNetRevenue > 0 ? (grossProfit / totalNetRevenue) * 100 : 0,
    avgPerTrx: totalTrx > 0 ? totalNetRevenue / totalTrx : 0,
    rankedProducts: Array.from(productMap.values()).sort((x, y) => y.qty - x.qty),
    dailyTrend: Array.from(dayMap.values()).sort((x, y) => x.key.localeCompare(y.key)),
    totalStockQty: a.totalStockQty + b.totalStockQty,
    totalInventoryAssetValue: a.totalInventoryAssetValue + b.totalInventoryAssetValue,
    totalRetailAssetValue: a.totalRetailAssetValue + b.totalRetailAssetValue,
    criticalStockCount: a.criticalStockCount + b.criticalStockCount,
    outOfStockCount: a.outOfStockCount + b.outOfStockCount,
  };
}

/** Produk stok menipis / habis untuk satu toko, diurutkan stok paling kecil. */
export function getLowStockProducts(allProducts: Product[], storeId: string, limit = 10): Product[] {
  return allProducts
    .filter((p) => {
      if (p.store_id && p.store_id !== storeId) return false;
      if (!p.store_id && storeId !== 'store-01') return false;
      return (Number(p.stock) || 0) <= (Number(p.min_stock_alert) || 0);
    })
    .sort((a, b) => (Number(a.stock) || 0) - (Number(b.stock) || 0))
    .slice(0, limit);
}
