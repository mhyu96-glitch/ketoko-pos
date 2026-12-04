import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export interface SupabaseConfig {
  url: string;
  anonKey: string;
  isConfigured: boolean;
}

export interface SupabaseCluster {
  id: string;
  name: string;
  url: string;
  anonKey: string;
  isDefault?: boolean;
  maxStores?: number;
  notes?: string;
  createdAt?: string;
}

export const DEFAULT_SUPABASE_URL = 'https://quhjgsoqjcumckoshjtv.supabase.co';
export const DEFAULT_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InF1aGpnc29xamN1bWNrb3NoanR2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTAyMDE0MTQsImV4cCI6MjEwNTc3NzQxNH0.fh79f6QFSdBA3QD8f7vFZ7P1z29ilPeFq_htxy_OKgM';

// Cluster bawaan Toko Tumbuh Makmur AC - project Supabase baru ("ketokopos backup").
// Dipakai otomatis untuk store-01 supaya mesin admin/kasir tidak perlu mendaftarkan
// cluster manual di Superadmin. Koperasi dan toko lain tetap memakai cluster default.
// (Kunci anon memang tertulis di kode, sama seperti kunci project lama di atas.)
export const TUMBUHMAKMUR_SUPABASE_URL = 'https://ohkcuvgdpaectknfuoew.supabase.co';
export const TUMBUHMAKMUR_SUPABASE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9oa2N1dmdkcGFlY3RrbmZ1b2V3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNzczODYsImV4cCI6MjExMTY1MzM4Nn0.S_Qe9SHrh9Eb5Ba_Fh_W525IW2X33LQUc80UpohZ5jM';

// Cluster home lab Toko Tumbuh Makmur AC - Postgres + PostgREST di server rumah
// (http://100.76.165.88:3006, hanya bisa dijangkau lewat Tailscale). Dipakai
// otomatis untuk store-01 sebagai database utama; project Supabase baru di
// atas tetap jadi cadangan (aktifkan dengan localStorage
// 'ketoko_use_cloud_backup' = '1'). (Kunci anon JWT memang tertulis di kode,
// sama seperti kunci cloud di atas.)
export const TUMBUHMAKMUR_HOMELAB_URL = 'http://100.76.165.88:3006';
export const KOPERASI_HOMELAB_URL = 'http://100.76.165.88:3007';
export const TUMBUHMAKMUR_HOMELAB_KEY = 'eyJhbGciOiAiSFMyNTYiLCAidHlwIjogIkpXVCJ9.eyJyb2xlIjogImFub24iLCAiaWF0IjogMTc5NjE4MTQ1MiwgImV4cCI6IDIxMTE1NDE0NTJ9.6jjdYjPjMHDdPDRjy0p4VY4AAMl27c4H79znV0NlKrQ';

/**
 * Subdomain publik (*.ketokopos.online) yang diteruskan langsung ke server Home Lab
 * via Cloudflare Tunnel (same-origin /rest/v1/ -> ketoko-gateway:3006).
 * Catatan: koperasimsl*.ketokopos.online sengaja TIDAK dimasukkan dulu agar operasional
 * Koperasi Cloud tetap berjalan seperti biasa sampai waktu migrasi.
 */
const HOME_LAB_PUBLIC_SUBDOMAINS = new Set([
  'tumbuhmakmur.ketokopos.online',
  'evsagrosir.ketokopos.online',
  'evsamarket.ketokopos.online',
  'raffasya.ketokopos.online'
]);

export function isHomeLabPublicHost(hostname?: string | null): boolean {
  if (!hostname) return false;
  return HOME_LAB_PUBLIC_SUBDOMAINS.has(hostname.toLowerCase());
}

/**
 * Menandai apakah URL endpoint adalah server Home Lab / lokal (Postgres + PostgREST,
 * 0 biaya egress, tanpa Supabase Realtime WebSocket).
 */
export function isHomeLabEndpoint(url?: string | null): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return (
      host === '100.76.165.88' ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      host.startsWith('172.') ||
      host === 'home-lab-server.tailcb5321.ts.net' ||
      host.endsWith('.tailcb5321.ts.net') ||
      isHomeLabPublicHost(host)
    );
  } catch {
    return false;
  }
}

