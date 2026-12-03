import { resolveStoreFromCurrentHost } from './storeRegistry';

export type VfdProtocol = 'CD5220' | 'ESCPOS' | 'PST';
export type VfdMarqueeTarget = 'line2' | 'line1' | 'both';

export interface VfdConfig {
  enabled: boolean;
  protocol: VfdProtocol;
  baudRate: number;
  idleLine1: string;
  idleLine2: string;
  marqueeEnabled?: boolean;
  marqueeTarget?: VfdMarqueeTarget;
  marqueeSpeedMs?: number;
  usbVendorId?: number;
  usbProductId?: number;
}

const VFD_COLS = 20;

function sanitizeAscii(input: string): string {
  return String(input || '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatVfdLine(text: string, align: 'left' | 'center' = 'left'): string {
  const clean = sanitizeAscii(text);
  if (clean.length >= VFD_COLS) {
    return clean.slice(0, VFD_COLS);
  }
  if (align === 'center') {
    const padLeft = Math.floor((VFD_COLS - clean.length) / 2);
    return clean.padStart(clean.length + padLeft, ' ').padEnd(VFD_COLS, ' ');
  }
  return clean.padEnd(VFD_COLS, ' ');
}

/**
 * Returns a single 20-char frame for either static centered text or smooth horizontal marquee.
 * Shared between hardware VFD output and the Settings Neon Preview so both match 1:1.
 */
export function getVfdMarqueeFrame(text: string, step: number, shouldScroll: boolean): string {
  const clean = sanitizeAscii(text);
  if (!shouldScroll || !clean) {
    return formatVfdLine(clean, 'center');
  }
  const gap = clean.length < VFD_COLS ? ' '.repeat(VFD_COLS - clean.length + 4) : '     ';
  const track = clean + gap;
  const len = track.length;
  const offset = ((step % len) + len) % len;
  const doubled = track + track;
  return doubled.slice(offset, offset + VFD_COLS);
}

export function shouldScrollIdleLine(cfg: VfdConfig, line: 1 | 2): boolean {
  if (!cfg.marqueeEnabled) return false;
  const target = cfg.marqueeTarget || 'line2';
  if (target === 'both') return true;
  return line === 1 ? target === 'line1' : target === 'line2';
}

export function formatVfdRupiah(amount: number, withPrefix = true): string {
  const n = Math.max(0, Math.round(Number(amount) || 0));
  const formatted = n.toLocaleString('id-ID');
  return withPrefix ? `Rp ${formatted}` : formatted;
}

/**
 * Formats a label on the left and a Rupiah amount on the right within exactly 20 chars,
 * guaranteeing the numeric amount is never truncated.
 */
export function formatVfdKeyVal(label: string, amount: number): string {
  const cleanLabel = sanitizeAscii(label);
  const fullAmt = formatVfdRupiah(amount, true);
  if (cleanLabel.length + 1 + fullAmt.length <= VFD_COLS) {
    return cleanLabel + fullAmt.padStart(VFD_COLS - cleanLabel.length, ' ');
  }
  const compactAmt = `Rp${Math.max(0, Math.round(Number(amount) || 0)).toLocaleString('id-ID')}`;
  if (cleanLabel.length + 1 + compactAmt.length <= VFD_COLS) {
    return cleanLabel + compactAmt.padStart(VFD_COLS - cleanLabel.length, ' ');
  }
  const bareAmt = formatVfdRupiah(amount, false);
  const maxLabelLen = Math.max(1, VFD_COLS - bareAmt.length - 1);
  const shortLabel = cleanLabel.slice(0, maxLabelLen);
  return (shortLabel + bareAmt.padStart(VFD_COLS - shortLabel.length, ' ')).slice(0, VFD_COLS);
}

/**
 * Preserves exact 20-char spacing (centered padding, right-aligned Rupiah, marquee offsets)
 * without trimming leading/inner spaces, while keeping bytes strictly ASCII printable (0x20-0x7E).
 */
function ensureRawVfd20(line: string): string {
  const safe = String(line || '')
    .normalize('NFKD')
    .replace(/[^\x20-\x7E]/g, ' ');
  if (safe.length === VFD_COLS) return safe;
  if (safe.length > VFD_COLS) return safe.slice(0, VFD_COLS);
  return formatVfdLine(safe, 'center');
}

export function encodeVfdFrame(line1: string, line2: string, protocol: VfdProtocol): Uint8Array {
  const l1 = ensureRawVfd20(line1);
  const l2 = ensureRawVfd20(line2);
  const enc = new TextEncoder();
  const b1 = enc.encode(l1);
  const b2 = enc.encode(l2);

  if (protocol === 'CD5220') {
    // Partner Tech CD5220 / Iware VFD-203 USB native flicker-free upper & lower line command:
    // ESC Q A <20 chars> CR + ESC Q B <20 chars> CR
    return new Uint8Array([0x1b, 0x51, 0x41, ...b1, 0x0d, 0x1b, 0x51, 0x42, ...b2, 0x0d]);
  }
  if (protocol === 'PST') {
    // Posiflex PST emulation: CLR (0x0C) + Cursor Home (0x1E) + 40 chars
    return new Uint8Array([0x0c, 0x1e, ...b1, ...b2]);
  }
  // ESC/POS standard (Epson DM-D / generic VFD): Cursor Off (US C 0) + CLR (0x0C) + 40 chars
  return new Uint8Array([0x1f, 0x43, 0x00, 0x0c, ...b1, ...b2]);
}

function getStorageKey(): string {
  try {
    const storeId = localStorage.getItem('ketoko_active_store_id') || resolveStoreFromCurrentHost().id || 'store-01';
    return `ketoko_vfd_config_${storeId}`;
  } catch {
    return 'ketoko_vfd_config_default';
  }
}

export function getDefaultVfdIdleLines(): { line1: string; line2: string } {
  try {
    const hostStore = resolveStoreFromCurrentHost();
    let storeName = hostStore?.name || 'KETOKO POS';
    const rawProfile = localStorage.getItem('ketoko_store_profile');
    if (rawProfile) {
      const parsed = JSON.parse(rawProfile);
      if (parsed?.name) storeName = parsed.name;
    }
    const cleanUpper = sanitizeAscii(storeName).toUpperCase();
    const shortName =
      cleanUpper.length <= VFD_COLS
        ? cleanUpper
        : cleanUpper
            .replace(/^KOPERASI KARYAWAN\s+/i, 'KOP. ')
            .replace(/^CV\.?\s+/i, '')
            .slice(0, VFD_COLS)
            .trim();
    return {
      line1: shortName || 'KETOKO POS',
      line2: 'SELAMAT DATANG'
    };
  } catch {
    return { line1: 'KETOKO POS', line2: 'SELAMAT DATANG' };
  }
}

export function loadVfdConfig(): VfdConfig {
  const defaults = getDefaultVfdIdleLines();
  const base: VfdConfig = {
    enabled: false,
    protocol: 'CD5220',
    baudRate: 9600,
    idleLine1: defaults.line1,
    idleLine2: defaults.line2,
    marqueeEnabled: false,
    marqueeTarget: 'line2',
    marqueeSpeedMs: 320
  };
  try {
    if (typeof localStorage === 'undefined') return base;
    const raw = localStorage.getItem(getStorageKey());
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    return {
      ...base,
      ...parsed,
      idleLine1: parsed.idleLine1 ?? base.idleLine1,
      idleLine2: parsed.idleLine2 ?? base.idleLine2
    };
  } catch {
    return base;
  }
}

export function saveVfdConfig(cfg: VfdConfig): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(getStorageKey(), JSON.stringify(cfg));
      window.dispatchEvent(new CustomEvent('ketoko_vfd_config_changed', { detail: cfg }));
    }
  } catch {}
}

