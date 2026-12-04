import React, { useState, useEffect, useMemo, useRef } from 'react';
import { 
  Barcode, 
  Plus, 
  Minus, 
  Trash2, 
  CreditCard, 
  UserCheck, 
  Check, 
  Tag, 
  Percent, 
  Clock, 
  Printer, 
  Receipt, 
  Sparkles, 
  PauseCircle, 
  X, 
  Wallet, 
  QrCode, 
  Smartphone,
  Coins,
  Delete,
  ShoppingBag,
  Users,
  Lock,
  Calendar,
  FileText
} from 'lucide-react';
import type { CartItem, Product, Customer } from '../types';
import { db } from '../db';
import { formatRupiah } from '../services/escposService';
import { syncService } from '../services/syncService';
import { BarcodeScanner } from './BarcodeScanner';
import {
  checkCustomerBranchAccess,
  clampEmployeeBalance,
  filterCustomersForStore,
  getCurrentActiveStoreId,
  getCustomerAfdelingDisplay,
  getStoreDisplayName,
  isCustomerBelongsToStoreOrCluster,
  isCustomerCardBlocked,
} from '../utils/customerAccess';
import type { MemberBlockedState } from '../hooks/useCart';
import { MemberTopUpModal } from './MemberTopUpModal';
import {
  getActiveShift,
  getShiftDisplayLabel,
  getShiftTimeRangeLabel,
  loadShiftConfig,
  setActiveShift,
  type ShiftId
} from '../utils/shiftConfig';

interface HeldCart {
  id: string;
  timestamp: string;
  items: CartItem[];
  memberId: string;
  customerName?: string;
  subtotal: number;
}

interface PosCashierViewProps {
  products: Product[];
  cartItems: CartItem[];
  memberId: string;
  customerName?: string;
  setMemberId: (id: string, nameOrDiscount?: string | number) => void;
  memberBlockedInfo?: MemberBlockedState | null;
  onDismissMemberBlocked?: () => void;
  activeStoreId?: string;
  taxEnabled: boolean;
  setTaxEnabled: (enabled: boolean) => void;
  taxRate?: number;
  onTaxRateChange?: (rate: number) => void;
  subtotal: number;
  wholesaleSavings: number;
  discountAmount: number;
  taxAmount: number;
  grandTotal: number;
  totalItemCount: number;
  onAddToCart: (product: Product, qty?: number) => void;
  onUpdateQty: (productId: string, newQty: number) => void;
  onChangeUnit?: (productId: string, newUnit: string) => void;
  onRemoveItem: (productId: string) => void;
  onClearCart: () => void;
  onBarcodeScan: (code: string) => Promise<{
    found: boolean;
    product?: Product;
    latencyMs: number;
    isMember?: boolean;
    memberName?: string;
    branchBlocked?: boolean;
    blockedMessage?: string;
  }>;
  onOpenRecentTrx: () => void;
  onDirectPayment: (
    method: 'CASH' | 'QRIS' | 'DEBIT' | 'TRANSFER' | 'SALDO',
    cashGiven?: number,
    customDate?: string,
    shouldPrint?: boolean
  ) => void;
  isCatalogSeeding?: boolean;
  isTouchscreenMode?: boolean;
  isPaymentProcessing?: boolean;
  onOpenMemberModal?: () => void;
  onOpenDirectInvoice?: () => void;
  cashierName?: string;
}

