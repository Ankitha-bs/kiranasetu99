import {
  hasValidProductPrice,
  isCustomerVisibleProduct,
  Product,
  PRODUCTS,
} from '../data/products';
import {
  checkShopDeliveryAvailability,
  StoreId,
  StoreInfo,
} from '../data/stores';
import {
  CartItem,
  Language,
  ProductUnitConfig,
  ShopInventoryRecord,
  ShopOwnershipDoc,
  UserLocation,
} from '../types';
import { buildShopCatalog } from '../services/kiranaDb';
import { evaluateLiveShopStatus, LiveShopStatusInfo } from './shopHours';
import {
  computeLinePrice,
  deriveDefaultUnitConfig,
  formatBaseQty,
  resolveStockBaseQty,
  resolveUnitConfig,
} from './unitMath';

export interface CrossShopProductOffer {
  store: StoreInfo;
  isOpen: boolean;
  distanceKm: number;
  price: number;
  stockBaseQty: number;
  unitConfig: ProductUnitConfig;
  availableLabel: string;
}

export interface CrossShopCatalogItem {
  product: Product;
  defaultUnitConfig: ProductUnitConfig;
  inStockAtActiveShop: boolean;
  activeShopPrice: number | null;
  lowestPrice: number | null;
  highestPrice: number | null;
  availableAtShops: CrossShopProductOffer[];
  openShopCount: number;
}

export interface SingleShopItemStatus {
  productId: string;
  nameEn: string;
  nameKn: string;
  image: string;
  brandName?: string;
  category: string;
  requestedQty: number;
  availableQty: number;
  unitConfig: ProductUnitConfig;
  quantityLabel: string;
  availableLabel: string;
  unitPrice: number;
  lineTotal: number;
  inStock: boolean;
  isSufficient: boolean;
  source: 'original' | 'missing' | 'both';
}

export interface SingleShopFulfillmentCandidate {
  store: StoreInfo;
  ownership?: ShopOwnershipDoc;
  liveStatus: LiveShopStatusInfo;
  distanceKm: number;
  maxDeliveryRadiusKm: number;
  isDeliveryAvailable: boolean | null;
  isCurrentCartShop: boolean;
  isComplete: boolean;
  isCompleteAndOpen: boolean;
  availableItemCount: number;
  totalItemCount: number;
  availabilityPct: number;
  subtotal: number;
  discount: number;
  totalBasketPrice: number;
  itemStatuses: SingleShopItemStatus[];
}

export interface SmartBasketEvaluationResult {
  combinedBasket: CartItem[];
  bestOpenCompleteShop: SingleShopFulfillmentCandidate | null;
  completeOpenShops: SingleShopFulfillmentCandidate[];
  completeClosedShops: SingleShopFulfillmentCandidate[];
  partialShops: SingleShopFulfillmentCandidate[];
  allRankedShops: SingleShopFulfillmentCandidate[];
}

/**
 * Combines the customer's original cart items with newly selected missing items
 * into a single unified required basket (preserving exact canonical base-unit quantities).
 */
export function mergeRequiredBasketItems(
  originalCart: CartItem[],
  missingItems: CartItem[]
): {
  combinedBasket: CartItem[];
  sourceMap: Record<string, 'original' | 'missing' | 'both'>;
} {
  const qtyMap = new Map<string, number>();
  const sourceMap: Record<string, 'original' | 'missing' | 'both'> = {};

  for (const item of originalCart) {
    if (item.quantity <= 0) continue;
    qtyMap.set(item.productId, (qtyMap.get(item.productId) ?? 0) + item.quantity);
    sourceMap[item.productId] = 'original';
  }

  for (const item of missingItems) {
    if (item.quantity <= 0) continue;
    const prev = qtyMap.get(item.productId) ?? 0;
    qtyMap.set(item.productId, prev + item.quantity);
    sourceMap[item.productId] = prev > 0 ? 'both' : 'missing';
  }

  const combinedBasket: CartItem[] = Array.from(qtyMap.entries()).map(
    ([productId, quantity]) => ({ productId, quantity })
  );

  return { combinedBasket, sourceMap };
}

/**
 * Builds the complete product catalog across ALL registered KiranaSetu shops
 * using real Firestore inventory & live OPEN/CLOSED shop status.
 */
