import type { Transaction, Customer } from '../types';
import type { PrinterConfig } from '../components/PrinterSettingsModal';
import { db } from '../db';
import { clampEmployeeAllowance, clampEmployeeBalance, getCustomerAfdelingDisplay } from '../utils/customerAccess';
import { buildReceiptRasterEscpos } from './receiptRasterService';

/**
 * Melengkapi data transaksi dengan NIK, Afdeling, dan Sisa Saldo Member dari database lokal
 * apabila transaksi lama / hasil sinkronisasi belum menyimpan snapshot member tersebut.
 */
export async function enrichTransactionMemberData(transaction: Transaction): Promise<Transaction> {
  if (!transaction) return transaction;
  const copy: Transaction = { ...transaction };
  const rawName = (copy.customer_name || '').replace(/^Member #/i, '').trim();
  const hasLookupKey = Boolean(copy.member_id || (rawName && rawName.toUpperCase() !== 'PELANGGAN UMUM'));
  if (!hasLookupKey) return copy;

  const needsLookup =
    copy.member_remaining_balance === undefined ||
    !copy.member_afdeling ||
    !copy.member_code ||
    !copy.customer_name ||
    copy.customer_name.startsWith('Member #');
  if (!needsLookup) return copy;

  try {
    let cust: Customer | undefined;
    if (copy.member_id) {
      cust =
        (await db.customers.get(copy.member_id)) ||
        (await db.customers.where('code').equalsIgnoreCase(copy.member_id).first());
    }
    if (!cust && rawName && rawName.toUpperCase() !== 'PELANGGAN UMUM') {
      cust =
        (await db.customers.where('code').equalsIgnoreCase(rawName).first()) ||
        (await db.customers.where('name').equalsIgnoreCase(rawName).first());
    }
    if (cust) {
      if (!copy.customer_name || copy.customer_name.startsWith('Member #')) {
        copy.customer_name = cust.name;
      }
      if (!copy.member_code && cust.code) {
        copy.member_code = cust.code;
      }
      const afdInfo = getCustomerAfdelingDisplay(cust);
      if (!copy.member_afdeling && afdInfo) {
        copy.member_afdeling = afdInfo.fullLabel;
        copy.member_unit = afdInfo.unit;
      }
      if (
        copy.member_remaining_balance === undefined &&
        (cust.type === 'KARYAWAN' || cust.type === 'MEMBER' || cust.deposit_balance !== undefined)
      ) {
        const maxQuota =
          cust.type === 'KARYAWAN'
            ? clampEmployeeAllowance(cust.monthly_allowance ?? cust.credit_limit)
            : Infinity;
        copy.member_remaining_balance =
          cust.type === 'KARYAWAN'
            ? clampEmployeeBalance(cust.deposit_balance, maxQuota)
            : Number(cust.deposit_balance) || 0;
      }
    }
  } catch {}

  return copy;
}

// Standard ESC/POS Constants from Technical Spec
const ESC = 0x1B;
const GS = 0x1D;
const LF = 0x0A;

export const ESCPOS_CMD = {
  INIT: [ESC, 0x40],                     // Initialize Printer
  ALIGN_CENTER: [ESC, 0x61, 0x01],       // Center Alignment
  ALIGN_LEFT: [ESC, 0x61, 0x00],         // Left Alignment
  ALIGN_RIGHT: [ESC, 0x61, 0x02],        // Right Alignment
  BOLD_ON: [ESC, 0x45, 0x01],            // Emphasized Mode ON
  BOLD_OFF: [ESC, 0x45, 0x00],           // Emphasized Mode OFF
  DOUBLE_HEIGHT: [GS, 0x21, 0x01],       // Double height text
  DOUBLE_WIDTH: [GS, 0x21, 0x10],        // Double width text
  DOUBLE_HW: [GS, 0x21, 0x11],           // Double height + width
  NORMAL_TEXT: [GS, 0x21, 0x00],         // Normal text
  CUT_PAPER: [GS, 0x56, 0x42, 0x00],     // Partial Cut Paper
  FULL_CUT: [GS, 0x56, 0x00],            // Full Cut
  DRAWER_KICK: [ESC, 0x70, 0x00, 0x19, 0xFA] // Kick Cash Drawer
};

export class ESCPOSBuilder {
  private buffer: number[] = [];
  public paperWidth: number;

  constructor(options: { paperWidth?: number } = {}) {
    this.paperWidth = options.paperWidth || 58;
    this.addCommand(ESCPOS_CMD.INIT);
  }

  addCommand(cmd: number[]): this {
    this.buffer.push(...cmd);
    return this;
  }

  addText(text: string): this {
    // Sanitize ke ASCII murni agar printer ESC/POS / Epson TM-U220 tidak mencetak karakter aneh dari UTF-8
    const asciiSafe = String(text ?? '')
      .replace(/[\u00A0\u2000-\u200B]/g, ' ')
      .replace(/[•·]/g, '-')
      .replace(/[–—]/g, '-')
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/[^\x20-\x7E]/g, '');
    const encoder = new TextEncoder();
    const bytes = encoder.encode(asciiSafe);
    for (let i = 0; i < bytes.length; i++) {
      this.buffer.push(bytes[i]);
    }
    return this;
  }

  addLine(text: string = ''): this {
    this.addText(text);
    this.buffer.push(LF);
    return this;
  }

  alignCenter(): this {
    return this.addCommand(ESCPOS_CMD.ALIGN_CENTER);
  }

  alignLeft(): this {
    return this.addCommand(ESCPOS_CMD.ALIGN_LEFT);
  }

  alignRight(): this {
    return this.addCommand(ESCPOS_CMD.ALIGN_RIGHT);
  }

  bold(enable: boolean = true): this {
    return this.addCommand(enable ? ESCPOS_CMD.BOLD_ON : ESCPOS_CMD.BOLD_OFF);
  }

  textSize(size: 'normal' | 'double_h' | 'double_w' | 'double_hw'): this {
    if (size === 'double_hw') return this.addCommand(ESCPOS_CMD.DOUBLE_HW);
    if (size === 'double_h') return this.addCommand(ESCPOS_CMD.DOUBLE_HEIGHT);
    if (size === 'double_w') return this.addCommand(ESCPOS_CMD.DOUBLE_WIDTH);
    return this.addCommand(ESCPOS_CMD.NORMAL_TEXT);
  }

  openDrawer(): this {
    return this.addCommand(ESCPOS_CMD.DRAWER_KICK);
  }

  cut(autoCut = true): this {
    this.addLine().addLine().addLine();
    if (autoCut) {
      this.addCommand(ESCPOS_CMD.CUT_PAPER);
    }
    return this;
  }

  // Centered Raster Bitmap Image Converter for Store Logo
  addRasterImage(width: number, height: number, bitmapData: Uint8Array): this {
    this.alignCenter();
    const widthBytes = Math.ceil(width / 8);
    const xL = widthBytes % 256;
    const xH = Math.floor(widthBytes / 256);
    const yL = height % 256;
    const yH = Math.floor(height / 256);

    // GS v 0 0 xL xH yL yH
    this.addCommand([GS, 0x76, 0x30, 0x00, xL, xH, yL, yH]);
    for (let i = 0; i < bitmapData.length; i++) {
      this.buffer.push(bitmapData[i]);
    }
    this.addLine();
    return this;
  }

  // Native ESC/POS 1D Barcode (Code 128 Subset B) + label kode nota di bawahnya
  addBarcode1D(code: string, is80: boolean): this {
    const clean = String(code || '')
      .replace(/[^\x20-\x7E]/g, '')
      .slice(0, 24);
    if (!clean) return this;
    const modWidth = is80 && clean.length <= 18 ? 2 : 1;
    const payload = [0x7B, 0x42]; // "{B" Code 128 Subset B
    for (let i = 0; i < clean.length; i++) {
      payload.push(clean.charCodeAt(i));
    }
    this.alignCenter()
      .addCommand([GS, 0x68, 48]) // Tinggi barcode 48 dot
      .addCommand([GS, 0x77, modWidth]) // Lebar modul 1-2 dot
      .addCommand([GS, 0x48, 0x00]) // HRI off (cetak *KODE* manual di bawah)
      .addCommand([GS, 0x6B, 73, payload.length, ...payload]) // GS k 73 (Code 128)
      .addLine()
      .addLine(`*${clean}*`);
    return this;
  }

  buildTestPrint(config?: Partial<PrinterConfig>): Uint8Array {
    const width = resolveEscposColumns(config as PrinterConfig);
    const style = config?.receiptStyle || 'modern';
    
    this.alignCenter()
      .textSize('double_hw')
      .bold(true)
      .addLine('KETOKO POS')
      .textSize('normal')
      .bold(false)
      .addLine('Thermal ESC/POS Hardware Ready')
      .addLine('Linux & WebUSB Driver OK')
      .addLine('='.repeat(width))
      .alignLeft()
      .addLine(`Waktu   : ${new Date().toLocaleString('id-ID')}`)
      .addLine(`Kertas  : ${config?.paperWidth === '80mm' ? `80mm (${width} Kolom)` : `58mm (${width} Kolom)`}`)
      .addLine(`Gaya    : ${style.toUpperCase()}`)
      .addLine(`Driver  : ${config?.driverType || 'WEBUSB / SERIAL'}`)
      .addLine('-'.repeat(width))
      .addLine('UJI FORMAT & ANGKA:')
      .addLine(formatRow('1. Minyak Goreng 2L', 'Rp 34.000', width))
      .addLine(formatRow('2. Beras Ramos 5kg', 'Rp 65.000', width))
      .addLine(formatRow('3. Kopi Kapal Api', 'Rp 12.500', width))
      .addLine('-'.repeat(width))
      .bold(true)
      .addLine(formatRow('TOTAL BELANJA', 'Rp 111.500', width))
      .bold(false)
      .addLine('='.repeat(width))
      .alignCenter()
      .addLine('*** TEST CETAK BERHASIL ***')
      .addLine('Printer Beroperasi Normal')
      .cut(config?.autoCut !== false);

    return this.getUint8Array();
  }

  buildConfiguredReceipt(
    transaction: Transaction,
    config: PrinterConfig,
    logoRaster?: { width: number; height: number; data: Uint8Array } | null
  ): Uint8Array {
    const is80 = config.paperWidth === '80mm';
    const width = resolveEscposColumns(config);
    const style = config.receiptStyle || 'classic';
    const eqSep = '='.repeat(width);
    const dashSep = '-'.repeat(width);

    const headerLines = (config.headerText || 'KETOKO POS')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const storeTitle = headerLines[0] || 'KETOKO POS';
    const storeSubLines = headerLines.slice(1);
    const footerLines = (config.footerText || 'Terima kasih atas kunjungan Anda!')
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);

    const dateObj = new Date(transaction.created_at);
    const dateStr = dateObj.toLocaleDateString('id-ID');
    const timeStr = dateObj.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const cashGiven = transaction.cash_given || transaction.grand_total;
    const changeDue = Math.max(0, cashGiven - transaction.grand_total);
    const totalItemCount = transaction.items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    const cleanCustomer =
      (transaction.customer_name || '').replace(/^Member #/i, '').trim() ||
      (transaction.member_id ? `Member #${transaction.member_id}` : '');
    const showRealCustomer = Boolean(cleanCustomer && cleanCustomer.toUpperCase() !== 'PELANGGAN UMUM');
    const queueNo = String(transaction.receipt_number || '001').slice(-3);

    // Logo opsional di atas (hanya jika Tampilkan Logo aktif & user upload logo asli)
    if (logoRaster && logoRaster.data.length > 0) {
      this.addRasterImage(logoRaster.width, logoRaster.height, logoRaster.data);
    }

    // =========================================================================
    // GAYA 1: KLASIK TOKO (SUPERMARKET POS - UPPERCASE & GARIS === / ---)
    // =========================================================================
    if (style === 'classic') {
      const up = (s: string) => String(s || '').toUpperCase();
      this.alignCenter()
        .addLine(eqSep)
        .bold(true);
      for (const l of wrapTextToWidth(up(storeTitle), width)) {
        this.addLine(l);
      }
      this.bold(false);
      for (const sub of storeSubLines) {
        for (const l of wrapTextToWidth(up(sub), width)) {
          this.addLine(l);
        }
      }
      this.addLine(eqSep);

      if (config.showQueueNumber) {
        this.bold(true)
          .addLine(`*** NO. ANTRIAN: ${up(queueNo)} ***`)
          .bold(false)
          .addLine(dashSep);
      }

      this.alignLeft()
        .addLine(formatRow(`NO: ${up(transaction.receipt_number)}`, `(${up(transaction.payment_method)})`, width))
        .addLine(formatRow(`TGL: ${dateStr}`, `JAM: ${timeStr}`, width));

      if (config.showCashier) {
        this.addLine(`KASIR: ${up(transaction.cashier_name || 'KASIR')}`.slice(0, width));
      }
      if (showRealCustomer) {
        this.bold(true).addLine(`PLG: ${up(cleanCustomer)}`.slice(0, width)).bold(false);
      }
      if (transaction.member_code) {
        this.addLine(`NIK: ${up(transaction.member_code)}`.slice(0, width));
      }
      if (transaction.member_afdeling) {
        this.addLine(`AFD: ${up(transaction.member_afdeling.replace(/•/g, '-'))}`.slice(0, width));
      }

      this.addLine(dashSep)
        .bold(true)
        .addLine(formatRow('ITEM BELANJA', 'TOTAL', width))
        .bold(false)
        .addLine(dashSep);

      for (let i = 0; i < transaction.items.length; i++) {
        const item = transaction.items[i];
        this.bold(true);
        for (const prodLine of wrapTextToWidth(`${i + 1}. ${up(item.product_name)}`, width)) {
          this.addLine(prodLine);
        }
        this.bold(false);
        const unitLabel = up((item.unit || 'PCS').trim());
        const qtyPrice = `  ${item.qty} ${unitLabel} X ${up(formatRupiah(item.price_applied))}` + (item.is_wholesale ? ' [G]' : '');
        this.addLine(formatRow(qtyPrice, up(formatRupiah(item.subtotal_item)), width));
      }

      this.addLine(dashSep)
        .addLine(formatRow(`SUBTOTAL (${totalItemCount} ITEM):`, up(formatRupiah(transaction.subtotal)), width));

      if (transaction.discount_amount > 0) {
        this.addLine(formatRow('POTONGAN DISKON:', '-' + up(formatRupiah(transaction.discount_amount)), width));
      }
      if (transaction.tax_amount > 0) {
        const netBase = Math.max(1, transaction.subtotal - (transaction.discount_amount || 0));
        const ratePercent = Math.round((transaction.tax_amount / netBase) * 100);
        this.addLine(formatRow(`PPN (${ratePercent}%):`, up(formatRupiah(transaction.tax_amount)), width));
      }

      this.addLine(dashSep)
        .bold(true)
        .textSize('double_h')
        .addLine(formatRow('TOTAL AKHIR :', up(formatRupiah(transaction.grand_total)), width))
        .textSize('normal')
        .bold(false)
        .addLine(formatRow(`BAYAR (${up(transaction.payment_method)}) :`, up(formatRupiah(cashGiven)), width))
        .bold(true)
        .addLine(
          formatRow(
            transaction.payment_method === 'TEMPO' ? 'SISA PIUTANG :' : 'KEMBALIAN    :',
            up(formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)),
            width
          )
        )
        .bold(false);

      if (transaction.member_remaining_balance !== undefined) {
        this.addLine(dashSep);
        if (transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined) {
          this.addLine(formatRow('SALDO AWAL :', up(formatRupiah(transaction.member_balance_before)), width));
        }
        this.bold(true)
          .addLine(formatRow('SISA SALDO :', up(formatRupiah(transaction.member_remaining_balance)), width))
          .bold(false);
      }

      if (config.showDiscountSaving && transaction.discount_amount > 0) {
        this.addLine(dashSep)
          .alignCenter()
          .bold(true)
          .addLine(`*** ANDA HEMAT: ${up(formatRupiah(transaction.discount_amount))} ***`.slice(0, width))
          .bold(false)
          .alignLeft()
          .addLine(dashSep);
      }

      this.addLine(eqSep).alignCenter();
      for (const fl of footerLines) {
        for (const wrappedFl of wrapTextToWidth(up(fl), width)) {
          this.addLine(wrappedFl);
        }
      }
      if (config.showBarcodeFooter) {
        this.addLine().addBarcode1D(transaction.receipt_number, is80);
      }
      this.cut(config.autoCut);
      return this.getUint8Array();
    }

    // =========================================================================
    // GAYA 2: KOMPAK HEMAT (ECO FAST-FOOD - ULTRA RAPAT 1 BARIS PER ITEM)
    // =========================================================================
    if (style === 'compact') {
      this.alignCenter()
        .bold(true)
        .addLine(`* ${storeTitle} *`.slice(0, width))
        .bold(false);
      const compactMeta = `${dateStr} ${timeStr}${config.showCashier ? ` | ${transaction.cashier_name || 'Kasir'}` : ''}`;
      for (const l of wrapTextToWidth(compactMeta, width)) {
        this.addLine(l);
      }
      this.addLine(`#${transaction.receipt_number}`.slice(0, width));

      if (config.showQueueNumber) {
        this.bold(true).addLine(`ANTRIAN #${queueNo}`).bold(false);
      }
      if (showRealCustomer) {
        const custLine = cleanCustomer + (transaction.member_afdeling ? ` (${transaction.member_afdeling})` : '');
        this.bold(true).addLine(custLine.slice(0, width)).bold(false);
      }

      this.alignLeft().addLine(dashSep);

      for (const item of transaction.items) {
        const amtStr = formatRupiah(item.subtotal_item);
        const unitLabel = (item.unit || 'Pcs').trim();
        const prefix = `${item.qty} ${unitLabel} `;
        const maxName = Math.max(6, width - amtStr.length - prefix.length - 1);
        this.addLine(formatRow(`${prefix}${item.product_name.slice(0, maxName)}`, amtStr, width));
      }

      this.addLine(dashSep)
        .bold(true)
        .addLine(formatRow(`TOTAL (${totalItemCount}):`, formatRupiah(transaction.grand_total), width))
        .bold(false)
        .addLine(formatRow(`Bayar (${transaction.payment_method})`, formatRupiah(cashGiven), width))
        .bold(true)
        .addLine(
          formatRow(
            transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembali',
            formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue),
            width
          )
        )
        .bold(false);

      if (transaction.member_remaining_balance !== undefined) {
        this.addLine(dashSep)
          .bold(true)
          .addLine(formatRow('Sisa Saldo', formatRupiah(transaction.member_remaining_balance), width))
          .bold(false);
      }

      this.addLine(dashSep).alignCenter();
      for (const fl of footerLines) {
        for (const wrappedFl of wrapTextToWidth(fl, width)) {
          this.addLine(wrappedFl);
        }
      }
      if (config.showBarcodeFooter) {
        this.bold(true).addLine(`*${transaction.receipt_number}*`.slice(0, width)).bold(false);
      }
      this.cut(config.autoCut);
      return this.getUint8Array();
    }

    // =========================================================================
    // GAYA 3: DETAIL RINCI (GROSIR & FAKTUR + KOLOM TANDA TANGAN)
    // =========================================================================
    if (style === 'detailed') {
      this.alignCenter()
        .bold(true)
        .textSize('double_h');
      for (const l of wrapTextToWidth(storeTitle.toUpperCase(), width)) {
        this.addLine(l);
      }
      this.textSize('normal').bold(false);
      for (const sub of storeSubLines) {
        for (const l of wrapTextToWidth(sub, width)) {
          this.addLine(l);
        }
      }
      this.bold(true)
        .addLine('[ FAKTUR PENJUALAN GROSIR & RETAIL ]'.slice(0, width))
        .bold(false)
        .addLine(eqSep);

      this.alignLeft()
        .addLine(formatRow('No. Faktur:', transaction.receipt_number, width))
        .addLine(formatRow('Waktu Trx:', `${dateStr} ${timeStr}`, width));
      if (config.showCashier) {
        this.addLine(formatRow('Kasir:', transaction.cashier_name || 'Kasir', width));
      }
      if (showRealCustomer) {
        this.bold(true).addLine(formatRow('Pelanggan:', cleanCustomer, width)).bold(false);
      }
      if (transaction.member_code) {
        this.addLine(formatRow('NIK:', transaction.member_code, width));
      }
      if (transaction.member_afdeling) {
        this.addLine(formatRow('Afdeling:', transaction.member_afdeling.replace(/•/g, '-'), width));
      }

      this.addLine(dashSep)
        .bold(true)
        .addLine(formatRow('ITEM / HARGA', 'SUBTOTAL', width))
        .bold(false)
        .addLine(dashSep);

      for (let i = 0; i < transaction.items.length; i++) {
        const item = transaction.items[i];
        this.bold(true);
        for (const prodLine of wrapTextToWidth(`${i + 1}. ${item.product_name}`, width)) {
          this.addLine(prodLine);
        }
        this.bold(false);
        const unitLabel = (item.unit || 'Pcs').trim();
        const qtyPrice = `   ${item.qty} ${unitLabel} x @ ${formatRupiah(item.price_applied)}` + (item.is_wholesale ? ' [G]' : '');
        this.addLine(formatRow(qtyPrice, formatRupiah(item.subtotal_item), width));
      }

      this.addLine(dashSep)
        .addLine(formatRow(`Subtotal (${totalItemCount} Item):`, formatRupiah(transaction.subtotal), width));
      if (transaction.tax_amount > 0) {
        this.addLine(formatRow('PPN / Pajak:', formatRupiah(transaction.tax_amount), width));
      }
      if (transaction.discount_amount > 0) {
        this.addLine(formatRow('Total Potongan Promo:', '-' + formatRupiah(transaction.discount_amount), width));
      }

      this.addLine(eqSep)
        .bold(true)
        .textSize('double_h')
        .addLine(formatRow('TOTAL FAKTUR:', formatRupiah(transaction.grand_total), width))
        .textSize('normal')
        .bold(false)
        .addLine(eqSep)
        .addLine(formatRow(`Bayar (${transaction.payment_method}):`, formatRupiah(cashGiven), width))
        .bold(true)
        .addLine(
          formatRow(
            transaction.payment_method === 'TEMPO' ? 'Sisa Piutang:' : 'Kembalian:',
            formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue),
            width
          )
        )
        .bold(false);

      if (transaction.member_remaining_balance !== undefined) {
        this.addLine(dashSep);
        if (transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined) {
          this.addLine(formatRow('Saldo Awal:', formatRupiah(transaction.member_balance_before), width));
        }
        this.bold(true)
          .addLine(formatRow('Sisa Saldo Member:', formatRupiah(transaction.member_remaining_balance), width))
          .bold(false);
      }

      // Kolom Tanda Tangan (Kasir & Penerima)
      const half = Math.floor(width / 2);
      const padCenter = (txt: string, w: number) => {
        const s = txt.slice(0, w);
        const leftPad = Math.max(0, Math.floor((w - s.length) / 2));
        const rightPad = Math.max(0, w - s.length - leftPad);
        return ' '.repeat(leftPad) + s + ' '.repeat(rightPad);
      };
      const kasirLabel = `(${(transaction.cashier_name || 'Kasir').slice(0, half - 4)})`;
      const penerimaLabel = `( ${'.'.repeat(Math.max(6, half - 8))} )`;
      this.addLine(dashSep)
        .addLine(padCenter('Kasir Toko,', half) + padCenter('Penerima,', width - half))
        .addLine()
        .addLine()
        .addLine(padCenter(kasirLabel, half) + padCenter(penerimaLabel, width - half))
        .addLine(dashSep);

      this.alignCenter();
      for (const fl of footerLines) {
        for (const wrappedFl of wrapTextToWidth(fl, width)) {
          this.addLine(wrappedFl);
        }
      }
      if (config.showBarcodeFooter) {
        this.addLine().addBarcode1D(transaction.receipt_number, is80);
      }
      this.cut(config.autoCut);
      return this.getUint8Array();
    }

    // =========================================================================
    // GAYA 4: MODERN BERSIH (CAFE & BOUTIQUE - OFFICIAL RECEIPT & BLOK TOTAL)
    // =========================================================================
    this.alignCenter()
      .bold(true)
      .addLine('[ OFFICIAL RECEIPT ]')
      .textSize('double_h');
    for (const l of wrapTextToWidth(storeTitle, width)) {
      this.addLine(l);
    }
    this.textSize('normal').bold(false);
    for (const sub of storeSubLines) {
      for (const l of wrapTextToWidth(sub, width)) {
        this.addLine(l);
      }
    }

    if (config.showQueueNumber) {
      this.bold(true).addLine(`*** ORDER QUEUE: #${queueNo} ***`).bold(false);
    }

    this.addLine(eqSep)
      .alignLeft()
      .addLine(formatRow(`TRX: #${transaction.receipt_number}`, timeStr, width))
      .addLine(
        formatRow(
          `Tgl: ${dateStr}`,
          config.showCashier ? `Kasir: ${(transaction.cashier_name || 'Kasir').slice(0, 14)}` : transaction.payment_method,
          width
        )
      );

    if (showRealCustomer) {
      this.bold(true).addLine(`Plg: ${cleanCustomer}`.slice(0, width)).bold(false);
    }
    if (transaction.member_code) {
      this.addLine(`NIK: ${transaction.member_code}`.slice(0, width));
    }
    if (transaction.member_afdeling) {
      this.addLine(`Afd: ${transaction.member_afdeling.replace(/•/g, '-')}`.slice(0, width));
    }

    this.addLine(dashSep);

    // Format item Modern (Nama + Subtotal di baris 1, Qty x @ Harga di baris 2)
    for (const item of transaction.items) {
      const subStr = formatRupiah(item.subtotal_item);
      const nameLines = wrapTextToWidth(item.product_name, Math.max(10, width - subStr.length - 1));
      this.bold(true);
      this.addLine(formatRow(nameLines[0] || item.product_name, subStr, width));
      for (let k = 1; k < nameLines.length; k++) {
        this.addLine(nameLines[k]);
      }
      this.bold(false);
      const unitLabel = (item.unit || 'Pcs').trim();
      const qtyLine = `  ${item.qty} ${unitLabel} x @ ${formatRupiah(item.price_applied)}` + (item.is_wholesale ? ' [Grosir]' : '');
      this.addLine(qtyLine.slice(0, width));
    }

    this.addLine(dashSep)
      .addLine(formatRow(`Subtotal (${totalItemCount} Item)`, formatRupiah(transaction.subtotal), width));

    if (transaction.discount_amount > 0) {
      this.addLine(formatRow('Diskon Promo', '-' + formatRupiah(transaction.discount_amount), width));
    }
    if (transaction.tax_amount > 0) {
      this.addLine(formatRow('PPN', formatRupiah(transaction.tax_amount), width));
    }

    this.addLine(eqSep)
      .bold(true)
      .textSize('double_h')
      .addLine(formatRow('TOTAL BAYAR', formatRupiah(transaction.grand_total), width))
      .textSize('normal')
      .bold(false)
      .addLine(eqSep)
      .addLine(formatRow(`Bayar (${transaction.payment_method})`, formatRupiah(cashGiven), width))
      .bold(true)
      .addLine(
        formatRow(
          transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembalian',
          formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue),
          width
        )
      )
      .bold(false);

    if (transaction.member_remaining_balance !== undefined) {
      this.addLine(dashSep);
      if (transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined) {
        this.addLine(formatRow('Saldo Awal', formatRupiah(transaction.member_balance_before), width));
      }
      this.bold(true)
        .addLine(formatRow('Sisa Saldo Member', formatRupiah(transaction.member_remaining_balance), width))
        .bold(false);
    }

    if (config.showDiscountSaving && transaction.discount_amount > 0) {
      this.alignCenter()
        .bold(true)
        .addLine(`* Anda Berhasil Hemat ${formatRupiah(transaction.discount_amount)}! *`.slice(0, width))
        .bold(false)
        .alignLeft();
    }

    this.addLine(dashSep).alignCenter();
    for (const fl of footerLines) {
      for (const wrappedFl of wrapTextToWidth(fl, width)) {
        this.addLine(wrappedFl);
      }
    }
    if (config.showBarcodeFooter) {
      this.addLine().addBarcode1D(transaction.receipt_number, is80);
    }
    this.cut(config.autoCut);

    return this.getUint8Array();
  }

  getUint8Array(): Uint8Array {
    return new Uint8Array(this.buffer);
  }
}

