import React, { useEffect, useMemo, useRef, useState } from 'react';
import { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowRight,
  Banknote,
  Check,
  CheckCircle2,
  ClipboardList,
  Clock,
  Copy,
  ExternalLink,
  ImagePlus,
  Loader2,
  MapPin,
  Minus,
  PackageCheck,
  Pencil,
  Plus,
  QrCode,
  ShieldCheck,
  ShoppingBasket,
  Smartphone,
  Sparkles,
  Store,
  Trash2,
  X,
} from 'lucide-react';
import { Product, StockMatrix } from '../data/products';
import { ProductImage } from './ProductImage';
import {
  FULFILMENT_OPTIONS,
  FulfilmentMode,
  STORE_MAP,
  STORES,
  StoreId,
  StoreInfo,
} from '../data/stores';
import {
  findCompleteFulfilmentShops,
  StockQtyResolver,
} from '../utils/chithaMatcher';
import {
  computeLinePrice,
  formatBaseQty,
  formatPricePerUnit,
} from '../utils/unitMath';
import { evaluateLiveShopStatus } from '../utils/shopHours';
import { formatFirestoreCheckoutError } from '../firebase';
import {
  placeTrackedOrder,
  placeUpiQrOrderWithUtr,
  revalidateShopBasketLive,
  saveCustomerAddress,
  selectDefaultCustomerAddress,
  updateUserAccountProfile,
  upsertCustomerProfileDoc,
} from '../services/kiranaDb';
import {
  buildUpiAppDeepLink,
  buildUpiPaymentUri,
  detectMobileDevice,
  formatExactInr,
  generateUniqueOrderNumber,
  generateUpiQrDataUrl,
  isValidMerchantUpiId,
  isValidUtrNumber,
  launchUpiPaymentIntent,
  normalizeUtrNumber,
  uploadPaymentScreenshot,
} from '../services/upiPayments';
import { buildShopCatalog } from '../services/kiranaDb';
import { isCustomerVisibleProduct, hasValidProductPrice } from '../data/products';
import {
  AddressLabel,
  CartItem,
  CustomerProfile,
  KiranaOrderItem,
  Language,
  PaymentMethod,
  PlacedOrder,
  ProductUnitConfig,
  SavedAddress,
  ShopInventoryRecord,
  ShopOwnershipDoc,
  ShopServiceability,
  UpiChannel,
  UserLocation,
} from '../types';

export interface GroceryListExcludedSummaryItem {
  uid: string;
  productId: string | null;
  nameEn: string;
  nameKn: string;
  requestedLabel: string;
  status: 'available-nearby' | 'unavailable-everywhere';
  reasonEn: string;
  reasonKn: string;
  nearbyShopNameEn?: string;
  nearbyShopNameKn?: string;
  nearbyDistanceKm?: number;
}

export interface GroceryListExclusionNotice {
  storeId: StoreId;
  excludedItems: GroceryListExcludedSummaryItem[];
  completeAlternativeShopId?: StoreId | null;
  completeAlternativeShopNameEn?: string;
  completeAlternativeShopNameKn?: string;
  completeAlternativeDistanceKm?: number;
}

const UPI_APP_OPTIONS: Array<{
  id: UpiChannel;
  labelEn: string;
  labelKn: string;
  badgeText: string;
  badgeBg: string;
  badgeFg: string;
}> = [
  {
    id: 'Google Pay',
    labelEn: 'Google Pay',
    labelKn: 'ಗೂಗಲ್ ಪೇ',
    badgeText: 'G',
    badgeBg: '#EBF3FE',
    badgeFg: '#1A56DB',
  },
  {
    id: 'PhonePe',
    labelEn: 'PhonePe',
    labelKn: 'ಫೋನ್‌ಪೇ',
    badgeText: 'Pe',
    badgeBg: '#F3EEFB',
    badgeFg: '#5F259F',
  },
  {
    id: 'Paytm',
    labelEn: 'Paytm',
    labelKn: 'ಪೇಟಿಎಂ',
    badgeText: 'Pt',
    badgeBg: '#E6F5FC',
    badgeFg: '#0070BA',
  },
  {
    id: 'BHIM UPI',
    labelEn: 'BHIM UPI',
    labelKn: 'ಭೀಮ್ UPI',
    badgeText: 'BH',
    badgeBg: '#FFF1E6',
    badgeFg: '#C85012',
  },
  {
    id: 'Other UPI Apps',
    labelEn: 'Other UPI Apps',
    labelKn: 'ಇತರೆ UPI ಆ್ಯಪ್',
    badgeText: 'QR',
    badgeBg: '#EAF5EE',
    badgeFg: '#236B48',
  },
];

interface BasketBarAndDrawerProps {
  lang: Language;
  cartStoreId: StoreId;
  cart: CartItem[];
  catalogMap: Record<string, Product>;
  stockMatrix: StockMatrix;
  getStockQty: StockQtyResolver;
  getUnitConfigForStore: (product: Product, storeId: StoreId) => ProductUnitConfig;
  storeDistances: Record<StoreId, number>;
  hasConfirmedLocation: boolean;
  cartStoreServiceability: ShopServiceability;
  cartStoreOwnership?: ShopOwnershipDoc;
  fulfilmentMode: FulfilmentMode;
  onSelectFulfilment: (mode: FulfilmentMode) => void;
  onOpenLocationPicker: () => void;
  isDrawerOpen: boolean;
  onOpenDrawer: () => void;
  onCloseDrawer: () => void;
  onUpdateCartQty: (productId: string, deltaBaseQty: number) => void;
  onSwitchEntireBasketToShop: (targetStoreId: StoreId) => void;
  onClearCart: () => void;
  onPlaceOrder: (order: PlacedOrder) => void;
  lastOrder: PlacedOrder | null;
  onDismissLastOrder: () => void;
  user: User | null;
  customerProfile: CustomerProfile;
  onOpenCustomerOrders: () => void;
  registeredStores?: StoreInfo[];
  allShopsInventory?: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships?: Partial<Record<StoreId, ShopOwnershipDoc>>;
  tempMissingCount?: number;
  onOpenSmartBasketFulfillment?: (step?: 'browse' | 'matches') => void;
  groceryListExclusionNotice?: GroceryListExclusionNotice | null;
  onDismissGroceryListExclusionNotice?: () => void;
  onRemoveUnavailableCartItems?: (
    productIds: string[],
    excludedSummaries?: GroceryListExcludedSummaryItem[]
  ) => void;
  onCancelOrder?: () => void;
  savedAddresses?: SavedAddress[];
  activeSavedAddress?: SavedAddress | null;
  userLocation?: UserLocation | null;
  onAddressAndProfileSaved?: (payload: {
    address: SavedAddress;
    name: string;
    mobile: string;
  }) => void;
}

