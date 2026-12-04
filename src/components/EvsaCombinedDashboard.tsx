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

// Palet premium navy-emas (selaras dengan desain PDF penawaran v5).
const NAVY = '#0a192f';
const GOLD = '#b08d3f';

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
        { label: 'Omzet Gabungan', value: formatRupiah(combined.totalNetRevenue), sub: `${combined.totalTrx} transaksi • ${combined.totalItems.toLocaleString('id-ID')} item terjual`, icon: Wallet, tint: 'bg-emerald-50 text-emerald-600', bar: 'bg-emerald-500' },
        { label: 'Laba Kotor Gabungan', value: formatRupiah(combined.grossProfit), sub: `Margin ${fmtPct(combined.grossProfitMarginPercent)} dari omzet`, icon: TrendingUp, tint: 'bg-blue-50 text-blue-600', bar: 'bg-blue-500' },
        { label: 'Jumlah Transaksi', value: combined.totalTrx.toLocaleString('id-ID'), sub: `Diskon ${formatRupiah(combined.totalDiscount)} • Pajak ${formatRupiah(combined.totalTax)}`, icon: Receipt, tint: 'bg-amber-50 text-amber-600', bar: 'bg-amber-500' },
        { label: 'Rata-rata / Transaksi', value: formatRupiah(Math.round(combined.avgPerTrx)), sub: `HPP total ${formatRupiah(combined.totalCOGS)}`, icon: ShoppingBag, tint: 'bg-violet-50 text-violet-600', bar: 'bg-violet-500' },
      ]
    : [];

  const periodLabel = EVSA_PERIOD_LABELS[period];
  const rangeLabel = `${range.start.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })} — ${range.end.toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}`;

  const pill = (active: boolean) =>
    `px-2.5 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold transition-colors ${
      active ? 'text-white' : 'text-slate-300 hover:text-white'
    }`;

  const scopePill = (active: boolean) =>
    `px-2.5 py-1 text-[11px] font-bold transition-colors ${
      active ? 'bg-[#0a192f] text-white' : 'text-slate-500 hover:bg-slate-100'
    }`;

  return (
    <div className="min-h-screen bg-[#f4f6f8] px-3 py-4 sm:px-6 lg:px-8 space-y-4">
      {/* Header premium navy */}
      <div className="rounded-2xl overflow-hidden shadow-sm" style={{ background: NAVY }}>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 sm:px-5 py-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onGoToPOS}
              className="w-9 h-9 rounded-xl bg-white/10 flex items-center justify-center text-white hover:bg-white/20 shrink-0"
              title="Kembali ke Kasir"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div>
              <div className="text-[10px] font-bold tracking-[0.2em] uppercase" style={{ color: GOLD }}>
                EVSA • Grosir + Market
              </div>
              <h1 className="text-lg sm:text-xl font-black text-white leading-tight flex items-center gap-2">
                <Store className="w-5 h-5" style={{ color: GOLD }} />
                Dashboard Gabungan EVSA
              </h1>
              <p className="text-[11px] sm:text-xs text-slate-300 font-medium">
                Laporan lengkap EVSA Grosir + EVSA Market • {rangeLabel}
                {lastUpdated && ` • Diperbarui ${lastUpdated.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <div className="flex bg-white/10 rounded-xl overflow-hidden">
              {(Object.keys(EVSA_PERIOD_LABELS) as EvsaPeriod[]).map((p) => (
                <button
                  key={p}
                  onClick={() => setPeriod(p)}
                  className={pill(period === p)}
                  style={period === p ? { background: GOLD } : undefined}
                >
                  {EVSA_PERIOD_LABELS[p]}
                </button>
              ))}
            </div>
            <button
              onClick={loadData}
              disabled={isLoading}
              className="px-3 py-1.5 rounded-xl bg-white/10 text-xs font-bold text-white hover:bg-white/20 flex items-center gap-1.5 disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Muat Ulang
            </button>
          </div>
        </div>
        <div className="h-0.5" style={{ background: GOLD }} />
      </div>

      {isLoading && !combined ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-8 text-center text-sm text-slate-500 font-medium shadow-sm">
          Memuat laporan kedua toko…
        </div>
      ) : (
        <>
          {/* KPI Gabungan */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {kpiCards.map((k) => (
              <div key={k.label} className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
                <div className={`h-1 ${k.bar}`} />
                <div className="p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wide text-slate-500">{k.label}</span>
                    <span className={`w-8 h-8 rounded-xl ${k.tint} flex items-center justify-center shrink-0`}>
                      <k.icon className="w-4 h-4" />
                    </span>
                  </div>
                  <div className="text-lg sm:text-2xl font-black text-[#0a192f] mt-1 tabular-nums leading-tight">{k.value}</div>
                  <div className="text-[11px] text-slate-500 font-medium mt-0.5">{k.sub}</div>
                </div>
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
              const isGrosir = s.id === 'store-evsagrosir';
              return (
                <div key={s.id} className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="font-black text-sm sm:text-base text-[#0a192f] flex items-center gap-2">
                        <span
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-white shrink-0"
                          style={{ background: isGrosir ? NAVY : '#2563eb' }}
                        >
                          <Store className="w-4 h-4" />
                        </span>
                        {s.name}
                      </div>
                      <div className="text-[11px] text-slate-500 font-medium mt-1">{s.address}</div>
                    </div>
                    <span className="px-2 py-1 rounded-lg font-black text-[11px] shrink-0 text-white" style={{ background: NAVY }}>
                      {share.toFixed(0)}% omzet
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-100 mt-4 overflow-hidden">
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${Math.min(100, share)}%`, background: isGrosir ? NAVY : '#2563eb' }}
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-3 mt-4 text-xs">
                    <div className="bg-slate-50 rounded-xl px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Omzet</div>
                      <div className="font-black text-[#0a192f] tabular-nums text-sm mt-0.5">{formatRupiah(m.totalNetRevenue)}</div>
                    </div>
                    <div className="bg-slate-50 rounded-xl px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Laba Kotor</div>
                      <div className="font-black text-[#0a192f] tabular-nums text-sm mt-0.5">
                        {formatRupiah(m.grossProfit)} <span className="font-bold text-slate-500">({fmtPct(m.grossProfitMarginPercent)})</span>
                      </div>
                    </div>
                    <div className="bg-slate-50 rounded-xl px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Transaksi</div>
                      <div className="font-black text-[#0a192f] tabular-nums text-sm mt-0.5">{m.totalTrx.toLocaleString('id-ID')}</div>
                    </div>
                    <div className="bg-slate-50 rounded-xl px-3 py-2">
                      <div className="text-[10px] font-bold uppercase tracking-wide text-slate-500">Rata-rata / Trx</div>
                      <div className="font-black text-[#0a192f] tabular-nums text-sm mt-0.5">{formatRupiah(Math.round(m.avgPerTrx))}</div>
                    </div>
                  </div>
                  {isEmpty && (
                    <div className="mt-3 text-[11px] font-medium text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                      Belum ada transaksi pada periode {periodLabel.toLowerCase()} — angka 0 di atas normal untuk toko yang baru dibuka.
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Tren Penjualan Harian */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="font-black text-sm sm:text-base text-[#0a192f] flex items-center gap-2">
                <span className="w-8 h-8 rounded-lg bg-[#0a192f] text-white flex items-center justify-center">
                  <BarChart3 className="w-4 h-4" />
                </span>
                Tren Penjualan Harian — {periodLabel}
              </h2>
              <div className="flex bg-slate-100 rounded-xl overflow-hidden self-start">
                {(
                  [
                    ['combined', 'Gabungan'],
                    ['store-evsagrosir', 'Grosir'],
                    ['store-evsamarket', 'Market'],
                  ] as [TrendScope, string][]
                ).map(([key, label]) => (
                  <button key={key} onClick={() => setTrendScope(key)} className={scopePill(trendScope === key)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {trendData.length === 0 || trendMax === 0 ? (
              <div className="text-xs text-slate-500 font-medium text-center py-8">
                Belum ada penjualan pada periode {periodLabel.toLowerCase()}.
              </div>
            ) : (
              <div className="mt-5">
                <div className="flex items-end gap-1 h-36 sm:h-48">
                  {trendData.map((d) => (
                    <div key={d.key} className="flex-1 flex flex-col items-center justify-end h-full min-w-0 group" title={`${d.label}: ${formatRupiah(d.total)} (${d.trxCount} trx)`}>
                      <span className="text-[9px] font-bold text-slate-500 mb-1 truncate max-w-full hidden sm:block">
                        {d.total > 0 ? `${(d.total / 1000).toLocaleString('id-ID', { maximumFractionDigits: 0 })}rb` : ''}
                      </span>
                      <div
                        className="w-full max-w-8 rounded-t-md"
                        style={{
                          height: `${d.total > 0 ? Math.max(4, (d.total / trendMax) * 100) : 2}%`,
                          background: d.total > 0 ? 'linear-gradient(180deg, #2563eb 0%, #0a192f 100%)' : '#e2e8f0',
                        }}
                      />
                    </div>
                  ))}
                </div>
                <div className="flex gap-1 mt-1.5">
                  {trendData.map((d) => (
                    <div key={d.key} className="flex-1 text-center text-[9px] font-medium text-slate-500 truncate">
                      {trendData.length > 14 ? (d.key.endsWith('01') || d.key.endsWith('15') ? d.label : '') : d.label}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Produk Terlaris */}
          <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h2 className="font-black text-sm sm:text-base text-[#0a192f] flex items-center gap-2">
                <span className="w-8 h-8 rounded-lg flex items-center justify-center text-white" style={{ background: GOLD }}>
                  <Trophy className="w-4 h-4" />
                </span>
                Produk Terlaris — Top 10
              </h2>
              <div className="flex bg-slate-100 rounded-xl overflow-hidden self-start">
                {(
                  [
                    ['combined', 'Gabungan'],
                    ['store-evsagrosir', 'Grosir'],
                    ['store-evsamarket', 'Market'],
                  ] as [TopScope, string][]
                ).map(([key, label]) => (
                  <button key={key} onClick={() => setTopScope(key)} className={scopePill(topScope === key)}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {topProducts.length === 0 ? (
              <div className="text-xs text-slate-500 font-medium text-center py-8">
                Belum ada produk terjual pada periode {periodLabel.toLowerCase()}.
              </div>
            ) : (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500 border-b-2 border-slate-100">
                      <th className="py-2 pr-2 w-10">#</th>
                      <th className="py-2 pr-2">Produk</th>
                      <th className="py-2 pr-2 text-right">Terjual</th>
                      <th className="py-2 pr-2 text-right">Omzet</th>
                      <th className="py-2 text-right">Laba</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProducts.map((p, i) => (
                      <tr key={p.productId} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                        <td className="py-2.5 pr-2">
                          <span
                            className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-black text-white"
                            style={{ background: i === 0 ? GOLD : i === 1 ? '#94a3b8' : i === 2 ? '#b45309' : '#0a192f' }}
                          >
                            {i + 1}
                          </span>
                        </td>
                        <td className="py-2.5 pr-2">
                          <div className="font-bold text-[#0a192f]">{p.name}</div>
                          <div className="text-[10px] text-slate-500 font-medium">{p.category}</div>
                        </td>
                        <td className="py-2.5 pr-2 text-right font-bold text-[#0a192f] tabular-nums">{p.qty.toLocaleString('id-ID')}</td>
                        <td className="py-2.5 pr-2 text-right font-bold text-[#0a192f] tabular-nums">{formatRupiah(p.totalSales)}</td>
                        <td className="py-2.5 text-right font-bold text-emerald-600 tabular-nums">{formatRupiah(p.profit)}</td>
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
                <div key={s.id} className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm">
                  <h2 className="font-black text-sm sm:text-base text-[#0a192f] flex items-center gap-2">
                    <span className="w-8 h-8 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                      <AlertTriangle className="w-4 h-4" />
                    </span>
                    Stok Menipis — {s.short}
                  </h2>
                  <p className="text-[11px] text-slate-500 font-medium mt-1">
                    {m ? `${m.criticalStockCount} produk di bawah batas minimum • ${m.outOfStockCount} habis • Nilai stok ${formatRupiah(m.totalInventoryAssetValue)}` : ''}
                  </p>
                  {low.length === 0 ? (
                    <div className="text-xs text-slate-500 font-medium text-center py-6 flex items-center justify-center gap-2">
                      <Package className="w-4 h-4" />
                      {m && m.totalStockQty === 0 ? 'Belum ada produk di toko ini.' : 'Semua stok masih aman.'}
                    </div>
                  ) : (
                    <div className="mt-3 space-y-1.5">
                      {low.map((p) => (
                        <div key={p.id} className="flex items-center justify-between gap-2 text-xs border-b border-slate-100 last:border-0 pb-1.5 last:pb-0">
                          <div className="min-w-0">
                            <div className="font-bold text-[#0a192f] truncate">{p.name}</div>
                            <div className="text-[10px] text-slate-500 font-medium">{p.category} • {p.unit}</div>
                          </div>
                          <span className={`shrink-0 px-2 py-0.5 rounded-lg font-black tabular-nums ${(Number(p.stock) || 0) <= 0 ? 'bg-red-50 text-red-600' : 'bg-amber-50 text-amber-600'}`}>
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

          <p className="text-center text-[11px] text-slate-400 font-medium pb-2">
            Rumus laporan sama dengan Pusat Laporan (omzet = grand total, laba kotor = omzet − HPP, HPP dari harga beli produk). Data dibaca dari kasir lokal (Dexie) tiap toko.
          </p>
        </>
      )}
    </div>
  );
};