// Isolated Self-Updating Live Digital Clock (Prevents whole page re-render every second)
const LiveDigitalClock: React.FC = React.memo(() => {
  const [time, setTime] = useState(() => 
    new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  useEffect(() => {
    const timer = setInterval(() => {
      setTime(new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="font-mono font-extrabold text-xs text-[#7c4e2f] bg-[#fcf5ed] px-2 py-0.5 rounded border border-[#dfcebe]">
      {time}
    </div>
  );
});

interface CartRowProps {
  item: CartItem;
  index: number;
  onUpdateQty: (productId: string, newQty: number) => void;
  onChangeUnit?: (productId: string, newUnit: string) => void;
  onRemoveItem: (productId: string) => void;
}

const CartRow = React.memo<CartRowProps>(({ item, index, onUpdateQty, onChangeUnit, onRemoveItem }) => {
  const isWholesale = item.is_wholesale;
  const isEven = index % 2 === 0;
  const hasConversions = Array.isArray(item.unit_conversions) && item.unit_conversions.length > 0;
  const baseUnit = item.base_unit || item.unit || 'Pcs';

  return (
    <tr className={`transition-colors group ${isEven ? 'bg-white' : 'bg-[#fcfaf7]'} hover:bg-[#f6eee4]`}>
      <td className="py-2.5 px-3 text-center font-mono text-[11px] text-[#8a6b53] font-bold">
        {index + 1}
      </td>
      <td className="py-2.5 px-3">
        <div className="font-mono text-xs font-bold text-[#7c4e2f]">
          {item.barcode || item.product_id}
        </div>
        {item.barcode && item.barcode !== item.product_id && (
          <div className="font-mono text-[10px] text-[#8a6b53]">
            SKU: {item.product_id}
          </div>
        )}
      </td>
      <td className="py-2.5 px-3">
        <div className="font-bold text-xs text-[#2a1a12] leading-snug">
          {item.product_name}
        </div>
        {hasConversions && onChangeUnit ? (
          <div className="flex items-center gap-1.5 mt-1">
            <select
              value={item.unit || baseUnit}
              onChange={(e) => onChangeUnit(item.product_id, e.target.value)}
              className="text-[11px] font-extrabold text-[#5c3c26] bg-[#faebd7] hover:bg-[#f2d8b7] px-2 py-0.5 rounded-lg border border-[#d6b28e] cursor-pointer focus:outline-none focus:ring-1 focus:ring-[#7c4e2f]"
              title="Ubah satuan jual barang ini"
            >
              <option value={baseUnit}>
                {baseUnit} (Ecer)
              </option>
              {(item.unit_conversions || []).map((c) => (
                <option key={c.unit} value={c.unit}>
                  {c.unit} (Isi {c.factor} {baseUnit} • {formatRupiah(c.retail_price)})
                </option>
              ))}
            </select>
            {(item.unit_factor || 1) > 1 && (
              <span className="text-[10px] font-mono font-bold text-[#166534] bg-[#edf5ee] px-1.5 py-0.2 rounded border border-[#cce2cf]">
                1 {item.unit} = {item.unit_factor} {baseUnit}
              </span>
            )}
          </div>
        ) : (
          <div className="inline-flex items-center text-[10px] text-[#7c4e2f] bg-[#f5ece3] px-1.5 py-0.2 rounded font-medium mt-0.5 border border-[#dfcebe]">
            {item.unit || 'PCS'}
          </div>
        )}
      </td>
      <td className="py-2.5 px-3 text-right">
        <div className="font-mono font-bold text-xs text-[#332219]">
          {formatRupiah(item.price_applied)}
        </div>
        {isWholesale && item.retail_price > item.price_applied && (
          <div className="text-[10px] line-through text-[#a08573] font-mono">
            {formatRupiah(item.retail_price)}
          </div>
        )}
      </td>
      <td className="py-2.5 px-3">
        <div className="flex items-center justify-center space-x-1">
          <button
            type="button"
            onClick={() => onUpdateQty(item.product_id, item.qty - 1)}
            className="w-6 h-6 rounded-md bg-[#ebdccf] hover:bg-[#dfcebe] text-[#5c3c26] flex items-center justify-center font-bold transition-colors"
          >
            <Minus className="w-3 h-3" />
          </button>
          <input
            type="number"
            min="1"
            value={item.qty}
            onChange={(e) => onUpdateQty(item.product_id, parseInt(e.target.value) || 1)}
            className="w-11 py-0.5 text-center font-mono font-extrabold text-xs text-[#332219] bg-white border border-[#dfcebe] rounded-md focus:border-[#7c4e2f] focus:outline-hidden"
          />
          <button
            type="button"
            onClick={() => onUpdateQty(item.product_id, item.qty + 1)}
            className="w-6 h-6 rounded-md bg-[#7c4e2f] hover:bg-[#683f24] text-white flex items-center justify-center font-bold transition-colors shadow-2xs"
          >
            <Plus className="w-3 h-3" />
          </button>
        </div>
      </td>
      <td className="py-2.5 px-3 text-center">
        {isWholesale ? (
          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#faebd7] text-[#7c4e2f] border border-[#eed7c4]">
            <Tag className="w-2.5 h-2.5 mr-0.5" /> Grosir
          </span>
        ) : (
          <span className="text-[10px] text-[#a08573]">-</span>
        )}
      </td>
      <td className="py-2.5 px-3 text-right">
        <span className="font-mono font-black text-xs sm:text-sm text-[#7c4e2f]">
          {formatRupiah(item.subtotal_item)}
        </span>
      </td>
      <td className="py-2.5 px-2 text-center">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemoveItem(item.product_id);
          }}
          title="Hapus baris item"
          className="p-1.5 rounded-lg text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition-colors inline-flex items-center justify-center min-w-[28px] min-h-[28px]"
        >
          <Trash2 className="w-4 h-4" />
        </button>
      </td>
    </tr>
  );
});

export const PosCashierView: React.FC<PosCashierViewProps> = React.memo(({
  products,
  cartItems,
  memberId,
  customerName,
  setMemberId,
  memberBlockedInfo = null,
  onDismissMemberBlocked,
  activeStoreId,
  taxEnabled,
  setTaxEnabled,
  taxRate = 11,
  onTaxRateChange,
  subtotal,
  wholesaleSavings,
  discountAmount,
  taxAmount,
  grandTotal,
  totalItemCount,
  onAddToCart,
  onUpdateQty,
  onChangeUnit,
  onRemoveItem,
  onClearCart,
  onBarcodeScan,
  onOpenRecentTrx,
  onDirectPayment,
  isCatalogSeeding = false,
  isTouchscreenMode = false,
  isPaymentProcessing = false,
  onOpenMemberModal,
  onOpenDirectInvoice,
  cashierName = 'Kasir'
}) => {
  const lastQuickClickRef = useRef<number>(0);
  // Quick cash tender input state
  const [cashGivenInput, setCashGivenInput] = useState<string>('');
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<'CASH' | 'QRIS' | 'DEBIT' | 'TRANSFER' | 'SALDO'>('CASH');
  const [isTopUpModalOpen, setIsTopUpModalOpen] = useState(false);

  // Dynamic tax rate modal state
  const [isTaxModalOpen, setIsTaxModalOpen] = useState(false);
  const [tempTaxRate, setTempTaxRate] = useState<string>(String(taxRate));

  useEffect(() => {
    setTempTaxRate(String(taxRate));
  }, [taxRate]);
  
  // Held / Pending carts state
  const [heldCarts, setHeldCarts] = useState<HeldCart[]>(() => {
    const saved = localStorage.getItem('ketoko_held_carts');
    return saved ? JSON.parse(saved) : [];
  });
  const [isHeldModalOpen, setIsHeldModalOpen] = useState(false);
  const [isClearingCartConfirm, setIsClearingCartConfirm] = useState(false);

  // Backdate / Custom Transaction Date State
  const [customDate, setCustomDate] = useState<string>(''); // format YYYY-MM-DDTHH:mm or empty
  const [isBackdateModalOpen, setIsBackdateModalOpen] = useState(false);
  const [tempCustomDate, setTempCustomDate] = useState<string>('');

  // Live Active Shift (Shift Pagi / Shift Sore)
  const resolvedShiftStoreId = activeStoreId || getCurrentActiveStoreId();
  const [shiftCfg, setShiftCfg] = useState(() => loadShiftConfig(resolvedShiftStoreId));
  const [activeShift, setActiveShiftState] = useState<ShiftId>(() => getActiveShift(resolvedShiftStoreId));

  useEffect(() => {
    const refreshShift = () => {
      const sid = activeStoreId || getCurrentActiveStoreId();
      setShiftCfg(loadShiftConfig(sid));
      setActiveShiftState(getActiveShift(sid));
    };
    refreshShift();
    window.addEventListener('ketoko_active_shift_changed', refreshShift);
    window.addEventListener('ketoko_shift_config_changed', refreshShift);
    return () => {
      window.removeEventListener('ketoko_active_shift_changed', refreshShift);
      window.removeEventListener('ketoko_shift_config_changed', refreshShift);
    };
  }, [activeStoreId]);

  const handleSwitchShift = (nextShift: ShiftId) => {
    setActiveShift(nextShift, activeStoreId || getCurrentActiveStoreId());
    setActiveShiftState(nextShift);
  };

  const handleOpenBackdateModal = () => {
    if (customDate) {
      setTempCustomDate(customDate);
    } else {
      const now = new Date();
      const pad = (n: number) => n.toString().padStart(2, '0');
      const localStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
      setTempCustomDate(localStr);
    }
    setIsBackdateModalOpen(true);
  };

  const handleApplyPresetBackdate = (daysAgo: number, timeStr?: string) => {
    const target = new Date();
    target.setDate(target.getDate() - daysAgo);
    const pad = (n: number) => n.toString().padStart(2, '0');
    const time = timeStr || `${pad(target.getHours())}:${pad(target.getMinutes())}`;
    const dateStr = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${time}`;
    setTempCustomDate(dateStr);
  };

  const handleApplyStartOfMonth = () => {
    const target = new Date();
    target.setDate(1);
    const pad = (n: number) => n.toString().padStart(2, '0');
    const dateStr = `${target.getFullYear()}-${pad(target.getMonth() + 1)}-01T08:00`;
    setTempCustomDate(dateStr);
  };

  const handleSaveBackdate = () => {
    setCustomDate(tempCustomDate);
    setIsBackdateModalOpen(false);
  };

  const handleResetBackdate = () => {
    setCustomDate('');
    setTempCustomDate('');
    setIsBackdateModalOpen(false);
  };

  // Customer / Member instant autocomplete list
  const [customersList, setCustomersList] = useState<Customer[]>([]);
  const [isMemberDropdownOpen, setIsMemberDropdownOpen] = useState(false);
  const memberInputRef = useRef<HTMLDivElement>(null);
  const currentBranchId = activeStoreId || getCurrentActiveStoreId();
  const isEvsaStore = currentBranchId === 'store-evsagrosir' || currentBranchId === 'store-evsamarket';

  useEffect(() => {
    if (isEvsaStore && selectedPaymentMethod === 'SALDO') {
      setSelectedPaymentMethod('CASH');
    }
  }, [isEvsaStore, selectedPaymentMethod]);

  const activeCustomer = useMemo(() => {
    return customersList.find(c => 
      c.id === memberId || 
      c.code === memberId || 
      (customerName && c.name.toLowerCase() === customerName.toLowerCase())
    ) || null;
  }, [customersList, memberId, customerName]);

  const activeAfdelingInfo = useMemo(
    () => getCustomerAfdelingDisplay(activeCustomer),
    [activeCustomer]
  );

  // Saat member dipilih: hanya pindah ke Potong Saldo jika KARYAWAN atau punya saldo > 0.
  // Pelanggan manual/umum tetap di metode CASH agar tidak gagal bayar saldo Rp 0!
  const prevMemberRef = useRef<string>('');
  useEffect(() => {
    const activeKey = (memberId || customerName || '').trim();
    if (activeKey && activeKey !== prevMemberRef.current) {
      const hasWalletBalance =
        !isEvsaStore &&
        (activeCustomer?.type === 'KARYAWAN' || (Number(activeCustomer?.deposit_balance) || 0) > 0);
      if (hasWalletBalance) {
        setSelectedPaymentMethod('SALDO');
      }
    } else if (!activeKey && prevMemberRef.current) {
      setSelectedPaymentMethod('CASH');
      setMemberSearchQuery('');
      setIsSearching(false);
      setIsMemberDropdownOpen(false);
    }
    prevMemberRef.current = activeKey;
  }, [memberId, customerName, activeCustomer]);

  useEffect(() => {
    const handleNewTransactionReset = () => {
      prevMemberRef.current = '';
      setSelectedPaymentMethod('CASH');
      setMemberSearchQuery('');
      setIsSearching(false);
      setIsMemberDropdownOpen(false);
      setCashGivenInput('');
      setCustomDate('');
    };
    window.addEventListener('ketoko_new_transaction', handleNewTransactionReset);
    return () => window.removeEventListener('ketoko_new_transaction', handleNewTransactionReset);
  }, []);

  const [memberSearchQuery, setMemberSearchQuery] = useState('');
  const [isSearching, setIsSearching] = useState(false);

  const activeMemberDisplayName = useMemo(() => {
    if (customerName && customerName.trim()) return customerName.trim();
    if (activeCustomer?.name) return activeCustomer.name.trim();
    if (memberId) {
      const found = customersList.find(c => c.id === memberId || c.code === memberId);
      if (found?.name) return found.name.trim();
      return memberId;
    }
    return '';
  }, [customerName, activeCustomer, memberId, customersList]);

  const loadCustomers = async () => {
    try {
      const all = await db.customers.toArray();
      setCustomersList(filterCustomersForStore(all, currentBranchId));
    } catch {}
  };

  useEffect(() => {
    loadCustomers();

    const handleCustomerUpdated = (e: any) => {
      const cust = e?.detail?.customer || e?.detail;
      if (cust && cust.id) {
        if (!isCustomerBelongsToStoreOrCluster(cust.store_id, currentBranchId)) {
          return;
        }
        setCustomersList((prev) => {
          const idx = prev.findIndex((c) => String(c.id) === String(cust.id));
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = { ...copy[idx], ...cust };
            return copy;
          }
          return [cust, ...prev];
        });
      }
      loadCustomers();
    };

    const handleCustomerDeleted = (e: any) => {
      const delId = e?.detail?.id;
      if (delId) {
        setCustomersList((prev) => prev.filter((c) => String(c.id) !== String(delId)));
      }
      loadCustomers();
    };

    window.addEventListener('ketoko_customer_updated', handleCustomerUpdated);
    window.addEventListener('ketoko_customer_deleted', handleCustomerDeleted);
    window.addEventListener('ketoko_customers_synced', loadCustomers);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('ketoko_customer_sync');
        bc.onmessage = (event) => {
          if (event.data?.type === 'CUSTOMER_UPDATED' && event.data.customer) {
            const cust = event.data.customer;
            setCustomersList((prev) => {
              const idx = prev.findIndex((c) => String(c.id) === String(cust.id));
              if (idx >= 0) {
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...cust };
                return copy;
              }
              return [cust, ...prev];
            });
            loadCustomers();
          } else if (event.data?.type === 'CUSTOMER_DELETED' && event.data.id) {
            setCustomersList((prev) => prev.filter((c) => String(c.id) !== String(event.data.id)));
            loadCustomers();
          } else {
            loadCustomers();
          }
        };
      }
    } catch {}

    const handleDocClick = (e: MouseEvent) => {
      if (memberInputRef.current && !memberInputRef.current.contains(e.target as Node)) {
        setIsMemberDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleDocClick);

    return () => {
      window.removeEventListener('ketoko_customer_updated', handleCustomerUpdated);
      window.removeEventListener('ketoko_customer_deleted', handleCustomerDeleted);
      window.removeEventListener('ketoko_customers_synced', loadCustomers);
      document.removeEventListener('mousedown', handleDocClick);
      if (bc) bc.close();
    };
  }, []);

  // Filtered customer suggestions based on user input in member-code-input
  const filteredCustomers = useMemo(() => {
    const q = (isSearching ? memberSearchQuery : '').trim().toLowerCase();
    const isolated = filterCustomersForStore(customersList, currentBranchId);
    if (!q) {
      return isolated.slice(0, 8);
    }
    const cleanDigits = q.replace(/[^0-9]/g, '');
    return isolated.filter(c => {
      const cName = (c.name || '').toLowerCase();
      const cCode = (c.code || '').toLowerCase();
      const cAddr = (c.address || '').toLowerCase();
      const cAfd = (c.afdeling || '').toLowerCase();
      const cPhone = (c.phone || '').replace(/[^0-9]/g, '');
      return (
        cName.includes(q) ||
        cCode.includes(q) ||
        cAddr.includes(q) ||
        cAfd.includes(q) ||
        (cleanDigits.length >= 3 && cPhone.includes(cleanDigits))
      );
    }).slice(0, 10);
  }, [customersList, isSearching, memberSearchQuery, currentBranchId]);

  // Quick Chips for fast search / add (AC spareparts for CV. Tumbuh Makmur, general for others)
  const isAcStore = !activeStoreId || activeStoreId === 'store-01';
  const quickSearchKeywords = isAcStore
    ? ['AC', 'Pipa', 'Kabel', 'Freon', 'Bracket', 'Duct Tape', 'Kapasitor', 'Drain', 'Siku', 'Flaring']
    : ['Indomie', 'Minyak', 'Gulaku', 'Aqua', 'Sampoerna', 'Deterjen', 'Beras', 'Gula'];

  // Pre-indexed quick items map for instant O(1) click (No searching 24k array on click)
  const quickItemsMap = useMemo(() => {
    const map = new Map<string, Product>();
    const len = products.length;
    for (const kw of quickSearchKeywords) {
      const lower = kw.toLowerCase();
      for (let i = 0; i < len; i++) {
        if (products[i].name.toLowerCase().includes(lower)) {
          map.set(kw, products[i]);
          break;
        }
      }
    }
    return map;
  }, [products, quickSearchKeywords]);

  // Calculate change
  const cashGivenNumber = cashGivenInput
    ? parseInt(String(cashGivenInput).replace(/\D/g, ''), 10) || 0
    : 0;
  const effectiveCash = cashGivenNumber > 0 ? cashGivenNumber : grandTotal;
  const changeDue = Math.max(0, effectiveCash - grandTotal);
  const isCashSufficient = cashGivenNumber === 0 || cashGivenNumber >= grandTotal;

  // Sinkronisasi metode pembayaran & uang diterima langsung ke Layar Pelanggan (CFD)
  useEffect(() => {
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const channel = new BroadcastChannel('ketoko_customer_display');
        if (selectedPaymentMethod === 'QRIS') {
          channel.postMessage({
            type: 'PAYMENT_START',
            method: 'QRIS'
          });
        } else if (selectedPaymentMethod === 'CASH') {
          channel.postMessage({
            type: 'PAYMENT_START',
            method: 'CASH',
            tendered: cashGivenNumber > 0 ? cashGivenNumber : grandTotal
          });
        } else if (selectedPaymentMethod === 'DEBIT' || selectedPaymentMethod === 'TRANSFER') {
          channel.postMessage({
            type: 'PAYMENT_START',
            method: 'CARD'
          });
        }
        channel.close();
      }
    } catch {}
  }, [selectedPaymentMethod, cashGivenNumber, grandTotal]);

  // Last scanned item
  const lastScannedItem = cartItems.length > 0 ? cartItems[cartItems.length - 1] : null;

  // Smart Dynamic Quick Cash Presets (6 buttons in 3x2 grid)
  const smartCashPresets = useMemo(() => {
    if (grandTotal <= 0) return [10000, 20000, 50000, 100000, 150000, 200000];
    const presets: number[] = [];

    // Next 10.000
    const next10k = Math.ceil(grandTotal / 10000) * 10000;
    if (next10k > grandTotal) presets.push(next10k);

    // Next 50.000
    const next50k = Math.ceil(grandTotal / 50000) * 50000;
    if (next50k > grandTotal && !presets.includes(next50k)) presets.push(next50k);

    // Next 100.000
    const next100k = Math.ceil(grandTotal / 100000) * 100000;
    if (next100k > grandTotal && !presets.includes(next100k)) presets.push(next100k);

    // Standard high notes
    const commonNotes = [50000, 100000, 200000, 300000, 400000, 500000, 1000000];
    for (const note of commonNotes) {
      if (note > grandTotal && !presets.includes(note) && presets.length < 5) {
        presets.push(note);
      }
    }

    while (presets.length < 5) {
      const last = presets[presets.length - 1] || grandTotal;
      presets.push(last + 50000);
    }

    return presets.slice(0, 5);
  }, [grandTotal]);

  // Format short preset button text
  const formatPresetText = (amt: number) => {
    if (amt >= 1000000) return `${amt / 1000000}jt`;
    if (amt >= 1000) return `${amt / 1000}rb`;
    return amt.toString();
  };

  // Numpad key tap
  const handleNumpadKey = (key: string) => {
    if (key === 'CLEAR') {
      setCashGivenInput('');
    } else if (key === 'BACKSPACE') {
      setCashGivenInput((prev) => prev.slice(0, -1));
    } else if (key === '000') {
      if (cashGivenInput) setCashGivenInput((prev) => prev + '000');
    } else if (key === '00') {
      if (cashGivenInput) setCashGivenInput((prev) => prev + '00');
    } else if (key === 'UANG_PAS') {
      handleSetCashPreset(grandTotal);
    } else {
      setCashGivenInput((prev) => prev + key);
    }
  };

  const lastPaymentTriggerRef = useRef<number>(0);
  const [isPrintConfirmOpen, setIsPrintConfirmOpen] = useState(false);
  const [printConfirmChoice, setPrintConfirmChoice] = useState<'PRINT' | 'NO_PRINT'>('PRINT');
  const [cashWarningMsg, setCashWarningMsg] = useState<string | null>(null);
  const [quickCustNotice, setQuickCustNotice] = useState<string | null>(null);

  // Tambah & pakai pelanggan manual langsung dari kolom kasir (otomatis tersimpan ke database Pelanggan + LAN + Home Lab)
  const handleQuickAddManualCustomer = async (rawName: string) => {
    const cleanName = rawName.trim();
    if (cleanName.length < 2) return;

    // Cek dulu apakah sudah ada pelanggan dengan nama/kode sama persis
    const existing = customersList.find(
      (c) =>
        (c.name || '').trim().toLowerCase() === cleanName.toLowerCase() ||
        (c.code || '').trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (existing) {
      setMemberId(existing.id, existing.name);
      setIsSearching(false);
      setMemberSearchQuery('');
      setIsMemberDropdownOpen(false);
      return;
    }

    const nowIso = new Date().toISOString();
    const newCust: Customer = {
      id: `PLG-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      store_id: currentBranchId,
      store_name: getStoreDisplayName(currentBranchId),
      access_scope: 'HOME_ONLY',
      code: `PLG-${String(Date.now()).slice(-5)}`,
      name: cleanName,
      phone: '-',
      address: '-',
      type: 'RETAIL',
      credit_limit: 0,
      current_debt: 0,
      deposit_balance: 0,
      created_at: nowIso,
      updated_at: nowIso
    };

    try {
      await db.customers.put(newCust);
      setCustomersList((prev) => [newCust, ...prev]);
      setMemberId(newCust.id, newCust.name);
      setIsSearching(false);
      setMemberSearchQuery('');
      setIsMemberDropdownOpen(false);
      setQuickCustNotice(`✓ Pelanggan "${newCust.name}" ditambahkan`);
      setTimeout(() => setQuickCustNotice(null), 3000);
      syncService.syncCustomerChange(newCust).catch(() => {});
    } catch (err) {
      console.warn('[POS] Gagal menyimpan pelanggan manual:', err);
    }
  };

  // Langkah 1 pembayaran: validasi lalu buka popup konfirmasi Cetak Nota atau Tidak
  const openPrintConfirmationModal = () => {
    if (cartItems.length === 0 || isPaymentProcessing) return;
    setCashWarningMsg(null);

    if (selectedPaymentMethod === 'SALDO') {
      if (!customerName && !memberId) {
        alert('Silakan pilih Anggota / Konsumen terlebih dahulu untuk pembayaran menggunakan Saldo Member.');
        return;
      }
      if (isCustomerCardBlocked(activeCustomer)) {
        alert(`🚫 TRANSAKSI DITOLAK!\n\nKartu "${activeCustomer?.name || customerName || memberId}" sedang diblokir karena dilaporkan hilang.`);
        return;
      }
      const balance = activeCustomer?.type === 'KARYAWAN'
        ? clampEmployeeBalance(activeCustomer.deposit_balance, activeCustomer.monthly_allowance ?? activeCustomer.credit_limit)
        : (Number(activeCustomer?.deposit_balance) || 0);
      if (balance < grandTotal) {
        alert(`Saldo member tidak mencukupi!\nSaldo Tersedia: ${formatRupiah(balance)}\nTotal Belanja: ${formatRupiah(grandTotal)}\nKekurangan: ${formatRupiah(grandTotal - balance)}\n\nSilakan klik tombol Beli Cash atau Top Up untuk mengisi saldo.`);
        return;
      }
    }

    if (selectedPaymentMethod === 'CASH' && cashGivenInput.trim() !== '' && cashGivenNumber < grandTotal) {
      setCashWarningMsg(`Uang kurang ${formatRupiah(grandTotal - cashGivenNumber)}!`);
      const cashEl = document.getElementById('cash-received-input') as HTMLInputElement | null;
      cashEl?.focus();
      cashEl?.select();
      return;
    }

    setPrintConfirmChoice('PRINT');
    setIsPrintConfirmOpen(true);
  };

  // Langkah 2 pembayaran: eksekusi transaksi dengan pilihan cetak atau tanpa cetak
  const executeFinalPayment = (shouldPrint: boolean) => {
    const now = Date.now();
    if (now - lastPaymentTriggerRef.current < 1000) return;
    if (cartItems.length === 0 || isPaymentProcessing) return;
    lastPaymentTriggerRef.current = now;
    setIsPrintConfirmOpen(false);
    setCashWarningMsg(null);

    const finalCash = selectedPaymentMethod === 'CASH'
      ? (cashGivenNumber > 0 ? cashGivenNumber : grandTotal)
      : grandTotal;

    onDirectPayment(
      selectedPaymentMethod,
      finalCash,
      customDate ? new Date(customDate).toISOString() : undefined,
      shouldPrint
    );
    setCashGivenInput('');
  };

  // F9 / Tombol Proses Bayar: jika Tunai & belum fokus di input Uang Diterima -> masuk ke kolom pembayaran dulu!
  const handleTriggerPayment = () => {
    if (cartItems.length === 0 || isPaymentProcessing) return;
    const cashEl = document.getElementById('cash-received-input') as HTMLInputElement | null;
    if (selectedPaymentMethod === 'CASH' && cashEl && document.activeElement !== cashEl) {
      cashEl.focus();
      cashEl.select();
      return;
    }
    openPrintConfirmationModal();
  };

  // Keyboard navigation khusus saat Popup Konfirmasi Cetak Nota terbuka (100% tanpa mouse!)
  useEffect(() => {
    if (!isPrintConfirmOpen) return;
    const handleConfirmKeys = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        setPrintConfirmChoice((prev) => (prev === 'PRINT' ? 'NO_PRINT' : 'PRINT'));
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        executeFinalPayment(printConfirmChoice === 'PRINT');
      } else if (e.key.toLowerCase() === 'y') {
        e.preventDefault();
        e.stopPropagation();
        executeFinalPayment(true);
      } else if (e.key.toLowerCase() === 'n') {
        e.preventDefault();
        e.stopPropagation();
        executeFinalPayment(false);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsPrintConfirmOpen(false);
        setTimeout(() => {
          const cashEl = document.getElementById('cash-received-input') as HTMLInputElement | null;
          cashEl?.focus();
          cashEl?.select();
        }, 30);
      }
    };
    window.addEventListener('keydown', handleConfirmKeys, true);
    return () => window.removeEventListener('keydown', handleConfirmKeys, true);
  }, [isPrintConfirmOpen, printConfirmChoice, cartItems, grandTotal, cashGivenNumber, selectedPaymentMethod]);

  // Keyboard Shortcuts Handler (F1: Search, F4/F9: Masuk Pembayaran, F7: Member, F8: Hold, F10: Buka Laci, F12: Rekap Shift, Esc: Clear)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isPrintConfirmOpen) return;
      if (e.key === 'F1' || (e.ctrlKey && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        const searchInput = document.getElementById('barcode-search-input') as HTMLInputElement;
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
      } else if (e.key === 'F4' || e.key === 'F9') {
        e.preventDefault();
        if (!isPaymentProcessing) handleTriggerPayment();
      } else if (e.key === 'F7') {
        e.preventDefault();
        const memberInput = document.getElementById('member-code-input') as HTMLInputElement;
        if (memberInput) {
          memberInput.focus();
          memberInput.select();
        }
      } else if (e.key === 'F8') {
        e.preventDefault();
        if (cartItems.length > 0) {
          handleHoldCurrentCart();
        }
      } else if (e.key === 'F10') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('ketoko_open_cash_drawer'));
      } else if (e.key === 'F12') {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent('ketoko_open_shift_report'));
      } else if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        const activeEl = document.activeElement as HTMLElement | null;
        if (
          activeEl &&
          (activeEl.id === 'barcode-search-input' ||
            activeEl.id === 'member-code-input' ||
            activeEl.id === 'cash-received-input')
        ) {
          if (activeEl.id === 'cash-received-input') {
            const searchInput = document.getElementById('barcode-search-input') as HTMLInputElement | null;
            searchInput?.focus();
          }
          return;
        }
        if (cartItems.length > 0 && window.confirm('Kosongkan semua barang dari nota belanja saat ini?')) {
          onClearCart();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [cartItems, grandTotal, cashGivenNumber, selectedPaymentMethod, onClearCart, isPrintConfirmOpen, isPaymentProcessing]);

  // Hold current cart
  const handleHoldCurrentCart = () => {
    if (cartItems.length === 0) return;
    const newHold: HeldCart = {
      id: `HOLD-${Date.now().toString().slice(-4)}`,
      timestamp: new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }),
      items: [...cartItems],
      memberId: memberId,
      customerName: activeMemberDisplayName,
      subtotal: grandTotal
    };
    const updated = [newHold, ...heldCarts];
    setHeldCarts(updated);
    localStorage.setItem('ketoko_held_carts', JSON.stringify(updated));
    onClearCart();
  };

  // Restore held cart
  const handleRestoreCart = (hold: HeldCart) => {
    if (cartItems.length > 0 && !window.confirm('Keranjang saat ini berisi item. Ganti dengan nota tunda ini?')) {
      return;
    }
    onClearCart();
    hold.items.forEach((item) => {
      const prod = products.find((p) => p.id === item.product_id);
      if (prod) {
        onAddToCart(prod, item.qty);
      }
    });
    console.warn('[MEMBER-SET] held-restore:', hold.memberId, hold.customerName);
    setMemberId(hold.memberId || '', hold.customerName);

    const updated = heldCarts.filter((h) => h.id !== hold.id);
    setHeldCarts(updated);
    localStorage.setItem('ketoko_held_carts', JSON.stringify(updated));
    setIsHeldModalOpen(false);
  };

  // Delete held cart
  const handleDeleteHeldCart = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = heldCarts.filter((h) => h.id !== id);
    setHeldCarts(updated);
    localStorage.setItem('ketoko_held_carts', JSON.stringify(updated));
  };

  // Set Cash Given Preset
  const handleSetCashPreset = (amount: number) => {
    setCashGivenInput(amount.toString());
    setSelectedPaymentMethod('CASH');
  };

  return (
    <div className="flex-1 w-full p-1.5 sm:p-2 flex flex-col bg-[#f6f0ea] lg:h-full lg:min-h-0 lg:overflow-hidden">
      
      {/* Top Banner if Seeding */}
      {isCatalogSeeding && (
        <div className="shrink-0 mb-2 flex items-center space-x-2.5 px-3.5 py-1.5 bg-amber-50 border border-amber-200 rounded-xl text-xs text-amber-800 font-semibold animate-pulse shadow-2xs">
          <div className="w-3.5 h-3.5 border-2 border-amber-500 border-t-transparent rounded-full animate-spin shrink-0" />
          <span>Memuat database produk master ke database lokal... Kasir siap dipakai secara normal.</span>
        </div>
      )}

      {/* Main Cashier Workspace (Split: Left Table 65%, Right Checkout 35%) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-2 sm:gap-2.5 lg:flex-1 lg:min-h-0 items-stretch">
        
        {/* LEFT COLUMN: Fast Barcode Scanner & Expansive Transaction Table (8 of 12 cols) */}
        <div className="lg:col-span-8 flex flex-col lg:h-full lg:min-h-0 space-y-2">
          
          {/* 1. Barcode & Search Bar + Quick Product Chips */}
          <div className="shrink-0 bg-white p-2.5 rounded-2xl border border-[#e4d5c7] shadow-xs space-y-1.5">
            <BarcodeScanner
              onScan={onBarcodeScan}
              products={products}
              onAddToCart={(prod) => onAddToCart(prod, 1)}
            />

            {/* Clean Quick Keyword Chips (Only show if matching products exist in store) */}
            {quickSearchKeywords.some(kw => quickItemsMap.has(kw)) && (
              <div className="flex items-center space-x-1.5 overflow-x-auto pt-0.5 no-scrollbar text-xs">
                <span className="text-[10px] font-bold text-[#8a6b53] uppercase tracking-wider shrink-0 flex items-center pr-1">
                  <Sparkles className="w-3 h-3 mr-1 text-[#96633b]" /> Cepat:
                </span>
                {quickSearchKeywords.filter(kw => quickItemsMap.has(kw)).map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    onClick={() => {
                      const now = Date.now();
                      if (now - lastQuickClickRef.current < 250) return;
                      lastQuickClickRef.current = now;
                      const match = quickItemsMap.get(kw);
                      if (match) onAddToCart(match, 1);
                    }}
                    className="px-2 py-0.5 bg-[#fcf8f4] hover:bg-[#faebd7] text-[#5c3c26] hover:text-[#3d2617] border border-[#eed7c4] rounded-md text-[11px] font-semibold transition-all shrink-0 active:scale-95 shadow-2xs"
                  >
                    +{kw}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 2. Full Table Transaction Cart */}
          <div className="bg-white rounded-2xl border border-[#e4d5c7] shadow-xs flex flex-col lg:flex-1 lg:min-h-0 overflow-hidden">
            
            {/* Table Header Strip */}
            <div className="px-3.5 py-2 bg-[#fcf8f4] border-b border-[#ebdccf] flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-2">
                <div className="p-1.5 rounded-lg bg-[#faebd7] text-[#7c4e2f] border border-[#ecdac5]">
                  <Receipt className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="font-extrabold text-xs sm:text-sm text-[#332219] flex items-center gap-2">
                    <span>Daftar Nota Transaksi</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-[#faebd7] text-[#7c4e2f] border border-[#ecdac5]">
                      {totalItemCount} Item • {cartItems.length} SKU
                    </span>
                  </h3>
                </div>
              </div>

              <div className="flex items-center space-x-1.5">
                {/* Backdate / Custom Date Button */}
                <button
                  type="button"
                  onClick={handleOpenBackdateModal}
                  title="Atur Tanggal Transaksi (Backdate / Custom Tanggal)"
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold flex items-center space-x-1.5 transition-all shadow-2xs ${
                    customDate 
                      ? 'bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 ring-2 ring-amber-400/40'
                      : 'bg-[#fcf5ed] hover:bg-[#faebd7] text-[#7c4e2f] border border-[#ebdccf]'
                  }`}
                >
                  <Calendar className={`w-3.5 h-3.5 ${customDate ? 'text-amber-800' : 'text-[#7c4e2f]'}`} />
                  <span>
                    {customDate ? (
                      <span className="font-mono font-bold">
                        📅 {new Date(customDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' })} {new Date(customDate).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    ) : (
                      'Tanggal'
                    )}
                  </span>
                </button>
                {customDate && (
                  <button
                    type="button"
                    onClick={handleResetBackdate}
                    title="Reset ke Waktu Sekarang (Realtime)"
                    className="p-1 hover:bg-amber-200 text-amber-800 rounded-md text-xs font-bold transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    window.open('/customer-display.html', 'KetokoCustomerDisplay', 'width=1100,height=680');
                  }}
                  title="Buka Layar Pelanggan (Customer Facing Display)"
                  className="px-2.5 py-1 bg-[#fcf5ed] hover:bg-[#faebd7] text-[#7c4e2f] border border-[#ebdccf] rounded-lg text-xs font-bold flex items-center space-x-1.5 transition-colors shadow-2xs"
                >
                  <span className="text-sm">🖥️</span>
                  <span className="hidden sm:inline">Layar Pelanggan</span>
                </button>

                {heldCarts.length > 0 && (
                  <button
                    onClick={() => setIsHeldModalOpen(true)}
                    className="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 rounded-lg text-xs font-bold flex items-center space-x-1 transition-colors shadow-2xs"
                  >
                    <Clock className="w-3.5 h-3.5 text-amber-600" />
                    <span>Nota Tunda ({heldCarts.length})</span>
                  </button>
                )}

                {cartItems.length > 0 && (
                  <>
                    <button
                      onClick={handleHoldCurrentCart}
                      title="Tunda transaksi saat ini (F8)"
                      className="px-2.5 py-1 bg-[#fcf5ed] hover:bg-[#faebd7] text-[#7c4e2f] border border-[#ebdccf] rounded-lg text-xs font-bold flex items-center space-x-1 transition-colors shadow-2xs"
                    >
                      <PauseCircle className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Tunda (F8)</span>
                    </button>

                    {isClearingCartConfirm ? (
                      <div className="flex items-center space-x-1 animate-fadeIn">
                        <button
                          type="button"
                          onClick={() => {
                            onClearCart();
                            setIsClearingCartConfirm(false);
                          }}
                          className="px-2 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold shadow-xs transition-all"
                        >
                          Ya, Kosongkan!
                        </button>
                        <button
                          type="button"
                          onClick={() => setIsClearingCartConfirm(false)}
                          className="px-2 py-1 bg-stone-200 hover:bg-stone-300 text-stone-700 rounded-lg text-xs font-semibold transition-all"
                        >
                          Batal
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsClearingCartConfirm(true)}
                        title="Hapus semua item (Esc)"
                        className="px-2.5 py-1 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-bold flex items-center space-x-1 transition-colors shadow-2xs"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span className="hidden sm:inline">Kosongkan</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>

            {/* Table Content */}
            <div className="overflow-x-auto max-h-[300px] sm:max-h-[380px] lg:max-h-none lg:flex-1 lg:overflow-y-auto lg:min-h-0 scrollbar-thin bg-white">
              {cartItems.length === 0 ? (
                <div className="h-full min-h-[120px] sm:min-h-[220px] flex flex-col items-center justify-center text-[#8a6b53] p-3 sm:p-6 text-center">
                  {products.length === 0 ? (
                    <div className="max-w-md p-4 sm:p-5 rounded-2xl bg-[#fbf5ee] border border-[#ddc3aa] shadow-xs space-y-2 text-center animate-fadeIn">
                      <div className="w-10 h-10 sm:w-12 sm:h-12 mx-auto rounded-2xl bg-[#faebd7] text-[#96633b] flex items-center justify-center font-bold text-lg sm:text-xl">
                        🛒
                      </div>
                      <div>
                        <h4 className="font-extrabold text-xs sm:text-sm text-[#3d2617]">Toko Baru Siap Digunakan!</h4>
                        <p className="text-[11px] sm:text-xs text-[#8a6b53] mt-0.5">
                          Database toko masih kosong (0 Produk). Anda dapat menambah produk di menu <strong>Master Data</strong> atau import file Excel/CSV.
                        </p>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="w-10 h-10 sm:w-14 sm:h-14 rounded-2xl bg-[#fcf5ed] border border-[#ebdccf] flex items-center justify-center mb-1.5 text-[#96633b] shadow-2xs">
                        <Barcode className="w-5 h-5 sm:w-7 sm:h-7 opacity-80" />
                      </div>
                      <h4 className="font-extrabold text-xs sm:text-sm text-[#3d2617]">Nota Kasir Kosong</h4>
                      <p className="text-[11px] sm:text-xs text-[#8a6b53] mt-0.5 max-w-sm">
                        Scan barcode atau ketik nama barang di kolom pencarian atas.
                      </p>
                    </>
                  )}
                </div>
              ) : (
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-[#f7efe6] text-[#5c3c26] border-b border-[#ebdccf] sticky top-0 z-10 select-none text-[11px] font-extrabold uppercase tracking-wider">
                    <tr>
                      <th className="py-2.5 px-3 w-10 text-center">#</th>
                      <th className="py-2.5 px-3 w-36">KODE / BARCODE</th>
                      <th className="py-2.5 px-3">NAMA ITEM BARANG</th>
                      <th className="py-2.5 px-3 w-28 text-right">HARGA SATUAN</th>
                      <th className="py-2.5 px-3 w-32 text-center">JUMLAH (QTY)</th>
                      <th className="py-2.5 px-3 w-20 text-center">DISKON</th>
                      <th className="py-2.5 px-3 w-32 text-right">SUBTOTAL</th>
                      <th className="py-2.5 px-2 w-10 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#ebdccf]/60">
                    {cartItems.map((item, index) => (
                      <CartRow
                        key={`${item.product_id}-${item.unit}`}
                        item={item}
                        index={index}
                        onUpdateQty={onUpdateQty}
                        onChangeUnit={onChangeUnit}
                        onRemoveItem={onRemoveItem}
                      />
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            {/* Bottom Keyboard Shortcut Ribbon (Hidden on mobile) */}
            <div className="hidden md:flex px-3.5 py-2 bg-[#fcf8f4] border-t border-[#ebdccf] items-center justify-between text-[11px] text-[#7c4e2f] shrink-0 overflow-x-auto no-scrollbar font-semibold gap-2">
              <div className="flex items-center space-x-3 shrink-0">
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-white rounded border border-[#dfcebe] font-mono text-[9px] font-bold shadow-2xs">F1</kbd>
                  <span>Cari/Scan</span>
                </span>
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-[#166534] text-white rounded border border-[#14532d] font-mono text-[9px] font-bold shadow-2xs">F4</kbd>
                  <span className="font-bold text-[#166534]">Bayar Cepat</span>
                </span>
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-white rounded border border-[#dfcebe] font-mono text-[9px] font-bold shadow-2xs">F7</kbd>
                  <span>Member</span>
                </span>
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-white rounded border border-[#dfcebe] font-mono text-[9px] font-bold shadow-2xs">F8</kbd>
                  <span>Tunda Nota</span>
                </span>
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-white rounded border border-[#dfcebe] font-mono text-[9px] font-bold shadow-2xs">F9</kbd>
                  <span>Buka Laci</span>
                </span>
                <span className="flex items-center space-x-1">
                  <kbd className="px-1.5 py-0.5 bg-white rounded border border-[#dfcebe] font-mono text-[9px] font-bold shadow-2xs">F12</kbd>
                  <span>Rekap Shift</span>
                </span>
              </div>

              <div className="flex items-center space-x-2 shrink-0">
                <div className="text-[10px] text-[#8a6b53] hidden lg:block shrink-0">
                  Ketoko POS • Fast Cashier Mode
                </div>
              </div>
            </div>

          </div>

        </div>

        {/* RIGHT COLUMN: Fully Filled, Professional Retail POS Panel (4 of 12 cols) */}
        <div className="lg:col-span-4 flex flex-col lg:h-full lg:min-h-0 lg:overflow-y-auto scrollbar-thin space-y-1.5 pb-24 lg:pb-0.5">
          
          {/* CARD 1: MEMBER, PPN & TOTAL TAGIHAN HERO */}
          <div className="bg-white rounded-2xl border border-[#e4d5c7] p-2.5 shadow-xs space-y-1.5 shrink-0">
            
            {/* Member & Tax Toggle + Input Mode Switch */}
            <div className="flex items-center space-x-2">
              <div className="relative flex-1" ref={memberInputRef}>
                <input
                  id="member-code-input"
                  type="text"
                  value={isSearching ? memberSearchQuery : (activeMemberDisplayName || '')}
                  onChange={(e) => {
                    setIsSearching(true);
                    setMemberSearchQuery(e.target.value);
                    setIsMemberDropdownOpen(true);
                  }}
                  onFocus={(e) => {
                    setIsMemberDropdownOpen(true);
                    e.target.select();
                    if (navigator.onLine && syncService.isUsingHomeLab()) {
                      syncService.pullCustomersFromSupabase(false).catch(() => {});
                    }
                  }}
                  onBlur={() => {
                    setTimeout(() => {
                      setIsSearching(false);
                      setMemberSearchQuery('');
                      setIsMemberDropdownOpen(false);
                    }, 250);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      // Jangan pilih member kalau kolom pencarian kosong: tanpa
                      // query, filteredCustomers berisi 8 pelanggan pertama dan
                      // Enter akan menempelkan pelanggan pertama (wahyu/PLG-001)
                      // tanpa sengaja (mis. Enter dari scanner barcode saat
                      // kolom ini sedang fokus, atau Enter tidak sengaja).
                      const q = memberSearchQuery.trim();
                      if (q && filteredCustomers.length > 0) {
                        const first = filteredCustomers[0];
                        console.warn('[MEMBER-SET] enter-dropdown:', first.id, first.name);
                        setMemberId(first.id, first.name);
                        setIsSearching(false);
                        setMemberSearchQuery('');
                        setIsMemberDropdownOpen(false);
                        (e.target as HTMLInputElement).blur();
                      } else if (memberSearchQuery.trim()) {
                        const cleanQ = memberSearchQuery.trim();
                        const cleanDigits = cleanQ.replace(/[^0-9]/g, '');
                        const found = customersList.find(c => {
                          const cCode = (c.code || '').trim().toLowerCase();
                          const cId = (c.id || '').trim().toLowerCase();
                          const cPhone = (c.phone || '').replace(/[^0-9]/g, '');
                          const cName = (c.name || '').trim().toLowerCase();
                          return (
                            cCode === cleanQ.toLowerCase() ||
                            cId === cleanQ.toLowerCase() ||
                            cName === cleanQ.toLowerCase() ||
                            (cleanDigits.length >= 4 && (cCode.replace(/[^0-9]/g, '') === cleanDigits || cPhone === cleanDigits))
                          );
                        });
                        // Hanya tempel member kalau ketemu persis. Kalau tidak
                        // ketemu, JANGAN tempel apa-apa (dulu: setMemberId(cleanQ)
                        // menempelkan teks mentah sebagai member, dan Enter
                        // kosong menempelkan pelanggan pertama). Kasir pilih
                        // member lewat dropdown kalau ragu.
                        if (found) {
                          console.warn('[MEMBER-SET] enter-exact:', found.id, found.name);
                          setMemberId(found.id, found.name);
                          setIsSearching(false);
                          setMemberSearchQuery('');
                          setIsMemberDropdownOpen(false);
                          (e.target as HTMLInputElement).blur();
                        } else if (cleanQ.length >= 2 && !/^\d{8,}$/.test(cleanQ)) {
                          // Nama pelanggan manual baru -> otomatis tambahkan ke daftar pelanggan & pakai langsung di nota!
                          handleQuickAddManualCustomer(cleanQ);
                          (e.target as HTMLInputElement).blur();
                        } else {
                          setIsSearching(false);
                          setMemberSearchQuery('');
                          setIsMemberDropdownOpen(false);
                          (e.target as HTMLInputElement).blur();
                        }
                      }
                    } else if (e.key === 'Escape') {
                      setIsMemberDropdownOpen(false);
                      setIsSearching(false);
                      setMemberSearchQuery('');
                      (e.target as HTMLInputElement).blur();
                    }
                  }}
                  placeholder={isEvsaStore ? 'Ketik Nama Pelanggan (F7)...' : 'Ketik Nama Pelanggan / ID Member (F7)...'}
                  className={`w-full pl-8 py-1.5 rounded-xl border text-xs transition-all shadow-2xs ${
                    activeMemberDisplayName
                      ? 'pr-14 bg-emerald-50 text-emerald-950 font-bold border-emerald-400 focus:bg-white focus:border-emerald-600'
                      : 'pr-8 bg-[#fcf8f4] text-[#332219] font-semibold border-[#dfcebe] focus:border-[#7c4e2f] focus:bg-white placeholder:text-[#8a6b53]'
                  }`}
                />
                <UserCheck className={`w-3.5 h-3.5 absolute left-2.5 top-2.5 transition-colors ${
                  activeMemberDisplayName ? 'text-emerald-700' : 'text-[#8a6b53]'
                }`} />

                {/* Tombol Clear Member / Reset ke Pelanggan Umum */}
                {Boolean(activeMemberDisplayName || memberId) && (
                  <button
                    type="button"
                    onClick={() => {
                      setMemberId('', '');
                      setIsSearching(false);
                      setMemberSearchQuery('');
                      setIsMemberDropdownOpen(false);
                    }}
                    title="Lepas Member / Kembali ke Pelanggan Umum"
                    className="absolute right-7 top-1.5 p-1 rounded-lg text-emerald-800 hover:text-rose-600 hover:bg-rose-100/60 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}

                {onOpenMemberModal && (
                  <button
                    type="button"
                    onClick={onOpenMemberModal}
                    title="Cari / Pilih Member (F7)"
                    className={`absolute right-1.5 top-1.5 p-1 rounded-lg transition-colors ${
                      activeMemberDisplayName
                        ? 'text-emerald-800 hover:text-emerald-950 hover:bg-emerald-200/60'
                        : 'text-[#8a6b53] hover:text-[#54321c] hover:bg-[#faebd7]'
                    }`}
                  >
                    <Users className="w-3.5 h-3.5" />
                  </button>
                )}

                {/* Instant Autocomplete Suggestions Dropdown + Tombol Tambah Pelanggan Manual Otomatis */}
                {isMemberDropdownOpen && (filteredCustomers.length > 0 || (isSearching && memberSearchQuery.trim().length >= 2)) && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-[#dfcebe] rounded-xl shadow-xl z-50 max-h-64 overflow-y-auto divide-y divide-[#f5ece3]">
                    {isSearching &&
                      memberSearchQuery.trim().length >= 2 &&
                      !/^\d{8,}$/.test(memberSearchQuery.trim()) &&
                      !customersList.some(
                        (c) => (c.name || '').trim().toLowerCase() === memberSearchQuery.trim().toLowerCase()
                      ) && (
                        <div
                          onMouseDown={(e) => {
                            e.preventDefault();
                            handleQuickAddManualCustomer(memberSearchQuery.trim());
                          }}
                          className="p-2.5 cursor-pointer bg-emerald-50 hover:bg-emerald-100 flex items-center justify-between gap-2 transition-colors text-left"
                        >
                          <div className="min-w-0 flex items-center gap-2">
                            <span className="w-6 h-6 rounded-lg bg-emerald-600 text-white flex items-center justify-center font-black text-xs shrink-0">
                              +
                            </span>
                            <div className="min-w-0">
                              <div className="text-xs font-extrabold text-emerald-950 truncate">
                                Tambah Pelanggan: &ldquo;{memberSearchQuery.trim()}&rdquo;
                              </div>
                              <div className="text-[10px] text-emerald-700 font-medium">
                                Otomatis tersimpan ke Data Pelanggan &amp; langsung dipakai di nota
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] font-extrabold text-white bg-emerald-600 px-2 py-0.5 rounded-lg shrink-0">
                            Enter ↵
                          </span>
                        </div>
                      )}
                    {filteredCustomers.slice(0, 8).map((c) => {
                      const access = checkCustomerBranchAccess(c, currentBranchId);
                      const cAfd = getCustomerAfdelingDisplay(c);
                      return (
                        <div
                          key={c.id}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            console.warn('[MEMBER-SET] dropdown-click:', c.id, c.name);
                            setMemberId(c.id, c.name);
                            setIsSearching(false);
                            setMemberSearchQuery('');
                            setIsMemberDropdownOpen(false);
                          }}
                          className={`p-2 cursor-pointer flex items-center justify-between transition-colors text-left ${
                            access.allowed ? 'hover:bg-[#fbf7f2]' : 'bg-rose-50/60 hover:bg-rose-50'
                          }`}
                        >
                          <div className="min-w-0 pr-2">
                            <p className={`text-xs font-bold truncate ${access.allowed ? 'text-[#332219]' : 'text-rose-800'}`}>
                              {c.name}
                            </p>
                            <div className="flex items-center flex-wrap gap-1 text-[10px] text-[#8a6b53]">
                              <span className="font-mono bg-[#f0e4d7] text-[#543c2e] px-1 rounded">{c.code}</span>
                              {cAfd && (
                                <span className="font-bold text-teal-800 bg-teal-50 px-1.5 rounded border border-teal-200">
                                  📍 {cAfd.fullLabel}
                                </span>
                              )}
                              {c.phone && c.phone !== '-' && <span>📞 {c.phone}</span>}
                              {!isEvsaStore && (
                                <span className="font-mono font-bold text-emerald-800 bg-emerald-50 px-1 rounded border border-emerald-200">
                                  Saldo: {formatRupiah(Number(c.deposit_balance) || 0)}
                                </span>
                              )}
                              <span className={`px-1 rounded font-bold ${
                                access.scope === 'ALL_STORES'
                                  ? 'bg-indigo-100 text-indigo-700'
                                  : access.allowed
                                    ? 'bg-emerald-100 text-emerald-700'
                                    : 'bg-rose-100 text-rose-700'
                              }`}>
                                {access.scope === 'ALL_STORES' ? '🌐 Semua Cabang' : `🏪 ${access.homeStoreName}`}
                              </span>
                            </div>
                          </div>
                          {access.allowed ? (
                            <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                              Pilih
                            </span>
                          ) : (
                            <span className="text-[10px] font-bold text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded border border-rose-200 shrink-0 inline-flex items-center gap-0.5">
                              <Lock className="w-2.5 h-2.5" />
                              <span>Terkunci</span>
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Dynamic Tax Rate Badge with Quick Edit & Toggle Checkbox */}
              <div className="relative shrink-0 flex items-center">
                <div className={`flex items-center rounded-xl border text-xs shadow-2xs overflow-hidden transition-all ${
                  taxEnabled
                    ? 'bg-[#edf5ee] text-[#166534] border-[#cce2cf]'
                    : 'bg-[#fcf8f4] text-[#7c4e2f] border-[#dfcebe]'
                }`}>
                  {/* Clickable Tax percentage label to edit rate */}
                  <button
                    type="button"
                    onClick={() => setIsTaxModalOpen(true)}
                    title="Klik untuk ubah persentase pajak PPN (bisa diset berapa aja: 0%, 10%, 11%, 12%, dsb)"
                    className="px-2 py-1.5 font-bold hover:bg-black/5 flex items-center space-x-1 transition-colors"
                  >
                    <span>PPN {taxRate}%</span>
                    <span className="text-[10px] opacity-70">✏️</span>
                  </button>

                  {/* Toggle Checkmark button */}
                  <button
                    type="button"
                    onClick={() => setTaxEnabled(!taxEnabled)}
                    title={taxEnabled ? 'Pajak Aktif (Klik untuk nonaktifkan)' : 'Pajak Mati (Klik untuk aktifkan)'}
                    className="px-2 py-1.5 border-l border-inherit hover:bg-black/5 transition-colors flex items-center justify-center"
                  >
                    <div className={`w-3.5 h-3.5 rounded flex items-center justify-center ${taxEnabled ? 'bg-[#15803d] text-white' : 'bg-[#e5d0be]'}`}>
                      {taxEnabled && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                    </div>
                  </button>
                </div>
              </div>
            </div>

            {quickCustNotice && (
              <div className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold animate-fadeIn">
                {quickCustNotice}
              </div>
            )}

            {/* Selected Member / Customer Card (Toko Evsa: tampil bersih tanpa fitur Saldo Member / Top Up) */}
            {activeMemberDisplayName && isEvsaStore && (
              <div className="px-2.5 py-1.5 rounded-xl border border-emerald-300 bg-emerald-50/80 text-emerald-950 text-xs flex items-center justify-between gap-2 shadow-2xs animate-fadeIn">
                <div className="flex items-center gap-1.5 min-w-0">
                  <UserCheck className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                  <span className="font-bold truncate">Pelanggan: {activeMemberDisplayName}</span>
                </div>
                {activeCustomer?.code && (
                  <span className="font-mono text-[10px] font-bold text-emerald-800 bg-white px-1.5 py-0.5 rounded border border-emerald-200 shrink-0">
                    {activeCustomer.code}
                  </span>
                )}
              </div>
            )}

            {/* Selected Member Saldo & Quick Cash/Saldo Switcher Card (Khusus Koperasi / Toko dengan Saldo Member) */}
            {activeMemberDisplayName && !isEvsaStore && (
              <div className={`px-2.5 py-2 rounded-xl border text-xs transition-all animate-fadeIn shadow-2xs space-y-1.5 ${
                isCustomerCardBlocked(activeCustomer)
                  ? 'bg-rose-50 text-rose-950 border-rose-300'
                  : selectedPaymentMethod === 'CASH'
                    ? 'bg-sky-50/90 text-sky-950 border-sky-300'
                    : 'bg-emerald-50/90 text-emerald-950 border-emerald-300'
              }`}>
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className={`flex items-center flex-wrap gap-1 text-[10px] font-semibold leading-tight ${
                      isCustomerCardBlocked(activeCustomer)
                        ? 'text-rose-700'
                        : selectedPaymentMethod === 'CASH'
                          ? 'text-sky-700'
                          : 'text-emerald-700'
                    }`}>
                      <Coins className="w-3 h-3 shrink-0" />
                      <span className="truncate">
                        {activeCustomer?.code ? `NIK: ${activeCustomer.code}` : 'Saldo Anggota'}
                      </span>
                      {activeAfdelingInfo && (
                        <span className={`px-1.5 py-0.2 rounded font-extrabold text-[9px] border ${
                          isCustomerCardBlocked(activeCustomer)
                            ? 'bg-rose-100 text-rose-800 border-rose-300'
                            : selectedPaymentMethod === 'CASH'
                              ? 'bg-sky-100 text-sky-900 border-sky-300'
                              : 'bg-emerald-100 text-emerald-900 border-emerald-300'
                        }`}>
                          📍 {activeAfdelingInfo.fullLabel}
                        </span>
                      )}
                    </div>
                    <div className="flex items-baseline flex-wrap gap-x-1.5 gap-y-0 mt-0.5">
                      <span className={`font-black text-sm tabular-nums tracking-tight ${
                        isCustomerCardBlocked(activeCustomer)
                          ? 'text-rose-900'
                          : selectedPaymentMethod === 'CASH'
                            ? 'text-sky-950'
                            : 'text-emerald-900'
                      }`}>
                        {formatRupiah(Number(activeCustomer?.deposit_balance) || 0)}
                      </span>
                      <span className={`text-[10px] font-semibold whitespace-nowrap ${
                        isCustomerCardBlocked(activeCustomer)
                          ? 'text-rose-700/80'
                          : selectedPaymentMethod === 'CASH'
                            ? 'text-sky-700'
                            : 'text-emerald-700/80'
                      }`}>
                        {selectedPaymentMethod === 'CASH' ? 'Saldo Utuh (Beli Cash)' : 'Sisa Saldo'}
                      </span>
                      {activeAfdelingInfo?.job && (
                        <span className="text-[9px] font-medium opacity-70 truncate">
                          • {activeAfdelingInfo.job}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center shrink-0">
                    {isCustomerCardBlocked(activeCustomer) ? (
                      <span className="px-2 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-extrabold whitespace-nowrap shadow-2xs">
                        🚫 Diblokir
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setIsTopUpModalOpen(true)}
                        className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold flex items-center gap-1 whitespace-nowrap shrink-0 transition-all shadow-2xs active:scale-95 cursor-pointer"
                        title="Isi Ulang Saldo Anggota"
                      >
                        <Wallet className="w-3 h-3 shrink-0" />
                        <span>+ Top Up</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Pilihan Cepat Member: Potong Saldo vs Beli Cash */}
                {!isCustomerCardBlocked(activeCustomer) && (
                  <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-emerald-200/70">
                    <button
                      type="button"
                      onClick={() => setSelectedPaymentMethod('SALDO')}
                      className={`py-1 px-2 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition-all cursor-pointer border ${
                        selectedPaymentMethod === 'SALDO'
                          ? 'bg-emerald-700 text-white border-emerald-800 shadow-2xs'
                          : 'bg-white hover:bg-emerald-50 text-emerald-800 border-emerald-300'
                      }`}
                    >
                      <Wallet className="w-3 h-3 shrink-0" />
                      <span>Potong Saldo</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedPaymentMethod('CASH')}
                      className={`py-1 px-2 rounded-lg text-[10px] font-extrabold flex items-center justify-center gap-1 transition-all cursor-pointer border ${
                        selectedPaymentMethod === 'CASH'
                          ? 'bg-sky-700 text-white border-sky-800 shadow-2xs'
                          : 'bg-white hover:bg-sky-50 text-sky-800 border-sky-300'
                      }`}
                    >
                      <Coins className="w-3 h-3 shrink-0" />
                      <span>Beli Cash</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Cross-Branch Member Blocked Warning */}
            {memberBlockedInfo && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-[11px] space-y-1.5 shadow-2xs animate-fadeIn">
                <div className="flex items-start gap-2">
                  <Lock className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <div className="font-black text-rose-800">Member Terkunci di Cabang Lain!</div>
                    <div className="text-rose-700 leading-snug">
                      <b>{memberBlockedInfo.customer.name}</b> ({memberBlockedInfo.customer.code || memberBlockedInfo.customer.id}) terdaftar khusus di <b>{memberBlockedInfo.homeStoreName}</b>, tidak bisa transaksi member di <b>{memberBlockedInfo.activeStoreName}</b>.
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-end gap-1.5 pt-1 border-t border-rose-200/80">
                  <button
                    type="button"
                    onClick={() => {
                      setMemberId('');
                      onDismissMemberBlocked?.();
                    }}
                    className="px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold text-[10px] transition-colors cursor-pointer"
                  >
                    Lanjut sbg Pembeli Umum
                  </button>
                </div>
              </div>
            )}

            {/* Breakdown lines */}
            <div className="space-y-1 text-xs text-[#543c2e] pt-1 border-t border-[#f0e4d7]">
              <div className="flex justify-between">
                <span className="text-[#8a6b53]">Subtotal Barang</span>
                <span className="font-mono font-bold text-[#332219]">{formatRupiah(subtotal)}</span>
              </div>

              {wholesaleSavings > 0 && (
                <div className="flex justify-between text-[#7c4e2f] font-semibold">
                  <span className="flex items-center">
                    <Tag className="w-3 h-3 mr-1" /> Potongan Grosir
                  </span>
                  <span className="font-mono">-{formatRupiah(wholesaleSavings)}</span>
                </div>
              )}

              {discountAmount > 0 && (
                <div className="flex justify-between text-[#166534] font-semibold">
                  <span className="flex items-center">
                    <Percent className="w-3 h-3 mr-1" /> Potongan Diskon
                  </span>
                  <span className="font-mono">-{formatRupiah(discountAmount)}</span>
                </div>
              )}

              {taxAmount > 0 && (
                <div className="flex justify-between text-[#8a6b53]">
                  <span>PPN ({taxRate}%)</span>
                  <span className="font-mono font-bold text-[#332219]">{formatRupiah(taxAmount)}</span>
                </div>
              )}
            </div>

            {/* SOLID RICH GRAND TOTAL CARD */}
            <div className="px-3.5 py-2.5 bg-[#7c4e2f] text-white rounded-xl shadow-xs space-y-1 border border-[#5c3c26]">
              <div className="flex items-center justify-between text-[11px] font-bold text-[#fde68a] uppercase tracking-wider">
                <span>Total Tagihan Pembayaran</span>
                <span className="text-[11px] text-white/90 font-semibold">{totalItemCount} Item</span>
              </div>
              <div className="font-mono font-black text-2xl sm:text-3xl text-white tracking-tight leading-none pt-0.5 tabular-nums">
                {formatRupiah(grandTotal)}
              </div>
            </div>

          </div>

          {/* CARD 2: METODE BAYAR & CASH/NON-CASH (Fills Remaining Space Ergonomically) */}
          <div className="bg-white rounded-2xl border border-[#e4d5c7] p-3 shadow-xs flex flex-col justify-between gap-2.5 lg:flex-1 lg:min-h-0">
            
            {/* 1. Payment Method 6-Grid (Termasuk Pilihan Input Invoice Langsung) */}
            <div className="space-y-1.5 shrink-0">
              <label className="text-[10px] font-extrabold text-[#8a6b53] uppercase tracking-wider block">
                Metode Pembayaran / Invoice
              </label>
              <div className={`grid grid-cols-3 ${isEvsaStore ? 'sm:grid-cols-5' : 'sm:grid-cols-6'} gap-1.5`}>
                {[
                  { id: 'CASH', label: 'Tunai', icon: Coins },
                  ...(!isEvsaStore ? [{ id: 'SALDO', label: 'Saldo', icon: Wallet }] : []),
                  { id: 'QRIS', label: 'QRIS', icon: QrCode },
                  { id: 'DEBIT', label: 'Debit', icon: CreditCard },
                  { id: 'TRANSFER', label: 'Transfer', icon: Smartphone },
                  { id: 'INVOICE', label: 'Invoice', icon: FileText }
                ].map((m) => {
                  const Icon = m.icon;
                  const isSelected = selectedPaymentMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        if (m.id === 'INVOICE') {
                          onOpenDirectInvoice?.();
                        } else {
                          setSelectedPaymentMethod(m.id as any);
                        }
                      }}
                      className={`py-2 px-1 rounded-xl border flex flex-col items-center justify-center space-y-1 text-center transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[#7c4e2f] border-[#5c3c26] text-white font-bold shadow-xs'
                          : 'bg-[#fcf8f4] border-[#ebdccf] text-[#5c3c26] hover:bg-[#faebd7] hover:border-[#dfcebe]'
                      }`}
                    >
                      <Icon className={`w-4 h-4 ${isSelected ? 'text-[#fde68a]' : 'text-[#7c4e2f]'}`} />
                      <span className="text-[10px] leading-none font-bold">{m.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* 2. Middle Section: Cash Input & Ergonomic Widgets */}
            {selectedPaymentMethod === 'CASH' ? (
              <div className="flex flex-col justify-between gap-2.5 bg-[#fcf8f4] p-3 rounded-xl border border-[#ebdccf] lg:flex-1 lg:min-h-0 lg:overflow-y-auto scrollbar-thin">
                
                {/* Input Cash Received (Besar, Tegas & Mudah Dibaca Kasir) */}
                <div className="space-y-1.5 shrink-0">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="cash-received-input"
                      className="font-extrabold text-[#5c3c26] flex items-center text-xs uppercase tracking-wide"
                    >
                      <Coins className="w-4 h-4 mr-1.5 text-[#7c4e2f]" /> Uang Diterima (Tunai)
                    </label>
                    {cashGivenInput && (
                      <button
                        type="button"
                        onClick={() => setCashGivenInput('')}
                        className="text-[11px] font-bold text-rose-600 hover:text-rose-800 px-1.5 py-0.5 rounded hover:bg-rose-50 transition-colors cursor-pointer"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none font-mono font-black text-lg text-[#8a6b53]">
                      Rp
                    </span>
                    <input
                      id="cash-received-input"
                      type="text"
                      inputMode="numeric"
                      value={
                        cashGivenInput
                          ? String(parseInt(String(cashGivenInput).replace(/\D/g, ''), 10) || 0).replace(
                              /\B(?=(\d{3})+(?!\d))/g,
                              '.'
                            )
                          : ''
                      }
                      onChange={(e) => {
                        setCashGivenInput(e.target.value.replace(/\D/g, ''));
                        if (cashWarningMsg) setCashWarningMsg(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && cartItems.length > 0 && !isPaymentProcessing) {
                          e.preventDefault();
                          openPrintConfirmationModal();
                        }
                      }}
                      placeholder={grandTotal > 0 ? grandTotal.toLocaleString('id-ID') : '0'}
                      className="w-full pl-11 pr-3.5 py-2.5 text-right font-mono font-black text-2xl sm:text-3xl bg-white border-2 border-[#d4b89c] rounded-xl text-[#2a1a12] placeholder:text-[#cbb5a2] focus:border-[#7c4e2f] focus:ring-2 focus:ring-[#7c4e2f]/20 focus:outline-hidden shadow-xs tabular-nums transition-all"
                    />
                  </div>
                  {cashWarningMsg && (
                    <div className="text-[11px] font-extrabold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1 animate-fadeIn">
                      ⚠️ {cashWarningMsg}
                    </div>
                  )}
                </div>

                {/* Kembalian / Kurang Bayar Banner (Selalu Tampil Jelas & Besar) */}
                <div className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl border-2 shrink-0 transition-colors ${
                  effectiveCash === 0
                    ? 'bg-white border-[#e4d5c7] text-[#5c3c26]'
                    : isCashSufficient
                      ? 'bg-[#edf5ee] border-[#9fd0aa] text-[#166534]'
                      : 'bg-[#fff1f2] border-[#fda4af] text-rose-800'
                }`}>
                  <div className="flex flex-col">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider opacity-80">
                      {effectiveCash === 0
                        ? 'Estimasi Kembalian'
                        : isCashSufficient
                          ? 'Uang Kembalian'
                          : 'Uang Kurang Bayar'}
                    </span>
                    <span className="text-[11px] font-semibold opacity-75">
                      {effectiveCash === 0
                        ? 'Ketik nominal atau pilih cepat'
                        : isCashSufficient
                          ? 'Siap cetak nota (F9 / Enter)'
                          : 'Tambahkan nominal tunai'}
                    </span>
                  </div>
                  <span className="font-mono font-black text-xl sm:text-2xl tabular-nums">
                    {effectiveCash === 0
                      ? formatRupiah(0)
                      : isCashSufficient
                        ? formatRupiah(changeDue)
                        : formatRupiah(grandTotal - cashGivenNumber)}
                  </span>
                </div>

                {/* Quick Cash Presets in Comfortable 4x2 Grid */}
                <div className="space-y-1 shrink-0">
                  <div className="text-[10px] font-bold text-[#8a6b53] uppercase tracking-wider">
                    Nominal Cepat
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleSetCashPreset(grandTotal)}
                      className="py-2 px-1.5 bg-[#faebd7] hover:bg-[#f2d8b7] text-[#5c3c26] border border-[#dfbf9c] rounded-xl text-xs font-extrabold transition-all active:scale-95 shadow-2xs cursor-pointer"
                    >
                      Uang Pas
                    </button>
                    {smartCashPresets.slice(0, 6).map((amt) => (
                      <button
                        key={amt}
                        type="button"
                        onClick={() => handleSetCashPreset(amt)}
                        className={`py-2 px-1.5 border rounded-xl text-xs font-mono font-extrabold transition-all active:scale-95 shadow-2xs cursor-pointer ${
                          cashGivenNumber === amt
                            ? 'bg-[#7c4e2f] text-white border-[#5c3c26] shadow-xs'
                            : 'bg-white hover:bg-[#faebd7] text-[#3d2617] border-[#dfcebe]'
                        }`}
                      >
                        {formatPresetText(amt)}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setCashGivenInput('')}
                      className="py-2 px-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-xl text-xs font-extrabold transition-all active:scale-95 shadow-2xs cursor-pointer"
                      title="Kosongkan Uang Diterima"
                    >
                      Hapus
                    </button>
                  </div>
                </div>

                {/* CONDITIONAL: MODE DESKTOP (Widgets) vs MODE TOUCHSCREEN (Numpad) */}
                {!isTouchscreenMode ? (
                  /* DESKTOP MODE WIDGETS: Compact Shift Info, Last Item & Hotkeys (Tanpa Ruang Kosong Menganga) */
                  <div className="flex flex-col gap-2 pt-1 shrink-0">
                    
                    {/* Live Kasir Status & Shift Info */}
                    <div className={`p-2.5 rounded-xl border flex flex-col space-y-1 text-xs shadow-2xs ${
                      customDate ? 'bg-amber-50/90 border-amber-300 ring-1 ring-amber-400/30' : 'bg-white border-[#e4d5c7]'
                    }`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center space-x-2 min-w-0">
                          <div className={`w-2.5 h-2.5 rounded-full shrink-0 ${customDate ? 'bg-amber-500 animate-ping' : 'bg-emerald-500 animate-ping'}`} />
                          <div className="min-w-0">
                            <div className="font-extrabold text-[#332219] text-xs truncate">
                              {cashierName} • {getShiftDisplayLabel(activeShift, shiftCfg)}
                            </div>
                            <div className="text-[10px] text-[#8a6b53] flex items-center gap-1.5">
                              <span>
                                {customDate
                                  ? '⚠️ Mode Backdate Aktif'
                                  : `Jam ${getShiftTimeRangeLabel(activeShift, shiftCfg)}`}
                              </span>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <div className="inline-flex rounded-lg border border-[#dfcebe] bg-[#f5ebe0] p-0.5 text-[10px] font-extrabold">
                            <button
                              type="button"
                              onClick={() => handleSwitchShift('PAGI')}
                              className={`px-1.5 py-0.5 rounded-md transition-all cursor-pointer ${
                                activeShift === 'PAGI'
                                  ? 'bg-amber-600 text-white shadow-2xs'
                                  : 'text-[#6c4b36] hover:text-[#332219]'
                              }`}
                              title={`${shiftCfg.pagiLabel} (${shiftCfg.pagiStart}–${shiftCfg.pagiEnd})`}
                            >
                              Pagi
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSwitchShift('SORE')}
                              className={`px-1.5 py-0.5 rounded-md transition-all cursor-pointer ${
                                activeShift === 'SORE'
                                  ? 'bg-indigo-600 text-white shadow-2xs'
                                  : 'text-[#6c4b36] hover:text-[#332219]'
                              }`}
                              title={`${shiftCfg.soreLabel} (${shiftCfg.soreStart}–${shiftCfg.soreEnd})`}
                            >
                              Sore
                            </button>
                          </div>
                          <LiveDigitalClock />
                        </div>
                      </div>

                      {customDate && (
                        <div className="pt-1 mt-0.5 border-t border-amber-200/80 flex items-center justify-between">
                          <div className="flex items-center space-x-1 text-amber-900 font-semibold text-[10px] truncate max-w-[190px]">
                            <Calendar className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                            <span className="truncate">Tgl: <b className="font-mono">{new Date(customDate).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })} {new Date(customDate).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</b></span>
                          </div>
                          <div className="flex items-center space-x-1 shrink-0">
                            <button
                              type="button"
                              onClick={handleOpenBackdateModal}
                              className="text-[9px] font-bold text-amber-800 hover:text-amber-950 underline px-1"
                            >
                              Ubah
                            </button>
                            <span className="text-amber-300">•</span>
                            <button
                              type="button"
                              onClick={handleResetBackdate}
                              className="text-[9px] font-bold text-rose-600 hover:text-rose-800 px-1"
                            >
                              Reset
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Highlight Last Scanned Item */}
                    {lastScannedItem && (
                      <div className="p-2.5 rounded-xl border border-[#cce2cf] bg-[#f8fdf9] flex items-center justify-between text-xs shadow-2xs">
                        <div className="flex items-center space-x-2 min-w-0">
                          <ShoppingBag className="w-4 h-4 text-[#166534] shrink-0" />
                          <div className="min-w-0">
                            <div className="text-[10px] text-[#166534] font-bold">Item Terakhir Ditambahkan:</div>
                            <div className="font-bold text-xs text-[#2a1a12] truncate max-w-[180px]">
                              {lastScannedItem.product_name}
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono font-bold text-xs text-[#166534]">
                            {lastScannedItem.qty}x {formatRupiah(lastScannedItem.price_applied)}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Keyboard Shortcut Helper Grid */}
                    {!activeMemberDisplayName && (
                      <div className="grid grid-cols-2 gap-1.5 text-[11px] text-[#5c3c26]">
                        <div className="p-2 bg-white rounded-xl border border-[#ebdccf] flex items-center space-x-1.5 shadow-2xs">
                          <kbd className="px-1.5 py-0.5 bg-[#faebd7] text-[#7c4e2f] rounded font-mono font-bold text-[10px]">F1</kbd>
                          <span className="font-semibold">Cari / Scan</span>
                        </div>
                        <div className="p-2 bg-white rounded-xl border border-[#ebdccf] flex items-center space-x-1.5 shadow-2xs">
                          <kbd className="px-1.5 py-0.5 bg-[#faebd7] text-[#7c4e2f] rounded font-mono font-bold text-[10px]">F7</kbd>
                          <span className="font-semibold">ID Member</span>
                        </div>
                        <div className="p-2 bg-white rounded-xl border border-[#ebdccf] flex items-center space-x-1.5 shadow-2xs">
                          <kbd className="px-1.5 py-0.5 bg-[#faebd7] text-[#7c4e2f] rounded font-mono font-bold text-[10px]">F8</kbd>
                          <span className="font-semibold">Tunda Nota</span>
                        </div>
                        <div className="p-2 bg-white rounded-xl border border-[#ebdccf] flex items-center space-x-1.5 shadow-2xs">
                          <kbd className="px-1.5 py-0.5 bg-[#166534] text-white rounded font-mono font-bold text-[10px]">F9</kbd>
                          <span className="font-bold text-[#166534]">Bayar / Cetak</span>
                        </div>
                      </div>
                    )}

                  </div>
                ) : (
                  /* TOUCHSCREEN MODE: Fullsize Keyboard Numpad (4x4 Grid) */
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5 min-h-[160px] lg:flex-1 lg:min-h-0">
                    {/* Row 1: 7, 8, 9, Backspace */}
                    <button type="button" onClick={() => handleNumpadKey('7')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">7</button>
                    <button type="button" onClick={() => handleNumpadKey('8')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">8</button>
                    <button type="button" onClick={() => handleNumpadKey('9')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">9</button>
                    <button type="button" onClick={() => handleNumpadKey('BACKSPACE')} className="rounded-lg bg-amber-50 border border-amber-200 hover:bg-amber-100 font-mono font-bold text-amber-800 shadow-2xs active:scale-95 flex items-center justify-center" title="Hapus satu angka">
                      <Delete className="w-4 h-4" />
                    </button>

                    {/* Row 2: 4, 5, 6, Clear */}
                    <button type="button" onClick={() => handleNumpadKey('4')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">4</button>
                    <button type="button" onClick={() => handleNumpadKey('5')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">5</button>
                    <button type="button" onClick={() => handleNumpadKey('6')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">6</button>
                    <button type="button" onClick={() => handleNumpadKey('CLEAR')} className="rounded-lg bg-rose-50 border border-rose-200 hover:bg-rose-100 font-mono font-bold text-xs text-rose-700 shadow-2xs active:scale-95 flex items-center justify-center" title="Bersihkan input">C</button>

                    {/* Row 3: 1, 2, 3, 00 */}
                    <button type="button" onClick={() => handleNumpadKey('1')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">1</button>
                    <button type="button" onClick={() => handleNumpadKey('2')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">2</button>
                    <button type="button" onClick={() => handleNumpadKey('3')} className="rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">3</button>
                    <button type="button" onClick={() => handleNumpadKey('00')} className="rounded-lg bg-[#faebd7] border border-[#ebdccf] hover:bg-[#eed7c4] font-mono font-bold text-xs text-[#7c4e2f] shadow-2xs active:scale-95 flex items-center justify-center">00</button>

                    {/* Row 4: 0 (Double width like PC numpad), 000, Pas */}
                    <button type="button" onClick={() => handleNumpadKey('0')} className="col-span-2 rounded-lg bg-white border border-[#dfcebe] hover:bg-[#fbf7f2] font-mono font-extrabold text-sm text-[#332219] shadow-2xs active:scale-95 flex items-center justify-center">0</button>
                    <button type="button" onClick={() => handleNumpadKey('000')} className="rounded-lg bg-[#faebd7] border border-[#ebdccf] hover:bg-[#eed7c4] font-mono font-bold text-xs text-[#7c4e2f] shadow-2xs active:scale-95 flex items-center justify-center">000</button>
                    <button type="button" onClick={() => handleNumpadKey('UANG_PAS')} className="rounded-lg bg-[#166534] border border-[#14532d] hover:bg-[#14532d] text-white font-bold text-[10px] shadow-2xs active:scale-95 flex items-center justify-center leading-tight text-center px-1">Pas</button>
                  </div>
                )}

              </div>
            ) : (
              /* Non-Cash Saldo / QRIS / Debit / Transfer Info Box */
              <div className="flex flex-col items-center justify-center p-2 sm:p-2.5 bg-[#fcf8f4] rounded-xl border border-[#ebdccf] text-center space-y-1.5 lg:flex-1 lg:min-h-0 overflow-y-auto scrollbar-thin">
                {selectedPaymentMethod === 'SALDO' ? (
                  <div className="w-full space-y-1.5">
                    <div className="flex items-center justify-center gap-1.5">
                      <div className="w-6 h-6 bg-emerald-100 rounded-lg border border-emerald-300 flex items-center justify-center text-emerald-800 shadow-2xs shrink-0">
                        <Wallet className="w-3.5 h-3.5" />
                      </div>
                      <span className="text-xs font-black text-slate-800">Pembayaran Saldo Member</span>
                    </div>
                    
                    {activeCustomer ? (
                      <div className="bg-white p-2 rounded-xl border border-emerald-200 text-left space-y-1 font-mono text-[11px] shadow-2xs">
                        <div className="flex justify-between text-slate-600">
                          <span className="font-sans">Anggota:</span>
                          <span className="font-bold text-slate-800 truncate max-w-[150px] font-sans">{activeCustomer.name}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span className="font-sans">Saldo Saat Ini:</span>
                          <span className="font-bold text-emerald-700">{formatRupiah(Number(activeCustomer.deposit_balance) || 0)}</span>
                        </div>
                        <div className="flex justify-between text-slate-600">
                          <span className="font-sans">Total Belanja:</span>
                          <span className="font-bold text-rose-700">-{formatRupiah(grandTotal)}</span>
                        </div>
                        <div className="border-t border-dashed border-slate-200 pt-1 flex justify-between font-extrabold">
                          <span className="font-sans">Sisa Saldo:</span>
                          <span className={(Number(activeCustomer.deposit_balance) || 0) >= grandTotal ? 'text-emerald-700 font-black' : 'text-rose-600 font-black'}>
                            {formatRupiah((Number(activeCustomer.deposit_balance) || 0) - grandTotal)}
                          </span>
                        </div>

                        {(Number(activeCustomer.deposit_balance) || 0) < grandTotal ? (
                          <div className="pt-0.5">
                            <div className="text-[10px] text-rose-600 font-bold font-sans mb-1 text-center">
                              ⚠️ Saldo kurang Rp {(grandTotal - (Number(activeCustomer.deposit_balance) || 0)).toLocaleString('id-ID')}
                            </div>
                            <button
                              type="button"
                              onClick={() => setIsTopUpModalOpen(true)}
                              className="w-full py-1 px-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[10px] font-extrabold font-sans flex items-center justify-center gap-1 shadow-xs cursor-pointer active:scale-95"
                            >
                              <Plus className="w-3 h-3" />
                              <span>Top Up Saldo Sekarang</span>
                            </button>
                          </div>
                        ) : (
                          <div className="text-[10px] text-emerald-700 font-sans font-bold text-center bg-emerald-50 py-0.5 rounded-md border border-emerald-200">
                            ✓ Saldo mencukupi untuk pembayaran
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="bg-amber-50 p-2 rounded-xl border border-amber-300 text-amber-900 text-left space-y-1 text-xs">
                        <p className="font-bold">⚠️ Belum Ada Member Dipilih</p>
                        <p className="text-[11px] text-amber-800 leading-snug">
                          Ketik nama/kode anggota pada kolom pelanggan di atas, atau klik tombol <b>Member</b>.
                        </p>
                        <button
                          type="button"
                          onClick={onOpenMemberModal}
                          className="w-full py-1 px-2 bg-[#7c4e2f] hover:bg-[#5c3c26] text-white rounded-lg text-[10px] font-bold shadow-xs cursor-pointer"
                        >
                          Cari & Pilih Member
                        </button>
                      </div>
                    )}
                  </div>
                ) : selectedPaymentMethod === 'QRIS' ? (
                  <>
                    <div className="w-12 h-12 bg-white rounded-xl border border-[#dfcebe] flex items-center justify-center text-[#7c4e2f] shadow-2xs">
                      <QrCode className="w-7 h-7" />
                    </div>
                    <div className="text-xs font-bold text-[#332219]">Pembayaran QRIS Dinamis</div>
                    <div className="text-[11px] text-[#8a6b53] max-w-[200px]">
                      Tampilkan QRIS ke pelanggan untuk scan via BCA, Mandiri, Gopay, OVO, ShopeePay.
                    </div>
                  </>
                ) : selectedPaymentMethod === 'DEBIT' ? (
                  <>
                    <div className="w-12 h-12 bg-white rounded-xl border border-[#dfcebe] flex items-center justify-center text-[#7c4e2f] shadow-2xs">
                      <CreditCard className="w-7 h-7" />
                    </div>
                    <div className="text-xs font-bold text-[#332219]">Mesin EDC / Kartu Debit</div>
                    <div className="text-[11px] text-[#8a6b53] max-w-[200px]">
                      Gesek kartu pada EDC toko. Tekan tombol Bayar setelah slip EDC keluar.
                    </div>
                  </>
                ) : (
                  <>
                    <div className="w-12 h-12 bg-white rounded-xl border border-[#dfcebe] flex items-center justify-center text-[#7c4e2f] shadow-2xs">
                      <Smartphone className="w-7 h-7" />
                    </div>
                    <div className="text-xs font-bold text-[#332219]">Transfer Bank Langsung</div>
                    <div className="text-[11px] text-[#8a6b53] max-w-[200px]">
                      Konfirmasi mutasi rekening bank sebelum menekan tombol Proses Bayar.
                    </div>
                  </>
                )}
              </div>
            )}

            {/* 3. Main Action Buttons: 1-Click Direct Receipt Print */}
            <div className="space-y-1.5 pt-0.5 shrink-0">
              <button
                type="button"
                onClick={handleTriggerPayment}
                disabled={cartItems.length === 0 || isPaymentProcessing}
                className="w-full py-3.5 px-4 bg-[#166534] hover:bg-[#14532d] disabled:opacity-40 disabled:cursor-not-allowed text-white font-black rounded-xl shadow-md flex items-center justify-center space-x-2 text-base tracking-wide transition-all active:scale-[0.98] cursor-pointer"
              >
                {isPaymentProcessing ? (
                  <div className="flex items-center space-x-2">
                    <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                    <span>Memproses Transaksi...</span>
                  </div>
                ) : (
                  <>
                    <CreditCard className="w-5 h-5 text-amber-300" />
                    <span>PROSES BAYAR & CETAK (F9)</span>
                  </>
                )}
              </button>

              {/* Secondary Buttons */}
              <div className="grid grid-cols-2 gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={onOpenDirectInvoice}
                  className="py-1.5 px-2 bg-[#fcf8f4] hover:bg-[#faebd7] text-[#5c3c26] border border-[#ebdccf] rounded-lg font-bold flex items-center justify-center space-x-1.5 transition-colors shadow-2xs cursor-pointer"
                  title="Buat & Input Invoice Penjualan Langsung (Tempo / Lunas)"
                >
                  <FileText className="w-3.5 h-3.5 text-[#7c4e2f]" />
                  <span>Input Invoice</span>
                </button>
                <button
                  type="button"
                  onClick={onOpenRecentTrx}
                  className="py-1.5 px-2 bg-[#fcf8f4] hover:bg-[#faebd7] text-[#5c3c26] border border-[#ebdccf] rounded-lg font-bold flex items-center justify-center space-x-1.5 transition-colors shadow-2xs cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5 text-[#7c4e2f]" />
                  <span>Cetak Ulang Nota</span>
                </button>
              </div>
            </div>

          </div>

        </div>

      </div>

      {/* POPUP KONFIRMASI CETAK NOTA (F9 -> Uang Diterima -> Enter -> Pilih Cetak / Tidak Tanpa Mouse!) */}
      {isPrintConfirmOpen && (
        <div className="fixed inset-0 z-[80] bg-stone-950/60 backdrop-blur-xs flex items-center justify-center p-4 animate-fadeIn">
          <div className="bg-white border-2 border-[#7c4e2f] w-full max-w-md rounded-3xl shadow-2xl overflow-hidden animate-scaleUp">
            <div className="px-5 py-4 bg-gradient-to-r from-[#6f4021] to-[#8f5b34] text-white flex items-center justify-between">
              <div className="flex items-center space-x-2.5">
                <div className="p-2 rounded-xl bg-white/15 text-[#fde68a]">
                  <Printer className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base leading-tight">Cetak Struk / Nota?</h3>
                  <p className="text-[11px] text-amber-100/90">
                    Gunakan panah ← → lalu tekan Enter (atau tekan Y / N)
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsPrintConfirmOpen(false)}
                className="p-1.5 rounded-xl text-amber-100 hover:bg-white/15 cursor-pointer"
                title="Batal (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 bg-[#fcf9f5]">
              {/* Ringkasan Nominal Besar */}
              <div className="p-4 rounded-2xl bg-white border border-[#e4d5c7] space-y-2 shadow-2xs">
                <div className="flex items-center justify-between text-xs text-[#634837]">
                  <span>Metode Bayar</span>
                  <span className="font-extrabold px-2 py-0.5 rounded-lg bg-[#faebd7] text-[#7c4e2f]">
                    {selectedPaymentMethod}
                  </span>
                </div>
                {activeMemberDisplayName && (
                  <div className="flex items-center justify-between text-xs text-[#634837]">
                    <span>Pelanggan</span>
                    <span className="font-extrabold text-[#2a1a12] truncate max-w-[200px]">
                      {activeMemberDisplayName}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between text-sm text-[#5c3c26] pt-1 border-t border-[#f0e4d7]">
                  <span className="font-bold">Total Belanja</span>
                  <span className="font-mono font-black text-base text-[#2a1a12] tabular-nums">
                    {formatRupiah(grandTotal)}
                  </span>
                </div>
                {selectedPaymentMethod === 'CASH' && (
                  <>
                    <div className="flex items-center justify-between text-sm text-[#5c3c26]">
                      <span className="font-bold">Uang Diterima</span>
                      <span className="font-mono font-black text-base text-[#2a1a12] tabular-nums">
                        {formatRupiah(cashGivenNumber > 0 ? cashGivenNumber : grandTotal)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between pt-2 border-t-2 border-dashed border-[#dfcebe]">
                      <span className="font-extrabold text-sm text-[#166534]">KEMBALIAN</span>
                      <span className="font-mono font-black text-2xl text-[#166534] tabular-nums">
                        {formatRupiah(Math.max(0, (cashGivenNumber > 0 ? cashGivenNumber : grandTotal) - grandTotal))}
                      </span>
                    </div>
                  </>
                )}
              </div>

              {/* 2 Tombol Pilihan Keyboard-First */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onMouseEnter={() => setPrintConfirmChoice('PRINT')}
                  onClick={() => executeFinalPayment(true)}
                  className={`py-3.5 px-3 rounded-2xl font-black text-sm flex flex-col items-center justify-center gap-1 transition-all cursor-pointer border-2 ${
                    printConfirmChoice === 'PRINT'
                      ? 'bg-[#166534] text-white border-[#14532d] ring-4 ring-emerald-500/30 scale-[1.02] shadow-lg'
                      : 'bg-white text-[#166534] border-[#cce2cf] hover:bg-[#edf5ee]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Printer className="w-4 h-4" />
                    <span>YA, CETAK NOTA</span>
                  </div>
                  <span className={`text-[10px] font-mono ${printConfirmChoice === 'PRINT' ? 'text-emerald-200' : 'text-emerald-700'}`}>
                    [Enter] / [Y]
                  </span>
                </button>

                <button
                  type="button"
                  onMouseEnter={() => setPrintConfirmChoice('NO_PRINT')}
                  onClick={() => executeFinalPayment(false)}
                  className={`py-3.5 px-3 rounded-2xl font-black text-sm flex flex-col items-center justify-center gap-1 transition-all cursor-pointer border-2 ${
                    printConfirmChoice === 'NO_PRINT'
                      ? 'bg-[#7c4e2f] text-white border-[#5c3c26] ring-4 ring-amber-500/30 scale-[1.02] shadow-lg'
                      : 'bg-white text-[#5c3c26] border-[#dfcebe] hover:bg-[#faebd7]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Check className="w-4 h-4" />
                    <span>TIDAK CETAK</span>
                  </div>
                  <span className={`text-[10px] font-mono ${printConfirmChoice === 'NO_PRINT' ? 'text-amber-200' : 'text-[#8a6b53]'}`}>
                    [→ + Enter] / [N]
                  </span>
                </button>
              </div>

              <div className="text-center text-[11px] text-[#8a6b53] font-semibold">
                Tekan <kbd className="px-1.5 py-0.5 bg-white border border-[#dfcebe] rounded font-mono text-[10px]">Esc</kbd> untuk kembali mengubah nominal pembayaran
              </div>
            </div>
          </div>
        </div>
      )}

      {/* FULL-SCREEN VIEW: DAFTAR NOTA TERTUNDA (HOLD LIST) */}
      {isHeldModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#fcf9f5] flex flex-col w-screen h-screen overflow-hidden animate-fadeIn">
          <div className="bg-[#fcf9f5] w-full h-full flex flex-col overflow-hidden">
            
            {/* Header */}
            <div className="px-4 sm:px-6 lg:px-8 py-4 bg-gradient-to-r from-[#7c4e2f] to-[#96633b] text-white flex items-center justify-between shrink-0 border-b border-[#5e3519]">
              <div className="flex items-center space-x-3">
                <div className="p-2 rounded-xl bg-[#543017] text-amber-200 border border-[#9b663b]/50">
                  <Clock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-black text-base sm:text-lg">Daftar Nota Transaksi Tertunda ({heldCarts.length})</h3>
                  <p className="text-xs text-[#fcefe3]">Pilih nota parkir untuk dilanjutkan ke keranjang kasir</p>
                </div>
              </div>
              <button 
                onClick={() => setIsHeldModalOpen(false)}
                className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
              >
                <X className="w-4 h-4" />
                <span>Tutup</span>
              </button>
            </div>

            {/* List */}
            <div className="p-4 sm:p-6 overflow-y-auto flex-1">
              <div className="max-w-3xl mx-auto space-y-3">
                {heldCarts.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#e4d5c7] p-12 text-center space-y-2">
                    <Clock className="w-10 h-10 text-[#a08573] mx-auto opacity-60" />
                    <p className="text-sm font-bold text-[#332219]">Tidak ada nota tertunda</p>
                    <p className="text-xs text-[#8a6b53]">Gunakan tombol Tunda di kasir untuk memarkir keranjang sementara.</p>
                  </div>
                ) : (
                  heldCarts.map((hold) => (
                    <div
                      key={hold.id}
                      onClick={() => handleRestoreCart(hold)}
                      className="p-4 rounded-2xl bg-white border border-[#ebdccf] hover:border-[#7c4e2f] hover:bg-[#faebd7]/40 transition-all cursor-pointer flex items-center justify-between group shadow-2xs"
                    >
                      <div>
                        <div className="flex items-center flex-wrap gap-2">
                          <span className="font-mono font-bold text-xs text-[#7c4e2f] bg-[#fcf8f4] px-2 py-0.5 rounded border border-[#dfcebe]">
                            {hold.id}
                          </span>
                          <span className="text-[11px] text-[#8a6b53] font-medium">{hold.timestamp}</span>
                          {(hold.customerName || hold.memberId) && (
                            <span className="text-[10px] bg-[#edf5ee] text-[#166534] px-2 py-0.5 rounded-md font-bold border border-[#cce2cf]">
                              Member: {hold.customerName || hold.memberId}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#5c3c26] mt-1.5 font-medium">
                          {hold.items.length} jenis barang ({hold.items.reduce((acc, i) => acc + i.qty, 0)} total pcs)
                        </div>
                        <div className="font-black text-base tabular-nums text-[#7c4e2f] mt-0.5">
                          {formatRupiah(hold.subtotal)}
                        </div>
                      </div>

                      <div className="flex items-center space-x-2">
                        <button
                          type="button"
                          onClick={(e) => handleDeleteHeldCart(hold.id, e)}
                          className="p-2 rounded-xl text-[#a08573] hover:text-rose-700 hover:bg-rose-50 transition-colors"
                          title="Hapus nota tunda ini"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          className="px-3.5 py-2 rounded-xl bg-[#7c4e2f] text-white text-xs font-bold shadow-xs group-hover:bg-[#683f24] transition-colors"
                        >
                          Buka Nota
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

          </div>
        </div>
      )}

      {/* FULL-SCREEN VIEW: Dynamic Tax Rate Setting */}
      {isTaxModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#fcf9f5] flex flex-col w-screen h-screen overflow-hidden animate-fadeIn">
          <div className="px-4 sm:px-6 lg:px-8 py-4 bg-gradient-to-r from-[#7c4e2f] to-[#96633b] text-white flex items-center justify-between shrink-0 border-b border-[#5e3519]">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded-xl bg-[#543017] text-amber-200 border border-[#9b663b]/50">
                <Percent className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-black text-base text-white">Atur Persentase Pajak (PPN)</h4>
                <p className="text-xs text-[#fcefe3]">Sesuaikan tarif pajak transaksi kasir</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsTaxModalOpen(false)}
              className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <X className="w-4 h-4" />
              <span>Tutup</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-8 flex items-start justify-center">
            <div className="bg-white border border-[#e5d0be] w-full max-w-lg rounded-3xl shadow-sm p-6 space-y-5">
              {/* Quick Preset Buttons */}
              <div>
                <label className="text-xs font-bold text-[#5c3c26] block mb-2">Pilihan Cepat Tarif Pajak:</label>
                <div className="grid grid-cols-5 gap-2">
                  {[0, 5, 10, 11, 12].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        onTaxRateChange?.(preset);
                        setTempTaxRate(String(preset));
                        setIsTaxModalOpen(false);
                      }}
                      className={`py-2.5 rounded-xl text-xs font-extrabold border transition-all ${
                        taxRate === preset 
                          ? 'bg-[#166534] text-white border-[#166534] shadow-xs' 
                          : 'bg-[#fcf9f5] text-[#5c3c26] border-[#ddc3aa] hover:bg-[#faebd7]'
                      }`}
                    >
                      {preset}%
                    </button>
                  ))}
                </div>
              </div>

              {/* Custom Input */}
              <div>
                <label className="text-xs font-bold text-[#5c3c26] block mb-2">Atau Masukkan Angka Bebas (%):</label>
                <div className="relative">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={tempTaxRate}
                    onChange={(e) => setTempTaxRate(e.target.value)}
                    placeholder="Contoh: 11"
                    className="w-full pl-3.5 pr-9 py-2.5 rounded-xl bg-[#fcf9f5] border border-[#ddc3aa] text-sm font-bold text-[#3d2617] focus:outline-none focus:border-[#96633b] focus:bg-white"
                  />
                  <span className="absolute right-3.5 top-2.5 text-stone-500 font-bold text-sm">%</span>
                </div>
              </div>

              <div className="flex items-center justify-end space-x-2.5 pt-2 border-t border-[#f0e4d7]">
                <button
                  type="button"
                  onClick={() => setIsTaxModalOpen(false)}
                  className="px-5 py-2.5 rounded-xl bg-stone-100 hover:bg-stone-200 text-stone-700 text-xs font-bold"
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const parsed = parseFloat(tempTaxRate);
                    if (!isNaN(parsed) && parsed >= 0) {
                      onTaxRateChange?.(parsed);
                    }
                    setIsTaxModalOpen(false);
                  }}
                  className="px-6 py-2.5 rounded-xl bg-[#96633b] hover:bg-[#83532e] text-white text-xs font-extrabold shadow-xs transition-all active:scale-95"
                >
                  Terapkan Tarif Pajak
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Top Up Saldo Member Langsung dari Kasir */}
      {isTopUpModalOpen && activeCustomer && (
        <MemberTopUpModal
          isOpen={isTopUpModalOpen}
          onClose={() => setIsTopUpModalOpen(false)}
          member={activeCustomer}
          activeStoreId={currentBranchId}
          onTopUpSuccess={(updatedCust) => {
            setCustomersList((prev) => prev.map(c => c.id === updatedCust.id ? updatedCust : c));
          }}
        />
      )}

      {/* FULL-SCREEN VIEW: Backdate / Custom Tanggal & Waktu Transaksi */}
      {isBackdateModalOpen && (
        <div className="fixed inset-0 z-50 bg-[#fcf9f5] flex flex-col w-screen h-screen overflow-hidden animate-fadeIn">
          <div className="px-4 sm:px-6 lg:px-8 py-4 bg-gradient-to-r from-[#7c4e2f] to-[#96633b] text-white flex items-center justify-between shrink-0 border-b border-[#5e3519]">
            <div className="flex items-center space-x-3">
              <div className="p-2 rounded-xl bg-[#543017] text-amber-200 border border-[#9b663b]/50">
                <Calendar className="w-5 h-5" />
              </div>
              <div>
                <h4 className="font-black text-base text-white">Atur Tanggal Transaksi (Backdate)</h4>
                <p className="text-xs text-[#fcefe3]">Catat nota lampau atau sesuaikan tanggal transaksi</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setIsBackdateModalOpen(false)}
              className="px-3.5 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold flex items-center gap-1.5"
            >
              <X className="w-4 h-4" />
              <span>Tutup</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 sm:p-8 flex items-start justify-center">
            <div className="bg-white border border-[#e5d0be] rounded-3xl w-full max-w-xl shadow-sm p-6 space-y-5">
            
              {/* Current Status Banner */}
            <div className={`p-3 rounded-xl border text-xs flex items-center justify-between ${
              customDate 
                ? 'bg-amber-50 border-amber-300 text-amber-900' 
                : 'bg-emerald-50 border-emerald-300 text-emerald-900'
            }`}>
              <div className="flex items-center space-x-2">
                <span className="text-base">{customDate ? '⚠️' : '🟢'}</span>
                <div>
                  <div className="font-bold">{customDate ? 'Mode Backdate Sedang Aktif' : 'Mode Waktu Normal (Realtime)'}</div>
                  <div className="text-[11px] text-[#5c3c26]">
                    {customDate 
                      ? `Nota dicatat pada: ${new Date(customDate).toLocaleDateString('id-ID', { weekday: 'long', day: '2-digit', month: 'long', year: 'numeric' })} pk ${new Date(customDate).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`
                      : 'Transaksi kasir otomatis menggunakan jam dan tanggal saat ini.'}
                  </div>
                </div>
              </div>
              {customDate && (
                <button
                  type="button"
                  onClick={handleResetBackdate}
                  className="px-2 py-1 bg-white hover:bg-rose-50 text-rose-700 border border-rose-300 rounded-lg text-[11px] font-bold shadow-2xs transition-all"
                >
                  Reset
                </button>
              )}
            </div>

            {/* Quick Presets Grid */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-[#8a6b53] uppercase tracking-wider block">
                Pilihan Cepat (Preset):
              </label>
              <div className="grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    const pad = (n: number) => n.toString().padStart(2, '0');
                    setTempCustomDate(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`);
                  }}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  Hari Ini
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyPresetBackdate(1, '12:00')}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  Kemarin (H-1)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyPresetBackdate(2, '12:00')}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  2 Hari Lalu
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyPresetBackdate(3, '12:00')}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  3 Hari Lalu
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyPresetBackdate(7, '12:00')}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  1 Minggu Lalu
                </button>
                <button
                  type="button"
                  onClick={handleApplyStartOfMonth}
                  className="py-2 px-2 bg-white hover:bg-[#faebd7] border border-[#ddc3aa] rounded-xl text-xs font-semibold text-[#5c3c26] text-center transition-all shadow-2xs"
                >
                  Awal Bulan
                </button>
              </div>
            </div>

            {/* Custom Datetime Input */}
            <div className="space-y-1.5">
              <label className="text-[10px] font-bold text-[#8a6b53] uppercase tracking-wider block">
                Atur Tanggal & Jam Spesifik:
              </label>
              <div className="relative">
                <input
                  type="datetime-local"
                  value={tempCustomDate}
                  onChange={(e) => setTempCustomDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-white border border-[#ddc3aa] text-xs font-bold text-[#3d2617] focus:outline-none focus:border-[#96633b] shadow-2xs"
                />
              </div>
              <p className="text-[10px] text-[#8a6b53]">
                Format: Tanggal / Bulan / Tahun beserta Jam & Menit transaksi
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center space-x-2 pt-2 border-t border-[#ebdccf]">
              <button
                type="button"
                onClick={handleResetBackdate}
                className="py-2.5 px-3 rounded-xl bg-stone-200 hover:bg-stone-300 text-stone-700 text-xs font-bold transition-all"
                title="Kembalikan ke jam & tanggal otomatis saat ini"
              >
                Reset Realtime
              </button>
              <button
                type="button"
                onClick={() => setIsBackdateModalOpen(false)}
                className="py-2.5 px-3 rounded-xl bg-white hover:bg-stone-100 border border-stone-300 text-stone-700 text-xs font-bold transition-all"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleSaveBackdate}
                className="flex-1 py-2.5 rounded-xl bg-[#96633b] hover:bg-[#83532e] text-white text-xs font-extrabold shadow-sm transition-all active:scale-95 flex items-center justify-center space-x-1.5"
              >
                <Check className="w-4 h-4" />
                <span>Terapkan Tanggal</span>
              </button>
            </div>

            </div>
          </div>
        </div>
      )}

    </div>
  );
});
