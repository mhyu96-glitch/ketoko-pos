import { getSupabaseClient } from '../api/supabaseClient';

export interface RegisteredStoreInfo {
  id: string;
  name: string;
  branch: string;
  branchId: string;
  address?: string;
  receiptHeader?: string;
  receiptFooter?: string;
  ownerName: string;
  phone: string;
  subdomain?: string;
  onlineDomain: string;
  localServer: string;
  licensePlan: string;
  adminUser: string;
  cashierUser: string;
  productsCount: string;
  status: 'STANDALONE' | 'ONLINE' | 'OFFLINE';
  isClean: boolean;
  clusterId?: string;
  clusterName?: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
}

export const DEFAULT_REGISTERED_STORES: RegisteredStoreInfo[] = [
  {
    id: 'store-01',
    name: 'CV. Tumbuh Makmur Air Conindo',
    branch: 'Cabang Samarinda (BR-01)',
    branchId: 'BR-01',
    ownerName: 'suciawati Ramadhani',
    phone: '08123456789',
    subdomain: 'tumbuhmakmur',
    onlineDomain: 'https://tumbuhmakmur.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO LIFETIME (Aktif)',
    adminUser: 'suciawati (Owner)',
    cashierUser: 'noor (Kasir Toko)',
    productsCount: '1.503 Produk Sparepart AC',
    status: 'ONLINE',
    isClean: false,
    clusterId: 'cluster-tumbuhmakmur',
    clusterName: 'Cluster CV. Tumbuh Makmur'
  },
  {
    id: 'store-borneoetam',
    name: 'borneo etam',
    branch: 'borneo etam (BR-02)',
    branchId: 'BR-02',
    ownerName: 'muhammad wahyu',
    phone: '08123456789',
    subdomain: 'borneoetam',
    onlineDomain: 'https://borneoetam.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO LIFETIME (Aktif)',
    adminUser: 'muhammad wahyu (Owner)',
    cashierUser: 'kasir (Kasir borneo etam)',
    productsCount: '0 Produk (Toko Bersih Baru)',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-borneoetam',
    clusterName: 'Cluster Borneo Etam'
  },
  {
    id: 'store-koperasimsl',
    name: 'KOPERASI KARYAWAN PT. MUARATOYU SUBUR LESTARI',
    branch: 'Bente Tualan, Kec. Long Kali, Kab. Paser (Toko Utama)',
    branchId: 'MSL-01',
    ownerName: 'SATRIA HARDIANSYAH',
    phone: '-',
    subdomain: 'koperasimsl',
    onlineDomain: 'https://koperasiMSL.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO KOPERASI (1.601 Karyawan)',
    adminUser: 'SATRIA HARDIANSYAH (Admin)',
    cashierUser: 'SINTA NELA (Kasir Utama)',
    productsCount: '308 Produk Koperasi',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-koperasi-msl',
    clusterName: 'Cluster Koperasi PT. MSL'
  },
  {
    id: 'store-koperasimsl-cabang',
    name: 'KOPERASI KARYAWAN PT. MUARATOYU SUBUR LESTARI - MILL',
    branch: 'Bente Tualan, Kec. Long Kali, Kab. Paser (Cabang Mill)',
    branchId: 'MSL-02',
    address: 'Bente Tualan, Kec. Long Kali, Kab. Paser',
    ownerName: 'SATRIA HARDIANSYAH',
    phone: '-',
    subdomain: 'koperasimsl-cabang',
    onlineDomain: 'https://koperasimsl-cabang.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO KOPERASI (Cabang Mill)',
    adminUser: 'SATRIA HARDIANSYAH (Admin)',
    cashierUser: 'NORBAYAH (Kasir Mill)',
    productsCount: '308 Produk Koperasi',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-koperasi-msl',
    clusterName: 'Cluster Koperasi PT. MSL'
  },
  {
    id: 'store-evsagrosir',
    name: 'TOKO EVSA GROSIR',
    branch: 'Jln. Sri Bangun Rt.19 Kec. Kota Bangun',
    branchId: 'EVSA-01',
    address: 'Jln. Sri Bangun Rt.19 Kec. Kota Bangun',
    receiptHeader: 'TOKO EVSA GROSIR\nJln. Sri Bangun Rt.19 Kec. Kota Bangun',
    receiptFooter: 'Terima kasih telah berbelanja di Toko Evsa Grosir!',
    ownerName: 'Admin Evsa Grosir',
    phone: '-',
    subdomain: 'evsagrosir',
    onlineDomain: 'https://evsagrosir.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO LIFETIME (Aktif)',
    adminUser: 'admin (Owner Toko Evsa Grosir)',
    cashierUser: 'kasir (Kasir Toko Evsa Grosir)',
    productsCount: '4.928 Produk (Data Evsa Baru)',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-evsa',
    clusterName: 'Cluster EVSA'
  },
  {
    id: 'store-evsamarket',
    name: 'TOKO EVSA MARKET',
    branch: 'Jln. K.H. Dewantara No.60 Rt.11, Kota Bangun',
    branchId: 'EVSA-02',
    address: 'Jln. K.H. Dewantara No.60 Rt.11, Kota Bangun Ulu, Kec. Kota Bangun',
    receiptHeader: 'TOKO EVSA MARKET\nJln. K.H. Dewantara No.60 Rt.11, Kota Bangun\nHP 0821 5757 3131',
    receiptFooter: 'Terima kasih telah berbelanja di Toko Evsa Market!',
    ownerName: 'Admin EVSA Market',
    phone: '0821 5757 3131',
    subdomain: 'evsamarket',
    onlineDomain: 'https://evsamarket.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO LIFETIME (Aktif)',
    adminUser: 'admin (Owner EVSA Market)',
    cashierUser: 'Tari / Vika / Ridho / Feni',
    productsCount: '5.548 Produk (DB Market)',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-evsa',
    clusterName: 'Cluster EVSA'
  },
  {
    id: 'store-raffasya',
    name: 'TOKO RAFFASYA',
    branch: 'Toko Raffasya (RFS-01)',
    branchId: 'RFS-01',
    address: '-',
    receiptHeader: 'TOKO RAFFASYA',
    receiptFooter: 'Terima kasih telah berbelanja di Toko Raffasya!',
    ownerName: 'Admin Toko Raffasya',
    phone: '-',
    subdomain: 'raffasya',
    onlineDomain: 'https://raffasya.ketokopos.online',
    localServer: 'http://localhost:5858',
    licensePlan: 'PRO LIFETIME (Aktif)',
    adminUser: 'admin (Owner Toko Raffasya)',
    cashierUser: 'kasir (Kasir Toko Raffasya)',
    productsCount: '24.746 Produk (Migrasi iPos 5)',
    status: 'ONLINE',
    isClean: true,
    clusterId: 'cluster-raffasya',
    clusterName: 'Cluster Toko Raffasya'
  }
];