// Konversi kalibrasi paperWidth & printableWidthMm di Pengaturan Printer menjadi jumlah kolom karakter ESC/POS
function resolveEscposColumns(config?: Partial<PrinterConfig>): number {
  const is80 = config?.paperWidth === '80mm';
  const mm = Number(config?.printableWidthMm) || 0;
  if (is80) {
    if (mm > 0 && mm <= 68) return 42; // Aman Rapat (76mm / TM-U220 / TM-T82 72mm)
    return 48; // Standar Penuh 80mm Thermal (576-dot = 48 kolom full kiri-kanan)
  }
  if (mm > 0 && mm <= 42) return 30;
  return 32; // Standar Penuh 58mm Thermal (384-dot = 32 kolom)
}

// Konversi logo URL/DataURL menjadi bitmap raster 1-bit ESC/POS (GS v 0) bila Tampilkan Logo diaktifkan
async function loadLogoBitmapForEscpos(
  logoUrl: string,
  maxWidthDots: number
): Promise<{ width: number; height: number; data: Uint8Array } | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  if (!logoUrl || /images\.unsplash\.com/i.test(logoUrl)) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 2000);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      clearTimeout(timer);
      try {
        const maxH = 120;
        const scale = Math.min(1, maxWidthDots / Math.max(1, img.width), maxH / Math.max(1, img.height));
        const w = Math.max(8, Math.floor((img.width * scale) / 8) * 8);
        const h = Math.max(8, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve(null);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h).data;
        const widthBytes = w / 8;
        const out = new Uint8Array(widthBytes * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const idx = (y * w + x) * 4;
            const lum = 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
            if (pixels[idx + 3] > 128 && lum < 165) {
              out[y * widthBytes + (x >> 3)] |= 0x80 >> (x & 7);
            }
          }
        }
        resolve({ width: w, height: h, data: out });
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = logoUrl;
  });
}