class VfdDisplayManager {
  private port: any = null;
  private openBaudRate = 0;
  private writeChain: Promise<void> = Promise.resolve();
  private holdUntil = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private marqueeTimer: ReturnType<typeof setInterval> | null = null;
  private marqueeStep = 0;
  private marqueeWriting = false;
  private lastLines: [string, string] = ['', ''];

  private stopMarquee(): void {
    if (this.marqueeTimer) {
      clearInterval(this.marqueeTimer);
      this.marqueeTimer = null;
    }
    this.marqueeWriting = false;
  }

  constructor() {
    if (typeof window !== 'undefined') {
      // Auto-reconnect previously authorized USB-Serial VFD port on app startup
      setTimeout(() => {
        const cfg = loadVfdConfig();
        if (cfg.enabled) {
          this.tryAutoReconnect().then((ok) => {
            if (ok) this.showIdle();
          });
        }
      }, 800);

      if ('serial' in navigator) {
        (navigator as any).serial.addEventListener?.('disconnect', (e: any) => {
          if (this.port && (e.target === this.port || e.port === this.port)) {
            this.stopMarquee();
            this.port = null;
            this.openBaudRate = 0;
            window.dispatchEvent(new CustomEvent('ketoko_vfd_status_changed'));
          }
        });
        (navigator as any).serial.addEventListener?.('connect', () => {
          const cfg = loadVfdConfig();
          if (cfg.enabled && !this.port) {
            this.tryAutoReconnect().then((ok) => {
              if (ok) this.showIdle();
            });
          }
        });
      }
    }
  }

