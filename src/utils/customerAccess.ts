import { Customer } from '../types';
import { getStoredStores, RegisteredStoreInfo, resolveStoreFromCurrentHost } from '../services/storeRegistry';

export type CustomerAccessScope = 'HOME_ONLY' | 'ALL_STORES';

/** Plafon maksimal saldo kuota belanja bulanan karyawan Koperasi (Rp 2.000.000, reset tiap tanggal 1) */
export const MAX_EMPLOYEE_ALLOWANCE = 2000000;

/** Daftar Unit / Lokasi Kebun & Pabrik bawaan Koperasi PT. MSL */
export const DEFAULT_EMPLOYEE_UNITS: string[] = [
  'MSL INTI-1',
  'MSL PLASMA MUNGGU',
  'MSL PLASMA TOYU',
  'MSL PLASMA TUALAN',
  'MSL MILL-1',
];

/** Daftar Afdeling Actual (sesuai daftar resmi Koperasi) + Afdeling Kebun */
export const DEFAULT_AFDELING_ACTUAL: string[] = [
  'BIBITAN',
  'SECURITY SITE',
  'TANGKOS',
  'INFRA',
  'WORKSHOP',
  'UMUM',
  'STONE CRUSHER',
  'GUDANG HANDAK',
  'RND',
  'HAULING',
  'LA',
  'SHE',
];

export const DEFAULT_EMPLOYEE_AFDELINGS: string[] = [
  ...DEFAULT_AFDELING_ACTUAL,
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'MUNGGU',
  'TOYU',
  'TUALAN',
  'MILL',
];

const CUSTOM_LOCATIONS_STORAGE_KEY = 'ketoko_custom_employee_locations_v1';

export interface CustomEmployeeLocationsConfig {
  units: string[];
  afdelings: string[];
  hiddenUnits?: string[];
  hiddenAfdelings?: string[];
}

export function loadCustomEmployeeLocations(): CustomEmployeeLocationsConfig {
  try {
    if (typeof window === 'undefined') {
      return { units: [...DEFAULT_EMPLOYEE_UNITS], afdelings: [...DEFAULT_EMPLOYEE_AFDELINGS] };
    }
    const raw = localStorage.getItem(CUSTOM_LOCATIONS_STORAGE_KEY);
    if (!raw) {
      return { units: [...DEFAULT_EMPLOYEE_UNITS], afdelings: [...DEFAULT_EMPLOYEE_AFDELINGS] };
    }
    const parsed = JSON.parse(raw) as Partial<CustomEmployeeLocationsConfig>;
    const hiddenUnits = new Set((parsed.hiddenUnits || []).map((s) => s.trim().toUpperCase()));
    const hiddenAfdelings = new Set((parsed.hiddenAfdelings || []).map((s) => s.trim().toUpperCase()));

    const unitSet = new Set<string>();
    for (const u of [...DEFAULT_EMPLOYEE_UNITS, ...(parsed.units || [])]) {
      const clean = String(u || '').trim().toUpperCase();
      if (clean && !hiddenUnits.has(clean)) unitSet.add(clean);
    }

    const afdSet = new Set<string>();
    for (const a of [...DEFAULT_EMPLOYEE_AFDELINGS, ...(parsed.afdelings || [])]) {
      const clean = String(a || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
      if (clean && !hiddenAfdelings.has(clean)) afdSet.add(clean);
    }

    return {
      units: Array.from(unitSet),
      afdelings: Array.from(afdSet),
      hiddenUnits: Array.from(hiddenUnits),
      hiddenAfdelings: Array.from(hiddenAfdelings),
    };
  } catch {
    return { units: [...DEFAULT_EMPLOYEE_UNITS], afdelings: [...DEFAULT_EMPLOYEE_AFDELINGS] };
  }
}

export function saveCustomEmployeeLocations(cfg: CustomEmployeeLocationsConfig): void {
  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(CUSTOM_LOCATIONS_STORAGE_KEY, JSON.stringify(cfg));
      window.dispatchEvent(new CustomEvent('ketoko_employee_locations_updated', { detail: cfg }));
    }
  } catch {}
}