// Helper word-wrap agar teks header/nama barang/footer tidak terpotong tengah kata pada kertas 58mm (32 kolom)
function wrapTextToWidth(text: string, width = 32): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [''];
  if (clean.length <= width) return [clean];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word.length > width ? word.slice(0, width) : word;
    } else if (current.length + 1 + word.length <= width) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word.length > width ? word.slice(0, width) : word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Formatter helper for receipt printing (strictly <= 32 chars for 58mm printer, <= 48 for 80mm, never wraps nominal Rp)
export function formatRow(left: string, right: string, width = 32): string {
  const cleanRight = String(right || '');
  const maxLeftLen = Math.max(1, width - cleanRight.length - 1);
  const cleanLeft = String(left || '').length > maxLeftLen
    ? String(left || '').slice(0, maxLeftLen)
    : String(left || '');
  const spaces = Math.max(1, width - cleanLeft.length - cleanRight.length);
  return cleanLeft + ' '.repeat(spaces) + cleanRight;
}

export function formatRupiah(num: number): string {
  const n = Math.round(Number(num) || 0);
  const sign = n < 0 ? '-' : '';
  return sign + 'Rp ' + Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function formatNominalDots(val: string | number | undefined | null): string {
  if (val === undefined || val === null || val === '') return '';
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return '';
  return String(parseInt(digits, 10) || 0).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function parseNominalDots(val: string | number | undefined | null): number {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') return isNaN(val) ? 0 : Math.round(val);
  const digits = String(val).replace(/\D/g, '');
  if (!digits) return 0;
  return parseInt(digits, 10) || 0;
}

let cachedUsbDevice: any = null;

/**
 * Direct WebUSB Printer Driver (Windows WinUSB / Linux / Chromium / Edge)
 * Supports Xprinter, Epson, POS-58, POS-80, Panda, Sunmi, VSC, Eppos, Iware
 * Otomatis fallback ke Windows Thermal Spooler full-width jika port USB dikunci oleh driver Windows (usbprint.sys)
 */
export async function printToWebUSB(
  data: Uint8Array,
  forceNewDevice = false,
  fallbackTransaction?: Transaction,
  fallbackConfig?: PrinterConfig
): Promise<{ success: boolean; message: string }> {
  try {
    if (!('usb' in navigator)) {
      if (fallbackTransaction && fallbackConfig) {
        return await printThermalReceiptSpooler(fallbackTransaction, fallbackConfig);
      }
      return await printRawBufferViaSpooler(data, fallbackConfig?.paperWidth || '58mm');
    }

    let device: any = !forceNewDevice ? cachedUsbDevice : null;
    if (!device && !forceNewDevice && typeof (navigator as any).usb.getDevices === 'function') {
      try {
        const permitted = await (navigator as any).usb.getDevices();
        if (permitted && permitted.length > 0) {
          device = permitted[0];
        }
      } catch {}
    }

    if (!device) {
      // @ts-ignore
      device = await navigator.usb.requestDevice({ filters: [] });
    }

    cachedUsbDevice = device;
    await device.open();

    if (device.configuration === null) {
      await device.selectConfiguration(1);
    }

    // Find printer interface and bulk OUT endpoint
    let targetInterfaceNumber = 0;
    let targetEndpointNumber = 1;
    let foundOutEndpoint = false;

    for (const iface of device.configuration?.interfaces || []) {
      for (const alt of iface.alternates || []) {
        for (const ep of alt.endpoints || []) {
          if (ep.direction === 'out' && ep.type === 'bulk') {
            targetInterfaceNumber = iface.interfaceNumber;
            targetEndpointNumber = ep.endpointNumber;
            foundOutEndpoint = true;
            break;
          }
        }
        if (foundOutEndpoint) break;
      }
      if (foundOutEndpoint) break;
    }

    await device.claimInterface(targetInterfaceNumber);
    await device.transferOut(targetEndpointNumber, data);
    await device.close();

    return { 
      success: true, 
      message: `Berhasil mencetak ke ${device.productName || 'USB Printer'} via WebUSB!` 
    };
  } catch (err: any) {
    if (err.name === 'NotFoundError') {
      return { success: false, message: 'Pemilihan printer USB dibatalkan oleh pengguna.' };
    }
    const msg = String(err.message || '').toLowerCase();
    // Di Windows 10/11, driver bawaan Windows (POS-58 / POS-80 / usbprint.sys) mengunci interface USB.
    // Otomatis alihkan ke Windows Thermal Spooler Full-Width (58mm/80mm) agar struk tercetak rapi tanpa terpotong!
    if (
      err.name === 'NetworkError' ||
      err.name === 'SecurityError' ||
      msg.includes('claim interface') ||
      msg.includes('access denied') ||
      msg.includes('unable to claim')
    ) {
      if (fallbackTransaction && fallbackConfig) {
        return await printThermalReceiptSpooler(fallbackTransaction, fallbackConfig);
      }
      return await printRawBufferViaSpooler(data, fallbackConfig?.paperWidth || '58mm');
    }
    return { 
      success: false, 
      message: 'Gagal terhubung via WebUSB: ' + (err.message || 'Perangkat tidak merespons') 
    };
  }
}

/**
 * Web Serial API Driver (Linux /dev/ttyUSB0, /dev/rfcomm0, Windows COM Bluetooth SPP)
 */
export async function printToWebSerial(data: Uint8Array, baudRate = 9600, forceNewPort = false): Promise<{ success: boolean; message: string }> {
  try {
    if (!('serial' in navigator)) {
      return { 
        success: false, 
        message: 'Web Serial API tidak didukung di browser ini. Gunakan Google Chrome atau Edge.' 
      };
    }
    let port: any = null;
    if (!forceNewPort && typeof (navigator as any).serial.getPorts === 'function') {
      const ports = await (navigator as any).serial.getPorts();
      if (ports && ports.length > 0) {
        port = ports[0];
      }
    }
    if (!port) {
      // @ts-ignore
      port = await navigator.serial.requestPort();
    }
    if (!port.readable && !port.writable) {
      await port.open({ baudRate });
    }
    const writer = port.writable.getWriter();
    await writer.write(data);
    writer.releaseLock();
    await new Promise((r) => setTimeout(r, 100));
    await port.close().catch(() => {});
    return { success: true, message: 'Berhasil mencetak via Port Serial / Bluetooth SPP!' };
  } catch (err: any) {
    if (err.name === 'NotFoundError') {
      return { success: false, message: 'Pemilihan port serial dibatalkan.' };
    }
    return { success: false, message: err.message || 'Gagal terhubung ke Serial Printer' };
  }
}

/**
 * Daftar Lengkap UUID Service Printer Bluetooth POS (BLE / ESC-POS)
 * Mencakup Eppos, VSC, Panda, Iware, Xprinter, RPP02N, BellaV, Goojprt, Zjiang, Cashino, Sunmi, MPT-II
 */
export const BLUETOOTH_PRINTER_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard BLE POS Printer (0x18F0)
  '0000ff00-0000-1000-8000-00805f9b34fb', // Eppos / VSC / Panda / Zjiang / Iware (0xFF00)
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC / Microchip Transparent UART
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Xprinter / Star / Custom BLE
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / Transparent UART (0xFFE0)
  '0000ffe5-0000-1000-8000-00805f9b34fb', // BLE UART Printer (0xFFE5)
  '0000fee7-0000-1000-8000-00805f9b34fb', // WeChat / Chinese BLE Printer (0xFEE7)
  '0000ae30-0000-1000-8000-00805f9b34fb', // JieLi BLE Thermal Printer (0xAE30)
  '0000ae00-0000-1000-8000-00805f9b34fb', // JieLi BLE Series (0xAE00)
  '0000fff0-0000-1000-8000-00805f9b34fb', // Custom BLE Thermal Printer (0xFFF0)
  '00001101-0000-1000-8000-00805f9b34fb', // SPP over GATT (0x1101)
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART Service (NUS)
  '00001800-0000-1000-8000-00805f9b34fb',
  '00001801-0000-1000-8000-00805f9b34fb',
  '0000180a-0000-1000-8000-00805f9b34fb'
];

let cachedBluetoothDevice: any = null;
let cachedBluetoothWriteChar: any = null;

export function getBluetoothPrinterStatus(): { connected: boolean; deviceName: string | null } {
  const savedName = typeof localStorage !== 'undefined' ? localStorage.getItem('ketoko_bt_printer_name') : null;
  const isConnected = Boolean(cachedBluetoothDevice && cachedBluetoothDevice.gatt?.connected && cachedBluetoothWriteChar);
  return {
    connected: isConnected,
    deviceName: cachedBluetoothDevice?.name || savedName || null
  };
}

export function disconnectBluetoothPrinter(): void {
  try {
    if (cachedBluetoothDevice?.gatt?.connected) {
      cachedBluetoothDevice.gatt.disconnect();
    }
  } catch {}
  cachedBluetoothDevice = null;
  cachedBluetoothWriteChar = null;
}

async function resolveWriteCharacteristic(server: any): Promise<any> {
  const IgnoredGenericServices = new Set([
    '00001800-0000-1000-8000-00805f9b34fb',
    '00001801-0000-1000-8000-00805f9b34fb',
    '0000180a-0000-1000-8000-00805f9b34fb'
  ]);

  let services: any[] = [];
  try {
    services = await server.getPrimaryServices();
  } catch {
    services = [];
  }

  // Jika getPrimaryServices() kosong, coba satu per satu dari daftar UUID printer
  if (!services || services.length === 0) {
    for (const uuid of BLUETOOTH_PRINTER_SERVICES) {
      try {
        const s = await server.getPrimaryService(uuid);
        if (s) services.push(s);
      } catch {}
    }
  }

  let fallbackChar: any = null;

  for (const service of services) {
    const serviceUuid = String(service.uuid || '').toLowerCase();
    const isGeneric = IgnoredGenericServices.has(serviceUuid);
    try {
      const chars = await service.getCharacteristics();
      for (const c of chars) {
        if (c.properties?.writeWithoutResponse || c.properties?.write) {
          if (!isGeneric) {
            return c;
          }
          if (!fallbackChar) {
            fallbackChar = c;
          }
        }
      }
    } catch {}
  }

  return fallbackChar;
}

/**
 * Cari & Hubungkan Printer Bluetooth (Bisa dipanggil langsung dari Pengaturan Printer atau saat Cetak)
 */
export async function connectBluetoothPrinter(forceNewDevice = true): Promise<{
  success: boolean;
  deviceName?: string;
  message: string;
}> {
  try {
    if (!('bluetooth' in navigator)) {
      return {
        success: false,
        message: 'Web Bluetooth tidak didukung di browser ini. Gunakan Google Chrome / Edge (pastikan HTTPS atau localhost & Bluetooth menyala).'
      };
    }

    // 1. Gunakan koneksi aktif jika sudah terhubung dan tidak diminta ganti perangkat
    if (!forceNewDevice && cachedBluetoothDevice?.gatt?.connected && cachedBluetoothWriteChar) {
      const name = cachedBluetoothDevice.name || 'Printer Bluetooth POS';
      return {
        success: true,
        deviceName: name,
        message: `Terhubung ke ${name}`
      };
    }

    let device = !forceNewDevice ? cachedBluetoothDevice : null;

    // 2. Coba ambil dari daftar perangkat yang sudah diizinkan sebelumnya di browser
    if (!device && !forceNewDevice && typeof (navigator as any).bluetooth.getDevices === 'function') {
      try {
        const permitted = await (navigator as any).bluetooth.getDevices();
        if (permitted && permitted.length > 0) {
          const savedName = localStorage.getItem('ketoko_bt_printer_name');
          device = (savedName && permitted.find((d: any) => d.name === savedName)) || permitted[0];
        }
      } catch {}
    }

    // 3. Jika belum ada perangkat, buka dialog pemilihan Bluetooth
    if (!device) {
      // @ts-ignore
      device = await navigator.bluetooth.requestDevice({
        acceptAllDevices: true,
        optionalServices: BLUETOOTH_PRINTER_SERVICES
      });
    }

    if (!device) {
      return { success: false, message: 'Perangkat Bluetooth tidak dipilih.' };
    }

    device.addEventListener?.('gattserverdisconnected', () => {
      cachedBluetoothWriteChar = null;
    });

    const server = await device.gatt?.connect();
    if (!server) {
      throw new Error('Gagal menghubungkan ke Bluetooth GATT Server. Pastikan printer menyala & tidak sedang terhubung ke HP/komputer lain.');
    }

    const writeChar = await resolveWriteCharacteristic(server);
    if (!writeChar) {
      throw new Error(
        'Karakteristik cetak BLE tidak ditemukan pada perangkat ini. Jika printer menggunakan Bluetooth Classic (SPP/COM), gunakan tombol "Konek via Bluetooth SPP / Serial" di bawah.'
      );
    }

    cachedBluetoothDevice = device;
    cachedBluetoothWriteChar = writeChar;
    const devName = device.name || 'Printer Bluetooth POS';
    try {
      localStorage.setItem('ketoko_bt_printer_name', devName);
    } catch {}

    return {
      success: true,
      deviceName: devName,
      message: `Berhasil terhubung ke printer "${devName}"!`
    };
  } catch (err: any) {
    if (err.name === 'NotFoundError') {
      return { success: false, message: 'Pencarian printer Bluetooth dibatalkan.' };
    }
    return {
      success: false,
      message: err.message || 'Gagal menghubungkan ke printer Bluetooth.'
    };
  }
}

async function writeBleChunkSafe(writeChar: any, chunk: Uint8Array): Promise<void> {
  if (writeChar.properties?.writeWithoutResponse && typeof writeChar.writeValueWithoutResponse === 'function') {
    await writeChar.writeValueWithoutResponse(chunk);
  } else if (typeof writeChar.writeValueWithResponse === 'function') {
    await writeChar.writeValueWithResponse(chunk);
  } else {
    await writeChar.writeValue(chunk);
  }
}

/**
 * Web Bluetooth POS Printer Driver (BLE / ESCPOS)
 */
export async function printToWebBluetooth(data: Uint8Array): Promise<{ success: boolean; message: string }> {
  try {
    // Pastikan terhubung (gunakan koneksi tersimpan atau minta pairing jika belum)
    if (!cachedBluetoothDevice?.gatt?.connected || !cachedBluetoothWriteChar) {
      const conn = await connectBluetoothPrinter(false);
      if (!conn.success || !cachedBluetoothWriteChar) {
        return { success: false, message: conn.message };
      }
    }

    const writeChar = cachedBluetoothWriteChar;
    const deviceName = cachedBluetoothDevice?.name || localStorage.getItem('ketoko_bt_printer_name') || 'Bluetooth Printer';

    // Kirim per 100 byte dengan jeda 15ms agar buffer UART printer thermal 58mm/80mm tidak penuh/putus
    const chunkSize = 100;
    for (let i = 0; i < data.length; i += chunkSize) {
      const chunk = data.slice(i, i + chunkSize);
      try {
        await writeBleChunkSafe(writeChar, chunk);
      } catch {
        // Fallback otomatis ke paket 20 byte untuk printer BLE generasi lama (MTU 23)
        for (let j = 0; j < chunk.length; j += 20) {
          const miniChunk = chunk.slice(j, j + 20);
          await writeBleChunkSafe(writeChar, miniChunk);
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      if (i + chunkSize < data.length) {
        await new Promise((r) => setTimeout(r, 15));
      }
    }

    // Beri waktu buffer printer menyelesaikan cetak baris terakhir (jangan langsung disconnect)
    await new Promise((r) => setTimeout(r, 120));

    return { success: true, message: `Berhasil mencetak ke ${deviceName}!` };
  } catch (err: any) {
    // Jika koneksi terputus di tengah jalan, reset karakteristik agar percobaan berikutnya auto-reconnect
    cachedBluetoothWriteChar = null;
    if (err.name === 'NotFoundError') {
      return { success: false, message: 'Pemilihan Bluetooth dibatalkan.' };
    }
    return { success: false, message: err.message || 'Gagal cetak via Bluetooth' };
  }
}

/**
 * Cetak HTML terisolasi lewat Hidden Iframe (untuk Windows Spooler POS-58 / POS-80 / CUPS)
 * Hanya mencetak struk thermal 58mm/80mm tanpa ikut mencetak tampilan layar kasir web
 */
function printHtmlInIsolatedFrame(html: string): void {
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document || iframe.contentDocument;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
  }
  setTimeout(() => {
    try {
      iframe.remove();
    } catch {}
  }, 25000);
}

/**
 * Konversi raw byte ESC/POS menjadi cetakan Windows Thermal Spooler (58mm/80mm)
 */
export async function printRawBufferViaSpooler(
  data: Uint8Array,
  paperWidth: '58mm' | '80mm' = '58mm'
): Promise<{ success: boolean; message: string }> {
  try {
    let savedWidth: '58mm' | '80mm' = paperWidth;
    try {
      const saved = localStorage.getItem('ketoko_printer_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.paperWidth === '80mm') savedWidth = '80mm';
      }
    } catch {}

    // Bersihkan byte kontrol ESC/POS menjadi teks murni baris-per-baris
    const cleanBytes: number[] = [];
    for (let i = 0; i < data.length; i++) {
      const b = data[i];
      if (b === 0x1B) {
        const next = data[i + 1];
        if (next === 0x40) { i += 1; continue; }
        if (next === 0x61 || next === 0x45) { i += 2; continue; }
        if (next === 0x70) { i += 4; continue; }
        i += 1;
        continue;
      }
      if (b === 0x1D) {
        const next = data[i + 1];
        if (next === 0x21) { i += 2; continue; }
        if (next === 0x56) { i += (data[i + 2] === 0x42 ? 3 : 2); continue; }
        i += 1;
        continue;
      }
      if (b === 0x0A || b === 0x0D || (b >= 32 && b <= 126) || b >= 160) {
        cleanBytes.push(b);
      }
    }

    const text = new TextDecoder().decode(new Uint8Array(cleanBytes)).trim();
    const is80 = savedWidth === '80mm';
    let printWidthMm = is80 ? 72 : 43.5;
    try {
      const saved = localStorage.getItem('ketoko_printer_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.printableWidthMm && Number(parsed.printableWidthMm) >= 38) {
          printWidthMm = Number(parsed.printableWidthMm);
        }
      }
    } catch {}
    const escaped = text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Struk Thermal POS</title>
  <style>
    @page {
      size: ${is80 ? '80mm' : '58mm'} auto;
      margin: 0mm !important;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html {
      margin: 0 !important;
      padding: 0 !important;
      background: #fff;
    }
    body {
      width: ${printWidthMm}mm !important;
      max-width: ${printWidthMm}mm !important;
      margin: 0 !important;
      padding: 1mm 0.5mm 4mm 0.5mm !important;
      font-family: 'Courier New', Courier, monospace;
      font-size: ${is80 ? '12px' : '10.5px'};
      line-height: 1.25;
      color: #000000;
      background: #ffffff;
      font-weight: 700;
      overflow: hidden;
      -webkit-font-smoothing: none;
      text-rendering: optimizeSpeed;
    }
    pre {
      width: 100%;
      font-family: inherit;
      font-size: inherit;
      letter-spacing: ${is80 ? '0px' : '-0.2px'};
      white-space: pre-wrap;
      overflow-wrap: break-word;
    }
  </style>
</head>
<body>
  <pre>${escaped}</pre>
  <script>
    window.onload = function() {
      setTimeout(function() { window.print(); }, 150);
    };
  </script>
</body>
</html>`;

    printHtmlInIsolatedFrame(html);
    return {
      success: true,
      message: `Mencetak struk thermal (${savedWidth}) melalui Driver Printer Windows / OS Spooler!`
    };
  } catch (err: any) {
    return { success: false, message: err.message || 'Gagal mencetak ke Windows Thermal Spooler' };
  }
}

function escapeReceiptHtml(val: any): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildReceiptBarcodeSvg(code: string, is80: boolean): string {
  // Deterministic crisp 1D bar pattern visual for thermal receipt footer
  const bars: number[] = [3, 1, 2, 2, 1, 3, 2, 1, 4, 1, 2, 3, 1, 2, 2, 3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 3, 1, 2, 3];
  const str = String(code || 'TRX');
  for (let i = 0; i < Math.min(12, str.length); i++) {
    bars.push((str.charCodeAt(i) % 3) + 1);
    bars.push(((str.charCodeAt(i) >> 2) % 2) + 1);
  }
  let x = 0;
  const rects: string[] = [];
  for (let i = 0; i < bars.length; i++) {
    const w = bars[i];
    if (i % 2 === 0) {
      rects.push(`<rect x="${x}" y="0" width="${w}" height="24" fill="#000" />`);
    }
    x += w;
  }
  const svgWidth = is80 ? '48mm' : '34mm';
  return `<div class="center" style="margin-top:4px;">
    <svg viewBox="0 0 ${x} 24" shape-rendering="crispEdges" style="width:${svgWidth};height:22px;display:block;margin:0 auto;">${rects.join('')}</svg>
    <div style="font-size:${is80 ? '10px' : '9px'};font-weight:700;letter-spacing:0.5px;margin-top:2px;">*${escapeReceiptHtml(code)}*</div>
  </div>`;
}

/**
 * Kirim RAW ESC/POS langsung ke Windows Printer Spooler di PC Server LAN (/api/lan/print-raw)
 * Menggunakan font hardware asli mesin printer (persis iPos 5: tajam, 0 garis putih hilang, 0 pop-up, otomatis sharing ke PC Client!)
 */
async function tryPrintRawViaLanServer(rawBytes: Uint8Array): Promise<{ success: boolean; message: string } | null> {
  if (typeof window === 'undefined') return null;
  let baseUrl = '';
  try {
    if (window.location.port === '5858') {
      baseUrl = window.location.origin;
    } else {
      const savedLan = localStorage.getItem('ketoko_lan_config');
      if (savedLan) {
        const parsed = JSON.parse(savedLan);
        if ((parsed.mode === 'CLIENT' || parsed.mode === 'SERVER') && parsed.serverUrl) {
          baseUrl = String(parsed.serverUrl).replace(/\/+$/, '');
        }
      }
    }
  } catch {}
  if (!baseUrl) return null;

  try {
    const chunks: string[] = [];
    const CHUNK = 8192;
    for (let i = 0; i < rawBytes.length; i += CHUNK) {
      const slice = rawBytes.subarray(i, i + CHUNK);
      let s = '';
      for (let j = 0; j < slice.length; j++) s += String.fromCharCode(slice[j]);
      chunks.push(s);
    }
    const base64 = btoa(chunks.join(''));
    const controller = new AbortController();
    const tid = setTimeout(() => controller.abort(), 15000);
    const res = await fetch(`${baseUrl}/api/lan/print-raw`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64 }),
      signal: controller.signal
    });
    clearTimeout(tid);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.status === 'success') {
      return {
        success: true,
        message: `Struk RAW tercetak persis Preview ke "${data.printer || 'Default Printer'}" (0 Garis Putus & Tanpa Pop-up)!`
      };
    }
  } catch {}
  return null;
}

/**
 * Cetak Struk Kasir Thermal 58mm/80mm via Driver Printer Windows (POS-58 / POS-80 / Epson / Xprinter)
 * Presisi sesuai lebar elemen pemanas printhead (default 45mm pada kertas 58mm, rata kiri margin 0 agar kanan tidak pernah terpotong)
 * serta mendukung penuh 4 gaya desain di Pengaturan Printer: classic, modern, detailed, dan compact.
 */
export async function printThermalReceiptSpooler(
  rawTransaction: Transaction,
  config: PrinterConfig
): Promise<{ success: boolean; message: string }> {
  try {
    const transaction = await enrichTransactionMemberData(rawTransaction);

    // Prioritas #1 saat berjalan lewat Server LAN (:5858): kirim RAW ESC/POS langsung ke Windows Spooler
    // Mode default GRAPHIC_PREVIEW menggambar 100% persis Live Preview (box hitam TOTAL BAYAR, QR/Barcode, border, 576-dot penuh)
    // ke raster 1-bit GS v 0 sehingga 0 garis putih putus, 0 pop-up, dan otomatis sharing ke PC Client!
    try {
      let rawBytes: Uint8Array | null = null;
      if (config.rawPrintMode !== 'TEXT_ONLY') {
        rawBytes = await buildReceiptRasterEscpos(transaction, config);
      }
      if (!rawBytes) {
        const logoRaster =
          config.showLogo && config.logoUrl
            ? await loadLogoBitmapForEscpos(config.logoUrl, config.paperWidth === '80mm' ? 280 : 192)
            : null;
        const builder = new ESCPOSBuilder({ paperWidth: config.paperWidth === '80mm' ? 80 : 58 });
        rawBytes = builder.buildConfiguredReceipt(transaction, config, logoRaster);
      }
      const rawRes = await tryPrintRawViaLanServer(rawBytes);
      if (rawRes && rawRes.success) {
        return rawRes;
      }
    } catch {}
    const is80 = config.paperWidth === '80mm';
    const defaultWidthMm = is80 ? 72 : 43.5;
    const rawCfgWidth = Number(config.printableWidthMm);
    const printWidthMm =
      !isNaN(rawCfgWidth) && rawCfgWidth >= (is80 ? 60 : 38) && rawCfgWidth <= (is80 ? 80 : 54)
        ? rawCfgWidth
        : defaultWidthMm;

    const style = config.receiptStyle || 'classic';
    const headerLines = (config.headerText || 'KETOKO POS').split('\n').map((l) => l.trim()).filter(Boolean);
    const storeTitle = headerLines[0] || 'KETOKO POS';
    const storeSubLines = headerLines.slice(1);
    const footerLines = (config.footerText || 'Terima kasih atas kunjungan Anda!').split('\n').map((l) => l.trim()).filter(Boolean);
    const cashGiven = transaction.cash_given || transaction.grand_total;
    const changeDue = Math.max(0, cashGiven - transaction.grand_total);
    const totalItemCount = transaction.items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
    const cleanCustomer =
      (transaction.customer_name || '').replace(/^Member #/i, '').trim() ||
      (transaction.member_id ? `Member #${transaction.member_id}` : '');
    const showRealCustomer = Boolean(cleanCustomer && cleanCustomer.toUpperCase() !== 'PELANGGAN UMUM');

    const dateObj = new Date(transaction.created_at);
    const dateStr = dateObj.toLocaleDateString('id-ID');
    const timeStr = dateObj.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    const eqLine = '<div class="eq-line">================================================================</div>';
    const dashLine = '<div class="dash-line">----------------------------------------------------------------</div>';

    const isPlaceholderLogo = /images\.unsplash\.com/i.test(config.logoUrl || '');
    const logoHtml =
      config.showLogo && config.logoUrl && !isPlaceholderLogo
        ? `<img src="${config.logoUrl}" class="logo" alt="Logo" />`
        : '';

    const memberSaldoHtml =
      transaction.member_remaining_balance !== undefined
        ? style === 'classic'
          ? `
            ${dashLine}
            ${
              transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined
                ? `<div class="row"><span class="lbl">SALDO AWAL :</span><span class="amt">${formatRupiah(transaction.member_balance_before)}</span></div>`
                : ''
            }
            <div class="row bold"><span class="lbl">SISA SALDO :</span><span class="amt-bold">${formatRupiah(transaction.member_remaining_balance)}</span></div>
          `
          : `
            <div class="divider"></div>
            ${
              transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined
                ? `<div class="row"><span class="lbl">Saldo Awal</span><span class="amt">${formatRupiah(transaction.member_balance_before)}</span></div>`
                : ''
            }
            <div class="row bold"><span class="lbl">Sisa Saldo Member</span><span class="amt-bold">${formatRupiah(transaction.member_remaining_balance)}</span></div>
          `
        : '';

    let bodyInnerHtml = '';

    if (style === 'classic') {
      bodyInnerHtml = `
        <div class="classic-wrap">
          ${logoHtml}
          ${eqLine}
          <div class="center">
            <div class="title">${escapeReceiptHtml(storeTitle)}</div>
            ${storeSubLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
          </div>
          ${eqLine}
          ${config.showQueueNumber ? `<div class="center bold" style="margin:2px 0;">*** NO. ANTRIAN: ${escapeReceiptHtml(transaction.receipt_number.slice(-3))} ***</div>${dashLine}` : ''}

          <div class="row">
            <span class="lbl">NO: ${escapeReceiptHtml(transaction.receipt_number)}</span>
            <span class="amt">(${escapeReceiptHtml(transaction.payment_method)})</span>
          </div>
          <div class="row">
            <span class="lbl">TGL: ${dateStr}</span>
            <span class="amt">JAM: ${timeStr}</span>
          </div>
          ${config.showCashier ? `<div class="row"><span class="lbl">KASIR: ${escapeReceiptHtml(transaction.cashier_name || 'KASIR')}</span></div>` : ''}
          ${showRealCustomer ? `<div class="row"><span class="lbl">PLG: <b>${escapeReceiptHtml(cleanCustomer)}</b></span></div>` : ''}
          ${transaction.member_code ? `<div class="row"><span class="lbl">NIK: ${escapeReceiptHtml(transaction.member_code)}</span></div>` : ''}
          ${transaction.member_afdeling ? `<div class="row"><span class="lbl">AFD: <b>${escapeReceiptHtml(transaction.member_afdeling)}</b></span></div>` : ''}

          ${dashLine}
          <div class="row bold">
            <span class="lbl">ITEM BELANJA</span>
            <span class="amt">TOTAL</span>
          </div>
          ${dashLine}

          ${transaction.items
            .map(
              (item, idx) => `
            <div class="item-block">
              <div class="item-title">${idx + 1}. ${escapeReceiptHtml(item.product_name)}</div>
              <div class="row">
                <span class="lbl" style="padding-left:4px;">${item.qty} ${escapeReceiptHtml((item.unit || 'PCS').toUpperCase())} X ${formatRupiah(item.price_applied)}${item.is_wholesale ? ' [G]' : ''}</span>
                <span class="amt-bold">${formatRupiah(item.subtotal_item)}</span>
              </div>
            </div>
          `
            )
            .join('')}

          ${dashLine}
          <div class="row">
            <span class="lbl">SUBTOTAL (${totalItemCount} ITEM):</span>
            <span class="amt">${formatRupiah(transaction.subtotal)}</span>
          </div>
          ${
            transaction.discount_amount > 0
              ? `<div class="row"><span class="lbl">POTONGAN DISKON:</span><span class="amt">-${formatRupiah(transaction.discount_amount)}</span></div>`
              : ''
          }
          ${
            transaction.tax_amount > 0
              ? `<div class="row"><span class="lbl">PPN:</span><span class="amt">${formatRupiah(transaction.tax_amount)}</span></div>`
              : ''
          }
          ${dashLine}
          <div class="row total-row">
            <span class="lbl">TOTAL AKHIR :</span>
            <span class="amt-bold">${formatRupiah(transaction.grand_total)}</span>
          </div>
          <div class="row">
            <span class="lbl">BAYAR (${escapeReceiptHtml(transaction.payment_method)}) :</span>
            <span class="amt">${formatRupiah(cashGiven)}</span>
          </div>
          <div class="row bold">
            <span class="lbl">${transaction.payment_method === 'TEMPO' ? 'SISA PIUTANG :' : 'KEMBALIAN :'}</span>
            <span class="amt-bold">${formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)}</span>
          </div>

          ${memberSaldoHtml}

          ${
            config.showDiscountSaving && transaction.discount_amount > 0
              ? `<div class="center bold" style="border:1px solid #000;padding:1.5px 3px;margin:3px 0;font-size:${is80 ? '9.5px' : '8.2px'};">*** ANDA HEMAT: ${formatRupiah(transaction.discount_amount)} ***</div>`
              : ''
          }

          ${eqLine}
          <div class="center" style="margin-top:2px;">
            ${footerLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
          </div>
          ${config.showBarcodeFooter ? buildReceiptBarcodeSvg(transaction.receipt_number, is80) : ''}
        </div>
      `;
    } else if (style === 'compact') {
      bodyInnerHtml = `
        <div>
          ${logoHtml}
          <div class="center">
            <div class="title">★ ${escapeReceiptHtml(storeTitle)} ★</div>
            <div class="sub">${dateStr} ${timeStr}${config.showCashier ? ` • ${escapeReceiptHtml(transaction.cashier_name || 'Kasir')}` : ''}</div>
            <div class="sub">#${escapeReceiptHtml(transaction.receipt_number)}</div>
          </div>
          ${config.showQueueNumber ? `<div class="center"><div class="badge">ANTRIAN #${escapeReceiptHtml(transaction.receipt_number.slice(-3))}</div></div>` : ''}
          ${showRealCustomer ? `<div class="sub center"><b>${escapeReceiptHtml(cleanCustomer)}</b>${transaction.member_afdeling ? ` (${escapeReceiptHtml(transaction.member_afdeling)})` : ''}</div>` : ''}
          <div class="divider"></div>
          ${transaction.items
            .map(
              (item) => `
            <div class="row">
              <span class="lbl bold">${item.qty} ${escapeReceiptHtml(item.unit || 'Pcs')} ${escapeReceiptHtml(item.product_name)}</span>
              <span class="amt-bold">${formatRupiah(item.subtotal_item)}</span>
            </div>
          `
            )
            .join('')}
          <div class="divider"></div>
          <div class="row total-row">
            <span class="lbl">TOTAL (${totalItemCount}):</span>
            <span class="amt-bold">${formatRupiah(transaction.grand_total)}</span>
          </div>
          <div class="row">
            <span class="lbl">Bayar (${escapeReceiptHtml(transaction.payment_method)})</span>
            <span class="amt">${formatRupiah(cashGiven)}</span>
          </div>
          <div class="row">
            <span class="lbl">${transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembali'}</span>
            <span class="amt-bold">${formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)}</span>
          </div>
          ${memberSaldoHtml}
          <div class="divider"></div>
          <div class="center">
            ${footerLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
          </div>
          ${config.showBarcodeFooter ? `<div class="center bold" style="font-size:8px;margin-top:2px;">*${escapeReceiptHtml(transaction.receipt_number)}*</div>` : ''}
        </div>
      `;
    } else if (style === 'detailed') {
      bodyInnerHtml = `
        <div>
          ${logoHtml}
          <div class="center" style="border-bottom:2px solid #000;padding-bottom:3px;margin-bottom:3px;">
            <div class="title">${escapeReceiptHtml(storeTitle)}</div>
            ${storeSubLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
            <div class="badge">FAKTUR &amp; NOTA RINCI</div>
          </div>
          <div style="border:1px solid #000;padding:3px;margin-bottom:3px;">
            <div class="row"><span class="lbl">No: <b>${escapeReceiptHtml(transaction.receipt_number)}</b></span></div>
            <div class="row"><span class="lbl">Waktu: ${dateStr} ${timeStr}</span></div>
            ${config.showCashier ? `<div class="row"><span class="lbl">Kasir: ${escapeReceiptHtml(transaction.cashier_name || 'Kasir')}</span></div>` : ''}
            ${showRealCustomer ? `<div class="row"><span class="lbl">Plg: <b>${escapeReceiptHtml(cleanCustomer)}</b></span></div>` : ''}
            ${transaction.member_code ? `<div class="row"><span class="lbl">NIK: ${escapeReceiptHtml(transaction.member_code)}</span></div>` : ''}
            ${transaction.member_afdeling ? `<div class="row"><span class="lbl">Afd: <b>${escapeReceiptHtml(transaction.member_afdeling)}</b></span></div>` : ''}
          </div>
          <div style="border:1px solid #000;padding:2px 3px;">
            <div class="row bold" style="border-bottom:1px solid #000;padding-bottom:2px;margin-bottom:2px;">
              <span class="lbl">ITEM / HARGA</span>
              <span class="amt">SUBTOTAL</span>
            </div>
            ${transaction.items
              .map(
                (item, idx) => `
              <div class="item-block" style="border-bottom:1px dashed #000;padding-bottom:2px;">
                <div class="item-title">${idx + 1}. ${escapeReceiptHtml(item.product_name)}</div>
                <div class="row">
                  <span class="lbl" style="padding-left:4px;">${item.qty} ${escapeReceiptHtml(item.unit || 'Pcs')} x ${formatRupiah(item.price_applied)}</span>
                  <span class="amt-bold">${formatRupiah(item.subtotal_item)}</span>
                </div>
              </div>
            `
              )
              .join('')}
          </div>
          <div style="margin-top:3px;">
            <div class="row"><span class="lbl">Subtotal (${totalItemCount} Item)</span><span class="amt">${formatRupiah(transaction.subtotal)}</span></div>
            ${transaction.discount_amount > 0 ? `<div class="row"><span class="lbl">Diskon</span><span class="amt">-${formatRupiah(transaction.discount_amount)}</span></div>` : ''}
            ${transaction.tax_amount > 0 ? `<div class="row"><span class="lbl">PPN</span><span class="amt">${formatRupiah(transaction.tax_amount)}</span></div>` : ''}
            <div class="divider-double"></div>
            <div class="row total-row"><span class="lbl">TOTAL FAKTUR</span><span class="amt-bold">${formatRupiah(transaction.grand_total)}</span></div>
            <div class="row"><span class="lbl">Bayar (${escapeReceiptHtml(transaction.payment_method)})</span><span class="amt">${formatRupiah(cashGiven)}</span></div>
            <div class="row bold"><span class="lbl">${transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembalian'}</span><span class="amt-bold">${formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)}</span></div>
            ${memberSaldoHtml}
          </div>
          <div style="display:flex;justify-content:space-between;text-align:center;margin:6px 0 4px 0;font-size:8px;">
            <div style="width:46%;">Kasir,<div style="height:18px;border-bottom:1px solid #000;margin-bottom:2px;"></div>(${escapeReceiptHtml((transaction.cashier_name || 'Kasir').slice(0, 14))})</div>
            <div style="width:46%;">Penerima,<div style="height:18px;border-bottom:1px solid #000;margin-bottom:2px;"></div>(............)</div>
          </div>
          <div class="divider"></div>
          <div class="center">
            ${footerLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
          </div>
          ${config.showBarcodeFooter ? buildReceiptBarcodeSvg(transaction.receipt_number, is80) : ''}
        </div>
      `;
    } else {
      // MODERN BERSIH
      bodyInnerHtml = `
        <div>
          <div class="center">
            ${logoHtml}
            <div class="title">${escapeReceiptHtml(storeTitle)}</div>
            ${storeSubLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
            ${config.showQueueNumber ? `<div class="badge">ANTRIAN #${escapeReceiptHtml(transaction.receipt_number.slice(-3))}</div>` : ''}
          </div>

          <div class="divider-double"></div>

          <div class="row">
            <span class="lbl">No: <b>${escapeReceiptHtml(transaction.receipt_number)}</b></span>
            <span class="amt">${timeStr}</span>
          </div>
          <div class="row">
            <span class="lbl">Tgl: ${dateStr}</span>
            <span class="amt">${escapeReceiptHtml(transaction.payment_method)}</span>
          </div>
          ${config.showCashier ? `<div class="row"><span class="lbl">Kasir: ${escapeReceiptHtml(transaction.cashier_name || 'Kasir')}</span></div>` : ''}
          ${showRealCustomer ? `<div class="row"><span class="lbl">Plg: <b>${escapeReceiptHtml(cleanCustomer)}</b></span></div>` : ''}
          ${transaction.member_code ? `<div class="row"><span class="lbl">NIK: ${escapeReceiptHtml(transaction.member_code)}</span></div>` : ''}
          ${transaction.member_afdeling ? `<div class="row"><span class="lbl">Afd: <b>${escapeReceiptHtml(transaction.member_afdeling)}</b></span></div>` : ''}

          <div class="divider"></div>

          ${transaction.items
            .map(
              (item, idx) => `
            <div class="item-block">
              <div class="item-title">${idx + 1}. ${escapeReceiptHtml(item.product_name)}</div>
              <div class="row">
                <span class="lbl" style="padding-left:4px;">${item.qty} ${escapeReceiptHtml(item.unit || 'Pcs')} x ${formatRupiah(item.price_applied)}${item.is_wholesale ? ' (Grosir)' : ''}</span>
                <span class="amt-bold">${formatRupiah(item.subtotal_item)}</span>
              </div>
            </div>
          `
            )
            .join('')}

          <div class="divider"></div>

          <div class="row">
            <span class="lbl">Subtotal (${totalItemCount} Item)</span>
            <span class="amt">${formatRupiah(transaction.subtotal)}</span>
          </div>
          ${
            transaction.discount_amount > 0
              ? `<div class="row"><span class="lbl">Diskon</span><span class="amt">-${formatRupiah(transaction.discount_amount)}</span></div>`
              : ''
          }
          ${
            transaction.tax_amount > 0
              ? `<div class="row"><span class="lbl">PPN</span><span class="amt">${formatRupiah(transaction.tax_amount)}</span></div>`
              : ''
          }

          <div style="border:2px solid #000;padding:3px 4px;margin:3px 0;">
            <div class="row total-row" style="margin:0;padding:0;">
              <span class="lbl">TOTAL BAYAR</span>
              <span class="amt-bold">${formatRupiah(transaction.grand_total)}</span>
            </div>
          </div>

          <div class="row">
            <span class="lbl">Bayar (${escapeReceiptHtml(transaction.payment_method)})</span>
            <span class="amt">${formatRupiah(cashGiven)}</span>
          </div>
          <div class="row bold">
            <span class="lbl">${transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembalian'}</span>
            <span class="amt-bold">${formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)}</span>
          </div>

          ${memberSaldoHtml}

          <div class="divider-double"></div>

          <div class="center" style="margin-top:2px;">
            ${footerLines.map((l) => `<div class="sub">${escapeReceiptHtml(l)}</div>`).join('')}
          </div>
          ${config.showBarcodeFooter ? buildReceiptBarcodeSvg(transaction.receipt_number, is80) : ''}
        </div>
      `;
    }

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Struk ${escapeReceiptHtml(transaction.receipt_number)}</title>
  <style>
    @page {
      size: ${is80 ? '80mm' : '58mm'} auto;
      margin: 0mm !important;
    }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html {
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff;
    }
    body {
      width: ${printWidthMm}mm !important;
      max-width: ${printWidthMm}mm !important;
      margin: 0 !important;
      padding: ${is80 ? '1mm 0.4mm 5mm 0.4mm' : '0.8mm 0.2mm 4mm 0.2mm'} !important;
      font-family: 'Courier New', Courier, 'Liberation Mono', monospace;
      font-size: ${is80 ? '14px' : style === 'compact' ? '11.5px' : '12px'};
      line-height: 1.25;
      color: #000000;
      background: #ffffff;
      font-weight: 700;
      overflow: hidden;
      -webkit-font-smoothing: none;
      text-rendering: optimizeSpeed;
    }
    .classic-wrap { text-transform: uppercase; }
    .center { text-align: center; width: 100%; }
    .right { text-align: right; }
    .bold { font-weight: 700; }
    .title {
      font-size: ${is80 ? '17px' : '14px'};
      font-weight: 700;
      line-height: 1.2;
      margin-bottom: 1.5px;
      word-break: break-word;
      overflow-wrap: break-word;
    }
    .sub {
      font-size: ${is80 ? '12.5px' : '10.5px'};
      line-height: 1.25;
      word-break: break-word;
      overflow-wrap: break-word;
    }
    .eq-line, .dash-line {
      width: 100%;
      overflow: hidden;
      white-space: nowrap;
      font-weight: 700;
      line-height: 1.1;
      margin: 2px 0;
      letter-spacing: 0px;
    }
    .divider { width: 100%; border-top: 1px dashed #000000; margin: 3px 0; }
    .divider-double { width: 100%; border-top: 2px solid #000000; margin: 3px 0; }
    .row {
      display: flex;
      justify-content: space-between;
      align-items: baseline;
      width: 100%;
      gap: 4px;
      margin: 1px 0;
    }
    .lbl {
      min-width: 0;
      flex: 1 1 auto;
      word-break: break-word;
      overflow-wrap: anywhere;
    }
    .amt {
      white-space: nowrap !important;
      flex-shrink: 0 !important;
      text-align: right;
      font-weight: 700;
    }
    .amt-bold {
      white-space: nowrap !important;
      flex-shrink: 0 !important;
      text-align: right;
      font-weight: 700;
    }
    .item-block { width: 100%; margin: 2px 0; }
    .item-title { font-weight: 700; line-height: 1.25; word-break: break-word; overflow-wrap: break-word; }
    .total-row { font-size: ${is80 ? '16px' : '13.5px'}; font-weight: 700; padding: 1.5px 0; }
    .logo { max-width: ${is80 ? '34mm' : '24mm'}; max-height: 16mm; object-fit: contain; margin: 0 auto 2px auto; display: block; filter: grayscale(100%) contrast(250%); image-rendering: pixelated; }
    .badge { border: 1px solid #000000; padding: 1px 4px; font-weight: 700; display: inline-block; margin: 2px 0; font-size: ${is80 ? '10.5px' : '9.5px'}; }
  </style>
</head>
<body>
  ${bodyInnerHtml}
  <script>
    window.onload = function() {
      setTimeout(function() { window.print(); }, 180);
    };
  </script>
</body>
</html>`;

    printHtmlInIsolatedFrame(html);
    return {
      success: true,
      message: `Struk thermal ${config.paperWidth} (${printWidthMm}mm • ${style.toUpperCase()}) berhasil dikirim ke Printer!`
    };
  } catch (err: any) {
    return { success: false, message: err.message || 'Gagal mencetak struk thermal Windows' };
  }
}

/**
 * Uji Cetak (Test Print) untuk Driver Printer Thermal Windows (POS-58 / POS-80)
 */
export async function printThermalTestSpooler(config: PrinterConfig): Promise<{ success: boolean; message: string }> {
  const isKop = /koperasi/i.test(config.headerText || '');
  const isAcStore = /tumbuh\s*makmur|\bac\b/i.test(config.headerText || '');
  const sampleTrx: Transaction = {
    id: 'TEST-THERMAL-WIN',
    receipt_number: 'TRX-20261204-0042',
    cashier_id: 'USR-01',
    cashier_name: isKop ? 'SATRIA HARDIANSYAH' : 'Kasir Utama',
    branch_id: 'BR-01',
    customer_name: isKop ? 'ASMADI' : 'Pelanggan Umum',
    member_code: isKop ? '52/5221/0109/97' : undefined,
    member_afdeling: isKop ? 'MSL INTI-1 • Afd G' : undefined,
    member_balance_before: isKop ? 2000000 : undefined,
    member_remaining_balance: isKop ? 1938000 : undefined,
    items: isKop
      ? [
          {
            product_id: '1001',
            product_name: 'ENERGEN RTG 16 RTG/DOZ',
            qty: 1,
            unit: 'RTG',
            buy_price: 19500,
            price_applied: 22000,
            is_wholesale: false,
            subtotal_item: 22000
          },
          {
            product_id: '1002',
            product_name: 'TISU PASEO SMART 540 S',
            qty: 1,
            unit: 'PCS',
            buy_price: 10000,
            price_applied: 12000,
            is_wholesale: false,
            subtotal_item: 12000
          },
          {
            product_id: '1003',
            product_name: 'INDOMIE GORENG',
            qty: 8,
            unit: 'BKS',
            buy_price: 3050,
            price_applied: 3500,
            is_wholesale: false,
            subtotal_item: 28000
          }
        ]
      : isAcStore
      ? [
          {
            product_id: '101962',
            product_name: 'PIPA AC EMERXON 1/4-3/8',
            qty: 1,
            unit: 'Roll',
            buy_price: 2500000,
            price_applied: 2750000,
            is_wholesale: false,
            subtotal_item: 2750000
          },
          {
            product_id: '102855',
            product_name: 'CAPASITOR IMA 15UF',
            qty: 2,
            unit: 'Pcs',
            buy_price: 27500,
            price_applied: 33000,
            is_wholesale: false,
            subtotal_item: 66000
          }
        ]
      : [
          {
            product_id: 'BRG-001',
            product_name: 'Minyak Goreng Tropical 2L',
            qty: 2,
            unit: 'Pcs',
            buy_price: 31000,
            price_applied: 34000,
            is_wholesale: false,
            subtotal_item: 68000
          },
          {
            product_id: 'BRG-002',
            product_name: 'Beras Ramos Super 5kg',
            qty: 1,
            unit: 'Sak',
            buy_price: 60000,
            price_applied: 65000,
            is_wholesale: false,
            subtotal_item: 65000
          },
          {
            product_id: 'BRG-003',
            product_name: 'Kopi Kapal Api Spesial 165g',
            qty: 3,
            unit: 'Pcs',
            buy_price: 11000,
            price_applied: 12500,
            is_wholesale: false,
            subtotal_item: 37500
          },
          {
            product_id: 'BRG-004',
            product_name: 'Indomie Goreng Original',
            qty: 5,
            unit: 'Bks',
            buy_price: 2800,
            price_applied: 3100,
            is_wholesale: false,
            subtotal_item: 15500
          }
        ],
    subtotal: isKop ? 62000 : isAcStore ? 2816000 : 186000,
    discount_amount: isKop ? 0 : isAcStore ? 16000 : 3500,
    tax_amount: 0,
    grand_total: isKop ? 62000 : isAcStore ? 2800000 : 182500,
    payment_method: isKop ? 'SALDO' : 'CASH',
    cash_given: isKop ? 62000 : isAcStore ? 2800000 : 200000,
    change_returned: isKop ? 0 : isAcStore ? 0 : 17500,
    synced: true,
    created_at: new Date().toISOString()
  };
  return await printThermalReceiptSpooler(sampleTrx, config);
}

/**
 * Universal Print Dispatcher (Dispatches to WebUSB, WebSerial, Bluetooth, or Windows/OS Thermal Spooler)
 */
export async function printReceiptUniversal(
  data: Uint8Array,
  driverType: 'USB' | 'SERIAL' | 'BLUETOOTH' | 'BROWSER' = 'USB'
): Promise<{ success: boolean; message: string }> {
  if (driverType === 'USB') {
    if ('usb' in navigator) {
      return await printToWebUSB(data);
    } else if ('serial' in navigator) {
      return await printToWebSerial(data);
    }
    return await printRawBufferViaSpooler(data);
  }

  if (driverType === 'SERIAL') {
    return await printToWebSerial(data);
  }

  if (driverType === 'BLUETOOTH') {
    return await printToWebBluetooth(data);
  }

  // Windows / OS Thermal Spooler (POS-58 / POS-80 / CUPS)
  return await printRawBufferViaSpooler(data);
}

export function generateReceiptESCPOS(transaction: Transaction, storeName = 'KETOKO POS TOKO', branchId = 'BR-01'): Uint8Array {
  const builder = new ESCPOSBuilder({ paperWidth: 58 });
  const cfg: PrinterConfig = {
    driverType: 'USB',
    paperWidth: '58mm',
    autoCut: true,
    headerText: `${storeName}\nCabang ${branchId}`,
    footerText: 'Terima kasih atas kunjungan Anda!',
    receiptStyle: 'modern',
    showLogo: false,
    logoUrl: '',
    showCashier: true,
    showQueueNumber: true,
    showDiscountSaving: true,
    showBarcodeFooter: true
  };
  return builder.buildConfiguredReceipt(transaction, cfg);
}

export async function printShiftReport(reportData: {
  cashierName: string;
  branchId: string;
  startTime: string;
  endTime: string;
  totalTransactions: number;
  grossSales: number;
  totalDiscounts: number;
  netSales: number;
  paymentSummary: {
    CASH: number;
    QRIS: number;
    DEBIT: number;
    TRANSFER?: number;
  };
  openingCash?: number;
  actualCash?: number;
  variance?: number;
}): Promise<{ success: boolean; message: string }> {
  try {
    const builder = new ESCPOSBuilder({ paperWidth: 58 });
    const opening = reportData.openingCash || 0;
    const actual = reportData.actualCash ?? (opening + reportData.paymentSummary.CASH);
    const expected = opening + reportData.paymentSummary.CASH;
    const diff = actual - expected;

    builder
      .alignCenter()
      .bold(true)
      .addLine('*** LAPORAN TUTUP SHIFT KASIR ***')
      .addLine('(Z-REPORT / SETTLEMENT)')
      .bold(false)
      .addLine(`Cabang: ${reportData.branchId}`)
      .addLine(`Kasir: ${reportData.cashierName}`)
      .addLine(`Waktu: ${new Date().toLocaleString('id-ID')}`)
      .addLine('================================')
      .alignLeft()
      .addLine(formatRow('Total Nota', `${reportData.totalTransactions} Transaksi`))
      .addLine(formatRow('Penjualan Kotor', formatRupiah(reportData.grossSales)))
      .addLine(formatRow('Total Diskon', '-' + formatRupiah(reportData.totalDiscounts)))
      .addLine('--------------------------------')
      .bold(true)
      .addLine(formatRow('PENJUALAN BERSIH', formatRupiah(reportData.netSales)))
      .bold(false)
      .addLine('--------------------------------')
      .addLine('Metode Pembayaran:')
      .addLine(formatRow(' Tunai (Cash)', formatRupiah(reportData.paymentSummary.CASH)))
      .addLine(formatRow(' QRIS Digital', formatRupiah(reportData.paymentSummary.QRIS)))
      .addLine(formatRow(' Kartu Debit', formatRupiah(reportData.paymentSummary.DEBIT)))
      .addLine(formatRow(' Transfer Bank', formatRupiah(reportData.paymentSummary.TRANSFER || 0)))
      .addLine('================================')
      .bold(true)
      .addLine('REKAPITULASI UANG KAS LACI:')
      .bold(false)
      .addLine(formatRow(' Modal Awal', formatRupiah(opening)))
      .addLine(formatRow(' + Penjualan Tunai', formatRupiah(reportData.paymentSummary.CASH)))
      .addLine(formatRow(' = Ekspektasi Laci', formatRupiah(expected)))
      .addLine(formatRow(' Uang Fisik Kasir', formatRupiah(actual)))
      .bold(true)
      .addLine(formatRow(' SELISIH KAS', (diff >= 0 ? '+' : '') + formatRupiah(diff)))
      .bold(false)
      .addLine('================================')
      .alignCenter()
      .addLine('Tanda Tangan Kasir,\n\n\n')
      .addLine(`( ${reportData.cashierName} )`)
      .addLine('Ketoko POS • Internal Shift Settlement')
      .cut(true);

    const raw = builder.getUint8Array();
    let activeDriver: 'USB' | 'SERIAL' | 'BLUETOOTH' | 'BROWSER' = 'USB';
    try {
      const saved = localStorage.getItem('ketoko_printer_settings');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.driverType) activeDriver = parsed.driverType;
      }
    } catch {}
    return await printReceiptUniversal(raw, activeDriver);
  } catch (err: any) {
    return { success: false, message: err.message || 'Gagal cetak shift report' };
  }
}

// ══════════════════════════════════════════════════════════════════
// EPSON LX-310 DOT MATRIX / CONTINUOUS FORM SUPPORT (ESC/P 9-PIN)
// ══════════════════════════════════════════════════════════════════

export const ESCP_LX310_CMD = {
  RESET: [0x1B, 0x40],                     // ESC @ : Reset printer
  DRAFT_MODE: [0x1B, 0x78, 0x00],          // ESC x 0 : Draft mode
  CONDENSED_ON: [0x0F],                    // SI : Condensed mode (15-17 CPI)
  CONDENSED_OFF: [0x12],                   // DC2 : Normal font (10 CPI, 80 col)
  PAGE_LENGTH_33: [0x1B, 0x43, 33],        // ESC C 33 : 33 baris per halaman (Setengah Folio / Wartel 5.5 inch)
  PAGE_LENGTH_66: [0x1B, 0x43, 66],        // ESC C 66 : 66 baris per halaman (Folio Penuh 11 inch)
  BOLD_ON: [0x1B, 0x45],                   // ESC E : Bold text
  BOLD_OFF: [0x1B, 0x46],                  // ESC F : Normal text
  FORM_FEED: [0x0C]                        // FF : Lompat tepat ke batas lipatan kertas berikutnya
};

export function numberToWordsID(n: number): string {
  if (n === 0) return 'Nol Rupiah';
  const satuan = ['', 'Satu', 'Dua', 'Tiga', 'Empat', 'Lima', 'Enam', 'Tujuh', 'Delapan', 'Sembilan', 'Sepuluh', 'Sebelas'];
  
  function terbilang(num: number): string {
    num = Math.floor(Math.abs(num));
    if (num < 12) return satuan[num];
    if (num < 20) return terbilang(num - 10) + ' Belas';
    if (num < 100) return terbilang(Math.floor(num / 10)) + ' Puluh ' + terbilang(num % 10);
    if (num < 200) return 'Seratus ' + terbilang(num - 100);
    if (num < 1000) return terbilang(Math.floor(num / 100)) + ' Ratus ' + terbilang(num % 100);
    if (num < 2000) return 'Seribu ' + terbilang(num - 1000);
    if (num < 1000000) return terbilang(Math.floor(num / 1000)) + ' Ribu ' + terbilang(num % 1000);
    if (num < 1000000000) return terbilang(Math.floor(num / 1000000)) + ' Juta ' + terbilang(num % 1000000);
    if (num < 1000000000000) return terbilang(Math.floor(num / 1000000000)) + ' Miliar ' + terbilang(num % 1000000000);
    return terbilang(Math.floor(num / 1000000000000)) + ' Triliun ' + terbilang(num % 1000000000000);
  }
  
  const res = terbilang(n).replace(/\s+/g, ' ').trim();
  return res ? res + ' Rupiah' : 'Nol Rupiah';
}

export function generateDotMatrixHTML(
  transaction: Transaction,
  config?: Partial<PrinterConfig>,
  storeProfile?: any
): string {
  const paperSize = config?.dotMatrixPaperSize || 'A4_HALF';
  const isA4Full = paperSize === 'A4_FULL';
  const isContinuousHalf = paperSize === 'CONTINUOUS_HALF';
  const isContinuousFull = paperSize === 'CONTINUOUS_FULL' || paperSize === 'FULL_CONTINUOUS';

  let pageSizeCss = '210mm 140mm';
  let pageMarginCss = '2mm 3mm';
  let minRows = 6;
  let containerMaxWidth = '185mm';

  if (isA4Full) {
    pageSizeCss = 'A4 portrait';
    pageMarginCss = '6mm 6mm';
    minRows = 11;
    containerMaxWidth = '190mm';
  } else if (isContinuousHalf) {
    pageSizeCss = '210mm 140mm';
    pageMarginCss = '2mm 3mm';
    minRows = 6;
    containerMaxWidth = '185mm';
  } else if (isContinuousFull) {
    pageSizeCss = '216mm 280mm';
    pageMarginCss = '4mm 4mm';
    minRows = 12;
    containerMaxWidth = '190mm';
  }

  // Margin kiri: default 0 mm (Rata Kiri Penuh untuk Continuous Form Epson LX-310)
  const leftMarginMm = typeof config?.dotMatrixLeftMargin === 'number' ? config.dotMatrixLeftMargin : 0;

  // Nama & Kop Usaha
  const storeName = (config?.dotMatrixStoreTitle || config?.headerText?.split('\n')[0] || storeProfile?.name || 'KETOKO POS').trim();
  const storeSub = (config?.dotMatrixStoreSub || storeProfile?.branch_name || storeProfile?.tagline || '').trim();
  const rawStoreAddr = (config?.dotMatrixStoreAddress || config?.headerText?.split('\n')[1] || storeProfile?.address || '').trim();
  const storeAddr =
    !rawStoreAddr ||
    rawStoreAddr === '-' ||
    /jl\.?\s*pahlawan/i.test(rawStoreAddr) ||
    rawStoreAddr.toLowerCase() === storeSub.toLowerCase()
      ? ''
      : rawStoreAddr;
  const rawStorePhone = (config?.dotMatrixStorePhone || config?.headerText?.split('\n')[2] || storeProfile?.phone || '').trim();
  const strippedPhone = rawStorePhone.replace(/^(telp\s*\/\s*wa|telp|wa|hp)\s*[:\-]?\s*/i, '').trim();
  const cleanPhone =
    !strippedPhone || strippedPhone === '-' || strippedPhone === '0812-3456-7890'
      ? ''
      : strippedPhone;

  // Catatan Bawah Faktur (Notice Retur/Garansi)
  const showNotice = config?.dotMatrixShowNotice !== false;
  const showTerbilang = config?.dotMatrixShowTerbilang !== false;
  const rawNotice = (config?.dotMatrixNotice ?? config?.footerText ?? '* Barang yang sudah dibeli tidak dapat ditukar/dikembalikan kecuali ada perjanjian tertulis.\n* Klaim garansi sparepart wajib menyertakan bukti faktur resmi ini.').trim();
  const noticeLines = rawNotice
    ? rawNotice
        .split('\n')
        .map(l => l.trim())
        .filter(Boolean)
        .map(l => (l.startsWith('*') || l.startsWith('-') ? l : `* ${l}`))
        .join('<br/>')
    : '';

  // Label Tanda Tangan
  const signerLeft = config?.dotMatrixSignerLeft || 'Tanda Terima / Pembeli';
  const signerRight = config?.dotMatrixSignerRight || 'Hormat Kami / Kasir';

  const terbilangText = numberToWordsID(transaction.grand_total);
  const totalQty = transaction.items.reduce((sum, it) => sum + it.qty, 0);
  const netSubtotal = Math.max(1, transaction.subtotal - (transaction.discount_amount || 0));
  const effectiveTaxRate = transaction.tax_amount > 0 ? Math.round((transaction.tax_amount / netSubtotal) * 100) : 0;
  const emptyRowsNeeded = Math.max(0, minRows - transaction.items.length);

  // Customer Display Name: pastikan cetak nama pelanggan asli, bukan ID / format Member #
  let custDisplayName = (transaction.customer_name || '').trim();
  if (custDisplayName.toUpperCase().startsWith('MEMBER #')) {
    custDisplayName = custDisplayName.substring(8).trim();
  }
  if (!custDisplayName && transaction.member_id) {
    custDisplayName = transaction.member_id;
  }
  if (!custDisplayName) {
    custDisplayName = 'PELANGGAN UMUM';
  }

  return `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Faktur Penjualan - ${transaction.receipt_number}</title>
  <style>
    @page {
      size: ${pageSizeCss};
      margin: ${pageMarginCss};
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      width: 100%;
      height: 100%;
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff;
    }
    body {
      font-family: 'Courier New', Courier, monospace;
      font-size: ${isA4Full ? '12px' : '12px'};
      line-height: ${isA4Full ? '1.3' : '1.25'};
      color: #000000;
      -webkit-font-smoothing: none;
      text-rendering: optimizeSpeed;
    }
    .faktur-container {
      width: 100%;
      max-width: ${containerMaxWidth};
      margin: 0;
      margin-left: ${leftMarginMm}mm;
      padding: 0;
      box-sizing: border-box;
    }
    .header-table, .info-table, .footer-table, .sig-table, .item-table, .summary-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      box-sizing: border-box;
    }
    .header-table td, .info-table td, .footer-table td, .sig-table td, .item-table td, .item-table th, .summary-table td {
      box-sizing: border-box;
      word-break: break-word;
      overflow-wrap: break-word;
      overflow: hidden;
    }
    .store-title {
      font-size: ${isA4Full ? '17px' : '16px'};
      font-weight: 900;
      letter-spacing: 0.5px;
      line-height: 1.15;
    }
    .store-sub {
      font-size: ${isA4Full ? '10.5px' : '11px'};
      font-weight: bold;
      color: #000000;
      margin-top: 1px;
    }
    .store-addr {
      font-size: ${isA4Full ? '11px' : '11.5px'};
      font-weight: bold;
      color: #000000;
      line-height: 1.3;
    }
    .faktur-title {
      font-size: ${isA4Full ? '18px' : '17px'};
      font-weight: 900;
      letter-spacing: 1px;
      line-height: 1.15;
    }
    .trx-info {
      font-size: ${isA4Full ? '11.5px' : '11px'};
      line-height: 1.3;
    }
    .sep-line {
      border: none;
      border-top: 1px dashed #000000;
      margin: ${isA4Full ? '5px 0' : '4px 0'};
    }
    .info-table td {
      font-size: ${isA4Full ? '11.5px' : '11px'};
      padding: ${isA4Full ? '2.5px 0' : '2.5px 0'};
    }
    .cust-highlight {
      font-size: ${isA4Full ? '12px' : '11.5px'};
    }
    .status-box {
      font-weight: 700;
      border-bottom: 1px solid #000000;
    }
    .item-table {
      margin: ${isA4Full ? '5px 0' : '4px 0'};
    }
    .item-table th {
      text-align: left;
      font-size: ${isA4Full ? '12px' : '11.5px'};
      padding: ${isA4Full ? '6px 3px' : '6px 3px'};
      border-top: 2px solid #000000;
      border-bottom: 2px solid #000000;
      font-weight: 700;
      background: #ffffff;
      color: #000000;
    }
    .item-table td {
      padding: ${isA4Full ? '5px 3px' : '5px 3px'};
      font-size: ${isA4Full ? '12px' : '11.5px'};
      border-bottom: 1px dashed #000000;
      color: #000000;
    }
    .item-name {
      font-weight: 700;
      line-height: 1.25;
    }
    .empty-row td {
      height: ${isA4Full ? '24px' : '25px'};
      border-bottom: none;
    }
    .text-muted {
      color: #000000;
    }
    .text-right { text-align: right; }
    .text-center { text-align: center; }
    .font-mono { font-family: 'Courier New', Courier, monospace; }
    .font-bold { font-weight: bold; }
    .terbilang-box {
      border: 1px dashed #000000;
      padding: ${isA4Full ? '5px 7px' : '5px 7px'};
      background: #ffffff;
      margin-bottom: 3px;
    }
    .terbilang-label {
      font-size: ${isA4Full ? '10px' : '10px'};
      font-weight: 700;
      letter-spacing: 0.5px;
    }
    .terbilang-text {
      font-size: ${isA4Full ? '11px' : '11px'};
      font-style: italic;
      font-weight: 700;
      line-height: 1.3;
    }
    .notice-box {
      font-size: 10px;
      color: #000000;
      line-height: 1.3;
      margin-top: 3px;
    }
    .summary-table td {
      font-size: ${isA4Full ? '11.5px' : '11px'};
      padding: 2px 0;
    }
    .grand-total-row td {
      font-weight: 900;
      border-top: 2px solid #000000;
      border-bottom: 2px solid #000000;
      padding: 4px 0 !important;
    }
    .grand-val {
      font-size: ${isA4Full ? '15px' : '14.5px'};
    }
    .sig-table {
      margin-top: ${isA4Full ? '16px' : '14px'};
      text-align: center;
    }
    .sig-role {
      font-size: ${isA4Full ? '11.5px' : '11px'};
      font-weight: bold;
    }
    .sig-space {
      height: ${isA4Full ? '48px' : '44px'};
    }
    .sig-line {
      font-size: ${isA4Full ? '11.5px' : '11px'};
      font-weight: bold;
    }
    @media print {
      @page {
        size: ${pageSizeCss};
        margin: ${pageMarginCss};
      }
      html, body {
        width: 100% !important;
        height: 100% !important;
        margin: 0 !important;
        padding: 0 !important;
        background: #ffffff !important;
        color: #000000 !important;
      }
      * {
        background: transparent !important;
        color: #000000 !important;
      }
      .faktur-container {
        width: 100% !important;
        max-width: ${containerMaxWidth} !important;
        margin: 0 !important;
        margin-left: ${leftMarginMm}mm !important;
        padding: 0 !important;
      }
      .no-print { display: none !important; }
      tr { page-break-inside: avoid; }
      .footer-table, .sig-table { page-break-inside: avoid; }
    }
  </style>
</head>
<body>
  <div class="faktur-container">
    <!-- Header Toko & Judul Faktur -->
    <table class="header-table">
      <tr>
        <td style="width: 54%; vertical-align: top;">
          <div class="store-title">${storeName.toUpperCase()}</div>
          ${storeSub ? `<div class="store-sub">${storeSub.toUpperCase()}</div>` : ''}
          ${storeAddr ? `<div class="store-addr">${storeAddr}</div>` : ''}
          ${cleanPhone ? `<div class="store-addr">Telp / WA: <b>${cleanPhone}</b></div>` : ''}
        </td>
        <td style="width: 46%; text-align: right; vertical-align: top;">
          <div class="faktur-title">FAKTUR PENJUALAN</div>
          <div class="trx-info">No. Faktur : <b class="font-mono">${transaction.receipt_number}</b></div>
          <div class="trx-info">Tanggal    : <b>${new Date(transaction.created_at).toLocaleDateString('id-ID')} ${new Date(transaction.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</b></div>
          <div class="trx-info">Kasir      : <b>${transaction.cashier_name || 'Kasir Toko'}</b></div>
        </td>
      </tr>
    </table>

    <div class="sep-line"></div>

    <!-- Info Pelanggan & Pembayaran -->
    <table class="info-table">
      <tr>
        <td style="width: 54%;">
          <div>Kepada Yth : <b class="cust-highlight">${custDisplayName.toUpperCase()}</b>${transaction.member_code ? ` <span class="font-mono">(${transaction.member_code})</span>` : ''}</div>
          ${transaction.member_afdeling ? `<div>Unit / Afd : <b>${transaction.member_afdeling}</b></div>` : ''}
          <div>Status     : <span class="status-box">${(transaction.payment_method as string) === 'TEMPO' || (transaction.payment_method as string) === 'DEBT' ? 'KREDIT / JATUH TEMPO' : 'LUNAS / TUNAI'}</span></div>
        </td>
        <td style="width: 46%; text-align: right; vertical-align: top;">
          <div>Pembayaran : <b>${transaction.payment_method}</b></div>
          ${transaction.member_remaining_balance !== undefined ? `<div>Sisa Saldo : <b class="font-mono">${formatRupiah(transaction.member_remaining_balance)}</b></div>` : ''}
        </td>
      </tr>
    </table>

    <!-- Tabel Rincian Barang -->
    <table class="item-table">
      <thead>
        <tr>
          <th style="width: 5%; text-align: center;">NO</th>
          <th style="width: 45%;">NAMA BARANG</th>
          <th class="text-right" style="width: 10%;">QTY</th>
          <th class="text-center" style="width: 8%;">SAT</th>
          <th class="text-right" style="width: 16%;">HARGA (RP)</th>
          <th class="text-right" style="width: 16%;">TOTAL (RP)</th>
        </tr>
      </thead>
      <tbody>
        ${transaction.items.map((it, idx) => `
        <tr>
          <td class="text-center font-mono">${idx + 1}.</td>
          <td class="item-name">${it.product_name.toUpperCase()}</td>
          <td class="text-right font-mono font-bold">${it.qty}</td>
          <td class="text-center">${(it as any).unit || 'PCS'}</td>
          <td class="text-right font-mono">${formatRupiah(it.price_applied).replace('Rp ', '')}</td>
          <td class="text-right font-mono font-bold">${formatRupiah(it.subtotal_item).replace('Rp ', '')}</td>
        </tr>`).join('')}
        ${Array.from({ length: emptyRowsNeeded }).map((_, i) => `
        <tr class="empty-row">
          <td class="text-center font-mono text-muted">${transaction.items.length + i + 1}.</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
          <td>&nbsp;</td>
        </tr>`).join('')}
      </tbody>
    </table>

    <div class="sep-line"></div>

    <!-- Total & Perhitungan -->
    <table class="footer-table">
      <tr>
        <td style="width: 52%; padding-right: 8px; vertical-align: top;">
          ${showTerbilang ? `
          <div class="terbilang-box">
            <div class="terbilang-label">TERBILANG:</div>
            <div class="terbilang-text">${terbilangText}</div>
          </div>` : ''}
          ${showNotice && noticeLines ? `
          <div class="notice-box">
            ${noticeLines}
          </div>` : ''}
        </td>
        <td style="width: 48%; vertical-align: top;">
          <table class="summary-table">
            <tr>
              <td style="width: 44%;">Total Qty / Item:</td>
              <td style="width: 56%;" class="text-right font-mono">${totalQty} Pcs (${transaction.items.length} Item)</td>
            </tr>
            <tr>
              <td style="width: 44%;">Subtotal:</td>
              <td style="width: 56%;" class="text-right font-mono">${formatRupiah(transaction.subtotal)}</td>
            </tr>
            ${transaction.discount_amount > 0 ? `
            <tr>
              <td style="width: 44%; color: #b91c1c;">Potongan Diskon:</td>
              <td style="width: 56%; color: #b91c1c;" class="text-right font-mono">-${formatRupiah(transaction.discount_amount)}</td>
            </tr>` : ''}
            ${transaction.tax_amount > 0 ? `
            <tr>
              <td style="width: 44%;">PPN (${effectiveTaxRate}%):</td>
              <td style="width: 56%;" class="text-right font-mono">${formatRupiah(transaction.tax_amount)}</td>
            </tr>` : ''}
            <tr class="grand-total-row">
              <td style="width: 44%;">TOTAL AKHIR:</td>
              <td style="width: 56%;" class="text-right font-mono grand-val">${formatRupiah(transaction.grand_total)}</td>
            </tr>
            <tr>
              <td style="width: 44%;">Bayar (${transaction.payment_method}):</td>
              <td style="width: 56%;" class="text-right font-mono">${formatRupiah(transaction.cash_given)}</td>
            </tr>
            <tr>
              <td style="width: 44%;">Kembalian:</td>
              <td style="width: 56%;" class="text-right font-mono font-bold">${formatRupiah(transaction.change_returned)}</td>
            </tr>
            ${transaction.member_remaining_balance !== undefined ? `
            <tr>
              <td style="width: 44%; font-weight: 800;">Sisa Saldo Member:</td>
              <td style="width: 56%; font-weight: 900;" class="text-right font-mono">${formatRupiah(transaction.member_remaining_balance)}</td>
            </tr>` : ''}
          </table>
        </td>
      </tr>
    </table>

    <!-- Tanda Tangan -->
    <table class="sig-table">
      <tr>
        <td style="width: 50%;">
          <div class="sig-role">${signerLeft},</div>
          <div class="sig-space"></div>
          <div class="sig-line">( .......................... )</div>
        </td>
        <td style="width: 50%;">
          <div class="sig-role">${signerRight},</div>
          <div class="sig-space"></div>
          <div class="sig-line">( ${transaction.cashier_name || 'Kasir'} )</div>
        </td>
      </tr>
    </table>
  </div>

  <script>
    window.onload = function() {
      setTimeout(function() {
        window.print();
      }, 300);
    };
    window.onafterprint = function() {
      setTimeout(function() {
        window.close();
      }, 500);
    };
  </script>
</body>
</html>`;
}

export async function printEpsonLX310Invoice(
  transaction: Transaction,
  config?: Partial<PrinterConfig>,
  storeProfile?: any
): Promise<{ success: boolean; message: string }> {
  try {
    const resolvedTx = await enrichTransactionMemberData(transaction);
    const html = generateDotMatrixHTML(resolvedTx, config, storeProfile);
    const printWindow = window.open('', '_blank', 'width=850,height=600');
    if (!printWindow) {
      // Fallback if popup blocked: use hidden iframe
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      document.body.appendChild(iframe);
      
      const doc = iframe.contentWindow?.document || iframe.contentDocument;
      if (doc) {
        doc.open();
        doc.write(html);
        doc.close();
      }
      setTimeout(() => {
        iframe.remove();
      }, 30000);
      return { success: true, message: 'Faktur penjualan berhasil dikirim ke dialog printer!' };
    }

    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    return { success: true, message: 'Jendela cetak faktur berhasil dibuka.' };
  } catch (err: any) {
    return { success: false, message: 'Gagal mencetak faktur: ' + err.message };
  }
}