const clientCache = new Map<string, SupabaseClient>();

/**
 * Mengambil definisi cluster default
 */
export function getDefaultCluster(): SupabaseCluster {
  const isBrowser = typeof window !== 'undefined' && typeof localStorage !== 'undefined';
  const localUrl = isBrowser ? (localStorage.getItem('ketoko_supabase_url')?.trim() || '') : '';
  const localKey = isBrowser ? (localStorage.getItem('ketoko_supabase_anon_key')?.trim() || '') : '';
  const envUrl = ((import.meta as any).env?.VITE_SUPABASE_URL || '').trim();
  const envKey = ((import.meta as any).env?.VITE_SUPABASE_ANON_KEY || '').trim();

  return {
    id: 'cluster-default',
    name: 'Cluster 1 (Default Cloud)',
    url: localUrl || envUrl || DEFAULT_SUPABASE_URL,
    anonKey: localKey || envKey || DEFAULT_SUPABASE_KEY,
    isDefault: true,
    maxStores: 20,
    notes: 'Cluster Supabase Gratis Utama (Kapasitas: 1-20 Toko, 500MB DB)'
  };
}

/**
 * Mengambil definisi cluster bawaan Tumbuh Makmur AC (project Supabase baru).
 * Cluster ini sudah terdaftar di kode, bukan di localStorage, supaya toko
 * langsung nyambung ke project baru begitu aplikasi di-update.
 */
export function getTumbuhMakmurCluster(): SupabaseCluster {
  return {
    id: 'cluster-tumbuhmakmur',
    name: 'Cluster Tumbuh Makmur AC (Project Baru)',
    url: TUMBUHMAKMUR_SUPABASE_URL,
    anonKey: TUMBUHMAKMUR_SUPABASE_KEY,
    isDefault: false,
    maxStores: 5,
    notes: 'Project Supabase baru khusus Tumbuh Makmur AC (pengganti project lama yang terkunci kuota 402)'
  };
}

/**
 * Mengambil definisi cluster home lab Tumbuh Makmur AC (Postgres + PostgREST
 * di server rumah). Dipakai otomatis untuk store-01 sebagai database utama.
 */
export function getTumbuhMakmurHomeLabCluster(): SupabaseCluster {
  // Kalau aplikasi disajikan lewat HTTPS dari nama Tailscale (port 9443),
  // API memakai origin yang sama supaya tidak ada mixed content dan PWA
  // bisa diinstal. Kalau disajikan lewat HTTP (IP :8080), tetap pakai
  // API HTTP yang sudah terbukti jalan — jadi alamat HTTP tidak bergantung
  // pada DNS nama Tailscale dan tidak ikut rusak kalau HTTPS bermasalah.
  let url = TUMBUHMAKMUR_HOMELAB_URL;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (
      window.location.protocol === 'https:' &&
      (host === 'home-lab-server.tailcb5321.ts.net' || host.endsWith('.tailcb5321.ts.net') || isHomeLabPublicHost(host))
    ) {
      url = `${window.location.protocol}//${window.location.host}`;
    }
  }
  return {
    id: 'cluster-tumbuhmakmur-homelab',
    name: 'Home Lab Tumbuh Makmur AC (Utama)',
    url,
    anonKey: TUMBUHMAKMUR_HOMELAB_KEY,
    isDefault: false,
    maxStores: 5,
    notes: 'Database utama di server rumah (Postgres + PostgREST via Tailscale); cloud Supabase jadi cadangan'
  };
}

/**
 * Cluster Home Lab KHUSUS Koperasi PT. MSL (database Postgres fisik terpisah di port :3007 / prefix /koperasi).
 * Menjamin 1.601 karyawan, kuota saldo, dan PIN Koperasi tidak pernah tercampur ke Tumbuh Makmur maupun Evsa Grosir.
 */
