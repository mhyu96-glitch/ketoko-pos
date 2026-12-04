import { useState, useCallback, useMemo, useEffect, useRef } from 'react';
import type { CartItem, Product, Customer } from '../types';
import { db } from '../db';
import { vfdDisplay } from '../services/vfdDisplayService';
import {
  checkCustomerBranchAccess,
  getCurrentActiveStoreId,
  isCustomerBelongsToStoreOrCluster,
  type BranchAccessCheckResult
} from '../utils/customerAccess';

export interface MemberBlockedState extends BranchAccessCheckResult {
  customer: Customer;
}

export function useCart(activeStoreId?: string) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [memberId, setMemberIdState] = useState<string>('');
  const [customerName, setCustomerName] = useState<string>('');
  const memberIdRef = useRef<string>('');
  const customerNameRef = useRef<string>('');
  const lookupSeqRef = useRef<number>(0);
  const lastChangedItemRef = useRef<CartItem | null>(null);

  useEffect(() => {
    memberIdRef.current = memberId;
  }, [memberId]);

  // Pelacak definitif: catat SETIAP kali member/customerName terisi,
  // dari jalur mana pun (termasuk yang tidak lewat setMemberId).
  useEffect(() => {
    if (memberId || customerName) {
      console.warn('[MEMBER-STATE] memberId=', JSON.stringify(memberId), 'customerName=', JSON.stringify(customerName));
    }
  }, [memberId, customerName]);

  useEffect(() => {
    customerNameRef.current = customerName;
  }, [customerName]);
  const [memberBlockedInfo, setMemberBlockedInfo] = useState<MemberBlockedState | null>(null);
  const [memberDiscountPercent, setMemberDiscountPercent] = useState<number>(0);
  const [taxEnabled, setTaxEnabled] = useState<boolean>(true);
  const [taxRate, setTaxRateState] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('ketoko_tax_rate');
      if (saved !== null) {
        const parsed = parseFloat(saved);
        if (!isNaN(parsed) && parsed >= 0) return parsed;
      }
    } catch {}
    return 11;
  });

  const setTaxRate = useCallback((newRate: number) => {
    const validRate = Math.max(0, Math.min(100, isNaN(newRate) ? 0 : newRate));
    setTaxRateState(validRate);
    try {
      localStorage.setItem('ketoko_tax_rate', String(validRate));
      window.dispatchEvent(new CustomEvent('ketoko_tax_rate_changed', { detail: validRate }));
    } catch {}
  }, []);

  // Add item or increment qty with wholesale & multi-unit conversion evaluation
  const addItem = useCallback((product: Product, quantityToAdd = 1, preferredUnit?: string) => {
    const cleanId = String(product.id).trim().toLowerCase();
    const cleanBarcode = product.barcode ? String(product.barcode).trim().toLowerCase() : '';
    const baseUnit = product.unit || 'Pcs';
    const conversions = Array.isArray(product.unit_conversions) ? product.unit_conversions : [];
    const chosenConv = preferredUnit
      ? conversions.find((c) => c.unit.toLowerCase() === preferredUnit.toLowerCase())
      : undefined;

    setItems((prevItems) => {
      const existingIndex = prevItems.findIndex((item) => {
        const itemPId = String(item.product_id).trim().toLowerCase();
        const itemBc = item.barcode ? String(item.barcode).trim().toLowerCase() : '';
        const sameProd = itemPId === cleanId || (cleanBarcode && itemBc && itemBc === cleanBarcode);
        if (!sameProd) return false;
        if (chosenConv) {
          return (item.unit || '').toLowerCase() === chosenConv.unit.toLowerCase();
        }
        return true;
      });

      if (existingIndex > -1) {
        const currentItem = prevItems[existingIndex];
        const factor = currentItem.unit_factor || 1;
        const maxAllowed = product.stock > 0 ? Math.max(1, Math.floor(product.stock / factor)) : 999999;
        const newQty = Math.min(maxAllowed, currentItem.qty + quantityToAdd);
        const isConverted = factor > 1;
        const isWholesale = !isConverted && newQty >= currentItem.min_wholesale_qty;
        const priceApplied = isWholesale ? currentItem.wholesale_price : currentItem.retail_price;

        const updated = [...prevItems];
        const updatedItem: CartItem = {
          ...currentItem,
          unit_conversions: conversions.length > 0 ? conversions : currentItem.unit_conversions,
          qty: newQty,
          is_wholesale: isWholesale,
          price_applied: priceApplied,
          subtotal_item: newQty * priceApplied
        };
        updated[existingIndex] = updatedItem;
        lastChangedItemRef.current = updatedItem;
        return updated;
      } else {
        const factor = chosenConv ? Math.max(1, Number(chosenConv.factor) || 1) : 1;
        const maxAllowed = product.stock > 0 ? Math.max(1, Math.floor(product.stock / factor)) : 999999;
        const initialQty = Math.min(maxAllowed, Math.max(1, quantityToAdd));
        const activeRetail = chosenConv ? Number(chosenConv.retail_price) || product.retail_price : product.retail_price;
        const activeWholesale = chosenConv
          ? Number(chosenConv.wholesale_price || chosenConv.retail_price) || activeRetail
          : product.wholesale_price;
        const isWholesale = !chosenConv && initialQty >= product.min_wholesale_qty;
        const priceApplied = isWholesale ? activeWholesale : activeRetail;

        const newItem: CartItem = {
          product_id: product.id,
          product_name: product.name,
          buy_price: product.buy_price * factor,
          retail_price: activeRetail,
          wholesale_price: activeWholesale,
          min_wholesale_qty: product.min_wholesale_qty,
          unit: chosenConv ? chosenConv.unit : baseUnit,
          base_unit: baseUnit,
          base_retail_price: product.retail_price,
          base_wholesale_price: product.wholesale_price,
          unit_factor: factor,
          unit_conversions: conversions.length > 0 ? conversions : undefined,
          stock: product.stock,
          barcode: chosenConv?.barcode || product.barcode,
          qty: initialQty,
          is_wholesale: isWholesale,
          price_applied: priceApplied,
          subtotal_item: initialQty * priceApplied
        };
        lastChangedItemRef.current = newItem;
        return [newItem, ...prevItems];
      }
    });
  }, []);

  const changeItemUnit = useCallback((productId: string, newUnitName: string) => {
    const cleanId = String(productId).trim();
    setItems((prevItems) =>
      prevItems.map((item) => {
        if (String(item.product_id).trim() !== cleanId) return item;
        const baseUnit = item.base_unit || item.unit || 'Pcs';
        const baseRetail = item.base_retail_price ?? item.retail_price;
        const baseWholesale = item.base_wholesale_price ?? item.wholesale_price;
        const baseBuy = item.unit_factor && item.unit_factor > 1 ? item.buy_price / item.unit_factor : item.buy_price;
        const conv = (item.unit_conversions || []).find(
          (c) => c.unit.toLowerCase() === newUnitName.toLowerCase()
        );

        const factor = conv ? Math.max(1, Number(conv.factor) || 1) : 1;
        const activeRetail = conv ? Number(conv.retail_price) || baseRetail : baseRetail;
        const activeWholesale = conv
          ? Number(conv.wholesale_price || conv.retail_price) || activeRetail
          : baseWholesale;
        const isWholesale = !conv && item.qty >= item.min_wholesale_qty;
        const priceApplied = isWholesale ? activeWholesale : activeRetail;

        const nextItem: CartItem = {
          ...item,
          unit: conv ? conv.unit : baseUnit,
          unit_factor: factor,
          buy_price: baseBuy * factor,
          retail_price: activeRetail,
          wholesale_price: activeWholesale,
          is_wholesale: isWholesale,
          price_applied: priceApplied,
          subtotal_item: item.qty * priceApplied
        };
        lastChangedItemRef.current = nextItem;
        return nextItem;
      })
    );
  }, []);

  const updateQuantity = useCallback((productId: string, newQty: number) => {
    const cleanId = String(productId).trim();
    setItems((prevItems) => {
      if (newQty <= 0) {
        const remaining = prevItems.filter((item) => String(item.product_id).trim() !== cleanId);
        lastChangedItemRef.current = remaining[0] || null;
        return remaining;
      }
      return prevItems.map((item) => {
        if (String(item.product_id).trim() === cleanId) {
          const factor = item.unit_factor || 1;
          const maxAllowed = item.stock > 0 ? Math.max(1, Math.floor(item.stock / factor)) : 999999;
          const clampedQty = Math.min(maxAllowed, newQty);
          const isWholesale = factor <= 1 && clampedQty >= item.min_wholesale_qty;
          const priceApplied = isWholesale ? item.wholesale_price : item.retail_price;
          const nextItem: CartItem = {
            ...item,
            qty: clampedQty,
            is_wholesale: isWholesale,
            price_applied: priceApplied,
            subtotal_item: clampedQty * priceApplied
          };
          lastChangedItemRef.current = nextItem;
          return nextItem;
        }
        return item;
      });
    });
  }, []);

  const removeItem = useCallback((productId: string) => {
    const cleanId = String(productId).trim();
    setItems((prevItems) => {
      const remaining = prevItems.filter((item) => String(item.product_id).trim() !== cleanId);
      lastChangedItemRef.current = remaining[0] || null;
      return remaining;
    });
  }, []);

  const clearMemberBlockedInfo = useCallback(() => {
    setMemberBlockedInfo(null);
  }, []);

  const setMemberId = useCallback((id: string, nameOrDiscount?: string | number) => {
    const cleanId = (id || '').trim();
    const resolvedStoreId = activeStoreId || getCurrentActiveStoreId();
    const currentSeq = ++lookupSeqRef.current;
    memberIdRef.current = cleanId;
    setMemberIdState(cleanId);
    setMemberDiscountPercent(0);

    if (!cleanId) {
      customerNameRef.current = '';
      setCustomerName('');
      setMemberBlockedInfo(null);
      return;
    }

    const applyResolvedCustomer = (cust: Customer, explicitSelect: boolean) => {
      if (currentSeq !== lookupSeqRef.current) return false;
      const access = checkCustomerBranchAccess(cust, resolvedStoreId);
      if (!access.allowed) {
        customerNameRef.current = '';
        setCustomerName('');
        setMemberBlockedInfo({ ...access, customer: cust });
        if (explicitSelect) {
          memberIdRef.current = '';
          setMemberIdState('');
        }
        return false;
      }
      setMemberBlockedInfo(null);
      customerNameRef.current = cust.name;
      setCustomerName(cust.name);
      return true;
    };

    if (typeof nameOrDiscount === 'string' && nameOrDiscount.trim()) {
      const fallbackName = nameOrDiscount.trim();
      (async () => {
        try {
          const custById = await db.customers.get(cleanId);
          if (currentSeq !== lookupSeqRef.current) return;
          if (custById) {
            applyResolvedCustomer(custById, true);
            return;
          }
        } catch {}
        if (currentSeq !== lookupSeqRef.current) return;
        setMemberBlockedInfo(null);
        customerNameRef.current = fallbackName;
        setCustomerName(fallbackName);
      })();
      return;
    }

    setMemberBlockedInfo(null);

    // Resolusi cerdas identitas pelanggan (ID, Kode, No HP, atau Nama)
    (async () => {
      try {
        // 1. Cari via ID eksak
        const custById = await db.customers.get(cleanId);
        if (currentSeq !== lookupSeqRef.current) return;
        if (custById && custById.name && isCustomerBelongsToStoreOrCluster(custById.store_id, resolvedStoreId)) {
          applyResolvedCustomer(custById, false);
          return;
        }

        // 2. Cari via Kode Pelanggan (case-insensitive)
        const custByCode = await db.customers.where('code').equalsIgnoreCase(cleanId).first();
        if (currentSeq !== lookupSeqRef.current) return;
        if (custByCode && custByCode.name && isCustomerBelongsToStoreOrCluster(custByCode.store_id, resolvedStoreId)) {
          applyResolvedCustomer(custByCode, false);
          return;
        }

        // 3. Cari via No HP
        const custByPhone = await db.customers.where('phone').equalsIgnoreCase(cleanId).first();
        if (currentSeq !== lookupSeqRef.current) return;
        if (custByPhone && custByPhone.name && isCustomerBelongsToStoreOrCluster(custByPhone.store_id, resolvedStoreId)) {
          applyResolvedCustomer(custByPhone, false);
          return;
        }

        // 4. Cari via Nama Pelanggan (case-insensitive)
        const custByName = await db.customers.where('name').equalsIgnoreCase(cleanId).first();
        if (currentSeq !== lookupSeqRef.current) return;
        if (custByName && custByName.name && isCustomerBelongsToStoreOrCluster(custByName.store_id, resolvedStoreId)) {
          applyResolvedCustomer(custByName, false);
          return;
        }

        // 5. In-Memory Search: Hanya kunci otomatis jika benar-benar identik (exact match) dengan kode, nama lengkap, atau nomor HP
        const allCusts = await db.customers.toArray();
        if (currentSeq !== lookupSeqRef.current) return;
        const clusterCusts = allCusts.filter(c => isCustomerBelongsToStoreOrCluster(c.store_id, resolvedStoreId));
        const lower = cleanId.toLowerCase();
        const cleanDigits = cleanId.replace(/[^0-9]/g, '');
        const exactMatch = clusterCusts.find(c => {
          const cName = (c.name || '').trim().toLowerCase();
          const cCode = (c.code || '').trim().toLowerCase();
          const cPhone = (c.phone || '').replace(/[^0-9]/g, '');
          return (
            cName === lower ||
            cCode === lower ||
            (cleanDigits.length >= 7 && cPhone === cleanDigits)
          );
        });

        if (exactMatch && exactMatch.name) {
          applyResolvedCustomer(exactMatch, false);
          return;
        }

        // Jika hanya mengetik sebagian kata (query parsial untuk dropdown suggestions):
        // Biarkan customerName kosong agar kasir bebas melihat dan memilih daftar member di dropdown autocomplete
        customerNameRef.current = '';
        setCustomerName('');
      } catch (err) {
        console.warn('[useCart] Gagal mencari data pelanggan:', err);
      }
    })();
  }, [activeStoreId]);

  // Sinkronisasi otomatis data pelanggan yang sedang dipilih jika terjadi pembaruan di latar belakang
  // Menggunakan memberIdRef & customerNameRef terkini agar member yang sudah di-reset saat Transaksi Baru tidak pernah muncul kembali!
  useEffect(() => {
    const resolvedStoreId = activeStoreId || getCurrentActiveStoreId();
    const handleCustUpdated = (cust: any) => {
      if (!cust) return;
      const cleanMember = (memberIdRef.current || '').trim().toLowerCase();
      const cleanCustName = (customerNameRef.current || '').trim().toLowerCase();
      console.warn('[MEMBER-SYNC] custUpdated:', cust?.id, cust?.name, '| memberRef=', JSON.stringify(memberIdRef.current), 'custNameRef=', JSON.stringify(customerNameRef.current));
      if (!cleanMember && !cleanCustName) return;

      const matches =
        (cleanMember && (
          cust.id?.toLowerCase() === cleanMember ||
          cust.code?.toLowerCase() === cleanMember ||
          cust.phone?.toLowerCase() === cleanMember
        )) ||
        (cleanCustName && cust.name?.toLowerCase() === cleanCustName);

      if (matches && cust.name) {
        const access = checkCustomerBranchAccess(cust, resolvedStoreId);
        if (!access.allowed) {
          memberIdRef.current = '';
          customerNameRef.current = '';
          setMemberIdState('');
          setCustomerName('');
          setMemberBlockedInfo({ ...access, customer: cust });
          return;
        }
        setMemberBlockedInfo(null);
        console.warn('[MEMBER-SYNC] SET customerName=', cust.name, 'dari custUpdated');
        customerNameRef.current = cust.name;
        setCustomerName(cust.name);
      }
    };

    const handleCustDeleted = (id: string) => {
      if (!id) return;
      const cleanMember = (memberIdRef.current || '').trim().toLowerCase();
      if (cleanMember && (id.toLowerCase() === cleanMember)) {
        memberIdRef.current = '';
        customerNameRef.current = '';
        setMemberIdState('');
        setCustomerName('');
      }
    };

    const onDomUpdate = (e: any) => handleCustUpdated(e?.detail?.customer || e?.detail);
    const onDomDelete = (e: any) => handleCustDeleted(e?.detail?.id);

    window.addEventListener('ketoko_customer_updated', onDomUpdate);
    window.addEventListener('ketoko_customer_deleted', onDomDelete);

    let bc: BroadcastChannel | null = null;
    try {
      if (typeof BroadcastChannel !== 'undefined') {
        bc = new BroadcastChannel('ketoko_customer_sync');
        bc.onmessage = (event) => {
          if (event.data?.type === 'CUSTOMER_UPDATED' && event.data.customer) {
            handleCustUpdated(event.data.customer);
          } else if (event.data?.type === 'CUSTOMER_DELETED' && event.data.id) {
            handleCustDeleted(event.data.id);
          }
        };
      }
    } catch {}

    return () => {
      window.removeEventListener('ketoko_customer_updated', onDomUpdate);
      window.removeEventListener('ketoko_customer_deleted', onDomDelete);
      if (bc) bc.close();
    };
  }, [activeStoreId]);

  const clearCart = useCallback(() => {
    lookupSeqRef.current++;
    memberIdRef.current = '';
    customerNameRef.current = '';
    lastChangedItemRef.current = null;
    setItems([]);
    setMemberIdState('');
    setCustomerName('');
    setMemberBlockedInfo(null);
    setMemberDiscountPercent(0);
  }, []);

  // Summary Calculations
  const { subtotal, wholesaleSavings, discountAmount, taxAmount, grandTotal, totalItemCount } = useMemo(() => {
    let sub = 0;
    let savings = 0;
    let totalItems = 0;

    for (const item of items) {
      sub += item.subtotal_item;
      totalItems += item.qty;
      if (item.is_wholesale) {
        savings += item.qty * (item.retail_price - item.wholesale_price);
      }
    }

    // Diskon pelanggan telah dihilangkan secara menyeluruh (0%)
    const disc = 0;
    
    // Tax (PPN) based on dynamic taxRate
    const taxableBase = sub;
    const tax = taxEnabled ? Math.round(taxableBase * (taxRate / 100)) : 0;
    const grand = taxableBase + tax;

    return {
      subtotal: sub,
      wholesaleSavings: savings,
      discountAmount: disc,
      taxAmount: tax,
      grandTotal: grand,
      totalItemCount: totalItems
    };
  }, [items, taxEnabled, taxRate]);

  // Broadcast cart changes in real-time to Customer Facing Display & USB VFD Pole Display
  useEffect(() => {
    vfdDisplay.showCart(items, grandTotal, lastChangedItemRef.current);
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        const channel = new BroadcastChannel('ketoko_customer_display');
        channel.postMessage({
          type: 'CART_UPDATE',
          items: items.map(it => ({
            name: it.product_name,
            qty: it.qty,
            price: it.price_applied,
            subtotal: it.subtotal_item,
            unit: it.unit || 'Pcs'
          })),
          customerName,
          memberId,
          discount: discountAmount,
          tax: taxAmount,
          subtotal,
          grandTotal
        });
        channel.close();
      }
    } catch (e) {
      // Ignore broadcast errors
    }
  }, [items, customerName, memberId, discountAmount, taxAmount, subtotal, grandTotal]);

  return {
    items,
    memberId,
    customerName,
    setCustomerName,
    setMemberId,
    memberBlockedInfo,
    clearMemberBlockedInfo,
    memberDiscountPercent,
    setMemberDiscountPercent,
    taxEnabled,
    setTaxEnabled,
    taxRate,
    setTaxRate,
    addItem,
    updateQuantity,
    changeItemUnit,
    removeItem,
    clearCart,
    subtotal,
    wholesaleSavings,
    discountAmount,
    taxAmount,
    grandTotal,
    totalItemCount
  };
}

