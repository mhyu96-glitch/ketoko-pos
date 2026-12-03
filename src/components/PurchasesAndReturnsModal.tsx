import React, { useState, useEffect, useMemo } from 'react';
import { 
  X, 
  Truck, 
  FileText, 
  RotateCcw, 
  Receipt, 
  Plus,
  Search,
  Trash2,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight
} from 'lucide-react';
import { db } from '../db';
import type { Purchase, PurchaseReturn, SalesReturn, Supplier, Product } from '../types';
import { formatRupiah, formatNominalDots, parseNominalDots } from '../services/escposService';
import { CustomSelect } from './CustomSelect';
import { lanService } from '../services/lanService';
import { syncService } from '../services/syncService';
import { getSupabaseClient } from '../api/supabaseClient';
import { getCurrentActiveStoreId, normalizeStoreId } from '../utils/customerAccess';

/** Supplier default AC milik CV. Tumbuh Makmur (store-01) tidak boleh tampil di toko lain */
const isAcDefaultSupplier = (s: Supplier) =>
  s.id === 'sup-001' || /distributor\s*ac|sparepart/i.test(s.name || '');

/** Filter supplier agar hanya milik toko aktif (isolasi antar toko) */
export const filterSuppliersForStore = (list: Supplier[], storeId: string): Supplier[] => {
  const active = normalizeStoreId(storeId);
  return list.filter((s) => {
    const owner = (s as any).store_id ? normalizeStoreId((s as any).store_id) : '';
    if (owner) return owner === active;
    if (active !== 'store-01' && isAcDefaultSupplier(s)) return false;
    return true;
  });
};

interface PurchasesAndReturnsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTab?: 'history' | 'purchase_return' | 'sales_return' | 'add_purchase';
  onUpdated?: () => void;
}

