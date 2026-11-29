import React, { useState, useMemo } from 'react';
import { 
  X, 
  BarChart3, 
  ArrowUpRight, 
  ShoppingBag, 
  Receipt, 
  Calendar 
} from 'lucide-react';
import type { Transaction } from '../types';
import { formatRupiah } from '../services/escposService';
import { db } from '../db';
import { resolveStoreFromCurrentHost } from '../services/storeRegistry';

const getLocalDateKey = (d: Date = new Date()): string => {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
};

interface OmsetChartModalProps {
  isOpen: boolean;
  onClose: () => void;
  transactions?: Transaction[];
}

export const OmsetChartModal: React.FC<OmsetChartModalProps> = ({
  isOpen,
  onClose,
  transactions: initialTransactions
}) => {
  const [period, setPeriod] = useState<'today' | 'date' | '7d' | '14d'>('today');
  const [targetDate, setTargetDate] = useState<string>(() => getLocalDateKey());
  const [localTrx, setLocalTrx] = useState<Transaction[]>([]);

  React.useEffect(() => {
    if (isOpen) {
      setPeriod('today');
      setTargetDate(getLocalDateKey());
      db.transactions.toArray().then(setLocalTrx);
    }
  }, [isOpen]);

  React.useEffect(() => {
    if (!isOpen) return;

    const handleTrxCreated = (e: any) => {
      const trx = e.detail?.transaction;
      if (trx && trx.id) {
        setLocalTrx((prev) => {
          if (prev.some((t) => t.id === trx.id)) return prev;
          return [trx, ...prev];
        });
      }
    };

    const handleTrxDeleted = (e: any) => {
      const id = e.detail?.id;
      if (id) {
        setLocalTrx((prev) => prev.filter((t) => t.id !== id));
      }
    };

    const handleTrxRefreshed = () => {
      db.transactions.toArray().then(setLocalTrx).catch(() => {});
    };

    window.addEventListener('ketoko_transaction_created', handleTrxCreated);
    window.addEventListener('ketoko_transaction_deleted', handleTrxDeleted);
    window.addEventListener('ketoko_transactions_refreshed', handleTrxRefreshed);

    return () => {
      window.removeEventListener('ketoko_transaction_created', handleTrxCreated);
      window.removeEventListener('ketoko_transaction_deleted', handleTrxDeleted);
      window.removeEventListener('ketoko_transactions_refreshed', handleTrxRefreshed);
    };
  }, [isOpen]);

  const rawTransactions = initialTransactions !== undefined ? initialTransactions : localTrx;

  const transactions = useMemo(() => {
    const activeStoreId = typeof window !== 'undefined'
      ? (localStorage.getItem('ketoko_active_store_id') || resolveStoreFromCurrentHost().id)
      : 'store-01';
    return rawTransactions.filter((t: any) => {
      if (activeStoreId === 'store-01') {
        return !t.store_id || t.store_id === 'store-01';
      }
      return !t.store_id || t.store_id === activeStoreId;
    });
  }, [rawTransactions]);

  if (!isOpen) return null;

  const todayKey = getLocalDateKey();
  const activeSingleDate = period === 'today' ? todayKey : targetDate;

  // Aggregate sales by local date
  const now = new Date();
  const chartData: { label: string; dateStr: string; omset: number; trxCount: number }[] = [];

  if (period === 'today' || period === 'date') {
    const [y, m, d] = activeSingleDate.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);
    const dayLabel = dateObj.toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' });
    const dayTrx = transactions.filter((t) => getLocalDateKey(new Date(t.created_at)) === activeSingleDate);
    const dayOmset = dayTrx.reduce((sum, t) => sum + t.grand_total, 0);
    chartData.push({
      label: dayLabel,
      dateStr: activeSingleDate,
      omset: dayOmset,
      trxCount: dayTrx.length
    });
  } else {
    const daysCount = period === '7d' ? 7 : 14;
    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const dateStr = getLocalDateKey(d);
      const dayLabel = d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });

      const dayTrx = transactions.filter((t) => getLocalDateKey(new Date(t.created_at)) === dateStr);
      const dayOmset = dayTrx.reduce((sum, t) => sum + t.grand_total, 0);

      chartData.push({
        label: dayLabel,
        dateStr,
        omset: dayOmset,
        trxCount: dayTrx.length
      });
    }
  }

  const totalOmset = chartData.reduce((sum, d) => sum + d.omset, 0);
  const totalTrx = chartData.reduce((sum, d) => sum + d.trxCount, 0);
  const avgTrx = totalTrx > 0 ? Math.round(totalOmset / totalTrx) : 0;
  const actualMaxOmset = chartData.reduce((max, c) => Math.max(max, c.omset), 0);
  const maxOmset = actualMaxOmset > 0 ? actualMaxOmset : 1;

  return (
    <div className="fixed inset-0 z-50 bg-[#fcf9f5] flex flex-col w-screen h-screen overflow-hidden animate-fadeIn">
      <div className="bg-[#fcf9f5] w-full h-full flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="px-4 sm:px-6 lg:px-8 py-4 border-b border-[#85542f] bg-gradient-to-r from-[#96633b] to-[#a6744c] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 rounded-2xl bg-[#83532e] text-amber-200 border border-[#a6744c]">
              <BarChart3 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-base sm:text-lg leading-tight text-white">Grafik Omset & Statistik Toko</h3>
              <p className="text-xs text-[#fcefe3] font-medium">Analisis tren penjualan, rata-rata transaksi, dan lonjakan omset harian</p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#fcefe3] hover:text-white hover:bg-[#83532e] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body - Coklat Susu Milky Cocoa Background */}
        <div className="p-4 sm:p-6 overflow-y-auto space-y-5 bg-[#fcf9f5]">
          
          {/* KPI Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] shadow-xs">
              <span className="text-xs font-bold text-[#8a6b53] uppercase tracking-wider">Total Omset Tercatat</span>
              <div className="text-2xl font-black font-mono text-[#96633b] mt-1">
                {formatRupiah(totalOmset)}
              </div>
              <span className="text-[11px] font-medium flex items-center mt-1 text-[#8a6b53]">
                {totalOmset > 0 ? (
                  <span className="text-[#166534] font-bold flex items-center">
                    <ArrowUpRight className="w-3.5 h-3.5 mr-0.5" /> Data Transaksi Aktif
                  </span>
                ) : (
                  <span>Belum ada omset penjualan</span>
                )}
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] shadow-xs">
              <span className="text-xs font-bold text-[#8a6b53] uppercase tracking-wider">Total Struk Penjualan</span>
              <div className="text-2xl font-black font-mono text-[#3d2617] mt-1">
                {totalTrx} <span className="text-xs font-normal text-[#8a6b53]">Nota</span>
              </div>
              <span className="text-[11px] text-[#8a6b53] font-medium flex items-center mt-1">
                <Receipt className="w-3.5 h-3.5 mr-0.5 text-[#96633b]" /> Terlayani di kasir
              </span>
            </div>

            <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] shadow-xs">
              <span className="text-xs font-bold text-[#8a6b53] uppercase tracking-wider">Rata-rata per Nota (Basket Size)</span>
              <div className="text-2xl font-black font-mono text-[#96633b] mt-1">
                {formatRupiah(avgTrx)}
              </div>
              <span className="text-[11px] text-[#8a6b53] font-medium flex items-center mt-1">
                <ShoppingBag className="w-3.5 h-3.5 mr-0.5 text-[#96633b]" /> Rata-rata belanja pembeli
              </span>
            </div>
          </div>

          {/* Chart Container */}
          <div className="p-5 rounded-3xl bg-white border border-[#e5d0be] shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 border-b border-[#f2e5d8] pb-3">
              <div>
                <h4 className="font-bold text-[#3d2617] text-sm flex items-center">
                  <Calendar className="w-4 h-4 mr-1.5 text-[#96633b]" />
                  Tren Penjualan Harian
                </h4>
                <p className="text-xs text-[#8a6b53]">Omset harian berdasarkan data transaksi kasir</p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 bg-[#f5ebe0] p-1 rounded-xl border border-[#ddc3aa]">
                <button
                  onClick={() => {
                    setPeriod('today');
                    setTargetDate(todayKey);
                  }}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                    period === 'today'
                      ? 'bg-[#2d5a40] text-white shadow-xs'
                      : 'text-[#5c3c26] hover:bg-[#ebd7c5]'
                  }`}
                >
                  Hari Ini
                </button>
                <input
                  type="date"
                  value={activeSingleDate}
                  onChange={(e) => {
                    if (e.target.value) {
                      setTargetDate(e.target.value);
                      setPeriod(e.target.value === todayKey ? 'today' : 'date');
                    }
                  }}
                  className={`px-2 py-0.5 rounded-lg text-xs font-mono font-bold border ${
                    period === 'date'
                      ? 'bg-[#2d5a40] text-white border-[#2d5a40]'
                      : 'bg-white text-[#3d2617] border-[#ddc3aa]'
                  }`}
                  title="Pilih tanggal omset"
                />
                <button
                  onClick={() => setPeriod('7d')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                    period === '7d'
                      ? 'bg-[#96633b] text-white shadow-xs'
                      : 'text-[#5c3c26] hover:bg-[#ebd7c5]'
                  }`}
                >
                  7 Hari
                </button>
                <button
                  onClick={() => setPeriod('14d')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-colors ${
                    period === '14d'
                      ? 'bg-[#96633b] text-white shadow-xs'
                      : 'text-[#5c3c26] hover:bg-[#ebd7c5]'
                  }`}
                >
                  14 Hari
                </button>
              </div>
            </div>

            {/* Bars */}
            {totalOmset === 0 ? (
              <div className="h-64 flex flex-col items-center justify-center text-center p-6 bg-[#fcf9f5] rounded-2xl border border-dashed border-[#ddc3aa] my-2 animate-fadeIn">
                <div className="w-12 h-12 rounded-2xl bg-[#faebd7] text-[#96633b] flex items-center justify-center mb-2 shadow-xs">
                  <BarChart3 className="w-6 h-6 text-[#96633b]" />
                </div>
                <h5 className="font-bold text-sm text-[#3d2617]">Belum Ada Transaksi Penjualan</h5>
                <p className="text-xs text-[#8a6b53] max-w-sm mt-0.5">
                  Grafik omset harian akan otomatis terisi secara realtime saat transaksi kasir tercatat.
                </p>
              </div>
            ) : (
              <div className="h-64 flex items-end justify-between gap-2 pt-6 pb-2 border-b border-[#f2e5d8]">
                {chartData.map((d, idx) => {
                  const heightPercent = d.omset > 0 ? Math.max(8, Math.round((d.omset / maxOmset) * 100)) : 0;
                  return (
                    <div key={idx} className="flex-1 flex flex-col items-center h-full justify-end group relative">
                      {/* Tooltip on hover */}
                      <div className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-10 bg-[#96633b] text-white text-[10px] font-mono py-1 px-2 rounded-lg whitespace-nowrap z-20 pointer-events-none shadow-lg">
                        {formatRupiah(d.omset)} ({d.trxCount} nota)
                      </div>

                      <div className="w-full max-w-[42px] bg-[#f5ebe0] rounded-t-xl overflow-hidden flex flex-col justify-end h-full">
                        <div
                          style={{ height: `${heightPercent}%` }}
                          className={`w-full rounded-t-xl transition-all duration-500 ${
                            idx === chartData.length - 1
                              ? 'bg-[#96633b]'
                              : 'bg-[#af7c54] group-hover:bg-[#96633b]'
                          }`}
                        />
                      </div>

                      <span className="text-[10px] font-bold text-[#8a6b53] mt-2 truncate w-full text-center">
                        {d.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-[#8a6b53] pt-1">
              <span>* Data dihitung otomatis berdasarkan akumulasi grand total nota per tanggal kalender</span>
              <span className="font-mono text-[#96633b] font-bold">Tertinggi: {formatRupiah(actualMaxOmset)}</span>
            </div>
          </div>

        </div>

      </div>
    </div>
  );
};