export function getKoperasiHomeLabCluster(): SupabaseCluster {
  let url = KOPERASI_HOMELAB_URL;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (
      window.location.protocol === 'https:' &&
      (host === 'home-lab-server.tailcb5321.ts.net' || host.endsWith('.tailcb5321.ts.net'))
    ) {
      url = `${window.location.protocol}//${window.location.host}/koperasi`;
    }
  }
  return {
    id: 'cluster-koperasi-homelab',
    name: 'Home Lab Koperasi PT. MSL (DB Terpisah)',
    url,
    anonKey: TUMBUHMAKMUR_HOMELAB_KEY,
    isDefault: false,
    maxStores: 5,
    notes: 'Database Postgres fisik khusus Koperasi PT. MSL (ketoko-postgres-koperasi :3007)'
  };
}

/**
 * Cluster Home Lab Toko Evsa Grosir (terisolasi ketat lewat store_id = store-evsagrosir).
 */
export function getEvsaHomeLabCluster(): SupabaseCluster {
  let url = TUMBUHMAKMUR_HOMELAB_URL;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (
      window.location.protocol === 'https:' &&
      (host === 'home-lab-server.tailcb5321.ts.net' || host.endsWith('.tailcb5321.ts.net') || isHomeLabPublicHost(host))
    ) {
      url = `${window.location.protocol}//${window.location.host}`;
    }
  }
  return {
    id: 'cluster-evsagrosir-homelab',
    name: 'Home Lab Toko Evsa Grosir (Utama)',
    url,
    anonKey: TUMBUHMAKMUR_HOMELAB_KEY,
    isDefault: false,
    maxStores: 5,
    notes: 'Database Home Lab khusus Toko Evsa Grosir (store_id = store-evsagrosir)'
  };
}

/**
 * Cluster Home Lab Toko Raffasya (terisolasi ketat lewat store_id = store-raffasya).
 */
export function getRaffasyaHomeLabCluster(): SupabaseCluster {
  let url = TUMBUHMAKMUR_HOMELAB_URL;
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    if (
      window.location.protocol === 'https:' &&
      (host === 'home-lab-server.tailcb5321.ts.net' || host.endsWith('.tailcb5321.ts.net') || isHomeLabPublicHost(host))
    ) {
      url = `${window.location.protocol}//${window.location.host}`;
    }
  }
  return {
    id: 'cluster-raffasya-homelab',
    name: 'Home Lab Toko Raffasya (Utama)',
    url,
    anonKey: TUMBUHMAKMUR_HOMELAB_KEY,
    isDefault: false,
    maxStores: 5,
    notes: 'Database Home Lab khusus Toko Raffasya (store_id = store-raffasya)'
  };
}

/**
 * Mengambil daftar seluruh cluster Supabase yang terdaftar
 */
export function getSupabaseClusters(): SupabaseCluster[] {
  const builtin = [
    getDefaultCluster(),
    getTumbuhMakmurCluster(),
    getTumbuhMakmurHomeLabCluster(),
    getKoperasiHomeLabCluster(),
    getEvsaHomeLabCluster(),
    getRaffasyaHomeLabCluster()
  ];
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    return builtin;
  }
  try {
    const raw = localStorage.getItem('ketoko_supabase_clusters');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed;
      }
    }
  } catch {}
  localStorage.setItem('ketoko_supabase_clusters', JSON.stringify(builtin));
  return builtin;
}

/**
 * Menyimpan atau memperbarui cluster Supabase
 */
export function saveSupabaseCluster(cluster: SupabaseCluster): void {
  if (typeof localStorage === 'undefined') return;
  const clusters = getSupabaseClusters();
  const index = clusters.findIndex(c => c.id === cluster.id);
  if (index >= 0) {
    clusters[index] = cluster;
  } else {
    clusters.push(cluster);
  }
  localStorage.setItem('ketoko_supabase_clusters', JSON.stringify(clusters));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ketoko_supabase_clusters_changed', { detail: { clusters } }));
  }
}

/**
 * Menghapus cluster Supabase (cluster default tidak dapat dihapus)
 */