function mergeWithDefaultStores(list: RegisteredStoreInfo[]): RegisteredStoreInfo[] {
  const byId = new Map<string, RegisteredStoreInfo>();
  for (const item of list) {
    if (item && item.id) byId.set(item.id, item);
  }
  // Pastikan definisi resmi toko utama, koperasi MSL, Toko Evsa (Grosir + Market), & Toko Raffasya selalu up-to-date
  for (const def of DEFAULT_REGISTERED_STORES) {
    const existing = byId.get(def.id);
    if (
      !existing ||
      def.id.startsWith('store-koperasimsl') ||
      def.id === 'store-evsagrosir' ||
      def.id === 'store-evsamarket' ||
      def.id === 'store-raffasya'
    ) {
      byId.set(def.id, { ...(existing || {}), ...def });
    } else if (!existing.clusterId || (def.id !== 'store-01' && existing.clusterId === 'cluster-default')) {
      byId.set(def.id, { ...existing, clusterId: def.clusterId, clusterName: def.clusterName });
    }
  }
  return Array.from(byId.values());
}

/**
 * Get current list of registered stores from localStorage with fallback
 */
export function getStoredStores(): RegisteredStoreInfo[] {
  if (typeof window === 'undefined') return DEFAULT_REGISTERED_STORES;
  try {
    const saved = localStorage.getItem('ketoko_registered_stores');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return mergeWithDefaultStores(parsed);
      }
    }
  } catch {}
  return DEFAULT_REGISTERED_STORES;
}

/**
 * Save stores to localStorage and push to Supabase Cloud app_configurations
 */
export async function saveStoresList(stores: RegisteredStoreInfo[]): Promise<void> {
  if (typeof window !== 'undefined') {
    localStorage.setItem('ketoko_registered_stores', JSON.stringify(stores));
    window.dispatchEvent(new CustomEvent('ketoko_registered_stores_changed', { detail: stores }));
  }

  // Push to Supabase Cloud app_configurations for multi-subdomain cross-origin access
  try {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.from('app_configurations').upsert({
        key_name: 'registered_stores',
        metadata: { stores }
      }, { onConflict: 'key_name' });
    }
  } catch (err) {
    console.warn('[StoreRegistry] Gagal sinkronkan daftar toko ke cloud:', err);
  }
}

/**
 * Synchronously detect store from hostname or localStorage
 */
