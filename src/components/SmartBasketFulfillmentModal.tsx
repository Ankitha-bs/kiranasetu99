import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  Clock,
  Filter,
  Loader2,
  MapPin,
  Minus,
  PackageCheck,
  Plus,
  Search,
  ShoppingBasket,
  Sparkles,
  Store,
  Tag,
  Trash2,
  Truck,
  X,
  XCircle,
} from 'lucide-react';
import { Product } from '../data/products';
import { StoreId, StoreInfo } from '../data/stores';
import {
  CartItem,
  Language,
  ShopInventoryRecord,
  ShopOwnershipDoc,
  UserLocation,
} from '../types';
import {
  LiveShopBasketRevalidation,
  revalidateShopBasketLive,
} from '../services/kiranaDb';
import { evaluateLiveShopStatus } from '../utils/shopHours';
import { searchProductsByIdentity } from '../utils/productSearch';
import {
  buildAllShopsCatalog,
  evaluateSmartBasketFulfillment,
  SingleShopFulfillmentCandidate,
  SingleShopItemStatus,
} from '../utils/smartBasketMatcher';
import { formatBaseQty, formatPricePerUnit } from '../utils/unitMath';
import { ProductImage } from './ProductImage';

type ModalStep = 'browse' | 'matches' | 'confirm';

interface SmartBasketFulfillmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  activeStore: StoreInfo;
  cartStoreId: StoreId;
  originalCart: CartItem[];
  tempMissingItems: CartItem[];
  onChangeTempMissingItems: React.Dispatch<React.SetStateAction<CartItem[]>>;
  onUpdateOriginalCartQty: (productId: string, deltaBaseQty: number) => void;
  registeredStores: StoreInfo[];
  allShopsInventory: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships: Partial<Record<StoreId, ShopOwnershipDoc>>;
  storeDistances: Record<StoreId, number>;
  storeDeliveryRadii: Record<StoreId, number>;
  userLocation: UserLocation | null;
  initialStep?: 'browse' | 'matches';
  initialSearchQuery?: string;
  onConfirmTransferBasket: (params: {
    targetStoreId: StoreId;
    combinedItems: CartItem[];
    revalidation: LiveShopBasketRevalidation;
  }) => void;
  onProceedWithAvailableItems?: (params: {
    storeId: StoreId;
    availableItems: CartItem[];
    excludedItems: SingleShopItemStatus[];
    nearbySuggestionsByProductId: Record<
      string,
      { store: StoreInfo; distanceKm: number; lineTotal: number; isOpen: boolean } | null
    >;
  }) => void;
  onCancelOrder?: () => void;
}

export const SmartBasketFulfillmentModal: React.FC<
  SmartBasketFulfillmentModalProps
