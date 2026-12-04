import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  BarChart3,
  RefreshCw,
  Receipt,
  ShoppingBag,
  Store,
  TrendingUp,
  Trophy,
  AlertTriangle,
  Package,
  Wallet,
} from 'lucide-react';
import { db } from '../db';
import type { Product, Transaction } from '../types';
import { formatRupiah } from '../services/escposService';
import {
  EVSA_STORES,
  EVSA_STORE_IDS,
  EVSA_PERIOD_LABELS,
  computeStoreMetrics,
  combineMetrics,
  getLowStockProducts,
  getPeriodRange,
  type EvsaPeriod,
  type StoreMetrics,
} from '../utils/storeReport';

interface EvsaCombinedDashboardProps {
  onGoToPOS: () => void;
}

type TrendScope = 'combined' | 'store-evsagrosir' | 'store-evsamarket';
type TopScope = TrendScope;

const fmtPct = (n: number) => `${n.toFixed(1).replace('.', ',')}%`;

export const EvsaCombinedDashboard: React.FC<EvsaCombinedDashboardProps> = ({ onGoToPOS }) => {
  const [period, setPeriod] = useState<EvsaPeriod>('month');
  const [trendScope, setTrendScope] = useState<TrendScope>('combined');
  const [topScope, setTopScope] = useState<TopScope>('combined');
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [lastUpdated, setLastUpdated] = useState<Date | null>(null);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [allTrx, allProducts] = await Promise.all([
        db.transactions.toArray(),
        db.products.toArray(),
      ]);
      setTransactions(allTrx.filter((t) => !t.store_id || (EVSA_STORE_IDS as readonly string[]).includes(t.store_id)));
      setProducts(allProducts.filter((p) => !p.store_id || (EVSA_STORE_IDS as readonly string[]).includes(p.store_id)));
      setLastUpdated(new Date());
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
    const handleRefreshed = () => loadData();
    window.addEventListener('ketoko_transactions_refreshed', handleRefreshed);
    window.addEventListener('ketoko_transaction_created', handleRefreshed);
    return () => {
      window.removeEventListener('ketoko_transactions_refreshed', handleRefreshed);
      window.removeEventListener('ketoko_transaction_created', handleRefreshed);
    };
  }, [loadData]);

  const range = useMemo(() => getPeriodRange(period), [period]);

  const metricsByStore = useMemo(() => {
    const map = new Map<string, StoreMetrics>();
    for (const s of EVSA_STORES) {
      map.set(s.id, computeStoreMetrics(transactions, products, s.id, range.start, range.end));
    }
    return map;
  }, [transactions, products, range]);

  const combined = useMemo(() => {
    const grosir = metricsByStore.get('store-evsagrosir');
    const market = metricsByStore.get('store-evsamarket');
    if (!grosir || !market) return null;
    return combineMetrics(grosir, market);
  }, [metricsByStore]);

  const lowStockByStore = useMemo(() => {
    const map = new Map<string, Product[]>();
    for (const s of EVSA_STORES) {
      map.set(s.id, getLowStockProducts(products, s.id, 10));
    }
    return map;
  }, [products]);

  const trendData = useMemo(() => {
    if (!combined) return [];
    if (trendScope === 'combined') return combined.dailyTrend;
    return metricsByStore.get(trendScope)?.dailyTrend ?? [];
  }, [combined, metricsByStore, trendScope]);

  const topProducts = useMemo(() => {
    if (!combined) return [];
    if (topScope === 'combined') return combined.rankedProducts.slice(0, 10);
    return (metricsByStore.get(topScope)?.rankedProducts ?? []).slice(0, 10);
  }, [combined, metricsByStore, topScope]);

  const trendMax = useMemo(() => Math.max(0, ...trendData.map((d) => d.total)), [trendData]);

  const kpiCards = combined
    ? [
        { label: 'Omzet Gabungan', value: formatRupiah(combined.totalNetRevenue), sub: `${combined.totalTrx} transaksi • ${combined.totalItems.toLocaleString('id-ID')} item terjual`, icon: Wallet, tint: 'bg-[#e8f5e9] text-[#2e7d32]' },
        { label: 'Laba Kotor Gabungan', value: formatRupiah(combined.grossProfit), sub: `Margin ${fmtPct(combined.grossProfitMarginPercent)} dari omzet`, icon: TrendingUp, tint: 'bg-[#e3f2fd] text-[#1565c0]' },
        { label: 'Jumlah Transaksi', value: combined.totalTrx.toLocaleString('id-ID'), sub: `Diskon ${formatRupiah(combined.totalDiscount)} • Pajak ${formatRupiah(combined.totalTax)}`, icon: Receipt, tint: 'bg-[#fff3e0] text-[#e65100]' },
        { label: 'Rata-rata / Transaksi', value: formatRupiah(Math.round(combined.avgPerTrx)), sub: `HPP total ${formatRupiah(combined.totalCOGS)}`, icon: ShoppingBag, tint: 'bg-[#f3e5f5] text-[#7b1fa2]' },
      ]
    : [];

  const periodLabel = EVSA_PERIOD_LABELS[period];
  const rangeLabel = `${range.start.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })} — ${range.end.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`;

  return (
    <div className="min-h-screen bg-[#faf6f1] px-3 py-4 sm:px-6 lg:px-8 space-y-4">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button
            onClick={onGoToPOS}
            className="w-9 h-9 rounded-xl bg-white border border-[#e4d5c7] flex items-center justify-center text-[#7c4e2f] hover:bg-[#f5ece3] shrink-0"
            title="Kembali ke Kasir"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div>
            <h1 className="text-lg sm:text-xl font-black text-[#3d2b1f] leading-tight flex items-center gap-2">
              <Store className="w-5 h-5 text-[#7c4e2f]" />
              Dashboard Gabungan EVSA
            </h1>
            <p className="text-[11px] sm:text-xs text-[#8c7766] font-medium">
              Laporan lengkap EVSA Grosir + EVSA Market • {rangeLabel}
              {lastUpdated && ` • Diperbarui ${lastUpdated.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex bg-white border border-[#e4d5c7] rounded-xl overflow-hidden">
            {(Object.keys(EVSA_PERIOD_LABELS) as EvsaPeriod[]).map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                className={`px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold transition-colors ${
                  period === p ? 'bg-[#7c4e2f] text-white' : 'text-[#543c2e] hover:bg-[#f5ece3]'
                }`}
              >
                {EVSA_PERIOD_LABELS[p]}
              </button>
            ))}
          </div>
          <button
            onClick={loadData}
            disabled={isLoading}
            className="px-3 py-1.5 rounded-xl bg-white border border-[#e4d5c7] text-xs font-bold text-[#543c2e] hover:bg-[#f5ece3] flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Muat Ulang
          </button>
        </div>
      </div>

      {isLoading && !combined ? (
        <div className="bg-white border border-[#e4d5c7] rounded-2xl p-8 text-center text-sm text-[#8c7766] font-medium">
          Memuat laporan kedua toko…
        </div>
      ) : (
        <>
          {/* KPI Gabungan */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {kpiCards.map((k) => (
              <div key={k.label} className="bg-white border border-[#e4d5c7] rounded-2xl p-4 shadow-sm">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wide text-[#8c7766]">{k.label}</span>
                  <span className={`w-8 h-8 rounded-xl ${k.tint} flex items-center justify-center shrink-0`}>
                    <k.icon className="w-4 h-4" />
                  </span>
                </div>
                <div className="text-lg sm:text-xl font-black text-[#3d2b1f] mt-1 tabular-nums">{k.value}</div>
                <div className="text-[11px] text-[#8c7766] font-medium mt-0.5">{k.sub}</div>
              </div>
            ))}
          </div>

          {/* Perbandingan 2 Toko */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {EVSA_STORES.map((s) => {
              const m = metricsByStore.get(s.id);
              if (!m) return null;
              const share = combined && combined.totalNetRevenue > 0 ? (m.totalNetRevenue / combined.totalNetRevenue) * 100 : 0;
              const isEmpty = m.totalTrx === 0;
              return (
                <div key={s.id} className="bg-white border border-[#e4d5c7] rounded-2xl p-4 shadow-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-black text-sm text-[#3d2b1f]">{s.name}</div>
                      <div className="text-[11px] text-[#8c7766] font-medium">{s.address}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded-lg bg-[#faebd7] text-[#7c4e2f] font-bold text-[10px] border border-[#ecdac5] shrink-0">
                      {share.toFixed(0)}% omzet
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-[#f0e6dc] mt-3 overflow-hidden">
                    <div className="h-full rounded-full bg-[#7c4e2f]" style={{ width: `${Math.min(100, share)}%` }} />
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-2 mt-3 text-xs">
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[#8c7766]">Omzet</div>
                      <div className="font-black text-[#3d2b1f] tabular-nums">{formatRupiah(m.totalNetRevenue)}</div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[#8c7766]">Laba Kotor</div>
                      <div className="font-black text-[#3d2b1f] tabular-nums">
                        {formatRupiah(m.grossProfit)} <span className="font-bold text-[#8c7766]">({fmtPct(m.grossProfitMarginPercent)})</span>
                      </div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[#8c7766]">Transaksi</div>
                      <div className="font-black text-[#3d2b1f] tabular-nums">{m.totalTrx.toLocaleString('id-ID')}</div>
                    </div>
                    <div>
                      <div className="text-[10px] font-bold uppercase tracking-wide text-[#8c7766]">Rata-rata / Trx</div>
                      <div className="font-black text-[#3d2b1f] tabular-nums">{formatRupiah(Math.round(m.avgPerTrx))}</div>
                    </div>
                  </div>
                  {isEmpty && (
                    <div className="mt-3 text-[11px] font-medium text-[#8c7766] bg-[#faf6f1] border border-[#e4d5c7] rounded-xl px-3 py-2">
                      Belum ada transaksi pada periode {periodLabel.toLowerCase()} — angka 0 di atas normal untuk toko yang baru dibuka.
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Tren Penjualan Harian */}
          <div className="bg-white border border-[#e4d5c7] rounded-2xl p-4 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="font-black text-sm text-[#3d2b1f] flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-[#7c4e2f]" />
                Tren Penjualan Harian — {periodLabel}
              </h2>
              <div className="flex bg-[#faf6f1] border border-[#e4d5c7] rounded-xl overflow-hidden self-start">
                {(
                  [
                    ['combined', 'Gabungan'],
                    ['store-evsagrosir', 'Grosir'],
                    ['store-evsamarket', 'Market'],
                  ] as [TrendScope, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTrendScope(key)}
                    className={`px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      trendScope === key ? 'bg-[#7c4e2f] text-white' : 'text-[#543c2e] hover:bg-[#f5ece3]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {trendData.length === 0 || trendMax === 0 ? (
              <div className="text-xs text-[#8c7766] font-medium text-center py-8">
                Belum ada penjualan pada periode {periodLabel.toLowerCase()}.
              </div>
            ) : (
              <div className="mt-4">
                <div className="flex items-end gap-1 h-36 sm:h-44">
                  {trendData.map((d) => (
                    <div key={d.key} className="flex-1 flex flex-col items-center justify-end h-full min-w-0 group" title={`${d.label}: ${formatRupiah(d.total)} (${d.trxCount} trx)`}>
                      <span className="text-[9px] font-bold text-[#8c7766] mb-1 truncate max-w-full hidden sm:block">
                        {d.total > 0 ? `${(d.total / 1000).toLocaleString('id-ID', { maximumFractionDigits: 0 })}rb` : ''}
                      </span>
                      <div
                        className={`w-full max-w-8 rounded-t-md ${d.total > 0 ? 'bg-[#7c4e2f]' : 'bg-[#f0e6dc]'}`}
                        style={{ height: `${d.total > 0 ? Math.max(4, (d.total / trendMax) * 100) : 2}%` }}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex gap-1 mt-1">
                  {trendData.map((d) => (
                    <div key={d.key} className="flex-1 text-center text-[9px] font-medium text-[#8c7766] truncate">
                      {trendData.length > 14 ? (d.key.endsWith('01') || d.key.endsWith('15') ? d.label : '') : d.label}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Produk Terlaris */}
          <div className="bg-white border border-[#e4d5c7] rounded-2xl p-4 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="font-black text-sm text-[#3d2b1f] flex items-center gap-2">
                <Trophy className="w-4 h-4 text-[#7c4e2f]" />
                Produk Terlaris — Top 10
              </h2>
              <div className="flex bg-[#faf6f1] border border-[#e4d5c7] rounded-xl overflow-hidden self-start">
                {(
                  [
                    ['combined', 'Gabungan'],
                    ['store-evsagrosir', 'Grosir'],
                    ['store-evsamarket', 'Market'],
                  ] as [TopScope, string][]
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setTopScope(key)}
                    className={`px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      topScope === key ? 'bg-[#7c4e2f] text-white' : 'text-[#543c2e] hover:bg-[#f5ece3]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {topProducts.length === 0 ? (
              <div className="text-xs text-[#8c7766] font-medium text-center py-8">
                Belum ada produk terjual pada periode {periodLabel.toLowerCase()}.
              </div>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wide text-[#8c7766] border-b border-[#e4d5c7]">
                      <th className="py-2 pr-2 w-8">#</th>
                      <th className="py-2 pr-2">Produk</th>
                      <th className="py-2 pr-2 text-right">Terjual</th>
                      <th className="py-2 pr-2 text-right">Omzet</th>
                      <th className="py-2 text-right">Laba</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProducts.map((p, i) => (
                      <tr key={p.productId} className="border-b border-[#f0e6dc] last:border-0">
                        <td className="py-2 pr-2 font-black text-[#7c4e2f]">{i + 1}</td>
                        <td className="py-2 pr-2">
                          <div className="font-bold text-[#3d2b1f]">{p.name}</div>
                          <div className="text-[10px] text-[#8c7766] font-medium">{p.category}</div>
                        </td>
                        <td className="py-2 pr-2 text-right font-bold text-[#3d2b1f] tabular-nums">{p.qty.toLocaleString('id-ID')}</td>
                        <td className="py-2 pr-2 text-right font-bold text-[#3d2b1f] tabular-nums">{formatRupiah(p.totalSales)}</td>
                        <td className="py-2 text-right font-bold text-[#2e7d32] tabular-nums">{formatRupiah(p.profit)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Stok Menipis / Habis per Toko */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {EVSA_STORES.map((s) => {
              const m = metricsByStore.get(s.id);
              const low = lowStockByStore.get(s.id) ?? [];
              return (
                <div key={s.id} className="bg-white border border-[#e4d5c7] rounded-2xl p-4 shadow-sm">
                  <h2 className="font-black text-sm text-[#3d2b1f] flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[#e65100]" />
                    Stok Menipis — {s.short}
                  </h2>
                  <p className="text-[11px] text-[#8c7766] font-medium mt-0.5">
                    {m ? `${m.criticalStockCount} produk di bawah batas minimum • ${m.outOfStockCount} habis • Nilai stok ${formatRupiah(m.totalInventoryAssetValue)}` : ''}
                  </p>
                  {low.length === 0 ? (
                    <div className="text-xs text-[#8c7766] font-medium text-center py-6 flex items-center justify-center gap-2">
                      <Package className="w-4 h-4" />
                      {m && m.totalStockQty === 0 ? 'Belum ada produk di toko ini.' : 'Semua stok masih aman.'}
                    </div>
                  ) : (
                    <div className="mt-3 space-y-1.5">
                      {low.map((p) => (
                        <div key={p.id} className="flex items-center justify-between gap-2 text-xs border-b border-[#f0e6dc] last:border-0 pb-1.5 last:pb-0">
                          <div className="min-w-0">
                            <div className="font-bold text-[#3d2b1f] truncate">{p.name}</div>
                            <div className="text-[10px] text-[#8c7766] font-medium">{p.category} • {p.unit}</div>
                          </div>
                          <span className={`shrink-0 px-2 py-0.5 rounded-lg font-black tabular-nums ${(Number(p.stock) || 0) <= 0 ? 'bg-[#ffebee] text-[#c62828]' : 'bg-[#fff3e0] text-[#e65100]'}`}>
                            Stok {Number(p.stock) || 0}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <p className="text-center text-[11px] text-[#8c7766] font-medium pb-2">
            Rumus laporan sama dengan Pusat Laporan (omzet = grand total, laba kotor = omzet − HPP, HPP dari harga beli produk). Data dibaca dari kasir lokal (Dexie) tiap toko.
          </p>
        </>
      )}
    </div>
  );
};
