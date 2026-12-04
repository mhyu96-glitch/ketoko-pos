import React, { useState, useRef, useEffect } from 'react';
import { 
  ScanBarcode, 
  Search, 
  Camera, 
  Zap, 
  AlertCircle, 
  Plus, 
  X 
} from 'lucide-react';
import type { Product } from '../types';
import { formatRupiah } from '../services/escposService';
import { CameraScannerModal } from './CameraScannerModal';

interface ScanResult {
  found: boolean;
  product?: Product;
  latencyMs: number;
  isMember?: boolean;
  memberName?: string;
  branchBlocked?: boolean;
  blockedMessage?: string;
}

interface BarcodeScannerProps {
  onScan: (query: string) => Promise<ScanResult>;
  products?: Product[];
  onAddToCart?: (product: Product, qty?: number) => void;
}

let sharedAudioCtx: AudioContext | null = null;
const getAudioContext = () => {
  if (!sharedAudioCtx && typeof window !== 'undefined') {
    try {
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtxClass) sharedAudioCtx = new AudioCtxClass();
    } catch {
      // Audio context restricted or unavailable
    }
  }
  if (sharedAudioCtx && sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
};

export const BarcodeScanner: React.FC<BarcodeScannerProps> = React.memo(({ 
  onScan, 
  products = [], 
  onAddToCart 
}) => {
  const [queryInput, setQueryInput] = useState('');
  const [isScanning, setIsScanning] = useState(false);
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [lastScanInfo, setLastScanInfo] = useState<{ name: string; latencyMs: number; success: boolean } | null>(null);
  
  const inputRef = useRef<HTMLInputElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);
  const isScanningRef = useRef<boolean>(false);
  const lastScanTimeRef = useRef<number>(0);

  // Focus input on mount
  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 100);
    return () => clearTimeout(timer);
  }, []);

  // Close dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Debounced query state for instant non-blocking modal search
  const [debouncedQuery, setDebouncedQuery] = useState('');

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedQuery(queryInput);
    }, 40);
    return () => clearTimeout(handler);
  }, [queryInput]);

  // Live matching ALL products containing query (multi-word & ranked: exact barcode -> startsWith -> includes)
  const { matchingProducts, totalMatched } = React.useMemo(() => {
    const clean = debouncedQuery.trim().toLowerCase();
    if (!clean || clean.length < 2) return { matchingProducts: [] as Product[], totalMatched: 0 };

    const tokens = clean.split(/\s+/).filter(Boolean);
    const exactMatches: Product[] = [];
    const prefixMatches: Product[] = [];
    const containsMatches: Product[] = [];
    let total = 0;

    const len = products.length;
    for (let i = 0; i < len; i++) {
      const p = products[i];
      const nameLow = (p.name || '').toLowerCase();
      const barcodeLow = (p.barcode || '').toLowerCase();
      const idLow = (p.id || '').toLowerCase();
      const catLow = (p.category || '').toLowerCase();

      if (barcodeLow === clean || idLow === clean) {
        total++;
        exactMatches.push(p);
        continue;
      }

      let matched = true;
      for (let t = 0; t < tokens.length; t++) {
        const tok = tokens[t];
        if (!nameLow.includes(tok) && !barcodeLow.includes(tok) && !idLow.includes(tok) && !catLow.includes(tok)) {
          matched = false;
          break;
        }
      }

      if (matched) {
        total++;
        if (nameLow.startsWith(clean) || nameLow.startsWith(tokens[0])) {
          if (prefixMatches.length < 150) prefixMatches.push(p);
        } else if (containsMatches.length < 150) {
          containsMatches.push(p);
        }
      }
    }

    const combined = [...exactMatches, ...prefixMatches, ...containsMatches].slice(0, 150);
    return { matchingProducts: combined, totalMatched: total };
  }, [debouncedQuery, products]);

  // Reset highlight to first item whenever query changes
  useEffect(() => {
    setActiveIndex(0);
  }, [debouncedQuery]);

  // Auto-scroll highlighted row into view when navigating with ArrowDown / ArrowUp
  useEffect(() => {
    if (isDropdownOpen && activeRowRef.current) {
      activeRowRef.current.scrollIntoView({ block: 'nearest', behavior: 'auto' });
    }
  }, [activeIndex, isDropdownOpen]);

  const applyScanFeedback = (result: ScanResult, cleanQuery: string, notFoundPrefix: string) => {
    if (result.branchBlocked) {
      setLastScanInfo({
        name: result.blockedMessage || `Member "${result.memberName || cleanQuery}" terdaftar di cabang lain`,
        latencyMs: result.latencyMs,
        success: false
      });
      playBeep(240, 220);
      return;
    }

    if (result.found && (result.product || result.isMember)) {
      setLastScanInfo({
        name: result.isMember ? `Member Koperasi: ${result.memberName || 'Anggota Terpilih'}` : result.product!.name,
        latencyMs: result.latencyMs,
        success: true
      });
      playBeep(result.isMember ? 1200 : 880, result.isMember ? 120 : 80);
    } else {
      setLastScanInfo({
        name: `${notFoundPrefix} "${cleanQuery}" tidak ditemukan`,
        latencyMs: result.latencyMs,
        success: false
      });
      playBeep(330, 150);
    }
  };

  const handleScanSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const clean = queryInput.trim();
    if (!clean) return;

    // Jika input cocok persis dengan barcode, langsung proses scan agar barcode scanner fisik tetap super cepat
    const cleanLow = clean.toLowerCase();
    const hasExactBarcode = products.some(
      (p) => (p.barcode || '').toLowerCase() === cleanLow || (p.id || '').toLowerCase() === cleanLow
    );

    // Jika modal daftar barang sedang terbuka dan bukan exact barcode, tekan Enter langsung pilih barang yang disorot!
    if (!hasExactBarcode && isDropdownOpen && matchingProducts.length > 0) {
      const chosen = matchingProducts[Math.min(activeIndex, matchingProducts.length - 1)];
      if (chosen) {
        handleSelectProduct(chosen);
        return;
      }
    }

    const now = Date.now();
    if (isScanningRef.current || now - lastScanTimeRef.current < 350) {
      return;
    }
    lastScanTimeRef.current = now;
    isScanningRef.current = true;
    setIsScanning(true);
    setIsDropdownOpen(false);

    try {
      const result = await onScan(clean);
      applyScanFeedback(result, clean, 'Barang / Member');
    } finally {
      setIsScanning(false);
      isScanningRef.current = false;
      setQueryInput('');
      setActiveIndex(0);
      inputRef.current?.focus();
    }
  };

  const handleSelectProduct = (product: Product) => {
    const now = Date.now();
    if (now - lastScanTimeRef.current < 200) return;
    lastScanTimeRef.current = now;

    if (onAddToCart) {
      onAddToCart(product, 1);
    } else {
      onScan(product.barcode);
    }
    setLastScanInfo({
      name: product.name,
      latencyMs: 8,
      success: true
    });
    playBeep(880, 80);
    setQueryInput('');
    setDebouncedQuery('');
    setActiveIndex(0);
    setIsDropdownOpen(false);
    inputRef.current?.focus();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const count = matchingProducts.length;
    if (e.key === 'ArrowDown') {
      if (queryInput.trim().length >= 2) {
        e.preventDefault();
        if (!isDropdownOpen) {
          setIsDropdownOpen(true);
          setActiveIndex(0);
        } else if (count > 0) {
          setActiveIndex((prev) => (prev + 1) % count);
        }
      }
    } else if (e.key === 'ArrowUp') {
      if (isDropdownOpen && count > 0) {
        e.preventDefault();
        setActiveIndex((prev) => (prev - 1 + count) % count);
      }
    } else if (e.key === 'PageDown') {
      if (isDropdownOpen && count > 0) {
        e.preventDefault();
        setActiveIndex((prev) => Math.min(count - 1, prev + 8));
      }
    } else if (e.key === 'PageUp') {
      if (isDropdownOpen && count > 0) {
        e.preventDefault();
        setActiveIndex((prev) => Math.max(0, prev - 8));
      }
    } else if (e.key === 'Escape') {
      if (isDropdownOpen || queryInput) {
        e.preventDefault();
        e.stopPropagation();
        if (isDropdownOpen) {
          setIsDropdownOpen(false);
        } else {
          setQueryInput('');
          setDebouncedQuery('');
        }
        setActiveIndex(0);
        inputRef.current?.focus();
      }
    }
  };

  const handleCameraDetected = async (barcode: string) => {
    setIsScanning(true);
    const result = await onScan(barcode);
    setIsScanning(false);

    applyScanFeedback(result, barcode, 'Barcode / QR');
  };

  const playBeep = (freq: number, duration: number) => {
    try {
      const audioCtx = getAudioContext();
      if (!audioCtx) return;
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration / 1000);
      osc.start();
      osc.stop(audioCtx.currentTime + duration / 1000);
    } catch {
      // Audio context might be restricted
    }
  };

  return (
    <div ref={containerRef} className="relative bg-white rounded-2xl p-2 sm:p-2.5 border border-[#e4d5c7] shadow-xs">
      
      {/* Search & Scanner Input Bar (Compact Coklat Susu) */}
      <form onSubmit={handleScanSubmit} className="relative flex items-center">
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-[#856b59]">
          <Search className="w-3.5 h-3.5 text-[#7c4e2f]" />
        </div>

        <input
          id="barcode-search-input"
          ref={inputRef}
          type="text"
          value={queryInput}
          onChange={(e) => {
            setQueryInput(e.target.value);
            setIsDropdownOpen(true);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          onFocus={() => {
            if (queryInput.trim().length >= 2) setIsDropdownOpen(true);
          }}
          placeholder="Cari nama barang / barcode... (ketik nama -> tekan ↓ ↑ pilih -> Enter)"
          className="w-full pl-8 sm:pl-9 pr-20 sm:pr-36 py-2 bg-[#fcf8f4] text-[#332219] rounded-xl border border-[#dfcebe] focus:bg-white focus:border-[#7c4e2f] focus:ring-2 focus:ring-[#7c4e2f]/25 text-xs sm:text-sm font-semibold placeholder:text-[#a08573] transition-all shadow-inner"
          autoComplete="off"
        />

        {queryInput && (
          <button
            type="button"
            onClick={() => {
              setQueryInput('');
              setIsDropdownOpen(false);
              inputRef.current?.focus();
            }}
            className="absolute right-16 sm:right-28 p-1 text-[#856b59] hover:text-[#332219]"
          >
            <X className="w-3 h-3" />
          </button>
        )}

        <div className="absolute inset-y-0 right-1 flex items-center pr-0.5 space-x-1">
          <button
            type="button"
            onClick={() => setIsCameraOpen(true)}
            title="Scan Barcode Kamera"
            className="flex items-center space-x-1 px-2 py-1 bg-[#f5ece3] hover:bg-[#ebdccf] text-[#543c2e] hover:text-[#332219] text-[11px] font-semibold rounded-lg transition-colors border border-[#dfcebe] shadow-xs"
          >
            <Camera className="w-3.5 h-3.5 text-[#7c4e2f]" />
            <span className="hidden sm:inline">Kamera</span>
          </button>

          <button
            type="submit"
            disabled={!queryInput.trim() || isScanning}
            className="px-2 sm:px-2.5 py-1 bg-[#96633b] hover:bg-[#83532e] disabled:opacity-40 text-white text-[11px] font-bold rounded-lg transition-colors shadow-xs flex items-center space-x-1"
          >
            <ScanBarcode className="w-3.5 h-3.5 text-amber-200" />
            <span className="hidden sm:inline">{isScanning ? '...' : 'Cari'}</span>
          </button>
        </div>
      </form>

      {/* Full-Keyboard Search Results Modal Panel (Semua Barang Cocok, Pilih dengan ↓ ↑ & Enter Tanpa Mouse) */}
      {isDropdownOpen && debouncedQuery.trim().length >= 2 && (
        <div className="absolute left-0 right-0 top-full mt-1.5 bg-white border-2 border-[#7c4e2f] rounded-2xl shadow-2xl z-50 overflow-hidden animate-fadeIn flex flex-col max-h-[68vh]">
          {/* Modal Header Bar */}
          <div className="px-3.5 py-2 bg-[#7c4e2f] text-white flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center space-x-2 min-w-0">
              <Search className="w-4 h-4 text-[#fde68a] shrink-0" />
              <span className="text-xs font-extrabold tracking-wide truncate">
                Hasil Pencarian &ldquo;{debouncedQuery.trim()}&rdquo;
              </span>
              <span className="px-2 py-0.5 rounded-full bg-[#5c3c26] text-[#fde68a] text-[11px] font-mono font-bold shrink-0">
                {totalMatched} barang{totalMatched > matchingProducts.length ? ` (tampil ${matchingProducts.length})` : ''}
              </span>
            </div>
            <div className="hidden sm:flex items-center space-x-2 text-[11px] text-amber-100 shrink-0">
              <span className="flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 bg-[#5c3c26] rounded font-mono font-bold text-[10px]">↓</kbd>
                <kbd className="px-1.5 py-0.5 bg-[#5c3c26] rounded font-mono font-bold text-[10px]">↑</kbd>
                Pilih
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 bg-[#166534] text-white rounded font-mono font-bold text-[10px]">Enter</kbd>
                Masuk Nota
              </span>
              <span className="flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 bg-[#5c3c26] rounded font-mono font-bold text-[10px]">Esc</kbd>
                Tutup
              </span>
            </div>
          </div>

          {matchingProducts.length === 0 ? (
            <div className="p-6 text-center text-xs text-[#856b59] font-medium">
              Tidak ditemukan barang dengan kata kunci <b className="text-[#332219]">&ldquo;{debouncedQuery.trim()}&rdquo;</b>.
            </div>
          ) : (
            <div className="overflow-y-auto divide-y divide-[#f0e4d7] flex-1">
              {matchingProducts.map((prod, idx) => {
                const isActive = idx === activeIndex;
                const hasWholesale = Number(prod.wholesale_price) > 0 && Number(prod.wholesale_price) !== Number(prod.retail_price);
                return (
                  <div
                    key={prod.id}
                    ref={isActive ? activeRowRef : null}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault(); // Jaga fokus tetap di input saat klik
                      handleSelectProduct(prod);
                    }}
                    className={`px-3.5 py-2.5 flex items-center justify-between gap-3 cursor-pointer transition-colors ${
                      isActive
                        ? 'bg-[#faebd7] ring-inset ring-2 ring-[#7c4e2f]'
                        : 'hover:bg-[#fcf8f4]'
                    }`}
                  >
                    <div className="flex items-center space-x-2.5 min-w-0 flex-1">
                      <span
                        className={`w-6 h-6 rounded-lg flex items-center justify-center font-mono text-[11px] font-black shrink-0 ${
                          isActive
                            ? 'bg-[#7c4e2f] text-[#fde68a]'
                            : 'bg-[#f5ece3] text-[#856b59]'
                        }`}
                      >
                        {isActive ? '▶' : idx + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <h4 className={`text-xs sm:text-sm font-extrabold truncate leading-snug ${isActive ? 'text-[#2a1a12]' : 'text-[#332219]'}`}>
                            {prod.name}
                          </h4>
                          {prod.unit && (
                            <span className="px-1.5 py-0.2 rounded bg-white border border-[#dfcebe] text-[10px] font-bold text-[#634837] shrink-0">
                              {prod.unit}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#785e4d] mt-0.5">
                          <span className="font-mono font-semibold">{prod.barcode || prod.id}</span>
                          {prod.category && (
                            <>
                              <span>•</span>
                              <span>{prod.category}</span>
                            </>
                          )}
                          <span>•</span>
                          <span className={`font-bold ${Number(prod.stock) <= 0 ? 'text-rose-600' : 'text-[#166534]'}`}>
                            Stok: {prod.stock}
                          </span>
                          {hasWholesale && (
                            <>
                              <span>•</span>
                              <span className="font-mono font-bold text-[#7c4e2f]">
                                Grosir: {formatRupiah(prod.wholesale_price)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center space-x-2 shrink-0">
                      <div className="text-right">
                        <div className="font-mono font-black text-sm text-[#2a1a12] tabular-nums">
                          {formatRupiah(prod.retail_price)}
                        </div>
                        {isActive && (
                          <div className="text-[10px] font-extrabold text-[#166534]">
                            Tekan Enter ↵
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        tabIndex={-1}
                        className={`p-1.5 rounded-lg shadow-xs ${
                          isActive
                            ? 'bg-[#166534] text-white'
                            : 'bg-[#96633b] text-white'
                        }`}
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Modal Footer Counter */}
          {matchingProducts.length > 0 && (
            <div className="px-3.5 py-1.5 bg-[#fcf8f4] border-t border-[#e4d5c7] flex items-center justify-between text-[11px] text-[#634837] shrink-0">
              <span>
                Pilihan aktif: <b className="font-mono text-[#7c4e2f]">{activeIndex + 1} / {matchingProducts.length}</b>
              </span>
              <span className="font-semibold">
                Gunakan tombol panah <b>↓ ↑</b> lalu <b>Enter</b> (tanpa mouse)
              </span>
            </div>
          )}
        </div>
      )}

      {/* Scan Feedback Info */}
      {lastScanInfo && (
        <div className="mt-1.5 flex items-center justify-end">
          <div
            className={`flex items-center space-x-1.5 px-2.5 py-0.5 rounded-lg text-[10px] font-medium animate-fadeIn shrink-0 ${
              lastScanInfo.success
                ? 'bg-[#edf5ee] text-[#166534] border border-[#cce2cf]'
                : 'bg-[#fbeeed] text-rose-800 border border-[#f4cfcf]'
            }`}
          >
            {lastScanInfo.success ? (
              <>
                <Zap className="w-3 h-3 text-[#166534]" />
                <span className="font-bold text-[#166534]">{lastScanInfo.latencyMs.toFixed(1)}ms</span>
                <span className="truncate max-w-[200px] text-[#543c2e]">✓ {lastScanInfo.name}</span>
              </>
            ) : (
              <>
                <AlertCircle className="w-3 h-3 text-rose-500" />
                <span className="truncate max-w-[220px] font-semibold">{lastScanInfo.name}</span>
              </>
            )}
          </div>
        </div>
      )}

      <CameraScannerModal
        isOpen={isCameraOpen}
        onClose={() => setIsCameraOpen(false)}
        onDetected={handleCameraDetected}
        products={products}
      />

    </div>
  );
});