export function deleteSupabaseCluster(clusterId: string): boolean {
  if (clusterId === 'cluster-default' || typeof localStorage === 'undefined') return false;
  const clusters = getSupabaseClusters().filter(c => c.id !== clusterId);
  localStorage.setItem('ketoko_supabase_clusters', JSON.stringify(clusters));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ketoko_supabase_clusters_changed', { detail: { clusters } }));
  }
  return true;
}

/**
 * Mendapatkan kredensial Supabase dari store aktif, localStorage, atau default cluster
 */
export function getSupabaseConfig(storeId?: string): SupabaseConfig & { clusterId?: string; clusterName?: string } {
  const isBrowser = typeof window !== 'undefined' && typeof localStorage !== 'undefined';
  
  if (isBrowser) {
    // 0. Prioritas #1 saat dibuka langsung dari server Home Lab
    // (https://home-lab-server.tailcb5321.ts.net:9443 atau IP 100.76.165.88):
    // arahkan masing-masing toko ke database Home Lab yang tepat agar cache
    // localStorage lama tidak pernah memecah transaksi/stok ke Supabase:
    // - Koperasi PT. MSL (Utama & Mill) -> DB Postgres fisik terpisah (:3007 / /koperasi)
    // - Toko Evsa Grosir               -> Home Lab (:3006 / :9443, store_id = store-evsagrosir)
    // - CV. Tumbuh Makmur AC           -> Home Lab (:3006 / :9443, store_id = store-01)
    let queryStoreParam = '';
    try {
      queryStoreParam = (new URLSearchParams(window.location.search).get('store') || '').trim().toLowerCase();
    } catch {}
    const targetId = storeId || localStorage.getItem('ketoko_active_store_id');
    const host = window.location.hostname.toLowerCase();
    const isLocalHost =
      host === '100.76.165.88' ||
      host.startsWith('100.') ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host.startsWith('192.168.') ||
      host.startsWith('10.') ||
      host.startsWith('172.') ||
      host === 'home-lab-server.tailcb5321.ts.net' ||
      host.endsWith('.tailcb5321.ts.net');
    const isHomeLabSubdomain = isHomeLabPublicHost(host);
    const useCloudBackup = localStorage.getItem('ketoko_use_cloud_backup') === '1';

    const isKoperasiTarget =
      queryStoreParam.startsWith('koperasi') ||
      queryStoreParam.startsWith('store-koperasimsl') ||
      (!queryStoreParam && Boolean(targetId && targetId.startsWith('store-koperasimsl')));
    const isEvsaTarget =
      host === 'evsagrosir.ketokopos.online' ||
      host === 'evsamarket.ketokopos.online' ||
      queryStoreParam === 'evsa' ||
      queryStoreParam === 'evsagrosir' ||
      queryStoreParam === 'store-evsagrosir' ||
      queryStoreParam === 'evsamarket' ||
      queryStoreParam === 'evsa-market' ||
      queryStoreParam === 'store-evsamarket' ||
      (!queryStoreParam && (targetId === 'store-evsagrosir' || targetId === 'store-evsamarket'));
    const isRaffasyaTarget =
      host === 'raffasya.ketokopos.online' ||
      queryStoreParam === 'raffasya' ||
      queryStoreParam === 'tokoraffasya' ||
      queryStoreParam === 'store-raffasya' ||
      (!queryStoreParam && targetId === 'store-raffasya');
    const isTumbuhMakmur =
      !isKoperasiTarget &&
      !isEvsaTarget &&
      !isRaffasyaTarget &&
      (queryStoreParam === 'tumbuhmakmur' ||
        queryStoreParam === 'store-01' ||
        !targetId ||
        targetId === 'store-01' ||
        host === 'tumbuhmakmur.ketokopos.online' ||
        host.endsWith('.tumbuhmakmur.ketokopos.online'));

    if ((isLocalHost || isHomeLabSubdomain) && !useCloudBackup) {
      if (isKoperasiTarget) {
        const kopHl = getKoperasiHomeLabCluster();
        return {
          url: kopHl.url,
          anonKey: kopHl.anonKey,
          clusterId: kopHl.id,
          clusterName: kopHl.name,
          isConfigured: true
        };
      }
      if (isEvsaTarget) {
        const evsaHl = getEvsaHomeLabCluster();
        return {
          url: evsaHl.url,
          anonKey: evsaHl.anonKey,
          clusterId: evsaHl.id,
          clusterName: evsaHl.name,
          isConfigured: true
        };
      }
      if (isRaffasyaTarget) {
        const rafHl = getRaffasyaHomeLabCluster();
        return {
          url: rafHl.url,
          anonKey: rafHl.anonKey,
          clusterId: rafHl.id,
          clusterName: rafHl.name,
          isConfigured: true
        };
      }
      if (isTumbuhMakmur) {
        const hl = getTumbuhMakmurHomeLabCluster();
        return {
          url: hl.url,
          anonKey: hl.anonKey,
          clusterId: hl.id,
          clusterName: hl.name,
          isConfigured: true
        };
      }
    }

    // 1. Cek apakah ada profil toko aktif dengan kredensial custom
    const profileRaw = localStorage.getItem('ketoko_store_profile');
    if (profileRaw) {
      try {
        const profile = JSON.parse(profileRaw);
        if (profile.supabase_url && profile.supabase_anon_key) {
          return {
            url: profile.supabase_url.trim(),
            anonKey: profile.supabase_anon_key.trim(),
            clusterId: profile.cluster_id || 'cluster-custom',
            clusterName: profile.cluster_name || 'Cluster Klien',
            isConfigured: true
          };
        }
      } catch {}
    }

    // 2. Cek apakah toko terdaftar memiliki spesifikasi cluster tersendiri
    const storesRaw = localStorage.getItem('ketoko_registered_stores');
    if (storesRaw && targetId) {
      try {
        const stores = JSON.parse(storesRaw);
        if (Array.isArray(stores)) {
          const matched = stores.find((s: any) => s.id === targetId);
          if (matched && matched.supabaseUrl && matched.supabaseAnonKey) {
            return {
              url: matched.supabaseUrl.trim(),
              anonKey: matched.supabaseAnonKey.trim(),
              clusterId: matched.clusterId || 'cluster-store',
              clusterName: matched.clusterName || matched.name,
              isConfigured: true
            };
          }
        }
      } catch {}
    }
    // 2b. Fallback Toko Tumbuh Makmur (store-01) untuk domain Cloudflare / backup cloud
    const activeId = targetId || localStorage.getItem('ketoko_active_store_id');
    const isTumbuhMakmurFallback =
      activeId === 'store-01' ||
      host === 'tumbuhmakmur.ketokopos.online' ||
      host.endsWith('.tumbuhmakmur.ketokopos.online');
    if (isTumbuhMakmurFallback) {
      if (!useCloudBackup && isLocalHost) {
        const hl = getTumbuhMakmurHomeLabCluster();
        return {
          url: hl.url,
          anonKey: hl.anonKey,
          clusterId: hl.id,
          clusterName: hl.name,
          isConfigured: true
        };
      }
      const tm = getTumbuhMakmurCluster();
      return {
        url: tm.url,
        anonKey: tm.anonKey,
        clusterId: tm.id,
        clusterName: tm.name,
        isConfigured: true
      };
    }
  }

  // 3. Fallback ke Cluster Default
  const defaultCluster = getDefaultCluster();
  return {
    url: defaultCluster.url,
    anonKey: defaultCluster.anonKey,
    clusterId: defaultCluster.id,
    clusterName: defaultCluster.name,
    isConfigured: Boolean(defaultCluster.url && defaultCluster.anonKey && defaultCluster.url.startsWith('http'))
  };
}