export function buildAllShopsCatalog(params: {
  registeredStores: StoreInfo[];
  allShopsInventory: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships: Partial<Record<StoreId, ShopOwnershipDoc>>;
  storeDistances: Record<StoreId, number>;
  activeStoreId: StoreId;
  lang: Language;
  now?: Date;
}): {
  items: CrossShopCatalogItem[];
  productMap: Record<string, Product>;
  categories: string[];
  brands: string[];
} {
  const {
    registeredStores,
    allShopsInventory,
    shopOwnerships,
    storeDistances,
    activeStoreId,
    lang,
    now = new Date(),
  } = params;

  const presetById = new Map<string, Product>(PRODUCTS.map((p) => [p.id, p]));
  const productAccumulator = new Map<
    string,
    {
      product: Product;
      defaultUnitConfig: ProductUnitConfig;
      inStockAtActiveShop: boolean;
      activeShopPrice: number | null;
      offers: CrossShopProductOffer[];
    }
  >();

  // Seed with preset customer-visible products so every catalog item is discoverable
  for (const baseProd of PRODUCTS) {
    if (!isCustomerVisibleProduct(baseProd)) continue;
    productAccumulator.set(baseProd.id, {
      product: baseProd,
      defaultUnitConfig: deriveDefaultUnitConfig(baseProd),
      inStockAtActiveShop: false,
      activeShopPrice: null,
      offers: [],
    });
  }

  for (const store of registeredStores) {
    const invMap = allShopsInventory[store.id] ?? {};
    const catalog = buildShopCatalog(store.id, invMap).filter(
      isCustomerVisibleProduct
    );
    const liveStatus = evaluateLiveShopStatus(
      store,
      shopOwnerships[store.id],
      now
    );
    const distKm = storeDistances[store.id] ?? store.distanceKm;

    for (const prod of catalog) {
      const invRec = invMap[prod.id];
      const unitCfg = resolveUnitConfig(prod, invRec);
      const stockBaseQty = resolveStockBaseQty(prod, store.id, invRec);
      const validPrice = hasValidProductPrice(prod);
      const inStockHere = validPrice && stockBaseQty >= unitCfg.minOrderBaseQty;

      let entry = productAccumulator.get(prod.id);
      if (!entry) {
        const canonicalProduct = presetById.get(prod.id) ?? prod;
        entry = {
          product: canonicalProduct,
          defaultUnitConfig: unitCfg,
          inStockAtActiveShop: false,
          activeShopPrice: null,
          offers: [],
        };
        productAccumulator.set(prod.id, entry);
      } else if (!entry.product.image && prod.image) {
        entry.product = { ...entry.product, image: prod.image };
      }

      if (store.id === activeStoreId) {
        if (validPrice) {
          entry.activeShopPrice = prod.price;
        }
        if (inStockHere) {
          entry.inStockAtActiveShop = true;
        }
      }

      if (inStockHere) {
        entry.offers.push({
          store,
          isOpen: liveStatus.isOpen,
          distanceKm: distKm,
          price: prod.price,
          stockBaseQty,
          unitConfig: unitCfg,
          availableLabel: formatBaseQty(stockBaseQty, unitCfg, lang),
        });
      }
    }
  }

  const categorySet = new Set<string>();
  const brandSet = new Set<string>();
  const items: CrossShopCatalogItem[] = [];
  const productMap: Record<string, Product> = {};

  for (const entry of productAccumulator.values()) {
    entry.offers.sort((a, b) => {
      if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      return a.price - b.price;
    });

    const prices = entry.offers.map((o) => o.price).filter((p) => p > 0);
    const lowestPrice =
      prices.length > 0
        ? Math.min(...prices)
        : hasValidProductPrice(entry.product)
          ? entry.product.price
          : null;
    const highestPrice =
      prices.length > 0 ? Math.max(...prices) : lowestPrice;

    const cat = (entry.product.category || '').trim();
    if (cat && cat !== 'Needs Review' && cat !== 'Needs Classification') {
      categorySet.add(cat);
    }
    const brand = (entry.product.brandName || '').trim();
    if (brand) {
      brandSet.add(brand);
    }

    productMap[entry.product.id] = entry.product;
    items.push({
      product: entry.product,
      defaultUnitConfig: entry.defaultUnitConfig,
      inStockAtActiveShop: entry.inStockAtActiveShop,
      activeShopPrice: entry.activeShopPrice,
      lowestPrice,
      highestPrice,
      availableAtShops: entry.offers,
      openShopCount: entry.offers.filter((o) => o.isOpen).length,
    });
  }

  // Sort: unavailable-at-active-shop & stocked-elsewhere first, then open shop count desc, then alphabetical
  items.sort((a, b) => {
    const aMissingHereAndFound =
      !a.inStockAtActiveShop && a.availableAtShops.length > 0 ? 1 : 0;
    const bMissingHereAndFound =
      !b.inStockAtActiveShop && b.availableAtShops.length > 0 ? 1 : 0;
    if (aMissingHereAndFound !== bMissingHereAndFound) {
      return bMissingHereAndFound - aMissingHereAndFound;
    }
    if (a.openShopCount !== b.openShopCount) {
      return b.openShopCount - a.openShopCount;
    }
    return a.product.nameEn.localeCompare(b.product.nameEn);
  });

  return {
    items,
    productMap,
    categories: Array.from(categorySet).sort((a, b) => a.localeCompare(b)),
    brands: Array.from(brandSet).sort((a, b) => a.localeCompare(b)),
  };
}

