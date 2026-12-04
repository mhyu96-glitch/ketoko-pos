import React, { useState, useEffect } from 'react';
import { 
  Package, 
  Search, 
  Plus, 
  Edit3, 
  Trash2, 
  ArrowLeft, 
  CheckCircle2, 
  ShoppingBag, 
  X,
  Upload,
  ImageIcon,
  Sparkles,
  Loader2,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  FileSpreadsheet,
  Download,
  AlertCircle,
  FileUp,
  RefreshCw,
  Cloud,
  CloudUpload,
  CloudDownload,
  Barcode
} from 'lucide-react';
import { db } from '../db';
import type { Product } from '../types';
import { formatRupiah } from '../services/escposService';
import { convertImageFileToWebP, type ImageConversionResult } from '../utils/imageConverter';
import { CustomSelect } from './CustomSelect';
import { syncService } from '../services/syncService';

// Format angka ke string titik ribuan Indonesia (contoh: 10950 -> "10.950")
export const formatRupiahInput = (val: string | number | undefined | null): string => {
  if (val === undefined || val === null) return '';
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return '';
  return parseInt(digits, 10).toLocaleString('id-ID');
};

// Parse string titik ribuan ke angka murni (contoh: "10.950" -> 10950)
export const parseRupiahInput = (val: string | number | undefined | null): number => {
  if (val === undefined || val === null) return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return 0;
  return parseInt(digits, 10) || 0;
};

// Parser cerdas untuk CSV/Excel impor angka Indonesia
export const parseIndonesianNumber = (raw: string | undefined | null): number => {
  if (!raw) return 0;
  const s = String(raw).trim();
  if (s.includes('.')) {
    if (s.includes(',')) {
      const clean = s.replace(/\./g, '').replace(',', '.').replace(/[^\d.-]/g, '');
      return Math.round(Number(clean)) || 0;
    }
    const parts = s.split('.');
    const isThousand = parts.length > 2 || (parts.length === 2 && parts[1].length === 3);
    if (isThousand) {
      const clean = s.replace(/\./g, '').replace(/[^\d-]/g, '');
      return Number(clean) || 0;
    }
  }
  const clean = s.replace(/,/g, '.').replace(/[^\d.-]/g, '');
  return Math.round(Number(clean)) || 0;
};

interface ProductPriceListViewProps {
  products: Product[];
  onGoToPOS: () => void;
  onOpenNewProduct: () => void;
  onProductsUpdated: () => Promise<void>;
}