export const PurchasesAndReturnsModal: React.FC<PurchasesAndReturnsModalProps> = ({
  isOpen,
  onClose,
  initialTab = 'history',
  onUpdated
}) => {
  const [activeTab, setActiveTab] = useState<'history' | 'purchase_return' | 'sales_return'>(
    initialTab === 'add_purchase' ? 'history' : initialTab
  );
  const [purchases, setPurchases] = useState<Purchase[]>([]);
  const [purchaseReturns, setPurchaseReturns] = useState<PurchaseReturn[]>([]);
  const [salesReturns, setSalesReturns] = useState<SalesReturn[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [products, setProducts] = useState<Product[]>([]);

  // Filter, Expand & Pagination untuk Histori Pembelian
  const [historySearch, setHistorySearch] = useState('');
  const [historyPayFilter, setHistoryPayFilter] = useState<'ALL' | 'CASH' | 'TEMPO'>('ALL');
  const [historyPage, setHistoryPage] = useState(1);
  const [expandedPurchaseId, setExpandedPurchaseId] = useState<string | null>(null);
  const HISTORY_PAGE_SIZE = 25;

  // State: Add New Purchase
  const [isAddingPurchase, setIsAddingPurchase] = useState(false);
  const [poInvoice, setPoInvoice] = useState('');
  const [poSupplierId, setPoSupplierId] = useState('');
  const [poPaymentType, setPoPaymentType] = useState<'CASH' | 'TEMPO'>('CASH');
  const [poDueDate, setPoDueDate] = useState('');
  const [poItems, setPoItems] = useState<{
    product: Product;
    qty: number;
    old_buy_price: number;
    buy_price: number;
    old_retail_price: number;
    retail_price: number;
    subtotal: number;
  }[]>([]);
  const [poSelectedProdId, setPoSelectedProdId] = useState('');
  const [poProductSearch, setPoProductSearch] = useState('');
  const [isPoSearching, setIsPoSearching] = useState(false);
  const [poQty, setPoQty] = useState<number>(1);
  const [poBuyPrice, setPoBuyPrice] = useState<string>('');
  const [poRetailPrice, setPoRetailPrice] = useState<string>('');

  // State: Add Purchase Return
  const [isAddingPurchaseReturn, setIsAddingPurchaseReturn] = useState(false);
  const [retSupId, setRetSupId] = useState('');
  const [retProdId, setRetProdId] = useState('');
  const [retPurchaseProductSearch, setRetPurchaseProductSearch] = useState('');
  const [isRetPurchaseSearching, setIsRetPurchaseSearching] = useState(false);
  const [retQty, setRetQty] = useState<number>(1);
  const [retReason, setRetReason] = useState('');
  const [retAction, setRetAction] = useState<'POTONG_HUTANG' | 'KEMBALI_TUNAI'>('POTONG_HUTANG');

  // State: Add Sales Return
  const [isAddingSalesReturn, setIsAddingSalesReturn] = useState(false);
  const [retReceiptNo, setRetReceiptNo] = useState('');
  const [retCustName, setRetCustName] = useState('');
  const [retSalesProdId, setRetSalesProdId] = useState('');
  const [retSalesProductSearch, setRetSalesProductSearch] = useState('');
  const [isRetSalesSearching, setIsRetSalesSearching] = useState(false);
  const [retSalesQty, setRetSalesQty] = useState<number>(1);
  const [retSalesReason, setRetSalesReason] = useState('');

  // Filtered & paginated Purchase History (terbaru di atas, pencarian cepat)
  const filteredPurchases = useMemo(() => {
    const q = historySearch.toLowerCase().trim();
    return purchases.filter((p) => {
      if (historyPayFilter !== 'ALL' && p.payment_type !== historyPayFilter) return false;
      if (!q) return true;
      if ((p.invoice_number || '').toLowerCase().includes(q)) return true;
      if ((p.supplier_name || '').toLowerCase().includes(q)) return true;
      if ((p.date || '').includes(q)) return true;
      return Array.isArray(p.items) && p.items.some((it: any) => (it.product_name || '').toLowerCase().includes(q));
    });
  }, [purchases, historySearch, historyPayFilter]);

  const totalHistoryPages = Math.max(1, Math.ceil(filteredPurchases.length / HISTORY_PAGE_SIZE));
  const safeHistoryPage = Math.min(historyPage, totalHistoryPages);
  const pagedPurchases = useMemo(() => {
    const start = (safeHistoryPage - 1) * HISTORY_PAGE_SIZE;
    return filteredPurchases.slice(start, start + HISTORY_PAGE_SIZE);
  }, [filteredPurchases, safeHistoryPage]);

  const formatShortDate = (raw?: string | null) => {
    if (!raw) return '-';
    const d = new Date(raw.length === 10 ? `${raw}T00:00:00` : raw);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  };

  // Fast autocomplete search results for PO (top 8)
  const poSearchResults = useMemo(() => {
    const q = poProductSearch.toLowerCase().trim();
    if (!q) return [];
    const res: Product[] = [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (p.name.toLowerCase().includes(q) || p.barcode.includes(q) || p.id.toLowerCase().includes(q)) {
        res.push(p);
        if (res.length >= 8) break;
      }
    }
    return res;
  }, [products, poProductSearch]);

  // Fast autocomplete search results for Purchase Return to Supplier (top 8)
  const retPurchaseSearchResults = useMemo(() => {
    const q = retPurchaseProductSearch.toLowerCase().trim();
    if (!q) return [];
    const res: Product[] = [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (p.name.toLowerCase().includes(q) || p.barcode.includes(q) || p.id.toLowerCase().includes(q)) {
        res.push(p);
        if (res.length >= 8) break;
      }
    }
    return res;
  }, [products, retPurchaseProductSearch]);

  // Fast autocomplete search results for Sales Return (top 8)
  const retSalesSearchResults = useMemo(() => {
    const q = retSalesProductSearch.toLowerCase().trim();
    if (!q) return [];
    const res: Product[] = [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      if (p.name.toLowerCase().includes(q) || p.barcode.includes(q) || p.id.toLowerCase().includes(q)) {
        res.push(p);
        if (res.length >= 8) break;
      }
    }
    return res;
  }, [products, retSalesProductSearch]);

  useEffect(() => {
    if (isOpen) {
      if (initialTab === 'add_purchase') {
        setActiveTab('history');
        setIsAddingPurchase(true);
        if (!poInvoice) {
          const rand = Math.floor(100 + Math.random() * 900);
          setPoInvoice(`FB-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${rand}`);
        }
      } else {
        setActiveTab(initialTab);
        setIsAddingPurchase(false);
      }
      loadData();
    }
  }, [isOpen, initialTab]);

  const loadData = async () => {
    const activeStore = normalizeStoreId(getCurrentActiveStoreId());
    const readLocalPurchases = async () => {
      const rawPurchases =
        activeStore === 'store-01'
          ? await db.purchases.toArray()
          : await db.purchases.where('store_id').equals(activeStore).toArray();
      return rawPurchases
        .filter((p: any) =>
          activeStore === 'store-01' ? !p.store_id || p.store_id === 'store-01' : p.store_id === activeStore
        )
        .sort((a, b) => {
          const da = String(a.date || a.created_at || '');
          const dbDate = String(b.date || b.created_at || '');
          if (dbDate !== da) return dbDate.localeCompare(da);
          return String(b.created_at || b.invoice_number || '').localeCompare(String(a.created_at || a.invoice_number || ''));
        });
    };

    // 0. Tampilkan data pembelian lokal SEKETIKA (< 20ms) tanpa menunggu jaringan / baca 24rb produk!
    let allPurchases = await readLocalPurchases();
    setPurchases(allPurchases);

    // 1 & 2. Tarik pembaruan dari LAN & Server (Home Lab / Cloud) di latar belakang
    void (async () => {
      let updated = false;
      if (lanService.isLanActive()) {
        try {
          const centralPurchases = await lanService.fetchCentralPurchases();
          if (centralPurchases && centralPurchases.length > 0) {
            await db.purchases.bulkPut(centralPurchases);
            updated = true;
          }
        } catch (err) {
          console.warn('[Purchases] Gagal tarik pembelian dari LAN:', err);
        }
      }
      if (navigator.onLine) {
        try {
          const res = await syncService.pullPurchasesFromSupabase(600);
          if (res && res.count > 0) updated = true;
        } catch (err) {
          console.warn('[Purchases] Gagal tarik pembelian dari server:', err);
        }
      }
      if (updated) {
        const fresh = await readLocalPurchases();
        setPurchases(fresh);
      }
    })();

    const allPRet = (await db.purchaseReturns.toArray()).filter((r: any) =>
      activeStore === 'store-01' ? !r.store_id || r.store_id === 'store-01' : r.store_id === activeStore
    );
    const allSRet = (await db.salesReturns.toArray()).filter((r: any) =>
      activeStore === 'store-01' ? !r.store_id || r.store_id === 'store-01' : r.store_id === activeStore
    );
    setPurchaseReturns(allPRet);
    setSalesReturns(allSRet);

    // Bersihkan supplier default AC warisan di toko non-AC
    if (activeStore !== 'store-01') {
      const rawSups = await db.suppliers.toArray();
      const acIds = rawSups.filter((s) => isAcDefaultSupplier(s)).map((s) => s.id);
      if (acIds.length > 0) {
        await db.suppliers.bulkDelete(acIds).catch(() => {});
      }
    }

    let allSuppliers = filterSuppliersForStore(await db.suppliers.toArray(), activeStore);

    // Sinkronkan supplier yang sudah tercatat di histori faktur pembelian (misal: "ofa mart") agar otomatis muncul di dropdown
    const existingNames = new Set(allSuppliers.map((s) => (s.name || '').trim().toLowerCase()));
    const discoveredSuppliers: Supplier[] = [];
    for (const pur of allPurchases) {
      const sName = (pur.supplier_name || '').trim();
      if (!sName || existingNames.has(sName.toLowerCase())) continue;
      if (activeStore !== 'store-01' && /distributor\s*ac|sparepart/i.test(sName)) continue;
      existingNames.add(sName.toLowerCase());
      discoveredSuppliers.push({
        id: pur.supplier_id || `sup-${Date.now()}-${discoveredSuppliers.length}`,
        code: `SUP-${String(allSuppliers.length + discoveredSuppliers.length + 1).padStart(2, '0')}`,
        name: sName,
        sales_contact: '-',
        phone: '',
        address: '',
        store_id: activeStore,
        created_at: pur.created_at || new Date().toISOString()
      });
    }
    if (discoveredSuppliers.length > 0) {
      await db.suppliers.bulkPut(discoveredSuppliers).catch(() => {});
      allSuppliers = [...discoveredSuppliers, ...allSuppliers];
    }

    // Pastikan supplier tidak kosong agar user langsung punya opsi (khusus milik toko aktif)
    if (allSuppliers.length === 0) {
      const defaultSuppliers: Supplier[] = activeStore === 'store-01'
        ? [
            {
              id: 'sup-001',
              code: 'SUP-01',
              name: 'Distributor AC & Sparepart Utama',
              sales_contact: 'Bpk. Hendra',
              phone: '0812-3456-7890',
              address: 'Samarinda',
              store_id: activeStore,
              created_at: new Date().toISOString()
            } as Supplier,
            {
              id: 'sup-002',
              code: 'SUP-02',
              name: 'Supplier Umum / Mitra Toko',
              sales_contact: 'Admin Toko',
              phone: '',
              address: '',
              store_id: activeStore,
              created_at: new Date().toISOString()
            } as Supplier
          ]
        : [
            {
              id: `sup-umum-${activeStore}`,
              code: 'SUP-01',
              name: 'Supplier Umum / Mitra Toko',
              sales_contact: 'Admin Toko',
              phone: '',
              address: '',
              store_id: activeStore,
              created_at: new Date().toISOString()
            } as Supplier
          ];
      await db.suppliers.bulkPut(defaultSuppliers);
      allSuppliers = defaultSuppliers;
      try {
        const supabase = getSupabaseClient();
        if (supabase) {
          await supabase.from('suppliers').upsert(defaultSuppliers as any);
        }
      } catch {}
    }

    setSuppliers(allSuppliers);

    const allProducts =
      activeStore === 'store-01'
        ? (await db.products.toArray()).filter((p: any) => !p.store_id || p.store_id === 'store-01')
        : await db.products.where('store_id').equals(activeStore).toArray();
    setProducts(allProducts);

    if (!poSupplierId && allSuppliers.length > 0) {
      setPoSupplierId(allSuppliers[0].id);
    }
  };

  // Add Item to Draft Purchase (Mendukung Edit Harga Modal & Harga Jual ketika harga naik)
  const handleAddItemToPo = () => {
    let targetProd = products.find((p) => p.id === poSelectedProdId);
    if (!targetProd && poSearchResults.length > 0) {
      targetProd = poSearchResults[0];
    }
    if (!targetProd) {
      alert('⚠️ Silakan cari dan pilih produk dari daftar pencarian terlebih dahulu.');
      return;
    }
    if (poQty <= 0) {
      alert('⚠️ Jumlah (Qty) harus minimal 1.');
      return;
    }

    const prod = targetProd;
    const parsedBuy = poBuyPrice !== '' ? Math.max(0, parseNominalDots(poBuyPrice)) : prod.buy_price;
    const parsedRetail = poRetailPrice !== '' ? Math.max(0, parseNominalDots(poRetailPrice)) : prod.retail_price;
    const existingIndex = poItems.findIndex((it) => it.product.id === prod.id);
    if (existingIndex >= 0) {
      const updated = [...poItems];
      updated[existingIndex].qty += poQty;
      updated[existingIndex].buy_price = parsedBuy;
      updated[existingIndex].retail_price = parsedRetail;
      updated[existingIndex].subtotal = updated[existingIndex].qty * parsedBuy;
      setPoItems(updated);
    } else {
      setPoItems([
        ...poItems,
        {
          product: prod,
          qty: poQty,
          old_buy_price: prod.buy_price,
          buy_price: parsedBuy,
          old_retail_price: prod.retail_price,
          retail_price: parsedRetail,
          subtotal: poQty * parsedBuy
        }
      ]);
    }

    setPoSelectedProdId('');
    setPoProductSearch('');
    setIsPoSearching(false);
    setPoQty(1);
    setPoBuyPrice('');
    setPoRetailPrice('');
  };

  // Handle Save Purchase (Tambah Stok Otomatis & Sinkron)
  const handleSavePurchase = async () => {
    if (poItems.length === 0) {
      alert('⚠️ Faktur pembelian masih kosong!\n\nSilakan:\n1. Cari nama/barcode barang di kolom "Cari nama barang"\n2. Tentukan Qty barang masuk\n3. Klik tombol "+ Tambah Item"\n\nSetelah item muncul di tabel faktur, klik "Simpan & Tambah Stok Masuk".');
      return;
    }

    const invoiceNo = poInvoice.trim() || `FB-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
    let sup = suppliers.find((s) => s.id === poSupplierId);
    if (!sup) {
      sup = suppliers[0] || {
        id: 'sup-001',
        code: 'SUP-01',
        name: 'Supplier Umum / Mitra Toko',
        contact_person: 'Admin',
        phone: '',
        address: 'Samarinda',
        current_payable: 0,
        created_at: new Date().toISOString()
      };
    }

    const totalBill = poItems.reduce((acc, it) => acc + it.subtotal, 0);
    const dueDateValue = poPaymentType === 'TEMPO' 
      ? (poDueDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0]) 
      : undefined;

    const newPurchase: Purchase = {
      id: `pur-${Date.now()}`,
      invoice_number: invoiceNo,
      supplier_id: sup.id,
      supplier_name: sup.name,
      date: new Date().toISOString().split('T')[0],
      items: poItems.map((it) => ({
        product_id: it.product.id,
        product_name: it.product.name,
        buy_price: it.buy_price,
        qty: it.qty,
        subtotal: it.subtotal
      })),
      total: totalBill,
      payment_type: poPaymentType,
      due_date: dueDateValue,
      status: 'RECEIVED'
    };

    // 1. Simpan Pembelian ke Dexie Lokal
    await db.purchases.put(newPurchase);

    // 2. Tambah Stok Fisik & Update Harga Modal / Harga Jual Baru ke Master Produk di Semua Terminal & Cloud
    for (const it of poItems) {
      const p = await db.products.get(it.product.id);
      if (p) {
        const nextBuy = it.buy_price >= 0 ? it.buy_price : p.buy_price;
        const nextRetail = it.retail_price > 0 ? it.retail_price : p.retail_price;
        const nextWholesale =
          p.wholesale_price === p.retail_price || (p.wholesale_price > 0 && nextRetail !== p.retail_price && p.min_wholesale_qty <= 1)
            ? nextRetail
            : p.wholesale_price;
        await syncService.syncProductChange({
          ...p,
          stock: (p.stock || 0) + it.qty,
          buy_price: nextBuy,
          retail_price: nextRetail,
          wholesale_price: nextWholesale,
          updated_at: new Date().toISOString()
        });
      }
    }

    // 3. Jika TEMPO (Invoice), catat otomatis ke Hutang Usaha (Debts)
    if (poPaymentType === 'TEMPO') {
      await db.debts.put({
        id: `debt-${Date.now()}`,
        supplier_id: sup.id,
        supplier_code: sup.code,
        supplier_name: sup.name,
        invoice_number: invoiceNo,
        total_amount: totalBill,
        paid_amount: 0,
        remaining_amount: totalBill,
        invoice_date: new Date().toISOString().split('T')[0],
        due_date: dueDateValue || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
        status: 'UNPAID',
        notes: `Faktur Pembelian ${invoiceNo}`
      });
      if (navigator.onLine) {
        syncService.syncDebtsAndReceivables().catch(() => {});
      }
    }

    // 4. Sinkronisasi ke LAN Server (Multi-Kasir Terpusat)
    if (lanService.isLanActive()) {
      try {
        await lanService.submitPurchase(newPurchase);
      } catch (err) {
        console.warn('[Purchases] Gagal kirim pembelian ke LAN server:', err);
      }
    }

    // 5. Sinkronisasi & Realtime Broadcast ke Cloud Supabase (Komputer lain berbeda jaringan)
    if (navigator.onLine) {
      try {
        await syncService.pushPurchaseToSupabase(newPurchase);
        if (poPaymentType === 'TEMPO') {
          await syncService.syncDebtsAndReceivables();
        }
      } catch (err) {
        console.warn('[Purchases] Gagal kirim pembelian ke Supabase:', err);
      }
    }

    alert(`✅ Faktur Pembelian "${invoiceNo}" Berhasil Disimpan!\n\nStok produk telah bertambah dan disinkronkan ke seluruh terminal kasir.`);

    setIsAddingPurchase(false);
    setPoInvoice('');
    setPoItems([]);
    await loadData();
    onUpdated?.();
  };

  // Handle Save Purchase Return (ke Supplier)
  const handleSavePurchaseReturn = async () => {
    if (!retSupId || !retProdId || retQty <= 0) return;
    const sup = suppliers.find((s) => s.id === retSupId);
    const prod = products.find((p) => p.id === retProdId);
    if (!sup || !prod) return;

    const returnNumber = `RET-BELI-${Date.now().toString().slice(-6)}`;
    const totalVal = retQty * prod.buy_price;

    const newRet: PurchaseReturn = {
      id: `pret-${Date.now()}`,
      return_number: returnNumber,
      invoice_number: 'RETUR-LANGSUNG',
      supplier_id: sup.id,
      supplier_name: sup.name,
      date: new Date().toISOString().split('T')[0],
      items: [{
        product_id: prod.id,
        product_name: prod.name,
        qty: retQty,
        price: prod.buy_price,
        subtotal: totalVal,
        reason: retReason
      }],
      total_return: totalVal,
      action: retAction,
      created_at: new Date().toISOString()
    };

    // 1. Save Return Record
    await db.purchaseReturns.put(newRet);

    // 2. Reduce Stock & Sync
    await syncService.syncProductChange({
      ...prod,
      stock: Math.max(0, prod.stock - retQty)
    });

    setIsAddingPurchaseReturn(false);
    setRetSupId('');
    setRetProdId('');
    setRetQty(1);
    await loadData();
    onUpdated?.();
  };

  // Handle Save Sales Return (dari Pelanggan)
  const handleSaveSalesReturn = async () => {
    if (!retSalesProdId || retSalesQty <= 0) return;
    const prod = products.find((p) => p.id === retSalesProdId);
    if (!prod) return;

    const returnNumber = `RET-JUAL-${Date.now().toString().slice(-6)}`;
    const totalRefund = retSalesQty * prod.retail_price;

    const newRet: SalesReturn = {
      id: `sret-${Date.now()}`,
      return_number: returnNumber,
      receipt_number: retReceiptNo.trim() || 'RETUR-LANGSUNG',
      customer_name: retCustName.trim() || 'Pelanggan Umum',
      date: new Date().toISOString().split('T')[0],
      items: [{
        product_id: prod.id,
        product_name: prod.name,
        qty: retSalesQty,
        price: prod.retail_price,
        subtotal: totalRefund,
        reason: retSalesReason
      }],
      total_refund: totalRefund,
      refund_method: 'CASH',
      created_at: new Date().toISOString()
    };

    // 1. Save Return Record
    await db.salesReturns.put(newRet);

    // 2. Restore Stock back to shelf & Sync
    await syncService.syncProductChange({
      ...prod,
      stock: prod.stock + retSalesQty
    });

    setIsAddingSalesReturn(false);
    setRetSalesProdId('');
    setRetSalesQty(1);
    setRetReceiptNo('');
    await loadData();
    onUpdated?.();
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#fcf9f5] flex flex-col w-screen h-screen overflow-hidden animate-fadeIn">
      <div className="bg-[#fcf9f5] w-full h-full flex flex-col overflow-hidden">
        
        {/* Header */}
        <div className="px-4 sm:px-6 lg:px-8 py-4 border-b border-[#85542f] bg-gradient-to-r from-[#96633b] to-[#a6744c] text-white flex items-center justify-between shrink-0">
          <div className="flex items-center space-x-3.5">
            <div className="p-2.5 rounded-2xl bg-[#83532e] text-amber-200 border border-[#a6744c]">
              <Truck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-black text-lg leading-tight tracking-tight text-white">Histori Pembelian & Retur Barang</h3>
              <p className="text-xs text-[#fcefe3] font-medium mt-0.5">
                Pencatatan faktur masuk distributor, retur barang ke supplier, dan pengembalian belanja pelanggan
              </p>
            </div>
          </div>

          <button
            onClick={onClose}
            className="p-1.5 rounded-xl text-[#fcefe3] hover:text-white hover:bg-[#83532e] transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tab Strip - Coklat Susu Foam Bar */}
        <div className="px-4 py-3 border-b border-[#e4d5c7] bg-[#f5ece3] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setActiveTab('history')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all border flex items-center space-x-1.5 ${
                activeTab === 'history'
                  ? 'bg-[#7c4e2f] text-white border-[#7c4e2f] shadow-xs'
                  : 'bg-white text-[#543c2e] hover:bg-[#ebdccf] border-[#dfcebe]'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>Histori Pembelian ({purchases.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('purchase_return')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all border flex items-center space-x-1.5 ${
                activeTab === 'purchase_return'
                  ? 'bg-[#7c4e2f] text-white border-[#7c4e2f] shadow-xs'
                  : 'bg-white text-[#543c2e] hover:bg-[#ebdccf] border-[#dfcebe]'
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5 text-amber-200" />
              <span>Retur Pembelian Supplier ({purchaseReturns.length})</span>
            </button>

            <button
              onClick={() => setActiveTab('sales_return')}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition-all border flex items-center space-x-1.5 ${
                activeTab === 'sales_return'
                  ? 'bg-[#7c4e2f] text-white border-[#7c4e2f] shadow-xs'
                  : 'bg-white text-[#543c2e] hover:bg-[#ebdccf] border-[#dfcebe]'
              }`}
            >
              <Receipt className="w-3.5 h-3.5 text-amber-200" />
              <span>Retur Penjualan Kasir ({salesReturns.length})</span>
            </button>
          </div>

          <div>
            {activeTab === 'history' && (
              <button
                onClick={() => {
                  if (!poInvoice) {
                    const rand = Math.floor(100 + Math.random() * 900);
                    setPoInvoice(`FB-${new Date().toISOString().slice(2, 10).replace(/-/g, '')}-${rand}`);
                  }
                  if (!poSupplierId && suppliers.length > 0) {
                    setPoSupplierId(suppliers[0].id);
                  }
                  setIsAddingPurchase(true);
                }}
                className="px-3.5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all active:scale-95"
              >
                <Plus className="w-4 h-4" />
                <span>Input Faktur Beli</span>
              </button>
            )}
            {activeTab === 'purchase_return' && (
              <button
                onClick={() => setIsAddingPurchaseReturn(true)}
                className="px-3.5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all active:scale-95"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retur ke Supplier</span>
              </button>
            )}
            {activeTab === 'sales_return' && (
              <button
                onClick={() => setIsAddingSalesReturn(true)}
                className="px-3.5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all active:scale-95"
              >
                <RotateCcw className="w-4 h-4" />
                <span>Retur dari Pelanggan</span>
              </button>
            )}
          </div>
        </div>

        {/* Content Body */}
        <div className="p-4 sm:p-6 overflow-y-auto flex-1 space-y-4 bg-[#f6f0ea] min-h-0">
          
          {/* TAB 1: HISTORI PEMBELIAN */}
          {activeTab === 'history' && (
            <div className="space-y-4 animate-fadeIn">
              
              {/* Form Input Pembelian Baru */}
              {isAddingPurchase && (
                <div className="p-5 bg-[#fcf5ed] border border-[#eed7c4] rounded-3xl space-y-4 animate-fadeIn">
                  <div className="flex items-center justify-between border-b border-[#eed7c4] pb-2">
                    <h4 className="font-extrabold text-sm text-[#3d2617]">Input Faktur Pembelian Masuk Baru</h4>
                    <button onClick={() => setIsAddingPurchase(false)} className="text-[#856b59] hover:text-[#332219]">
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">Nomor Faktur Beli:</label>
                      <input
                        type="text"
                        value={poInvoice}
                        onChange={(e) => setPoInvoice(e.target.value)}
                        placeholder="contoh: FB-202608-012"
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-mono font-bold"
                      />
                    </div>
                    <CustomSelect
                      label="Supplier / Distributor:"
                      value={poSupplierId}
                      onChange={setPoSupplierId}
                      placeholder="-- Pilih Supplier --"
                      options={suppliers.map((s) => ({
                        value: s.id,
                        label: `${s.name} (${s.code})`,
                        sublabel: s.phone ? `Telp: ${s.phone}` : undefined
                      }))}
                    />

                    <CustomSelect
                      label="Metode Pembayaran (Cash / Invoice):"
                      value={poPaymentType}
                      onChange={(val) => {
                        setPoPaymentType(val as any);
                        if (val === 'TEMPO' && !poDueDate) {
                          setPoDueDate(new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0]);
                        }
                      }}
                      options={[
                        { value: 'CASH', label: '💵 Beli Cash (Tunai Lunas)' },
                        { value: 'TEMPO', label: '📄 Beli Invoice (Tempo / Hutang)' }
                      ]}
                    />

                    {poPaymentType === 'TEMPO' && (
                      <div className="space-y-1 sm:col-span-2">
                        <label className="font-bold text-[#543c2e] block text-xs">
                          Jatuh Tempo Berapa Lama:
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {[
                            { days: 7, label: '7 Hari' },
                            { days: 14, label: '14 Hari' },
                            { days: 30, label: '30 Hari' },
                            { days: 45, label: '45 Hari' },
                            { days: 60, label: '60 Hari' }
                          ].map(({ days, label }) => {
                            const target = new Date(Date.now() + days * 86400000).toISOString().split('T')[0];
                            const isSelected = poDueDate === target;
                            return (
                              <button
                                key={days}
                                type="button"
                                onClick={() => setPoDueDate(target)}
                                className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border transition-all ${
                                  isSelected
                                    ? 'bg-[#96633b] text-white border-[#96633b] shadow-2xs'
                                    : 'bg-white hover:bg-[#faebd7] text-[#5c3c26] border-[#dfcebe]'
                                }`}
                              >
                                {label}
                              </button>
                            );
                          })}
                        </div>
                        <div className="flex items-center space-x-2 pt-1">
                          <input
                            type="date"
                            value={poDueDate}
                            onChange={(e) => setPoDueDate(e.target.value)}
                            className="px-2.5 py-1.5 border border-[#dfcebe] rounded-xl bg-white font-mono text-xs"
                          />
                          {poDueDate && (
                            <span className="text-[11px] font-bold text-[#96633b] bg-amber-50 px-2 py-1 rounded-lg border border-amber-200">
                              📅 Tempo: {new Date(poDueDate).toLocaleDateString('id-ID', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' })}
                            </span>
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Add Product Items into Purchase */}
                  <div className="p-3.5 bg-white rounded-2xl border border-[#eed7c4] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#543c2e]">Tambah Item Barang ke Faktur:</span>
                      <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 px-2.5 py-0.5 rounded-full border border-emerald-200">
                        💡 Harga Beli (Modal) & Harga Jual otomatis terupdate di Master Barang jika diubah saat harga naik
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                      <div className="sm:col-span-4 relative">
                        <label className="text-[10px] font-bold text-[#856b59] uppercase block mb-1">Cari Barang / Barcode</label>
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 text-[#8a6b53] absolute left-2.5 top-2.5" />
                          <input
                            type="text"
                            placeholder="Cari nama barang / barcode..."
                            value={poProductSearch}
                            onFocus={() => setIsPoSearching(true)}
                            onChange={(e) => {
                              setPoProductSearch(e.target.value);
                              setIsPoSearching(true);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                if (poSearchResults.length === 1 && !poSelectedProdId) {
                                  const p = poSearchResults[0];
                                  setPoSelectedProdId(p.id);
                                  setPoProductSearch(p.name);
                                  setPoBuyPrice(String(p.buy_price || 0));
                                  setPoRetailPrice(String(p.retail_price || 0));
                                  setIsPoSearching(false);
                                } else {
                                  handleAddItemToPo();
                                }
                              }
                            }}
                            className="w-full pl-8 pr-3 py-2 text-xs border border-[#dfcebe] rounded-xl bg-white font-medium focus:border-[#96633b]"
                          />
                        </div>

                        {/* Dropdown Suggestions */}
                        {isPoSearching && poSearchResults.length > 0 && (
                          <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#eed7c4] rounded-xl shadow-lg z-20 max-h-52 overflow-y-auto p-1 space-y-1">
                            {poSearchResults.map((p) => (
                              <div
                                key={p.id}
                                onClick={() => {
                                  setPoSelectedProdId(p.id);
                                  setPoProductSearch(p.name);
                                  setPoBuyPrice(String(p.buy_price || 0));
                                  setPoRetailPrice(String(p.retail_price || 0));
                                  setIsPoSearching(false);
                                }}
                                className="p-2 rounded-lg hover:bg-[#fcf5ed] cursor-pointer flex items-center justify-between transition-colors text-xs border border-transparent hover:border-[#eed7c4]"
                              >
                                <div>
                                  <div className="font-bold text-[#3d2617]">{p.name}</div>
                                  <div className="text-[10px] text-[#8a6b53] font-mono">{p.barcode || p.id} • Stok: {p.stock} {p.unit}</div>
                                </div>
                                <div className="text-right shrink-0">
                                  <div className="font-mono font-bold text-[#7c4e2f] text-[11px]">
                                    Modal: {formatRupiah(p.buy_price)}
                                  </div>
                                  <div className="font-mono text-[10px] text-emerald-700">
                                    Jual: {formatRupiah(p.retail_price)}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="sm:col-span-2">
                        <label className="text-[10px] font-bold text-[#856b59] uppercase block mb-1">Qty Masuk</label>
                        <input
                          type="number"
                          min="1"
                          value={poQty}
                          onChange={(e) => setPoQty(Math.max(1, Number(e.target.value) || 1))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddItemToPo();
                            }
                          }}
                          placeholder="Qty..."
                          className="w-full px-3 py-2 text-xs border border-[#dfcebe] rounded-xl bg-white font-mono font-bold"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="text-[10px] font-bold text-amber-800 uppercase block mb-1">Harga Modal / Beli (Rp)</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={formatNominalDots(poBuyPrice)}
                          onChange={(e) => setPoBuyPrice(e.target.value.replace(/\D/g, ''))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddItemToPo();
                            }
                          }}
                          placeholder="Modal baru..."
                          className="w-full px-3 py-2 text-xs border border-amber-300 rounded-xl bg-amber-50/40 font-mono font-bold text-stone-900 focus:bg-white focus:border-amber-600"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <label className="text-[10px] font-bold text-emerald-800 uppercase block mb-1">Harga Jual (Opsional)</label>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={formatNominalDots(poRetailPrice)}
                          onChange={(e) => setPoRetailPrice(e.target.value.replace(/\D/g, ''))}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleAddItemToPo();
                            }
                          }}
                          placeholder="Harga jual..."
                          className="w-full px-3 py-2 text-xs border border-emerald-300 rounded-xl bg-emerald-50/30 font-mono font-bold text-emerald-900 focus:bg-white focus:border-emerald-600"
                        />
                      </div>

                      <div className="sm:col-span-2">
                        <button
                          type="button"
                          onClick={handleAddItemToPo}
                          disabled={!poSelectedProdId && poSearchResults.length === 0}
                          className="w-full px-3 py-2 bg-[#96633b] hover:bg-[#83532e] disabled:opacity-40 text-white rounded-xl text-xs font-bold shadow-xs transition-all active:scale-95 cursor-pointer disabled:cursor-not-allowed"
                        >
                          + Tambah Item
                        </button>
                      </div>
                    </div>

                    {/* Table Draft Items (Bisa Edit Langsung Qty, Harga Modal Naik, & Harga Jual) */}
                    {poItems.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-left text-xs divide-y divide-[#f0e4d7] mt-2">
                          <thead>
                            <tr className="text-[#856b59] text-[10px] uppercase font-black">
                              <th className="py-2 pr-2">Produk</th>
                              <th className="py-2 px-2 text-right w-24">Qty</th>
                              <th className="py-2 px-2 text-right w-44">Harga Beli / Modal (Edit)</th>
                              <th className="py-2 px-2 text-right w-40">Harga Jual Eceran</th>
                              <th className="py-2 px-2 text-right w-36">Subtotal Beli</th>
                              <th className="py-2 text-center w-10">Aksi</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[#f0e4d7] font-medium">
                            {poItems.map((it, idx) => {
                              const diffModal = it.buy_price - it.old_buy_price;
                              const isLoss = it.retail_price > 0 && it.buy_price > it.retail_price;
                              return (
                                <tr key={idx} className="hover:bg-stone-50/70">
                                  <td className="py-2.5 pr-2">
                                    <div className="font-bold text-[#332219]">{it.product.name}</div>
                                    <div className="text-[10px] text-stone-500 font-mono">
                                      Modal Lama: {formatRupiah(it.old_buy_price)} • Jual Lama: {formatRupiah(it.old_retail_price)}
                                    </div>
                                  </td>
                                  <td className="py-2.5 px-2 text-right align-top">
                                    <input
                                      type="number"
                                      min="1"
                                      value={it.qty}
                                      onChange={(e) => {
                                        const nextQty = Math.max(1, Number(e.target.value) || 1);
                                        const copy = [...poItems];
                                        copy[idx] = { ...copy[idx], qty: nextQty, subtotal: nextQty * copy[idx].buy_price };
                                        setPoItems(copy);
                                      }}
                                      className="w-20 px-2 py-1 text-right font-mono font-bold text-xs border border-[#dfcebe] rounded-lg bg-white"
                                    />
                                  </td>
                                  <td className="py-2.5 px-2 text-right align-top">
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      value={formatNominalDots(it.buy_price)}
                                      onChange={(e) => {
                                        const nextBuy = Math.max(0, parseNominalDots(e.target.value));
                                        const copy = [...poItems];
                                        copy[idx] = { ...copy[idx], buy_price: nextBuy, subtotal: copy[idx].qty * nextBuy };
                                        setPoItems(copy);
                                      }}
                                      className={`w-36 px-2.5 py-1 text-right font-mono font-black text-xs border rounded-lg ${
                                        diffModal > 0
                                          ? 'border-amber-400 bg-amber-50 text-amber-950'
                                          : diffModal < 0
                                            ? 'border-emerald-400 bg-emerald-50 text-emerald-950'
                                            : 'border-[#dfcebe] bg-white text-stone-900'
                                      }`}
                                    />
                                    {diffModal > 0 && (
                                      <div className="text-[10px] font-extrabold text-amber-700 mt-0.5">
                                        ⬆ Naik +{formatRupiah(diffModal)}
                                      </div>
                                    )}
                                    {diffModal < 0 && (
                                      <div className="text-[10px] font-extrabold text-emerald-700 mt-0.5">
                                        ⬇ Turun -{formatRupiah(Math.abs(diffModal))}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 text-right align-top">
                                    <input
                                      type="text"
                                      inputMode="numeric"
                                      value={formatNominalDots(it.retail_price)}
                                      onChange={(e) => {
                                        const nextRetail = Math.max(0, parseNominalDots(e.target.value));
                                        const copy = [...poItems];
                                        copy[idx] = { ...copy[idx], retail_price: nextRetail };
                                        setPoItems(copy);
                                      }}
                                      className={`w-32 px-2.5 py-1 text-right font-mono font-bold text-xs border rounded-lg ${
                                        isLoss
                                          ? 'border-rose-400 bg-rose-50 text-rose-800'
                                          : it.retail_price !== it.old_retail_price
                                            ? 'border-emerald-400 bg-emerald-50 text-emerald-900'
                                            : 'border-[#dfcebe] bg-white text-emerald-800'
                                      }`}
                                    />
                                    {isLoss && (
                                      <div className="text-[10px] font-extrabold text-rose-600 mt-0.5">
                                        ⚠️ Modal &gt; Jual!
                                      </div>
                                    )}
                                    {!isLoss && it.retail_price !== it.old_retail_price && (
                                      <div className="text-[10px] font-bold text-emerald-700 mt-0.5">
                                        ✓ Harga jual ikut diupdate
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-2 text-right font-mono font-bold text-[#7c4e2f] align-top pt-3.5">
                                    {formatRupiah(it.subtotal)}
                                  </td>
                                  <td className="py-2.5 text-center align-top pt-3">
                                    <button
                                      type="button"
                                      onClick={() => setPoItems(poItems.filter((_, i) => i !== idx))}
                                      title="Hapus item ini dari faktur"
                                      className="p-1 rounded text-rose-500 hover:text-rose-700 hover:bg-rose-50 transition-colors inline-flex items-center justify-center"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                          <tfoot>
                            <tr className="border-t border-[#dfcebe] font-black">
                              <td colSpan={4} className="py-2.5 text-right text-[#332219] pr-2">TOTAL FAKTUR BELI:</td>
                              <td className="py-2.5 px-2 text-right font-mono text-[#7c4e2f] text-sm">
                                {formatRupiah(poItems.reduce((acc, it) => acc + it.subtotal, 0))}
                              </td>
                              <td></td>
                            </tr>
                          </tfoot>
                        </table>
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end space-x-2 pt-1">
                    <button
                      onClick={() => setIsAddingPurchase(false)}
                      className="px-4 py-2 bg-[#f5ece3] text-[#543c2e] hover:bg-[#ebdccf] rounded-xl text-xs font-bold"
                    >
                      Batal
                    </button>
                    <button
                      onClick={handleSavePurchase}
                      className="px-5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold shadow-xs"
                    >
                      Simpan & Tambah Stok Masuk
                    </button>
                  </div>
                </div>
              )}

              {/* Filter & Pencarian Histori Pembelian */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 bg-white px-4 py-3 rounded-2xl border border-[#e4d5c7] shadow-2xs">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search className="w-3.5 h-3.5 text-[#8a6b53] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={historySearch}
                    onChange={(e) => {
                      setHistorySearch(e.target.value);
                      setHistoryPage(1);
                    }}
                    placeholder="Cari no. faktur, supplier, tanggal, atau nama barang..."
                    className="w-full pl-9 pr-3 py-1.5 text-xs border border-[#dfcebe] rounded-xl bg-[#fcf9f5] focus:bg-white focus:outline-none focus:border-[#96633b]"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: 'ALL', label: 'Semua' },
                    { id: 'CASH', label: 'Tunai' },
                    { id: 'TEMPO', label: 'Tempo' }
                  ] as const).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setHistoryPayFilter(opt.id);
                        setHistoryPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border transition-all ${
                        historyPayFilter === opt.id
                          ? 'bg-[#7c4e2f] text-white border-[#7c4e2f]'
                          : 'bg-[#fcf9f5] text-[#543c2e] border-[#dfcebe] hover:bg-[#f1e5d8]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                  <span className="ml-1 text-[11px] font-bold text-[#634837] bg-[#f5ece3] px-2.5 py-1.5 rounded-xl border border-[#e4d5c7] whitespace-nowrap">
                    {filteredPurchases.length.toLocaleString('id-ID')} Faktur
                  </span>
                </div>
              </div>

              {/* Table Purchases */}
              <div className="bg-white rounded-3xl border border-[#e4d5c7] shadow-xs overflow-hidden">
                <div className="overflow-x-auto max-h-[calc(100vh-330px)] custom-scroll">
                  <table className="w-full text-left text-xs border-collapse">
                    <thead className="sticky top-0 bg-[#f1e5d8] z-10">
                      <tr className="border-b border-[#dfcebe] text-[#634837] text-[10px] font-black uppercase tracking-wider">
                        <th className="py-3 px-4 whitespace-nowrap">No. Faktur</th>
                        <th className="py-3 px-3 whitespace-nowrap">Tanggal</th>
                        <th className="py-3 px-3 whitespace-nowrap">Supplier</th>
                        <th className="py-3 px-3 text-center whitespace-nowrap">Metode Bayar</th>
                        <th className="py-3 px-4">Rincian Item</th>
                        <th className="py-3 px-4 text-right whitespace-nowrap">Total Pembelian</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f0e4d7] font-medium">
                      {pagedPurchases.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-[#856b59] text-xs font-semibold">
                            Tidak ada faktur pembelian yang cocok.
                          </td>
                        </tr>
                      ) : (
                        pagedPurchases.map((p) => {
                          const itemsList = Array.isArray(p.items) ? p.items : [];
                          const isExpanded = expandedPurchaseId === p.id;
                          const previewItems = itemsList.slice(0, 3);
                          const hiddenCount = Math.max(0, itemsList.length - previewItems.length);
                          return (
                            <React.Fragment key={p.id}>
                              <tr
                                onClick={() => setExpandedPurchaseId(isExpanded ? null : p.id)}
                                className={`cursor-pointer transition-colors align-top ${
                                  isExpanded ? 'bg-[#fbf4ec]' : 'hover:bg-[#fcf8f4]'
                                }`}
                              >
                                <td className="py-3 px-4 font-mono font-bold text-[#332219] whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    {isExpanded ? (
                                      <ChevronUp className="w-3.5 h-3.5 text-[#96633b] shrink-0" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5 text-[#a68c78] shrink-0" />
                                    )}
                                    <span>{p.invoice_number}</span>
                                  </div>
                                </td>
                                <td className="py-3 px-3 text-[#6e5645] whitespace-nowrap font-semibold">
                                  {formatShortDate(p.date)}
                                </td>
                                <td className="py-3 px-3 font-bold text-[#332219] whitespace-nowrap max-w-[160px] truncate capitalize" title={p.supplier_name}>
                                  {p.supplier_name || '-'}
                                </td>
                                <td className="py-3 px-3 text-center whitespace-nowrap">
                                  <div className="inline-flex flex-col items-center gap-0.5">
                                    <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-black border whitespace-nowrap ${
                                      p.payment_type === 'CASH'
                                        ? 'bg-[#edf5ee] text-[#166534] border-[#cce2cf]'
                                        : 'bg-[#faebd7] text-[#7c4e2f] border-[#eed7c4]'
                                    }`}>
                                      {p.payment_type === 'CASH' ? 'TUNAI' : 'TEMPO'}
                                    </span>
                                    {p.payment_type !== 'CASH' && p.due_date && (
                                      <span className="text-[10px] text-[#8a6b53] font-semibold whitespace-nowrap">
                                        JT: {formatShortDate(p.due_date)}
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3 px-4 min-w-[260px]">
                                  <div className="flex flex-wrap items-center gap-1 text-[#543c2e]">
                                    {previewItems.map((it: any, idx: number) => (
                                      <span
                                        key={idx}
                                        className="inline-flex items-center gap-1 bg-[#f5ece3] border border-[#e3d3c3] px-2 py-0.5 rounded-lg text-[10.5px] max-w-[240px]"
                                        title={`${it.product_name} (${Number(it.qty || 0).toLocaleString('id-ID')}x)`}
                                      >
                                        <span className="truncate font-semibold">{it.product_name}</span>
                                        <span className="text-[#8a5a32] font-black shrink-0">
                                          ×{Number(it.qty || 0).toLocaleString('id-ID')}
                                        </span>
                                      </span>
                                    ))}
                                    {hiddenCount > 0 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setExpandedPurchaseId(isExpanded ? null : p.id);
                                        }}
                                        className="px-2 py-0.5 rounded-lg text-[10.5px] font-black bg-[#96633b]/10 text-[#7c4e2f] border border-[#96633b]/30 hover:bg-[#96633b]/20 whitespace-nowrap"
                                      >
                                        {isExpanded ? 'Tutup rincian' : `+${hiddenCount} item lainnya`}
                                      </button>
                                    )}
                                  </div>
                                </td>
                                <td className="py-3 px-4 text-right font-mono font-black text-[#7c4e2f] text-xs sm:text-sm whitespace-nowrap tabular-nums">
                                  {formatRupiah(p.total)}
                                </td>
                              </tr>

                              {isExpanded && itemsList.length > 0 && (
                                <tr className="bg-[#fdf9f4]">
                                  <td colSpan={6} className="px-6 py-3 border-t border-[#efe2d4]">
                                    <div className="rounded-2xl border border-[#e4d5c7] bg-white overflow-hidden">
                                      <div className="px-3.5 py-2 bg-[#f7efe6] border-b border-[#e4d5c7] flex items-center justify-between text-[11px] font-bold text-[#543c2e]">
                                        <span>Detail {itemsList.length} Item — Faktur {p.invoice_number}</span>
                                        <span className="text-[#856b59] font-semibold">Supplier: {p.supplier_name}</span>
                                      </div>
                                      <div className="max-h-60 overflow-y-auto custom-scroll">
                                        <table className="w-full text-[11px]">
                                          <thead className="bg-[#fcf9f5] text-[#856b59] text-[10px] uppercase border-b border-[#f0e4d7]">
                                            <tr>
                                              <th className="py-1.5 px-3 text-left w-8">#</th>
                                              <th className="py-1.5 px-3 text-left">Nama Barang</th>
                                              <th className="py-1.5 px-3 text-right whitespace-nowrap">Qty</th>
                                              <th className="py-1.5 px-3 text-right whitespace-nowrap">Harga Beli</th>
                                              <th className="py-1.5 px-3 text-right whitespace-nowrap">Subtotal</th>
                                            </tr>
                                          </thead>
                                          <tbody className="divide-y divide-[#f5ece3]">
                                            {itemsList.map((it: any, idx: number) => (
                                              <tr key={idx} className="hover:bg-[#fcf8f4]">
                                                <td className="py-1.5 px-3 text-[#8a6b53]">{idx + 1}</td>
                                                <td className="py-1.5 px-3 font-semibold text-[#332219]">{it.product_name}</td>
                                                <td className="py-1.5 px-3 text-right font-mono font-bold text-[#543c2e] whitespace-nowrap">
                                                  {Number(it.qty || 0).toLocaleString('id-ID')} {it.unit || 'PCS'}
                                                </td>
                                                <td className="py-1.5 px-3 text-right font-mono text-[#6e5645] whitespace-nowrap">
                                                  {formatRupiah(Number(it.buy_price) || 0)}
                                                </td>
                                                <td className="py-1.5 px-3 text-right font-mono font-bold text-[#7c4e2f] whitespace-nowrap">
                                                  {formatRupiah(Number(it.subtotal) || 0)}
                                                </td>
                                              </tr>
                                            ))}
                                          </tbody>
                                        </table>
                                      </div>
                                    </div>
                                  </td>
                                </tr>
                              )}
                            </React.Fragment>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination Bar */}
                {totalHistoryPages > 1 && (
                  <div className="px-4 py-2.5 border-t border-[#e4d5c7] bg-[#faf4ed] flex items-center justify-between text-xs">
                    <span className="text-[#6e5645] font-semibold">
                      Menampilkan {((safeHistoryPage - 1) * HISTORY_PAGE_SIZE) + 1}–{Math.min(safeHistoryPage * HISTORY_PAGE_SIZE, filteredPurchases.length)} dari {filteredPurchases.length.toLocaleString('id-ID')} faktur
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={safeHistoryPage <= 1}
                        onClick={() => setHistoryPage((p) => Math.max(1, p - 1))}
                        className="px-2.5 py-1 rounded-lg border border-[#dfcebe] bg-white text-[#543c2e] font-bold hover:bg-[#f1e5d8] disabled:opacity-40 inline-flex items-center gap-1"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" /> Prev
                      </button>
                      <span className="px-2.5 py-1 font-bold text-[#3d2617]">
                        Hal {safeHistoryPage} / {totalHistoryPages}
                      </span>
                      <button
                        type="button"
                        disabled={safeHistoryPage >= totalHistoryPages}
                        onClick={() => setHistoryPage((p) => Math.min(totalHistoryPages, p + 1))}
                        className="px-2.5 py-1 rounded-lg border border-[#dfcebe] bg-white text-[#543c2e] font-bold hover:bg-[#f1e5d8] disabled:opacity-40 inline-flex items-center gap-1"
                      >
                        Next <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>

            </div>
          )}

          {/* TAB 2: RETUR PEMBELIAN KE SUPPLIER */}
          {activeTab === 'purchase_return' && (
            <div className="space-y-4 animate-fadeIn">
              
              {/* Form Input Retur Supplier */}
              {isAddingPurchaseReturn && (
                <div className="p-5 bg-[#fcf5ed] border border-[#eed7c4] rounded-3xl space-y-4 animate-fadeIn">
                  <div className="flex items-center justify-between border-b border-[#eed7c4] pb-2">
                    <h4 className="font-extrabold text-sm text-[#3d2617]">Form Pengembalian Barang ke Supplier (Retur Beli)</h4>
                    <button onClick={() => setIsAddingPurchaseReturn(false)} className="text-[#856b59] hover:text-[#332219]">
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <CustomSelect
                      label="Supplier Tujuan:"
                      value={retSupId}
                      onChange={setRetSupId}
                      placeholder="-- Pilih Supplier --"
                      options={suppliers.map((s) => ({
                        value: s.id,
                        label: `${s.name} (${s.code})`,
                        sublabel: s.phone ? `Telp: ${s.phone}` : undefined
                      }))}
                    />

                    <div className="relative">
                      <label className="font-bold text-[#543c2e] block mb-1">Produk yang Diretur:</label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#8a6b53] absolute left-2.5 top-2.5" />
                        <input
                          type="text"
                          placeholder="Cari produk..."
                          value={retPurchaseProductSearch}
                          onFocus={() => setIsRetPurchaseSearching(true)}
                          onChange={(e) => {
                            setRetPurchaseProductSearch(e.target.value);
                            setIsRetPurchaseSearching(true);
                          }}
                          className="w-full pl-8 pr-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-medium text-xs focus:border-[#96633b]"
                        />
                      </div>

                      {/* Dropdown Suggestions */}
                      {isRetPurchaseSearching && retPurchaseSearchResults.length > 0 && (
                        <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#eed7c4] rounded-xl shadow-lg z-20 max-h-48 overflow-y-auto p-1 space-y-1">
                          {retPurchaseSearchResults.map((p) => (
                            <div
                              key={p.id}
                              onClick={() => {
                                setRetProdId(p.id);
                                setRetPurchaseProductSearch(`${p.name} (Stok: ${p.stock})`);
                                setIsRetPurchaseSearching(false);
                              }}
                              className="p-2 rounded-lg hover:bg-[#fcf5ed] cursor-pointer flex items-center justify-between transition-colors text-xs border border-transparent hover:border-[#eed7c4]"
                            >
                              <div>
                                <div className="font-bold text-[#3d2617]">{p.name}</div>
                                <div className="text-[10px] text-[#8a6b53] font-mono">{p.barcode || p.id}</div>
                              </div>
                              <span className="font-mono font-bold text-[#7c4e2f] text-[11px]">
                                Stok: {p.stock} {p.unit}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">Jumlah Qty Retur:</label>
                      <input
                        type="number"
                        min="1"
                        value={retQty}
                        onChange={(e) => setRetQty(Number(e.target.value))}
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-mono font-bold text-xs"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">Alasan Pengembalian:</label>
                      <input
                        type="text"
                        value={retReason}
                        onChange={(e) => setRetReason(e.target.value)}
                        placeholder="contoh: Kemasan bocor / expired..."
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-medium"
                      />
                    </div>
                    <CustomSelect
                      label="Kompensasi Nilai Retur:"
                      value={retAction}
                      onChange={(val) => setRetAction(val as any)}
                      options={[
                        { value: 'POTONG_HUTANG', label: 'Potong Saldo Hutang ke Supplier' },
                        { value: 'KEMBALI_TUNAI', label: 'Pengembalian Uang Tunai (Cash)' }
                      ]}
                    />
                  </div>

                  <div className="flex justify-end space-x-2 pt-1">
                    <button
                      onClick={() => setIsAddingPurchaseReturn(false)}
                      className="px-4 py-2 bg-[#f5ece3] text-[#543c2e] hover:bg-[#ebdccf] rounded-xl text-xs font-bold"
                    >
                      Batal
                    </button>
                    <button
                      onClick={handleSavePurchaseReturn}
                      className="px-5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold shadow-xs"
                    >
                      Simpan Retur & Potong Stok
                    </button>
                  </div>
                </div>
              )}

              {/* Table Purchase Returns */}
              <div className="bg-white rounded-3xl border border-[#e4d5c7] shadow-xs overflow-hidden">
                <div className="overflow-x-auto max-h-[calc(100vh-260px)] custom-scroll">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#f1e5d8] z-10">
                      <tr className="border-b border-[#dfcebe] text-[#634837] text-[10px] font-black uppercase tracking-wider">
                        <th className="py-3 px-4">No. Retur</th>
                        <th className="py-3 px-4">Tanggal</th>
                        <th className="py-3 px-4">Supplier</th>
                        <th className="py-3 px-4">Item & Alasan</th>
                        <th className="py-3 px-4 text-center">Tindakan</th>
                        <th className="py-3 px-4 text-right">Total Nilai Retur</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f0e4d7] font-medium">
                      {purchaseReturns.map((pr) => (
                        <tr key={pr.id} className="hover:bg-[#fcf8f4] transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-[#332219]">{pr.return_number}</td>
                          <td className="py-3 px-4 text-[#856b59]">{pr.date}</td>
                          <td className="py-3 px-4 font-bold text-[#332219]">{pr.supplier_name}</td>
                          <td className="py-3 px-4">
                            {pr.items.map((it, idx) => (
                              <div key={idx} className="text-[#543c2e]">
                                <span className="font-bold">{it.product_name}</span> ({it.qty} pcs)
                                <div className="text-[11px] text-[#856b59]">Alasan: {it.reason}</div>
                              </div>
                            ))}
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span className="px-2.5 py-1 rounded-full text-[10px] font-black bg-[#faebd7] text-[#7c4e2f] border border-[#eed7c4]">
                              {pr.action === 'POTONG_HUTANG' ? 'POTONG HUTANG' : 'KEMBALI TUNAI'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-rose-800 text-sm">
                            {formatRupiah(pr.total_return)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>
          )}

          {/* TAB 3: RETUR PENJUALAN KASIR */}
          {activeTab === 'sales_return' && (
            <div className="space-y-4 animate-fadeIn">
              
              {/* Form Input Retur Penjualan */}
              {isAddingSalesReturn && (
                <div className="p-5 bg-[#fcf5ed] border border-[#eed7c4] rounded-3xl space-y-4 animate-fadeIn">
                  <div className="flex items-center justify-between border-b border-[#eed7c4] pb-2">
                    <h4 className="font-extrabold text-sm text-[#3d2617]">Form Retur Belanja dari Pelanggan (Retur Jual)</h4>
                    <button onClick={() => setIsAddingSalesReturn(false)} className="text-[#856b59] hover:text-[#332219]">
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">No. Struk Nota Asli:</label>
                      <input
                        type="text"
                        value={retReceiptNo}
                        onChange={(e) => setRetReceiptNo(e.target.value)}
                        placeholder="contoh: TK-20260828-101"
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-mono font-bold"
                      />
                    </div>

                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">Nama Pelanggan:</label>
                      <input
                        type="text"
                        value={retCustName}
                        onChange={(e) => setRetCustName(e.target.value)}
                        placeholder="Pelanggan umum..."
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-medium"
                      />
                    </div>

                    <div className="relative">
                      <label className="font-bold text-[#543c2e] block mb-1">Produk yang Dikembalikan:</label>
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#8a6b53] absolute left-2.5 top-2.5" />
                        <input
                          type="text"
                          placeholder="Cari produk..."
                          value={retSalesProductSearch}
                          onFocus={() => setIsRetSalesSearching(true)}
                          onChange={(e) => {
                            setRetSalesProductSearch(e.target.value);
                            setIsRetSalesSearching(true);
                          }}
                          className="w-full pl-8 pr-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-medium text-xs focus:border-[#96633b]"
                        />
                      </div>

                      {/* Dropdown Suggestions */}
                      {isRetSalesSearching && retSalesSearchResults.length > 0 && (
                        <div className="absolute top-full left-0 right-0 mt-1 bg-white border border-[#eed7c4] rounded-xl shadow-lg z-20 max-h-48 overflow-y-auto p-1 space-y-1">
                          {retSalesSearchResults.map((p) => (
                            <div
                              key={p.id}
                              onClick={() => {
                                setRetSalesProdId(p.id);
                                setRetSalesProductSearch(`${p.name} (${formatRupiah(p.retail_price)})`);
                                setIsRetSalesSearching(false);
                              }}
                              className="p-2 rounded-lg hover:bg-[#fcf5ed] cursor-pointer flex items-center justify-between transition-colors text-xs border border-transparent hover:border-[#eed7c4]"
                            >
                              <div>
                                <div className="font-bold text-[#3d2617]">{p.name}</div>
                                <div className="text-[10px] text-[#8a6b53] font-mono">{p.barcode || p.id}</div>
                              </div>
                              <span className="font-mono font-bold text-[#7c4e2f] text-[11px]">
                                {formatRupiah(p.retail_price)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="font-bold text-[#543c2e] block mb-1">Jumlah Qty Retur:</label>
                      <input
                        type="number"
                        min="1"
                        value={retSalesQty}
                        onChange={(e) => setRetSalesQty(Number(e.target.value))}
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-mono font-bold"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="font-bold text-[#543c2e] block mb-1">Alasan Retur / Penukaran:</label>
                      <input
                        type="text"
                        value={retSalesReason}
                        onChange={(e) => setRetSalesReason(e.target.value)}
                        placeholder="contoh: Salah ukuran / kemasan bocor..."
                        className="w-full px-3 py-2 border border-[#dfcebe] rounded-xl bg-white font-medium"
                      />
                    </div>
                  </div>

                  <div className="flex justify-end space-x-2 pt-1">
                    <button
                      onClick={() => setIsAddingSalesReturn(false)}
                      className="px-4 py-2 bg-[#f5ece3] text-[#543c2e] hover:bg-[#ebdccf] rounded-xl text-xs font-bold"
                    >
                      Batal
                    </button>
                    <button
                      onClick={handleSaveSalesReturn}
                      className="px-5 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold shadow-xs"
                    >
                      Simpan Retur & Pulihkan Stok
                    </button>
                  </div>
                </div>
              )}

              {/* Table Sales Returns */}
              <div className="bg-white rounded-3xl border border-[#e4d5c7] shadow-xs overflow-hidden">
                <div className="overflow-x-auto max-h-[calc(100vh-260px)] custom-scroll">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-[#f1e5d8] z-10">
                      <tr className="border-b border-[#dfcebe] text-[#634837] text-[10px] font-black uppercase tracking-wider">
                        <th className="py-3 px-4">No. Retur</th>
                        <th className="py-3 px-4">Tanggal & Nota Asli</th>
                        <th className="py-3 px-4">Nama Pelanggan</th>
                        <th className="py-3 px-4">Item & Alasan</th>
                        <th className="py-3 px-4 text-right">Dana Dikembalikan</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#f0e4d7] font-medium">
                      {salesReturns.map((sr) => (
                        <tr key={sr.id} className="hover:bg-[#fcf8f4] transition-colors">
                          <td className="py-3 px-4 font-mono font-bold text-[#332219]">{sr.return_number}</td>
                          <td className="py-3 px-4">
                            <div className="text-[#332219] font-semibold">{sr.date}</div>
                            <div className="text-[11px] text-[#856b59] font-mono">Nota: {sr.receipt_number}</div>
                          </td>
                          <td className="py-3 px-4 font-bold text-[#332219]">{sr.customer_name}</td>
                          <td className="py-3 px-4">
                            {sr.items.map((it, idx) => (
                              <div key={idx} className="text-[#543c2e]">
                                <span className="font-bold">{it.product_name}</span> ({it.qty} pcs)
                                <div className="text-[11px] text-[#856b59]">Alasan: {it.reason}</div>
                              </div>
                            ))}
                          </td>
                          <td className="py-3 px-4 text-right font-mono font-black text-rose-800 text-sm">
                            {formatRupiah(sr.total_refund)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

            </div>
          )}

        </div>

        {/* Footer */}
        <div className="px-4 sm:px-6 lg:px-8 py-3 border-t border-[#e5d0be] bg-white flex items-center justify-between text-xs text-[#8a6b53] shrink-0">
          <span>Semua transaksi retur otomatis menyesuaikan kartu stok dan jurnal kas</span>
        </div>

      </div>
    </div>
  );
};
