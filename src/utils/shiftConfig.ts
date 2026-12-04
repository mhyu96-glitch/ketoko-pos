/**
 * Pengaturan Jadwal Shift Pagi & Shift Sore + Kasir Default per Toko
 * Disimpan per-toko di localStorage (`ketoko_shift_config_<storeId>`) agar
 * admin bisa mengubah jam shift sewaktu-waktu tanpa merusak toko lain.
 */

export type ShiftId = 'PAGI' | 'SORE';

export interface ShiftScheduleConfig {
  pagiLabel: string;
  pagiStart: string; // HH:mm (contoh "07:00")
  pagiEnd: string;   // HH:mm (contoh "15:00")
  soreLabel: string;
  soreStart: string; // HH:mm (contoh "15:00")
  soreEnd: string;   // HH:mm (contoh "23:00")
}

export const DEFAULT_SHIFT_CONFIG: ShiftScheduleConfig = {
  pagiLabel: 'Shift Pagi',
  pagiStart: '07:00',
  pagiEnd: '15:00',
  soreLabel: 'Shift Sore',
  soreStart: '15:00',
  soreEnd: '23:00'
};

export interface DefaultCashierAccount {
  id: string;
  username: string;
  name: string;
  role: 'ADMIN' | 'CASHIER';
  branch_id: string;
}

export function getDefaultEvsaMarketUsers(branchId = 'EVSA-02'): DefaultCashierAccount[] {
  return [
    { id: 'usr-evsam-admin', username: 'admin', name: 'Admin EVSA Market', role: 'ADMIN', branch_id: branchId },
    { id: 'usr-evsam-tari', username: 'tari', name: 'Tari', role: 'CASHIER', branch_id: branchId },
    { id: 'usr-evsam-vika', username: 'vika', name: 'Vika', role: 'CASHIER', branch_id: branchId },
    { id: 'usr-evsam-ridho', username: 'ridho', name: 'Ridho', role: 'CASHIER', branch_id: branchId },
    { id: 'usr-evsam-feni', username: 'feni', name: 'Feni', role: 'CASHIER', branch_id: branchId }
  ];
}

function toMinutes(hhmm: string, fallback: number): number {
  const m = String(hhmm || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallback;
  const h = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  const min = Math.min(59, Math.max(0, parseInt(m[2], 10)));
  return h * 60 + min;
}

export function loadShiftConfig(storeId?: string): ShiftScheduleConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_SHIFT_CONFIG };
  const sid = storeId || localStorage.getItem('ketoko_active_store_id') || 'store-01';
  try {
    const raw = localStorage.getItem(`ketoko_shift_config_${sid}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        pagiLabel: parsed.pagiLabel || DEFAULT_SHIFT_CONFIG.pagiLabel,
        pagiStart: parsed.pagiStart || DEFAULT_SHIFT_CONFIG.pagiStart,
        pagiEnd: parsed.pagiEnd || DEFAULT_SHIFT_CONFIG.pagiEnd,
        soreLabel: parsed.soreLabel || DEFAULT_SHIFT_CONFIG.soreLabel,
        soreStart: parsed.soreStart || DEFAULT_SHIFT_CONFIG.soreStart,
        soreEnd: parsed.soreEnd || DEFAULT_SHIFT_CONFIG.soreEnd
      };
    }
  } catch {}
  return { ...DEFAULT_SHIFT_CONFIG };
}

export function saveShiftConfig(storeId: string, config: ShiftScheduleConfig): void {
  if (typeof window === 'undefined') return;
  const sid = storeId || localStorage.getItem('ketoko_active_store_id') || 'store-01';
  localStorage.setItem(`ketoko_shift_config_${sid}`, JSON.stringify(config));
  window.dispatchEvent(new CustomEvent('ketoko_shift_config_changed', { detail: { storeId: sid, config } }));
}

export function detectShiftByTime(date: Date = new Date(), cfg?: ShiftScheduleConfig): ShiftId {
  const c = cfg || loadShiftConfig();
  const mins = date.getHours() * 60 + date.getMinutes();
  const pagiStart = toMinutes(c.pagiStart, 7 * 60);
  const pagiEnd = toMinutes(c.pagiEnd, 15 * 60);
  const soreStart = toMinutes(c.soreStart, pagiEnd);

  // Jika jam berada dalam rentang Shift Pagi (atau sebelum jam mulai Shift Sore), anggap PAGI
  if (mins >= pagiStart && mins < soreStart) return 'PAGI';
  if (mins >= soreStart) return 'SORE';
  // Tengah malam - sebelum pagiStart: jika lebih dekat ke pagi (< 05:00 ikut SORE kemarin, >= 05:00 PAGI)
  return mins < 5 * 60 ? 'SORE' : 'PAGI';
}

export function getActiveShift(storeId?: string): ShiftId {
  if (typeof window === 'undefined') return 'PAGI';
  const sid = storeId || localStorage.getItem('ketoko_active_store_id') || 'store-01';
  try {
    const saved = sessionStorage.getItem(`ketoko_active_shift_${sid}`) || localStorage.getItem(`ketoko_active_shift_${sid}`);
    if (saved === 'PAGI' || saved === 'SORE') return saved;
  } catch {}
  return detectShiftByTime(new Date(), loadShiftConfig(sid));
}

export function setActiveShift(shift: ShiftId, storeId?: string): void {
  if (typeof window === 'undefined') return;
  const sid = storeId || localStorage.getItem('ketoko_active_store_id') || 'store-01';
  try {
    sessionStorage.setItem(`ketoko_active_shift_${sid}`, shift);
    localStorage.setItem(`ketoko_active_shift_${sid}`, shift);
    window.dispatchEvent(new CustomEvent('ketoko_active_shift_changed', { detail: { storeId: sid, shift } }));
  } catch {}
}

export function getShiftDisplayLabel(shift: ShiftId, cfg?: ShiftScheduleConfig): string {
  const c = cfg || loadShiftConfig();
  return shift === 'PAGI' ? (c.pagiLabel || 'Shift Pagi') : (c.soreLabel || 'Shift Sore');
}

export function getShiftTimeRangeLabel(shift: ShiftId, cfg?: ShiftScheduleConfig): string {
  const c = cfg || loadShiftConfig();
  return shift === 'PAGI' ? `${c.pagiStart}–${c.pagiEnd}` : `${c.soreStart}–${c.soreEnd}`;
}

export function appendShiftTagToNotes(notes: string | undefined, shift: ShiftId): string {
  const tag = `[SHIFT:${shift}]`;
  const clean = String(notes || '').replace(/\[SHIFT:(PAGI|SORE)\]/gi, '').trim();
  return clean ? `${tag} ${clean}` : tag;
}

export function getShiftFromTransaction(trx: { shift?: string; notes?: string; created_at?: string }, cfg?: ShiftScheduleConfig): ShiftId {
  if (trx.shift === 'PAGI' || trx.shift === 'SORE') return trx.shift;
  const noteMatch = String(trx.notes || '').match(/\[SHIFT:(PAGI|SORE)\]/i);
  if (noteMatch) {
    return noteMatch[1].toUpperCase() === 'SORE' ? 'SORE' : 'PAGI';
  }
  const dt = trx.created_at ? new Date(trx.created_at) : new Date();
  if (isNaN(dt.getTime())) return 'PAGI';
  return detectShiftByTime(dt, cfg);
}
