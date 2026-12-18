import {
  hasValidProductPrice,
  isCustomerVisibleProduct,
  Product,
  PRODUCTS,
} from '../data/products';
import { STORES, StoreId, StoreInfo } from '../data/stores';
import {
  Language,
  ProductUnitConfig,
  ShopInventoryRecord,
  ShopOwnershipDoc,
} from '../types';
import { buildShopCatalog } from '../services/kiranaDb';
import { evaluateLiveShopStatus } from './shopHours';
import { normalizeQuery } from './productSearch';
import {
  computeLinePrice,
  deriveDefaultUnitConfig,
  formatBaseQty,
  parseRequestedQuantityToBaseQty,
  resolveStockBaseQty,
  resolveUnitConfig,
} from './unitMath';
import { parseLineQuantity, ReviewedListItem } from './chithaMatcher';

export type GroceryItemAvailabilityStatus =
  | 'available-selected'
  | 'available-nearby'
  | 'unavailable-everywhere';

export interface NearbyShopSuggestion {
  store: StoreInfo;
  isOpen: boolean;
  hoursLabel: string;
  distanceKm: number;
  price: number;
  lineTotal: number;
  availableBaseQty: number;
  availableLabel: string;
  matchedProductId: string;
}

export interface GroceryListItemReport {
  uid: string;
  rawLine: string;
  displayNameEn: string;
  displayNameKn: string;
  image?: string;
  productId: string | null;
  unitConfig: ProductUnitConfig | null;
  requestedBaseQty: number;
  requestedLabel: string;
  status: GroceryItemAvailabilityStatus;
  includedInSelectedShop: boolean;
  selectedShopPrice: number;
  selectedShopLineTotal: number;
  selectedShopAvailableQty: number;
  selectedShopAvailableLabel: string;
  unavailableReasonEn: string;
  unavailableReasonKn: string;
  nearbySuggestions: NearbyShopSuggestion[];
  isUnmatchedQuery: boolean;
}

export interface GroceryListAvailabilityReport {
  selectedStore: StoreInfo;
  items: GroceryListItemReport[];
  includedItems: GroceryListItemReport[];
  nearbyOnlyItems: GroceryListItemReport[];
  unavailableEverywhereItems: GroceryListItemReport[];
  excludedItems: GroceryListItemReport[];
  completeAlternativeShop: StoreInfo | null;
  includedSubtotal: number;
  includedDiscount: number;
  includedTotalBeforeDelivery: number;
}

function findMatchingStoreProduct(
  target: Product,
  shopCatalog: Product[],
  shopProdMap: Map<string, Product>
): Product | undefined {
  const byId = shopProdMap.get(target.id);
  if (byId) return byId;

  const normTargetEn = normalizeQuery(target.nameEn);
  if (!normTargetEn) return undefined;
  return shopCatalog.find((p) => normalizeQuery(p.nameEn) === normTargetEn);
}

/**
 * Evaluates EVERY grocery list item automatically against:
 * 1. The currently selected shop (live stock, valid price, open/closed status)
 * 2. All nearby registered shops (suggesting nearest open alternative shops)
 * 3. Marks items unavailable in both as "Out of Stock – Not Available Nearby"
 * 4. Computes updated order totals strictly from included available items only
 */