  public getStatus(): { supported: boolean; connected: boolean; portLabel: string | null; lastLines: [string, string] } {
    const supported = typeof navigator !== 'undefined' && 'serial' in navigator;
    const cfg = loadVfdConfig();
    let portLabel: string | null = null;
    if (this.port) {
      const info = this.port.getInfo?.() || {};
      portLabel = info.usbVendorId
        ? `USB VFD (${info.usbVendorId.toString(16).toUpperCase()}:${(info.usbProductId || 0).toString(16).toUpperCase()})`
        : 'Port Serial VFD Aktif';
    } else if (cfg.usbVendorId) {
      portLabel = `Tersimpan (${cfg.usbVendorId.toString(16).toUpperCase()}:${(cfg.usbProductId || 0).toString(16).toUpperCase()})`;
    }
    return {
      supported,
      connected: Boolean(this.port && this.port.writable),
      portLabel,
      lastLines: this.lastLines
    };
  }

  public async tryAutoReconnect(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !('serial' in navigator)) return false;
    const cfg = loadVfdConfig();
    try {
      const ports: any[] = await (navigator as any).serial.getPorts();
      if (!ports || ports.length === 0) return false;

      let matched = ports[0];
      if (cfg.usbVendorId) {
        const byVid = ports.find((p) => {
          const info = p.getInfo?.() || {};
          return info.usbVendorId === cfg.usbVendorId && (!cfg.usbProductId || info.usbProductId === cfg.usbProductId);
        });
        if (byVid) matched = byVid;
      }

      await this.openPort(matched, cfg.baudRate || 9600);
      return true;
    } catch {
      return false;
    }
  }

  private async openPort(port: any, baudRate: number): Promise<void> {
    if (this.port && this.port !== port) {
      await this.disconnect();
    }
    if (!port.writable || this.openBaudRate !== baudRate) {
      if (port.writable) {
        try {
          await port.close();
        } catch {}
      }
      await port.open({
        baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: 'none',
        flowControl: 'none'
      });
    }
    this.port = port;
    this.openBaudRate = baudRate;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_vfd_status_changed'));
    }
  }

  public async connectInteractive(overrideCfg?: Partial<VfdConfig>): Promise<{ success: boolean; message: string }> {
    if (typeof navigator === 'undefined' || !('serial' in navigator)) {
      return {
        success: false,
        message: 'Web Serial tidak didukung di browser ini. Gunakan Google Chrome, Microsoft Edge, atau Aplikasi Desktop Ketoko POS.'
      };
    }
    try {
      const currentCfg = { ...loadVfdConfig(), ...(overrideCfg || {}) };
      const port = await (navigator as any).serial.requestPort();
      await this.openPort(port, currentCfg.baudRate || 9600);

      const info = port.getInfo?.() || {};
      const nextCfg: VfdConfig = {
        ...currentCfg,
        enabled: true,
        usbVendorId: info.usbVendorId || currentCfg.usbVendorId,
        usbProductId: info.usbProductId || currentCfg.usbProductId
      };
      saveVfdConfig(nextCfg);

      await this.showIdle(nextCfg);

      return {
        success: true,
        message: `Layar VFD Customer Display berhasil terhubung (${nextCfg.baudRate} N-8-1, mode ${nextCfg.protocol})!`
      };
    } catch (err: any) {
      if (err?.name === 'NotFoundError') {
        return { success: false, message: 'Pemilihan port USB/COM VFD dibatalkan.' };
      }
      return {
        success: false,
        message: `Gagal membuka port VFD: ${err?.message || 'Pastikan port COM tidak sedang dipakai aplikasi lain.'}`
      };
    }
  }

  public async disconnect(): Promise<void> {
    this.stopMarquee();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const p = this.port;
    this.port = null;
    this.openBaudRate = 0;
    if (p) {
      try {
        await p.close();
      } catch {}
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ketoko_vfd_status_changed'));
    }
  }

  public writeLines(line1: string, line2: string, protocolOverride?: VfdProtocol): Promise<boolean> {
    const cfg = loadVfdConfig();
    const l1 = line1.length === VFD_COLS ? ensureRawVfd20(line1) : formatVfdLine(line1, 'center');
    const l2 = line2.length === VFD_COLS ? ensureRawVfd20(line2) : formatVfdLine(line2, 'center');
    this.lastLines = [l1, l2];

    if (!cfg.enabled && !protocolOverride) return Promise.resolve(false);

    // ponytail: single serial queue, sufficient for human barcode scan rates (<20 scans/sec)
    const run = async (): Promise<boolean> => {
      if (!this.port || !this.port.writable) {
        const reconnected = await this.tryAutoReconnect();
        if (!reconnected || !this.port?.writable) return false;
      }
      try {
        const frame = encodeVfdFrame(l1, l2, protocolOverride || cfg.protocol || 'CD5220');
        const writer = this.port.writable.getWriter();
        try {
          await writer.write(frame);
        } finally {
          writer.releaseLock();
        }
        return true;
      } catch {
        this.port = null;
        this.openBaudRate = 0;
        return false;
      }
    };

    const next = this.writeChain.then(run, run);
    this.writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  public showIdle(customCfg?: Partial<VfdConfig>): Promise<boolean> {
    this.stopMarquee();
    const cfg: VfdConfig = { ...loadVfdConfig(), ...(customCfg || {}) };
    if (!cfg.enabled && !customCfg) return Promise.resolve(false);

    const rawLine1 = cfg.idleLine1 || 'KETOKO POS';
    const rawLine2 = cfg.idleLine2 || 'SELAMAT DATANG';
    const scroll1 = shouldScrollIdleLine(cfg, 1);
    const scroll2 = shouldScrollIdleLine(cfg, 2);

    this.marqueeStep = 0;
    const initialL1 = getVfdMarqueeFrame(rawLine1, 0, scroll1);
    const initialL2 = getVfdMarqueeFrame(rawLine2, 0, scroll2);
    const firstWrite = this.writeLines(initialL1, initialL2, customCfg?.protocol);

    if (scroll1 || scroll2) {
      const intervalMs = Math.max(180, Math.min(800, Number(cfg.marqueeSpeedMs) || 320));
      const protocol = customCfg?.protocol || cfg.protocol;
      this.marqueeTimer = setInterval(() => {
        if (this.marqueeWriting || !this.port?.writable) return;
        this.marqueeStep += 1;
        this.marqueeWriting = true;
        const l1 = getVfdMarqueeFrame(rawLine1, this.marqueeStep, scroll1);
        const l2 = getVfdMarqueeFrame(rawLine2, this.marqueeStep, scroll2);
        void this.writeLines(l1, l2, protocol).finally(() => {
          this.marqueeWriting = false;
        });
      }, intervalMs);
    }

    return firstWrite;
  }

  public showCart(
    items: Array<{ product_name: string; qty: number; price_applied: number; subtotal_item: number }>,
    grandTotal: number,
    activeItem?: { product_name: string; qty: number; price_applied: number } | null
  ): void {
    const cfg = loadVfdConfig();
    if (!cfg.enabled) return;

    if (!items || items.length === 0) {
      if (Date.now() < this.holdUntil) return;
      void this.showIdle();
      return;
    }

    // New scan cancels marquee & post-payment hold immediately so item + TOTAL stay crystal clear
    this.stopMarquee();
    this.holdUntil = 0;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }

    const focus = activeItem || items[0];
    const rawItemText = sanitizeAscii(`${focus.qty}x ${focus.product_name}`);
    const totalLine = formatVfdKeyVal('TOTAL:', grandTotal);

    if (rawItemText.length <= VFD_COLS) {
      const itemLine = formatVfdLine(rawItemText, 'center');
      void this.writeLines(itemLine, totalLine);
      return;
    }

    // Long product name (>20 chars): show the beginning briefly, then smoothly scroll Line 1
    // while keeping Line 2 (TOTAL Rupiah) 100% static so the price is always crystal clear!
    const firstFrame = rawItemText.slice(0, VFD_COLS);
    void this.writeLines(firstFrame, totalLine);

    const intervalMs = Math.max(180, Math.min(800, Number(cfg.marqueeSpeedMs) || 300));
    const protocol = cfg.protocol;
    let ticks = 0;
    const initialPauseTicks = 3; // ~0.9s pause at start before scrolling
    this.marqueeTimer = setInterval(() => {
      if (this.marqueeWriting || !this.port?.writable) return;
      ticks += 1;
      if (ticks <= initialPauseTicks) return;
      const scrollStep = ticks - initialPauseTicks;
      this.marqueeWriting = true;
      const line1 = getVfdMarqueeFrame(rawItemText, scrollStep, true);
      void this.writeLines(line1, totalLine, protocol).finally(() => {
        this.marqueeWriting = false;
      });
    }, intervalMs);
  }

  public showPaymentPreview(grandTotal: number, cashGiven: number, method: string): void {
    const cfg = loadVfdConfig();
    if (!cfg.enabled) return;

    this.stopMarquee();

    if (method === 'CASH' && cashGiven >= grandTotal && grandTotal > 0) {
      const change = Math.max(0, cashGiven - grandTotal);
      void this.writeLines(formatVfdKeyVal('TUNAI:', cashGiven), formatVfdKeyVal('KEMBALI:', change));
      return;
    }
    const methodLabel =
      method === 'CASH'
        ? 'PEMBAYARAN TUNAI'
        : method === 'TEMPO'
        ? 'TEMPO / BON'
        : `BAYAR VIA ${method}`;
    void this.writeLines(formatVfdKeyVal('TAGIHAN:', grandTotal), formatVfdLine(methodLabel, 'center'));
  }

  public showTransactionSuccess(grandTotal: number, cashGiven: number, changeReturned: number, method: string): void {
    const cfg = loadVfdConfig();
    if (!cfg.enabled) return;

    this.stopMarquee();
    this.holdUntil = Date.now() + 8000;
    if (this.idleTimer) clearTimeout(this.idleTimer);

    if (method === 'CASH') {
      void this.writeLines(
        formatVfdKeyVal('BAYAR:', cashGiven || grandTotal),
        formatVfdKeyVal('KEMBALI:', Math.max(0, changeReturned))
      );
    } else if (method === 'TEMPO') {
      void this.writeLines(formatVfdKeyVal('TOTAL BON:', grandTotal), formatVfdLine('TERIMA KASIH', 'center'));
    } else {
      void this.writeLines(formatVfdKeyVal('LUNAS:', grandTotal), formatVfdLine('TERIMA KASIH', 'center'));
    }

    this.idleTimer = setTimeout(() => {
      this.holdUntil = 0;
      void this.showIdle();
    }, 8000);
  }

  public async runTestSequence(cfgOverride?: Partial<VfdConfig>): Promise<{ success: boolean; message: string }> {
    this.stopMarquee();
    const cfg = { ...loadVfdConfig(), ...(cfgOverride || {}) };
    if (!this.port || !this.port.writable) {
      const conn = await this.connectInteractive(cfg);
      if (!conn.success) return conn;
    } else if (cfg.baudRate && this.openBaudRate !== cfg.baudRate) {
      try {
        await this.openPort(this.port, cfg.baudRate);
      } catch {}
    }

    const ok1 = await this.writeLines(
      formatVfdLine('2x Aqua 600ml', 'center'),
      formatVfdKeyVal('TOTAL:', 7000),
      cfg.protocol
    );
    if (!ok1) {
      return { success: false, message: 'Gagal mengirim data ke Layar VFD. Periksa sambungan kabel USB.' };
    }

    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      void this.showIdle(cfg);
    }, 2800);

    return {
      success: true,
      message: `Tes berhasil dikirim ke VFD (${cfg.protocol}, ${cfg.baudRate} bps)! Menampilkan contoh scan lalu kembali ke teks standby${cfg.marqueeEnabled ? ' (Running Text aktif)' : ''}.`
    };
  }
}

export const vfdDisplay = new VfdDisplayManager();