export const ProductPriceListView: React.FC<ProductPriceListViewProps> = React.memo(({
  products,
  onGoToPOS,
  onOpenNewProduct,
  onProductsUpdated
}) => {
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('ALL');
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 150);
    return () => clearTimeout(t);
  }, [search]);

  const [stockFilter, setStockFilter] = useState<'ALL' | 'IN_STOCK' | 'OUT_OF_STOCK'>('ALL');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isBatchDeleting, setIsBatchDeleting] = useState(false);
  const [showBatchDeleteConfirm, setShowBatchDeleteConfirm] = useState(false);

  useEffect(() => {
    setCurrentPage(1);
    setSelectedIds(new Set());
  }, [debouncedSearch, selectedCategory, stockFilter]);

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [saveSuccessMsg, setSaveSuccessMsg] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState<string | null>(null);

  // Edit form state
  const [editName, setEditName] = useState('');
  const [editBuyPrice, setEditBuyPrice] = useState<string>('0');
  const [editRetailPrice, setEditRetailPrice] = useState<string>('0');
  const [editWholesalePrice, setEditWholesalePrice] = useState<string>('0');
  const [editMinWholesaleQty, setEditMinWholesaleQty] = useState<number>(1);
  const [editStock, setEditStock] = useState<number>(0);
  const [editRackLocation, setEditRackLocation] = useState('');
  const [editCategory, setEditCategory] = useState('Sparepart AC');
  const [editUnit, setEditUnit] = useState('Pcs');
  const [editUnitConversions, setEditUnitConversions] = useState<Array<{
    unit: string;
    factor: string;
    retail_price: string;
    barcode: string;
  }>>([]);

  // Edit Image state with WebP conversion
  const [editImageUrl, setEditImageUrl] = useState<string>('');
  const [editImageMeta, setEditImageMeta] = useState<ImageConversionResult | null>(null);
  const [isConvertingImage, setIsConvertingImage] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  // Cloud Sync State
  const [isCloudSyncModalOpen, setIsCloudSyncModalOpen] = useState(false);
  const [isSyncingCloud, setIsSyncingCloud] = useState(false);
  const [cloudSyncMsg, setCloudSyncMsg] = useState<string | null>(null);

  const handlePushGroundTruth = async () => {
    setIsSyncingCloud(true);
    setCloudSyncMsg('Mengupload seluruh produk lokal ke Cloud Supabase...');
    try {
      const res = await syncService.pushCatalogToSupabase((p) => {
        setCloudSyncMsg(`Mengunggah produk: ${p.current}/${p.total} (${p.percent}%)...`);
      });
      if (res.success) {
        setCloudSyncMsg(`✅ Sukses! ${res.totalUploaded.toLocaleString('id-ID')} produk aktif diunggah ke Cloud. ${res.totalDeleted} produk usang dibersihkan.`);
        await onProductsUpdated();
      } else {
        setCloudSyncMsg(`❌ Gagal: ${res.error}`);
      }
    } catch (err: any) {
      setCloudSyncMsg(`❌ Error: ${err.message}`);
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const handlePullCloudCatalog = async () => {
    setIsSyncingCloud(true);
    setCloudSyncMsg('Mengunduh katalog terbaru dari Cloud Supabase...');
    try {
      const res = await syncService.pullFromSupabase();
      if (res.error) {
        setCloudSyncMsg(`❌ Gagal: ${res.error}`);
      } else {
        setCloudSyncMsg(`✅ Sukses! ${res.count.toLocaleString('id-ID')} produk berhasil disinkronkan dari Cloud.`);
        await onProductsUpdated();
      }
    } catch (err: any) {
      setCloudSyncMsg(`❌ Error: ${err.message}`);
    } finally {
      setIsSyncingCloud(false);
    }
  };

  const categories = React.useMemo(() => {
    const catSet = new Set<string>();
    const len = products.length;
    for (let i = 0; i < len; i++) {
      if (products[i].category) catSet.add(products[i].category);
    }
    return ['ALL', ...Array.from(catSet).sort()];
  }, [products]);

  const filteredProducts = React.useMemo(() => {
    const q = debouncedSearch.toLowerCase().trim();

    return products.filter((p) => {
      const matchCat = selectedCategory === 'ALL' || p.category === selectedCategory;
      if (!matchCat) return false;

      if (stockFilter === 'IN_STOCK' && (p.stock || 0) <= 0) return false;
      if (stockFilter === 'OUT_OF_STOCK' && (p.stock || 0) > 0) return false;

      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.barcode.includes(q) ||
        p.id.toLowerCase().includes(q) ||
        p.rack_location.toLowerCase().includes(q) ||
        (p.category && p.category.toLowerCase().includes(q))
      );
    });
  }, [products, debouncedSearch, selectedCategory, stockFilter]);

  const totalPages = Math.ceil(filteredProducts.length / pageSize) || 1;
  const pageItems = React.useMemo(() => {
    return filteredProducts.slice((currentPage - 1) * pageSize, currentPage * pageSize);
  }, [filteredProducts, currentPage, pageSize]);

  const handleStartEdit = (prod: Product) => {
    setEditingProduct(prod);
    setEditName(prod.name);
    setEditBuyPrice(prod.buy_price != null ? formatRupiahInput(prod.buy_price) : '0');
    setEditRetailPrice(prod.retail_price != null ? formatRupiahInput(prod.retail_price) : '0');
    setEditWholesalePrice(prod.wholesale_price != null ? formatRupiahInput(prod.wholesale_price) : '0');
    setEditMinWholesaleQty(prod.min_wholesale_qty);
    setEditStock(prod.stock);
    setEditRackLocation(prod.rack_location);
    setEditCategory(prod.category || 'Sparepart AC');
    setEditUnit(prod.unit || 'Pcs');
    setEditUnitConversions(
      (prod.unit_conversions || []).map((c) => ({
        unit: c.unit || '',
        factor: c.factor ? String(c.factor) : '',
        retail_price: c.retail_price ? formatRupiahInput(c.retail_price) : '',
        barcode: c.barcode || ''
      }))
    );
    setEditImageUrl(prod.image_url || '');
    setEditImageMeta(null);
    setImageError(null);
  };

  const handleImageFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsConvertingImage(true);
    setImageError(null);

    try {
      const result = await convertImageFileToWebP(file, 600, 600, 0.85);
      setEditImageUrl(result.dataUrl);
      setEditImageMeta(result);
    } catch (err: any) {
      setImageError(err.message || 'Gagal memproses gambar');
    } finally {
      setIsConvertingImage(false);
    }
  };

  const handleRemoveImage = () => {
    setEditImageUrl('');
    setEditImageMeta(null);
    setImageError(null);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct || isSaving) return;

    setIsSaving(true);
    try {
      const cleanedConversions = editUnitConversions
        .map((c) => ({
          unit: c.unit.trim(),
          factor: Math.max(1, parseFloat(c.factor) || 0),
          retail_price: parseRupiahInput(c.retail_price),
          barcode: c.barcode.trim() || undefined
        }))
        .filter((c) => c.unit && c.factor > 0 && c.retail_price > 0);

      const updatedProduct: Product = {
        ...editingProduct,
        name: editName.trim(),
        category: editCategory,
        unit: editUnit,
        unit_conversions: cleanedConversions.length > 0 ? cleanedConversions : undefined,
        buy_price: parseRupiahInput(editBuyPrice),
        retail_price: parseRupiahInput(editRetailPrice),
        wholesale_price: parseRupiahInput(editWholesalePrice),
        min_wholesale_qty: editMinWholesaleQty,
        stock: editStock,
        rack_location: editRackLocation.trim(),
        image_url: editImageUrl.trim() || editingProduct.image_url || 'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80',
        updated_at: new Date().toISOString()
      };

      await syncService.syncProductChange(updatedProduct);

      setSaveSuccessMsg(`Data produk "${editName}" berhasil diperbarui.`);
      // Jalankan refresh di background agar tidak mengunci modal simpan
      onProductsUpdated?.().catch(() => {});

      setTimeout(() => {
        setSaveSuccessMsg(null);
        setEditingProduct(null);
        setIsSaving(false);
      }, 350);
    } catch (err: any) {
      alert('Gagal memperbarui produk: ' + err.message);
      setIsSaving(false);
    }
  };

  const handleDeleteProduct = async (prod: Product) => {
    try {
      setIsDeleting(prod.id);
      await syncService.deleteProduct(prod.id);
      setDeleteConfirmId(null);
      if (editingProduct?.id === prod.id) {
        setEditingProduct(null);
      }
      await onProductsUpdated();
    } catch (err: any) {
      console.error('Gagal menghapus produk:', err);
    } finally {
      setIsDeleting(null);
    }
  };

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0) return;
    try {
      setIsBatchDeleting(true);
      const toDelete = Array.from(selectedIds);
      await syncService.deleteProductsBatch(toDelete);
      setSelectedIds(new Set());
      setShowBatchDeleteConfirm(false);
      await onProductsUpdated();
    } catch (err: any) {
      alert('Gagal menghapus produk: ' + err.message);
    } finally {
      setIsBatchDeleting(false);
    }
  };

  // CSV Import / Export States
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [importPreview, setImportPreview] = useState<Product[]>([]);
  const [importTotalCount, setImportTotalCount] = useState<number>(0);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccessMsg, setImportSuccessMsg] = useState<string | null>(null);

  // 1. Download CSV Template
  const handleDownloadTemplate = () => {
    const headers = "barcode,name,category,buy_price,retail_price,wholesale_price,min_wholesale_qty,stock,unit,rack_location,min_stock_alert";
    const sampleRows = [
      "8992741910015,Minyak Goreng Bimoli 2L,Sembako,32000,36000,34500,6,24,Pouch,RAK-A1,5",
      "8992741910022,Beras Pandan Wangi 5kg,Sembako,68000,78000,75000,5,15,Sak,RAK-A2,3",
      "8992741910039,Gula Pasir Gulaku 1kg,Sembako,15500,18000,17000,10,50,Kg,RAK-A3,10",
      "089686010924,Indomie Goreng Spesial 85g,Makanan Instan,2800,3500,3100,40,120,Pcs,RAK-B1,20",
      "8991001101234,Kopi Kapal Api Special Mix 10s,Minuman,12000,15000,14000,10,40,Pack,RAK-B2,5"
    ].join("\n");
    const csvContent = `${headers}\n${sampleRows}`;
    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "Template_Produk_KetokoPOS.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  // 2. Export All Current Products to CSV
  const handleExportCSV = () => {
    if (products.length === 0) {
      alert("Belum ada data produk untuk diekspor.");
      return;
    }
    const headers = "id,barcode,name,category,buy_price,retail_price,wholesale_price,min_wholesale_qty,stock,unit,rack_location,min_stock_alert";
    const rows = products.map((p) => {
      const escape = (str: string) => `"${(str || "").replace(/"/g, '""')}"`;
      return [
        escape(p.id),
        escape(p.barcode),
        escape(p.name),
        escape(p.category || "Umum"),
        p.buy_price || 0,
        p.retail_price || 0,
        p.wholesale_price || 0,
        p.min_wholesale_qty || 1,
        p.stock || 0,
        escape(p.unit || "Pcs"),
        escape(p.rack_location || ""),
        p.min_stock_alert || 5
      ].join(",");
    });
    const csvContent = `${headers}\n${rows.join("\n")}`;
    const blob = new Blob(["\uFEFF" + csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const dateStr = new Date().toISOString().split("T")[0];
    link.href = url;
    link.download = `KetokoPOS_MasterProduk_${dateStr}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  };

  // 3. Parse and preview uploaded CSV file
  const handleCSVFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportSuccessMsg(null);

    try {
      const text = await file.text();
      const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
      if (lines.length < 2) {
        throw new Error("File CSV kosong atau hanya berisi baris header.");
      }

      // Auto detect separator (, or ;)
      const sep = lines[0].includes(";") ? ";" : ",";
      const headers = lines[0].split(sep).map((h) => h.trim().replace(/^["']|["']$/g, "").toLowerCase());

      const nameIdx = headers.findIndex((h) => h.includes("name") || h.includes("nama") || h.includes("barang") || h.includes("produk"));
      const barcodeIdx = headers.findIndex((h) => h.includes("barcode") || h.includes("kode"));
      const catIdx = headers.findIndex((h) => h.includes("category") || h.includes("kategori"));
      const buyPriceIdx = headers.findIndex((h) => h.includes("buy") || h.includes("modal") || h.includes("hpp") || h.includes("beli"));
      const retailPriceIdx = headers.findIndex((h) => h.includes("retail") || h.includes("jual") || h.includes("eceran") || h.includes("price") || h.includes("harga"));
      const wholesaleIdx = headers.findIndex((h) => h.includes("grosir") || h.includes("wholesale"));
      const minWholesaleQtyIdx = headers.findIndex((h) => h.includes("min_wholesale") || h.includes("min_qty") || h.includes("qty_grosir"));
      const stockIdx = headers.findIndex((h) => h.includes("stock") || h.includes("stok") || h.includes("qty") || h.includes("jumlah"));
      const unitIdx = headers.findIndex((h) => h.includes("unit") || h.includes("satuan"));
      const rackIdx = headers.findIndex((h) => h.includes("rack") || h.includes("rak") || h.includes("lokasi"));
      const minStockAlertIdx = headers.findIndex((h) => h.includes("alert") || h.includes("min_stock"));

      const existingMap = new Map(products.map((p) => [p.id, p]));
      const existingBarcodeMap = new Map(products.map((p) => [p.barcode, p]));

      const parsed: Product[] = [];
      for (let i = 1; i < lines.length; i++) {
        const row = lines[i].split(sep).map((c) => c.trim().replace(/^["']|["']$/g, ""));
        if (row.length === 0 || !row.some((cell) => cell.length > 0)) continue;

        const name = nameIdx !== -1 ? row[nameIdx] : row[1] || `Item Baris ${i}`;
        if (!name) continue;

        const barcode = barcodeIdx !== -1 ? row[barcodeIdx] : row[0] || "";
        const existing = existingMap.get(barcode) || (barcode ? existingBarcodeMap.get(barcode) : undefined);

        const category = catIdx !== -1 ? row[catIdx] : (existing?.category || "Sembako");
        const buy_price = buyPriceIdx !== -1 ? parseIndonesianNumber(row[buyPriceIdx]) : (existing?.buy_price || 0);
        const retail_price = retailPriceIdx !== -1 ? parseIndonesianNumber(row[retailPriceIdx]) : (existing?.retail_price || 0);
        const wholesale_price = wholesaleIdx !== -1 ? parseIndonesianNumber(row[wholesaleIdx]) : (existing?.wholesale_price || retail_price);
        const min_wholesale_qty = minWholesaleQtyIdx !== -1 ? parseIndonesianNumber(row[minWholesaleQtyIdx]) || 1 : (existing?.min_wholesale_qty || 1);
        const stock = stockIdx !== -1 && row[stockIdx] !== undefined && row[stockIdx] !== '' 
          ? parseIndonesianNumber(row[stockIdx]) 
          : (existing ? existing.stock : 0);
        const unit = unitIdx !== -1 ? row[unitIdx] || (existing?.unit || "Pcs") : (existing?.unit || "Pcs");
        const rack_location = rackIdx !== -1 ? row[rackIdx] || (existing?.rack_location || "Gudang Utama") : (existing?.rack_location || "Gudang Utama");
        const min_stock_alert = minStockAlertIdx !== -1 ? parseIndonesianNumber(row[minStockAlertIdx]) || 5 : (existing?.min_stock_alert || 5);

        parsed.push({
          id: existing?.id || barcode || `PRD-${Date.now()}-${i}`,
          barcode: barcode || existing?.barcode || `BC-${i}`,
          name: name,
          category: category || "Umum",
          buy_price: buy_price,
          retail_price: retail_price,
          wholesale_price: wholesale_price,
          min_wholesale_qty: min_wholesale_qty,
          stock: stock,
          unit: unit,
          rack_location: rack_location,
          min_stock_alert: min_stock_alert,
          image_url: existing?.image_url || "https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=600&q=80",
          updated_at: new Date().toISOString()
        });
      }

      if (parsed.length === 0) {
        throw new Error("Tidak ada data produk yang berhasil dibaca dari file CSV.");
      }

      setImportPreview(parsed);
      setImportTotalCount(parsed.length);
    } catch (err: any) {
      setImportError(err.message || "Gagal memproses file CSV.");
      setImportPreview([]);
      setImportTotalCount(0);
    }
  };

  // 4. Execute Import to IndexedDB
  const handleExecuteImport = async () => {
    if (importPreview.length === 0 || isImporting) return;
    setIsImporting(true);
    setImportError(null);

    try {
      const chunkSize = 2000;
      for (let i = 0; i < importPreview.length; i += chunkSize) {
        const chunk = importPreview.slice(i, i + chunkSize);
        await db.products.bulkPut(chunk);
      }

      setImportSuccessMsg(`🎉 Berhasil mengimpor ${importPreview.length.toLocaleString('id-ID')} produk ke toko!`);
      await onProductsUpdated();

      setTimeout(() => {
        setIsImportModalOpen(false);
        setImportPreview([]);
        setImportTotalCount(0);
        setImportSuccessMsg(null);
      }, 1500);
    } catch (err: any) {
      setImportError("Gagal menyimpan ke database: " + err.message);
    } finally {
      setIsImporting(false);
    }
  };

  // Metrics
  const totalSKU = products.length;

  return (
    <div className="flex-1 p-3 sm:p-5 overflow-y-auto bg-[#f6f0ea] space-y-4">
      
      {/* Header Bar */}
      <div className="bg-white p-4 sm:p-5 rounded-3xl border border-[#e5d0be] shadow-xs flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <div className="p-2.5 rounded-2xl bg-[#faebd7] text-[#96633b] border border-[#eed7c4] shadow-xs">
            <Package className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold text-[#3d2617] tracking-tight flex items-center gap-2">
              <span>Master Data : Daftar Item & Harga Barang</span>
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-[#faebd7] text-[#96633b] border border-[#eed7c4]">
                {totalSKU} SKU
              </span>
            </h1>
            <p className="text-xs text-[#8a6b53] mt-0.5">
              Kelola daftar produk, foto WebP, harga modal beli, harga eceran retail, dan tier harga grosir toko
            </p>
          </div>
        </div>

        <div className="flex items-center space-x-2 w-full sm:w-auto flex-wrap sm:flex-nowrap gap-y-2">
          <button
            onClick={() => {
              setImportPreview([]);
              setImportError(null);
              setImportSuccessMsg(null);
              setIsImportModalOpen(true);
            }}
            className="px-3.5 py-2 bg-[#f0f9ff] hover:bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd] rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 shadow-xs transition-all"
            title="Import daftar produk massal dari file CSV / Excel"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#0284c7]" />
            <span>Import CSV</span>
          </button>

          <button
            onClick={handleExportCSV}
            className="px-3.5 py-2 bg-[#edf5ee] hover:bg-[#dcf0df] text-[#166534] border border-[#cce2cf] rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 shadow-xs transition-all"
            title="Download seluruh daftar produk toko ke file CSV"
          >
            <Download className="w-4 h-4 text-[#166534]" />
            <span>Export CSV</span>
          </button>

          <button
            onClick={() => {
              setCloudSyncMsg(null);
              setIsCloudSyncModalOpen(true);
            }}
            className="px-3.5 py-2 bg-[#fdf2e9] hover:bg-[#faebd7] text-[#96633b] border border-[#f0d0b7] rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 shadow-xs transition-all"
            title="Sinkronisasi Master Katalog Produk dengan Cloud Supabase"
          >
            <RefreshCw className={`w-4 h-4 text-[#96633b] ${isSyncingCloud ? 'animate-spin' : ''}`} />
            <span>Sinkron Cloud</span>
          </button>

          <button
            onClick={onOpenNewProduct}
            className="flex-1 sm:flex-none px-4 py-2 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold flex items-center justify-center space-x-1.5 shadow-xs transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>+ Item Baru</span>
          </button>

          <button
            onClick={onGoToPOS}
            className="px-4 py-2 bg-[#f5ebe0] hover:bg-[#ebd7c5] text-[#5c3c26] border border-[#ddc3aa] rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all"
          >
            <ShoppingBag className="w-4 h-4 text-[#96633b]" />
            <span>Ke Kasir POS</span>
            <ArrowLeft className="w-3.5 h-3.5 rotate-180" />
          </button>
        </div>
      </div>

      {/* Search & Filter Toolbar (Structured 2-Row Layout) */}
      <div className="bg-white p-4 sm:p-5 rounded-3xl border border-[#e5d0be] shadow-xs space-y-3.5">
        
        {/* Row 1: Wide Search Bar + Stock Status Segmented Filter */}
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          {/* Search Bar */}
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#8a6b53] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama barang, barcode, SKU, kategori, atau lokasi rak..."
              className="w-full pl-10 pr-9 py-2.5 bg-[#fcf9f5] text-[#3d2617] rounded-xl border border-[#ddc3aa] text-xs focus:bg-white focus:border-[#96633b] focus:outline-none placeholder:text-[#8a6b53] font-medium transition-colors"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#8a6b53] hover:text-[#3d2617] p-0.5 rounded-md"
                title="Hapus pencarian"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>

          {/* Stock Filter Segmented Control */}
          <div className="flex items-center bg-[#f5ebe0] p-1 rounded-xl border border-[#ddc3aa] shrink-0 self-start lg:self-auto">
            <button
              type="button"
              onClick={() => setStockFilter('ALL')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap ${
                stockFilter === 'ALL'
                  ? 'bg-[#96633b] text-white shadow-xs'
                  : 'text-[#5c3c26] hover:bg-[#ebd7c5]'
              }`}
            >
              Semua ({products.length.toLocaleString('id-ID')})
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('IN_STOCK')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                stockFilter === 'IN_STOCK'
                  ? 'bg-[#166534] text-white shadow-xs'
                  : 'text-[#166534] hover:bg-[#dcf0df]'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${stockFilter === 'IN_STOCK' ? 'bg-emerald-200' : 'bg-emerald-600'}`} />
              <span>Ada Stok ({products.filter((p) => (p.stock || 0) > 0).length.toLocaleString('id-ID')})</span>
            </button>
            <button
              type="button"
              onClick={() => setStockFilter('OUT_OF_STOCK')}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 ${
                stockFilter === 'OUT_OF_STOCK'
                  ? 'bg-[#dc2626] text-white shadow-xs'
                  : 'text-[#dc2626] hover:bg-[#fee2e2]'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${stockFilter === 'OUT_OF_STOCK' ? 'bg-rose-200' : 'bg-rose-600'}`} />
              <span>Stok Habis ({products.filter((p) => !p.stock || p.stock <= 0).length.toLocaleString('id-ID')})</span>
            </button>
          </div>
        </div>

        {/* Row 2: Clean Full-Width Category Filter Pills */}
        <div className="pt-3 border-t border-[#f2e5d8] flex flex-col sm:flex-row sm:items-center gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#8a6b53] shrink-0">
            Kategori:
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {categories.map((cat) => {
              const isSelected = selectedCategory === cat;
              const catCount = cat === 'ALL'
                ? products.length
                : products.filter((p) => (p.category || 'Umum') === cat).length;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSelectedCategory(cat)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold whitespace-nowrap transition-all border flex items-center gap-1.5 ${
                    isSelected
                      ? 'bg-[#96633b] text-white border-[#96633b] shadow-xs'
                      : 'bg-[#fcf9f5] text-[#5c3c26] hover:bg-[#faebd7] border-[#e5d0be]'
                  }`}
                >
                  <span>{cat === 'ALL' ? 'Semua Kategori' : cat}</span>
                  <span className={`text-[10px] font-mono px-1.5 py-0.2 rounded-md ${
                    isSelected ? 'bg-white/20 text-white' : 'bg-[#f5ebe0] text-[#8a6b53]'
                  }`}>
                    {catCount}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

      </div>

      {/* 0-Data Onboarding Welcome Banner */}
      {products.length === 0 && (
        <div className="p-6 rounded-3xl bg-gradient-to-br from-[#fbf5ee] to-[#f4e8dc] border-2 border-dashed border-[#ddc3aa] shadow-xs animate-fadeIn">
          <div className="max-w-xl mx-auto text-center space-y-3">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-[#96633b] text-amber-100 flex items-center justify-center shadow-md">
              <Package className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-base font-extrabold text-[#3d2617]">Selamat Datang di Master Data Toko!</h3>
              <p className="text-xs text-[#8a6b53] mt-1 leading-relaxed">
                Aplikasi kasir ini baru dan siap digunakan. Belum ada produk yang terdaftar di database lokal. Silakan pilih metode untuk mulai mengisi barang:
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                onClick={onOpenNewProduct}
                className="px-4 py-2.5 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold flex items-center space-x-2 shadow-xs transition-all"
              >
                <Plus className="w-4 h-4" />
                <span>+ Tambah Produk Manual</span>
              </button>
              <button
                onClick={() => {
                  setImportPreview([]);
                  setImportError(null);
                  setImportSuccessMsg(null);
                  setIsImportModalOpen(true);
                }}
                className="px-4 py-2.5 bg-[#f0f9ff] hover:bg-[#e0f2fe] text-[#0369a1] border border-[#bae6fd] rounded-xl text-xs font-bold flex items-center space-x-2 shadow-xs transition-all"
              >
                <FileSpreadsheet className="w-4 h-4 text-[#0284c7]" />
                <span>📊 Import dari Excel / CSV</span>
              </button>
              <button
                onClick={handleDownloadTemplate}
                className="px-4 py-2.5 bg-white hover:bg-[#f5ebe0] text-[#5c3c26] border border-[#ddc3aa] rounded-xl text-xs font-bold flex items-center space-x-2 shadow-xs transition-all"
              >
                <Download className="w-4 h-4 text-[#96633b]" />
                <span>📥 Download Template CSV</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Batch Actions Bar */}
      {selectedIds.size > 0 && (
        <div className="bg-[#fff7ed] border border-[#fed7aa] p-3.5 rounded-2xl flex flex-wrap items-center justify-between gap-3 text-xs shadow-xs animate-fadeIn">
          <div className="flex items-center space-x-2 font-bold text-[#9a3412]">
            <span className="bg-[#ffedd5] px-2.5 py-1 rounded-lg border border-[#fed7aa]">
              ✓ {selectedIds.size.toLocaleString('id-ID')} produk dipilih
            </span>
            {filteredProducts.length > selectedIds.size && (
              <button
                onClick={() => {
                  const next = new Set<string>();
                  filteredProducts.forEach((p) => next.add(p.id));
                  setSelectedIds(next);
                }}
                className="text-[#0369a1] underline hover:text-[#0284c7] font-semibold text-xs ml-2 cursor-pointer"
              >
                Pilih seluruh {filteredProducts.length.toLocaleString('id-ID')} produk hasil filter
              </button>
            )}
          </div>
          <div className="flex items-center space-x-2">
            <button
              onClick={() => setSelectedIds(new Set())}
              className="px-3 py-1.5 bg-white hover:bg-[#ffedd5] text-[#7c2d12] border border-[#fed7aa] rounded-xl font-bold transition-all cursor-pointer"
            >
              Batal Pilih
            </button>
            <button
              onClick={() => setShowBatchDeleteConfirm(true)}
              disabled={isBatchDeleting}
              className="px-3.5 py-1.5 bg-[#dc2626] hover:bg-[#b91c1c] text-white rounded-xl font-bold flex items-center space-x-1.5 shadow-xs transition-all cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>Hapus Masal ({selectedIds.size.toLocaleString('id-ID')} Produk)</span>
            </button>
          </div>
        </div>
      )}

      {/* Products Master Table */}
      <div className="bg-white rounded-3xl border border-[#e5d0be] shadow-xs overflow-hidden">
        <div className="overflow-auto max-h-[calc(100vh-285px)] min-h-[420px]">
          <table className="w-full min-w-[960px] text-left text-xs border-separate border-spacing-0">
            <colgroup>
              <col className="w-11" />
              <col className="min-w-[240px]" />
              <col className="w-48" />
              <col className="w-40" />
              <col className="w-44" />
              <col className="w-36" />
              <col className="w-28" />
              <col className="w-32" />
              <col className="w-28" />
            </colgroup>
            <thead className="sticky top-0 z-20 bg-[#f5ebe0] text-[#5c3c26] font-extrabold text-[11px] uppercase tracking-wider">
              <tr>
                <th className="px-3 py-3.5 text-center bg-[#f5ebe0] border-b border-[#e5d0be]">
                  <input
                    type="checkbox"
                    className="w-4 h-4 rounded border-[#ddc3aa] text-[#96633b] focus:ring-[#96633b] cursor-pointer accent-[#96633b]"
                    checked={pageItems.length > 0 && pageItems.every((p) => selectedIds.has(p.id))}
                    onChange={(e) => {
                      const next = new Set(selectedIds);
                      if (e.target.checked) {
                        pageItems.forEach((p) => next.add(p.id));
                      } else {
                        pageItems.forEach((p) => next.delete(p.id));
                      }
                      setSelectedIds(next);
                    }}
                    title="Pilih semua di halaman ini"
                  />
                </th>
                <th className="px-4 py-3.5 bg-[#f5ebe0] border-b border-[#e5d0be]">Produk &amp; Kode</th>
                <th className="px-3 py-3.5 bg-[#f5ebe0] border-b border-[#e5d0be]">Kategori &amp; Rak</th>
                <th className="px-3 py-3.5 text-right bg-[#f5ebe0] border-b border-[#e5d0be]">Harga Beli (Modal)</th>
                <th className="px-3 py-3.5 text-right bg-[#f5ebe0] border-b border-[#e5d0be]">Harga Eceran (Retail)</th>
                <th className="px-3 py-3.5 text-right bg-[#f5ebe0] border-b border-[#e5d0be]">Harga Grosir</th>
                <th className="px-3 py-3.5 text-center bg-[#f5ebe0] border-b border-[#e5d0be]">Margin %</th>
                <th className="px-3 py-3.5 text-center bg-[#f5ebe0] border-b border-[#e5d0be]">Sisa Stok</th>
                <th className="px-4 py-3.5 text-center bg-[#f5ebe0] border-b border-[#e5d0be]">Aksi</th>
              </tr>
            </thead>
            <tbody className="font-sans">
              {pageItems.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-14 text-center text-[#8a6b53]">
                    <Package className="w-10 h-10 mx-auto mb-2 opacity-30 text-[#96633b]" />
                    <p className="text-sm font-semibold text-[#3d2617]">Tidak ada data produk yang cocok.</p>
                    <p className="text-xs text-[#8a6b53] mt-0.5">Coba cari dengan kata kunci lain atau tambah item baru.</p>
                  </td>
                </tr>
              ) : (
                pageItems.map((prod) => {
                  const marginPercent = prod.retail_price > 0
                    ? (((prod.retail_price - prod.buy_price) / prod.retail_price) * 100).toFixed(1)
                    : '0.0';

                  const hasWholesale = prod.wholesale_price > 0 && prod.wholesale_price < prod.retail_price;
                  const unitLabel = (prod.unit || 'PCS').toUpperCase();
                  const cleanBarcode = (prod.barcode || '').trim();
                  const cleanItemCode = prod.id.replace(/^(?:msl-(?:mill-)?prd-|prod-msl-)/i, '');
                  const primaryCode = cleanBarcode || cleanItemCode || prod.id;
                  const showSecondaryId =
                    Boolean(cleanBarcode) &&
                    cleanItemCode !== cleanBarcode &&
                    prod.id !== cleanBarcode;

                  const categoryLabel = (prod.category || 'Umum').trim() || 'Umum';
                  const cleanRack = (prod.rack_location || '').trim();
                  const showRack =
                    Boolean(cleanRack) &&
                    cleanRack !== '-' &&
                    cleanRack.toLowerCase() !== categoryLabel.toLowerCase();

                  const stockQty = Number(prod.stock) || 0;
                  const isOutOfStock = stockQty <= 0;
                  const isLowStock = !isOutOfStock && stockQty <= (prod.min_stock_alert || 0);

                  return (
                    <tr
                      key={prod.id}
                      className={`hover:bg-[#fcf9f5] transition-colors ${selectedIds.has(prod.id) ? 'bg-[#fff7ed]' : 'bg-white'}`}
                    >
                      
                      {/* Row Checkbox */}
                      <td className="px-3 py-3 text-center align-middle border-b border-[#f2e5d8]">
                        <input
                          type="checkbox"
                          className="w-4 h-4 rounded border-[#ddc3aa] text-[#96633b] focus:ring-[#96633b] cursor-pointer accent-[#96633b]"
                          checked={selectedIds.has(prod.id)}
                          onChange={(e) => {
                            const next = new Set(selectedIds);
                            if (e.target.checked) next.add(prod.id);
                            else next.delete(prod.id);
                            setSelectedIds(next);
                          }}
                        />
                      </td>

                      {/* Product Name, SKU & Barcode */}
                      <td className="px-4 py-3 align-middle border-b border-[#f2e5d8]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {prod.image_url ? (
                            <img
                              src={prod.image_url}
                              alt={prod.name}
                              className="w-9 h-9 rounded-xl object-cover border border-[#e5d0be] shrink-0 bg-[#fcf9f5]"
                            />
                          ) : null}
                          <div className="min-w-0">
                            <div className="font-bold text-[#3d2617] leading-snug text-xs sm:text-[13px] truncate">
                              {prod.name}
                            </div>
                            <div className="font-mono text-[11px] text-[#8a6b53] mt-1 flex flex-wrap items-center gap-1.5">
                              <span className="inline-flex items-center gap-1 font-semibold text-[#96633b] bg-[#faebd7] px-2 py-0.5 rounded-md border border-[#eed7c4]">
                                <Barcode className="w-3 h-3 opacity-80" />
                                <span>{primaryCode}</span>
                              </span>
                              {showSecondaryId && (
                                <span className="text-[10px] font-semibold text-[#5c3c26] bg-[#fcf9f5] px-1.5 py-0.5 rounded border border-[#e5d0be]">
                                  Kode: {cleanItemCode}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {/* Category & Location */}
                      <td className="px-3 py-3 align-middle border-b border-[#f2e5d8]">
                        <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#fcf9f5] text-[#3d2617] border border-[#e5d0be] font-semibold text-[11px] leading-tight">
                          {categoryLabel}
                        </span>
                        {showRack && (
                          <div className="text-[10px] font-mono text-[#8a6b53] mt-1">
                            Rak: {cleanRack}
                          </div>
                        )}
                      </td>

                      {/* Buy Price */}
                      <td className="px-3 py-3 text-right align-middle border-b border-[#f2e5d8] whitespace-nowrap tabular-nums">
                        <span className="font-mono text-[#5c3c26] font-semibold text-xs">
                          {formatRupiah(prod.buy_price)}
                        </span>
                        <span className="text-[10px] text-[#8a6b53] font-sans font-medium ml-1">
                          /{unitLabel}
                        </span>
                      </td>

                      {/* Retail Price */}
                      <td className="px-3 py-3 text-right align-middle border-b border-[#f2e5d8] whitespace-nowrap tabular-nums">
                        <span className="font-mono font-extrabold text-[#166534] text-xs sm:text-sm">
                          {formatRupiah(prod.retail_price)}
                        </span>
                        <span className="text-[10px] font-medium text-[#8a6b53] font-sans ml-1">
                          /{unitLabel}
                        </span>
                      </td>

                      {/* Wholesale Price */}
                      <td className="px-3 py-3 text-right align-middle border-b border-[#f2e5d8] whitespace-nowrap tabular-nums">
                        {hasWholesale ? (
                          <div>
                            <div className="font-mono font-bold text-[#96633b] text-xs">
                              {formatRupiah(prod.wholesale_price)}
                            </div>
                            <span className="inline-block mt-0.5 text-[10px] font-semibold text-[#96633b] bg-[#faebd7] px-1.5 py-0.5 rounded-full border border-[#eed7c4]">
                              &ge; {prod.min_wholesale_qty} {unitLabel}
                            </span>
                          </div>
                        ) : (
                          <span className="text-[#8a6b53] text-xs font-mono">—</span>
                        )}
                      </td>

                      {/* Margin % */}
                      <td className="px-3 py-3 text-center align-middle border-b border-[#f2e5d8] whitespace-nowrap tabular-nums">
                        <span className="inline-flex items-center font-mono font-bold text-[11px] text-[#166534] bg-[#edf5ee] px-2.5 py-0.5 rounded-full border border-[#cce2cf]">
                          +{marginPercent}%
                        </span>
                      </td>

                      {/* Stock */}
                      <td className="px-3 py-3 text-center align-middle border-b border-[#f2e5d8] whitespace-nowrap tabular-nums">
                        {isOutOfStock ? (
                          <div className="inline-flex flex-col items-center">
                            <span className="px-2.5 py-0.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-mono font-extrabold text-xs">
                              0 {unitLabel}
                            </span>
                            <span className="text-[9px] text-rose-600 font-extrabold uppercase tracking-wider mt-0.5">
                              Stok Habis
                            </span>
                          </div>
                        ) : isLowStock ? (
                          <div className="inline-flex flex-col items-center">
                            <span className="px-2.5 py-0.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-mono font-extrabold text-xs">
                              {stockQty.toLocaleString('id-ID')} {unitLabel}
                            </span>
                            <span className="text-[9px] text-amber-700 font-extrabold uppercase tracking-wider mt-0.5">
                              Stok Tipis
                            </span>
                          </div>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-1 rounded-lg bg-[#fcf9f5] text-[#3d2617] border border-[#e5d0be] font-mono font-bold text-xs">
                            {stockQty.toLocaleString('id-ID')} {unitLabel}
                          </span>
                        )}
                      </td>

                      {/* Actions */}
                      <td className="px-4 py-3 text-center align-middle border-b border-[#f2e5d8] whitespace-nowrap">
                        {deleteConfirmId === prod.id ? (
                          <div className="flex items-center justify-center space-x-1 animate-fadeIn">
                            <button
                              type="button"
                              onClick={() => handleDeleteProduct(prod)}
                              disabled={isDeleting === prod.id}
                              className="px-2 py-1 text-[11px] font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-lg shadow-xs transition-all"
                            >
                              {isDeleting === prod.id ? '...' : 'Ya, Hapus'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteConfirmId(null)}
                              className="px-2 py-1 text-[11px] font-medium bg-[#ebdccf] hover:bg-[#dfcebe] text-[#5c3c26] rounded-lg transition-all"
                            >
                              Batal
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-center space-x-1.5">
                            <button
                              type="button"
                              onClick={() => handleStartEdit(prod)}
                              title="Edit Foto & Data Barang"
                              className="p-1.5 rounded-xl bg-[#faebd7] hover:bg-[#f6dfc4] text-[#96633b] border border-[#eed7c4] transition-colors shadow-2xs"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>

                            <button
                              type="button"
                              onClick={() => setDeleteConfirmId(prod.id)}
                              title="Hapus Produk"
                              className="p-1.5 rounded-xl bg-[#fbeeed] hover:bg-[#f8dbdb] text-rose-700 border border-[#f4cfcf] transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>

                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="p-3 bg-[#fdfaf7] border-t border-[#e5d0be] flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="text-xs text-[#8a6b53]">
            Menampilkan <b className="text-[#3d2617]">{filteredProducts.length > 0 ? (currentPage - 1) * pageSize + 1 : 0}</b> -{' '}
            <b className="text-[#3d2617]">{Math.min(currentPage * pageSize, filteredProducts.length)}</b> dari{' '}
            <b className="text-[#3d2617]">{filteredProducts.length.toLocaleString('id-ID')}</b> total produk
          </div>

          <div className="flex items-center space-x-1">
            <button
              onClick={() => setCurrentPage(1)}
              disabled={currentPage === 1}
              title="Halaman Pertama"
              className="p-1.5 rounded-lg bg-white border border-[#ddc3aa] text-[#5c3c26] hover:bg-[#f5ebe0] disabled:opacity-40 disabled:hover:bg-white"
            >
              <ChevronsLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage === 1}
              title="Halaman Sebelumnya"
              className="p-1.5 rounded-lg bg-white border border-[#ddc3aa] text-[#5c3c26] hover:bg-[#f5ebe0] disabled:opacity-40 disabled:hover:bg-white"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <span className="px-3 py-1 text-xs font-bold text-[#6d4327] bg-[#faebd7] border border-[#ecdac5] rounded-lg">
              Halaman {currentPage} / {totalPages}
            </span>

            <button
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              title="Halaman Selanjutnya"
              className="p-1.5 rounded-lg bg-white border border-[#ddc3aa] text-[#5c3c26] hover:bg-[#f5ebe0] disabled:opacity-40 disabled:hover:bg-white"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
            <button
              onClick={() => setCurrentPage(totalPages)}
              disabled={currentPage >= totalPages}
              title="Halaman Terakhir"
              className="p-1.5 rounded-lg bg-white border border-[#ddc3aa] text-[#5c3c26] hover:bg-[#f5ebe0] disabled:opacity-40 disabled:hover:bg-white"
            >
              <ChevronsRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Edit Product & Photo Modal Popup */}
      {editingProduct && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-stone-950/40 backdrop-blur-xs animate-fadeIn">
          <div className="bg-[#fcf9f5] border border-[#e5d0be] w-full max-w-xl rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Modal Header */}
            <div className="p-4 sm:p-5 border-b border-[#85542f] bg-gradient-to-r from-[#96633b] to-[#a6744c] text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-2xl bg-[#83532e] text-amber-200 border border-[#a6744c]">
                  <Edit3 className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Ubah Foto & Data Produk</h3>
                  <p className="text-xs text-[#fcefe3] font-mono">{editingProduct.id} • {editingProduct.barcode}</p>
                </div>
              </div>
              <button
                onClick={() => setEditingProduct(null)}
                className="p-1.5 rounded-xl text-[#fcefe3] hover:text-white hover:bg-[#83532e]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Form */}
            <form onSubmit={handleSaveEdit} className="p-5 sm:p-6 space-y-4 text-xs bg-[#fcf9f5] overflow-y-auto">
              
              {/* Photo Upload & WebP Conversion Section */}
              <div className="p-3.5 bg-white rounded-2xl border border-[#e5d0be] shadow-xs space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[#3d2617] font-bold text-xs flex items-center">
                    <ImageIcon className="w-4 h-4 mr-1.5 text-[#96633b]" />
                    Foto Produk (Format WebP Otomatis)
                  </span>
                  <span className="text-[10px] text-[#8a6b53] font-medium flex items-center">
                    <Sparkles className="w-3 h-3 mr-1 text-amber-500" />
                    Optimal & Cepat
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  {/* Image Preview Box */}
                  <div className="relative w-20 h-20 rounded-2xl border-2 border-dashed border-[#ddc3aa] bg-[#fcf9f5] flex items-center justify-center overflow-hidden shrink-0 group">
                    {editImageUrl ? (
                      <>
                        <img 
                          src={editImageUrl} 
                          alt="Preview" 
                          className="w-full h-full object-cover" 
                        />
                        <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center">
                          <button
                            type="button"
                            onClick={handleRemoveImage}
                            className="p-1 bg-rose-600 text-white rounded-md hover:bg-rose-700 transition-colors shadow-xs"
                            title="Hapus foto"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    ) : (
                      <div className="flex flex-col items-center justify-center text-[#a08573] p-1 text-center">
                        <ImageIcon className="w-6 h-6 mb-0.5 opacity-50 text-[#96633b]" />
                        <span className="text-[9px]">Tanpa foto</span>
                      </div>
                    )}

                    {isConvertingImage && (
                      <div className="absolute inset-0 bg-black/60 backdrop-blur-2xs flex flex-col items-center justify-center text-white text-[9px] space-y-1">
                        <Loader2 className="w-4 h-4 animate-spin text-amber-300" />
                        <span>WebP...</span>
                      </div>
                    )}
                  </div>

                  {/* Upload Actions */}
                  <div className="flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="px-3.5 py-1.5 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold cursor-pointer transition-all shadow-xs flex items-center space-x-1.5">
                        <Upload className="w-3.5 h-3.5" />
                        <span>{editImageUrl ? 'Ganti Foto' : 'Upload Foto'}</span>
                        <input 
                          type="file" 
                          accept="image/png,image/jpeg,image/jpg,image/webp,image/gif,image/bmp" 
                          onChange={handleImageFileChange} 
                          className="hidden" 
                        />
                      </label>

                      {editImageUrl && (
                        <button
                          type="button"
                          onClick={handleRemoveImage}
                          className="px-2.5 py-1.5 bg-[#f5ebe0] text-[#5c3c26] hover:bg-[#ebd7c5] rounded-xl text-xs font-bold border border-[#ddc3aa] transition-colors"
                        >
                          Hapus
                        </button>
                      )}
                    </div>

                    {editImageMeta ? (
                      <div className="text-[10px] text-[#166534] font-bold">
                        ✓ WebP Terkonversi: {editImageMeta.webpSizeKb} KB ({editImageMeta.width}x{editImageMeta.height} px)
                      </div>
                    ) : (
                      <p className="text-[11px] text-[#8a6b53]">
                        Unggah foto produk baru, otomatis dikonversi ke format WebP ringan.
                      </p>
                    )}

                    {imageError && (
                      <p className="text-[10px] text-rose-600 font-semibold">{imageError}</p>
                    )}
                  </div>
                </div>
              </div>

              {/* Product Name */}
              <div>
                <label className="text-[#5c3c26] font-semibold mb-1 block">Nama Produk</label>
                <input
                  type="text"
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  required
                  className="w-full px-3 py-2 bg-white text-[#3d2617] rounded-xl border border-[#ddc3aa] focus:bg-white focus:border-[#96633b]"
                />
              </div>

              {/* Category & Unit */}
              <div className="grid grid-cols-2 gap-3">
                <CustomSelect
                  label="Kategori"
                  value={editCategory}
                  onChange={setEditCategory}
                  options={Array.from(
                    new Set([
                      ...categories.filter((c) => c !== 'ALL'),
                      ...(editCategory ? [editCategory] : []),
                      'Sembako',
                      'Minuman & Jajanan',
                      'Kebutuhan Dapur',
                      'Kebersihan & Rumah Tangga',
                      'Perlengkapan & Lain-Lain',
                      'Sparepart AC',
                      'Unit AC',
                      'Umum'
                    ])
                  )}
                />

                <CustomSelect
                  label="Satuan (Unit)"
                  value={editUnit}
                  onChange={setEditUnit}
                  options={Array.from(
                    new Set([
                      ...(editUnit ? [editUnit] : []),
                      'PCS',
                      'PAK',
                      'DOS',
                      'SAK',
                      'TBG',
                      'BKS',
                      'BTL',
                      'RTG',
                      'KOTAK',
                      'POUCH',
                      'KG'
                    ])
                  )}
                />
              </div>

              {/* Prices: Buy, Retail, Wholesale, Min Qty */}
              <div className="grid grid-cols-2 gap-3 p-3.5 bg-white rounded-2xl border border-[#e5d0be] shadow-xs">
                <div>
                  <label className="text-[#8a6b53] mb-1 block font-medium">Harga Modal Beli (Rp)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={editBuyPrice}
                    onChange={(e) => setEditBuyPrice(formatRupiahInput(e.target.value))}
                    className="w-full px-3 py-1.5 bg-[#fcf9f5] text-[#3d2617] font-mono font-semibold rounded-lg border border-[#ddc3aa] focus:bg-white focus:border-[#96633b] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-[#8a6b53] mb-1 block font-medium">Harga Jual Eceran (Rp)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={editRetailPrice}
                    onChange={(e) => setEditRetailPrice(formatRupiahInput(e.target.value))}
                    className="w-full px-3 py-1.5 bg-[#fcf9f5] text-[#166534] font-mono font-bold rounded-lg border border-[#ddc3aa] focus:bg-white focus:border-[#96633b] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-[#8a6b53] mb-1 block font-medium">Harga Grosir (Rp)</label>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="0"
                    value={editWholesalePrice}
                    onChange={(e) => setEditWholesalePrice(formatRupiahInput(e.target.value))}
                    className="w-full px-3 py-1.5 bg-[#fcf9f5] text-[#96633b] font-mono font-bold rounded-lg border border-[#ddc3aa] focus:bg-white focus:border-[#96633b] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="text-[#8a6b53] mb-1 block font-medium">Min. Qty Grosir ({editUnit})</label>
                  <input
                    type="number"
                    min="1"
                    value={editMinWholesaleQty}
                    onChange={(e) => setEditMinWholesaleQty(parseInt(e.target.value) || 1)}
                    className="w-full px-3 py-1.5 bg-[#fcf9f5] text-[#3d2617] font-mono font-semibold rounded-lg border border-[#ddc3aa] text-center"
                  />
                </div>
              </div>

              {/* Konversi Satuan (Multi-Satuan: 1 Dus isi berapa & Harga Jual berapa) */}
              <div className="p-3.5 bg-white rounded-2xl border border-[#e5d0be] shadow-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-[#3d2617] text-xs">Konversi Satuan (Dus / Pak / Bal)</div>
                    <div className="text-[10px] text-[#8a6b53]">
                      Satuan dasar: <b>1 {editUnit || 'Pcs'}</b>. Atur isi &amp; harga jual per satuan besar.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setEditUnitConversions((prev) => [
                        ...prev,
                        { unit: prev.length === 0 ? 'Dus' : 'Pak', factor: '', retail_price: '', barcode: '' }
                      ])
                    }
                    className="px-2.5 py-1 bg-[#faebd7] hover:bg-[#f2d8b7] text-[#5c3c26] border border-[#dfbf9c] rounded-xl text-[11px] font-extrabold shrink-0 cursor-pointer"
                  >
                    + Tambah Satuan
                  </button>
                </div>

                {editUnitConversions.length > 0 && (
                  <div className="space-y-1.5">
                    {editUnitConversions.map((conv, idx) => {
                      const fNum = Math.max(0, parseFloat(conv.factor) || 0);
                      const pNum = parseRupiahInput(conv.retail_price);
                      const perBase = fNum > 0 && pNum > 0 ? Math.round(pNum / fNum) : 0;
                      return (
                        <div key={idx} className="p-2 bg-[#fcf9f5] rounded-xl border border-[#e5d0be] space-y-1">
                          <div className="grid grid-cols-12 gap-1.5 items-end">
                            <div className="col-span-3">
                              <label className="text-[10px] font-bold text-[#634837] block">Satuan</label>
                              <input
                                type="text"
                                value={conv.unit}
                                onChange={(e) =>
                                  setEditUnitConversions((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, unit: e.target.value } : r))
                                  )
                                }
                                placeholder="Dus"
                                className="w-full px-2 py-1 bg-white text-[#3d2617] rounded-lg border border-[#ddc3aa] text-xs font-bold"
                              />
                            </div>
                            <div className="col-span-3">
                              <label className="text-[10px] font-bold text-[#634837] block">Isi ({editUnit || 'Pcs'})</label>
                              <input
                                type="number"
                                min="1"
                                step="any"
                                value={conv.factor}
                                onChange={(e) =>
                                  setEditUnitConversions((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, factor: e.target.value } : r))
                                  )
                                }
                                placeholder="40"
                                className="w-full px-2 py-1 bg-white text-[#3d2617] rounded-lg border border-[#ddc3aa] text-xs font-mono font-bold text-center"
                              />
                            </div>
                            <div className="col-span-3">
                              <label className="text-[10px] font-bold text-[#634837] block">Harga Jual (Rp)</label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={conv.retail_price}
                                onChange={(e) =>
                                  setEditUnitConversions((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, retail_price: formatRupiahInput(e.target.value) } : r))
                                  )
                                }
                                placeholder="115.000"
                                className="w-full px-2 py-1 bg-white text-[#166534] rounded-lg border border-[#ddc3aa] text-xs font-mono font-bold"
                              />
                            </div>
                            <div className="col-span-2">
                              <label className="text-[10px] font-bold text-[#634837] block">Barcode</label>
                              <input
                                type="text"
                                value={conv.barcode}
                                onChange={(e) =>
                                  setEditUnitConversions((prev) =>
                                    prev.map((r, i) => (i === idx ? { ...r, barcode: e.target.value } : r))
                                  )
                                }
                                placeholder="Ops."
                                className="w-full px-1.5 py-1 bg-white text-[#3d2617] rounded-lg border border-[#ddc3aa] text-[10px] font-mono"
                              />
                            </div>
                            <div className="col-span-1 flex justify-end">
                              <button
                                type="button"
                                onClick={() => setEditUnitConversions((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-600 border border-rose-200 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                          {conv.unit && fNum > 0 && (
                            <div className="text-[10px] text-[#5c3c26] flex justify-between">
                              <span>1 {conv.unit} = <b>{fNum} {editUnit || 'Pcs'}</b></span>
                              {perBase > 0 && <span className="font-mono text-[#166534] font-bold">≈ Rp {perBase.toLocaleString('id-ID')}/{editUnit || 'Pcs'}</span>}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Profit & Margin Live Preview */}
              {parseRupiahInput(editRetailPrice) > 0 && (
                <div className="flex items-center justify-between px-3.5 py-2 bg-[#fcf9f5] rounded-xl border border-[#eed7c4] text-xs">
                  <span className="text-[#8a6b53] font-medium">Estimasi Keuntungan Eceran:</span>
                  <div className="flex items-center space-x-2">
                    <span className="font-mono font-bold text-[#166534]">
                      Rp {(parseRupiahInput(editRetailPrice) - parseRupiahInput(editBuyPrice)).toLocaleString('id-ID')}
                    </span>
                    <span className="px-2 py-0.5 rounded-md bg-[#edf5ee] text-[#166534] font-mono font-bold text-[11px] border border-[#cce2cf]">
                      Margin +{(((parseRupiahInput(editRetailPrice) - parseRupiahInput(editBuyPrice)) / parseRupiahInput(editRetailPrice)) * 100).toFixed(1)}%
                    </span>
                  </div>
                </div>
              )}

              {/* Stock & Location */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="text-[#5c3c26] font-semibold mb-1 block">Sisa Stok Fisik</label>
                  <input
                    type="number"
                    min="0"
                    value={editStock}
                    onChange={(e) => setEditStock(parseInt(e.target.value) || 0)}
                    className="w-full px-3 py-2 bg-white text-[#3d2617] rounded-xl border border-[#ddc3aa] font-mono"
                  />
                </div>

                <div>
                  <label className="text-[#5c3c26] font-semibold mb-1 block">Lokasi Rak Gudang</label>
                  <input
                    type="text"
                    value={editRackLocation}
                    onChange={(e) => setEditRackLocation(e.target.value)}
                    className="w-full px-3 py-2 bg-white text-[#3d2617] rounded-xl border border-[#ddc3aa] font-mono"
                  />
                </div>
              </div>

              {saveSuccessMsg && (
                <div className="p-2.5 rounded-xl bg-[#edf5ee] border border-[#cce2cf] text-[#166534] text-xs font-semibold flex items-center justify-center space-x-1.5 animate-fadeIn">
                  <CheckCircle2 className="w-4 h-4 text-[#166534]" />
                  <span>{saveSuccessMsg}</span>
                </div>
              )}

              {/* Action Buttons */}
              <div className="pt-2 flex items-center justify-between space-x-2">
                <button
                  type="button"
                  onClick={() => {
                    if (editingProduct) {
                      if (deleteConfirmId === editingProduct.id) {
                        handleDeleteProduct(editingProduct);
                      } else {
                        setDeleteConfirmId(editingProduct.id);
                      }
                    }
                  }}
                  disabled={isDeleting === editingProduct?.id}
                  className="px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold rounded-xl border border-rose-200 flex items-center space-x-1.5 transition-colors shrink-0"
                  title="Hapus produk ini dari database"
                >
                  <Trash2 className="w-4 h-4" />
                  <span className="text-xs sm:text-sm">
                    {isDeleting === editingProduct?.id ? 'Menghapus...' : deleteConfirmId === editingProduct?.id ? 'Yakin Hapus?' : 'Hapus Produk'}
                  </span>
                </button>

                <div className="flex space-x-2 flex-1 justify-end">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingProduct(null);
                      setDeleteConfirmId(null);
                    }}
                    className="px-4 py-2.5 bg-[#f5ebe0] hover:bg-[#ebd7c5] text-[#5c3c26] font-bold rounded-xl border border-[#ddc3aa]"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={isSaving}
                    className="px-5 py-2.5 bg-[#96633b] hover:bg-[#83532e] text-white font-bold rounded-xl shadow-xs transition-all"
                  >
                    {isSaving ? 'Menyimpan...' : 'Simpan Perubahan'}
                  </button>
                </div>
              </div>

            </form>

          </div>
        </div>
      )}

      {/* CSV Import Modal */}
      {isImportModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-3 sm:p-4 bg-stone-950/40 backdrop-blur-xs animate-fadeIn">
          <div className="bg-[#fcf9f5] border border-[#e5d0be] w-full max-w-2xl rounded-3xl shadow-2xl overflow-hidden flex flex-col max-h-[90vh]">
            
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-[#85542f] bg-gradient-to-r from-[#96633b] to-[#a6744c] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-2xl bg-[#83532e] text-amber-200 border border-[#a6744c] shadow-xs">
                  <FileSpreadsheet className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Import Data Produk dari Excel / CSV</h3>
                  <p className="text-xs text-[#fcefe3]">Unggah berkas spreadsheet untuk menambahkan ratusan produk sekaligus</p>
                </div>
              </div>
              <button
                onClick={() => setIsImportModalOpen(false)}
                className="p-1.5 rounded-xl text-[#fcefe3] hover:text-white hover:bg-[#83532e] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-4 sm:p-6 overflow-y-auto space-y-4">
              
              {/* Step 1: Download Template */}
              <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                <div>
                  <h4 className="font-extrabold text-xs text-[#3d2617] flex items-center gap-1.5">
                    <span className="w-5 h-5 rounded-full bg-[#96633b] text-white text-[11px] font-bold flex items-center justify-center">1</span>
                    <span>Download Contoh Format Berkas (Template)</span>
                  </h4>
                  <p className="text-[11px] text-[#8a6b53] mt-0.5">
                    Gunakan template resmi agar nama kolom, format barcode, dan harga terbaca akurat.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadTemplate}
                  className="px-3.5 py-2 bg-[#f5ebe0] hover:bg-[#ebd7c5] text-[#5c3c26] border border-[#ddc3aa] rounded-xl text-xs font-bold flex items-center space-x-1.5 transition-all shrink-0"
                >
                  <Download className="w-3.5 h-3.5 text-[#96633b]" />
                  <span>Download .CSV</span>
                </button>
              </div>

              {/* Step 2: Upload File Area */}
              <div className="p-5 rounded-2xl bg-white border-2 border-dashed border-[#ddc3aa] text-center space-y-3">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-[#faebd7] text-[#96633b] flex items-center justify-center">
                  <FileUp className="w-6 h-6" />
                </div>
                <div>
                  <h4 className="font-extrabold text-xs text-[#3d2617]">Pilih Berkas CSV dari Komputer Anda</h4>
                  <p className="text-[11px] text-[#8a6b53] mt-0.5">Format didukung: File CSV (Pemisah Koma atau Titik Koma)</p>
                </div>
                <label className="inline-flex items-center space-x-2 px-5 py-2.5 bg-[#96633b] hover:bg-[#83532e] text-white rounded-xl text-xs font-bold cursor-pointer shadow-xs transition-all">
                  <Upload className="w-4 h-4" />
                  <span>Pilih Berkas CSV...</span>
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={handleCSVFileSelected}
                    className="hidden"
                  />
                </label>
              </div>

              {/* Error Message */}
              {importError && (
                <div className="p-3 bg-[#fef2f2] border border-[#fecaca] text-[#991b1b] rounded-2xl text-xs font-semibold flex items-center space-x-2 animate-fadeIn">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{importError}</span>
                </div>
              )}

              {/* Success Message */}
              {importSuccessMsg && (
                <div className="p-3 bg-[#edf5ee] border border-[#cce2cf] text-[#166534] rounded-2xl text-xs font-bold flex items-center space-x-2 animate-fadeIn">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{importSuccessMsg}</span>
                </div>
              )}

              {/* Preview Table */}
              {importPreview.length > 0 && (
                <div className="space-y-2 animate-fadeIn">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-bold text-[#3d2617]">
                      Ditemukan <span className="text-[#96633b] font-black">{importTotalCount.toLocaleString('id-ID')}</span> produk valid:
                    </span>
                    <span className="text-[11px] text-[#8a6b53]">Menampilkan cuplikan 5 baris pertama</span>
                  </div>

                  <div className="border border-[#e5d0be] rounded-2xl overflow-hidden bg-white max-h-48 overflow-y-auto text-[11px]">
                    <table className="w-full text-left border-collapse">
                      <thead className="bg-[#f5ebe0] text-[#5c3c26] font-bold sticky top-0 border-b border-[#e5d0be]">
                        <tr>
                          <th className="p-2">Barcode</th>
                          <th className="p-2">Nama Barang</th>
                          <th className="p-2">Kategori</th>
                          <th className="p-2 text-right">Modal</th>
                          <th className="p-2 text-right">Jual</th>
                          <th className="p-2 text-center">Stok</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#f2e5d8]">
                        {importPreview.slice(0, 5).map((p, idx) => (
                          <tr key={idx} className="hover:bg-[#fcf9f5]">
                            <td className="p-2 font-mono text-[#8a6b53]">{p.barcode || p.id}</td>
                            <td className="p-2 font-semibold text-[#3d2617]">{p.name}</td>
                            <td className="p-2 text-[#8a6b53]">{p.category}</td>
                            <td className="p-2 text-right text-[#8a6b53]">{formatRupiah(p.buy_price)}</td>
                            <td className="p-2 text-right font-bold text-[#166534]">{formatRupiah(p.retail_price)}</td>
                            <td className="p-2 text-center font-bold text-[#3d2617]">{p.stock}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-[#e5d0be] bg-[#f5ebe0] flex items-center justify-end space-x-2 shrink-0">
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                className="px-4 py-2 bg-white hover:bg-[#ebd7c5] text-[#5c3c26] rounded-xl text-xs font-bold border border-[#ddc3aa] transition-colors"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleExecuteImport}
                disabled={importPreview.length === 0 || isImporting}
                className="px-5 py-2 bg-[#96633b] hover:bg-[#83532e] disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center space-x-1.5 shadow-xs transition-all"
              >
                <Upload className="w-4 h-4" />
                <span>{isImporting ? 'Mengimpor Data...' : `Impor ${importTotalCount > 0 ? `${importTotalCount.toLocaleString('id-ID')} Produk` : 'Sekarang'}`}</span>
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Modal Sinkronisasi Katalog Cloud */}
      {isCloudSyncModalOpen && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-stone-950/40 backdrop-blur-xs animate-fadeIn">
          <div className="bg-[#fcf9f5] border border-[#e5d0be] w-full max-w-lg rounded-3xl shadow-2xl overflow-hidden flex flex-col select-text">
            
            {/* Header */}
            <div className="p-4 sm:p-5 border-b border-[#5e3519] bg-gradient-to-r from-[#6f4021] via-[#85532f] to-[#9b663b] text-white flex items-center justify-between">
              <div className="flex items-center space-x-3">
                <div className="p-2.5 rounded-2xl bg-[#543017] text-amber-200 border border-[#9b663b]/50 shadow-xs">
                  <Cloud className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-white text-base">Sinkronisasi Cloud Master Produk</h3>
                  <p className="text-xs text-[#fcefe3]">Penyelarasan katalog produk antar komputer dan laptop</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsCloudSyncModalOpen(false)}
                disabled={isSyncingCloud}
                className="p-1.5 rounded-xl text-[#fcefe3] hover:text-white hover:bg-[#543017] transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Content Body */}
            <div className="p-6 space-y-4 text-xs text-[#5c3c26]">
              <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 flex items-center justify-between">
                <div>
                  <span className="font-bold text-[#3d2617] block">Status Produk di Komputer Ini:</span>
                  <span className="text-[#8a6b53] text-[11px]">Jumlah SKU aktif di penyimpanan lokal</span>
                </div>
                <span className="text-lg font-black text-[#96633b]">
                  {products.length.toLocaleString('id-ID')} Produk
                </span>
              </div>

              {cloudSyncMsg && (
                <div className="p-3.5 rounded-2xl bg-white border border-[#ddc3aa] shadow-xs text-xs font-semibold text-[#3d2617] flex items-center space-x-2">
                  {isSyncingCloud ? <Loader2 className="w-4 h-4 text-[#96633b] animate-spin shrink-0" /> : null}
                  <span>{cloudSyncMsg}</span>
                </div>
              )}

              <div className="space-y-3 pt-1">
                {/* Opsi 1: Jadikan Sumber Utama Cloud */}
                <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] hover:border-[#96633b] transition-all space-y-2.5 shadow-2xs">
                  <div className="flex items-start space-x-3">
                    <div className="p-2 rounded-xl bg-emerald-50 text-emerald-700 shrink-0">
                      <CloudUpload className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-bold text-[#3d2617] text-sm">Jadikan Komputer Ini Sumber Utama</h4>
                      <p className="text-[11px] text-[#8a6b53] leading-relaxed mt-0.5">
                        Gunakan opsi ini pada komputer yang datanya sudah diedit/dihapus dengan benar (misal data 1.7rb produk). Produk aktif di sini akan dikirim ke Cloud, dan produk usang yang sudah dihapus akan dibersihkan dari Cloud sehingga komputer lain langsung sinkron.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handlePushGroundTruth}
                    disabled={isSyncingCloud}
                    className="w-full py-2.5 bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center space-x-2 shadow-xs transition-all"
                  >
                    <CloudUpload className="w-4 h-4" />
                    <span>Upload & Jadikan Sumber Utama ({products.length.toLocaleString('id-ID')} Produk)</span>
                  </button>
                </div>

                {/* Opsi 2: Tarik dari Cloud */}
                <div className="p-4 rounded-2xl bg-white border border-[#e5d0be] hover:border-[#96633b] transition-all space-y-2.5 shadow-2xs">
                  <div className="flex items-start space-x-3">
                    <div className="p-2 rounded-xl bg-sky-50 text-sky-700 shrink-0">
                      <CloudDownload className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="font-bold text-[#3d2617] text-sm">Tarik Katalog Terbaru dari Cloud (Pull)</h4>
                      <p className="text-[11px] text-[#8a6b53] leading-relaxed mt-0.5">
                        Gunakan opsi ini di laptop atau komputer lain untuk memperbarui katalog agar persis sama dengan Cloud. Produk lama yang sudah dihapus oleh admin lain akan otomatis dibuang dari komputer ini.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handlePullCloudCatalog}
                    disabled={isSyncingCloud}
                    className="w-full py-2.5 bg-[#96633b] hover:bg-[#83532e] disabled:opacity-50 text-white rounded-xl text-xs font-bold flex items-center justify-center space-x-2 shadow-xs transition-all"
                  >
                    <CloudDownload className="w-4 h-4" />
                    <span>Tarik Data Terbaru dari Cloud Sekarang</span>
                  </button>
                </div>
              </div>

            </div>

            {/* Modal Footer */}
            <div className="p-4 border-t border-[#e5d0be] bg-[#f5ebe0] flex items-center justify-end">
              <button
                type="button"
                onClick={() => setIsCloudSyncModalOpen(false)}
                disabled={isSyncingCloud}
                className="px-5 py-2 bg-white hover:bg-[#ebd7c5] text-[#5c3c26] rounded-xl text-xs font-bold border border-[#ddc3aa] transition-colors"
              >
                Tutup
              </button>
            </div>

          </div>
        </div>
      )}

      {/* Modal Konfirmasi Hapus Masal */}
      {showBatchDeleteConfirm && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-[70] p-4 animate-fadeIn">
          <div className="bg-white rounded-3xl max-w-md w-full border border-[#e5d0be] shadow-2xl p-6 text-center space-y-4">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-red-100 text-red-600 flex items-center justify-center">
              <Trash2 className="w-7 h-7" />
            </div>
            <div>
              <h3 className="text-lg font-extrabold text-[#3d2617]">Konfirmasi Hapus Masal</h3>
              <p className="text-xs text-[#8a6b53] mt-2 leading-relaxed">
                Anda akan menghapus <b className="text-red-600">{selectedIds.size.toLocaleString('id-ID')} produk</b> terpilih dari katalog toko.
              </p>
              <p className="text-[11px] text-[#8a6b53] mt-2 bg-amber-50 p-2.5 rounded-xl border border-amber-200 text-left">
                ⚠️ Produk akan otomatis dihapus permanen dari Cloud Supabase dan seluruh komputer terminal kasir lainnya.
              </p>
            </div>
            <div className="flex items-center justify-center space-x-3 pt-2">
              <button
                type="button"
                onClick={() => setShowBatchDeleteConfirm(false)}
                disabled={isBatchDeleting}
                className="px-5 py-2.5 bg-[#f5ebe0] hover:bg-[#ebd7c5] text-[#5c3c26] font-bold rounded-xl text-xs transition-all cursor-pointer"
              >
                Batal
              </button>
              <button
                type="button"
                onClick={handleBatchDelete}
                disabled={isBatchDeleting}
                className="px-5 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-bold rounded-xl text-xs flex items-center space-x-2 shadow-md transition-all cursor-pointer"
              >
                {isBatchDeleting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Menghapus...</span>
                  </>
                ) : (
                  <>
                    <Trash2 className="w-4 h-4" />
                    <span>Ya, Hapus {selectedIds.size.toLocaleString('id-ID')} Produk</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
});