export function evaluateGroceryListAvailability(params: {
  reviewedItems: ReviewedListItem[];
  selectedStore: StoreInfo;
  registeredStores?: StoreInfo[];
  allShopsInventory: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships: Partial<Record<StoreId, ShopOwnershipDoc>>;
  storeDistances: Record<StoreId, number>;
  lang: Language;
  now?: Date;
}): GroceryListAvailabilityReport {
  const {
    reviewedItems,
    selectedStore,
    registeredStores = STORES,
    allShopsInventory,
    shopOwnerships,
    storeDistances,
    lang,
    now = new Date(),
  } = params;

  // Build per-shop visible catalogs & live status once
  const shopContextMap = new Map<
    StoreId,
    {
      store: StoreInfo;
      invMap: Record<string, ShopInventoryRecord>;
      catalog: Product[];
      prodMap: Map<string, Product>;
      isOpen: boolean;
      hoursLabel: string;
      distanceKm: number;
    }
  >();

  for (const store of registeredStores) {
    const invMap = allShopsInventory[store.id] ?? {};
    const catalog = buildShopCatalog(store.id, invMap).filter(
      isCustomerVisibleProduct
    );
    const prodMap = new Map<string, Product>(catalog.map((p) => [p.id, p]));
    const liveStatus = evaluateLiveShopStatus(
      store,
      shopOwnerships[store.id],
      now
    );
    shopContextMap.set(store.id, {
      store,
      invMap,
      catalog,
      prodMap,
      isOpen: liveStatus.isOpen,
      hoursLabel:
        lang === 'kn' ? liveStatus.formattedHoursKn : liveStatus.formattedHoursEn,
      distanceKm: storeDistances[store.id] ?? store.distanceKm,
    });
  }

  const selectedCtx = shopContextMap.get(selectedStore.id);
  const presetMap = new Map<string, Product>(PRODUCTS.map((p) => [p.id, p]));

  const items: GroceryListItemReport[] = [];

  for (const entry of reviewedItems) {
    const targetProduct = entry.product;

    // Case 1: Unmatched free-text line not found in any registered shop catalog
    if (!targetProduct) {
      const parsed = parseLineQuantity(entry.rawLine);
      const val = entry.requestedValue ?? parsed.qtyValue ?? 1;
      const unit = (entry.requestedUnit || parsed.qtyUnit || '').trim();
      const qtyText = unit ? `${val} ${unit}` : val > 1 ? `×${val}` : '';
      const cleanName = parsed.cleaned || entry.rawLine;

      items.push({
        uid: entry.uid,
        rawLine: entry.rawLine,
        displayNameEn: cleanName,
        displayNameKn: cleanName,
        productId: null,
        unitConfig: null,
        requestedBaseQty: Math.max(1, Math.round(val)),
        requestedLabel: qtyText || '1 unit',
        status: 'unavailable-everywhere',
        includedInSelectedShop: false,
        selectedShopPrice: 0,
        selectedShopLineTotal: 0,
        selectedShopAvailableQty: 0,
        selectedShopAvailableLabel: '0',
        unavailableReasonEn: 'Out of Stock – Not Available Nearby',
        unavailableReasonKn: 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ',
        nearbySuggestions: [],
        isUnmatchedQuery: true,
      });
      continue;
    }

    // Resolve against selected shop
    const selectedProd = selectedCtx
      ? findMatchingStoreProduct(
          targetProduct,
          selectedCtx.catalog,
          selectedCtx.prodMap
        )
      : undefined;
    const selectedInv = selectedProd
      ? selectedCtx?.invMap[selectedProd.id]
      : undefined;
    const fallbackProd =
      selectedProd ?? presetMap.get(targetProduct.id) ?? targetProduct;
    const unitConfig = resolveUnitConfig(fallbackProd, selectedInv);

    const requestedBaseQty = entry.quantity;
    const requestedLabel = formatBaseQty(requestedBaseQty, unitConfig, lang);

    const selectedAvailQty = selectedProd
      ? resolveStockBaseQty(selectedProd, selectedStore.id, selectedInv)
      : 0;
    const selectedValidPrice = Boolean(
      selectedProd && hasValidProductPrice(selectedProd)
    );
    const selectedShopPrice =
      selectedValidPrice && selectedProd ? selectedProd.price : 0;
    const selectedAvailableLabel = formatBaseQty(
      selectedAvailQty,
      unitConfig,
      lang
    );

    const isAvailableInSelected =
      Boolean(selectedProd) &&
      selectedValidPrice &&
      selectedAvailQty >= requestedBaseQty &&
      selectedAvailQty >= unitConfig.minOrderBaseQty;

    if (isAvailableInSelected && selectedProd) {
      const lineTotal = computeLinePrice(
        requestedBaseQty,
        selectedShopPrice,
        unitConfig
      );
      items.push({
        uid: entry.uid,
        rawLine: entry.rawLine,
        displayNameEn: selectedProd.nameEn,
        displayNameKn: selectedProd.nameKn,
        image: selectedProd.image,
        productId: selectedProd.id,
        unitConfig,
        requestedBaseQty,
        requestedLabel,
        status: 'available-selected',
        includedInSelectedShop: true,
        selectedShopPrice,
        selectedShopLineTotal: lineTotal,
        selectedShopAvailableQty: selectedAvailQty,
        selectedShopAvailableLabel: selectedAvailableLabel,
        unavailableReasonEn: '',
        unavailableReasonKn: '',
        nearbySuggestions: [],
        isUnmatchedQuery: false,
      });
      continue;
    }

    // Unavailable or insufficient at selected shop -> automatically search nearby shops
    const nearbySuggestions: NearbyShopSuggestion[] = [];
    let highestPartialNearby: {
      store: StoreInfo;
      availableLabel: string;
    } | null = null;
    let highestPartialQty = 0;

    for (const store of registeredStores) {
      if (store.id === selectedStore.id) continue;
      const ctx = shopContextMap.get(store.id);
      if (!ctx) continue;

      const altProd = findMatchingStoreProduct(
        targetProduct,
        ctx.catalog,
        ctx.prodMap
      );
      if (!altProd || !hasValidProductPrice(altProd)) continue;

      const altInv = ctx.invMap[altProd.id];
      const altUnitCfg = resolveUnitConfig(altProd, altInv);
      const altAvailQty = resolveStockBaseQty(altProd, store.id, altInv);

      const altRequestedQty =
        altUnitCfg.baseUnit === unitConfig.baseUnit
          ? requestedBaseQty
          : entry.requestedValue && entry.requestedUnit
            ? parseRequestedQuantityToBaseQty(
                entry.requestedValue,
                entry.requestedUnit,
                altUnitCfg
              )
            : altUnitCfg.minOrderBaseQty;

      if (
        altAvailQty >= altRequestedQty &&
        altAvailQty >= altUnitCfg.minOrderBaseQty
      ) {
        const altLineTotal = computeLinePrice(
          altRequestedQty,
          altProd.price,
          altUnitCfg
        );
        nearbySuggestions.push({
          store,
          isOpen: ctx.isOpen,
          hoursLabel: ctx.hoursLabel,
          distanceKm: ctx.distanceKm,
          price: altProd.price,
          lineTotal: altLineTotal,
          availableBaseQty: altAvailQty,
          availableLabel: formatBaseQty(altAvailQty, altUnitCfg, lang),
          matchedProductId: altProd.id,
        });
      } else if (altAvailQty > highestPartialQty) {
        highestPartialQty = altAvailQty;
        highestPartialNearby = {
          store,
          availableLabel: formatBaseQty(altAvailQty, altUnitCfg, lang),
        };
      }
    }

    // Prioritize OPEN nearby shops first, then nearest distance, then lowest price
    nearbySuggestions.sort((a, b) => {
      if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      return a.lineTotal - b.lineTotal;
    });

    if (nearbySuggestions.length > 0) {
      const topAlt = nearbySuggestions[0];
      const shortPrefixEn =
        selectedValidPrice && selectedAvailQty > 0
          ? `Only ${selectedAvailableLabel} at ${selectedStore.nameEn}`
          : `Out of stock at ${selectedStore.nameEn}`;
      const shortPrefixKn =
        selectedValidPrice && selectedAvailQty > 0
          ? `${selectedStore.nameKn} ನಲ್ಲಿ ಕೇವಲ ${selectedAvailableLabel}`
          : `${selectedStore.nameKn} ನಲ್ಲಿ ಸ್ಟಾಕ್ ಇಲ್ಲ`;

      items.push({
        uid: entry.uid,
        rawLine: entry.rawLine,
        displayNameEn: fallbackProd.nameEn,
        displayNameKn: fallbackProd.nameKn,
        image: fallbackProd.image,
        productId: fallbackProd.id,
        unitConfig,
        requestedBaseQty,
        requestedLabel,
        status: 'available-nearby',
        includedInSelectedShop: false,
        selectedShopPrice,
        selectedShopLineTotal: 0,
        selectedShopAvailableQty: selectedAvailQty,
        selectedShopAvailableLabel: selectedAvailableLabel,
        unavailableReasonEn: `${shortPrefixEn} · Available at ${topAlt.store.nameEn} (${topAlt.distanceKm} km)`,
        unavailableReasonKn: `${shortPrefixKn} · ${topAlt.store.nameKn} ನಲ್ಲಿ ಲಭ್ಯ (${topAlt.distanceKm} km)`,
        nearbySuggestions,
        isUnmatchedQuery: false,
      });
    } else {
      const partialNoteEn = highestPartialNearby
        ? ` (only ${highestPartialNearby.availableLabel} at ${highestPartialNearby.store.nameEn})`
        : '';
      const partialNoteKn = highestPartialNearby
        ? ` (${highestPartialNearby.store.nameKn} ನಲ್ಲಿ ಕೇವಲ ${highestPartialNearby.availableLabel})`
        : '';

      items.push({
        uid: entry.uid,
        rawLine: entry.rawLine,
        displayNameEn: fallbackProd.nameEn,
        displayNameKn: fallbackProd.nameKn,
        image: fallbackProd.image,
        productId: fallbackProd.id,
        unitConfig,
        requestedBaseQty,
        requestedLabel,
        status: 'unavailable-everywhere',
        includedInSelectedShop: false,
        selectedShopPrice,
        selectedShopLineTotal: 0,
        selectedShopAvailableQty: selectedAvailQty,
        selectedShopAvailableLabel: selectedAvailableLabel,
        unavailableReasonEn: `Out of Stock – Not Available Nearby${partialNoteEn}`,
        unavailableReasonKn: `ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ${partialNoteKn}`,
        nearbySuggestions: [],
        isUnmatchedQuery: false,
      });
    }
  }

  const includedItems = items.filter((i) => i.includedInSelectedShop);
  const nearbyOnlyItems = items.filter((i) => i.status === 'available-nearby');
  const unavailableEverywhereItems = items.filter(
    (i) => i.status === 'unavailable-everywhere'
  );
  const excludedItems = items.filter((i) => !i.includedInSelectedShop);

  // Check if ONE nearby OPEN shop can fulfil 100% of ALL catalog-matched items (never splitting orders)
  // Only valid when there are zero unmatched queries and every item can be fulfilled by that single shop
  let completeAlternativeShop: StoreInfo | null = null;
  if (excludedItems.length > 0 && items.every((i) => !i.isUnmatchedQuery)) {
    const completeCandidates = registeredStores
      .filter((store) => {
        if (store.id === selectedStore.id) return false;
        const ctx = shopContextMap.get(store.id);
        if (!ctx || !ctx.isOpen) return false;

        return items.every((item) => {
          if (!item.productId) return false;
          const target =
            presetMap.get(item.productId) ??
            ({
              id: item.productId,
              nameEn: item.displayNameEn,
              nameKn: item.displayNameKn,
            } as Product);
          const altProd = findMatchingStoreProduct(
            target,
            ctx.catalog,
            ctx.prodMap
          );
          if (!altProd || !hasValidProductPrice(altProd)) return false;
          const altInv = ctx.invMap[altProd.id];
          const altCfg = resolveUnitConfig(altProd, altInv);
          const altAvail = resolveStockBaseQty(altProd, store.id, altInv);
          const reqQty =
            item.unitConfig && altCfg.baseUnit === item.unitConfig.baseUnit
              ? item.requestedBaseQty
              : altCfg.minOrderBaseQty;
          return altAvail >= reqQty && altAvail >= altCfg.minOrderBaseQty;
        });
      })
      .sort(
        (a, b) =>
          (storeDistances[a.id] ?? a.distanceKm) -
          (storeDistances[b.id] ?? b.distanceKm)
      );

    completeAlternativeShop = completeCandidates[0] ?? null;
  }

  const includedSubtotal =
    Math.round(
      includedItems.reduce((sum, item) => sum + item.selectedShopLineTotal, 0) *
        100
    ) / 100;
  const includedDiscount =
    includedSubtotal >= selectedStore.discountThreshold
      ? selectedStore.discountAmount
      : 0;
  const includedTotalBeforeDelivery =
    Math.round(Math.max(0, includedSubtotal - includedDiscount) * 100) / 100;

  return {
    selectedStore,
    items,
    includedItems,
    nearbyOnlyItems,
    unavailableEverywhereItems,
    excludedItems,
    completeAlternativeShop,
    includedSubtotal,
    includedDiscount,
    includedTotalBeforeDelivery,
  };
}

export function deriveDefaultProductUnitConfig(product: Product): ProductUnitConfig {
  return deriveDefaultUnitConfig(product);
}