export function resolveStoreFromCurrentHost(): RegisteredStoreInfo {
  if (typeof window === 'undefined') return DEFAULT_REGISTERED_STORES[0];

  const hostname = window.location.hostname.toLowerCase();
  const allStores = getStoredStores();

  // 0. Explicit URL query parameter (?store=evsagrosir | evsamarket | raffasya | koperasimsl | koperasimsl-cabang | tumbuhmakmur)
  // WAJIB dicek paling awal agar link LAN (:5858/?store=evsagrosir) & Home Lab (:9443/?store=evsagrosir) selalu mengarah ke toko yang benar!
  try {
    const params = new URLSearchParams(window.location.search);
    const storeParam = (params.get('store') || '').trim().toLowerCase();
    if (storeParam) {
      const aliasMap: Record<string, string> = {
        tumbuhmakmur: 'store-01',
        'store-01': 'store-01',
        koperasimsl: 'store-koperasimsl',
        koperasi: 'store-koperasimsl',
        'store-koperasimsl': 'store-koperasimsl',
        'koperasimsl-cabang': 'store-koperasimsl-cabang',
        'koperasi-mill': 'store-koperasimsl-cabang',
        'store-koperasimsl-cabang': 'store-koperasimsl-cabang',
        evsagrosir: 'store-evsagrosir',
        evsa: 'store-evsagrosir',
        tokoevsagrosir: 'store-evsagrosir',
        'store-evsagrosir': 'store-evsagrosir',
        evsamarket: 'store-evsamarket',
        'evsa-market': 'store-evsamarket',
        'store-evsamarket': 'store-evsamarket',
        raffasya: 'store-raffasya',
        tokoraffasya: 'store-raffasya',
        'store-raffasya': 'store-raffasya',
        borneoetam: 'store-borneoetam',
        'store-borneoetam': 'store-borneoetam'
      };
      const targetStoreId = aliasMap[storeParam] || storeParam;
      const matched = allStores.find(
        (s) => s.id.toLowerCase() === targetStoreId || s.subdomain?.toLowerCase() === storeParam
      );
      if (matched) {
        if (localStorage.getItem('ketoko_active_store_id') !== matched.id) {
          localStorage.setItem('ketoko_active_store_id', matched.id);
          localStorage.setItem('ketoko_is_clean_store', matched.isClean ? 'true' : 'false');
        }
        return matched;
      }
    }
  } catch {}

  // 1. Direct Subdomain Matching on ketokopos.online (e.g. borneoetam.ketokopos.online)
  if (hostname.endsWith('.ketokopos.online')) {
    const parts = hostname.split('.');
    if (parts.length >= 3) {
      const sub = parts[0];
      if (sub && sub !== 'www' && sub !== 'tumbuhmakmur') {
        const matched = allStores.find(s => 
          s.subdomain?.toLowerCase() === sub || 
          s.id.toLowerCase() === `store-${sub}` ||
          s.onlineDomain?.toLowerCase().includes(`//${sub}.`)
        );
        if (matched) return matched;

        if (sub === 'borneoetam') {
          return DEFAULT_REGISTERED_STORES[1];
        }
        if (sub === 'koperasimsl') {
          return DEFAULT_REGISTERED_STORES[2];
        }
        if (sub === 'koperasimsl-cabang') {
          return DEFAULT_REGISTERED_STORES[3];
        }
        if (sub === 'evsagrosir' || sub === 'tokoevsagrosir' || sub === 'evsa') {
          return DEFAULT_REGISTERED_STORES[4];
        }
        if (sub === 'evsamarket' || sub === 'evsa-market') {
          return DEFAULT_REGISTERED_STORES[5];
        }
        if (sub === 'raffasya' || sub === 'tokoraffasya') {
          return DEFAULT_REGISTERED_STORES[6];
        }

        // Dynamic sub-tenant fallback
        const cleanName = sub.replace(/[-_]/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
        return {
          id: `store-${sub}`,
          name: cleanName,
          branch: `${cleanName} (BR-02)`,
          branchId: 'BR-02',
          ownerName: 'Admin ' + cleanName,
          phone: '',
          subdomain: sub,
          onlineDomain: `https://${sub}.ketokopos.online`,
          localServer: 'http://localhost:5858',
          licensePlan: 'PRO LIFETIME (Aktif)',
          adminUser: 'admin (Owner)',
          cashierUser: `kasir (Kasir ${cleanName})`,
          productsCount: '0 Produk (Toko Bersih Baru)',
          status: 'ONLINE',
          isClean: true,
          clusterId: 'cluster-default',
          clusterName: 'Cluster 1 (Default Cloud)'
        };
      }
      if (sub === 'tumbuhmakmur') {
        return DEFAULT_REGISTERED_STORES[0];
      }
    }
  }

  // 2. Localhost or non-subdomain: check localStorage active_store_id
  try {
    const savedId = localStorage.getItem('ketoko_active_store_id');
    if (savedId) {
      const matched = allStores.find(s => s.id === savedId);
      if (matched) return matched;
    }
  } catch {}

  return DEFAULT_REGISTERED_STORES[0];
}

/**
 * Fetch latest registered stores from Supabase Cloud
 */
export async function fetchStoresFromCloud(): Promise<RegisteredStoreInfo[]> {
  try {
    const supabase = getSupabaseClient();
    if (!supabase) return getStoredStores();

    const { data, error } = await supabase
      .from('app_configurations')
      .select('metadata')
      .eq('key_name', 'registered_stores')
      .single();

    if (error || !data?.metadata?.stores) {
      return getStoredStores();
    }

    const cloudStores: RegisteredStoreInfo[] = data.metadata.stores;
    if (Array.isArray(cloudStores) && cloudStores.length > 0) {
      const merged = mergeWithDefaultStores(cloudStores);
      if (typeof window !== 'undefined') {
        localStorage.setItem('ketoko_registered_stores', JSON.stringify(merged));
      }
      return merged;
    }
  } catch (err) {
    console.warn('[StoreRegistry] Gagal fetch stores dari cloud:', err);
  }
  return getStoredStores();
}