/**
 * Evaluates ALL registered KiranaSetu shops against the complete combined basket
 * (original cart + newly selected missing items).
 *
 * STRICT SINGLE-STORE RULE:
 * - Finds ONE OPEN shop with sufficient stock of ALL required products & quantities.
 * - Prioritizes 100% basket availability (OPEN), followed by nearest distance, then lowest total price.
 * - If no OPEN shop has 100%, ranks closest shops with highest availability so customer can modify basket.
 * - NEVER splits an order across multiple shops.
 */
export function evaluateSmartBasketFulfillment(params: {
  originalCart: CartItem[];
  missingItems: CartItem[];
  registeredStores: StoreInfo[];
  allShopsInventory: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships: Partial<Record<StoreId, ShopOwnershipDoc>>;
  storeDistances: Record<StoreId, number>;
  storeDeliveryRadii: Record<StoreId, number>;
  userLocation: UserLocation | null;
  currentCartStoreId: StoreId;
  crossShopProductMap: Record<string, Product>;
  lang: Language;
  now?: Date;
}): SmartBasketEvaluationResult {
  const {
    originalCart,
    missingItems,
    registeredStores,
    allShopsInventory,
    shopOwnerships,
    storeDistances,
    storeDeliveryRadii,
    userLocation,
    currentCartStoreId,
    crossShopProductMap,
    lang,
    now = new Date(),
  } = params;

  const { combinedBasket, sourceMap } = mergeRequiredBasketItems(
    originalCart,
    missingItems
  );

  if (combinedBasket.length === 0) {
    return {
      combinedBasket: [],
      bestOpenCompleteShop: null,
      completeOpenShops: [],
      completeClosedShops: [],
      partialShops: [],
      allRankedShops: [],
    };
  }

  const presetMap = new Map<string, Product>(PRODUCTS.map((p) => [p.id, p]));
  const candidates: SingleShopFulfillmentCandidate[] = [];

  for (const store of registeredStores) {
    const invMap = allShopsInventory[store.id] ?? {};
    const shopCatalog = buildShopCatalog(store.id, invMap);
    const shopProdMap = new Map<string, Product>(
      shopCatalog.map((p) => [p.id, p])
    );

    const ownership = shopOwnerships[store.id];
    const liveStatus = evaluateLiveShopStatus(store, ownership, now);
    const distanceKm = storeDistances[store.id] ?? store.distanceKm;
    const maxDeliveryRadiusKm =
      storeDeliveryRadii[store.id] ?? store.defaultDeliveryRadiusKm;
    const deliveryCheck = checkShopDeliveryAvailability(
      store,
      userLocation,
      maxDeliveryRadiusKm
    );

    const itemStatuses: SingleShopItemStatus[] = [];
    let availableItemCount = 0;
    let subtotal = 0;

    for (const req of combinedBasket) {
      const shopProd = shopProdMap.get(req.productId);
      const fallbackProd =
        shopProd ??
        crossShopProductMap[req.productId] ??
        presetMap.get(req.productId);
      const invRec = invMap[req.productId];

      const unitConfig: ProductUnitConfig = fallbackProd
        ? resolveUnitConfig(fallbackProd, invRec)
        : {
            sellingUnit: 'pcs',
            baseUnit: 'pcs',
            priceUnitBaseQty: 1,
            minOrderBaseQty: 1,
            stepBaseQty: 1,
          };

      const availableQty = shopProd
        ? resolveStockBaseQty(shopProd, store.id, invRec)
        : 0;
      const validPrice = Boolean(shopProd && hasValidProductPrice(shopProd));
      const unitPrice = validPrice && shopProd ? shopProd.price : 0;
      const inStock = validPrice && availableQty >= unitConfig.minOrderBaseQty;
      const isSufficient = inStock && availableQty >= req.quantity;
      const lineTotal =
        validPrice && unitPrice > 0
          ? computeLinePrice(req.quantity, unitPrice, unitConfig)
          : 0;

      if (isSufficient) {
        availableItemCount += 1;
        subtotal += lineTotal;
      }

      itemStatuses.push({
        productId: req.productId,
        nameEn: fallbackProd?.nameEn ?? req.productId,
        nameKn: fallbackProd?.nameKn ?? fallbackProd?.nameEn ?? req.productId,
        image: fallbackProd?.image ?? '',
        brandName: fallbackProd?.brandName,
        category: fallbackProd?.category ?? 'Groceries',
        requestedQty: req.quantity,
        availableQty,
        unitConfig,
        quantityLabel: formatBaseQty(req.quantity, unitConfig, lang),
        availableLabel: formatBaseQty(availableQty, unitConfig, lang),
        unitPrice,
        lineTotal,
        inStock,
        isSufficient,
        source: sourceMap[req.productId] ?? 'original',
      });
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const totalItemCount = combinedBasket.length;
    const isComplete = availableItemCount === totalItemCount;
    const isCompleteAndOpen = isComplete && liveStatus.isOpen;
    const availabilityPct = Math.round(
      (availableItemCount / Math.max(1, totalItemCount)) * 100
    );
    const discount =
      isComplete && subtotal >= store.discountThreshold
        ? store.discountAmount
        : 0;
    const totalBasketPrice =
      Math.round(Math.max(0, subtotal - discount) * 100) / 100;

    candidates.push({
      store,
      ownership,
      liveStatus,
      distanceKm,
      maxDeliveryRadiusKm,
      isDeliveryAvailable: deliveryCheck.isDeliveryAvailable,
      isCurrentCartShop: store.id === currentCartStoreId,
      isComplete,
      isCompleteAndOpen,
      availableItemCount,
      totalItemCount,
      availabilityPct,
      subtotal,
      discount,
      totalBasketPrice,
      itemStatuses,
    });
  }

  const completeOpenShops = candidates
    .filter((c) => c.isCompleteAndOpen)
    .sort((a, b) => {
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      return a.totalBasketPrice - b.totalBasketPrice;
    });

  const completeClosedShops = candidates
    .filter((c) => c.isComplete && !c.liveStatus.isOpen)
    .sort((a, b) => {
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      return a.totalBasketPrice - b.totalBasketPrice;
    });

  const partialShops = candidates
    .filter((c) => !c.isComplete)
    .sort((a, b) => {
      if (a.availableItemCount !== b.availableItemCount) {
        return b.availableItemCount - a.availableItemCount;
      }
      if (a.liveStatus.isOpen !== b.liveStatus.isOpen) {
        return a.liveStatus.isOpen ? -1 : 1;
      }
      if (a.distanceKm !== b.distanceKm) return a.distanceKm - b.distanceKm;
      return a.totalBasketPrice - b.totalBasketPrice;
    });

  return {
    combinedBasket,
    bestOpenCompleteShop: completeOpenShops[0] ?? null,
    completeOpenShops,
    completeClosedShops,
    partialShops,
    allRankedShops: [
      ...completeOpenShops,
      ...completeClosedShops,
      ...partialShops,
    ],
  };
}