export const BasketBarAndDrawer: React.FC<BasketBarAndDrawerProps> = ({
  lang,
  cartStoreId,
  cart,
  catalogMap,
  stockMatrix,
  getStockQty,
  getUnitConfigForStore,
  storeDistances,
  hasConfirmedLocation,
  cartStoreServiceability,
  cartStoreOwnership,
  fulfilmentMode,
  onSelectFulfilment,
  onOpenLocationPicker,
  isDrawerOpen,
  onOpenDrawer,
  onCloseDrawer,
  onUpdateCartQty,
  onSwitchEntireBasketToShop,
  onClearCart,
  onPlaceOrder,
  lastOrder,
  onDismissLastOrder,
  user,
  customerProfile,
  onOpenCustomerOrders,
  registeredStores = STORES,
  allShopsInventory,
  shopOwnerships = {},
  tempMissingCount = 0,
  onOpenSmartBasketFulfillment,
  groceryListExclusionNotice = null,
  onDismissGroceryListExclusionNotice,
  onRemoveUnavailableCartItems,
  onCancelOrder,
  savedAddresses = [],
  activeSavedAddress = null,
  userLocation = null,
  onAddressAndProfileSaved,
}) => {
  const [customerName, setCustomerName] = useState(
    customerProfile.name || user?.displayName || ''
  );
  const [customerPhone, setCustomerPhone] = useState(
    customerProfile.mobile || ''
  );
  const [customerAddress, setCustomerAddress] = useState(
    activeSavedAddress?.formattedAddress || customerProfile.address || ''
  );

  // Flipkart/Amazon-style Delivery Address & Contact Confirmation + Inline Editor
  const [deliveryAddressConfirmed, setDeliveryAddressConfirmed] =
    useState(false);
  const [pickupContactConfirmed, setPickupContactConfirmed] =
    useState(false);
  const [pickupContactError, setPickupContactError] = useState<string | null>(
    null
  );
  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [addressEditorMode, setAddressEditorMode] = useState<'edit' | 'new'>(
    'edit'
  );
  const [savingAddress, setSavingAddress] = useState(false);
  const [switchingSavedAddrId, setSwitchingSavedAddrId] = useState<string | null>(
    null
  );
  const [addressFormError, setAddressFormError] = useState<string | null>(null);
  const [addrLabel, setAddrLabel] = useState<AddressLabel>(
    activeSavedAddress?.label || 'Home'
  );
  const [addrName, setAddrName] = useState(
    customerProfile.name || user?.displayName || ''
  );
  const [addrMobile, setAddrMobile] = useState(customerProfile.mobile || '');
  const [addrHouse, setAddrHouse] = useState(
    activeSavedAddress?.houseNumber || ''
  );
  const [addrStreet, setAddrStreet] = useState(
    activeSavedAddress?.streetName || ''
  );
  const [addrArea, setAddrArea] = useState(activeSavedAddress?.area || '');
  const [addrLandmark, setAddrLandmark] = useState(
    activeSavedAddress?.landmark || ''
  );
  const [addrCity, setAddrCity] = useState(
    activeSavedAddress?.city || 'Shivamogga'
  );
  const [addrPincode, setAddrPincode] = useState(
    activeSavedAddress?.pincode || ''
  );

  // Payment method state: UPI App / QR Code or Cash on Delivery (COD)
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('UPI');
  const [upiChannel, setUpiChannel] = useState<UpiChannel>('Google Pay');
  const [utrInput, setUtrInput] = useState('');
  const [screenshotFile, setScreenshotFile] = useState<File | null>(null);
  const [screenshotPreviewUrl, setScreenshotPreviewUrl] = useState<string | null>(
    null
  );
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<{
    isMobile: boolean;
    isIos: boolean;
  }>(() => detectMobileDevice());
  const [showQrAlternative, setShowQrAlternative] = useState(false);
  const [upiLaunchStatus, setUpiLaunchStatus] = useState<
    'idle' | 'launching' | 'opened' | 'unavailable' | 'cancelled'
  >('idle');
  const [upiLaunchNotice, setUpiLaunchNotice] = useState<string | null>(null);
  const [copiedMerchantUpi, setCopiedMerchantUpi] = useState(false);
  const [copiedUtrReceipt, setCopiedUtrReceipt] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittingPhase, setSubmittingPhase] = useState<
    'idle' | 'validating' | 'uploading' | 'saving'
  >('idle');
  const [formError, setFormError] = useState<string | null>(null);
  const [stockConflictDetected, setStockConflictDetected] = useState(false);
  const [showReviewGroceryList, setShowReviewGroceryList] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const upiLaunchCancelRef = useRef<(() => void) | null>(null);
  const lastConfirmedSavedIdRef = useRef<string | null>(null);
  const submitInFlightRef = useRef<boolean>(false);

  useEffect(() => {
    const syncDevice = () => setDeviceInfo(detectMobileDevice());
    syncDevice();
    window.addEventListener('resize', syncDevice);
    return () => window.removeEventListener('resize', syncDevice);
  }, []);

  useEffect(() => {
    setCustomerName(customerProfile.name || user?.displayName || '');
    setCustomerPhone(customerProfile.mobile || '');
    const bestAddr =
      activeSavedAddress?.formattedAddress || customerProfile.address || '';
    if (bestAddr) {
      setCustomerAddress(bestAddr);
    }
  }, [customerProfile, user, activeSavedAddress]);

  const populateAddressFormFromState = () => {
    setAddressEditorMode(activeSavedAddress ? 'edit' : 'new');
    setAddrLabel(activeSavedAddress?.label || 'Home');
    setAddrName(customerName || customerProfile.name || user?.displayName || '');
    setAddrMobile(customerPhone || customerProfile.mobile || '');
    setAddrHouse(activeSavedAddress?.houseNumber || '');
    setAddrStreet(activeSavedAddress?.streetName || '');
    setAddrArea(activeSavedAddress?.area || '');
    setAddrLandmark(activeSavedAddress?.landmark || '');
    setAddrCity(activeSavedAddress?.city || 'Shivamogga');
    setAddrPincode(activeSavedAddress?.pincode || '');
    setAddressFormError(null);
  };

  const populateNewAddressForm = () => {
    setAddressEditorMode('new');
    setAddrLabel(savedAddresses.length > 0 ? 'Other' : 'Home');
    setAddrName(customerName || customerProfile.name || user?.displayName || '');
    setAddrMobile(customerPhone || customerProfile.mobile || '');
    setAddrHouse('');
    setAddrStreet('');
    setAddrArea('');
    setAddrLandmark('');
    setAddrCity(activeSavedAddress?.city || 'Shivamogga');
    setAddrPincode('');
    setAddressFormError(null);
  };

  useEffect(() => {
    if (!isDrawerOpen) {
      setDeliveryAddressConfirmed(false);
      setPickupContactConfirmed(false);
      setPickupContactError(null);
      setIsEditingAddress(false);
      setAddressFormError(null);
      upiLaunchCancelRef.current?.();
      upiLaunchCancelRef.current = null;
      setUpiLaunchStatus('idle');
    }
  }, [isDrawerOpen]);

  useEffect(() => {
    if (
      lastConfirmedSavedIdRef.current &&
      lastConfirmedSavedIdRef.current === activeSavedAddress?.id
    ) {
      lastConfirmedSavedIdRef.current = null;
      return;
    }
    setDeliveryAddressConfirmed(false);
  }, [activeSavedAddress?.id, cartStoreId]);

  useEffect(() => {
    return () => {
      upiLaunchCancelRef.current?.();
    };
  }, []);

  // Clean up object URL when screenshot changes or unmounts
  useEffect(() => {
    return () => {
      if (screenshotPreviewUrl) {
        URL.revokeObjectURL(screenshotPreviewUrl);
      }
    };
  }, [screenshotPreviewUrl]);

  const [barBounceTick, setBarBounceTick] = useState(0);
  const prevCartSigRef = useRef<string | null>(null);
  const cartQuantitySig = useMemo(
    () => cart.map((item) => `${item.productId}:${item.quantity}`).join('|'),
    [cart]
  );

  useEffect(() => {
    if (prevCartSigRef.current === null) {
      prevCartSigRef.current = cartQuantitySig;
      return;
    }
    if (prevCartSigRef.current !== cartQuantitySig) {
      prevCartSigRef.current = cartQuantitySig;
      setBarBounceTick((t) => t + 1);
    }
  }, [cartQuantitySig]);

  const [liveNow, setLiveNow] = useState<Date>(() => new Date());

  useEffect(() => {
    const tick = () => setLiveNow(new Date());
    const timer = setInterval(tick, 15000);
    const onVis = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  const registeredStoreMap = useMemo(
    () => Object.fromEntries(registeredStores.map((s) => [s.id, s])),
    [registeredStores]
  );
  const basketStore =
    registeredStoreMap[cartStoreId] ?? STORE_MAP[cartStoreId] ?? STORES[0];
  const liveStatus = evaluateLiveShopStatus(
    basketStore,
    cartStoreOwnership,
    liveNow
  );
  const isOutsideDeliveryArea =
    hasConfirmedLocation &&
    cartStoreServiceability.isDeliveryAvailable === false;
  const effectiveFulfilmentMode: FulfilmentMode =
    !hasConfirmedLocation || isOutsideDeliveryArea
      ? 'self-pickup'
      : fulfilmentMode;

  const summary = useMemo(() => {
    let subtotal = 0;

    const validItems = cart.filter((entry) => {
      const prod = catalogMap[entry.productId];
      return Boolean(prod) && entry.quantity > 0;
    });

    const includedAvailableItems: CartItem[] = [];
    const insufficientItems: CartItem[] = [];
    const requestedQuantities: Record<string, number> = {};

    for (const entry of validItems) {
      const product = catalogMap[entry.productId];
      if (!product) continue;
      const unitCfg = getUnitConfigForStore(product, cartStoreId);
      const hasPrice = !product.priceUnavailable && product.price > 0;
      const available = Boolean(stockMatrix[entry.productId]?.[cartStoreId]);
      const availQty = getStockQty(entry.productId, cartStoreId);
      requestedQuantities[entry.productId] = entry.quantity;

      if (
        hasPrice &&
        available &&
        availQty >= entry.quantity &&
        availQty >= unitCfg.minOrderBaseQty
      ) {
        includedAvailableItems.push(entry);
        subtotal += computeLinePrice(entry.quantity, product.price, unitCfg);
      } else {
        insufficientItems.push(entry);
      }
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const totalCount = validItems.length;
    const availableCount = includedAvailableItems.length;

    const rawDiscount =
      subtotal >= basketStore.discountThreshold
        ? basketStore.discountAmount
        : 0;
    const discount = Math.min(subtotal, Math.max(0, rawDiscount));
    const remainingForDiscount = Math.max(
      0,
      Math.round((basketStore.discountThreshold - subtotal) * 100) / 100
    );
    const discountProgress = Math.min(
      100,
      Math.round((subtotal / basketStore.discountThreshold) * 100)
    );

    const activeFulfilment =
      FULFILMENT_OPTIONS.find((f) => f.id === effectiveFulfilmentMode) ??
      FULFILMENT_OPTIONS[0];
    const deliveryFee = availableCount > 0 ? activeFulfilment.fee : 0;
    const taxAmount = 0; // Kirana shelf prices are MRP / GST-inclusive
    const grandTotal =
      Math.round(
        Math.max(0, subtotal - discount + deliveryFee + taxAmount) * 100
      ) / 100;

    // KiranaSetu Rule: Recommend another nearby shop ONLY if that single shop can fulfil 100% of items & quantities
    const completeAlternativeShops =
      insufficientItems.length > 0
        ? findCompleteFulfilmentShops(
            validItems.map((c) => c.productId),
            cartStoreId,
            stockMatrix,
            storeDistances,
            requestedQuantities,
            getStockQty,
            registeredStores
          )
        : [];

    // Automatic nearby shop lookup for each unavailable/insufficient item in cart
    const nearbySuggestionByProductId: Record<
      string,
      { store: StoreInfo; distanceKm: number; lineTotal: number; isOpen: boolean } | null
    > = {};

    if (insufficientItems.length > 0) {
      for (const entry of insufficientItems) {
        const prod = catalogMap[entry.productId];
        if (!prod) {
          nearbySuggestionByProductId[entry.productId] = null;
          continue;
        }
        const matches: Array<{
          store: StoreInfo;
          distanceKm: number;
          lineTotal: number;
          isOpen: boolean;
        }> = [];
        for (const altStore of registeredStores) {
          if (altStore.id === cartStoreId) continue;
          const invMap = allShopsInventory?.[altStore.id] ?? {};
          const altCatalog = buildShopCatalog(altStore.id, invMap).filter(
            isCustomerVisibleProduct
          );
          const altProd =
            altCatalog.find((p) => p.id === entry.productId) ??
            altCatalog.find(
              (p) =>
                p.nameEn.trim().toLowerCase() ===
                prod.nameEn.trim().toLowerCase()
            );
          if (!altProd || !hasValidProductPrice(altProd)) continue;
          const altCfg = getUnitConfigForStore(altProd, altStore.id);
          const altAvail = getStockQty(altProd.id, altStore.id);
          const hasAltStock =
            Boolean(stockMatrix[altProd.id]?.[altStore.id]) &&
            altAvail >= entry.quantity &&
            altAvail >= altCfg.minOrderBaseQty;
          if (!hasAltStock) continue;
          const liveAlt = evaluateLiveShopStatus(
            altStore,
            shopOwnerships[altStore.id],
            liveNow
          );
          matches.push({
            store: altStore,
            distanceKm: storeDistances[altStore.id] ?? altStore.distanceKm,
            lineTotal: computeLinePrice(entry.quantity, altProd.price, altCfg),
            isOpen: liveAlt.isOpen,
          });
        }
        matches.sort((a, b) => {
          if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
          if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
          return a.lineTotal - b.lineTotal;
        });
        nearbySuggestionByProductId[entry.productId] = matches[0] ?? null;
      }
    }

    return {
      validItems,
      includedAvailableItems,
      totalCount,
      availableCount,
      subtotal,
      discount,
      remainingForDiscount,
      discountProgress,
      deliveryFee,
      taxAmount,
      grandTotal,
      insufficientItems,
      completeAlternativeShops,
      nearbySuggestionByProductId,
    };
  }, [
    cart,
    cartStoreId,
    catalogMap,
    basketStore,
    effectiveFulfilmentMode,
    stockMatrix,
    getStockQty,
    getUnitConfigForStore,
    storeDistances,
    registeredStores,
    allShopsInventory,
    shopOwnerships,
    liveNow,
  ]);

  const bestCompleteAltShop = summary.completeAlternativeShops[0] ?? null;

  const activeExcludedItems = useMemo<GroceryListExcludedSummaryItem[]>(() => {
    const list: GroceryListExcludedSummaryItem[] = [];
    const seenKeys = new Set<string>();

    for (const entry of summary.insufficientItems) {
      const product = catalogMap[entry.productId];
      if (!product) continue;
      const unitCfg = getUnitConfigForStore(product, cartStoreId);
      const reqLabel = formatBaseQty(entry.quantity, unitCfg, lang);
      const nearby = summary.nearbySuggestionByProductId[entry.productId] ?? null;
      seenKeys.add(entry.productId);
      list.push({
        uid: `cart-${entry.productId}`,
        productId: entry.productId,
        nameEn: product.nameEn,
        nameKn: product.nameKn,
        requestedLabel: reqLabel,
        status: nearby ? 'available-nearby' : 'unavailable-everywhere',
        reasonEn: nearby
          ? `Unavailable at ${basketStore.nameEn} · Available nearby at ${nearby.store.nameEn} (${nearby.distanceKm} km)`
          : 'Out of Stock – Not Available Nearby',
        reasonKn: nearby
          ? `${basketStore.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ · ಹತ್ತಿರದ ಅಂಗಡಿ: ${nearby.store.nameKn} (${nearby.distanceKm} km)`
          : 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ',
        nearbyShopNameEn: nearby?.store.nameEn,
        nearbyShopNameKn: nearby?.store.nameKn,
        nearbyDistanceKm: nearby?.distanceKm,
      });
    }

    if (
      groceryListExclusionNotice &&
      groceryListExclusionNotice.storeId === cartStoreId
    ) {
      for (const item of groceryListExclusionNotice.excludedItems) {
        if (item.productId && seenKeys.has(item.productId)) continue;
        if (item.productId) seenKeys.add(item.productId);
        list.push(item);
      }
    }

    return list;
  }, [
    summary.insufficientItems,
    summary.nearbySuggestionByProductId,
    catalogMap,
    getUnitConfigForStore,
    cartStoreId,
    lang,
    basketStore.nameEn,
    basketStore.nameKn,
    groceryListExclusionNotice,
  ]);

  const handleProceedAvailableItemsInDrawer = () => {
    setFormError(null);
    if (summary.insufficientItems.length > 0 && onRemoveUnavailableCartItems) {
      onRemoveUnavailableCartItems(
        summary.insufficientItems.map((i) => i.productId),
        activeExcludedItems
      );
    }
  };

  const handleCancelOrderInDrawer = () => {
    setFormError(null);
    setShowReviewGroceryList(false);
    if (onCancelOrder) {
      onCancelOrder();
    } else {
      onDismissGroceryListExclusionNotice?.();
      onClearCart();
    }
    onCloseDrawer();
  };

  // Stable unique order reference per active basket so QR `tr`/`tn` matches the submitted order exactly
  const basketFingerprint = useMemo(
    () =>
      `${cartStoreId}|${effectiveFulfilmentMode}|${summary.grandTotal}|${cartQuantitySig}`,
    [cartStoreId, effectiveFulfilmentMode, summary.grandTotal, cartQuantitySig]
  );

  const generateAttemptToken = () =>
    `ca_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  const [draftOrderRef, setDraftOrderRef] = useState<string>(() =>
    generateUniqueOrderNumber()
  );
  const [checkoutAttemptId, setCheckoutAttemptId] = useState<string>(() =>
    generateAttemptToken()
  );
  const lastFingerprintRef = useRef<string>(basketFingerprint);

  useEffect(() => {
    if (lastFingerprintRef.current !== basketFingerprint) {
      lastFingerprintRef.current = basketFingerprint;
      setDraftOrderRef(generateUniqueOrderNumber());
      setCheckoutAttemptId(generateAttemptToken());
    }
  }, [basketFingerprint]);

  // Configurable Merchant UPI details strictly from Firestore /shops/{shopId} (never fabricated)
  const merchantUpiId = (cartStoreOwnership?.merchantUpiId ?? '').trim();
  const hasMerchantUpi = isValidMerchantUpiId(merchantUpiId);
  const merchantDisplayName =
    (cartStoreOwnership?.merchantUpiName ?? '').trim() || basketStore.nameEn;

  const upiPaymentUri = useMemo(() => {
    if (!hasMerchantUpi || summary.grandTotal <= 0) return null;
    try {
      return buildUpiPaymentUri({
        merchantUpiId,
        merchantName: merchantDisplayName,
        amount: summary.grandTotal,
        orderRef: draftOrderRef,
        note: `KiranaSetu Order ${draftOrderRef}`,
      });
    } catch {
      return null;
    }
  }, [hasMerchantUpi, merchantUpiId, merchantDisplayName, summary.grandTotal, draftOrderRef]);

  const selectedAppDeepLink = useMemo(() => {
    if (!hasMerchantUpi || summary.grandTotal <= 0) return null;
    try {
      return buildUpiAppDeepLink(
        upiChannel,
        {
          merchantUpiId,
          merchantName: merchantDisplayName,
          amount: summary.grandTotal,
          orderRef: draftOrderRef,
          note: `KiranaSetu Order ${draftOrderRef}`,
        },
        { isIos: deviceInfo.isIos }
      );
    } catch {
      return upiPaymentUri;
    }
  }, [
    hasMerchantUpi,
    upiChannel,
    merchantUpiId,
    merchantDisplayName,
    summary.grandTotal,
    draftOrderRef,
    deviceInfo.isIos,
    upiPaymentUri,
  ]);

  useEffect(() => {
    setUpiLaunchNotice(null);
    setUpiLaunchStatus('idle');
    upiLaunchCancelRef.current?.();
    upiLaunchCancelRef.current = null;
  }, [upiPaymentUri, paymentMethod]);

  const handleLaunchUpiChannel = (targetChannel: UpiChannel) => {
    setUpiChannel(targetChannel);
    setFormError(null);
    if (!hasMerchantUpi || !upiPaymentUri || summary.grandTotal <= 0) {
      return;
    }

    let deepLink = upiPaymentUri;
    try {
      deepLink = buildUpiAppDeepLink(
        targetChannel,
        {
          merchantUpiId,
          merchantName: merchantDisplayName,
          amount: summary.grandTotal,
          orderRef: draftOrderRef,
          note: `KiranaSetu Order ${draftOrderRef}`,
        },
        { isIos: deviceInfo.isIos }
      );
    } catch {
      deepLink = upiPaymentUri;
    }

    upiLaunchCancelRef.current?.();
    setUpiLaunchStatus('launching');
    const amountLabel = formatExactInr(summary.grandTotal);
    setUpiLaunchNotice(
      lang === 'kn'
        ? `₹${amountLabel} (${merchantUpiId}) ಪಾವತಿ ವಿನಂತಿಯೊಂದಿಗೆ ${targetChannel} ತೆರೆಯಲಾಗುತ್ತಿದೆ...`
        : `Opening ${targetChannel} with ₹${amountLabel} INR pre-filled for ${merchantDisplayName} (${merchantUpiId})...`
    );

    upiLaunchCancelRef.current = launchUpiPaymentIntent({
      channel: targetChannel,
      deepLink,
      universalUri: upiPaymentUri,
      timeoutMs: 1300,
      onAppSwitched: () => {
        setUpiLaunchStatus('opened');
        setUpiLaunchNotice(
          lang === 'kn'
            ? `${targetChannel} ತೆರೆಯಲಾಗಿದೆ (₹${amountLabel} • ${merchantUpiId}). ಪಾವತಿ ಪೂರ್ಣಗೊಂಡ ನಂತರ ಕೆಳಗೆ UTR ನಮೂದಿಸಿ.`
            : `${targetChannel} opened with ₹${amountLabel} INR pre-filled (${merchantUpiId}). Complete payment in the app and enter your UTR below.`
        );
      },
      onReturnedFromApp: () => {
        setUpiLaunchStatus('opened');
        setUpiLaunchNotice(
          lang === 'kn'
            ? `${targetChannel} ನಿಂದ ಮರಳಿದ್ದೀರಿ. ಪಾವತಿ ಯಶಸ್ವಿಯಾಗಿದ್ದರೆ, ಕೆಳಗೆ 12-ಅಂಕಿಯ UTR ನಮೂದಿಸಿ ಸಲ್ಲಿಸಿ.`
            : `Welcome back from ${targetChannel}. If your ₹${amountLabel} payment succeeded, enter your 12-digit UTR below to submit for verification.`
        );
      },
      onAppUnavailable: () => {
        setUpiLaunchStatus('unavailable');
        setShowQrAlternative(true);
        setUpiLaunchNotice(
          lang === 'kn'
            ? `ಈ ಸಾಧನ ಅಥವಾ ಬ್ರೌಸರ್‌ನಲ್ಲಿ ${targetChannel} ಆ್ಯಪ್ ತೆರೆಯಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ಕೆಳಗಿನ ಡೈನಾಮಿಕ್ QR ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ, ಇತರೆ UPI ಆ್ಯಪ್ ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ UPI ID ನಕಲಿಸಿ ಪಾವತಿಸಿ.`
            : `${targetChannel} app is not available on this device or browser. Use the pre-filled Dynamic QR Code below, try another installed UPI app, or copy the Merchant UPI ID to pay manually.`
        );
      },
    });
  };

  const shouldRenderQr =
    isDrawerOpen &&
    paymentMethod === 'UPI' &&
    Boolean(upiPaymentUri) &&
    showQrAlternative;

  // Generate dynamic scannable UPI QR code whenever drawer is open & URI updates (clears stale QR immediately)
  useEffect(() => {
    if (!shouldRenderQr || !upiPaymentUri) {
      setQrDataUrl(null);
      setQrLoading(false);
      return;
    }
    let cancelled = false;
    setQrDataUrl(null);
    setQrLoading(true);
    generateUpiQrDataUrl(upiPaymentUri)
      .then((dataUrl) => {
        if (!cancelled) setQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl(null);
      })
      .finally(() => {
        if (!cancelled) setQrLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [shouldRenderQr, upiPaymentUri]);

  const handleSelectScreenshot = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const mime = (file.type || '').toLowerCase();
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mime)) {
      setFormError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು JPG, PNG ಅಥವಾ WEBP ಪಾವತಿ ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಆಯ್ಕೆಮಾಡಿ.'
          : 'Please choose a JPG, PNG, or WEBP payment screenshot.'
      );
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      setFormError(
        lang === 'kn'
          ? 'ಪಾವತಿ ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಗಾತ್ರ 4 MB ಗಿಂತ ಕಡಿಮೆ ಇರಬೇಕು.'
          : 'Payment screenshot must be under 4 MB.'
      );
      return;
    }
    setFormError(null);
    if (screenshotPreviewUrl) {
      URL.revokeObjectURL(screenshotPreviewUrl);
    }
    setScreenshotFile(file);
    setScreenshotPreviewUrl(URL.createObjectURL(file));
  };

  const clearScreenshot = () => {
    if (screenshotPreviewUrl) {
      URL.revokeObjectURL(screenshotPreviewUrl);
    }
    setScreenshotFile(null);
    setScreenshotPreviewUrl(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleCopyMerchantUpi = () => {
    if (!merchantUpiId || typeof navigator === 'undefined' || !navigator.clipboard) {
      return;
    }
    void navigator.clipboard.writeText(merchantUpiId);
    setCopiedMerchantUpi(true);
    setTimeout(() => setCopiedMerchantUpi(false), 1800);
  };

  const buildOrderItems = (): KiranaOrderItem[] =>
    summary.includedAvailableItems.map((entry) => {
      const product = catalogMap[entry.productId];
      const unitCfg = getUnitConfigForStore(product, cartStoreId);
      const lineTotal = computeLinePrice(entry.quantity, product.price, unitCfg);
      return {
        productId: product.id,
        nameEn: product.nameEn,
        nameKn: product.nameKn,
        unitEn: product.unitEn,
        image: product.image,
        quantity: entry.quantity,
        baseUnit: unitCfg.baseUnit,
        quantityLabel: formatBaseQty(entry.quantity, unitCfg, 'en'),
        unitPrice: product.price,
        priceUnitBaseQty: unitCfg.priceUnitBaseQty,
        lineTotal,
      };
    });

  const extractValidIndianMobile = (raw: string): string | null => {
    const digits = raw.replace(/\D/g, '');
    const lastTen = digits.length >= 10 ? digits.slice(-10) : digits;
    return /^[6-9]\d{9}$/.test(lastTen) ? lastTen : null;
  };

  const handleCheckoutSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || submitInFlightRef.current) return;

    if (summary.includedAvailableItems.length === 0 || summary.subtotal <= 0) {
      setFormError(
        lang === 'kn'
          ? 'ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳು ಇಲ್ಲ. ದಯವಿಟ್ಟು ಲಭ್ಯವಿರುವ ಅಂಗಡಿಗೆ ಬದಲಿಸಿ ಅಥವಾ ಆರ್ಡರ್ ರದ್ದುಮಾಡಿ.'
          : 'No available items in this shop to order. Switch to an alternative shop with stock or cancel this order.'
      );
      return;
    }

    if (summary.insufficientItems.length > 0) {
      setStockConflictDetected(true);
      setFormError(
        lang === 'kn'
          ? 'ಬುಟ್ಟಿಯಲ್ಲಿರುವ ಎಲ್ಲಾ ವಸ್ತುಗಳು ಸಾಕಷ್ಟು ಪ್ರಮಾಣದಲ್ಲಿ ಲಭ್ಯವಿದ್ದಾಗ ಮಾತ್ರ ಚೆಕ್‌ಔಟ್ ಅನುಮತಿಸಲಾಗುತ್ತದೆ. ದಯವಿಟ್ಟು ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ ಕ್ಲಿಕ್ ಮಾಡಿ, ಪ್ರಮಾಣವನ್ನು ಸರಿಹೊಂದಿಸಿ ಅಥವಾ ತೆರೆದ ಅಂಗಡಿಗೆ ವರ್ಗಾಯಿಸಿ.'
          : 'Checkout is allowed only when all basket products are available in sufficient quantities. Click "Proceed with Available Items" above, adjust quantities, or transfer your entire basket to an OPEN shop.'
      );
      return;
    }

    if (fulfilmentMode === 'shop-delivery' && isOutsideDeliveryArea) {
      setFormError(
        lang === 'kn'
          ? `ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ: ${basketStore.nameKn} ಗರಿಷ್ಠ ${cartStoreServiceability.maxDeliveryRadiusKm} km ವರೆಗೆ ಮಾತ್ರ ವಿತರಿಸುತ್ತದೆ. ದಯವಿಟ್ಟು ಸ್ವಯಂ ಪಿಕಪ್ ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ ವಿಳಾಸ ಬದಲಿಸಿ.`
          : `Outside Delivery Area: ${basketStore.nameEn} delivers within ${cartStoreServiceability.maxDeliveryRadiusKm} km (your location is ${cartStoreServiceability.distanceKm} km away). Please select Self Pickup or update your location.`
      );
      return;
    }

    if (fulfilmentMode === 'shop-delivery' && !hasConfirmedLocation) {
      setFormError(
        lang === 'kn'
          ? 'ಅಂಗಡಿ ವಿತರಣೆಗಾಗಿ ದಯವಿಟ್ಟು ಮೊದಲು ನಿಮ್ಮ GPS ಸ್ಥಳ ಅಥವಾ ಉಳಿಸಿದ ವಿಳಾಸವನ್ನು ದೃಢೀಕರಿಸಿ, ಅಥವಾ ಸ್ವಯಂ ಪಿಕಪ್ ಆಯ್ಕೆಮಾಡಿ.'
          : 'Please confirm your GPS location or saved address to verify Shop Delivery eligibility, or choose Self Pickup.'
      );
      return;
    }

    const cleanName = customerName.trim();
    const validMobile = extractValidIndianMobile(customerPhone);
    if (cleanName.length < 2 || !validMobile) {
      setFormError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು ನಿಮ್ಮ ಹೆಸರು ಮತ್ತು ಮಾನ್ಯವಾದ 10-ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆಯನ್ನು ನಮೂದಿಸಿ.'
          : 'Please enter your full name and a valid 10-digit mobile number.'
      );
      return;
    }

    if (effectiveFulfilmentMode === 'shop-delivery') {
      if (!customerAddress.trim() || customerAddress.trim().length < 5) {
        setFormError(
          lang === 'kn'
            ? 'ವಿತರಣೆಗಾಗಿ ದಯವಿಟ್ಟು ಸಂಪೂರ್ಣ ವಿಳಾಸವನ್ನು ನಮೂದಿಸಿ.'
            : 'Please add and confirm your complete delivery address.'
        );
        return;
      }
      if (!deliveryAddressConfirmed) {
        setFormError(
          lang === 'kn'
            ? 'ಪಾವತಿಗೆ ಮುಂದುವರಿಯುವ ಮೊದಲು ದಯವಿಟ್ಟು "ಈ ವಿಳಾಸಕ್ಕೆ ತಲುಪಿಸಿ" ಕ್ಲಿಕ್ ಮಾಡಿ ವಿಳಾಸ ಮತ್ತು ಸಂಪರ್ಕ ವಿವರವನ್ನು ದೃಢೀಕರಿಸಿ.'
            : 'Please confirm your delivery address and contact details above ("Deliver to this address") before placing your order.'
        );
        return;
      }
    } else if (!pickupContactConfirmed) {
      setFormError(
        lang === 'kn'
          ? 'ಪಾವತಿಗೆ ಮುಂದುವರಿಯುವ ಮೊದಲು ದಯವಿಟ್ಟು ಮೇಲಿನ "ಸಂಪರ್ಕ ವಿವರ ದೃಢೀಕರಿಸಿ" ಬಟನ್ ಕ್ಲಿಕ್ ಮಾಡಿ.'
          : 'Please confirm your contact details above before proceeding to payment.'
      );
      return;
    }

    if (!user) {
      setFormError(
        lang === 'kn'
          ? 'ಆರ್ಡರ್ ದೃಢೀಕರಿಸಲು ದಯವಿಟ್ಟು ನಿಮ್ಮ ಖಾತೆಗೆ ಸೈನ್ ಇನ್ ಮಾಡಿ.'
          : 'Please sign in with your account to confirm and track your order.'
      );
      return;
    }

    if (paymentMethod === 'UPI') {
      if (upiLaunchStatus === 'cancelled') {
        setFormError(
          lang === 'kn'
            ? 'UPI ಪಾವತಿ ರದ್ದುಗೊಂಡಿದೆ ಅಥವಾ ವಿಫಲವಾಗಿದೆ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ ಅಥವಾ Cash on Delivery ಆಯ್ಕೆಮಾಡಿ.'
            : 'Your UPI payment was marked cancelled or failed. Click "Retry UPI Payment" or switch to Cash on Delivery.'
        );
        return;
      }
      if (!hasMerchantUpi) {
        setFormError(
          lang === 'kn'
            ? 'ಈ ಅಂಗಡಿಗೆ ಇನ್ನೂ UPI ID ಹೊಂದಿಸಲಾಗಿಲ್ಲ. ದಯವಿಟ್ಟು ನಗದು (Cash on Delivery) ಆಯ್ಕೆಮಾಡಿ.'
            : 'This shop has not configured a Merchant UPI ID yet. Please choose Cash on Delivery to place your order.'
        );
        return;
      }
      if (!isValidUtrNumber(utrInput)) {
        setFormError(
          lang === 'kn'
            ? 'ದಯವಿಟ್ಟು ಮಾನ್ಯವಾದ UPI ವಹಿವಾಟು ಸಂಖ್ಯೆ (UTR — ಸಾಮಾನ್ಯವಾಗಿ 12 ಅಂಕಿಗಳು) ನಮೂದಿಸಿ.'
            : 'Please enter a valid UPI Transaction Reference Number (UTR — typically 12 digits shown in your UPI app).'
        );
        return;
      }
    }

    submitInFlightRef.current = true;
    setFormError(null);
    setStockConflictDetected(false);
    setSubmitting(true);

    try {
      // Live Firestore stock & shop status revalidation right before final checkout
      setSubmittingPhase('validating');
      const liveReval = await revalidateShopBasketLive(
        cartStoreId,
        summary.includedAvailableItems,
        catalogMap
      );
      const liveShopCheck = evaluateLiveShopStatus(
        basketStore,
        liveReval.shopOwnership ?? cartStoreOwnership,
        new Date()
      );
      if (!liveShopCheck.isOpen) {
        setStockConflictDetected(true);
        setFormError(
          lang === 'kn'
            ? `${basketStore.nameKn} ಪ್ರಸ್ತುತ ಮುಚ್ಚಿದೆ (${liveShopCheck.formattedHoursKn}). ದಯವಿಟ್ಟು ತೆರೆದಿರುವ ಒಂದೇ ಅಂಗಡಿಗೆ ನಿಮ್ಮ ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು ವರ್ಗಾಯಿಸಿ.`
            : `${basketStore.nameEn} is currently CLOSED (${liveShopCheck.formattedHoursEn}). Transfer your complete basket to an OPEN shop to place your order.`
        );
        return;
      }
      if (!liveReval.allAvailable) {
        setStockConflictDetected(true);
        const shortageDesc = liveReval.shortageLines
          .map(
            (l) =>
              `${l.nameEn} (requested ${l.quantityLabel}, available ${l.availableLabel})`
          )
          .join(', ');
        setFormError(
          lang === 'kn'
            ? `ಲೈವ್ ಸ್ಟಾಕ್ ಬದಲಾಗಿದೆ: ${shortageDesc}. ದಯವಿಟ್ಟು ಪ್ರಮಾಣ ಸರಿಪಡಿಸಿ ಅಥವಾ ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು ಇನ್ನೊಂದು ತೆರೆದ ಅಂಗಡಿಗೆ ವರ್ಗಾಯಿಸಿ.`
            : `Live stock changed before checkout: ${shortageDesc}. Adjust quantities or transfer your complete basket to another OPEN shop.`
        );
        return;
      }

      const orderItems = buildOrderItems();
      const resolvedAddress =
        effectiveFulfilmentMode === 'self-pickup'
          ? 'Self Pickup at Shop Counter'
          : customerAddress.trim();
      const resolvedEmail = user.email || customerProfile.email || undefined;
      const placedAt = new Date().toLocaleString([], {
        dateStyle: 'medium',
        timeStyle: 'short',
      });

      // ── Option 2: Cash on Delivery (Immediate Confirmation + Atomic Stock Deduction) ──
      if (paymentMethod === 'COD' || paymentMethod === 'Cash on Delivery') {
        setSubmittingPhase('saving');
        const placed = await placeTrackedOrder({
          storeId: cartStoreId,
          customerName: cleanName,
          customerPhone: validMobile,
          customerEmail: resolvedEmail,
          customerAddress: resolvedAddress,
          fulfilmentMode: effectiveFulfilmentMode,
          paymentMethod: 'COD',
          checkoutAttemptId,
          items: orderItems,
          subtotal: summary.subtotal,
          discount: summary.discount,
          deliveryFee: summary.deliveryFee,
          grandTotal: summary.grandTotal,
        });

        setDraftOrderRef(generateUniqueOrderNumber());
        setCheckoutAttemptId(generateAttemptToken());
        onPlaceOrder({
          id: placed.orderId,
          orderNumber: placed.orderNumber,
          placedAt,
          fulfilmentMode: effectiveFulfilmentMode,
          paymentMethod: 'COD',
          paymentStatus: 'Pending',
          status: 'Order Confirmed',
          storeId: cartStoreId,
          totalItems: summary.availableCount,
          subtotal: summary.subtotal,
          discount: summary.discount,
          deliveryFee: summary.deliveryFee,
          grandTotal: summary.grandTotal,
          customerName: cleanName,
          customerPhone: validMobile,
          customerEmail: resolvedEmail,
          customerAddress: resolvedAddress,
          items: orderItems,
        });
        return;
      }

      // ── Option 1: UPI QR Code Payment (Submit UTR + Optional Proof → Awaiting Verification) ──
      let uploadedProofUrl: string | undefined;
      if (screenshotFile) {
        setSubmittingPhase('uploading');
        const idToken = await user.getIdToken();
        uploadedProofUrl = await uploadPaymentScreenshot(idToken, screenshotFile);
      }

      setSubmittingPhase('saving');
      const placedUpi = await placeUpiQrOrderWithUtr({
        orderNumber: draftOrderRef,
        storeId: cartStoreId,
        customerName: cleanName,
        customerPhone: validMobile,
        customerEmail: resolvedEmail,
        customerAddress: resolvedAddress,
        fulfilmentMode: effectiveFulfilmentMode,
        paymentChannel: upiChannel,
        merchantUpiId,
        utrNumber: utrInput,
        paymentScreenshotUrl: uploadedProofUrl,
        checkoutAttemptId,
        items: orderItems,
        subtotal: summary.subtotal,
        discount: summary.discount,
        deliveryFee: summary.deliveryFee,
        grandTotal: summary.grandTotal,
      });

      setUtrInput('');
      clearScreenshot();
      setDraftOrderRef(generateUniqueOrderNumber());
      setCheckoutAttemptId(generateAttemptToken());

      onPlaceOrder({
        id: placedUpi.orderId,
        orderNumber: placedUpi.orderNumber,
        placedAt,
        fulfilmentMode: effectiveFulfilmentMode,
        paymentMethod: 'UPI',
        paymentChannel: upiChannel,
        paymentStatus: 'Awaiting Verification',
        merchantUpiId,
        utrNumber: placedUpi.utrNumber,
        transactionId: placedUpi.utrNumber,
        paymentScreenshotUrl: uploadedProofUrl,
        status: 'Awaiting Payment Verification',
        storeId: cartStoreId,
        totalItems: summary.availableCount,
        subtotal: summary.subtotal,
        discount: summary.discount,
        deliveryFee: summary.deliveryFee,
        grandTotal: summary.grandTotal,
        customerName: cleanName,
        customerPhone: validMobile,
        customerEmail: resolvedEmail,
        customerAddress: resolvedAddress,
        items: orderItems,
      });
    } catch (err) {
      setFormError(formatFirestoreCheckoutError(err, lang));
    } finally {
      submitInFlightRef.current = false;
      setSubmitting(false);
      setSubmittingPhase('idle');
    }
  };

  const normalizedUtrPreview = normalizeUtrNumber(utrInput);
  const isCodSelected =
    paymentMethod === 'COD' || paymentMethod === 'Cash on Delivery';

  const requiresDeliveryAddressConfirm =
    effectiveFulfilmentMode === 'shop-delivery';
  const isCheckoutContactReady = requiresDeliveryAddressConfirm
    ? deliveryAddressConfirmed &&
      Boolean(customerAddress.trim()) &&
      customerName.trim().length >= 2 &&
      Boolean(extractValidIndianMobile(customerPhone))
    : pickupContactConfirmed &&
      customerName.trim().length >= 2 &&
      Boolean(extractValidIndianMobile(customerPhone));

  const buildStructuredDisplayAddress = (): string => {
    if (activeSavedAddress) {
      const structured = [
        activeSavedAddress.houseNumber,
        activeSavedAddress.streetName,
        activeSavedAddress.area,
        activeSavedAddress.landmark
          ? `Near ${activeSavedAddress.landmark}`
          : '',
        activeSavedAddress.city && activeSavedAddress.pincode
          ? `${activeSavedAddress.city} - ${activeSavedAddress.pincode}`
          : activeSavedAddress.city || activeSavedAddress.pincode,
      ]
        .map((s) => s.trim())
        .filter(Boolean)
        .join(', ');
      return (
        structured || activeSavedAddress.formattedAddress || customerAddress
      );
    }
    return customerAddress;
  };

  const handleConfirmPickupContact = async () => {
    const cleanName = customerName.trim();
    const validMobile = extractValidIndianMobile(customerPhone);
    if (cleanName.length < 2) {
      setPickupContactError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು ಕನಿಷ್ಠ 2 ಅಕ್ಷರಗಳ ನಿಮ್ಮ ಹೆಸರನ್ನು ನಮೂದಿಸಿ.'
          : 'Please enter your full name (at least 2 characters).'
      );
      return;
    }
    if (!validMobile) {
      setPickupContactError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು ಮಾನ್ಯವಾದ 10-ಅಂಕಿಯ ಭಾರತೀಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆಯನ್ನು ನಮೂದಿಸಿ.'
          : 'Please enter a valid 10-digit Indian mobile number.'
      );
      return;
    }
    setCustomerName(cleanName);
    setCustomerPhone(validMobile);
    setPickupContactConfirmed(true);
    setPickupContactError(null);
    setFormError(null);
    if (user) {
      void Promise.all([
        upsertCustomerProfileDoc({
          ...customerProfile,
          name: cleanName,
          mobile: validMobile,
          whatsappNumber: customerProfile.whatsappNumber || validMobile,
        }),
        updateUserAccountProfile(user.uid, {
          name: cleanName,
          phone: validMobile,
          address: customerProfile.address || customerAddress,
        }).catch(() => undefined),
      ]);
    }
  };

  const handleMarkUpiCancelledOrFailed = () => {
    upiLaunchCancelRef.current?.();
    upiLaunchCancelRef.current = null;
    setUpiLaunchStatus('cancelled');
    setUpiLaunchNotice(null);
    setUtrInput('');
    clearScreenshot();
    setFormError(null);
    setDraftOrderRef(generateUniqueOrderNumber());
    setCheckoutAttemptId(generateAttemptToken());
  };

  const handleRetryUpiPayment = () => {
    setUpiLaunchStatus('idle');
    setUpiLaunchNotice(null);
    setFormError(null);
    setDraftOrderRef(generateUniqueOrderNumber());
    setCheckoutAttemptId(generateAttemptToken());
  };

  const handleDeliverToThisAddress = () => {
    const cleanName = customerName.trim();
    const validMobile = extractValidIndianMobile(customerPhone);
    const bestAddr = buildStructuredDisplayAddress().trim();
    if (cleanName.length < 2 || !validMobile || bestAddr.length < 5) {
      populateAddressFormFromState();
      setIsEditingAddress(true);
      setAddressFormError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು ಹೆಸರು, 10-ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ ಮತ್ತು ಸಂಪೂರ್ಣ ವಿಳಾಸ ವಿವರಗಳನ್ನು ನಮೂದಿಸಿ.'
          : 'Please complete your name, valid 10-digit mobile number, and delivery address details.'
      );
      return;
    }
    setCustomerPhone(validMobile);
    setCustomerAddress(bestAddr);
    setDeliveryAddressConfirmed(true);
    setIsEditingAddress(false);
    setAddressFormError(null);
    setFormError(null);
  };

  const handleSwitchSavedAddressInCheckout = async (addr: SavedAddress) => {
    if (!user) return;
    setSwitchingSavedAddrId(addr.id);
    setDeliveryAddressConfirmed(false);
    setAddressFormError(null);
    try {
      await selectDefaultCustomerAddress(
        user.uid,
        addr,
        savedAddresses,
        customerProfile
      );
      setCustomerAddress(addr.formattedAddress);
      onAddressAndProfileSaved?.({
        address: addr,
        name: customerName.trim() || customerProfile.name,
        mobile: customerPhone.trim() || customerProfile.mobile,
      });
    } catch (err) {
      setAddressFormError(
        err instanceof Error ? err.message : 'Could not switch saved address.'
      );
    } finally {
      setSwitchingSavedAddrId(null);
    }
  };

  const handleSaveCheckoutAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      setAddressFormError('Please sign in first to save a delivery address.');
      return;
    }

    const cleanName = addrName.trim();
    const cleanMobileDigits = addrMobile.replace(/\D/g, '').slice(-10);
    const cleanHouse = addrHouse.trim();
    const cleanStreet = addrStreet.trim();
    const cleanArea = addrArea.trim();
    const cleanLandmark = addrLandmark.trim();
    const cleanCity = addrCity.trim();
    const cleanPincode = addrPincode.replace(/\D/g, '').slice(0, 6);

    if (cleanName.length < 2) {
      setAddressFormError('Please enter recipient full name.');
      return;
    }
    if (!/^[6-9]\d{9}$/.test(cleanMobileDigits)) {
      setAddressFormError('Please enter a valid 10-digit Indian mobile number.');
      return;
    }
    if (!cleanHouse) {
      setAddressFormError('Please enter house, flat, or building details.');
      return;
    }
    if (!cleanStreet) {
      setAddressFormError('Please enter street or road name.');
      return;
    }
    if (!cleanArea) {
      setAddressFormError('Please enter area or locality.');
      return;
    }
    if (!cleanCity) {
      setAddressFormError('Please enter city or town.');
      return;
    }
    if (!/^\d{6}$/.test(cleanPincode)) {
      setAddressFormError('Please enter a valid 6-digit PIN code.');
      return;
    }

    const lat =
      userLocation?.lat ??
      activeSavedAddress?.lat ??
      customerProfile.lat ??
      13.9299;
    const lng =
      userLocation?.lng ??
      activeSavedAddress?.lng ??
      customerProfile.lng ??
      75.5681;

    const formatted = [
      cleanHouse,
      cleanStreet,
      cleanArea,
      cleanLandmark ? `Near ${cleanLandmark}` : '',
      `${cleanCity} - ${cleanPincode}`,
    ]
      .filter(Boolean)
      .join(', ')
      .slice(0, 240);

    setSavingAddress(true);
    setAddressFormError(null);
    try {
      const saved = await saveCustomerAddress(
        user.uid,
        {
          id: addressEditorMode === 'edit' ? activeSavedAddress?.id : undefined,
          label: addrLabel,
          houseNumber: cleanHouse,
          streetName: cleanStreet,
          area: cleanArea,
          landmark: cleanLandmark,
          city: cleanCity,
          pincode: cleanPincode,
          formattedAddress: formatted,
          lat,
          lng,
          setAsDefault: true,
        },
        savedAddresses,
        {
          ...customerProfile,
          name: cleanName,
          mobile: cleanMobileDigits,
        }
      );

      lastConfirmedSavedIdRef.current = saved.id;
      setCustomerName(cleanName);
      setCustomerPhone(cleanMobileDigits);
      setCustomerAddress(saved.formattedAddress);
      setIsEditingAddress(false);
      setDeliveryAddressConfirmed(true);
      setFormError(null);
      onAddressAndProfileSaved?.({
        address: saved,
        name: cleanName,
        mobile: cleanMobileDigits,
      });
    } catch (err) {
      setAddressFormError(
        err instanceof Error
          ? err.message
          : 'Could not save delivery address. Please try again.'
      );
    } finally {
      setSavingAddress(false);
    }
  };

  return (
    <>
      {/* Floating Light Bottom Basket Bar (Exact Preserved Design) */}
      {summary.totalCount > 0 && !isDrawerOpen && (
        <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 px-4">
          <div className="pointer-events-auto mx-auto flex max-w-3xl flex-col gap-2.5 rounded-2xl border border-[#E4DEC9] bg-white/96 p-3.5 shadow-[0_14px_38px_-12px_rgba(31,36,31,0.18)] backdrop-blur-md sm:flex-row sm:items-center sm:justify-between">
            {/* Left: Count + Subtotal + Progress */}
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <div
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border"
                style={{
                  backgroundColor: basketStore.washHex,
                  borderColor: basketStore.borderHex,
                  color: basketStore.accentHex,
                }}
              >
                <ShoppingBasket
                  key={barBounceTick}
                  className={`h-5 w-5 ${
                    barBounceTick > 0 ? 'animate-basket-badge-bounce' : ''
                  }`}
                />
              </div>

              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
                  <span className="font-semibold text-[#1F241F] tabular-nums">
                    {summary.availableCount}{' '}
                    {lang === 'kn'
                      ? 'ಲಭ್ಯ ವಸ್ತುಗಳು'
                      : summary.availableCount === 1
                        ? 'available item'
                        : 'available items'}
                  </span>
                  {activeExcludedItems.length > 0 && (
                    <span className="text-xs font-medium text-[#B84A27] tabular-nums">
                      ({activeExcludedItems.length}{' '}
                      {lang === 'kn' ? 'ಹೊರಗಿಡಲಾಗಿದೆ' : 'excluded'})
                    </span>
                  )}
                  <span className="text-[#C8C2B5]">•</span>
                  <span className="font-bold text-[#1F241F] tabular-nums">
                    ₹
                    {Math.round((summary.subtotal - summary.discount) * 100) /
                      100}
                  </span>
                  <span
                    className="rounded-md px-1.5 py-0.5 text-[11px] font-semibold"
                    style={{
                      backgroundColor: basketStore.washHex,
                      color: basketStore.accentHex,
                    }}
                  >
                    {lang === 'kn' ? basketStore.nameKn : basketStore.nameEn}
                  </span>
                  {summary.discount > 0 && (
                    <span className="rounded-md bg-[#EAF5EE] px-1.5 py-0.5 text-[11px] font-semibold text-[#236B48] tabular-nums">
                      {lang === 'kn'
                        ? `₹${summary.discount} ಉಳಿತಾಯ`
                        : `Saved ₹${summary.discount}`}
                    </span>
                  )}
                </div>

                {/* Slim Discount Progress Bar */}
                <div className="mt-1.5 flex items-center gap-2.5">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[#EFEAE0]">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${summary.discountProgress}%`,
                        backgroundColor: basketStore.accentHex,
                      }}
                    />
                  </div>
                  <span className="shrink-0 text-[11px] font-medium text-[#646962] tabular-nums">
                    {summary.remainingForDiscount === 0 && summary.subtotal > 0
                      ? lang === 'kn'
                        ? `₹${basketStore.discountAmount} ರಿಯಾಯಿತಿ ಅನ್ವಯ!`
                        : `₹${basketStore.discountAmount} off unlocked`
                      : lang === 'kn'
                        ? `₹${summary.remainingForDiscount} ಬಾಕಿ`
                        : `₹${summary.remainingForDiscount} to ₹${basketStore.discountAmount} off`}
                  </span>
                </div>
              </div>
            </div>

            {/* Right: Open Basket Drawer CTA */}
            <button
              type="button"
              onClick={onOpenDrawer}
              className="inline-flex items-center justify-center gap-2 rounded-xl px-5 py-2.5 text-xs font-semibold text-white transition-opacity hover:opacity-95 whitespace-nowrap shrink-0 cursor-pointer"
              style={{ backgroundColor: basketStore.accentHex }}
            >
              <span>{lang === 'kn' ? 'ಬುಟ್ಟಿ ತೆರೆಯಿರಿ' : 'Review Basket'}</span>
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Slide-Over Basket Drawer */}
      {isDrawerOpen && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-[#1F241F]/25 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
          aria-label="Grocery Basket Drawer"
          onClick={onCloseDrawer}
        >
          <aside
            className="flex h-full w-full max-w-md flex-col border-l border-[#ECE7DC] bg-[#FCFBF7] shadow-[-16px_0_40px_-16px_rgba(31,36,31,0.2)]"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="flex items-center justify-between border-b border-[#ECE7DC] bg-white px-5 py-4">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#1F241F]">
                  {lang === 'kn' ? 'ನಿಮ್ಮ ದಿನಸಿ ಬುಟ್ಟಿ' : 'Your Kirana Basket'}
                </h2>
                <p className="text-xs text-[#646962] tabular-nums">
                  {summary.totalCount > 0
                    ? `${lang === 'kn' ? basketStore.nameKn : basketStore.nameEn} • ${summary.availableCount} ${
                        lang === 'kn' ? 'ಲಭ್ಯ' : 'available'
                      }${
                        activeExcludedItems.length > 0
                          ? ` · ${activeExcludedItems.length} ${
                              lang === 'kn' ? 'ಹೊರಗಿಡಲಾಗಿದೆ' : 'excluded'
                            }`
                          : ''
                      }`
                    : lang === 'kn'
                      ? 'ಬುಟ್ಟಿ ಖಾಲಿಯಾಗಿದೆ'
                      : 'Basket is empty'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {summary.totalCount > 0 && !lastOrder && (
                  <button
                    type="button"
                    onClick={onClearCart}
                    title="Clear basket"
                    className="rounded-full p-2 text-[#7A7E77] transition-colors hover:bg-[#F8F5EE] hover:text-[#B84A27] cursor-pointer"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onCloseDrawer}
                  aria-label="Close basket drawer"
                  className="rounded-full border border-[#ECE7DC] bg-[#FCFBF7] p-2 text-[#4E534D] hover:bg-[#F8F5EE] cursor-pointer"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Drawer Scrollable Content */}
            <div className="flex-1 overflow-y-auto px-5 py-4 soft-scroll">
              {lastOrder ? (
                /* Order Receipt Card (Distinct UPI Awaiting Verification vs COD Confirmed) */
                <div
                  className={`rounded-2xl border bg-white p-5 ${
                    lastOrder.paymentStatus === 'Awaiting Verification'
                      ? 'border-[#EED9B7]'
                      : 'border-[#CEE6D7]'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${
                        lastOrder.paymentStatus === 'Awaiting Verification'
                          ? 'bg-[#FEF5E2] text-[#A4680D]'
                          : 'bg-[#EAF5EE] text-[#236B48]'
                      }`}
                    >
                      {lastOrder.paymentStatus === 'Awaiting Verification' ? (
                        <Clock className="h-6 w-6" />
                      ) : (
                        <CheckCircle2 className="h-6 w-6" />
                      )}
                    </span>
                    <div>
                      <p
                        className={`text-xs font-semibold uppercase tracking-wider ${
                          lastOrder.paymentStatus === 'Awaiting Verification'
                            ? 'text-[#A4680D]'
                            : 'text-[#236B48]'
                        }`}
                      >
                        {lastOrder.paymentStatus === 'Awaiting Verification'
                          ? lang === 'kn'
                            ? 'UPI ಪಾವತಿ ಸಲ್ಲಿಸಲಾಗಿದೆ • ಪರಿಶೀಲನೆ ಬಾಕಿಯಿದೆ'
                            : 'Payment Submitted • Awaiting Verification'
                          : lang === 'kn'
                            ? 'ಆರ್ಡರ್ ದೃಢಪಟ್ಟಿದೆ • ನಗದು (COD)'
                            : 'Order Confirmed • Cash on Delivery'}
                      </p>
                      <h3 className="font-display text-lg font-semibold text-[#1F241F] tabular-nums">
                        {lastOrder.orderNumber}
                      </h3>
                      <p className="text-[11px] text-[#5F645E]">
                        {lastOrder.placedAt}
                      </p>
                    </div>
                  </div>

                  <p className="mt-3 text-xs leading-relaxed text-[#585D57]">
                    {(() => {
                      const receiptStore =
                        registeredStoreMap[lastOrder.storeId] ??
                        STORE_MAP[lastOrder.storeId];
                      const receiptNameKn =
                        receiptStore?.nameKn ?? lastOrder.storeId;
                      const receiptNameEn =
                        receiptStore?.nameEn ?? lastOrder.storeId;
                      return lastOrder.paymentStatus === 'Awaiting Verification'
                        ? lang === 'kn'
                          ? `ನಿಮ್ಮ UPI ವಹಿವಾಟು ಸಂಖ್ಯೆ (UTR) ಅನ್ನು ${receiptNameKn} ಗೆ ಕಳುಹಿಸಲಾಗಿದೆ. ಅಂಗಡಿ ಮಾಲೀಕರು ಪಾವತಿಯನ್ನು ಪರಿಶೀಲಿಸಿದ ತಕ್ಷಣ ನಿಮ್ಮ ಆರ್ಡರ್ ದೃಢಪಡುತ್ತದೆ.`
                          : `Your UPI payment reference has been sent to ${receiptNameEn}. Your order will automatically move to Confirmed as soon as the shop owner verifies receipt of funds.`
                        : lang === 'kn'
                          ? `ನಿಮ್ಮ Cash on Delivery ಆರ್ಡರ್ ಅನ್ನು ${receiptNameKn} ನಲ್ಲಿ ದೃಢೀಕರಿಸಲಾಗಿದೆ. ವಿತರಣೆ ಅಥವಾ ಪಿಕಪ್ ಸಮಯದಲ್ಲಿ ನಗದು ಪಾವತಿಸಿ.`
                          : `Your Cash on Delivery order is confirmed with ${receiptNameEn}. Pay cash at delivery or shop pickup counter and track every stage live.`;
                    })()}
                  </p>

                  <div className="mt-4 space-y-2 rounded-xl bg-[#F8F5EE] p-3.5 text-xs text-[#3C413B]">
                    <div className="flex justify-between gap-2">
                      <span className="text-[#6B7069]">
                        {lang === 'kn' ? 'ಗ್ರಾಹಕರು' : 'Customer'}
                      </span>
                      <span className="font-semibold text-right">
                        {lastOrder.customerName} ({lastOrder.customerPhone})
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#6B7069]">
                        {lang === 'kn' ? 'ವಿತರಣಾ ವಿಧಾನ' : 'Fulfilment'}
                      </span>
                      <span className="font-semibold">
                        {
                          FULFILMENT_OPTIONS.find(
                            (f) => f.id === lastOrder.fulfilmentMode
                          )?.[lang === 'kn' ? 'labelKn' : 'labelEn']
                        }
                      </span>
                    </div>
                    <div
                      data-testid="receipt-delivery-address"
                      className="flex justify-between gap-3"
                    >
                      <span className="shrink-0 text-[#6B7069]">
                        {lastOrder.fulfilmentMode === 'shop-delivery'
                          ? lang === 'kn'
                            ? 'ವಿತರಣಾ ವಿಳಾಸ'
                            : 'Delivery Address'
                          : lang === 'kn'
                            ? 'ಪಿಕಪ್ ಸ್ಥಳ'
                            : 'Pickup Location'}
                      </span>
                      <span className="text-right font-medium text-[#1F241F]">
                        {lastOrder.fulfilmentMode === 'shop-delivery'
                          ? lastOrder.customerAddress
                          : `${
                              (
                                registeredStoreMap[lastOrder.storeId] ??
                                STORE_MAP[lastOrder.storeId]
                              )?.nameEn ?? lastOrder.storeId
                            } (${
                              (
                                registeredStoreMap[lastOrder.storeId] ??
                                STORE_MAP[lastOrder.storeId]
                              )?.addressEn ?? lastOrder.customerAddress
                            })`}
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-[#6B7069]">
                        {lang === 'kn' ? 'ಪಾವತಿ ವಿಧಾನ' : 'Payment Method'}
                      </span>
                      <span className="font-semibold text-right">
                        {lastOrder.paymentMethod === 'COD'
                          ? 'Cash on Delivery (COD)'
                          : `UPI (${lastOrder.paymentChannel || 'UPI'})`}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[#6B7069]">
                        {lang === 'kn' ? 'ಪಾವತಿ ಸ್ಥಿತಿ' : 'Payment Status'}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                          lastOrder.paymentStatus === 'Payment Verified' ||
                          lastOrder.paymentStatus === 'Paid'
                            ? 'bg-[#EAF5EE] text-[#1E5C3E]'
                            : lastOrder.paymentStatus === 'Payment Rejected'
                              ? 'bg-[#FDF0EB] text-[#B84A27]'
                              : 'bg-[#FEF5E2] text-[#8E5B0C]'
                        }`}
                      >
                        {lastOrder.paymentStatus}
                      </span>
                    </div>
                    {lastOrder.utrNumber && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#6B7069]">
                          {lang === 'kn' ? 'UTR ಸಂಖ್ಯೆ' : 'UTR Reference'}
                        </span>
                        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[#1F241F]">
                          <span className="max-w-[165px] truncate">
                            {lastOrder.utrNumber}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              if (
                                typeof navigator !== 'undefined' &&
                                navigator.clipboard &&
                                lastOrder.utrNumber
                              ) {
                                void navigator.clipboard.writeText(
                                  lastOrder.utrNumber
                                );
                                setCopiedUtrReceipt(true);
                                setTimeout(
                                  () => setCopiedUtrReceipt(false),
                                  1800
                                );
                              }
                            }}
                            title="Copy UTR Number"
                            className="rounded border border-[#E5DFD3] bg-white p-1 text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                          >
                            {copiedUtrReceipt ? (
                              <Check className="h-3 w-3 text-[#236B48]" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                          </button>
                        </span>
                      </div>
                    )}
                    {lastOrder.merchantUpiId && (
                      <div className="flex justify-between gap-2">
                        <span className="text-[#6B7069]">
                          {lang === 'kn' ? 'ಅಂಗಡಿ UPI ID' : 'Paid To UPI ID'}
                        </span>
                        <span className="font-mono text-[11px] font-medium">
                          {lastOrder.merchantUpiId}
                        </span>
                      </div>
                    )}
                    {lastOrder.paymentScreenshotUrl && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[#6B7069]">
                          {lang === 'kn' ? 'ಪಾವತಿ ಪುರಾವೆ' : 'Payment Proof'}
                        </span>
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#EAF5EE] px-2 py-0.5 text-[10.5px] font-semibold text-[#1E5C3E]">
                          <Check className="h-3 w-3" />
                          <span>
                            {lang === 'kn'
                              ? 'ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಲಗತ್ತಿಸಲಾಗಿದೆ'
                              : 'Screenshot Attached'}
                          </span>
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-2">
                      <span className="text-[#6B7069]">
                        {lang === 'kn' ? 'ಆರ್ಡರ್ ಸ್ಥಿತಿ' : 'Order Status'}
                      </span>
                      <span className="font-semibold text-[#1F241F]">
                        {lastOrder.status}
                      </span>
                    </div>

                    {lastOrder.items && lastOrder.items.length > 0 && (
                      <div className="border-t border-[#E6DFD1] pt-2 space-y-1">
                        <p className="text-[10.5px] font-semibold uppercase tracking-wide text-[#6B7069]">
                          {lang === 'kn'
                            ? `ಆರ್ಡರ್ ವಸ್ತುಗಳು (${lastOrder.items.length})`
                            : `Items Ordered (${lastOrder.items.length})`}
                        </p>
                        <ul className="space-y-1 text-[11px] text-[#3C413B]">
                          {lastOrder.items.map((item) => (
                            <li
                              key={item.productId}
                              className="flex justify-between gap-2 tabular-nums"
                            >
                              <span className="truncate">
                                {lang === 'kn' ? item.nameKn : item.nameEn} (
                                {item.quantityLabel || item.quantity})
                              </span>
                              <span className="shrink-0 font-semibold text-[#1F241F]">
                                ₹{formatExactInr(item.lineTotal)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="space-y-1 border-t border-[#E6DFD1] pt-2 text-[11px] tabular-nums">
                      <div className="flex justify-between text-[#6B7069]">
                        <span>{lang === 'kn' ? 'ಉಪ-ಒಟ್ಟು' : 'Subtotal'}</span>
                        <span>₹{formatExactInr(lastOrder.subtotal)}</span>
                      </div>
                      {lastOrder.discount > 0 && (
                        <div className="flex justify-between font-medium text-[#236B48]">
                          <span>{lang === 'kn' ? 'ರಿಯಾಯಿತಿ' : 'Discount'}</span>
                          <span>− ₹{formatExactInr(lastOrder.discount)}</span>
                        </div>
                      )}
                      <div className="flex justify-between text-[#6B7069]">
                        <span>
                          {lang === 'kn' ? 'ವಿತರಣಾ ಶುಲ್ಕ' : 'Fulfilment Fee'}
                        </span>
                        <span>
                          {lastOrder.deliveryFee === 0
                            ? lang === 'kn'
                              ? 'ಉಚಿತ'
                              : 'Free'
                            : `₹${formatExactInr(lastOrder.deliveryFee)}`}
                        </span>
                      </div>
                      <div className="flex justify-between pt-1 text-sm font-bold text-[#1F241F]">
                        <span>
                          {lastOrder.paymentMethod === 'UPI'
                            ? lang === 'kn'
                              ? 'ಸಲ್ಲಿಸಿದ ಮೊತ್ತ'
                              : 'Amount Submitted'
                            : lang === 'kn'
                              ? 'ಪಾವತಿಸಬೇಕಾದ ನಗದು'
                              : 'Cash Payable'}
                        </span>
                        <span>₹{formatExactInr(lastOrder.grandTotal)}</span>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => {
                        onDismissLastOrder();
                        onCloseDrawer();
                        onOpenCustomerOrders();
                      }}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#236B48] py-2.5 text-xs font-semibold text-white hover:opacity-95 cursor-pointer"
                    >
                      <ClipboardList className="h-3.5 w-3.5" />
                      <span>
                        {lang === 'kn'
                          ? 'ಆರ್ಡರ್ ಟ್ರ್ಯಾಕ್ ಮಾಡಿ'
                          : 'Track Order Live'}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onDismissLastOrder();
                        onCloseDrawer();
                      }}
                      className="w-full rounded-xl border border-[#ECE7DC] bg-[#F8F5EE] py-2.5 text-xs font-semibold text-[#1F241F] hover:bg-[#EFEAE0] cursor-pointer"
                    >
                      {lang === 'kn'
                        ? 'ಹೊಸ ಖರೀದಿ ಮುಂದುವರಿಸಿ'
                        : 'Continue Shopping'}
                    </button>
                  </div>
                </div>
              ) : summary.totalCount === 0 ? (
                /* Empty Basket State */
                <div className="flex flex-col items-center justify-center rounded-2xl border border-[#ECE7DC] bg-white px-6 py-14 text-center">
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FAF7F0] text-[#8E938B]">
                    <ShoppingBasket className="h-6 w-6" />
                  </span>
                  <h3 className="font-display mt-3 text-lg font-semibold text-[#1F241F]">
                    {lang === 'kn'
                      ? 'ನಿಮ್ಮ ಬುಟ್ಟಿ ಇನ್ನೂ ಖಾಲಿಯಾಗಿದೆ'
                      : 'Your courtyard basket is empty'}
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#666B64]">
                    {lang === 'kn'
                      ? 'ನಿಮ್ಮ ಆಯ್ಕೆಯ ಅಂಗಡಿಯಿಂದ ದಿನಸಿ ಸೇರಿಸಿ ಅಥವಾ ಧ್ವನಿ/ಚಿತ್ರ ಚೀಟಿ ಬಳಸಿ.'
                      : 'Add daily staples from your chosen shop or use Voice / Photo Chitha.'}
                  </p>
                </div>
              ) : (
                <div className="space-y-4">
                  {/* Automatic Unavailable / Included-vs-Excluded Notification Before Payment */}
                  {(summary.insufficientItems.length > 0 ||
                    activeExcludedItems.length > 0) && (
                    <div
                      data-testid="checkout-excluded-notification"
                      className="rounded-2xl border border-[#F2D4C8] bg-[#FDF6F3] p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B84A27]" />
                        <div className="flex-1 text-xs space-y-1.5">
                          <p className="font-semibold text-[#8E3519]">
                            {summary.insufficientItems.length > 0
                              ? lang === 'kn'
                                ? `${summary.insufficientItems.length} ವಸ್ತುಗಳು ${basketStore.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ — ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಹೊರಗಿಡಲಾಗಿದೆ`
                                : `${summary.insufficientItems.length} item(s) unavailable at ${basketStore.nameEn} — automatically excluded from total`
                              : lang === 'kn'
                                ? `ನಿಮ್ಮ ದಿನಸಿ ಪಟ್ಟಿಯಿಂದ ${activeExcludedItems.length} ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳನ್ನು ಹೊರಗಿಡಲಾಗಿದೆ`
                                : `${activeExcludedItems.length} unavailable item(s) excluded from your grocery list before payment`}
                          </p>

                          <div className="rounded-xl border border-[#F2D4C8]/80 bg-white p-2.5 space-y-1.5 text-[11px]">
                            <p className="font-semibold text-[#1E5C3E]">
                              {lang === 'kn'
                                ? `ಸೇರಿಸಲಾದ ಲಭ್ಯ ವಸ್ತುಗಳು (${summary.availableCount}) • ನವೀಕರಿಸಿದ ಮೊತ್ತ: ₹${formatExactInr(summary.grandTotal)}`
                                : `Included in Final Order (${summary.availableCount} available) · Updated Total: ₹${formatExactInr(summary.grandTotal)}`}
                            </p>
                            <div className="border-t border-[#F4EFE6] pt-1.5 space-y-1">
                              <p className="font-semibold text-[#A23B1D]">
                                {lang === 'kn'
                                  ? `ಹೊರಗಿಡಲಾದ ವಸ್ತುಗಳು (${activeExcludedItems.length}) — ₹0`
                                  : `Excluded from Order (${activeExcludedItems.length}) — not charged:`}
                              </p>
                              <ul className="space-y-1 text-[#5A392C]">
                                {activeExcludedItems.map((ex) => (
                                  <li key={ex.uid} className="leading-snug">
                                    •{' '}
                                    <strong>
                                      {lang === 'kn' ? ex.nameKn : ex.nameEn}
                                    </strong>{' '}
                                    ({ex.requestedLabel}) —{' '}
                                    {ex.status === 'available-nearby' &&
                                    ex.nearbyShopNameEn ? (
                                      <span className="font-medium text-[#8E5B0C]">
                                        {lang === 'kn'
                                          ? `${ex.nearbyShopNameKn} (${ex.nearbyDistanceKm ?? ''} km) ನಲ್ಲಿ ಲಭ್ಯ`
                                          : `Suggested nearby: ${ex.nearbyShopNameEn} (${ex.nearbyDistanceKm ?? ''} km)`}
                                      </span>
                                    ) : (
                                      <span className="font-semibold text-[#A23B1D]">
                                        {lang === 'kn'
                                          ? 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ'
                                          : 'Out of Stock – Not Available Nearby'}
                                      </span>
                                    )}
                                  </li>
                                ))}
                              </ul>
                            </div>
                          </div>

                          {bestCompleteAltShop && (
                            <div className="pt-0.5">
                              <p className="text-[11px] font-medium text-[#1E5C3E]">
                                {lang === 'kn'
                                  ? `${bestCompleteAltShop.nameKn} (${storeDistances[bestCompleteAltShop.id]} km) ನಿಮ್ಮ ಎಲ್ಲಾ ವಸ್ತುಗಳನ್ನು ಒಂದೇ ಅಂಗಡಿಯಲ್ಲಿ ಹೊಂದಿದೆ.`
                                  : `${bestCompleteAltShop.nameEn} (${storeDistances[bestCompleteAltShop.id]} km) has 100% of items in stock as one single-shop order.`}
                              </p>
                              <button
                                type="button"
                                onClick={() =>
                                  onSwitchEntireBasketToShop(
                                    bestCompleteAltShop.id
                                  )
                                }
                                className="mt-1.5 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-semibold text-white cursor-pointer"
                                style={{
                                  backgroundColor:
                                    bestCompleteAltShop.accentHex,
                                }}
                              >
                                <Store className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? `ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು ${bestCompleteAltShop.nameKn} ಗೆ ಬದಲಿಸಿ`
                                    : `Switch Entire Basket to ${bestCompleteAltShop.nameEn}`}
                                </span>
                              </button>
                            </div>
                          )}

                          {/* Required 3 Options: Proceed with Available Items, Review Grocery List, Cancel Order */}
                          <div className="flex flex-wrap items-center gap-1.5 pt-1">
                            {summary.insufficientItems.length > 0 &&
                              summary.availableCount > 0 && (
                                <button
                                  type="button"
                                  data-testid="drawer-proceed-available-btn"
                                  onClick={handleProceedAvailableItemsInDrawer}
                                  className="inline-flex items-center gap-1 rounded-lg bg-[#236B48] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  <span>
                                    {lang === 'kn'
                                      ? 'ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ'
                                      : 'Proceed with Available Items'}
                                  </span>
                                </button>
                              )}

                            <button
                              type="button"
                              data-testid="drawer-review-list-btn"
                              onClick={() =>
                                setShowReviewGroceryList((prev) => !prev)
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-[#D9D2C3] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
                            >
                              <span>
                                {showReviewGroceryList
                                  ? lang === 'kn'
                                    ? 'ಪಟ್ಟಿ ವಿವರ ಮುಚ್ಚಿ'
                                    : 'Hide Grocery List'
                                  : lang === 'kn'
                                    ? 'ದಿನಸಿ ಪಟ್ಟಿ ಪರಿಶೀಲಿಸಿ'
                                    : 'Review Grocery List'}
                              </span>
                            </button>

                            <button
                              type="button"
                              data-testid="drawer-cancel-order-btn"
                              onClick={handleCancelOrderInDrawer}
                              className="inline-flex items-center gap-1 rounded-lg border border-[#F2D4C8] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#A23B1D] hover:bg-[#FDF0EB] cursor-pointer"
                            >
                              <X className="h-3 w-3" />
                              <span>
                                {lang === 'kn' ? 'ಆರ್ಡರ್ ರದ್ದುಮಾಡಿ' : 'Cancel Order'}
                              </span>
                            </button>
                          </div>

                          {showReviewGroceryList && (
                            <div className="mt-2 space-y-1.5 rounded-xl border border-[#ECE7DC] bg-white p-2.5 text-[11px]">
                              <p className="font-semibold text-[#1F241F]">
                                {lang === 'kn'
                                  ? 'ಸಂಪೂರ್ಣ ಪಟ್ಟಿ ಲಭ್ಯತೆ ವಿವರ'
                                  : 'Complete Grocery List Availability'}
                              </p>
                              {summary.includedAvailableItems.map((entry) => {
                                const prod = catalogMap[entry.productId];
                                if (!prod) return null;
                                const unitCfg = getUnitConfigForStore(
                                  prod,
                                  cartStoreId
                                );
                                const linePrice = computeLinePrice(
                                  entry.quantity,
                                  prod.price,
                                  unitCfg
                                );
                                return (
                                  <div
                                    key={`rev-inc-${entry.productId}`}
                                    className="flex items-center justify-between gap-2 text-[#1E5C3E]"
                                  >
                                    <span className="truncate font-medium">
                                      ✓ {lang === 'kn' ? prod.nameKn : prod.nameEn}{' '}
                                      ({formatBaseQty(entry.quantity, unitCfg, lang)})
                                    </span>
                                    <span className="shrink-0 font-semibold tabular-nums">
                                      Included · ₹{linePrice}
                                    </span>
                                  </div>
                                );
                              })}
                              {activeExcludedItems.map((ex) => (
                                <div
                                  key={`rev-exc-${ex.uid}`}
                                  className={`flex items-center justify-between gap-2 ${
                                    ex.status === 'available-nearby'
                                      ? 'text-[#8E5B0C]'
                                      : 'text-[#A23B1D]'
                                  }`}
                                >
                                  <span className="truncate font-medium">
                                    ✕ {lang === 'kn' ? ex.nameKn : ex.nameEn} (
                                    {ex.requestedLabel})
                                  </span>
                                  <span className="shrink-0 font-semibold text-right">
                                    {ex.status === 'available-nearby' &&
                                    ex.nearbyShopNameEn
                                      ? `Excluded · Nearby: ${ex.nearbyShopNameEn}`
                                      : 'Excluded · Out of Stock – Not Available Nearby'}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Single Selected Store Basket Card */}
                  <div className="overflow-hidden rounded-2xl border border-[#ECE7DC] bg-white">
                    <div
                      className="flex items-center justify-between gap-2 px-3.5 py-2.5"
                      style={{ backgroundColor: basketStore.washHex }}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="font-display flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-white text-xs font-bold"
                          style={{ color: basketStore.accentHex }}
                        >
                          {basketStore.monogram}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <p className="truncate text-xs font-semibold text-[#1F241F]">
                              {lang === 'kn'
                                ? basketStore.nameKn
                                : basketStore.nameEn}
                            </p>
                            <span
                              data-testid={`basket-live-status-${basketStore.id}`}
                              className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase shrink-0 ${
                                liveStatus.isOpen
                                  ? 'bg-[#EAF5EE] text-[#1D5A3C]'
                                  : 'bg-[#FDF0EB] text-[#A23B1D]'
                              }`}
                            >
                              <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                  liveStatus.isOpen
                                    ? 'bg-[#236B48] animate-pulse'
                                    : 'bg-[#B84A27]'
                                }`}
                              />
                              LIVE {liveStatus.isOpen ? 'OPEN' : 'CLOSED'}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#555A54] tabular-nums">
                            {hasConfirmedLocation
                              ? `${storeDistances[basketStore.id]} km • `
                              : `${lang === 'kn' ? basketStore.areaKn : basketStore.areaEn} • `}
                            {lang === 'kn'
                              ? liveStatus.formattedHoursKn
                              : liveStatus.formattedHoursEn}
                          </p>
                        </div>
                      </div>

                      <span
                        className="text-xs font-bold tabular-nums shrink-0"
                        style={{ color: basketStore.accentHex }}
                      >
                        ₹{summary.subtotal}
                      </span>
                    </div>

                    {!liveStatus.isOpen && (
                      <div className="flex items-center gap-2 border-b border-[#F2D4C8] bg-[#FDF0EB] px-3.5 py-2 text-[11px] font-medium text-[#8E3519]">
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[#B84A27]" />
                        <span>
                          {lang === 'kn'
                            ? `ಈ ಅಂಗಡಿ ಪ್ರಸ್ತುತ ಮುಚ್ಚಲಾಗಿದೆ (ಸಮಯ: ${liveStatus.formattedHoursKn}). ತೆರೆದಾಗ ಪೂರೈಸಲಾಗುತ್ತದೆ.`
                            : `Shop is currently closed (Hours: ${liveStatus.formattedHoursEn}). Orders placed now will be queued for opening.`}
                        </span>
                      </div>
                    )}

                    {/* Discount status strip */}
                    <div className="border-b border-[#F2EDE3] bg-[#FCFBF7] px-3.5 py-1.5 text-[11px] font-medium text-[#5F645E] tabular-nums">
                      {summary.discount > 0 ? (
                        <span
                          className="font-semibold"
                          style={{ color: basketStore.accentHex }}
                        >
                          ✓{' '}
                          {lang === 'kn'
                            ? `₹${summary.discount} ರಿಯಾಯಿತಿ ಅನ್ವಯವಾಗಿದೆ`
                            : `₹${summary.discount} basket discount applied`}
                        </span>
                      ) : (
                        <span>
                          {lang === 'kn'
                            ? `₹${basketStore.discountAmount} ಉಳಿಸಲು ಈ ಅಂಗಡಿಯಲ್ಲಿ ₹${summary.remainingForDiscount} ಸೇರಿಸಿ`
                            : `Add ₹${summary.remainingForDiscount} more at this shop for ₹${basketStore.discountAmount} off`}
                        </span>
                      )}
                    </div>

                    <ul className="divide-y divide-[#F4EFE6] px-3.5">
                      {summary.validItems.map((entry) => {
                        const product = catalogMap[entry.productId];
                        if (!product) return null;
                        const unitCfg = getUnitConfigForStore(
                          product,
                          cartStoreId
                        );
                        const availQty = getStockQty(
                          entry.productId,
                          cartStoreId
                        );
                        const inStock =
                          Boolean(
                            stockMatrix[entry.productId]?.[cartStoreId]
                          ) && availQty >= unitCfg.minOrderBaseQty;
                        const exceedsStock =
                          inStock && entry.quantity > availQty;
                        const atMaxStock =
                          entry.quantity + unitCfg.stepBaseQty > availQty;
                        const lineTotal = computeLinePrice(
                          entry.quantity,
                          product.price,
                          unitCfg
                        );
                        const qtyLabel = formatBaseQty(
                          entry.quantity,
                          unitCfg,
                          lang
                        );
                        const availLabel = formatBaseQty(
                          availQty,
                          unitCfg,
                          lang
                        );

                        return (
                          <li
                            key={entry.productId}
                            className="flex items-center justify-between gap-2.5 py-3"
                          >
                            <div className="flex min-w-0 items-center gap-2.5">
                              <div className="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#F0EBE1] bg-white p-1.5">
                                <ProductImage
                                  src={product.image}
                                  alt={product.nameEn}
                                  fallbackIconClassName="h-5 w-5 text-[#9EA29A]"
                                />
                              </div>
                              <div className="min-w-0">
                                <p className="truncate text-xs font-semibold text-[#1F241F]">
                                  {lang === 'kn'
                                    ? product.nameKn
                                    : product.nameEn}
                                </p>
                                <p className="text-[11px] text-[#7A7E77] tabular-nums">
                                  {qtyLabel} •{' '}
                                  {formatPricePerUnit(
                                    product.price,
                                    unitCfg,
                                    lang
                                  )}{' '}
                                  ={' '}
                                  {inStock && !exceedsStock ? (
                                    <strong className="text-[#1F241F]">
                                      ₹{lineTotal}
                                    </strong>
                                  ) : (
                                    <strong className="text-[#B84A27]">
                                      {lang === 'kn'
                                        ? 'ಹೊರಗಿಡಲಾಗಿದೆ (₹0)'
                                        : 'Excluded (₹0)'}
                                    </strong>
                                  )}
                                </p>
                                {(() => {
                                  const nearby =
                                    summary.nearbySuggestionByProductId[
                                      entry.productId
                                    ] ?? null;
                                  if (!inStock) {
                                    return (
                                      <p className="text-[10px] font-semibold text-[#B84A27]">
                                        {nearby
                                          ? lang === 'kn'
                                            ? `ಸ್ಟಾಕ್ ಇಲ್ಲ · ಹತ್ತಿರದ ಅಂಗಡಿ: ${nearby.store.nameKn} (${nearby.distanceKm} km)`
                                            : `Out of stock · Suggested nearby: ${nearby.store.nameEn} (${nearby.distanceKm} km)`
                                          : lang === 'kn'
                                            ? 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ'
                                            : 'Out of Stock – Not Available Nearby'}
                                      </p>
                                    );
                                  }
                                  if (exceedsStock) {
                                    return (
                                      <p className="text-[10px] font-semibold text-[#B84A27] tabular-nums">
                                        {nearby
                                          ? lang === 'kn'
                                            ? `ಕೇವಲ ${availLabel} ಲಭ್ಯ · ಹತ್ತಿರದ ಅಂಗಡಿ: ${nearby.store.nameKn}`
                                            : `Only ${availLabel} here · Suggested nearby: ${nearby.store.nameEn}`
                                          : lang === 'kn'
                                            ? `ಕೇವಲ ${availLabel} ಲಭ್ಯವಿದೆ · ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ`
                                            : `Only ${availLabel} in stock · Out of Stock – Not Available Nearby`}
                                      </p>
                                    );
                                  }
                                  return null;
                                })()}
                              </div>
                            </div>

                            <div className="inline-flex items-center rounded-lg border border-[#ECE7DC] bg-[#F8F5EE] p-0.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  onUpdateCartQty(
                                    entry.productId,
                                    -unitCfg.stepBaseQty
                                  )
                                }
                                aria-label="Decrease quantity"
                                className="flex h-6 w-6 items-center justify-center rounded-md bg-white text-[#1F241F] cursor-pointer"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="min-w-[44px] px-1 text-center text-[11px] font-bold text-[#1F241F] tabular-nums whitespace-nowrap">
                                {qtyLabel}
                              </span>
                              <button
                                type="button"
                                disabled={!inStock || atMaxStock}
                                onClick={() =>
                                  onUpdateCartQty(
                                    entry.productId,
                                    unitCfg.stepBaseQty
                                  )
                                }
                                aria-label="Increase quantity"
                                title={
                                  atMaxStock
                                    ? `Max available stock (${availLabel})`
                                    : undefined
                                }
                                className="flex h-6 w-6 items-center justify-center rounded-md text-white disabled:cursor-not-allowed disabled:opacity-40 cursor-pointer"
                                style={{
                                  backgroundColor: basketStore.accentHex,
                                }}
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>

                  {/* Smart Single-Store Basket Fulfillment Entry Inside Drawer */}
                  {onOpenSmartBasketFulfillment && (
                    <div className="rounded-2xl border border-[#CEE6D7] bg-[#F4FAF6] p-3.5">
                      <div className="flex items-start gap-2.5">
                        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[#236B48]" />
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-semibold text-[#1E5C3E]">
                            {lang === 'kn'
                              ? 'ಈ ಅಂಗಡಿಯಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳು ನಿಮಗೆ ಬೇಕೇ?'
                              : 'Do you need any items that are unavailable in this shop?'}
                          </p>
                          <p className="mt-0.5 text-[11px] leading-snug text-[#466353]">
                            {lang === 'kn'
                              ? 'ಕಾಣೆಯಾದ ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಿ ಮತ್ತು ನಿಮ್ಮ ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು ಒಂದೇ ತೆರೆದ ಅಂಗಡಿಗೆ ವರ್ಗಾಯಿಸಿ.'
                              : 'Add missing items from all registered shops and transfer your complete basket to ONE OPEN shop.'}
                          </p>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                onCloseDrawer();
                                onOpenSmartBasketFulfillment('browse');
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-[#236B48] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                            >
                              <span>
                                {lang === 'kn'
                                  ? 'ಕಾಣೆಯಾದ ವಸ್ತುಗಳನ್ನು ಹುಡುಕಿ'
                                  : 'Find Missing Items'}
                              </span>
                              <ArrowRight className="h-3 w-3" />
                            </button>
                            {tempMissingCount > 0 && (
                              <button
                                type="button"
                                onClick={() => {
                                  onCloseDrawer();
                                  onOpenSmartBasketFulfillment('matches');
                                }}
                                className="inline-flex items-center gap-1 rounded-lg border border-[#236B48] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#236B48] hover:bg-[#EAF5EE] cursor-pointer"
                              >
                                <span>
                                  {lang === 'kn'
                                    ? `ಅಂಗಡಿ ಹೊಂದಿಸಿ (${tempMissingCount})`
                                    : `Match Single Shop (${tempMissingCount})`}
                                </span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Fulfilment Mode Selector (Self Pickup & Shop Delivery) */}
                  <div className="rounded-2xl border border-[#ECE7DC] bg-white p-4">
                    <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1F241F]">
                        {lang === 'kn'
                          ? 'ವಿತರಣೆ ಅಥವಾ ಸ್ವಯಂ ಪಿಕಪ್ ಆಯ್ಕೆಮಾಡಿ'
                          : 'Choose Self Pickup or Shop Delivery'}
                      </h3>

                      {hasConfirmedLocation ? (
                        cartStoreServiceability.isDeliveryAvailable ? (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#CEE6D7] bg-[#EAF5EE] px-2 py-0.5 text-[10px] font-semibold text-[#1E5C3E] tabular-nums">
                            <CheckCircle2 className="h-3 w-3 text-[#236B48]" />
                            {lang === 'kn'
                              ? 'ವಿತರಣೆ ಲಭ್ಯವಿದೆ'
                              : 'Delivery Available'}{' '}
                            ({cartStoreServiceability.distanceKm} /{' '}
                            {cartStoreServiceability.maxDeliveryRadiusKm} km)
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md border border-[#F2D4C8] bg-[#FDF0EB] px-2 py-0.5 text-[10px] font-semibold text-[#9E3C1D] tabular-nums">
                            <AlertTriangle className="h-3 w-3 text-[#B84A27]" />
                            {lang === 'kn'
                              ? 'ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ'
                              : 'Outside Delivery Area'}
                          </span>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={onOpenLocationPicker}
                          className="inline-flex items-center gap-1 rounded-md border border-[#DCE6DF] bg-[#EAF5EE] px-2 py-0.5 text-[10px] font-semibold text-[#236B48] hover:bg-[#DCF0E3] cursor-pointer"
                        >
                          <MapPin className="h-3 w-3" />
                          <span>
                            {lang === 'kn'
                              ? 'ಸ್ಥಳ ದೃಢೀಕರಿಸಿ'
                              : 'Confirm Location'}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      {FULFILMENT_OPTIONS.map((opt) => {
                        const isDeliveryBlocked =
                          opt.id === 'shop-delivery' && isOutsideDeliveryArea;
                        const needsLocationConfirm =
                          opt.id === 'shop-delivery' && !hasConfirmedLocation;
                        const selected =
                          effectiveFulfilmentMode === opt.id &&
                          !isDeliveryBlocked &&
                          !needsLocationConfirm;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={isDeliveryBlocked}
                            onClick={() => {
                              if (isDeliveryBlocked) return;
                              if (needsLocationConfirm) {
                                setFormError(
                                  lang === 'kn'
                                    ? 'ಅಂಗಡಿ ವಿತರಣೆ ಪರಿಶೀಲಿಸಲು ದಯವಿಟ್ಟು ಮೊದಲು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ.'
                                    : 'Please select your location first to check if Shop Delivery is available.'
                                );
                                onOpenLocationPicker();
                                return;
                              }
                              setFormError(null);
                              onSelectFulfilment(opt.id);
                            }}
                            className={`flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-all ${
                              isDeliveryBlocked
                                ? 'cursor-not-allowed opacity-55'
                                : 'cursor-pointer'
                            }`}
                            style={
                              selected
                                ? {
                                    borderColor: basketStore.accentHex,
                                    backgroundColor: basketStore.washHex,
                                  }
                                : {
                                    borderColor: '#ECE7DC',
                                    backgroundColor: '#FCFBF7',
                                  }
                            }
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                style={{
                                  color: selected
                                    ? basketStore.accentHex
                                    : '#6B7069',
                                }}
                              >
                                {opt.id === 'self-pickup' ? (
                                  <PackageCheck className="h-4 w-4" />
                                ) : (
                                  <Store className="h-4 w-4" />
                                )}
                              </span>
                              <div>
                                <p className="text-xs font-semibold text-[#1F241F]">
                                  {lang === 'kn' ? opt.labelKn : opt.labelEn}
                                </p>
                                <p className="text-[11px] text-[#666B64]">
                                  {isDeliveryBlocked
                                    ? lang === 'kn'
                                      ? `ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ (ಗರಿಷ್ಠ ${cartStoreServiceability.maxDeliveryRadiusKm} km)`
                                      : `Outside Delivery Area (max ${cartStoreServiceability.maxDeliveryRadiusKm} km)`
                                    : needsLocationConfirm
                                      ? lang === 'kn'
                                        ? 'ವಿತರಣಾ ಲಭ್ಯತೆ ಪರಿಶೀಲಿಸಲು ಮೊದಲು ಸ್ಥಳ ಆಯ್ಕೆಮಾಡಿ'
                                        : 'Select your location first to check delivery availability'
                                      : lang === 'kn'
                                        ? opt.descKn
                                        : opt.descEn}
                                </p>
                              </div>
                            </div>
                            <span className="text-xs font-bold text-[#1F241F] tabular-nums shrink-0 ml-2">
                              {isDeliveryBlocked
                                ? lang === 'kn'
                                  ? 'ಲಭ್ಯವಿಲ್ಲ'
                                  : 'Unavailable'
                                : needsLocationConfirm
                                  ? lang === 'kn'
                                    ? 'ಸ್ಥಳ ಆಯ್ಕೆಮಾಡಿ'
                                    : 'Set Location'
                                  : opt.fee === 0
                                    ? lang === 'kn'
                                      ? 'ಉಚಿತ'
                                      : 'Free'
                                    : `₹${opt.fee}`}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    {isOutsideDeliveryArea && (
                      <div className="mt-2.5 flex items-start justify-between gap-2 rounded-xl border border-[#F2D4C8] bg-[#FDF0EB] px-3 py-2 text-[11px] text-[#8E3519]">
                        <span className="leading-snug tabular-nums">
                          {lang === 'kn'
                            ? `ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ: ನಿಮ್ಮ ಸ್ಥಳವು ${cartStoreServiceability.distanceKm} km ದೂರದಲ್ಲಿದೆ (ಗರಿಷ್ಠ ${cartStoreServiceability.maxDeliveryRadiusKm} km). ಸ್ವಯಂ ಪಿಕಪ್ ಆಯ್ಕೆಮಾಡಲಾಗಿದೆ.`
                            : `Outside Delivery Area: Your location is ${cartStoreServiceability.distanceKm} km away (shop max: ${cartStoreServiceability.maxDeliveryRadiusKm} km). Self Pickup is selected instead, or change your address.`}
                        </span>
                        <button
                          type="button"
                          onClick={onOpenLocationPicker}
                          className="shrink-0 font-semibold underline hover:text-[#66230E] cursor-pointer"
                        >
                          {lang === 'kn' ? 'ಬದಲಿಸಿ' : 'Change'}
                        </button>
                      </div>
                    )}

                    {!hasConfirmedLocation && (
                      <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#CEE6D7] bg-[#F4FAF6] px-3 py-2 text-[11px] text-[#1E5C3E]">
                        <span className="leading-snug">
                          {lang === 'kn'
                            ? `${basketStore.nameKn} ವಿತರಣೆ ಲಭ್ಯವಿದೆಯೇ ಎಂದು ಪರಿಶೀಲಿಸಲು ಮೊದಲು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ, ಅಥವಾ ಸ್ವಯಂ ಪಿಕಪ್ ಆಯ್ಕೆಮಾಡಿ.`
                            : `Please select your location first to check delivery availability for ${basketStore.nameEn}, or continue with Self Pickup.`}
                        </span>
                        <button
                          type="button"
                          onClick={onOpenLocationPicker}
                          className="shrink-0 font-semibold underline hover:text-[#15422B] cursor-pointer"
                        >
                          {lang === 'kn' ? 'ಸ್ಥಳ ಆಯ್ಕೆಮಾಡಿ' : 'Select Location'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Flipkart/Amazon-Style Delivery Address Confirmation (for Shop Delivery) */}
                  {effectiveFulfilmentMode === 'shop-delivery' && (
                    <div
                      data-testid="checkout-delivery-address-card"
                      className={`rounded-2xl border bg-white p-4 transition-colors ${
                        deliveryAddressConfirmed
                          ? 'border-[#9AD0AE] bg-[#FAFDFB]'
                          : 'border-[#E8CBA1] bg-[#FFFCF6]'
                      }`}
                    >
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <MapPin className="h-4 w-4 text-[#236B48]" />
                          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1F241F]">
                            {lang === 'kn'
                              ? 'ವಿತರಣಾ ವಿಳಾಸ ದೃಢೀಕರಣ'
                              : 'Delivery Address'}
                          </h3>
                        </div>
                        {deliveryAddressConfirmed ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#EAF5EE] px-2 py-0.5 text-[10.5px] font-bold text-[#1E5C3E]">
                            <CheckCircle2 className="h-3 w-3" />
                            {lang === 'kn' ? 'ದೃಢೀಕರಿಸಲಾಗಿದೆ' : 'Address Confirmed'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#FEF5E2] px-2 py-0.5 text-[10.5px] font-bold text-[#8E5B0C]">
                            {lang === 'kn'
                              ? 'ದೃಢೀಕರಣ ಅಗತ್ಯವಿದೆ'
                              : 'Confirm to Proceed'}
                          </span>
                        )}
                      </div>

                      {!isEditingAddress ? (
                        <div className="space-y-3">
                          {/* Quick Switch Saved Addresses (if multiple) */}
                          {savedAddresses.length > 1 && (
                            <div className="flex flex-wrap gap-1.5">
                              {savedAddresses.map((addr) => {
                                const isCurrent = activeSavedAddress?.id === addr.id;
                                return (
                                  <button
                                    key={addr.id}
                                    type="button"
                                    disabled={switchingSavedAddrId === addr.id}
                                    onClick={() =>
                                      void handleSwitchSavedAddressInCheckout(addr)
                                    }
                                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold cursor-pointer ${
                                      isCurrent
                                        ? 'border-[#236B48] bg-[#EAF5EE] text-[#1E5C3E]'
                                        : 'border-[#E5DFD3] bg-[#FCFBF7] text-[#555A54] hover:border-[#236B48]'
                                    }`}
                                  >
                                    <span>{addr.label}</span>
                                    {addr.pincode && (
                                      <span className="text-[10px] opacity-75">
                                        ({addr.pincode})
                                      </span>
                                    )}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* Saved Address Display Box */}
                          <div className="rounded-xl border border-[#ECE7DC] bg-white p-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-[#1F241F]">
                                {customerName || 'Customer Name Required'}
                              </span>
                              <span className="rounded bg-[#F3EFE6] px-1.5 py-0.5 text-[10px] font-semibold uppercase text-[#4E534D]">
                                {activeSavedAddress?.label || 'Saved'}
                              </span>
                              {customerPhone && (
                                <span className="text-xs font-semibold text-[#3C413B] tabular-nums">
                                  • {customerPhone}
                                </span>
                              )}
                            </div>

                            {activeSavedAddress ? (
                              <div className="mt-1.5 space-y-0.5 text-xs leading-relaxed text-[#4D524C]">
                                {(activeSavedAddress.houseNumber ||
                                  activeSavedAddress.streetName ||
                                  activeSavedAddress.area) ? (
                                  <>
                                    <p>
                                      {[
                                        activeSavedAddress.houseNumber,
                                        activeSavedAddress.streetName,
                                      ]
                                        .filter(Boolean)
                                        .join(', ')}
                                    </p>
                                    <p>
                                      {[
                                        activeSavedAddress.area,
                                        activeSavedAddress.landmark
                                          ? `Near ${activeSavedAddress.landmark}`
                                          : '',
                                      ]
                                        .filter(Boolean)
                                        .join(', ')}
                                    </p>
                                    <p className="font-medium text-[#1F241F]">
                                      {[
                                        activeSavedAddress.city,
                                        activeSavedAddress.pincode,
                                      ]
                                        .filter(Boolean)
                                        .join(' - ')}
                                    </p>
                                  </>
                                ) : (
                                  <p>{activeSavedAddress.formattedAddress}</p>
                                )}
                              </div>
                            ) : customerAddress.trim() ? (
                              <p className="mt-1.5 text-xs leading-relaxed text-[#4D524C]">
                                {customerAddress}
                              </p>
                            ) : (
                              <p className="mt-1.5 text-xs text-[#B84A27]">
                                No delivery address details saved yet. Click Edit Address to add your address.
                              </p>
                            )}
                          </div>

                          {/* Flipkart / Amazon Action Buttons */}
                          <div className="flex flex-wrap items-center gap-2">
                            {!deliveryAddressConfirmed ? (
                              <button
                                type="button"
                                data-testid="deliver-to-this-address-btn"
                                onClick={handleDeliverToThisAddress}
                                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#236B48] px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                              >
                                <Check className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? 'ಈ ವಿಳಾಸಕ್ಕೆ ತಲುಪಿಸಿ'
                                    : 'Deliver to this address'}
                                </span>
                              </button>
                            ) : (
                              <div className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#BBDAC6] bg-[#EAF5EE] px-3 py-2 text-xs font-semibold text-[#1E5C3E]">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? 'ಈ ವಿಳಾಸಕ್ಕೆ ತಲುಪಿಸಲಾಗುತ್ತಿದೆ'
                                    : 'Delivering to this address'}
                                </span>
                              </div>
                            )}

                            <button
                              type="button"
                              data-testid="edit-checkout-address-btn"
                              onClick={() => {
                                populateAddressFormFromState();
                                setIsEditingAddress(true);
                                setDeliveryAddressConfirmed(false);
                              }}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#DCE6DF] bg-white px-3 py-2 text-xs font-semibold text-[#1F241F] hover:bg-[#F3EFE6] cursor-pointer"
                            >
                              <Pencil className="h-3.5 w-3.5 text-[#236B48]" />
                              <span>
                                {lang === 'kn' ? 'ವಿಳಾಸ ತಿದ್ದುಪಡಿ' : 'Edit address'}
                              </span>
                            </button>

                            <button
                              type="button"
                              data-testid="add-new-checkout-address-btn"
                              onClick={() => {
                                populateNewAddressForm();
                                setIsEditingAddress(true);
                                setDeliveryAddressConfirmed(false);
                              }}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#DCE6DF] bg-white px-2.5 py-2 text-xs font-semibold text-[#236B48] hover:bg-[#EAF5EE] cursor-pointer"
                            >
                              <Plus className="h-3.5 w-3.5" />
                              <span>
                                {lang === 'kn' ? 'ಹೊಸ ವಿಳಾಸ' : 'Add new'}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={onOpenLocationPicker}
                              className="inline-flex items-center gap-1 rounded-xl border border-[#ECE7DC] bg-[#FCFBF7] px-2.5 py-2 text-[11px] font-semibold text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                            >
                              <MapPin className="h-3 w-3" />
                              <span>{lang === 'kn' ? 'ನಕ್ಷೆ' : 'Map Pin'}</span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        /* Inline Structured Add / Edit Delivery Address Form */
                        <form
                          onSubmit={handleSaveCheckoutAddress}
                          className="space-y-2.5 rounded-xl border border-[#DCE6DF] bg-white p-3"
                        >
                          <div className="flex items-center justify-between">
                            <p className="text-xs font-bold text-[#1F241F]">
                              {addressEditorMode === 'edit' && activeSavedAddress
                                ? lang === 'kn'
                                  ? 'ವಿತರಣಾ ವಿಳಾಸ ನವೀಕರಿಸಿ'
                                  : 'Update Delivery Address'
                                : lang === 'kn'
                                  ? 'ಹೊಸ ವಿತರಣಾ ವಿಳಾಸ ಸೇರಿಸಿ'
                                  : 'Add New Delivery Address'}
                            </p>
                            <div className="inline-flex rounded-lg border border-[#E5DFD3] bg-[#FCFBF7] p-0.5 text-[10.5px] font-semibold">
                              {(['Home', 'Work', 'Other'] as const).map((lbl) => (
                                <button
                                  key={lbl}
                                  type="button"
                                  onClick={() => setAddrLabel(lbl)}
                                  className={`rounded-md px-2 py-0.5 cursor-pointer ${
                                    addrLabel === lbl
                                      ? 'bg-[#236B48] text-white'
                                      : 'text-[#585D57]'
                                  }`}
                                >
                                  {lbl}
                                </button>
                              ))}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                Full Name *
                              </label>
                              <input
                                type="text"
                                value={addrName}
                                onChange={(e) => setAddrName(e.target.value)}
                                placeholder="Recipient full name"
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                Mobile Number *
                              </label>
                              <input
                                type="tel"
                                value={addrMobile}
                                onChange={(e) => setAddrMobile(e.target.value)}
                                placeholder="10-digit mobile number"
                                maxLength={14}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] tabular-nums focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                House / Flat / Building *
                              </label>
                              <input
                                type="text"
                                value={addrHouse}
                                onChange={(e) => setAddrHouse(e.target.value)}
                                placeholder="e.g. #42, Sri Nilaya"
                                maxLength={80}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                Street / Road Name *
                              </label>
                              <input
                                type="text"
                                value={addrStreet}
                                onChange={(e) => setAddrStreet(e.target.value)}
                                placeholder="e.g. 2nd Cross, Kuvempu Rd"
                                maxLength={120}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                Area / Locality *
                              </label>
                              <input
                                type="text"
                                value={addrArea}
                                onChange={(e) => setAddrArea(e.target.value)}
                                placeholder="e.g. Vinoba Nagar"
                                maxLength={120}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                Landmark (Optional)
                              </label>
                              <input
                                type="text"
                                value={addrLandmark}
                                onChange={(e) => setAddrLandmark(e.target.value)}
                                placeholder="e.g. Near Ganesha Temple"
                                maxLength={120}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                City *
                              </label>
                              <input
                                type="text"
                                value={addrCity}
                                onChange={(e) => setAddrCity(e.target.value)}
                                placeholder="e.g. Shivamogga"
                                maxLength={80}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                PIN Code *
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={addrPincode}
                                onChange={(e) =>
                                  setAddrPincode(
                                    e.target.value.replace(/\D/g, '').slice(0, 6)
                                  )
                                }
                                placeholder="e.g. 577201"
                                maxLength={6}
                                className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-2.5 py-1.5 text-xs text-[#1F241F] tabular-nums focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          {addressFormError && (
                            <p className="text-[11px] font-medium text-[#B84A27]">
                              {addressFormError}
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-2 pt-1">
                            <button
                              type="submit"
                              disabled={savingAddress}
                              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#236B48] px-3 py-2 text-xs font-semibold text-white hover:bg-[#1B5539] disabled:opacity-60 cursor-pointer"
                            >
                              {savingAddress ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Check className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {savingAddress
                                  ? 'Saving Address...'
                                  : 'Save & Deliver Here'}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setIsEditingAddress(false);
                                setAddressFormError(null);
                              }}
                              className="rounded-xl border border-[#E2DCCE] bg-[#FCFBF7] px-3 py-2 text-xs font-semibold text-[#555A54] hover:bg-[#F3EFE6] cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                  )}

                  {/* Contact Details Confirmation Card (for Self Pickup) */}
                  {effectiveFulfilmentMode === 'self-pickup' && (
                    <div
                      data-testid="checkout-pickup-contact-card"
                      className={`rounded-2xl border bg-white p-4 transition-colors ${
                        pickupContactConfirmed
                          ? 'border-[#9AD0AE] bg-[#FAFDFB]'
                          : 'border-[#E8CBA1] bg-[#FFFCF6]'
                      }`}
                    >
                      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Store className="h-4 w-4 text-[#236B48]" />
                          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1F241F]">
                            {lang === 'kn'
                              ? 'ಪಿಕಪ್ ಮತ್ತು ಸಂಪರ್ಕ ವಿವರ ದೃಢೀಕರಣ'
                              : 'Confirm Contact & Pickup Details'}
                          </h3>
                        </div>
                        {pickupContactConfirmed ? (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#EAF5EE] px-2 py-0.5 text-[10.5px] font-bold text-[#1E5C3E]">
                            <CheckCircle2 className="h-3 w-3" />
                            {lang === 'kn' ? 'ದೃಢೀಕರಿಸಲಾಗಿದೆ' : 'Confirmed'}
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-md bg-[#FEF5E2] px-2 py-0.5 text-[10.5px] font-bold text-[#8E5B0C]">
                            {lang === 'kn'
                              ? 'ದೃಢೀಕರಣ ಅಗತ್ಯವಿದೆ'
                              : 'Confirm to Proceed'}
                          </span>
                        )}
                      </div>

                      <div className="mb-3 rounded-xl border border-[#ECE7DC] bg-white p-2.5 text-xs">
                        <p className="text-[10.5px] font-semibold uppercase tracking-wide text-[#757A73]">
                          {lang === 'kn' ? 'ಅಂಗಡಿ ಪಿಕಪ್ ಸ್ಥಳ' : 'Pickup Store'}
                        </p>
                        <p className="font-semibold text-[#1F241F]">
                          {lang === 'kn' ? basketStore.nameKn : basketStore.nameEn}
                        </p>
                        <p className="text-[11px] text-[#5F645E]">
                          {lang === 'kn'
                            ? basketStore.addressKn
                            : basketStore.addressEn}
                        </p>
                      </div>

                      {!pickupContactConfirmed ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                {lang === 'kn' ? 'ಪೂರ್ಣ ಹೆಸರು *' : 'Full Name *'}
                              </label>
                              <input
                                type="text"
                                value={customerName}
                                onChange={(e) => {
                                  setCustomerName(e.target.value);
                                  setPickupContactError(null);
                                }}
                                placeholder={
                                  lang === 'kn' ? 'ನಿಮ್ಮ ಹೆಸರು' : 'Your full name'
                                }
                                maxLength={100}
                                className="w-full rounded-xl border border-[#E2DCCE] bg-[#FCFBF7] px-3 py-2 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                            <div>
                              <label className="mb-0.5 block text-[10.5px] font-semibold text-[#4B504A]">
                                {lang === 'kn'
                                  ? '10-ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ *'
                                  : '10-Digit Mobile Number *'}
                              </label>
                              <input
                                type="tel"
                                value={customerPhone}
                                onChange={(e) => {
                                  setCustomerPhone(e.target.value);
                                  setPickupContactError(null);
                                }}
                                placeholder={
                                  lang === 'kn'
                                    ? '10-ಅಂಕಿಯ ಮೊಬೈಲ್ ಸಂಖ್ಯೆ'
                                    : 'e.g. 9876543210'
                                }
                                maxLength={14}
                                className="w-full rounded-xl border border-[#E2DCCE] bg-[#FCFBF7] px-3 py-2 text-xs text-[#1F241F] tabular-nums focus:border-[#236B48] focus:bg-white focus:outline-none"
                              />
                            </div>
                          </div>

                          {pickupContactError && (
                            <p className="text-[11px] font-medium text-[#B84A27]">
                              {pickupContactError}
                            </p>
                          )}

                          <button
                            type="button"
                            data-testid="confirm-pickup-contact-btn"
                            onClick={() => void handleConfirmPickupContact()}
                            className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[#236B48] px-3.5 py-2.5 text-xs font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                          >
                            <Check className="h-3.5 w-3.5" />
                            <span>
                              {lang === 'kn'
                                ? 'ಸಂಪರ್ಕ ವಿವರ ದೃಢೀಕರಿಸಿ'
                                : 'Confirm Contact Details'}
                            </span>
                          </button>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#BBDAC6] bg-[#EAF5EE] px-3 py-2 text-xs text-[#1E5C3E]">
                          <div className="min-w-0">
                            <p className="truncate font-semibold">
                              {customerName} ·{' '}
                              <span className="tabular-nums">
                                {customerPhone}
                              </span>
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => setPickupContactConfirmed(false)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#BBDAC6] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#1E5C3E] hover:bg-[#F5FBF7] cursor-pointer"
                          >
                            <Pencil className="h-3 w-3" />
                            <span>{lang === 'kn' ? 'ಬದಲಿಸಿ' : 'Edit'}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Customer Contact & Payment Method Form (UPI Apps + Optional QR + Cash on Delivery) */}
                  <form
                    id="kirana-checkout-form"
                    onSubmit={handleCheckoutSubmit}
                    className="rounded-2xl border border-[#ECE7DC] bg-white p-4 space-y-3.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-[#1F241F]">
                        {lang === 'kn'
                          ? 'ಪಾವತಿ ವಿಧಾನ ಆಯ್ಕೆಮಾಡಿ'
                          : 'Select Payment Method'}
                      </h3>
                      {!isCheckoutContactReady && (
                        <span className="rounded bg-[#FEF5E2] px-2 py-0.5 text-[10px] font-semibold text-[#8E5B0C]">
                          {requiresDeliveryAddressConfirm
                            ? lang === 'kn'
                              ? 'ಮೊದಲು ವಿಳಾಸ ದೃಢೀಕರಿಸಿ'
                              : 'Confirm Address First'
                            : lang === 'kn'
                              ? 'ಮೊದಲು ಸಂಪರ್ಕ ದೃಢೀಕರಿಸಿ'
                              : 'Confirm Contact First'}
                        </span>
                      )}
                    </div>

                    {!isCheckoutContactReady && (
                      <div className="flex items-start gap-2 rounded-xl border border-[#EED9B7] bg-[#FEF9EE] px-3 py-2 text-[11px] text-[#7E520B]">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B27412]" />
                        <span>
                          {requiresDeliveryAddressConfirm
                            ? lang === 'kn'
                              ? 'ಪಾವತಿ ವಿಧಾನವನ್ನು ಆಯ್ಕೆಮಾಡಲು ಮತ್ತು ಆರ್ಡರ್ ಸಲ್ಲಿಸಲು ದಯವಿಟ್ಟು ಮೇಲಿನ "ಈ ವಿಳಾಸಕ್ಕೆ ತಲುಪಿಸಿ" ಬಟನ್ ಕ್ಲಿಕ್ ಮಾಡಿ.'
                              : 'Click "Deliver to this address" (or edit and save your address) above to unlock payment & order confirmation.'
                            : lang === 'kn'
                              ? 'ಪಾವತಿಗೆ ಮುಂದುವರಿಯಲು ದಯವಿಟ್ಟು ಮೇಲಿನ "ಸಂಪರ್ಕ ವಿವರ ದೃಢೀಕರಿಸಿ" ಕ್ಲಿಕ್ ಮಾಡಿ.'
                              : 'Click "Confirm Contact Details" above to unlock payment & order confirmation.'}
                        </span>
                      </div>
                    )}

                    <div
                      className={`space-y-3.5 transition-opacity ${
                        !isCheckoutContactReady
                          ? 'pointer-events-none opacity-50'
                          : ''
                      }`}
                    >
                      {/* Two Clean Highlighted Payment Method Cards */}
                      <div className="space-y-2">
                        {/* Option 1: UPI Payment (Direct App Request + Optional QR) */}
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentMethod('UPI');
                            setFormError(null);
                          }}
                          className="flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-all cursor-pointer"
                          style={
                            paymentMethod === 'UPI'
                              ? {
                                  borderColor: basketStore.accentHex,
                                  backgroundColor: basketStore.washHex,
                                  boxShadow: `0 0 0 1px ${basketStore.accentHex}`,
                                }
                              : {
                                  borderColor: '#ECE7DC',
                                  backgroundColor: '#FCFBF7',
                                }
                          }
                        >
                          <span
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white border border-[#E6DFD1]"
                            style={{
                              color:
                                paymentMethod === 'UPI'
                                  ? basketStore.accentHex
                                  : '#646962',
                            }}
                          >
                            <Smartphone className="h-5 w-5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-bold text-[#1F241F]">
                                {lang === 'kn'
                                  ? 'UPI ಪಾವತಿ (GPay / PhonePe / Paytm / BHIM)'
                                  : 'UPI Payment (GPay / PhonePe / Paytm / BHIM)'}
                              </p>
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                  paymentMethod === 'UPI'
                                    ? 'border-transparent text-white'
                                    : 'border-[#C9C2B4] bg-white'
                                }`}
                                style={
                                  paymentMethod === 'UPI'
                                    ? { backgroundColor: basketStore.accentHex }
                                    : undefined
                                }
                              >
                                {paymentMethod === 'UPI' && (
                                  <Check className="h-2.5 w-2.5" />
                                )}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-[#5F645E]">
                              {lang === 'kn'
                                ? 'ನಿಮ್ಮ UPI ಆ್ಯಪ್‌ನಲ್ಲಿ ನೇರವಾಗಿ ಪಾವತಿಸಿ ಅಥವಾ ಐಚ್ಛಿಕ QR ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ'
                                : 'Pay directly via Google Pay, PhonePe, Paytm or BHIM (QR optional)'}
                            </p>
                          </div>
                        </button>

                        {/* Option 2: Cash on Delivery (COD) */}
                        <button
                          type="button"
                          onClick={() => {
                            setPaymentMethod('COD');
                            setFormError(null);
                          }}
                          className="flex w-full items-start gap-3 rounded-xl border p-3 text-left transition-all cursor-pointer"
                          style={
                            isCodSelected
                              ? {
                                  borderColor: basketStore.accentHex,
                                  backgroundColor: basketStore.washHex,
                                  boxShadow: `0 0 0 1px ${basketStore.accentHex}`,
                                }
                              : {
                                  borderColor: '#ECE7DC',
                                  backgroundColor: '#FCFBF7',
                                }
                          }
                        >
                          <span
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white border border-[#E6DFD1]"
                            style={{
                              color: isCodSelected
                                ? basketStore.accentHex
                                : '#646962',
                            }}
                          >
                            <Banknote className="h-5 w-5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-2">
                              <p className="text-xs font-bold text-[#1F241F]">
                                {lang === 'kn'
                                  ? 'ನಗದು ಪಾವತಿ (Cash on Delivery)'
                                  : 'Cash on Delivery (COD)'}
                              </p>
                              <span
                                className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                                  isCodSelected
                                    ? 'border-transparent text-white'
                                    : 'border-[#C9C2B4] bg-white'
                                }`}
                                style={
                                  isCodSelected
                                    ? { backgroundColor: basketStore.accentHex }
                                    : undefined
                                }
                              >
                                {isCodSelected && (
                                  <Check className="h-2.5 w-2.5" />
                                )}
                              </span>
                            </div>
                            <p className="mt-0.5 text-[11px] text-[#5F645E]">
                              {lang === 'kn'
                                ? 'ಆರ್ಡರ್ ತಲುಪಿದಾಗ ಅಥವಾ ಅಂಗಡಿಯಲ್ಲಿ ಪಿಕಪ್ ಮಾಡುವಾಗ ನಗದು ಪಾವತಿಸಿ'
                                : 'Pay when your order arrives or at the shop pickup counter'}
                            </p>
                          </div>
                        </button>
                      </div>

                      {/* ── UPI Direct App Payment Panel (Works on ALL devices + Optional QR) ── */}
                      {paymentMethod === 'UPI' && (
                        <div className="space-y-3 rounded-xl border border-[#ECE7DC] bg-[#FCFBF7] p-3.5">
                          {hasMerchantUpi && upiPaymentUri ? (
                            <>
                              {/* Shop-Specific Merchant UPI Payment Details Banner */}
                              <div
                                data-testid="merchant-upi-details-card"
                                className="rounded-xl border border-[#DCE6DF] bg-white p-3"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-semibold uppercase tracking-wide text-[#5F645E]">
                                      {lang === 'kn'
                                        ? `${basketStore.nameKn} • ವ್ಯಾಪಾರಿ UPI ವಿವರ`
                                        : `${basketStore.nameEn} • Merchant UPI Details`}
                                    </p>
                                    <p className="truncate text-xs font-bold text-[#1F241F]">
                                      {merchantDisplayName}
                                    </p>
                                    <p className="text-[10.5px] text-[#666B64] tabular-nums">
                                      {lang === 'kn'
                                        ? 'ಆರ್ಡರ್ ಉಲ್ಲೇಖ:'
                                        : 'Order Ref:'}{' '}
                                      <span className="font-mono font-semibold text-[#1F241F]">
                                        {draftOrderRef}
                                      </span>
                                    </p>
                                  </div>
                                  <span className="rounded-lg bg-[#EAF5EE] px-2.5 py-1 text-xs font-bold text-[#1E5C3E] tabular-nums shrink-0">
                                    ₹{formatExactInr(summary.grandTotal)}
                                  </span>
                                </div>

                                <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg border border-[#ECE7DC] bg-[#FCFBF7] px-2.5 py-1.5 text-left">
                                  <div className="min-w-0">
                                    <p className="text-[10px] font-medium uppercase tracking-wide text-[#757A73]">
                                      {lang === 'kn'
                                        ? 'ಅಂಗಡಿ UPI ID'
                                        : 'Merchant UPI ID'}
                                    </p>
                                    <p
                                      data-testid="checkout-merchant-upi-id"
                                      className="truncate font-mono text-xs font-semibold text-[#1F241F]"
                                    >
                                      {merchantUpiId}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={handleCopyMerchantUpi}
                                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E2DCCE] bg-white px-2 py-1 text-[10.5px] font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
                                  >
                                    {copiedMerchantUpi ? (
                                      <>
                                        <Check className="h-3 w-3 text-[#236B48]" />
                                        <span className="text-[#236B48]">
                                          {lang === 'kn'
                                            ? 'ನಕಲಿಸಲಾಗಿದೆ'
                                            : 'Copied'}
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <Copy className="h-3 w-3" />
                                        <span>
                                          {lang === 'kn'
                                            ? 'ನಕಲಿಸಿ'
                                            : 'Copy UPI ID'}
                                        </span>
                                      </>
                                    )}
                                  </button>
                                </div>
                              </div>

                              {/* Tap-to-Pay UPI App Launcher Grid (Actually triggers UPI payment intent on click!) */}
                              <div>
                                <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[#1F241F]">
                                  <Smartphone className="h-3.5 w-3.5 text-[#236B48]" />
                                  <span>
                                    {lang === 'kn'
                                      ? 'ಪಾವತಿಸಲು UPI ಆ್ಯಪ್ ಮೇಲೆ ಕ್ಲಿಕ್ ಮಾಡಿ'
                                      : 'Tap a UPI App to Pay Now'}
                                  </span>
                                </p>
                                <div className="grid grid-cols-2 gap-2">
                                  {UPI_APP_OPTIONS.slice(0, 4).map((opt) => {
                                    const selected = upiChannel === opt.id;
                                    return (
                                      <button
                                        key={opt.id}
                                        type="button"
                                        data-testid={`upi-app-btn-${opt.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                                        onClick={() => handleLaunchUpiChannel(opt.id)}
                                        className="flex items-center justify-between gap-2 rounded-xl border bg-white px-2.5 py-2 text-xs font-semibold transition-all hover:bg-[#FAF8F2] cursor-pointer"
                                        style={
                                          selected
                                            ? {
                                                borderColor: basketStore.accentHex,
                                                boxShadow: `0 0 0 1px ${basketStore.accentHex}`,
                                                color: '#1F241F',
                                              }
                                            : {
                                                borderColor: '#E5DFD3',
                                                color: '#585D57',
                                              }
                                        }
                                      >
                                        <span className="flex min-w-0 items-center gap-2">
                                          <span
                                            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[10px] font-bold"
                                            style={{
                                              backgroundColor: opt.badgeBg,
                                              color: opt.badgeFg,
                                            }}
                                          >
                                            {opt.badgeText}
                                          </span>
                                          <span className="truncate">
                                            {lang === 'kn' ? opt.labelKn : opt.labelEn}
                                          </span>
                                        </span>
                                        <ExternalLink className="h-3 w-3 shrink-0 opacity-60" />
                                      </button>
                                    );
                                  })}
                                </div>
                                {UPI_APP_OPTIONS.slice(4).map((opt) => {
                                  const selected = upiChannel === opt.id;
                                  return (
                                    <button
                                      key={opt.id}
                                      type="button"
                                      data-testid="upi-app-btn-other"
                                      onClick={() => handleLaunchUpiChannel(opt.id)}
                                      className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border bg-white px-2.5 py-1.5 text-[11px] font-semibold transition-all hover:bg-[#FAF8F2] cursor-pointer"
                                      style={
                                        selected
                                          ? {
                                              borderColor: basketStore.accentHex,
                                              boxShadow: `0 0 0 1px ${basketStore.accentHex}`,
                                              color: '#1F241F',
                                            }
                                          : {
                                              borderColor: '#E5DFD3',
                                              color: '#585D57',
                                            }
                                      }
                                    >
                                      <span>
                                        {lang === 'kn' ? opt.labelKn : opt.labelEn}
                                      </span>
                                      <ExternalLink className="h-3 w-3 opacity-70" />
                                    </button>
                                  );
                                })}
                              </div>

                              {/* Primary Direct UPI App Payment CTA & Dynamic QR Alternative */}
                              <div
                                data-testid="upi-direct-launcher-card"
                                className="rounded-xl border border-[#E6DFD1] bg-white p-3.5 text-center"
                              >
                                <button
                                  type="button"
                                  onClick={() => handleLaunchUpiChannel(upiChannel)}
                                  data-testid="pay-with-upi-app-link"
                                  data-upi-href={selectedAppDeepLink || upiPaymentUri || ''}
                                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-4 py-3 text-xs font-bold text-white shadow-xs transition-opacity hover:opacity-95 cursor-pointer"
                                  style={{
                                    backgroundColor: basketStore.accentHex,
                                  }}
                                >
                                  <Smartphone className="h-4 w-4" />
                                  <span>
                                    {upiChannel === 'Other UPI Apps'
                                      ? lang === 'kn'
                                        ? `UPI ಆ್ಯಪ್ ತೆರೆಯಿರಿ • ₹${formatExactInr(summary.grandTotal)}`
                                        : `Open UPI App & Pay • ₹${formatExactInr(summary.grandTotal)}`
                                      : lang === 'kn'
                                        ? `${upiChannel} ನಲ್ಲಿ ಪಾವತಿಸಿ • ₹${formatExactInr(summary.grandTotal)}`
                                        : `Pay ₹${formatExactInr(summary.grandTotal)} with ${upiChannel}`}
                                  </span>
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </button>

                                {upiChannel !== 'Other UPI Apps' && (
                                  <button
                                    type="button"
                                    onClick={() => handleLaunchUpiChannel('Other UPI Apps')}
                                    data-testid="universal-upi-intent-link"
                                    className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#CEE6D7] bg-[#F2FAF5] px-3 py-1.5 text-[11px] font-semibold text-[#1E5C3E] hover:bg-[#E4F4EA] cursor-pointer"
                                  >
                                    <span>
                                      {lang === 'kn'
                                        ? 'ಬೇರೆ ಇನ್‌ಸ್ಟಾಲ್ ಮಾಡಿದ UPI ಆ್ಯಪ್ ಆಯ್ಕೆಮಾಡಿ'
                                        : 'Choose another installed UPI app'}
                                    </span>
                                  </button>
                                )}

                                {upiLaunchNotice && (
                                  <div
                                    role="status"
                                    data-testid="upi-launch-status-banner"
                                    className={`mt-2.5 rounded-lg border px-2.5 py-2 text-left text-[11px] leading-snug ${
                                      upiLaunchStatus === 'unavailable'
                                        ? 'border-[#EED9B7] bg-[#FEF7E8] text-[#7E520B]'
                                        : 'border-[#CEE6D7] bg-[#F4FAF6] text-[#1E5C3E]'
                                    }`}
                                  >
                                    <p className="font-medium">{upiLaunchNotice}</p>
                                    {upiLaunchStatus === 'unavailable' && (
                                      <div className="mt-2 flex flex-wrap gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => setShowQrAlternative(true)}
                                          className="rounded-md border border-[#E2C692] bg-white px-2 py-1 text-[10.5px] font-semibold text-[#664106] hover:bg-[#FFF9ED] cursor-pointer"
                                        >
                                          {lang === 'kn'
                                            ? 'QR ಕೋಡ್ ತೋರಿಸಿ'
                                            : 'Use QR Code Below'}
                                        </button>
                                        <button
                                          type="button"
                                          onClick={handleCopyMerchantUpi}
                                          className="rounded-md border border-[#E2C692] bg-white px-2 py-1 text-[10.5px] font-semibold text-[#664106] hover:bg-[#FFF9ED] cursor-pointer"
                                        >
                                          {copiedMerchantUpi
                                            ? lang === 'kn'
                                              ? 'UPI ID ನಕಲಿಸಲಾಗಿದೆ'
                                              : 'UPI ID Copied'
                                            : lang === 'kn'
                                              ? 'UPI ID ನಕಲಿಸಿ'
                                              : 'Copy UPI ID'}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}

                                {/* Optional QR Code Alternative (never forced on mobile unless toggled or fallback needed) */}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowQrAlternative((prev) => !prev)
                                  }
                                  className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#535852] underline hover:text-[#1F241F] cursor-pointer"
                                >
                                  <QrCode className="h-3.5 w-3.5" />
                                  <span>
                                    {showQrAlternative
                                      ? lang === 'kn'
                                        ? 'QR ಕೋಡ್ ಮರೆಮಾಡಿ'
                                        : 'Hide QR Code'
                                      : lang === 'kn'
                                        ? 'ಅಥವಾ QR ಕೋಡ್ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ (ಐಚ್ಛಿಕ)'
                                        : 'Or Scan QR Code instead (Optional)'}
                                  </span>
                                </button>

                                {showQrAlternative && (
                                  <div className="mt-2.5 space-y-1.5">
                                    <div className="mx-auto flex h-44 w-44 items-center justify-center rounded-xl border border-[#EFEAE0] bg-white p-2">
                                      {qrLoading || !qrDataUrl ? (
                                        <Loader2 className="h-6 w-6 animate-spin text-[#236B48]" />
                                      ) : (
                                        <img
                                          src={qrDataUrl}
                                          alt={`Dynamic UPI QR code for ${merchantDisplayName} ₹${formatExactInr(summary.grandTotal)}`}
                                          className="h-full w-full object-contain"
                                        />
                                      )}
                                    </div>
                                    <p className="text-[10.5px] text-[#5F645E]">
                                      {lang === 'kn'
                                        ? `ಯಾವುದೇ UPI ಆ್ಯಪ್ ಮೂಲಕ ಸ್ಕ್ಯಾನ್ ಮಾಡಿ — ₹${formatExactInr(summary.grandTotal)} (${merchantUpiId}) ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಭರ್ತಿಯಾಗುತ್ತದೆ.`
                                        : `Scan from any UPI app — exact bill ₹${formatExactInr(summary.grandTotal)} INR to ${merchantUpiId} is pre-filled.`}
                                    </p>
                                  </div>
                                )}
                              </div>

                              {/* Step 2: Payment Confirmation (UTR + Optional Screenshot) */}
                              <div className="space-y-2.5 rounded-xl border border-[#E6DFD1] bg-white p-3">
                                <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#1F241F]">
                                  <ShieldCheck className="h-3.5 w-3.5 text-[#236B48]" />
                                  <span>
                                    {lang === 'kn'
                                      ? 'ಪಾವತಿ ದೃಢೀಕರಣ ವಿವರ ನಮೂದಿಸಿ'
                                      : 'Confirm Your UPI Payment'}
                                  </span>
                                </div>

                                <div>
                                  <label
                                    htmlFor="kirana-utr-input"
                                    className="mb-1 block text-[11px] font-semibold text-[#4B504A]"
                                  >
                                    {lang === 'kn'
                                      ? 'UPI ವಹಿವಾಟು ಸಂಖ್ಯೆ (UTR / Ref No.) *'
                                      : 'UPI Transaction Reference Number (UTR) *'}
                                  </label>
                                  <input
                                    id="kirana-utr-input"
                                    type="text"
                                    value={utrInput}
                                    onChange={(e) => {
                                      setUtrInput(e.target.value);
                                      setFormError(null);
                                    }}
                                    placeholder={
                                      lang === 'kn'
                                        ? 'ಉದಾ: 412345678901 (12 ಅಂಕಿಗಳ UTR)'
                                        : 'e.g. 412345678901 (12-digit UTR from UPI app)'
                                    }
                                    maxLength={40}
                                    className="w-full rounded-lg border border-[#E2DCCE] bg-[#FCFBF7] px-3 py-2 font-mono text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                                  />
                                  {utrInput.trim().length > 0 && (
                                    <p className="mt-1 text-[10.5px] text-[#666B64]">
                                      {isValidUtrNumber(utrInput) ? (
                                        <span className="font-medium text-[#236B48]">
                                          ✓{' '}
                                          {lang === 'kn'
                                            ? `ಮಾನ್ಯ UTR: ${normalizedUtrPreview}`
                                            : `Valid UTR format: ${normalizedUtrPreview}`}
                                        </span>
                                      ) : (
                                        <span className="text-[#B84A27]">
                                          {lang === 'kn'
                                            ? 'ಕನಿಷ್ಠ 8 ಅಕ್ಷರ/ಅಂಕಿಗಳ UTR ನಮೂದಿಸಿ'
                                            : 'Enter at least 8 letters/digits from your UPI receipt'}
                                        </span>
                                      )}
                                    </p>
                                  )}
                                </div>

                                {/* Optional Payment Screenshot Upload */}
                                <div>
                                  <label className="mb-1 block text-[11px] font-semibold text-[#4B504A]">
                                    {lang === 'kn'
                                      ? 'ಪಾವತಿ ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ (ಐಚ್ಛಿಕ)'
                                      : 'Upload Payment Screenshot (Optional)'}
                                  </label>
                                  <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp"
                                    onChange={handleSelectScreenshot}
                                    className="hidden"
                                  />
                                  {screenshotPreviewUrl && screenshotFile ? (
                                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[#CEE6D7] bg-[#F4FAF6] p-2">
                                      <div className="flex items-center gap-2 min-w-0">
                                        <img
                                          src={screenshotPreviewUrl}
                                          alt="Payment proof preview"
                                          className="h-10 w-10 shrink-0 rounded-md border border-[#DCE6DF] object-cover bg-white"
                                        />
                                        <div className="min-w-0">
                                          <p className="truncate text-[11px] font-semibold text-[#1F241F]">
                                            {screenshotFile.name}
                                          </p>
                                          <p className="text-[10px] text-[#585D57] tabular-nums">
                                            {(
                                              screenshotFile.size / 1024
                                            ).toFixed(0)}{' '}
                                            KB
                                          </p>
                                        </div>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={clearScreenshot}
                                        className="rounded-md border border-[#E5DFD3] bg-white px-2 py-1 text-[10.5px] font-semibold text-[#B84A27] hover:bg-[#FDF0EB] cursor-pointer"
                                      >
                                        {lang === 'kn' ? 'ತೆಗೆದುಹಾಕಿ' : 'Remove'}
                                      </button>
                                    </div>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => fileInputRef.current?.click()}
                                      className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#D3CCB9] bg-[#FCFBF7] px-3 py-2 text-[11px] font-semibold text-[#535852] hover:border-[#236B48] hover:text-[#236B48] cursor-pointer"
                                    >
                                      <ImagePlus className="h-3.5 w-3.5" />
                                      <span>
                                        {lang === 'kn'
                                          ? 'ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಆಯ್ಕೆಮಾಡಿ (JPG / PNG / WEBP)'
                                          : 'Attach Payment Screenshot (JPG / PNG / WEBP)'}
                                      </span>
                                    </button>
                                  )}
                                </div>

                                <p className="rounded-lg bg-[#FEF7E8] px-2.5 py-2 text-[10.5px] leading-snug text-[#7E520B]">
                                  {lang === 'kn'
                                    ? 'ಸೂಚನೆ: ಅಂಗಡಿ ಮಾಲೀಕರು ನಿಮ್ಮ UTR ಪಾವತಿಯನ್ನು ಪರಿಶೀಲಿಸುವವರೆಗೆ ಆರ್ಡರ್ "Awaiting Verification" ಸ್ಥಿತಿಯಲ್ಲಿರುತ್ತದೆ.'
                                    : 'Secure verification: Your order stays Awaiting Verification until the shop owner confirms receipt of funds — never marked Paid automatically.'}
                                </p>

                                {/* Explicit Failed / Cancelled UPI Payment Handling */}
                                {upiLaunchStatus === 'cancelled' ? (
                                  <div
                                    data-testid="upi-cancelled-banner"
                                    className="rounded-xl border border-[#F2D4C8] bg-[#FDF0EB] p-3 text-[11px] text-[#8E3519] space-y-2"
                                  >
                                    <p className="font-semibold">
                                      {lang === 'kn'
                                        ? 'UPI ಪಾವತಿ ರದ್ದುಗೊಂಡಿದೆ ಅಥವಾ ವಿಫಲವಾಗಿದೆ'
                                        : 'UPI Payment Cancelled or Failed'}
                                    </p>
                                    <p className="leading-snug">
                                      {lang === 'kn'
                                        ? 'ಯಾವುದೇ ಆರ್ಡರ್ ದೃಢಪಟ್ಟಿಲ್ಲ ಮತ್ತು ನಿಮ್ಮ ಬುಟ್ಟಿಯಲ್ಲಿರುವ ವಸ್ತುಗಳು ಸುರಕ್ಷಿತವಾಗಿವೆ. ದಯವಿಟ್ಟು UPI ಮೂಲಕ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ ಅಥವಾ Cash on Delivery ಆಯ್ಕೆಮಾಡಿ.'
                                        : 'No order was confirmed and your basket items are safe. Retry UPI payment or switch to Cash on Delivery.'}
                                    </p>
                                    <div className="flex flex-wrap gap-2">
                                      <button
                                        type="button"
                                        data-testid="upi-retry-btn"
                                        onClick={handleRetryUpiPayment}
                                        className="rounded-lg border border-[#E2C692] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1F241F] hover:bg-[#FAF8F2] cursor-pointer"
                                      >
                                        {lang === 'kn'
                                          ? 'UPI ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ'
                                          : 'Retry UPI Payment'}
                                      </button>
                                      <button
                                        type="button"
                                        data-testid="upi-switch-cod-btn"
                                        onClick={() => {
                                          setPaymentMethod('COD');
                                          setUpiLaunchStatus('idle');
                                          setFormError(null);
                                        }}
                                        className="rounded-lg bg-[#236B48] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                                      >
                                        {lang === 'kn'
                                          ? 'Cash on Delivery ಆಯ್ಕೆಮಾಡಿ'
                                          : 'Switch to Cash on Delivery'}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    data-testid="upi-payment-cancelled-btn"
                                    onClick={handleMarkUpiCancelledOrFailed}
                                    className="w-full rounded-lg border border-[#E5DFD3] bg-[#FCFBF7] px-3 py-1.5 text-[11px] font-semibold text-[#666B64] hover:border-[#F2D4C8] hover:bg-[#FDF0EB] hover:text-[#B84A27] transition-colors cursor-pointer"
                                  >
                                    {lang === 'kn'
                                      ? 'ಪಾವತಿ ವಿಫಲವಾಗಿದೆ ಅಥವಾ ರದ್ದುಗೊಳಿಸಲಾಗಿದೆಯೇ?'
                                      : 'Payment Failed or Cancelled? Cancel & Retry / Switch to COD'}
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            /* Honest Unconfigured Merchant UPI Notice (Never invents a fake UPI ID) */
                            <div className="rounded-xl border border-[#EED9B7] bg-[#FEF7E8] p-3 text-[11px] leading-relaxed text-[#7E520B]">
                              <p className="font-semibold text-[#664106]">
                                {lang === 'kn'
                                  ? 'ಈ ಅಂಗಡಿಗೆ UPI ID ಇನ್ನೂ ಸಕ್ರಿಯಗೊಂಡಿಲ್ಲ'
                                  : 'Merchant UPI ID Not Configured Yet'}
                              </p>
                              <p className="mt-1">
                                {lang === 'kn'
                                  ? `${basketStore.nameKn} ಮಾಲೀಕರು Shop Owner Portal → UPI Payments ನಲ್ಲಿ ತಮ್ಮ ಅಂಗಡಿ UPI ID ಸೇರಿಸಬೇಕಿದೆ. ಈಗಲೇ ಆರ್ಡರ್ ಮಾಡಲು Cash on Delivery (COD) ಆಯ್ಕೆಮಾಡಿ.`
                                  : `${basketStore.nameEn} has not configured a Merchant UPI ID yet (Shop Owner Portal → UPI Payments). Please switch to Cash on Delivery (COD) below to confirm your order right now.`}
                              </p>
                              <button
                                type="button"
                                onClick={() => {
                                  setPaymentMethod('COD');
                                  setFormError(null);
                                }}
                                className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-[#236B48] px-3 py-1.5 text-[11px] font-semibold text-white hover:opacity-95 cursor-pointer"
                              >
                                <Banknote className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? 'Cash on Delivery ಆಯ್ಕೆಮಾಡಿ'
                                    : 'Switch to Cash on Delivery'}
                                </span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* COD Helpful Confirmation Note */}
                      {isCodSelected && (
                        <div className="rounded-xl border border-[#CEE6D7] bg-[#F4FAF6] px-3 py-2.5 text-[11px] leading-snug text-[#1E5C3E]">
                          {lang === 'kn'
                            ? 'ನಗದು ಆರ್ಡರ್ ತಕ್ಷಣವೇ ದೃಢಪಡುತ್ತದೆ. ಆರ್ಡರ್ ತಲುಪಿದಾಗ ಅಥವಾ ಅಂಗಡಿಯಲ್ಲಿ ಪಿಕಪ್ ಮಾಡುವಾಗ ನಗದು ಪಾವತಿಸಿ.'
                            : 'Your COD order confirms immediately without online payment. Pay cash at delivery or shop pickup counter.'}
                        </div>
                      )}
                    </div>

                    {formError && (
                      <div className="rounded-lg border border-[#F2D4C8] bg-[#FDF0EB] px-3 py-2.5 text-xs font-medium text-[#B84A27] space-y-2">
                        <p>{formError}</p>
                        {stockConflictDetected && onOpenSmartBasketFulfillment && (
                          <button
                            type="button"
                            onClick={() => {
                              onCloseDrawer();
                              onOpenSmartBasketFulfillment('matches');
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#236B48] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                          >
                            <Sparkles className="h-3.5 w-3.5" />
                            <span>
                              {lang === 'kn'
                                ? 'ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಗೆ ತೆರೆದ ಅಂಗಡಿ ಹುಡುಕಿ'
                                : 'Find an OPEN Shop for Entire Basket'}
                            </span>
                          </button>
                        )}
                      </div>
                    )}
                  </form>
                </div>
              )}
            </div>

            {/* Sticky Drawer Checkout Footer */}
            {summary.totalCount > 0 && !lastOrder && (
              <div className="border-t border-[#ECE7DC] bg-white px-5 py-4">
                <div className="mb-3 space-y-1 text-xs tabular-nums">
                  <div className="flex justify-between text-[#5F645E]">
                    <span>
                      {lang === 'kn'
                        ? `ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳ ಉಪ-ಒಟ್ಟು (${summary.availableCount})`
                        : `Included Items Subtotal (${summary.availableCount})`}
                    </span>
                    <span>₹{formatExactInr(summary.subtotal)}</span>
                  </div>
                  {summary.discount > 0 && (
                    <div className="flex justify-between font-semibold text-[#236B48]">
                      <span>
                        {lang === 'kn' ? 'ಅಂಗಡಿ ರಿಯಾಯಿತಿ' : 'Basket Discount'}
                      </span>
                      <span>− ₹{formatExactInr(summary.discount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-[#5F645E]">
                    <span>
                      {lang === 'kn' ? 'ವಿತರಣಾ ಶುಲ್ಕ' : 'Fulfilment Fee'}
                    </span>
                    <span>
                      {summary.deliveryFee === 0
                        ? lang === 'kn'
                          ? 'ಉಚಿತ'
                          : 'Free'
                        : `₹${formatExactInr(summary.deliveryFee)}`}
                    </span>
                  </div>
                  <div className="flex justify-between text-[#5F645E]">
                    <span>
                      {lang === 'kn' ? 'ತೆರಿಗೆ (GST ಒಳಗೊಂಡಿದೆ)' : 'Taxes (GST incl.)'}
                    </span>
                    <span>₹{formatExactInr(summary.taxAmount)}</span>
                  </div>
                  <div className="flex justify-between border-t border-[#F0EBE1] pt-2 text-sm font-bold text-[#1F241F]">
                    <span>
                      {lang === 'kn' ? 'ಪಾವತಿಸಬೇಕಾದ ಮೊತ್ತ' : 'Total Payable'}
                    </span>
                    <span>₹{formatExactInr(summary.grandTotal)}</span>
                  </div>
                </div>

                <button
                  type="submit"
                  form="kirana-checkout-form"
                  disabled={
                    submitting ||
                    summary.availableCount === 0 ||
                    summary.insufficientItems.length > 0 ||
                    !isCheckoutContactReady ||
                    (paymentMethod === 'UPI' &&
                      (!hasMerchantUpi || upiLaunchStatus === 'cancelled'))
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-xl py-3 text-sm font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-55 cursor-pointer"
                  style={{ backgroundColor: basketStore.accentHex }}
                >
                  {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                  <span>
                    {submitting
                      ? submittingPhase === 'validating'
                        ? lang === 'kn'
                          ? 'ಲೈವ್ ಸ್ಟಾಕ್ ಪರಿಶೀಲಿಸಲಾಗುತ್ತಿದೆ...'
                          : 'Revalidating Live Stock...'
                        : submittingPhase === 'uploading'
                          ? lang === 'kn'
                            ? 'ಪಾವತಿ ಸ್ಕ್ರೀನ್‌ಶಾಟ್ ಅಪ್‌ಲೋಡ್ ಆಗುತ್ತಿದೆ...'
                            : 'Uploading Payment Screenshot...'
                          : paymentMethod === 'UPI'
                            ? lang === 'kn'
                              ? 'UPI ಪಾವತಿ ಸಲ್ಲಿಸಲಾಗುತ್ತಿದೆ...'
                              : 'Submitting UPI Payment...'
                            : lang === 'kn'
                              ? 'COD ಆರ್ಡರ್ ದೃಢೀಕರಿಸಲಾಗುತ್ತಿದೆ...'
                              : 'Confirming COD Order...'
                      : summary.insufficientItems.length > 0
                        ? lang === 'kn'
                          ? 'ಚೆಕ್‌ಔಟ್‌ಗಾಗಿ ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳನ್ನು ಸರಿಹೊಂದಿಸಿ'
                          : 'Resolve Unavailable Items Above to Checkout'
                        : !isCheckoutContactReady
                          ? requiresDeliveryAddressConfirm
                            ? lang === 'kn'
                              ? 'ಮೇಲೆ ವಿತರಣಾ ವಿಳಾಸ ದೃಢೀಕರಿಸಿ'
                              : 'Confirm Delivery Address Above First'
                            : lang === 'kn'
                              ? 'ಮೇಲೆ ಸಂಪರ್ಕ ವಿವರ ದೃಢೀಕರಿಸಿ'
                              : 'Confirm Contact Details Above First'
                          : paymentMethod === 'UPI'
                            ? lang === 'kn'
                              ? `UPI ಪಾವತಿ ಸಲ್ಲಿಸಿ • ₹${formatExactInr(summary.grandTotal)}`
                              : `Submit UPI Payment • ₹${formatExactInr(summary.grandTotal)}`
                            : lang === 'kn'
                              ? `COD ಆರ್ಡರ್ ದೃಢೀಕರಿಸಿ • ₹${formatExactInr(summary.grandTotal)}`
                              : `Place COD Order • ₹${formatExactInr(summary.grandTotal)}`}
                  </span>
                  {!submitting && <ArrowRight className="h-4 w-4" />}
                </button>
              </div>
            )}
          </aside>
        </div>
      )}
    </>
  );
};