> = ({
  isOpen,
  onClose,
  lang,
  activeStore,
  cartStoreId,
  originalCart,
  tempMissingItems,
  onChangeTempMissingItems,
  onUpdateOriginalCartQty,
  registeredStores,
  allShopsInventory,
  shopOwnerships,
  storeDistances,
  storeDeliveryRadii,
  userLocation,
  initialStep = 'browse',
  initialSearchQuery = '',
  onConfirmTransferBasket,
  onProceedWithAvailableItems,
  onCancelOrder,
}) => {
  const [activeStep, setActiveStep] = useState<ModalStep>(initialStep);
  const [searchQuery, setSearchQuery] = useState(initialSearchQuery);
  const [selectedCategory, setSelectedCategory] = useState<string>('All');
  const [selectedBrand, setSelectedBrand] = useState<string>('All');
  const [onlyUnavailableHere, setOnlyUnavailableHere] = useState(false);
  const [catalogLimit, setCatalogLimit] = useState(36);
  const [showReviewAllList, setShowReviewAllList] = useState(false);
  const [liveNow, setLiveNow] = useState<Date>(() => new Date());

  // Live revalidation & target shop confirmation state
  const [validatingStoreId, setValidatingStoreId] = useState<StoreId | null>(
    null
  );
  const [pendingConfirmation, setPendingConfirmation] = useState<{
    candidate: SingleShopFulfillmentCandidate;
    revalidation: LiveShopBasketRevalidation;
    isOpenLive: boolean;
    hoursLabel: string;
  } | null>(null);
  const [switchError, setSwitchError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLiveNow(new Date());
    const timer = setInterval(() => setLiveNow(new Date()), 20000);
    return () => clearInterval(timer);
  }, [isOpen]);

  // Reset modal navigation state ONLY when modal opens (never collapse browse catalog while user adds items!)
  useEffect(() => {
    if (!isOpen) return;
    setActiveStep(initialStep);
    setSearchQuery(initialSearchQuery || '');
    setSelectedCategory('All');
    setSelectedBrand('All');
    setOnlyUnavailableHere(false);
    setCatalogLimit(36);
    setShowReviewAllList(false);
    setValidatingStoreId(null);
    setPendingConfirmation(null);
    setSwitchError(null);
  }, [isOpen, initialStep, initialSearchQuery]);

  const crossShopCatalog = useMemo(
    () =>
      buildAllShopsCatalog({
        registeredStores,
        allShopsInventory,
        shopOwnerships,
        storeDistances,
        activeStoreId: activeStore.id,
        lang,
        now: liveNow,
      }),
    [
      registeredStores,
      allShopsInventory,
      shopOwnerships,
      storeDistances,
      activeStore.id,
      lang,
      liveNow,
    ]
  );

  const evaluation = useMemo(
    () =>
      evaluateSmartBasketFulfillment({
        originalCart,
        missingItems: tempMissingItems,
        registeredStores,
        allShopsInventory,
        shopOwnerships,
        storeDistances,
        storeDeliveryRadii,
        userLocation,
        currentCartStoreId: cartStoreId,
        crossShopProductMap: crossShopCatalog.productMap,
        lang,
        now: liveNow,
      }),
    [
      originalCart,
      tempMissingItems,
      registeredStores,
      allShopsInventory,
      shopOwnerships,
      storeDistances,
      storeDeliveryRadii,
      userLocation,
      cartStoreId,
      crossShopCatalog.productMap,
      lang,
      liveNow,
    ]
  );

  const filteredCatalogItems = useMemo(() => {
    let list = crossShopCatalog.items;

    if (onlyUnavailableHere) {
      list = list.filter((i) => !i.inStockAtActiveShop);
    }

    if (selectedCategory !== 'All') {
      list = list.filter(
        (i) =>
          (i.product.category || '').toLowerCase() ===
          selectedCategory.toLowerCase()
      );
    }

    if (selectedBrand !== 'All') {
      list = list.filter(
        (i) =>
          (i.product.brandName || '').toLowerCase() ===
          selectedBrand.toLowerCase()
      );
    }

    const q = searchQuery.trim();
    if (!q) {
      return list;
    }

    const qLower = q.toLowerCase();
    const matchedByIdentity = searchProductsByIdentity(
      list.map((i) => i.product),
      q
    );
    const rank = new Map<string, number>();
    matchedByIdentity.forEach((p, idx) => rank.set(p.id, idx));

    const extraMatched = list.filter((i) => {
      if (rank.has(i.product.id)) return true;
      return (
        (i.product.brandName || '').toLowerCase().includes(qLower) ||
        (i.product.category || '').toLowerCase().includes(qLower) ||
        (i.product.subcategory || '').toLowerCase().includes(qLower) ||
        i.product.nameKn.toLowerCase().includes(qLower)
      );
    });

    return extraMatched.sort((a, b) => {
      const ra = rank.get(a.product.id) ?? 9999;
      const rb = rank.get(b.product.id) ?? 9999;
      if (ra !== rb) return ra - rb;
      return a.product.nameEn.localeCompare(b.product.nameEn);
    });
  }, [
    crossShopCatalog.items,
    onlyUnavailableHere,
    selectedCategory,
    selectedBrand,
    searchQuery,
  ]);

  const visibleCatalogItems = useMemo(
    () => filteredCatalogItems.slice(0, catalogLimit),
    [filteredCatalogItems, catalogLimit]
  );

  const selectedShopCandidate = useMemo(() => {
    const targetId =
      originalCart.some((i) => i.quantity > 0) ? cartStoreId : activeStore.id;
    return (
      evaluation.allRankedShops.find((c) => c.store.id === targetId) ??
      evaluation.allRankedShops[0] ??
      null
    );
  }, [evaluation.allRankedShops, originalCart, cartStoreId, activeStore.id]);

  const alternativeShopCandidates = useMemo(() => {
    if (!selectedShopCandidate) return evaluation.allRankedShops;
    return evaluation.allRankedShops.filter(
      (c) => c.store.id !== selectedShopCandidate.store.id
    );
  }, [evaluation.allRankedShops, selectedShopCandidate]);

  const getOriginalQty = (productId: string) =>
    originalCart.find((i) => i.productId === productId)?.quantity ?? 0;

  const getTempQty = (productId: string) =>
    tempMissingItems.find((i) => i.productId === productId)?.quantity ?? 0;

  const handleAddMissingProduct = (product: Product, minQty: number) => {
    setSwitchError(null);
    setPendingConfirmation(null);
    onChangeTempMissingItems((prev) => {
      if (prev.some((i) => i.productId === product.id)) return prev;
      return [...prev, { productId: product.id, quantity: minQty }];
    });
  };

  const handleStepRequiredQty = (
    productId: string,
    deltaBaseQty: number,
    minOrderQty: number
  ) => {
    setSwitchError(null);
    setPendingConfirmation(null);
    const origQty = getOriginalQty(productId);
    const tempQty = getTempQty(productId);

    if (tempQty > 0) {
      onChangeTempMissingItems((prev) =>
        prev
          .map((item) => {
            if (item.productId !== productId) return item;
            const nextQty = item.quantity + deltaBaseQty;
            if (deltaBaseQty < 0 && nextQty < minOrderQty && origQty === 0) {
              return { ...item, quantity: 0 };
            }
            return { ...item, quantity: Math.max(0, nextQty) };
          })
          .filter((item) => item.quantity > 0)
      );
      return;
    }

    if (origQty > 0) {
      onUpdateOriginalCartQty(productId, deltaBaseQty);
    }
  };

  const handleRemoveRequiredItem = (productId: string) => {
    setSwitchError(null);
    setPendingConfirmation(null);
    onChangeTempMissingItems((prev) =>
      prev.filter((i) => i.productId !== productId)
    );
    const origQty = getOriginalQty(productId);
    if (origQty > 0) {
      onUpdateOriginalCartQty(productId, -origQty);
    }
  };

  const nearbySuggestionByProductId = useMemo(() => {
    const map: Record<
      string,
      { store: StoreInfo; distanceKm: number; lineTotal: number; isOpen: boolean } | null
    > = {};
    if (!selectedShopCandidate) return map;

    for (const statusItem of selectedShopCandidate.itemStatuses) {
      if (statusItem.isSufficient) {
        map[statusItem.productId] = null;
        continue;
      }
      const matches: Array<{
        store: StoreInfo;
        distanceKm: number;
        lineTotal: number;
        isOpen: boolean;
      }> = [];
      for (const alt of alternativeShopCandidates) {
        const altItem = alt.itemStatuses.find(
          (s) => s.productId === statusItem.productId && s.isSufficient
        );
        if (altItem) {
          matches.push({
            store: alt.store,
            distanceKm: alt.distanceKm,
            lineTotal: altItem.lineTotal,
            isOpen: alt.liveStatus.isOpen,
          });
        }
      }
      matches.sort((a, b) => {
        if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
        if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
        return a.lineTotal - b.lineTotal;
      });
      map[statusItem.productId] = matches[0] ?? null;
    }
    return map;
  }, [selectedShopCandidate, alternativeShopCandidates]);

  const handleProceedWithAvailableAtSelected = () => {
    if (!selectedShopCandidate) return;
    const availableStatuses = selectedShopCandidate.itemStatuses.filter(
      (s) => s.isSufficient
    );
    const unavailableStatuses = selectedShopCandidate.itemStatuses.filter(
      (s) => !s.isSufficient
    );
    if (availableStatuses.length === 0) return;

    const availableItems: CartItem[] = availableStatuses.map((s) => ({
      productId: s.productId,
      quantity: s.requestedQty,
    }));

    if (onProceedWithAvailableItems) {
      onProceedWithAvailableItems({
        storeId: selectedShopCandidate.store.id,
        availableItems,
        excludedItems: unavailableStatuses,
        nearbySuggestionsByProductId: nearbySuggestionByProductId,
      });
      return;
    }

    const unavailableIds = new Set(unavailableStatuses.map((s) => s.productId));
    onChangeTempMissingItems((prev) =>
      prev.filter((i) => !unavailableIds.has(i.productId))
    );
    for (const item of originalCart) {
      if (unavailableIds.has(item.productId)) {
        onUpdateOriginalCartQty(item.productId, -item.quantity);
      }
    }
  };

  // Step 1 -> Revalidate live Firestore prices, stock & shop hours BEFORE transferring basket
  const handlePrepareConfirmationForShop = async (
    candidate: SingleShopFulfillmentCandidate
  ) => {
    if (evaluation.combinedBasket.length === 0) return;
    setValidatingStoreId(candidate.store.id);
    setSwitchError(null);

    try {
      const revalidation = await revalidateShopBasketLive(
        candidate.store.id,
        evaluation.combinedBasket,
        crossShopCatalog.productMap
      );
      const liveCheck = evaluateLiveShopStatus(
        candidate.store,
        revalidation.shopOwnership ?? candidate.ownership,
        new Date()
      );

      setPendingConfirmation({
        candidate,
        revalidation,
        isOpenLive: liveCheck.isOpen,
        hoursLabel:
          lang === 'kn' ? liveCheck.formattedDetailedKn : liveCheck.formattedDetailedEn,
      });
      setActiveStep('confirm');

      if (!liveCheck.isOpen) {
        setSwitchError(
          lang === 'kn'
            ? `${candidate.store.nameKn} ಪ್ರಸ್ತುತ ಮುಚ್ಚಿದೆ (${liveCheck.formattedHoursKn}). ದಯವಿಟ್ಟು ತೆರೆದ ಅಂಗಡಿಯನ್ನು ಆಯ್ಕೆಮಾಡಿ.`
            : `${candidate.store.nameEn} is currently CLOSED (${liveCheck.formattedHoursEn}). Please select an OPEN shop.`
        );
      } else if (!revalidation.allAvailable) {
        const shortList = revalidation.shortageLines
          .map(
            (s) =>
              `${s.nameEn} (need ${s.quantityLabel}, available ${s.availableLabel})`
          )
          .join(', ');
        setSwitchError(
          lang === 'kn'
            ? `${candidate.store.nameKn} ನಲ್ಲಿ ಲೈವ್ ಸ್ಟಾಕ್ ಬದಲಾಗಿದೆ: ${shortList}`
            : `Live stock changed at ${candidate.store.nameEn}: ${shortList}`
        );
      }
    } catch (err) {
      setSwitchError(
        err instanceof Error
          ? err.message
          : 'Could not verify live stock with this shop. Please try again.'
      );
    } finally {
      setValidatingStoreId(null);
    }
  };

  // Step 2 -> Final atomic transfer using live-revalidated basket (re-checks live stock if needed)
  const handleFinalizeBasketTransfer = async () => {
    if (!pendingConfirmation) return;
    const { candidate } = pendingConfirmation;
    if (evaluation.combinedBasket.length === 0) return;

    setValidatingStoreId(candidate.store.id);
    setSwitchError(null);
    try {
      const freshReval = await revalidateShopBasketLive(
        candidate.store.id,
        evaluation.combinedBasket,
        crossShopCatalog.productMap
      );
      const freshStatus = evaluateLiveShopStatus(
        candidate.store,
        freshReval.shopOwnership ?? candidate.ownership,
        new Date()
      );
      if (!freshStatus.isOpen) {
        setPendingConfirmation({
          candidate,
          revalidation: freshReval,
          isOpenLive: false,
          hoursLabel:
            lang === 'kn'
              ? freshStatus.formattedDetailedKn
              : freshStatus.formattedDetailedEn,
        });
        setSwitchError(
          lang === 'kn'
            ? `${candidate.store.nameKn} ಈಗ ಮುಚ್ಚಿದೆ. ದಯವಿಟ್ಟು ಬೇರೆ ತೆರೆದ ಅಂಗಡಿ ಆಯ್ಕೆಮಾಡಿ.`
            : `${candidate.store.nameEn} just closed (${freshStatus.formattedHoursEn}). Select another OPEN shop.`
        );
        return;
      }
      if (!freshReval.allAvailable) {
        setPendingConfirmation({
          candidate,
          revalidation: freshReval,
          isOpenLive: freshStatus.isOpen,
          hoursLabel:
            lang === 'kn'
              ? freshStatus.formattedDetailedKn
              : freshStatus.formattedDetailedEn,
        });
        const shortList = freshReval.shortageLines
          .map(
            (s) =>
              `${s.nameEn} (need ${s.quantityLabel}, available ${s.availableLabel})`
          )
          .join(', ');
        setSwitchError(
          lang === 'kn'
            ? `ಲೈವ್ ಸ್ಟಾಕ್ ಬದಲಾಗಿದೆ: ${shortList}`
            : `Live stock changed before confirmation: ${shortList}`
        );
        return;
      }

      onConfirmTransferBasket({
        targetStoreId: candidate.store.id,
        combinedItems: evaluation.combinedBasket,
        revalidation: freshReval,
      });
    } catch (err) {
      setSwitchError(
        err instanceof Error
          ? err.message
          : 'Could not confirm live stock with this shop.'
      );
    } finally {
      setValidatingStoreId(null);
    }
  };

  if (!isOpen) return null;

  const getFulfilmentStatusBadge = (
    candidate: SingleShopFulfillmentCandidate
  ) => {
    if (!candidate.liveStatus.isOpen) {
      return {
        label: lang === 'kn' ? 'ಅಂಗಡಿ ಮುಚ್ಚಿದೆ' : 'Shop Closed',
        className: 'bg-[#FDF0EB] text-[#A23B1D] border-[#F2D4C8]',
        icon: Clock,
      };
    }
    if (candidate.isComplete) {
      return {
        label:
          lang === 'kn'
            ? 'ಎಲ್ಲಾ ವಸ್ತುಗಳು ಸಿದ್ಧ'
            : 'All Items Available',
        className: 'bg-[#EAF5EE] text-[#1D5A3C] border-[#BBDAC6]',
        icon: CheckCircle2,
      };
    }
    const missingCount =
      candidate.totalItemCount - candidate.availableItemCount;
    return {
      label:
        lang === 'kn'
          ? `${candidate.availableItemCount}/${candidate.totalItemCount} ಲಭ್ಯ`
          : `${candidate.availableItemCount}/${candidate.totalItemCount} Available (${missingCount} Short)`,
      className: 'bg-[#FEF5E2] text-[#8E5B0C] border-[#EED9B7]',
      icon: AlertTriangle,
    };
  };

  const originalItemCount = originalCart.filter((i) => i.quantity > 0).length;
  const missingAddedCount = tempMissingItems.filter(
    (i) => i.quantity > 0
  ).length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F241F]/45 p-2.5 sm:p-5 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Smart Single-Store Basket Fulfillment"
      onClick={onClose}
    >
      <div
        className="flex max-h-[93vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#ECE7DC] bg-[#FCFBF7] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#ECE7DC] bg-[#F8F5EE] px-4 py-3.5 sm:px-6">
          <div className="flex items-start gap-3 min-w-0">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#236B48]/20 bg-[#EAF5EE] text-[#236B48]">
              <Sparkles className="h-4.5 w-4.5" />
            </span>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-[#1F241F] sm:text-lg">
                {lang === 'kn'
                  ? 'ಒಂದೇ ಅಂಗಡಿ ಸ್ಮಾರ್ಟ್ ಬುಟ್ಟಿ ಪೂರೈಕೆ'
                  : 'Smart Single-Store Basket Fulfillment'}
              </h2>
              <p className="mt-0.5 text-xs text-[#5F645E]">
                {lang === 'kn'
                  ? 'ಎಲ್ಲಾ ಅಂಗಡಿಗಳ ವಸ್ತುಗಳನ್ನು ಹುಡುಕಿ, ಕಾಣೆಯಾದ ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಿ ಮತ್ತು ಒಂದೇ ತೆರೆದ ಅಂಗಡಿಯಲ್ಲಿ ಸಂಪೂರ್ಣ ಆರ್ಡರ್ ಮಾಡಿ (ವಿಭಜನೆ ಇಲ್ಲ).'
                  : 'Browse all registered shops, add unavailable items to your required basket, and transfer your complete order to ONE OPEN shop (never split).'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Smart Basket Fulfillment"
            className="rounded-xl border border-[#E5DFD3] bg-white p-2 text-[#4E534D] hover:bg-[#F3EFE6] cursor-pointer shrink-0"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Clean 3-Step Workflow Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE7DC] bg-white px-4 py-2.5 sm:px-6">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveStep('browse')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                activeStep === 'browse'
                  ? 'bg-[#236B48] text-white'
                  : 'border border-[#E5DFD3] bg-[#FCFBF7] text-[#4E534D] hover:bg-[#F4FAF6]'
              }`}
            >
              <span>1.</span>
              <span>
                {lang === 'kn'
                  ? 'ಎಲ್ಲಾ ಅಂಗಡಿಗಳ ಪಟ್ಟಿ'
                  : `All Shops Catalog (${crossShopCatalog.items.length})`}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setActiveStep('matches')}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                activeStep === 'matches'
                  ? 'bg-[#236B48] text-white'
                  : 'border border-[#E5DFD3] bg-[#FCFBF7] text-[#4E534D] hover:bg-[#F4FAF6]'
              }`}
            >
              <span>2.</span>
              <span>
                {lang === 'kn'
                  ? 'ಒಂದೇ ಅಂಗಡಿ ಹೊಂದಾಣಿಕೆ'
                  : `Match One Open Shop (${evaluation.completeOpenShops.length} ready)`}
              </span>
            </button>

            {pendingConfirmation && (
              <button
                type="button"
                onClick={() => setActiveStep('confirm')}
                className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  activeStep === 'confirm'
                    ? 'bg-[#236B48] text-white'
                    : 'border border-[#CEE6D7] bg-[#EAF5EE] text-[#1E5C3E]'
                }`}
              >
                <span>3.</span>
                <span>
                  {lang === 'kn' ? 'ಬುಟ್ಟಿ ದೃಢೀಕರಿಸಿ' : 'Confirm Basket Transfer'}
                </span>
              </button>
            )}
          </div>

          <div className="text-[11px] font-medium text-[#5F645E] tabular-nums">
            {originalItemCount > 0 && (
              <span>
                Cart: <strong className="text-[#1F241F]">{originalItemCount}</strong>
              </span>
            )}
            {originalItemCount > 0 && missingAddedCount > 0 && ' · '}
            {missingAddedCount > 0 && (
              <span>
                Added Missing:{' '}
                <strong className="text-[#236B48]">{missingAddedCount}</strong>
              </span>
            )}
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 space-y-4 soft-scroll">
          {/* Combined Required Basket Strip (shown on browse & matches; preserved safely) */}
          {activeStep !== 'confirm' && (
            <section className="rounded-2xl border border-[#ECE7DC] bg-white p-3.5 sm:p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ShoppingBasket className="h-4 w-4 text-[#236B48]" />
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-[#3C413B]">
                    {lang === 'kn'
                      ? `ಸಂಪೂರ್ಣ ಅಗತ್ಯ ಬುಟ್ಟಿ (${evaluation.combinedBasket.length})`
                      : `Complete Required Basket (${evaluation.combinedBasket.length} items)`}
                  </h3>
                </div>

                {evaluation.combinedBasket.length > 0 &&
                  activeStep === 'browse' && (
                    <button
                      type="button"
                      onClick={() => setActiveStep('matches')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                    >
                      <span>
                        {lang === 'kn'
                          ? 'ಒಂದೇ ಅಂಗಡಿ ಹುಡುಕಿ'
                          : 'Find Matching Open Shop'}
                      </span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  )}
              </div>

              {evaluation.combinedBasket.length === 0 ? (
                <p className="mt-2 text-xs text-[#666B64]">
                  {lang === 'kn'
                    ? 'ಕೆಳಗಿನ ಎಲ್ಲಾ ಅಂಗಡಿಗಳ ಪಟ್ಟಿಯಿಂದ ಬೇಕಾದ ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಿ — ಎಲ್ಲಾ ವಸ್ತುಗಳಿರುವ ಒಂದೇ ತೆರೆದ ಅಂಗಡಿಯನ್ನು ಹುಡುಕೋಣ.'
                    : 'Select missing products from the All Registered Shops Catalog below. We will find ONE OPEN shop that stocks every item in sufficient quantity.'}
                </p>
              ) : (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {evaluation.combinedBasket.map((entry) => {
                    const statusItem = selectedShopCandidate?.itemStatuses.find(
                      (s) => s.productId === entry.productId
                    );
                    const product = crossShopCatalog.productMap[entry.productId];
                    if (!product) return null;
                    const unitCfg =
                      statusItem?.unitConfig ??
                      crossShopCatalog.items.find(
                        (i) => i.product.id === entry.productId
                      )?.defaultUnitConfig;
                    if (!unitCfg) return null;
                    const isFromMissing = getTempQty(entry.productId) > 0;

                    return (
                      <div
                        key={entry.productId}
                        className={`inline-flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
                          isFromMissing
                            ? 'border-[#C5DEC9] bg-[#F4FAF6]'
                            : 'border-[#ECE7DC] bg-[#FCFBF7]'
                        }`}
                      >
                        <span className="font-semibold text-[#1F241F]">
                          {lang === 'kn' ? product.nameKn : product.nameEn}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                            isFromMissing
                              ? 'bg-[#EAF5EE] text-[#1E5C3E]'
                              : 'bg-[#F3EFE6] text-[#5F645E]'
                          }`}
                        >
                          {isFromMissing ? 'Missing Item' : 'In Cart'}
                        </span>
                        <div className="inline-flex items-center rounded-lg border border-[#E5DFD3] bg-white">
                          <button
                            type="button"
                            onClick={() =>
                              handleStepRequiredQty(
                                entry.productId,
                                -unitCfg.stepBaseQty,
                                unitCfg.minOrderBaseQty
                              )
                            }
                            aria-label={`Decrease quantity for ${product.nameEn}`}
                            className="px-1.5 py-0.5 text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <span className="px-1.5 text-[11px] font-semibold tabular-nums text-[#236B48]">
                            {formatBaseQty(entry.quantity, unitCfg, lang)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              handleStepRequiredQty(
                                entry.productId,
                                unitCfg.stepBaseQty,
                                unitCfg.minOrderBaseQty
                              )
                            }
                            aria-label={`Increase quantity for ${product.nameEn}`}
                            className="px-1.5 py-0.5 text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleRemoveRequiredItem(entry.productId)}
                          aria-label={`Remove ${product.nameEn}`}
                          className="text-[#8C9189] hover:text-[#B84A27] cursor-pointer"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {switchError && (
            <div className="flex items-start gap-2 rounded-xl border border-[#F2D4C8] bg-[#FDF0EB] px-3.5 py-2.5 text-xs text-[#8E3519]">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B84A27]" />
              <span>{switchError}</span>
            </div>
          )}

          {/* ── STEP 1: COMPLETE PRODUCT CATALOG ACROSS ALL REGISTERED SHOPS ── */}
          {activeStep === 'browse' && (
            <section className="rounded-2xl border border-[#ECE7DC] bg-white p-4 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-[#1F241F]">
                    {lang === 'kn'
                      ? 'ಎಲ್ಲಾ ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳ ಸಂಪೂರ್ಣ ಉತ್ಪನ್ನ ಪಟ್ಟಿ'
                      : 'Complete Product Catalog Across All Registered Shops'}
                  </h3>
                  <p className="text-[11px] text-[#5F645E]">
                    {lang === 'kn'
                      ? 'ಹೆಸರು, ವಿಭಾಗ ಅಥವಾ ಬ್ರ್ಯಾಂಡ್ ಮೂಲಕ ಹುಡುಕಿ — ಪ್ರತಿ ಉತ್ಪನ್ನವನ್ನು ಯಾವ ಅಂಗಡಿಗಳು ಮಾರಾಟ ಮಾಡುತ್ತವೆ ಮತ್ತು ಬೆಲೆಯನ್ನು ನೋಡಿ.'
                      : 'Search & filter by product name, category, or brand. View images, prices, stock availability, and which shops sell each item.'}
                  </p>
                </div>

                <label className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5DFD3] bg-[#FCFBF7] px-2.5 py-1.5 text-[11px] font-medium text-[#3C413B] cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={onlyUnavailableHere}
                    onChange={(e) => {
                      setOnlyUnavailableHere(e.target.checked);
                      setCatalogLimit(36);
                    }}
                    className="h-3.5 w-3.5 accent-[#236B48]"
                  />
                  <span>
                    {lang === 'kn'
                      ? `${activeStore.nameKn} ನಲ್ಲಿ ಸ್ಟಾಕ್ ಇಲ್ಲದ ವಸ್ತುಗಳು ಮಾತ್ರ`
                      : `Only out-of-stock at ${activeStore.nameEn}`}
                  </span>
                </label>
              </div>

              {/* Search by Name + Category Filter + Brand Filter */}
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-12">
                <div className="relative sm:col-span-6">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8C9189]" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setCatalogLimit(36);
                    }}
                    placeholder={
                      lang === 'kn'
                        ? 'ಉತ್ಪನ್ನದ ಹೆಸರು, ಬ್ರ್ಯಾಂಡ್ ಅಥವಾ ವಿಭಾಗ ಹುಡುಕಿ...'
                        : 'Search by product name, brand, or category (e.g. Toor Dal, Amul, Dairy)...'
                    }
                    className="w-full rounded-xl border border-[#DCE6DF] bg-[#FCFBF7] py-2 pl-8 pr-8 text-xs text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      aria-label="Clear product search"
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[#7A7E77] hover:bg-[#EFEAE0]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="relative sm:col-span-3">
                  <Filter className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6C716A]" />
                  <select
                    value={selectedCategory}
                    onChange={(e) => {
                      setSelectedCategory(e.target.value);
                      setCatalogLimit(36);
                    }}
                    aria-label="Filter catalog by category"
                    className="w-full rounded-xl border border-[#DCE6DF] bg-[#FCFBF7] py-2 pl-8 pr-2.5 text-xs font-medium text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                  >
                    <option value="All">
                      {lang === 'kn' ? 'ಎಲ್ಲಾ ವಿಭಾಗಗಳು' : 'All Categories'}
                    </option>
                    {crossShopCatalog.categories.map((cat) => (
                      <option key={cat} value={cat}>
                        {cat}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="relative sm:col-span-3">
                  <Award className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6C716A]" />
                  <select
                    value={selectedBrand}
                    onChange={(e) => {
                      setSelectedBrand(e.target.value);
                      setCatalogLimit(36);
                    }}
                    aria-label="Filter catalog by brand"
                    className="w-full rounded-xl border border-[#DCE6DF] bg-[#FCFBF7] py-2 pl-8 pr-2.5 text-xs font-medium text-[#1F241F] focus:border-[#236B48] focus:bg-white focus:outline-none"
                  >
                    <option value="All">
                      {lang === 'kn' ? 'ಎಲ್ಲಾ ಬ್ರ್ಯಾಂಡ್‌ಗಳು' : 'All Brands'}
                    </option>
                    {crossShopCatalog.brands.map((brand) => (
                      <option key={brand} value={brand}>
                        {brand}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#5F645E]">
                <span>
                  Showing{' '}
                  <strong className="text-[#1F241F]">
                    {visibleCatalogItems.length}
                  </strong>{' '}
                  of{' '}
                  <strong className="text-[#1F241F]">
                    {filteredCatalogItems.length}
                  </strong>{' '}
                  matching products across {registeredStores.length} registered shops
                </span>
                {(searchQuery ||
                  selectedCategory !== 'All' ||
                  selectedBrand !== 'All' ||
                  onlyUnavailableHere) && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setSelectedCategory('All');
                      setSelectedBrand('All');
                      setOnlyUnavailableHere(false);
                    }}
                    className="font-semibold text-[#236B48] hover:underline cursor-pointer"
                  >
                    Reset Catalog Filters
                  </button>
                )}
              </div>

              {filteredCatalogItems.length === 0 ? (
                <div className="rounded-xl border border-[#ECE7DC] bg-[#FCFBF7] p-6 text-center text-xs text-[#5F645E]">
                  No products match your search or category/brand filters. Try
                  clearing filters.
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                  {visibleCatalogItems.map((entry) => {
                    const requiredQty =
                      getOriginalQty(entry.product.id) +
                      getTempQty(entry.product.id);
                    const isAdded = requiredQty > 0;
                    const priceText =
                      entry.lowestPrice !== null
                        ? entry.highestPrice &&
                          entry.highestPrice > entry.lowestPrice
                          ? `₹${entry.lowestPrice} – ₹${entry.highestPrice}`
                          : formatPricePerUnit(
                              entry.lowestPrice,
                              entry.defaultUnitConfig,
                              lang
                            )
                        : 'Price unavailable';

                    return (
                      <div
                        key={entry.product.id}
                        className={`flex flex-col justify-between gap-2.5 rounded-xl border p-3 transition-colors ${
                          isAdded
                            ? 'border-[#9AD0AE] bg-[#F4FAF6]'
                            : 'border-[#ECE7DC] bg-[#FCFBF7]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-start gap-2.5 min-w-0">
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl border border-[#E6DFD1] bg-white p-1">
                              <ProductImage
                                src={entry.product.image}
                                alt={entry.product.nameEn}
                                fallbackIconClassName="h-5 w-5 text-[#9EA29A]"
                              />
                            </div>
                            <div className="min-w-0">
                              <p className="text-xs font-bold text-[#1F241F] leading-snug">
                                {lang === 'kn'
                                  ? entry.product.nameKn
                                  : entry.product.nameEn}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[#5F645E]">
                                {entry.product.brandName && (
                                  <span className="inline-flex items-center gap-0.5 rounded bg-white border border-[#E5DFD3] px-1.5 py-0.5 font-medium text-[#3C413B]">
                                    {entry.product.brandName}
                                  </span>
                                )}
                                <span className="inline-flex items-center gap-0.5 text-[#666B64]">
                                  <Tag className="h-2.5 w-2.5" />
                                  {entry.product.category}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="font-bold text-[#1F241F] tabular-nums">
                                  {priceText}
                                </span>
                                {entry.inStockAtActiveShop ? (
                                  <span className="rounded bg-[#EAF5EE] px-1.5 py-0.5 text-[10px] font-semibold text-[#1E5C3E]">
                                    In stock at {activeStore.nameEn}
                                  </span>
                                ) : (
                                  <span className="rounded bg-[#FDF0EB] px-1.5 py-0.5 text-[10px] font-semibold text-[#A23B1D]">
                                    Out of stock at {activeStore.nameEn}
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>

                          {isAdded ? (
                            <div className="inline-flex shrink-0 items-center rounded-lg border border-[#BBDAC6] bg-white">
                              <button
                                type="button"
                                onClick={() =>
                                  handleStepRequiredQty(
                                    entry.product.id,
                                    -entry.defaultUnitConfig.stepBaseQty,
                                    entry.defaultUnitConfig.minOrderBaseQty
                                  )
                                }
                                aria-label={`Decrease ${entry.product.nameEn}`}
                                className="px-1.5 py-1 text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                              >
                                <Minus className="h-3 w-3" />
                              </button>
                              <span className="px-1.5 text-[11px] font-bold text-[#1E5C3E] tabular-nums">
                                {formatBaseQty(
                                  requiredQty,
                                  entry.defaultUnitConfig,
                                  lang
                                )}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleStepRequiredQty(
                                    entry.product.id,
                                    entry.defaultUnitConfig.stepBaseQty,
                                    entry.defaultUnitConfig.minOrderBaseQty
                                  )
                                }
                                aria-label={`Increase ${entry.product.nameEn}`}
                                className="px-1.5 py-1 text-[#555A54] hover:text-[#1F241F] cursor-pointer"
                              >
                                <Plus className="h-3 w-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                handleAddMissingProduct(
                                  entry.product,
                                  entry.defaultUnitConfig.minOrderBaseQty
                                )
                              }
                              className="shrink-0 rounded-lg bg-[#236B48] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                            >
                              + Add
                            </button>
                          )}
                        </div>

                        {/* Shops Selling This Product */}
                        <div className="border-t border-[#EAE3D5] pt-2 text-[10.5px]">
                          {entry.availableAtShops.length === 0 ? (
                            <span className="font-semibold text-[#A23B1D]">
                              Out of Stock across all registered shops
                            </span>
                          ) : (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[#4E534D]">
                                Sold by ({entry.availableAtShops.length}):
                              </span>
                              {entry.availableAtShops.slice(0, 4).map((offer) => (
                                <span
                                  key={offer.store.id}
                                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 tabular-nums ${
                                    offer.isOpen
                                      ? 'border-[#C9E3D3] bg-white text-[#1E5C3E]'
                                      : 'border-[#E6DFD1] bg-[#F8F5EE] text-[#6E736C]'
                                  }`}
                                >
                                  <span className="font-semibold">
                                    {lang === 'kn'
                                      ? offer.store.nameKn
                                      : offer.store.nameEn}
                                  </span>
                                  <span>
                                    ({offer.isOpen ? 'Open' : 'Closed'} ·{' '}
                                    {offer.distanceKm} km · ₹{offer.price})
                                  </span>
                                </span>
                              ))}
                              {entry.availableAtShops.length > 4 && (
                                <span className="text-[#5F645E]">
                                  +{entry.availableAtShops.length - 4} more
                                </span>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {filteredCatalogItems.length > visibleCatalogItems.length && (
                <div className="pt-1 text-center">
                  <button
                    type="button"
                    onClick={() => setCatalogLimit((prev) => prev + 48)}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#DCE6DF] bg-[#F4FAF6] px-4 py-2 text-xs font-semibold text-[#236B48] hover:bg-[#EAF5EE] cursor-pointer"
                  >
                    <span>
                      Load More Products (
                      {filteredCatalogItems.length -
                        visibleCatalogItems.length}{' '}
                      remaining)
                    </span>
                  </button>
                </div>
              )}
            </section>
          )}

          {/* ── STEP 2: SINGLE-STORE MATCHES & COMPARISON ── */}
          {activeStep === 'matches' && (
            <>
              {evaluation.combinedBasket.length === 0 ? (
                <div className="rounded-2xl border border-[#ECE7DC] bg-white p-6 text-center space-y-3">
                  <ShoppingBasket className="mx-auto h-7 w-7 text-[#9EA29A]" />
                  <p className="text-sm font-semibold text-[#1F241F]">
                    Your required basket is empty
                  </p>
                  <p className="text-xs text-[#5F645E]">
                    Browse the All Registered Shops Catalog to select items you
                    need.
                  </p>
                  <button
                    type="button"
                    onClick={() => setActiveStep('browse')}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                  >
                    <Search className="h-3.5 w-3.5" />
                    <span>Browse All Shops Catalog</span>
                  </button>
                </div>
              ) : (
                <>
                  {/* Highlighted Best Complete OPEN Shop OR No-Complete-Shop Guidance */}
                  {evaluation.bestOpenCompleteShop ? (
                    <section className="rounded-2xl border-2 border-[#236B48] bg-[#F4FAF6] p-4 shadow-xs">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-start gap-3 min-w-0">
                          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#236B48] text-white">
                            <CheckCircle2 className="h-5 w-5" />
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="rounded bg-[#236B48] px-2 py-0.5 text-[10px] font-bold uppercase text-white">
                                Best Complete Open Shop
                              </span>
                              <h3 className="text-sm font-bold text-[#1F241F]">
                                {lang === 'kn'
                                  ? evaluation.bestOpenCompleteShop.store.nameKn
                                  : evaluation.bestOpenCompleteShop.store.nameEn}
                              </h3>
                              <span className="rounded bg-white border border-[#BBDAC6] px-1.5 py-0.5 text-[10px] font-bold text-[#1E5C3E]">
                                OPEN
                              </span>
                            </div>
                            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#3C5647] tabular-nums">
                              <span className="inline-flex items-center gap-1">
                                <MapPin className="h-3.5 w-3.5" />
                                {evaluation.bestOpenCompleteShop.distanceKm} km away
                              </span>
                              <span>•</span>
                              <span>
                                All {evaluation.bestOpenCompleteShop.totalItemCount}/
                                {evaluation.bestOpenCompleteShop.totalItemCount} items
                                available
                              </span>
                              <span>•</span>
                              <span>
                                {evaluation.bestOpenCompleteShop.isDeliveryAvailable ===
                                false
                                  ? 'Self Pickup Only'
                                  : 'Delivery & Pickup'}
                              </span>
                              <span>•</span>
                              <strong className="text-[#1F241F]">
                                Basket Total: ₹
                                {evaluation.bestOpenCompleteShop.totalBasketPrice}
                              </strong>
                            </p>
                          </div>
                        </div>

                        <button
                          type="button"
                          disabled={
                            validatingStoreId ===
                            evaluation.bestOpenCompleteShop.store.id
                          }
                          onClick={() =>
                            void handlePrepareConfirmationForShop(
                              evaluation.bestOpenCompleteShop!
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1B5539] disabled:opacity-60 cursor-pointer shrink-0"
                        >
                          {validatingStoreId ===
                          evaluation.bestOpenCompleteShop.store.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <PackageCheck className="h-3.5 w-3.5" />
                          )}
                          <span>
                            Review Live Stock &amp; Confirm Basket
                          </span>
                        </button>
                      </div>
                    </section>
                  ) : (
                    <section className="rounded-2xl border border-[#F2D4C8] bg-[#FFF8F5] p-4 space-y-2">
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[#B84A27]" />
                        <div>
                          <h3 className="text-sm font-semibold text-[#8E3519]">
                            No single OPEN shop currently stocks all{' '}
                            {evaluation.combinedBasket.length} items in full
                            quantities
                          </h3>
                          <p className="mt-0.5 text-xs text-[#704637]">
                            KiranaSetu never splits an order across multiple shops.
                            Review the closest shops with highest availability below, or
                            remove/adjust a missing item in your Required Basket above
                            to unlock complete single-shop checkout.
                          </p>
                        </div>
                      </div>
                    </section>
                  )}

                  {/* Selected Active Shop Status Overview */}
                  {selectedShopCandidate &&
                    (() => {
                      const badge = getFulfilmentStatusBadge(
                        selectedShopCandidate
                      );
                      const BadgeIcon = badge.icon;
                      const availableItems =
                        selectedShopCandidate.itemStatuses.filter(
                          (i) => i.isSufficient
                        );
                      const unavailableItems =
                        selectedShopCandidate.itemStatuses.filter(
                          (i) => !i.isSufficient
                        );
                      const unavailableEverywhereItems = unavailableItems.filter(
                        (i) => !nearbySuggestionByProductId[i.productId]
                      );
                      const availableSubtotal =
                        Math.round(
                          availableItems.reduce(
                            (sum, i) => sum + i.lineTotal,
                            0
                          ) * 100
                        ) / 100;
                      const availableDiscount =
                        availableSubtotal >=
                        selectedShopCandidate.store.discountThreshold
                          ? selectedShopCandidate.store.discountAmount
                          : 0;
                      const availableUpdatedTotal =
                        Math.round(
                          Math.max(0, availableSubtotal - availableDiscount) * 100
                        ) / 100;

                      return (
                        <section className="overflow-hidden rounded-2xl border border-[#DCE6DF] bg-white">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE7DC] bg-[#F8F5EE] px-4 py-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span
                                className="font-display flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-xs font-bold border border-[#DCEAE1]"
                                style={{
                                  color: selectedShopCandidate.store.accentHex,
                                }}
                              >
                                {selectedShopCandidate.store.monogram}
                              </span>
                              <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="rounded bg-[#3C413B] px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-white">
                                    {lang === 'kn'
                                      ? 'ಪ್ರಸ್ತುತ ಆಯ್ದ ಅಂಗಡಿ'
                                      : 'Current Shop'}
                                  </span>
                                  <h3 className="text-sm font-semibold text-[#1F241F]">
                                    {lang === 'kn'
                                      ? selectedShopCandidate.store.nameKn
                                      : selectedShopCandidate.store.nameEn}
                                  </h3>
                                  <span
                                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                      selectedShopCandidate.liveStatus.isOpen
                                        ? 'bg-[#EAF5EE] text-[#1D5A3C]'
                                        : 'bg-[#FDF0EB] text-[#A23B1D]'
                                    }`}
                                  >
                                    {selectedShopCandidate.liveStatus.isOpen
                                      ? 'OPEN'
                                      : 'CLOSED'}
                                  </span>
                                </div>
                                <p className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#5F645E]">
                                  <span className="inline-flex items-center gap-1">
                                    <MapPin className="h-3 w-3" />
                                    {selectedShopCandidate.distanceKm} km
                                  </span>
                                  <span>•</span>
                                  <span>
                                    {lang === 'kn'
                                      ? selectedShopCandidate.liveStatus
                                          .formattedDetailedKn
                                      : selectedShopCandidate.liveStatus
                                          .formattedDetailedEn}
                                  </span>
                                </p>
                              </div>
                            </div>

                            <span
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${badge.className}`}
                            >
                              <BadgeIcon className="h-3.5 w-3.5" />
                              <span>{badge.label}</span>
                            </span>
                          </div>

                          <div className="grid grid-cols-1 gap-4 p-4 md:grid-cols-2">
                            {/* Available Products */}
                            <div className="rounded-xl border border-[#D4E7DA] bg-[#F9FCFA] p-3">
                              <p className="flex items-center gap-1.5 text-xs font-semibold text-[#1E5C3E]">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? `ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳು (${availableItems.length})`
                                    : `Available Products (${availableItems.length})`}
                                </span>
                              </p>
                              {availableItems.length === 0 ? (
                                <p className="mt-2 text-xs text-[#666B64]">
                                  None of your requested items are currently in
                                  stock here.
                                </p>
                              ) : (
                                <ul className="mt-2 space-y-1.5">
                                  {availableItems.map((item) => (
                                    <li
                                      key={item.productId}
                                      className="flex items-center justify-between gap-2 text-xs text-[#1F241F]"
                                    >
                                      <span className="truncate">
                                        {lang === 'kn'
                                          ? item.nameKn
                                          : item.nameEn}{' '}
                                        <span className="text-[#666B64]">
                                          ({item.quantityLabel})
                                        </span>
                                      </span>
                                      <span className="font-semibold tabular-nums text-[#236B48]">
                                        ₹{item.lineTotal}
                                      </span>
                                    </li>
                                  ))}
                                </ul>
                              )}
                            </div>

                            {/* Unavailable Products */}
                            <div className="rounded-xl border border-[#F2D4C8] bg-[#FFF9F7] p-3">
                              <p className="flex items-center gap-1.5 text-xs font-semibold text-[#A23B1D]">
                                <XCircle className="h-3.5 w-3.5" />
                                <span>
                                  {lang === 'kn'
                                    ? `ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳು (${unavailableItems.length})`
                                    : `Unavailable / Short Here (${unavailableItems.length})`}
                                </span>
                              </p>
                              {unavailableItems.length === 0 ? (
                                <p className="mt-2 text-xs text-[#236B48] font-medium">
                                  All basket items are in stock at this shop!
                                </p>
                              ) : (
                                <ul className="mt-2 space-y-2">
                                  {unavailableItems.map((item) => {
                                    const nearbyBest =
                                      nearbySuggestionByProductId[
                                        item.productId
                                      ] ?? null;
                                    return (
                                      <li
                                        key={item.productId}
                                        className="text-xs text-[#8E3519]"
                                      >
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="truncate font-medium">
                                            {lang === 'kn'
                                              ? item.nameKn
                                              : item.nameEn}{' '}
                                            ({item.quantityLabel})
                                          </span>
                                          <div className="flex items-center gap-2 shrink-0">
                                            <span className="text-[10.5px] font-semibold text-[#B84A27]">
                                              {!item.inStock
                                                ? 'Out of Stock'
                                                : `Only ${item.availableLabel}`}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() =>
                                                handleRemoveRequiredItem(
                                                  item.productId
                                                )
                                              }
                                              className="rounded border border-[#F2D4C8] bg-white px-1.5 py-0.5 text-[10px] font-semibold text-[#A23B1D] hover:bg-[#FDF0EB] cursor-pointer"
                                            >
                                              Remove
                                            </button>
                                          </div>
                                        </div>
                                        <p className="mt-0.5 text-[11px]">
                                          {nearbyBest ? (
                                            <span className="font-medium text-[#8E5B0C]">
                                              Suggested nearby shop:{' '}
                                              {nearbyBest.store.nameEn} (
                                              {nearbyBest.distanceKm} km ·{' '}
                                              {nearbyBest.isOpen
                                                ? 'Open'
                                                : 'Closed'}{' '}
                                              · ₹{nearbyBest.lineTotal})
                                            </span>
                                          ) : (
                                            <span className="font-semibold text-[#A23B1D]">
                                              Out of Stock – Not Available Nearby
                                            </span>
                                          )}
                                        </p>
                                      </li>
                                    );
                                  })}
                                </ul>
                              )}
                            </div>
                          </div>

                          {/* Unavailable Notification Options (Proceed with Available / Review / Cancel) */}
                          {unavailableItems.length > 0 && (
                            <div className="mx-4 mb-3 rounded-xl border border-[#F2D4C8] bg-[#FDF6F3] p-3 text-xs space-y-2">
                              <p className="font-semibold text-[#8E3519]">
                                {unavailableEverywhereItems.length > 0
                                  ? `${unavailableEverywhereItems.length} product(s) could not be found anywhere nearby.`
                                  : `${unavailableItems.length} product(s) are unavailable at ${selectedShopCandidate.store.nameEn} — check single-shop matches below or proceed with available items only.`}
                              </p>
                              <div className="flex flex-wrap items-center gap-2">
                                {availableItems.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={handleProceedWithAvailableAtSelected}
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                                  >
                                    <PackageCheck className="h-3.5 w-3.5" />
                                    <span>
                                      Proceed with Available Items (₹
                                      {availableUpdatedTotal})
                                    </span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() =>
                                    setShowReviewAllList((prev) => !prev)
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#D9D2C3] bg-white px-3 py-1.5 text-xs font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
                                >
                                  <span>
                                    {showReviewAllList
                                      ? 'Hide Full Review'
                                      : 'Review Grocery List'}
                                  </span>
                                </button>

                                {onCancelOrder && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      onCancelOrder();
                                      onClose();
                                    }}
                                    className="inline-flex items-center gap-1 rounded-xl border border-[#F2D4C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#A23B1D] hover:bg-[#FDF0EB] cursor-pointer"
                                  >
                                    <X className="h-3.5 w-3.5" />
                                    <span>Cancel Order</span>
                                  </button>
                                )}
                              </div>

                              {showReviewAllList && (
                                <div className="mt-2 space-y-1.5 border-t border-[#F0D9CE] pt-2.5">
                                  {selectedShopCandidate.itemStatuses.map(
                                    (item) => {
                                      const altBest =
                                        nearbySuggestionByProductId[
                                          item.productId
                                        ];
                                      return (
                                        <div
                                          key={item.productId}
                                          className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 text-[11px]"
                                        >
                                          <span className="font-medium text-[#1F241F]">
                                            {lang === 'kn'
                                              ? item.nameKn
                                              : item.nameEn}{' '}
                                            ({item.quantityLabel})
                                          </span>
                                          {item.isSufficient ? (
                                            <span className="font-semibold text-[#1E5C3E]">
                                              Included · In Stock · ₹
                                              {item.lineTotal}
                                            </span>
                                          ) : altBest ? (
                                            <span className="font-semibold text-[#8E5B0C]">
                                              Excluded · Available nearby at{' '}
                                              {altBest.store.nameEn} (
                                              {altBest.distanceKm} km)
                                            </span>
                                          ) : (
                                            <span className="font-semibold text-[#A23B1D]">
                                              Excluded · Out of Stock – Not
                                              Available Nearby
                                            </span>
                                          )}
                                        </div>
                                      );
                                    }
                                  )}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Action Bar for Selected Shop */}
                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#ECE7DC] bg-[#FCFBF7] px-4 py-2.5">
                            <span className="text-xs text-[#555A54] tabular-nums">
                              {unavailableItems.length > 0
                                ? 'Updated Order Total (available items only): '
                                : 'Estimated Basket Total: '}
                              <strong className="text-[#1F241F]">
                                ₹{availableUpdatedTotal}
                              </strong>
                            </span>

                            {selectedShopCandidate.isCompleteAndOpen && (
                              <button
                                type="button"
                                disabled={
                                  validatingStoreId ===
                                  selectedShopCandidate.store.id
                                }
                                onClick={() =>
                                  void handlePrepareConfirmationForShop(
                                    selectedShopCandidate
                                  )
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1B5539] disabled:opacity-60 cursor-pointer"
                              >
                                {validatingStoreId ===
                                selectedShopCandidate.store.id ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <PackageCheck className="h-3.5 w-3.5" />
                                )}
                                <span>
                                  {tempMissingItems.length > 0
                                    ? 'Review & Confirm Basket at This Shop'
                                    : 'Review Live Stock & Confirm'}
                                </span>
                              </button>
                            )}
                          </div>
                        </section>
                      );
                    })()}

                  {/* Ranked Single-Store Candidates */}
                  {alternativeShopCandidates.length > 0 && (
                    <section className="space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-[#4E534D]">
                          {lang === 'kn'
                            ? 'ಎಲ್ಲಾ ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳ ಹೋಲಿಕೆ (ಬುಟ್ಟಿ ವಿಭಜಿಸುವುದಿಲ್ಲ)'
                            : 'All Nearby Registered Shops (Ranked by Complete Availability & Nearest Distance)'}
                        </h3>
                      </div>

                      <div className="space-y-2.5">
                        {alternativeShopCandidates.map((candidate) => {
                          const badge = getFulfilmentStatusBadge(candidate);
                          const BadgeIcon = badge.icon;
                          const avail = candidate.itemStatuses.filter(
                            (s) => s.isSufficient
                          );
                          const unavail = candidate.itemStatuses.filter(
                            (s) => !s.isSufficient
                          );
                          const isBest =
                            evaluation.bestOpenCompleteShop?.store.id ===
                            candidate.store.id;
                          const isValidating =
                            validatingStoreId === candidate.store.id;

                          return (
                            <div
                              key={candidate.store.id}
                              className={`rounded-2xl border bg-white p-3.5 transition-colors ${
                                isBest
                                  ? 'border-2 border-[#236B48] bg-[#FAFDFB]'
                                  : candidate.isCompleteAndOpen
                                    ? 'border-[#C5DEC9]'
                                    : 'border-[#ECE7DC]'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2.5 min-w-0">
                                  <span
                                    className="font-display flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-xs font-bold"
                                    style={{
                                      backgroundColor: candidate.store.washHex,
                                      color: candidate.store.accentHex,
                                    }}
                                  >
                                    {candidate.store.monogram}
                                  </span>
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="text-sm font-semibold text-[#1F241F]">
                                        {lang === 'kn'
                                          ? candidate.store.nameKn
                                          : candidate.store.nameEn}
                                      </p>
                                      {isBest && (
                                        <span className="rounded bg-[#236B48] px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-white">
                                          Best Match
                                        </span>
                                      )}
                                      <span
                                        className={`rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                          candidate.liveStatus.isOpen
                                            ? 'bg-[#EAF5EE] text-[#1D5A3C]'
                                            : 'bg-[#FDF0EB] text-[#A23B1D]'
                                        }`}
                                      >
                                        {candidate.liveStatus.isOpen
                                          ? 'OPEN'
                                          : 'CLOSED'}
                                      </span>
                                    </div>
                                    <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-[#5F645E] tabular-nums">
                                      <span className="inline-flex items-center gap-1">
                                        <MapPin className="h-3 w-3" />
                                        {candidate.distanceKm} km
                                      </span>
                                      <span>•</span>
                                      <span className="inline-flex items-center gap-1">
                                        <Truck className="h-3 w-3" />
                                        {candidate.isDeliveryAvailable === false
                                          ? 'Pickup Only'
                                          : 'Delivery & Pickup'}
                                      </span>
                                      <span>•</span>
                                      <span className="font-semibold text-[#1F241F]">
                                        Basket Est. ₹{candidate.totalBasketPrice}
                                      </span>
                                    </div>
                                  </div>
                                </div>

                                <span
                                  className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${badge.className}`}
                                >
                                  <BadgeIcon className="h-3.5 w-3.5" />
                                  <span>{badge.label}</span>
                                </span>
                              </div>

                              <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#F4EFE6] pt-2.5 text-[11px]">
                                <div className="space-y-1 text-[#555A54]">
                                  {avail.length > 0 && (
                                    <p className="text-[#1E5C3E]">
                                      <strong>
                                        Available ({avail.length}):
                                      </strong>{' '}
                                      {avail
                                        .map((i) =>
                                          lang === 'kn' ? i.nameKn : i.nameEn
                                        )
                                        .join(', ')}
                                    </p>
                                  )}
                                  {unavail.length > 0 && (
                                    <p className="text-[#A23B1D]">
                                      <strong>
                                        Unavailable / Short ({unavail.length}):
                                      </strong>{' '}
                                      {unavail
                                        .map(
                                          (i) =>
                                            `${lang === 'kn' ? i.nameKn : i.nameEn} (${i.availableLabel})`
                                        )
                                        .join(', ')}
                                    </p>
                                  )}
                                </div>

                                {candidate.isCompleteAndOpen ? (
                                  <button
                                    type="button"
                                    disabled={isValidating}
                                    onClick={() =>
                                      void handlePrepareConfirmationForShop(
                                        candidate
                                      )
                                    }
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1B5539] disabled:opacity-60 cursor-pointer shrink-0"
                                  >
                                    {isValidating ? (
                                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                      <Store className="h-3.5 w-3.5" />
                                    )}
                                    <span>Switch Entire Basket to This Shop</span>
                                  </button>
                                ) : (
                                  <span className="text-[11px] font-medium text-[#7A7E77] shrink-0">
                                    {!candidate.liveStatus.isOpen
                                      ? 'Currently Closed'
                                      : `${avail.length}/${candidate.totalItemCount} items available`}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}
                </>
              )}
            </>
          )}

          {/* ── STEP 3: LIVE REVALIDATED BASKET CONFIRMATION AT TARGET SHOP ── */}
          {activeStep === 'confirm' && pendingConfirmation && (
            <section className="space-y-4">
              <div className="rounded-2xl border-2 border-[#236B48] bg-white overflow-hidden">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#ECE7DC] bg-[#F4FAF6] px-4 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span
                      className="font-display flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white text-sm font-bold border border-[#DCEAE1]"
                      style={{
                        color: pendingConfirmation.candidate.store.accentHex,
                      }}
                    >
                      {pendingConfirmation.candidate.store.monogram}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-bold text-[#1F241F]">
                          {lang === 'kn'
                            ? pendingConfirmation.candidate.store.nameKn
                            : pendingConfirmation.candidate.store.nameEn}
                        </h3>
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                            pendingConfirmation.isOpenLive
                              ? 'bg-[#EAF5EE] text-[#1D5A3C] border border-[#BBDAC6]'
                              : 'bg-[#FDF0EB] text-[#A23B1D] border border-[#F2D4C8]'
                          }`}
                        >
                          {pendingConfirmation.isOpenLive ? 'OPEN NOW' : 'CLOSED'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-[#4D5E54] tabular-nums">
                        {pendingConfirmation.candidate.distanceKm} km away ·{' '}
                        {pendingConfirmation.hoursLabel} ·{' '}
                        {pendingConfirmation.candidate.isDeliveryAvailable ===
                        false
                          ? 'Self Pickup Only'
                          : 'Delivery & Self Pickup Available'}
                      </p>
                    </div>
                  </div>

                  <span className="rounded-xl border border-[#CEE6D7] bg-white px-3 py-1.5 text-xs font-semibold text-[#1E5C3E]">
                    Live Firestore Stock &amp; Prices Verified
                  </span>
                </div>

                {/* Live Line-by-Line Actual Prices & Stock Table */}
                <div className="divide-y divide-[#F2EDE3] px-4">
                  {pendingConfirmation.revalidation.lines.map((line) => (
                    <div
                      key={line.productId}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-[#ECE7DC] bg-[#FCFBF7] p-1">
                          <ProductImage
                            src={line.image}
                            alt={line.nameEn}
                            fallbackIconClassName="h-4 w-4 text-[#9EA29A]"
                          />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-semibold text-[#1F241F]">
                            {lang === 'kn' ? line.nameKn : line.nameEn}
                          </p>
                          <p className="mt-0.5 text-[11px] text-[#5F645E] tabular-nums">
                            Qty: <strong>{line.quantityLabel}</strong> · Shop
                            Unit Price: <strong>₹{line.unitPrice}</strong> · Live
                            Stock:{' '}
                            <span
                              className={
                                line.isSufficient
                                  ? 'font-semibold text-[#236B48]'
                                  : 'font-semibold text-[#B84A27]'
                              }
                            >
                              {line.availableLabel}
                            </span>
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {line.isSufficient ? (
                          <span className="rounded-md bg-[#EAF5EE] px-2 py-0.5 text-[10.5px] font-semibold text-[#1E5C3E]">
                            In Stock
                          </span>
                        ) : (
                          <span className="rounded-md bg-[#FDF0EB] px-2 py-0.5 text-[10.5px] font-semibold text-[#A23B1D]">
                            Insufficient Stock
                          </span>
                        )}
                        <span className="min-w-[60px] text-right text-xs font-bold text-[#1F241F] tabular-nums">
                          ₹{line.lineTotal}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Target Shop Pricing Summary & Final Actions */}
                {(() => {
                  const store = pendingConfirmation.candidate.store;
                  const subtotal =
                    Math.round(pendingConfirmation.revalidation.subtotal * 100) /
                    100;
                  const discount =
                    subtotal >= store.discountThreshold
                      ? store.discountAmount
                      : 0;
                  const totalAfterDiscount =
                    Math.round(Math.max(0, subtotal - discount) * 100) / 100;
                  const canConfirm =
                    pendingConfirmation.revalidation.allAvailable &&
                    pendingConfirmation.isOpenLive;

                  return (
                    <div className="border-t border-[#ECE7DC] bg-[#FCFBF7] px-4 py-3.5 space-y-3">
                      <div className="space-y-1 text-xs tabular-nums">
                        <div className="flex justify-between text-[#5F645E]">
                          <span>
                            Shop Live Subtotal (
                            {pendingConfirmation.revalidation.lines.length} items)
                          </span>
                          <span>₹{subtotal}</span>
                        </div>
                        {discount > 0 && (
                          <div className="flex justify-between font-semibold text-[#236B48]">
                            <span>Shop Basket Discount</span>
                            <span>− ₹{discount}</span>
                          </div>
                        )}
                        <div className="flex justify-between border-t border-[#EAE3D5] pt-1.5 text-sm font-bold text-[#1F241F]">
                          <span>Estimated Single-Shop Total</span>
                          <span>₹{totalAfterDiscount}</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setPendingConfirmation(null);
                            setSwitchError(null);
                            setActiveStep('matches');
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#D9D2C3] bg-white px-3.5 py-2 text-xs font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
                        >
                          <ArrowLeft className="h-3.5 w-3.5" />
                          <span>Back (Preserve Original Basket)</span>
                        </button>

                        <button
                          type="button"
                          disabled={
                            !canConfirm ||
                            validatingStoreId ===
                              pendingConfirmation.candidate.store.id
                          }
                          onClick={() => void handleFinalizeBasketTransfer()}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-[#236B48] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1B5539] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                        >
                          {validatingStoreId ===
                          pendingConfirmation.candidate.store.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CheckCircle2 className="h-3.5 w-3.5" />
                          )}
                          <span>Confirm &amp; Proceed to Single-Shop Checkout</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
