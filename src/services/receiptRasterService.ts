import QRCode from 'qrcode';
import type { Transaction } from '../types';
import type { PrinterConfig } from '../components/PrinterSettingsModal';

function formatRupiah(num: number): string {
  const n = Math.round(Number(num) || 0);
  const sign = n < 0 ? '-' : '';
  return sign + 'Rp ' + Math.abs(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

const ESC = 0x1b;
const GS = 0x1d;

function resolveCanvasWidthDots(config: PrinterConfig): number {
  const is80 = config.paperWidth === '80mm';
  const mm = Number(config.printableWidthMm) || 0;
  if (is80) {
    if (mm > 0 && mm < 64) return 512;
    return 576; // Lebar penuh 80mm thermal (576 dots @ 203 DPI)
  }
  if (mm > 0 && mm < 42) return 352;
  return 384; // Lebar penuh 58mm thermal (384 dots @ 203 DPI)
}

function loadImageSafe(src: string): Promise<HTMLImageElement | null> {
  if (!src || /images\.unsplash\.com/i.test(src)) return Promise.resolve(null);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 2000);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    img.src = src;
  });
}

async function generateQrCanvasSafe(text: string, sizePx: number): Promise<HTMLCanvasElement | null> {
  try {
    const c = document.createElement('canvas');
    await QRCode.toCanvas(c, String(text || 'KETOKO-POS'), {
      width: sizePx,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#000000', light: '#ffffff' }
    });
    return c;
  } catch {
    return null;
  }
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const clean = String(text ?? '').trim();
  if (!clean) return [''];
  if (ctx.measureText(clean).width <= maxWidth) return [clean];
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else {
      if (cur) lines.push(cur);
      if (ctx.measureText(w).width <= maxWidth) {
        cur = w;
      } else {
        // Hard-split very long token
        let part = '';
        for (const ch of w) {
          if (ctx.measureText(part + ch).width > maxWidth && part) {
            lines.push(part);
            part = ch;
          } else {
            part += ch;
          }
        }
        cur = part;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function draw1DBarcode(
  ctx: CanvasRenderingContext2D,
  code: string,
  centerX: number,
  y: number,
  maxWidth: number,
  barHeight: number
) {
  // Deterministic high-contrast 1D bar pattern matching Preview visual
  const str = String(code || 'TRX');
  const bars: number[] = [3, 1, 2, 2, 1, 3, 2, 1, 4, 1, 2, 3, 1, 2, 2, 3, 1, 2, 4, 1, 2, 1, 3, 2, 1, 3, 1, 2, 3];
  for (let i = 0; i < Math.min(14, str.length); i++) {
    const ch = str.charCodeAt(i);
    bars.push((ch % 3) + 1);
    bars.push(((ch >> 2) % 2) + 1);
  }
  bars.push(3, 1, 2, 1, 3);

  const totalUnits = bars.reduce((a, b) => a + b, 0);
  const unitW = Math.max(2, Math.floor(Math.min(maxWidth, totalUnits * 3) / totalUnits));
  const totalW = totalUnits * unitW;
  let x = Math.round(centerX - totalW / 2);

  ctx.fillStyle = '#000000';
  for (let i = 0; i < bars.length; i++) {
    const w = bars[i] * unitW;
    if (i % 2 === 0) {
      ctx.fillRect(x, y, w, barHeight);
    }
    x += w;
  }
}

function drawDashedLine(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, dashLen = 8, gapLen = 6, lineWidth = 2) {
  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = lineWidth;
  ctx.setLineDash([dashLen, gapLen]);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function drawSolidLine(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number, lineWidth = 2) {
  ctx.save();
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = lineWidth;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.restore();
}

function drawDoubleLine(ctx: CanvasRenderingContext2D, x1: number, x2: number, y: number) {
  drawSolidLine(ctx, x1, x2, y, 2);
  drawSolidLine(ctx, x1, x2, y + 5, 2);
}

/**
 * Menggambar struk persis seperti Live Preview Pengaturan Printer (4 gaya: modern, classic, detailed, compact)
 * ke Canvas monokrom 1-bit beresolusi penuh printhead (576 dot @ 80mm, 384 dot @ 58mm),
 * lalu mengemasnya langsung ke byte RAW ESC/POS GS v 0 (0 garis putih putus, 100% identik dengan Preview!).
 */
export async function buildReceiptRasterEscpos(
  transaction: Transaction,
  config: PrinterConfig
): Promise<Uint8Array | null> {
  if (typeof document === 'undefined') return null;

  const W = resolveCanvasWidthDots(config);
  const is80 = config.paperWidth === '80mm';
  const style = config.receiptStyle || 'classic';
  const pad = is80 ? 4 : 2;
  const contentW = W - pad * 2;
  const cx = Math.round(W / 2);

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
  const queueNo = String(transaction.receipt_number || '042').slice(-3);

  const [logoImg, qrCanvas] = await Promise.all([
    config.showLogo && config.logoUrl ? loadImageSafe(config.logoUrl) : Promise.resolve(null),
    config.showBarcodeFooter && (style === 'modern' || style === 'detailed' || style === 'compact')
      ? generateQrCanvasSafe(transaction.receipt_number, style === 'compact' ? (is80 ? 110 : 88) : is80 ? 156 : 124)
      : Promise.resolve(null)
  ]);

  // Helper 2-pass layout: pass 1 mengukur tinggi persis, pass 2 menggambar bersih tanpa potongan
  const renderPass = (ctx: CanvasRenderingContext2D): number => {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, ctx.canvas.height);
    ctx.fillStyle = '#000000';
    ctx.textBaseline = 'top';

    const sans = 'Arial, "Segoe UI", Tahoma, sans-serif';
    const mono = '"Consolas", "Courier New", monospace';

    let y = 10;

    const drawCenteredWrapped = (text: string, font: string, lineH: number, maxW = contentW) => {
      ctx.font = font;
      ctx.textAlign = 'center';
      for (const l of wrapCanvasText(ctx, text, maxW)) {
        ctx.fillText(l, cx, y);
        y += lineH;
      }
      ctx.textAlign = 'left';
    };

    const drawLR = (
      leftText: string,
      rightText: string,
      fontLeft: string,
      fontRight: string,
      lineH: number,
      leftIndent = 0
    ) => {
      ctx.font = fontRight;
      const rw = ctx.measureText(rightText).width;
      const maxLeftW = Math.max(60, contentW - leftIndent - rw - 10);
      ctx.font = fontLeft;
      let lt = leftText;
      while (lt.length > 3 && ctx.measureText(lt).width > maxLeftW) {
        lt = lt.slice(0, -1);
      }
      ctx.textAlign = 'left';
      ctx.fillText(lt, pad + leftIndent, y);
      ctx.font = fontRight;
      ctx.textAlign = 'right';
      ctx.fillText(rightText, W - pad, y);
      ctx.textAlign = 'left';
      y += lineH;
    };

    const drawLogoIfPresent = (maxW: number, maxH: number) => {
      if (!logoImg) return;
      const scale = Math.min(1, maxW / Math.max(1, logoImg.width), maxH / Math.max(1, logoImg.height));
      const lw = Math.round(logoImg.width * scale);
      const lh = Math.round(logoImg.height * scale);
      ctx.drawImage(logoImg, Math.round(cx - lw / 2), y, lw, lh);
      y += lh + 10;
    };

    // =========================================================================
    // 1. KLASIK TOKO (SUPERMARKET POS - UPPERCASE, GARIS = & -, 1D BARCODE)
    // =========================================================================
    if (style === 'classic') {
      const up = (s: string) => String(s ?? '').toUpperCase();
      const fTitle = `900 ${is80 ? 33 : 25}px ${mono}`;
      const fSub = `bold ${is80 ? 23 : 18}px ${mono}`;
      const fBody = `900 ${is80 ? 25 : 19}px ${mono}`;
      const fSmall = `bold ${is80 ? 22 : 17}px ${mono}`;
      const fTotal = `900 ${is80 ? 30 : 23}px ${mono}`;
      const lhBody = is80 ? 33 : 25;
      const lhSmall = is80 ? 28 : 22;

      drawLogoIfPresent(is80 ? 220 : 160, is80 ? 100 : 76);

      drawDoubleLine(ctx, pad, W - pad, y);
      y += 12;

      drawCenteredWrapped(up(storeTitle), fTitle, is80 ? 32 : 25);
      for (const sub of storeSubLines) {
        drawCenteredWrapped(up(sub), fSub, lhSmall);
      }
      y += 4;
      drawDoubleLine(ctx, pad, W - pad, y);
      y += 14;

      if (config.showQueueNumber) {
        drawCenteredWrapped(`*** NO. ANTRIAN: ${up(queueNo)} ***`, fBody, lhBody);
        drawDashedLine(ctx, pad, W - pad, y + 2);
        y += 12;
      }

      drawLR(`NO: ${up(transaction.receipt_number)}`, `(${up(transaction.payment_method)})`, fSmall, fSmall, lhSmall);
      drawLR(`TGL: ${dateStr}`, `JAM: ${timeStr}`, fSmall, fSmall, lhSmall);
      if (config.showCashier) {
        ctx.font = fSmall;
        ctx.fillText(`KASIR: ${up(transaction.cashier_name || 'KASIR')}`, pad, y);
        y += lhSmall;
      }
      if (showRealCustomer) {
        ctx.font = fBody;
        ctx.fillText(`PLG: ${up(cleanCustomer)}`, pad, y);
        y += lhSmall;
      }
      if (transaction.member_code) {
        ctx.font = fSmall;
        ctx.fillText(`NIK: ${up(transaction.member_code)}`, pad, y);
        y += lhSmall;
      }
      if (transaction.member_afdeling) {
        ctx.font = fSmall;
        ctx.fillText(`AFD: ${up(transaction.member_afdeling)}`, pad, y);
        y += lhSmall;
      }

      y += 4;
      drawDashedLine(ctx, pad, W - pad, y);
      y += 8;
      drawLR('ITEM BELANJA', 'TOTAL', fSmall, fSmall, lhSmall);
      drawDashedLine(ctx, pad, W - pad, y + 2);
      y += 12;

      for (let i = 0; i < transaction.items.length; i++) {
        const it = transaction.items[i];
        const unitLabel = up((it.unit || 'PCS').trim());
        ctx.font = fBody;
        for (const l of wrapCanvasText(ctx, `${i + 1}. ${up(it.product_name)}`, contentW)) {
          ctx.fillText(l, pad, y);
          y += lhBody - 2;
        }
        const qtyStr = `${it.qty} ${unitLabel} X ${up(formatRupiah(it.price_applied))}${it.is_wholesale ? ' [G]' : ''}`;
        drawLR(qtyStr, up(formatRupiah(it.subtotal_item)), fSmall, fBody, lhBody, is80 ? 10 : 6);
        y += 4;
      }

      drawDashedLine(ctx, pad, W - pad, y + 2);
      y += 12;

      drawLR(`SUBTOTAL (${totalItemCount} ITEM):`, up(formatRupiah(transaction.subtotal)), fSmall, fSmall, lhSmall);
      if (transaction.discount_amount > 0) {
        drawLR('POTONGAN DISKON:', '-' + up(formatRupiah(transaction.discount_amount)), fSmall, fSmall, lhSmall);
      }
      if (transaction.tax_amount > 0) {
        drawLR('PPN:', up(formatRupiah(transaction.tax_amount)), fSmall, fSmall, lhSmall);
      }

      y += 4;
      drawDashedLine(ctx, pad, W - pad, y, 8, 5, 3);
      y += 10;

      drawLR('TOTAL AKHIR :', up(formatRupiah(transaction.grand_total)), fTotal, fTotal, is80 ? 34 : 26);
      drawLR(`BAYAR (${up(transaction.payment_method)}) :`, up(formatRupiah(cashGiven)), fBody, fBody, lhBody);
      drawLR(
        transaction.payment_method === 'TEMPO' ? 'SISA PIUTANG :' : 'KEMBALIAN    :',
        up(formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue)),
        fBody,
        fBody,
        lhBody
      );

      if (transaction.member_remaining_balance !== undefined) {
        drawDashedLine(ctx, pad, W - pad, y + 2);
        y += 10;
        if (transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined) {
          drawLR('SALDO AWAL :', up(formatRupiah(transaction.member_balance_before)), fSmall, fSmall, lhSmall);
        }
        drawLR('SISA SALDO :', up(formatRupiah(transaction.member_remaining_balance)), fBody, fBody, lhBody);
      }

      if (config.showDiscountSaving && transaction.discount_amount > 0) {
        y += 6;
        const boxH = is80 ? 38 : 30;
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.strokeRect(pad, y, contentW, boxH);
        ctx.font = fSmall;
        ctx.textAlign = 'center';
        ctx.fillText(`*** ANDA HEMAT: ${up(formatRupiah(transaction.discount_amount))} ***`, cx, y + (is80 ? 9 : 7));
        ctx.textAlign = 'left';
        y += boxH + 10;
      }

      y += 4;
      drawDoubleLine(ctx, pad, W - pad, y);
      y += 14;

      for (const fl of footerLines) {
        drawCenteredWrapped(up(fl), fSmall, lhSmall);
      }

      if (config.showBarcodeFooter) {
        y += 10;
        draw1DBarcode(ctx, transaction.receipt_number, cx, y, contentW - 24, is80 ? 64 : 48);
        y += (is80 ? 64 : 48) + 8;
        drawCenteredWrapped(`*${up(transaction.receipt_number)}*`, fSmall, lhSmall);
      }

      return y + 18;
    }

    // =========================================================================
    // 2. MODERN BERSIH (CAFE & BOUTIQUE - BLACK PILL, DARK TOTAL BAR, QR CODE)
    // =========================================================================
    if (style === 'modern') {
      const fTitle = `900 ${is80 ? 36 : 26}px ${sans}`;
      const fSub = `700 ${is80 ? 23 : 18}px ${sans}`;
      const fMeta = `700 ${is80 ? 22 : 17}px ${mono}`;
      const fItemName = `900 ${is80 ? 26 : 20}px ${sans}`;
      const fItemPrice = `900 ${is80 ? 26 : 20}px ${mono}`;
      const fItemSub = `700 ${is80 ? 22 : 17}px ${mono}`;
      const fTotalLabel = `900 ${is80 ? 27 : 20}px ${sans}`;
      const fTotalVal = `900 ${is80 ? 32 : 24}px ${mono}`;
      const lh = is80 ? 33 : 25;

      drawLogoIfPresent(is80 ? 240 : 170, is80 ? 110 : 80);

      // Solid Black Pill: OFFICIAL RECEIPT
      const pillW = is80 ? 240 : 180;
      const pillH = is80 ? 34 : 26;
      drawRoundedRect(ctx, Math.round(cx - pillW / 2), y, pillW, pillH, pillH / 2);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${is80 ? 18 : 14}px ${sans}`;
      ctx.textAlign = 'center';
      ctx.fillText('OFFICIAL RECEIPT', cx, y + (is80 ? 8 : 6));
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'left';
      y += pillH + 12;

      drawCenteredWrapped(storeTitle, fTitle, is80 ? 35 : 26);
      for (const sub of storeSubLines) {
        drawCenteredWrapped(sub, fSub, is80 ? 25 : 19);
      }

      if (config.showQueueNumber) {
        y += 8;
        const qH = is80 ? 40 : 32;
        drawRoundedRect(ctx, pad, y, contentW, qH, 10);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = `900 ${is80 ? 22 : 17}px ${sans}`;
        ctx.textAlign = 'center';
        ctx.fillText(`ORDER QUEUE: #${queueNo}`, cx, y + (is80 ? 9 : 7));
        ctx.textAlign = 'left';
        y += qH + 10;
      }

      y += 6;
      drawSolidLine(ctx, pad, W - pad, y, 3);
      y += 12;

      drawLR(`TRX: #${transaction.receipt_number}`, timeStr, fMeta, fMeta, lh - 2);
      drawLR(
        `Tgl: ${dateStr}`,
        config.showCashier ? `Kasir: ${(transaction.cashier_name || 'Kasir').slice(0, 14)}` : transaction.payment_method,
        fMeta,
        fMeta,
        lh - 2
      );
      if (showRealCustomer) {
        ctx.font = `800 ${is80 ? 20 : 15}px ${sans}`;
        ctx.fillText(`Pelanggan: ${cleanCustomer}`, pad, y);
        y += lh - 2;
      }
      if (transaction.member_code) {
        ctx.font = fMeta;
        ctx.fillText(`NIK: ${transaction.member_code}`, pad, y);
        y += lh - 2;
      }
      if (transaction.member_afdeling) {
        ctx.font = fMeta;
        ctx.fillText(`Afd: ${transaction.member_afdeling}`, pad, y);
        y += lh - 2;
      }

      y += 6;
      drawDashedLine(ctx, pad, W - pad, y);
      y += 12;

      // Items (Modern 2-line format + Satuan tercetak jelas)
      for (const it of transaction.items) {
        const unitLabel = (it.unit || 'Pcs').trim();
        drawLR(it.product_name, formatRupiah(it.subtotal_item), fItemName, fItemPrice, lh);
        ctx.font = fItemSub;
        ctx.fillText(`${it.qty} ${unitLabel} x @ ${formatRupiah(it.price_applied)}${it.is_wholesale ? ' (Grosir)' : ''}`, pad, y);
        y += lh + 4;
      }

      drawDashedLine(ctx, pad, W - pad, y);
      y += 12;

      drawLR(`Subtotal (${totalItemCount} Item)`, formatRupiah(transaction.subtotal), fItemSub, fItemSub, lh);
      if (transaction.discount_amount > 0) {
        drawLR('Diskon Promo', '-' + formatRupiah(transaction.discount_amount), fItemSub, fItemSub, lh);
      }
      if (transaction.tax_amount > 0) {
        drawLR('PPN', formatRupiah(transaction.tax_amount), fItemSub, fItemSub, lh);
      }

      // SOLID BLACK ROUNDED BANNER: TOTAL BAYAR
      y += 6;
      const totH = is80 ? 54 : 44;
      drawRoundedRect(ctx, pad, y, contentW, totH, 12);
      ctx.fillStyle = '#000000';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = fTotalLabel;
      ctx.textAlign = 'left';
      ctx.fillText('TOTAL BAYAR', pad + 14, y + (is80 ? 15 : 12));
      ctx.font = fTotalVal;
      ctx.textAlign = 'right';
      ctx.fillText(formatRupiah(transaction.grand_total), W - pad - 14, y + (is80 ? 13 : 11));
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'left';
      y += totH + 12;

      drawLR(`Bayar (${transaction.payment_method})`, formatRupiah(cashGiven), fItemSub, fItemSub, lh);
      drawLR(
        transaction.payment_method === 'TEMPO' ? 'Sisa Piutang' : 'Kembalian',
        formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue),
        fItemName,
        fItemPrice,
        lh
      );

      if (transaction.member_remaining_balance !== undefined) {
        drawDashedLine(ctx, pad, W - pad, y + 4);
        y += 12;
        if (transaction.payment_method === 'SALDO' && transaction.member_balance_before !== undefined) {
          drawLR('Saldo Awal', formatRupiah(transaction.member_balance_before), fItemSub, fItemSub, lh);
        }
        drawLR('Sisa Saldo Member', formatRupiah(transaction.member_remaining_balance), fItemName, fItemPrice, lh);
      }

      if (config.showDiscountSaving && transaction.discount_amount > 0) {
        y += 6;
        const hH = is80 ? 38 : 30;
        drawRoundedRect(ctx, pad, y, contentW, hH, 8);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.font = `800 ${is80 ? 19 : 15}px ${sans}`;
        ctx.textAlign = 'center';
        ctx.fillText(`Anda Berhasil Hemat ${formatRupiah(transaction.discount_amount)}!`, cx, y + (is80 ? 9 : 7));
        ctx.textAlign = 'left';
        y += hH + 10;
      }

      y += 6;
      drawSolidLine(ctx, pad, W - pad, y, 2);
      y += 14;

      for (const fl of footerLines) {
        drawCenteredWrapped(fl, fSub, is80 ? 25 : 20);
      }

      if (config.showBarcodeFooter) {
        y += 10;
        if (qrCanvas) {
          ctx.drawImage(qrCanvas, Math.round(cx - qrCanvas.width / 2), y);
          y += qrCanvas.height + 6;
          drawCenteredWrapped(`Scan Verifikasi: ${transaction.receipt_number}`, `600 ${is80 ? 16 : 13}px ${mono}`, is80 ? 22 : 18);
        } else {
          draw1DBarcode(ctx, transaction.receipt_number, cx, y, contentW - 24, is80 ? 54 : 42);
          y += (is80 ? 54 : 42) + 8;
          drawCenteredWrapped(`*${transaction.receipt_number}*`, fMeta, lh);
        }
      }

      return y + 18;
    }

    // =========================================================================
    // 3. DETAIL RINCI (GROSIR & FAKTUR - TABEL BERGARIS & TANDA TANGAN)
    // =========================================================================
    if (style === 'detailed') {
      const fTitle = `900 ${is80 ? 32 : 24}px ${sans}`;
      const fSub = `700 ${is80 ? 22 : 17}px ${sans}`;
      const fMeta = `700 ${is80 ? 21 : 16}px ${mono}`;
      const fBold = `900 ${is80 ? 24 : 18}px ${sans}`;
      const fMonoBold = `900 ${is80 ? 24 : 18}px ${mono}`;
      const fTotal = `900 ${is80 ? 29 : 22}px ${mono}`;
      const lh = is80 ? 31 : 24;

      drawLogoIfPresent(is80 ? 220 : 160, is80 ? 96 : 72);

      drawCenteredWrapped(storeTitle.toUpperCase(), fTitle, is80 ? 31 : 24);
      for (const sub of storeSubLines) {
        drawCenteredWrapped(sub, fSub, is80 ? 24 : 18);
      }

      // Badge FAKTUR PENJUALAN GROSIR & RETAIL
      y += 6;
      const bW = Math.min(contentW - 10, is80 ? 410 : 320);
      const bH = is80 ? 32 : 26;
      drawRoundedRect(ctx, Math.round(cx - bW / 2), y, bW, bH, 6);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = `900 ${is80 ? 16 : 12}px ${sans}`;
      ctx.textAlign = 'center';
      ctx.fillText('FAKTUR PENJUALAN GROSIR & RETAIL', cx, y + (is80 ? 8 : 6));
      ctx.textAlign = 'left';
      y += bH + 10;

      drawSolidLine(ctx, pad, W - pad, y, 3);
      y += 10;

      // Bordered Meta Box
      const metaRows: Array<[string, string]> = [
        ['No. Faktur:', transaction.receipt_number],
        ['Waktu Trx:', `${dateStr} ${timeStr}`]
      ];
      if (config.showCashier) metaRows.push(['Kasir:', transaction.cashier_name || 'Kasir']);
      if (showRealCustomer) metaRows.push(['Pelanggan:', cleanCustomer]);
      if (transaction.member_code) metaRows.push(['NIK:', transaction.member_code]);
      if (transaction.member_afdeling) metaRows.push(['Afdeling:', transaction.member_afdeling]);

      const metaBoxTop = y;
      const metaBoxH = metaRows.length * (lh - 1) + 16;
      drawRoundedRect(ctx, pad, metaBoxTop, contentW, metaBoxH, 8);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.stroke();
      y += 8;
      for (const [k, v] of metaRows) {
        ctx.font = fMeta;
        ctx.textAlign = 'left';
        ctx.fillText(k, pad + 10, y);
        ctx.textAlign = 'right';
        ctx.fillText(v.slice(0, is80 ? 28 : 20), W - pad - 10, y);
        ctx.textAlign = 'left';
        y += lh - 1;
      }
      y = metaBoxTop + metaBoxH + 10;

      // Bordered Items Table
      const tblTop = y;
      // Table header (black bar white text)
      const hdrH = is80 ? 34 : 28;
      ctx.fillStyle = '#000000';
      ctx.fillRect(pad, y, contentW, hdrH);
      ctx.fillStyle = '#ffffff';
      ctx.font = `900 ${is80 ? 18 : 14}px ${sans}`;
      ctx.textAlign = 'left';
      ctx.fillText('ITEM / HARGA', pad + 10, y + (is80 ? 8 : 6));
      ctx.textAlign = 'right';
      ctx.fillText('SUBTOTAL', W - pad - 10, y + (is80 ? 8 : 6));
      ctx.fillStyle = '#000000';
      ctx.textAlign = 'left';
      y += hdrH + 8;

      for (let i = 0; i < transaction.items.length; i++) {
        const it = transaction.items[i];
        const unitLabel = (it.unit || 'Pcs').trim();
        ctx.font = fBold;
        for (const l of wrapCanvasText(ctx, `${i + 1}. ${it.product_name}`, contentW - 16)) {
          ctx.fillText(l, pad + 8, y);
          y += lh - 2;
        }
        ctx.font = fMeta;
        ctx.textAlign = 'left';
        ctx.fillText(`${it.qty} ${unitLabel} x @ ${formatRupiah(it.price_applied)}${it.is_wholesale ? ' [G]' : ''}`, pad + 12, y);
        ctx.font = fMonoBold;
        ctx.textAlign = 'right';
        ctx.fillText(formatRupiah(it.subtotal_item), W - pad - 8, y);
        ctx.textAlign = 'left';
        y += lh;
        if (i < transaction.items.length - 1) {
          drawDashedLine(ctx, pad + 6, W - pad - 6, y, 6, 6, 1.5);
          y += 8;
        }
      }
      y += 6;
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.strokeRect(pad, tblTop, contentW, y - tblTop);
      y += 10;

      // Financial Breakdown Box
      const finTop = y;
      y += 8;
      const drawFinRow = (l: string, r: string, fl: string, fr: string, rowH = lh) => {
        ctx.font = fl;
        ctx.textAlign = 'left';
        ctx.fillText(l, pad + 10, y);
        ctx.font = fr;
        ctx.textAlign = 'right';
        ctx.fillText(r, W - pad - 10, y);
        ctx.textAlign = 'left';
        y += rowH;
      };
      drawFinRow(`Subtotal (${totalItemCount} Item):`, formatRupiah(transaction.subtotal), fMeta, fMeta);
      if (transaction.tax_amount > 0) {
        drawFinRow('PPN / Pajak:', formatRupiah(transaction.tax_amount), fMeta, fMeta);
      }
      if (transaction.discount_amount > 0) {
        drawFinRow('Total Potongan Promo:', '-' + formatRupiah(transaction.discount_amount), fMeta, fMonoBold);
      }
      drawSolidLine(ctx, pad + 8, W - pad - 8, y + 2, 2);
      y += 10;
      drawFinRow('TOTAL FAKTUR:', formatRupiah(transaction.grand_total), fTotal, fTotal, is80 ? 32 : 25);
      drawFinRow(`Bayar (${transaction.payment_method}):`, formatRupiah(cashGiven), fMeta, fMeta);
      drawFinRow(
        transaction.payment_method === 'TEMPO' ? 'Sisa Piutang:' : 'Kembalian:',
        formatRupiah(transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue),
        fBold,
        fMonoBold
      );
      if (transaction.member_remaining_balance !== undefined) {
        drawDashedLine(ctx, pad + 8, W - pad - 8, y + 2);
        y += 8;
        drawFinRow('Sisa Saldo Member:', formatRupiah(transaction.member_remaining_balance), fBold, fMonoBold);
      }
      y += 6;
      drawRoundedRect(ctx, pad, finTop, contentW, y - finTop, 8);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.stroke();
      y += 14;

      // 2-Column Signature Box
      const col1X = pad + Math.round(contentW * 0.25);
      const col2X = pad + Math.round(contentW * 0.75);
      ctx.font = fMeta;
      ctx.textAlign = 'center';
      ctx.fillText('Kasir Toko,', col1X, y);
      ctx.fillText('Penerima / Pembeli,', col2X, y);
      y += is80 ? 64 : 50;
      const sigW = Math.round(contentW * 0.36);
      drawSolidLine(ctx, col1X - sigW / 2, col1X + sigW / 2, y, 2);
      drawSolidLine(ctx, col2X - sigW / 2, col2X + sigW / 2, y, 2);
      y += 6;
      ctx.fillText(`( ${(transaction.cashier_name || 'Kasir').slice(0, 14)} )`, col1X, y);
      ctx.fillText('( .................... )', col2X, y);
      ctx.textAlign = 'left';
      y += lh + 8;

      drawDashedLine(ctx, pad, W - pad, y);
      y += 12;
      for (const fl of footerLines) {
        drawCenteredWrapped(fl, fSub, is80 ? 23 : 18);
      }

      if (config.showBarcodeFooter && qrCanvas) {
        y += 8;
        ctx.drawImage(qrCanvas, Math.round(cx - qrCanvas.width / 2), y);
        y += qrCanvas.height + 6;
        drawCenteredWrapped(transaction.receipt_number, fMeta, lh);
      }

      return y + 18;
    }

    // =========================================================================
    // 4. KOMPAK HEMAT (ECO FAST-FOOD - ULTRA RAPAT 1 BARIS PER ITEM)
    // =========================================================================
    const fHead = `900 ${is80 ? 29 : 22}px ${mono}`;
    const fMeta = `700 ${is80 ? 21 : 16}px ${mono}`;
    const fRow = `800 ${is80 ? 24 : 18}px ${mono}`;
    const fTot = `900 ${is80 ? 29 : 22}px ${mono}`;
    const lh = is80 ? 29 : 23;

    drawLogoIfPresent(is80 ? 160 : 120, is80 ? 72 : 54);
    drawCenteredWrapped(`* ${storeTitle.toUpperCase()} *`, fHead, is80 ? 28 : 22);
    drawCenteredWrapped(
      `${dateStr} ${timeStr}${config.showCashier ? ` | ${transaction.cashier_name || 'Kasir'}` : ''} | #${transaction.receipt_number.slice(-6)}`,
      fMeta,
      lh
    );

    if (config.showQueueNumber) {
      y += 4;
      const qH = is80 ? 34 : 26;
      drawRoundedRect(ctx, pad, y, contentW, qH, 6);
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.font = fHead;
      ctx.textAlign = 'center';
      ctx.fillText(`ANTRIAN #${queueNo}`, cx, y + (is80 ? 6 : 4));
      ctx.textAlign = 'left';
      y += qH + 6;
    }

    if (showRealCustomer) {
      drawCenteredWrapped(cleanCustomer, fRow, lh);
    }

    drawDashedLine(ctx, pad, W - pad, y + 2);
    y += 10;

    for (const it of transaction.items) {
      const unitLabel = (it.unit || 'Pcs').trim();
      drawLR(`${it.qty} ${unitLabel} ${it.product_name}`, formatRupiah(it.subtotal_item), fRow, fRow, lh);
    }

    drawDashedLine(ctx, pad, W - pad, y + 2);
    y += 10;

    drawLR(`TOTAL (${totalItemCount}):`, formatRupiah(transaction.grand_total), fTot, fTot, is80 ? 30 : 23);
    drawLR(
      `BAYAR: ${formatRupiah(cashGiven)}`,
      `${transaction.payment_method === 'TEMPO' ? 'PIUTANG' : 'KEMBALI'}: ${formatRupiah(
        transaction.payment_method === 'TEMPO' ? Math.max(0, transaction.grand_total - cashGiven) : changeDue
      )}`,
      fMeta,
      fMeta,
      lh
    );

    if (transaction.member_remaining_balance !== undefined) {
      drawLR('SISA SALDO:', formatRupiah(transaction.member_remaining_balance), fRow, fRow, lh);
    }

    if (config.showDiscountSaving && transaction.discount_amount > 0) {
      y += 4;
      drawCenteredWrapped(`HEMAT: ${formatRupiah(transaction.discount_amount)}`, fRow, lh);
    }

    drawDashedLine(ctx, pad, W - pad, y + 2);
    y += 10;
    for (const fl of footerLines) {
      drawCenteredWrapped(fl, fMeta, lh);
    }

    if (config.showBarcodeFooter) {
      if (qrCanvas) {
        y += 6;
        ctx.drawImage(qrCanvas, Math.round(cx - qrCanvas.width / 2), y);
        y += qrCanvas.height + 6;
      } else {
        drawCenteredWrapped(`*${transaction.receipt_number}*`, fMeta, lh);
      }
    }

    return y + 14;
  };

  // Pass 1: ukur tinggi
  const measureCanvas = document.createElement('canvas');
  measureCanvas.width = W;
  measureCanvas.height = 4000;
  const measureCtx = measureCanvas.getContext('2d');
  if (!measureCtx) return null;
  const finalH = Math.min(4000, Math.max(120, Math.ceil(renderPass(measureCtx))));

  // Pass 2: render final di tinggi presisi
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = finalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  renderPass(ctx);

  const imgData = ctx.getImageData(0, 0, W, finalH).data;
  const widthBytes = W / 8;

  // Kemas ke ESC/POS GS v 0 dalam irisan vertikal 256 dot agar buffer printer tidak pernah meluap & 0 garis putih!
  const out: number[] = [
    ESC, 0x40,       // Initialize printer
    ESC, 0x61, 0x01  // Center align
  ];

  const SLICE_H = 256;
  for (let startY = 0; startY < finalH; startY += SLICE_H) {
    const h = Math.min(SLICE_H, finalH - startY);
    const xL = widthBytes & 0xff;
    const xH = (widthBytes >> 8) & 0xff;
    const yL = h & 0xff;
    const yH = (h >> 8) & 0xff;

    // GS v 0 m xL xH yL yH
    out.push(GS, 0x76, 0x30, 0x00, xL, xH, yL, yH);

    for (let y = startY; y < startY + h; y++) {
      for (let bx = 0; bx < widthBytes; bx++) {
        let byte = 0;
        const baseX = bx * 8;
        for (let bit = 0; bit < 8; bit++) {
          const idx = (y * W + (baseX + bit)) * 4;
          const lum = 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
          if (lum < 185) {
            byte |= 0x80 >> bit;
          }
        }
        out.push(byte);
      }
    }
  }

  // Feed 4 baris + Auto-Cut (bila aktif)
  out.push(ESC, 0x64, 0x04);
  if (config.autoCut !== false) {
    out.push(GS, 0x56, 0x42, 0x00);
  }

  return new Uint8Array(out);
}