/**
 * Menyimpan kredensial Supabase ke localStorage dan reset cache client
 */
export function saveSupabaseConfig(url: string, anonKey: string) {
  const cleanUrl = url.trim();
  const cleanKey = anonKey.trim();

  if (typeof localStorage !== 'undefined') {
    localStorage.setItem('ketoko_supabase_url', cleanUrl);
    localStorage.setItem('ketoko_supabase_anon_key', cleanKey);
    // Sinkronkan ke default cluster
    const clusters = getSupabaseClusters();
    const def = clusters.find(c => c.id === 'cluster-default');
    if (def) {
      def.url = cleanUrl;
      def.anonKey = cleanKey;
      localStorage.setItem('ketoko_supabase_clusters', JSON.stringify(clusters));
    }
  }

  // Invalidate cached clients
  clientCache.clear();

  // Trigger global custom event for reactive UI updates
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ketoko_supabase_config_changed', {
      detail: { isConfigured: Boolean(cleanUrl && cleanKey) }
    }));
  }
}

/**
 * Menghapus konfigurasi Supabase dari browser
 */
export function clearSupabaseConfig() {
  if (typeof localStorage !== 'undefined') {
    localStorage.removeItem('ketoko_supabase_url');
    localStorage.removeItem('ketoko_supabase_anon_key');
  }
  clientCache.clear();

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('ketoko_supabase_config_changed', {
      detail: { isConfigured: false }
    }));
  }
}