export function getAvailableEmployeeUnits(customers?: Partial<Customer>[]): string[] {
  const cfg = loadCustomEmployeeLocations();
  const hidden = new Set((cfg.hiddenUnits || []).map((s) => s.toUpperCase()));
  const set = new Set<string>(cfg.units);
  if (Array.isArray(customers)) {
    for (const c of customers) {
      if (!c) continue;
      const meta = parseEmployeeMeta(c);
      const u = String(meta.unit_profile || '').trim().toUpperCase();
      if (u && u !== '-' && !hidden.has(u)) set.add(u);
    }
  }
  return Array.from(set);
}

export function getAvailableEmployeeAfdelings(customers?: Partial<Customer>[]): string[] {
  const cfg = loadCustomEmployeeLocations();
  const hidden = new Set((cfg.hiddenAfdelings || []).map((s) => s.toUpperCase()));
  const set = new Set<string>(cfg.afdelings);
  if (Array.isArray(customers)) {
    for (const c of customers) {
      if (!c) continue;
      const meta = parseEmployeeMeta(c);
      const a = String(meta.afdeling || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
      if (a && a !== '-' && !hidden.has(a)) set.add(a);
    }
  }
  return Array.from(set);
}

export function addCustomEmployeeUnit(unitName: string): string[] {
  const clean = String(unitName || '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!clean) return cfg.units;
  const hidden = (cfg.hiddenUnits || []).filter((u) => u.toUpperCase() !== clean);
  const units = Array.from(new Set([clean, ...cfg.units]));
  saveCustomEmployeeLocations({ ...cfg, units, hiddenUnits: hidden });
  return units;
}

export function renameCustomEmployeeUnit(oldName: string, newName: string): string[] {
  const oldClean = String(oldName || '').trim().toUpperCase();
  const newClean = String(newName || '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!oldClean || !newClean) return cfg.units;
  const units = Array.from(
    new Set(cfg.units.map((u) => (u.toUpperCase() === oldClean ? newClean : u)))
  );
  if (!units.includes(newClean)) units.unshift(newClean);
  const hidden = Array.from(new Set([...(cfg.hiddenUnits || []).filter((u) => u !== newClean), ...(oldClean !== newClean ? [oldClean] : [])]));
  saveCustomEmployeeLocations({ ...cfg, units, hiddenUnits: hidden });
  return units;
}

export function deleteCustomEmployeeUnit(unitName: string): string[] {
  const clean = String(unitName || '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!clean) return cfg.units;
  const units = cfg.units.filter((u) => u.toUpperCase() !== clean);
  const hidden = Array.from(new Set([...(cfg.hiddenUnits || []), clean]));
  saveCustomEmployeeLocations({ ...cfg, units, hiddenUnits: hidden });
  return units;
}

export function addCustomEmployeeAfdeling(afdName: string): string[] {
  const clean = String(afdName || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!clean) return cfg.afdelings;
  const hidden = (cfg.hiddenAfdelings || []).filter((a) => a.toUpperCase() !== clean);
  const afdelings = Array.from(new Set([clean, ...cfg.afdelings]));
  saveCustomEmployeeLocations({ ...cfg, afdelings, hiddenAfdelings: hidden });
  return afdelings;
}

export function renameCustomEmployeeAfdeling(oldName: string, newName: string): string[] {
  const oldClean = String(oldName || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
  const newClean = String(newName || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!oldClean || !newClean) return cfg.afdelings;
  const afdelings = Array.from(
    new Set(cfg.afdelings.map((a) => (a.toUpperCase() === oldClean ? newClean : a)))
  );
  if (!afdelings.includes(newClean)) afdelings.unshift(newClean);
  const hidden = Array.from(new Set([...(cfg.hiddenAfdelings || []).filter((a) => a !== newClean), ...(oldClean !== newClean ? [oldClean] : [])]));
  saveCustomEmployeeLocations({ ...cfg, afdelings, hiddenAfdelings: hidden });
  return afdelings;
}

export function deleteCustomEmployeeAfdeling(afdName: string): string[] {
  const clean = String(afdName || '').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase();
  const cfg = loadCustomEmployeeLocations();
  if (!clean) return cfg.afdelings;
  const afdelings = cfg.afdelings.filter((a) => a.toUpperCase() !== clean);
  const hidden = Array.from(new Set([...(cfg.hiddenAfdelings || []), clean]));
  saveCustomEmployeeLocations({ ...cfg, afdelings, hiddenAfdelings: hidden });
  return afdelings;
}

export function buildEmployeeLocationAddress(params: {
  unit_profile?: string;
  afdeling?: string;
  job_code?: string;
  emp_status?: string;
}): string {
  const unit = String(params.unit_profile || 'MSL INTI-1').trim().toUpperCase() || 'MSL INTI-1';
  const afd = String(params.afdeling || 'UMUM').replace(/^AFD\s*:?\s*/i, '').trim().toUpperCase() || 'UMUM';
  const job = String(params.job_code || '').trim();
  const status = String(params.emp_status || '').trim();

  if (job && job !== '-') {
    const jobWithStatus =
      status && status !== '-' && !job.includes(`(${status})`)
        ? `${job} (${status})`
        : job;
    return `${unit} • Afd ${afd} • ${jobWithStatus}`;
  }
  return `${unit} • Afd ${afd}`;
}

export interface BranchAccessCheckResult {
  allowed: boolean;
  homeStoreId: string;
  homeStoreName: string;
  activeStoreId: string;
  activeStoreName: string;
  scope: CustomerAccessScope;
  reason?: string;
}

export interface ParsedEmployeeMeta {
  unit_profile: string;
  afdeling: string;
  job_code: string;
  emp_status: string;
  clean_address: string;
  reset_month: string;
  has_pin: boolean;
  is_blocked: boolean;
}

/**
 * Menghitung hash SHA-256 untuk PIN karyawan
 */
export async function hashEmployeePin(pin: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const rawText = 'KOPMSL:' + String(salt || '').toLowerCase().trim() + ':' + String(pin).trim();
  const hashBuffer = await crypto.subtle.digest('SHA-256', enc.encode(rawText));
  return Array.from(new Uint8Array(hashBuffer)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Mengecek apakah kartu fisik karyawan berstatus DIBLOKIR / HILANG
 */
export function isCustomerCardBlocked(customer?: Partial<Customer> | null): boolean {
  if (!customer) return false;
  if (customer.is_card_blocked === true) return true;
  return String(customer.address || '').includes('[STATUS:BLOCKED]');
}

/**
 * Mengubah status blokir kartu (Blokir saat hilang atau Buka Blokir)
 */
export function setCustomerCardBlocked(customer: Customer, blocked: boolean): Customer {
  const cleanAddr = String(customer.address || '').replace(/\s*\[STATUS:BLOCKED\]\s*/gi, '').trim();
  const newAddress = blocked ? `${cleanAddr} [STATUS:BLOCKED]`.trim() : cleanAddr;
  return {
    ...customer,
    address: newAddress,
    is_card_blocked: blocked,
    updated_at: new Date().toISOString()
  };
}

/**
 * Membatasi plafon kuota karyawan maksimal Rp 2.000.000
 */
export function clampEmployeeAllowance(val?: number | null): number {
  const num = Number(val);
  if (isNaN(num) || num <= 0) return MAX_EMPLOYEE_ALLOWANCE;
  return Math.min(MAX_EMPLOYEE_ALLOWANCE, Math.round(num));
}

/**
 * Membatasi sisa saldo karyawan antara Rp 0 s/d maksimal plafon (Rp 2.000.000)
 */
export function clampEmployeeBalance(val?: number | null, maxAllowance = MAX_EMPLOYEE_ALLOWANCE): number {
  const cap = Math.min(MAX_EMPLOYEE_ALLOWANCE, Math.max(0, Number(maxAllowance) || MAX_EMPLOYEE_ALLOWANCE));
  if (val === undefined || val === null || isNaN(Number(val))) return cap;
  return Math.min(cap, Math.max(0, Math.round(Number(val))));
}

/**
 * Membersihkan tag metadata [RST:YYYY-MM], [PIN:...], dan [STATUS:BLOCKED] dari teks alamat untuk tampilan UI
 */
export function formatCustomerAddressDisplay(address?: string | null): string {
  if (!address) return '-';
  const cleaned = String(address)
    .replace(/\s*\[RST:\d{4}-\d{2}\]\s*/gi, '')
    .replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '')
    .replace(/\s*\[STATUS:BLOCKED\]\s*/gi, '')
    .trim();
  return cleaned || '-';
}

/**
 * Menghasilkan key deterministik di tabel `app_configurations` Supabase (`emp_pin_<kode>`)
 * untuk brankas PIN terpisah yang 100% kebal terhadap sinkronisasi transaksi/alamat kasir.
 */
export function getEmployeePinVaultKey(codeOrCustomer?: Partial<Customer> | string | null): string {
  if (!codeOrCustomer) return '';
  const raw =
    typeof codeOrCustomer === 'string'
      ? codeOrCustomer
      : String(codeOrCustomer.code || codeOrCustomer.id || '');
  const normalized = raw
    .trim()
    .toLowerCase()
    .replace(/^msl-emp-/i, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return normalized ? `emp_pin_${normalized}` : '';
}

/**
 * Mengekstrak PIN hash dari teks alamat mentah
 */
export function extractPinHashFromText(address?: string | null): string | null {
  const addr = String(address || '');
  const m = addr.match(/\[PIN:([a-f0-9]{32,64})\]/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Mengekstrak PIN hash dari objek Customer / teks alamat
 */
export function extractEmployeePinHash(customer?: Partial<Customer> | null): string | null {
  if (!customer) return null;
  const fromAddr = extractPinHashFromText(customer.address);
  if (fromAddr) return fromAddr;
  const explicit = String(customer.pin_hash || '').trim();
  if (/^[a-f0-9]{32,64}$/i.test(explicit)) {
    return explicit.toLowerCase();
  }
  return null;
}

/**
 * Mengecek apakah karyawan telah mengaktifkan PIN keamanan
 */
export function hasEmployeePin(customer?: Partial<Customer> | null): boolean {
  return Boolean(extractEmployeePinHash(customer));
}

/**
 * Menyisipkan atau mengganti tag [PIN:hash] ke dalam teks alamat atau objek Customer
 */
export function setEmployeePinInAddress(customer: Customer, pinHash: string): Customer;
export function setEmployeePinInAddress(address: string | undefined | null, pinHash: string): string;
export function setEmployeePinInAddress(target: any, pinHash: string): any {
  if (target && typeof target === 'object' && 'id' in target) {
    const cust = target as Customer;
    const base = String(cust.address || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
    const newAddress = `${base} [PIN:${pinHash.toLowerCase().trim()}]`.trim();
    return {
      ...cust,
      address: newAddress,
      pin_hash: pinHash.toLowerCase().trim(),
      updated_at: new Date().toISOString()
    };
  }
  const base = String(target || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
  return `${base} [PIN:${pinHash.toLowerCase().trim()}]`.trim();
}

/**
 * Menghapus tag [PIN:...] dari teks alamat atau objek Customer (digunakan saat Kasir / Admin Reset PIN)
 */
export function removeEmployeePinFromAddress(customer: Customer): Customer;
export function removeEmployeePinFromAddress(address: string | undefined | null): string;
export function removeEmployeePinFromAddress(target: any): any {
  if (target && typeof target === 'object' && 'id' in target) {
    const cust = target as Customer;
    const newAddress = String(cust.address || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
    return {
      ...cust,
      address: newAddress,
      pin_hash: undefined,
      updated_at: new Date().toISOString()
    };
  }
  return String(target || '').replace(/\s*\[PIN:[a-f0-9]+\]\s*/gi, '').trim();
}

/**
 * Mengekstrak informasi Unit, Afdeling, Jabatan, Status, dan Bulan Reset dari objek Customer / teks alamat
 */
export function parseEmployeeMeta(customer?: Partial<Customer> | null): ParsedEmployeeMeta {
  const rawAddr = String(customer?.address || '');
  const rstMatch = rawAddr.match(/\[RST:(\d{4}-\d{2})\]/i);
  const reset_month = customer?.last_allowance_reset || (rstMatch ? rstMatch[1] : '');
  const clean_address = formatCustomerAddressDisplay(rawAddr);
  const pin_hash = extractEmployeePinHash(customer);

  let unit_profile = customer?.unit_profile || '';
  let afdeling = customer?.afdeling || '';
  let job_code = customer?.job_code || '';
  let emp_status = customer?.emp_status || '';

  // Parse pola "MSL INTI-1 • Afd A • MANDOR PANEN (KT)" bila field eksplisit belum terisi
  if ((!unit_profile || !afdeling || !job_code) && clean_address.includes('•')) {
    const parts = clean_address.split('•').map((p) => p.trim());
    if (!unit_profile && parts[0]) unit_profile = parts[0];
    if (!afdeling && parts[1]) {
      afdeling = parts[1].replace(/^Afd\s*:?\s*/i, '').trim();
    }
    if (parts[2]) {
      const stMatch = parts[2].match(/^(.*?)\s*\(([^)]+)\)\s*$/);
      if (stMatch) {
        if (!job_code) job_code = stMatch[1].trim();
        if (!emp_status) emp_status = stMatch[2].trim();
      } else if (!job_code) {
        job_code = parts[2];
      }
    }
  }

  return {
    unit_profile: unit_profile || (customer?.store_id === 'store-koperasimsl-cabang' ? 'MSL MILL-1' : 'UMUM'),
    afdeling: afdeling || (customer?.store_id === 'store-koperasimsl-cabang' ? 'MILL' : 'UMUM'),
    job_code: job_code || '-',
    emp_status: emp_status || '-',
    clean_address,
    reset_month,
    has_pin: Boolean(pin_hash),
    is_blocked: isCustomerCardBlocked(customer)
  };
}

/**
 * Menghasilkan label Afdeling & Unit rapi khusus untuk Member / Karyawan yang memiliki data Afdeling.
 * Mengembalikan null untuk pelanggan retail biasa agar tidak menampilkan label semu.
 */
export function getCustomerAfdelingDisplay(customer?: Partial<Customer> | null): {
  afdeling: string;
  unit: string;
  job: string;
  shortLabel: string;
  fullLabel: string;
} | null {
  if (!customer) return null;
  const hasAfdelingData =
    customer.type === 'KARYAWAN' ||
    Boolean(customer.afdeling && customer.afdeling.trim()) ||
    Boolean(customer.unit_profile && customer.unit_profile.trim()) ||
    /\bAfd\b/i.test(String(customer.address || ''));
  if (!hasAfdelingData) return null;

  const meta = parseEmployeeMeta(customer);
  const afd = (meta.afdeling || 'UMUM').trim();
  const unit = (meta.unit_profile || '').trim();
  const job = meta.job_code && meta.job_code !== '-' ? meta.job_code : '';
  const shortLabel = /^afd\b/i.test(afd) ? afd : `Afd ${afd}`;
  const fullLabel = unit && unit.toUpperCase() !== 'UMUM' ? `${unit} • ${shortLabel}` : shortLabel;

  return {
    afdeling: afd,
    unit,
    job,
    shortLabel,
    fullLabel
  };
}

/**
 * Menyusun string address dengan tag [RST:YYYY-MM] serta menjaga tag keamanan [PIN:...] & [STATUS:BLOCKED]
 * agar tidak pernah hilang saat sinkronisasi ke kolom standar Supabase maupun LAN Server.
 */
export function encodeEmployeeAddressWithReset(
  cleanAddress: string,
  resetMonth?: string | null,
  isEmployee?: boolean,
  options?: {
    pinHash?: string | null;
    isBlocked?: boolean | null;
  }
): string {
  const rawStr = String(cleanAddress || '');
  const base = formatCustomerAddressDisplay(rawStr);
  const resolvedPin =
    options?.pinHash !== undefined ? options.pinHash : extractPinHashFromText(rawStr);
  const resolvedBlocked =
    options?.isBlocked !== undefined
      ? Boolean(options.isBlocked)
      : /\[STATUS:BLOCKED\]/i.test(rawStr);

  const tags: string[] = [];
  if (isEmployee) {
    const month = (resetMonth || new Date().toISOString().slice(0, 7)).trim();
    tags.push(`[RST:${month}]`);
  }
  if (resolvedPin && /^[a-f0-9]{32,64}$/i.test(resolvedPin.trim())) {
    tags.push(`[PIN:${resolvedPin.toLowerCase().trim()}]`);
  }
  if (resolvedBlocked) {
    tags.push('[STATUS:BLOCKED]');
  }

  const normalizedBase = isEmployee && base === '-' ? 'Koperasi PT. MSL' : base;
  if (tags.length === 0) return normalizedBase;
  return `${normalizedBase} ${tags.join(' ')}`.trim();
}

/**
 * Menjaga metadata keamanan ([PIN:...], pin_hash, [STATUS:BLOCKED], is_card_blocked)
 * agar tidak tertimpa/hilang saat update saldo, transaksi kasir, atau edit profil pelanggan.
 */
export function preserveCustomerSecurityMetadata(
  customer: Customer,
  reference?: Partial<Customer> | null,
  options?: {
    allowPinRemoval?: boolean;
    allowBlockChange?: boolean;
  }
): Customer {
  const isEmployee = (customer.type || reference?.type) === 'KARYAWAN';
  const currentPin = extractEmployeePinHash(customer);
  const refPin = extractEmployeePinHash(reference);
  const finalPin = options?.allowPinRemoval ? null : (currentPin || refPin || null);

  const currentBlocked = isCustomerCardBlocked(customer);
  const refBlocked = isCustomerCardBlocked(reference);
  const finalBlocked = options?.allowBlockChange
    ? currentBlocked
    : (currentBlocked || refBlocked);

  const rstMatch =
    String(customer.address || '').match(/\[RST:(\d{4}-\d{2})\]/i) ||
    String(reference?.address || '').match(/\[RST:(\d{4}-\d{2})\]/i);
  const resetMonth =
    customer.last_allowance_reset ||
    reference?.last_allowance_reset ||
    (rstMatch ? rstMatch[1] : new Date().toISOString().slice(0, 7));

  const encodedAddress = encodeEmployeeAddressWithReset(
    customer.address || reference?.address || '-',
    resetMonth,
    isEmployee,
    {
      pinHash: finalPin,
      isBlocked: finalBlocked
    }
  );

  return {
    ...customer,
    address: encodedAddress,
    pin_hash: finalPin || undefined,
    is_card_blocked: finalBlocked
  };
}

/**
 * Normalizes missing or empty store IDs to the default main branch ('store-01')
 * so legacy customer rows remain backward-compatible.
 */
export function normalizeStoreId(storeId?: string | null): string {
  const trimmed = String(storeId || '').trim();
  if (!trimmed) return 'store-01';
  const lower = trimmed.toLowerCase();
  if (lower === 'raffasya' || lower === 'tokoraffasya') return 'store-raffasya';
  if (lower === 'evsagrosir' || lower === 'evsa') return 'store-evsagrosir';
  if (lower === 'koperasimsl' || lower === 'koperasi') return 'store-koperasimsl';
  if (lower === 'koperasimsl-cabang' || lower === 'koperasi-mill') return 'store-koperasimsl-cabang';
  if (lower === 'tumbuhmakmur') return 'store-01';
  return trimmed;
}

/**
 * Normalizes access_scope. Default for cooperative members is 'ALL_STORES'
 * so members can seamlessly transact, check balance, and top up across all branches (A & B).
 * Returns 'HOME_ONLY' only if explicitly configured.
 */
export function normalizeAccessScope(scope?: string | null): CustomerAccessScope {
  return scope === 'HOME_ONLY' ? 'HOME_ONLY' : 'ALL_STORES';
}

/**
 * Resolves the currently active store ID from localStorage / host mapping / settings.
 */
export function getCurrentActiveStoreId(): string {
  try {
    const lsStore = localStorage.getItem('ketoko_active_store_id');
    if (lsStore && lsStore.trim()) return lsStore.trim();
  } catch {}
  try {
    const hostStore = resolveStoreFromCurrentHost();
    if (hostStore?.id) return hostStore.id;
  } catch {}
  return 'store-01';
}

/**
 * Returns the human-readable branch name for a given store_id.
 */
export function getStoreDisplayName(storeId?: string | null, fallbackName?: string | null): string {
  const normalized = normalizeStoreId(storeId);
  try {
    const stores: RegisteredStoreInfo[] = getStoredStores();
    const found = stores.find((s) => s.id === normalized);
    if (found?.name) return found.name;
  } catch {}
  if (fallbackName && String(fallbackName).trim()) {
    return String(fallbackName).trim();
  }
  if (normalized === 'store-01') return 'Cabang Samarinda (BR-01)';
  if (normalized === 'store-koperasimsl') return 'Koperasi Karyawan PT. MSL (Toko Utama)';
  if (normalized === 'store-koperasimsl-cabang') return 'Koperasi Karyawan PT. MSL (Cabang Mill)';
  if (normalized === 'store-evsagrosir') return 'TOKO EVSA GROSIR (Kota Bangun)';
  if (normalized === 'store-raffasya') return 'TOKO RAFFASYA';
  return normalized;
}

/**
 * Mendapatkan ID Cluster Bisnis untuk isolasi toko (misal Koperasi MSL vs Tumbuh Makmur vs Evsa Grosir vs Raffasya).
 */
export function getStoreClusterId(storeId?: string | null): string {
  const normalized = normalizeStoreId(storeId);
  if (normalized.startsWith('store-koperasimsl')) {
    return 'cluster-koperasi-msl';
  }
  if (normalized === 'store-borneoetam') {
    return 'cluster-borneoetam';
  }
  if (normalized === 'store-evsagrosir') {
    return 'cluster-evsagrosir';
  }
  if (normalized === 'store-raffasya') {
    return 'cluster-raffasya';
  }
  if (normalized === 'store-01') {
    return 'cluster-tumbuhmakmur';
  }
  try {
    const stores: RegisteredStoreInfo[] = getStoredStores();
    const found = stores.find((s) => s.id === normalized);
    if (found?.clusterId) return found.clusterId;
  } catch {}
  return `cluster-${normalized}`;
}

/**
 * Mengecek apakah toko yang sedang aktif adalah toko Koperasi Karyawan (menggunakan sistem Kartu Karyawan, Afdeling & Kuota Bulanan)
 */
export function isCooperativeStore(storeId?: string | null): boolean {
  const resolved = normalizeStoreId(storeId || getCurrentActiveStoreId());
  return getStoreClusterId(resolved) === 'cluster-koperasi-msl' || resolved.startsWith('store-koperasimsl');
}

/**
 * Mengambil daftar toko/cabang yang hanya satu cluster dengan toko aktif.
 */
export function getStoresForCluster(activeStoreId?: string | null): RegisteredStoreInfo[] {
  const activeCluster = getStoreClusterId(activeStoreId);
  try {
    const allStores = getStoredStores();
    const filtered = allStores.filter((s) => getStoreClusterId(s.id) === activeCluster);
    if (filtered.length > 0) return filtered;
  } catch {}
  return [];
}

/**
 * Mengambil seluruh daftar store_id dalam satu cluster bisnis yang sama
 * (misal Koperasi 1 `store-koperasimsl`, Koperasi 2 `store-koperasimsl-cabang`, maupun cabang Koperasi baru lainnya)
 * agar saldo kuota karyawan & riwayat transaksi koperasi tersambung otomatis antar semua cabang koperasi.
 */
export function getClusterStoreIds(activeStoreId?: string | null): string[] {
  const resolvedActive = normalizeStoreId(activeStoreId || getCurrentActiveStoreId());
  const clusterId = getStoreClusterId(resolvedActive);
  if (clusterId === 'cluster-tumbuhmakmur' || resolvedActive === 'store-01') {
    return ['store-01'];
  }
  const ids = new Set<string>([resolvedActive]);
  if (clusterId === 'cluster-koperasi-msl') {
    ids.add('store-koperasimsl');
    ids.add('store-koperasimsl-cabang');
  }
  for (const s of getStoresForCluster(resolvedActive)) {
    if (s?.id && s.id !== 'store-01') {
      ids.add(s.id);
    }
  }
  return Array.from(ids);
}

/**
 * Memeriksa apakah pelanggan berasal dari cluster toko yang sama dengan toko aktif.
 */
export function isCustomerBelongsToStoreOrCluster(
  customerStoreId?: string | null,
  activeStoreId?: string | null
): boolean {
  const normCustomerStore = normalizeStoreId(customerStoreId);
  const normActiveStore = normalizeStoreId(activeStoreId || getCurrentActiveStoreId());

  if (normCustomerStore === normActiveStore) return true;

  const custCluster = getStoreClusterId(normCustomerStore);
  const activeCluster = getStoreClusterId(normActiveStore);

  return Boolean(custCluster && activeCluster && custCluster === activeCluster);
}

/**
 * Filter array pelanggan secara ketat hanya untuk cluster toko aktif saat ini.
 */
export function filterCustomersForStore<T extends { store_id?: string | null }>(
  customers: T[],
  activeStoreId?: string | null
): T[] {
  const resolvedActive = normalizeStoreId(activeStoreId || getCurrentActiveStoreId());
  return customers.filter((c) => isCustomerBelongsToStoreOrCluster(c?.store_id, resolvedActive));
}

/**
 * Checks whether a customer/cooperative member is allowed to transact as a member
 * at the given active branch.
 */
export function checkCustomerBranchAccess(
  customer: Pick<Customer, 'name' | 'code' | 'store_id' | 'store_name' | 'access_scope'> | null | undefined,
  activeStoreId?: string | null
): BranchAccessCheckResult {
  const resolvedActiveId = normalizeStoreId(activeStoreId || getCurrentActiveStoreId());
  const activeStoreName = getStoreDisplayName(resolvedActiveId);

  if (!customer) {
    return {
      allowed: true,
      homeStoreId: resolvedActiveId,
      homeStoreName: activeStoreName,
      activeStoreId: resolvedActiveId,
      activeStoreName,
      scope: 'HOME_ONLY',
    };
  }

  const homeStoreId = normalizeStoreId(customer.store_id);
  const homeStoreName = getStoreDisplayName(homeStoreId, customer.store_name);
  const scope = normalizeAccessScope(customer.access_scope);
  const label = customer.name || customer.code || 'Pelanggan ini';

  if (!isCustomerBelongsToStoreOrCluster(homeStoreId, resolvedActiveId)) {
    return {
      allowed: false,
      homeStoreId,
      homeStoreName,
      activeStoreId: resolvedActiveId,
      activeStoreName,
      scope,
      reason: `Akses Ditolak: "${label}" terdaftar di ${homeStoreName} (${homeStoreId}) dan bukan pelanggan/karyawan ${activeStoreName}.`,
    };
  }

  if (scope === 'ALL_STORES' || homeStoreId === resolvedActiveId) {
    return {
      allowed: true,
      homeStoreId,
      homeStoreName,
      activeStoreId: resolvedActiveId,
      activeStoreName,
      scope,
    };
  }

  return {
    allowed: false,
    homeStoreId,
    homeStoreName,
    activeStoreId: resolvedActiveId,
    activeStoreName,
    scope,
    reason: `Akses Terkunci: "${label}" terdaftar di ${homeStoreName} dan hanya diizinkan transaksi di cabang asalnya.`,
  };
}