/**
 * Mengambil instance SupabaseClient aktif (multi-client caching berdasarkan URL dan AnonKey)
 */
export function getSupabaseClient(customUrl?: string, customKey?: string): SupabaseClient | null {
  let url = customUrl?.trim();
  let anonKey = customKey?.trim();

  if (!url || !anonKey) {
    const config = getSupabaseConfig();
    if (!config.isConfigured) {
      return null;
    }
    url = config.url;
    anonKey = config.anonKey;
  }

  const cacheKey = `${url}|${anonKey}`;
  const existing = clientCache.get(cacheKey);
  if (existing) {
    return existing;
  }

  try {
    const client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true
      },
      global: {
        fetch: (input, init) => {
          // Timeout proteksi: Maksimal 8 detik per request HTTP ke Supabase
          if (init?.signal) {
            return fetch(input, init);
          }
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 8000);
          return fetch(input, { ...init, signal: controller.signal })
            .finally(() => clearTimeout(timeoutId));
        }
      }
    });
    clientCache.set(cacheKey, client);
    return client;
  } catch (err) {
    console.error('[SupabaseClient] Gagal inisialisasi client:', err);
    return null;
  }
}

/**
 * Menguji konektivitas ke Supabase (Latency & Query Test)
 */
export async function testSupabaseConnection(customUrl?: string, customKey?: string): Promise<{
  success: boolean;
  message: string;
  latencyMs?: number;
}> {
  const url = (customUrl || getSupabaseConfig().url).trim();
  const anonKey = (customKey || getSupabaseConfig().anonKey).trim();

  if (!url || !anonKey) {
    return {
      success: false,
      message: 'URL Project dan Anon Key tidak boleh kosong.'
    };
  }

  if (!url.startsWith('https://') && !url.startsWith('http://')) {
    return {
      success: false,
      message: 'Format URL tidak valid. Harus diawali dengan https://'
    };
  }

  const startTime = performance.now();
  try {
    const testClient = createClient(url, anonKey, {
      auth: { persistSession: false }
    });

    const { error } = await testClient.from('store_settings').select('id').limit(1);
    const latencyMs = Math.round(performance.now() - startTime);

    if (error && error.code !== 'PGRST116') {
      if (
        error.code === '42P01' || 
        error.code === 'PGRST205' || 
        error.message?.includes('schema cache') || 
        error.message?.includes('does not exist')
      ) {
        return {
          success: true,
          message: `Terhubung ke Supabase (${latencyMs}ms), namun tabel database belum dibuat. Silakan jalankan skrip supabase_schema.sql di SQL Editor Supabase Anda.`,
          latencyMs
        };
      }
      return {
        success: false,
        message: `Gagal terhubung: ${error.message} (${error.code})`
      };
    }

    return {
      success: true,
      message: `Berhasil terhubung ke Supabase Cloud! Latensi: ${latencyMs}ms`,
      latencyMs
    };
  } catch (err: any) {
    return {
      success: false,
      message: `Koneksi gagal: ${err.message || 'Periksa kembali URL dan koneksi internet.'}`
    };
  }
}
