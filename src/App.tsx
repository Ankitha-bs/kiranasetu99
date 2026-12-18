import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  AlertCircle,
  CheckCircle2,
  Crosshair,
  Loader2,
  MapPin,
  Navigation,
  Store,
  X,
} from 'lucide-react';
import {
  buildInitialStockMatrix,
  isCustomerVisibleProduct,
  Product,
  ProductCategory,
  PRODUCTS,
  StockMatrix,
} from './data/products';
import {
  checkShopDeliveryAvailability,
  computeDistanceKm,
  FulfilmentMode,
  isValidShopIdSlug,
  mergeRegisteredStores,
  STORE_MAP,
  STORES,
  StoreId,
  StoreInfo,
} from './data/stores';
import {
  AppView,
  AuthSession,
  CartItem,
  CustomerProfile,
  KiranaOrder,
  Language,
  PlacedOrder,
  ProductUnitConfig,
  SavedAddress,
  ShopInventoryRecord,
  ShopOwnershipDoc,
  ShopProductCostRecord,
  ShopServiceability,
  UserAccount,
  UserLocation,
} from './types';
import {
  auth,
  signOutUser,
  testFirestoreConnection,
  withFirestoreTimeout,
} from './firebase';
import {
  bindOwnerShopIdOnce,
  buildShopCatalog,
  fetchSingleShopOwnership,
  getCustomerProfileDoc,
  getOwnerShopByUidOnce,
  getUserAccountDoc,
  LiveMerchantUpiUpdate,
  LiveShopBasketRevalidation,
  LiveShopStatusUpdate,
  subscribeAllShopsInventory,
  subscribeCustomerAddresses,
  subscribeCustomerOrders,
  subscribeLiveShopStatusStream,
  subscribeShopCosts,
  subscribeShopOrders,
  subscribeShopOwnerships,
  subscribeSingleShopInventory,
  subscribeSingleShopOwnership,
} from './services/kiranaDb';
import { detectCurrentGpsPosition } from './services/locationService';
import { searchProductsByIdentity } from './utils/productSearch';
import {
  clearUrlShopOverride,
  inspectUrlForShopOverride,
  isUrlShopAccessForbidden,
  UrlShopTamperResult,
} from './utils/shopIsolation';
import {
  computeLinePrice,
  deriveDefaultUnitConfig,
  formatBaseQty,
  isLegacyUnpricedStub,
  resolveMinAlertBaseQty,
  resolveStockBaseQty,
  resolveUnitConfig,
  snapToValidStep,
} from './utils/unitMath';
import { Navbar } from './components/Navbar';
import { StorefrontGrid } from './components/StorefrontGrid';
import { CourtyardBanner } from './components/CourtyardBanner';
import { GmpStatusProvider } from './hooks/useGmpStatus';
import { lazyWithRetry } from './utils/lazyWithRetry';
import type {
  GroceryListExcludedSummaryItem,
  GroceryListExclusionNotice,
} from './components/BasketBarAndDrawer';
import type { GroceryListAvailabilityReport } from './utils/groceryListAvailability';
import type { SingleShopItemStatus } from './utils/smartBasketMatcher';

const DEFAULT_MAP_CENTER: [number, number] = [13.9325, 75.5648];

const LoginPage = lazyWithRetry(() =>
  import('./components/LoginPage').then((m) => ({ default: m.LoginPage }))
);
const ShopOwnerPortal = lazyWithRetry(() =>
  import('./components/ShopOwnerPortal').then((m) => ({
    default: m.ShopOwnerPortal,
  }))
);
const NearbyShopsMap = lazyWithRetry(() =>
  import('./components/NearbyShopsMap').then((m) => ({
    default: m.NearbyShopsMap,
  }))
);
const ProductGrid = lazyWithRetry(() =>
  import('./components/ProductGrid').then((m) => ({ default: m.ProductGrid }))
);
const CustomerProfileModal = lazyWithRetry(() =>
  import('./components/CustomerProfileModal').then((m) => ({
    default: m.CustomerProfileModal,
  }))
);
const LocationSelectorModal = lazyWithRetry(() =>
  import('./components/LocationSelectorModal').then((m) => ({
    default: m.LocationSelectorModal,
  }))
);
const ChithaModal = lazyWithRetry(() =>
  import('./components/ChithaModal').then((m) => ({ default: m.ChithaModal }))
);
const BasketBarAndDrawer = lazyWithRetry(() =>
  import('./components/BasketBarAndDrawer').then((m) => ({
    default: m.BasketBarAndDrawer,
  }))
);
const CustomerOrdersModal = lazyWithRetry(() =>
  import('./components/CustomerOrdersModal').then((m) => ({
    default: m.CustomerOrdersModal,
  }))
);
const SmartBasketFulfillmentModal = lazyWithRetry(() =>
  import('./components/SmartBasketFulfillmentModal').then((m) => ({
    default: m.SmartBasketFulfillmentModal,
  }))
);

const STORAGE_KEY = 'kiranasetu_state_v4';
const GOOGLE_MAPS_API_KEY = (
  import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? ''
).trim();

interface PersistedState {
  lang: Language;
  activeStoreId: StoreId;
  cartStoreId: StoreId;
  fulfilmentMode: FulfilmentMode;
  cart: CartItem[];
}

function loadInitialState(): PersistedState {
  const defaults: PersistedState = {
    lang: 'en',
    activeStoreId: 'malgudi-angadi',
    cartStoreId: 'malgudi-angadi',
    fulfilmentMode: 'self-pickup',
    cart: [],
  };

  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw) as Partial<PersistedState>;
    const activeStoreId =
      parsed.activeStoreId &&
      (STORE_MAP[parsed.activeStoreId] || isValidShopIdSlug(parsed.activeStoreId))
        ? parsed.activeStoreId
        : defaults.activeStoreId;
    const cartStoreId =
      parsed.cartStoreId &&
      (STORE_MAP[parsed.cartStoreId] || isValidShopIdSlug(parsed.cartStoreId))
        ? parsed.cartStoreId
        : activeStoreId;
    return {
      lang: parsed.lang === 'kn' ? 'kn' : 'en',
      activeStoreId,
      cartStoreId,
      fulfilmentMode:
        parsed.fulfilmentMode === 'shop-delivery'
          ? 'shop-delivery'
          : 'self-pickup',
      cart: Array.isArray(parsed.cart)
        ? parsed.cart.filter(
            (c): c is CartItem =>
              typeof c?.productId === 'string' &&
              typeof c?.quantity === 'number' &&
              c.quantity > 0
          )
        : [],
    };
  } catch {
    return defaults;
  }
}

export default function App() {
  const initial = useMemo(() => loadInitialState(), []);

  // Role-Isolated Email/Password Session (auto-restored from Firebase Auth + /users/{uid})
  const [authSession, setAuthSession] = useState<AuthSession | null>(null);
  const [authInitializing, setAuthInitializing] = useState(true);
  const authSessionUidRef = useRef<string | null>(null);

  // Google Maps Platform key resolution (build-time Vite env + runtime /api/config/public fallback)
  const [mapsApiKey, setMapsApiKey] = useState<string>(GOOGLE_MAPS_API_KEY);
  const [mapsConfigLoaded, setMapsConfigLoaded] = useState<boolean>(
    Boolean(GOOGLE_MAPS_API_KEY)
  );
  const [gmpQuotaExceeded, setGmpQuotaExceeded] = useState<boolean>(() =>
    Boolean(
      typeof window !== 'undefined' &&
        (window as unknown as { __gmpQuotaExceeded?: boolean })
          .__gmpQuotaExceeded
    )
  );
  const [gmpAuthFailed, setGmpAuthFailed] = useState<boolean>(() =>
    Boolean(
      typeof window !== 'undefined' &&
        (window as unknown as { __gmpAuthFailed?: boolean }).__gmpAuthFailed
    )
  );

  useEffect(() => {
    const handleQuotaExceeded = () => setGmpQuotaExceeded(true);
    const handleAuthError = () => setGmpAuthFailed(true);
    window.addEventListener('gmp-quota-exceeded', handleQuotaExceeded);
    window.addEventListener('gmp-auth-error', handleAuthError);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', handleQuotaExceeded);
      window.removeEventListener('gmp-auth-error', handleAuthError);
    };
  }, []);

  useEffect(() => {
    if (GOOGLE_MAPS_API_KEY) {
      setMapsConfigLoaded(true);
      return;
    }
    let active = true;
    fetch('/api/config/public', { headers: { Accept: 'application/json' } })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { googleMapsApiKey?: unknown } | null) => {
        if (!active) return;
        const runtimeKey =
          typeof data?.googleMapsApiKey === 'string'
            ? data.googleMapsApiKey.trim()
            : '';
        if (runtimeKey) {
          setMapsApiKey(runtimeKey);
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setMapsConfigLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const [isProfileOpen, setIsProfileOpen] = useState(false);

  const [lang, setLang] = useState<Language>(initial.lang);
  const [view, setView] = useState<AppView>('shops');
  const [activeStoreId, setActiveStoreId] = useState<StoreId>(
    initial.activeStoreId
  );
  const [cartStoreId, setCartStoreId] = useState<StoreId>(initial.cartStoreId);
  const [fulfilmentMode, setFulfilmentMode] = useState<FulfilmentMode>(
    initial.fulfilmentMode
  );
  const [cart, setCart] = useState<CartItem[]>(initial.cart);

  // Firebase Auth & Real-Time Firestore State
  const [user, setUser] = useState<User | null>(null);
  const [shopOwnerships, setShopOwnerships] = useState<
    Partial<Record<StoreId, ShopOwnershipDoc>>
  >({});
  const liveStatusOverridesRef = useRef<
    Partial<Record<StoreId, LiveShopStatusUpdate>>
  >({});
  const liveMerchantUpiOverridesRef = useRef<
    Partial<Record<StoreId, LiveMerchantUpiUpdate>>
  >({});
  const [allShopsInventory, setAllShopsInventory] = useState<
    Record<StoreId, Record<string, ShopInventoryRecord>>
  >({
    'malgudi-angadi': {},
    'akki-bele-house': {},
    'sakkare-spice': {},
    'chitha-express': {},
  });
  const [ownedShopDoc, setOwnedShopDoc] = useState<ShopOwnershipDoc | null>(null);
  const [ownedShopInventory, setOwnedShopInventory] = useState<
    Record<string, ShopInventoryRecord>
  >({});
  const [resolvedLegacyShopId, setResolvedLegacyShopId] = useState<
    StoreId | null
  >(null);
  const [urlTamperState, setUrlTamperState] = useState<UrlShopTamperResult>(() =>
    inspectUrlForShopOverride()
  );
  const [serverAccessDenied, setServerAccessDenied] = useState<{
    requestedShopRaw: string;
  } | null>(null);
  const [ownedShopCosts, setOwnedShopCosts] = useState<
    Record<string, ShopProductCostRecord>
  >({});
  const [ownedShopOrders, setOwnedShopOrders] = useState<KiranaOrder[]>([]);
  const [customerOrders, setCustomerOrders] = useState<KiranaOrder[]>([]);
  const [suspendingAuthListeners, setSuspendingAuthListeners] = useState(false);

  // Desired out-of-stock item IDs & Temporary Required Basket for Smart Single-Store Basket Fulfillment
  const [desiredUnavailableIds, setDesiredUnavailableIds] = useState<string[]>(
    []
  );
  const [tempMissingItems, setTempMissingItems] = useState<CartItem[]>([]);
  const [isSmartBasketOpen, setIsSmartBasketOpen] = useState(false);
  const [smartBasketInitialStep, setSmartBasketInitialStep] = useState<
    'browse' | 'matches'
  >('browse');
  const [smartBasketInitialQuery, setSmartBasketInitialQuery] = useState('');
  const [groceryListExclusionNotice, setGroceryListExclusionNotice] =
    useState<GroceryListExclusionNotice | null>(null);

  // Live customer geolocation & saved addresses state for OpenStreetMap & real distances
  const [userLocation, setUserLocation] = useState<UserLocation | null>(null);
  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [locationLoading, setLocationLoading] = useState(false);
  const [locationError, setLocationError] = useState<string | null>(null);
  const [isLocationPickerOpen, setIsLocationPickerOpen] = useState(false);
  const [locationPickerInitialCoords, setLocationPickerInitialCoords] =
    useState<UserLocation | null>(null);
  const [locationPromptDismissed, setLocationPromptDismissed] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<
    'All' | ProductCategory
  >('All');
  const [selectedSubcategory, setSelectedSubcategory] = useState<string>('All');
  const [selectedBrand, setSelectedBrand] = useState<string>('All');
  const [priceSort, setPriceSort] = useState<
    'default' | 'price-asc' | 'price-desc'
  >('default');
  const [isCustomerOrdersOpen, setIsCustomerOrdersOpen] = useState(false);
  const [isChithaOpen, setIsChithaOpen] = useState(false);
  const [pendingVoiceTranscript, setPendingVoiceTranscript] = useState('');
  const [isBasketOpen, setIsBasketOpen] = useState(false);
  const [lastOrder, setLastOrder] = useState<PlacedOrder | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Keep ref in sync with active auth session UID
  useEffect(() => {
    authSessionUidRef.current = authSession?.account.uid ?? null;
  }, [authSession]);

  // Verify Firestore connectivity & subscribe to Auth, shop ownerships, and live public inventories
  useEffect(() => {
    void testFirestoreConnection();
    let mounted = true;
    let authSeq = 0;

    // Guarantee the app renders the UI even if a restricted network stalls Auth/Firestore startup
    const startupFallbackTimer = window.setTimeout(() => {
      if (mounted) {
        setAuthInitializing(false);
      }
    }, 7000);

    const unsubAuth = onAuthStateChanged(auth, async (u) => {
      if (!mounted) return;
      const seq = ++authSeq;
      setUser(u);

      if (!u) {
        authSessionUidRef.current = null;
        setAuthSession(null);
        setAuthInitializing(false);
        return;
      }

      // If LoginPage already verified role & populated authSession for this user, skip redundant lookup
      if (authSessionUidRef.current === u.uid) {
        setAuthInitializing(false);
        return;
      }

      // Auto-restore existing session on page refresh ONLY if /users/{uid} exists
      try {
        const account = await withFirestoreTimeout(
          getUserAccountDoc(u.uid),
          6500,
          null
        );
        if (!mounted || seq !== authSeq || auth.currentUser?.uid !== u.uid) {
          return;
        }
        if (!account) {
          // User may be in the middle of LoginPage registration or network degraded; let LoginPage handle it
          setAuthInitializing(false);
          return;
        }

        let customerProfile: CustomerProfile | undefined;
        if (account.role === 'customer') {
          const existingCust = await withFirestoreTimeout(
            getCustomerProfileDoc(),
            5000,
            null
          );
          if (!mounted || seq !== authSeq || auth.currentUser?.uid !== u.uid) {
            return;
          }
          customerProfile = existingCust ?? {
            customerId: u.uid,
            email: account.email || u.email || '',
            name: account.name || u.displayName || 'Customer',
            mobile: account.phone ?? '',
            address: account.address ?? '',
          };
        }

        authSessionUidRef.current = u.uid;
        setAuthSession({
          role: account.role,
          account,
          customer: customerProfile,
        });
      } catch (err) {
        if (mounted && seq === authSeq && auth.currentUser?.uid === u.uid) {
          console.warn('Could not restore user session:', err);
        }
      } finally {
        if (mounted && seq === authSeq) {
          setAuthInitializing(false);
        }
      }
    });

    return () => {
      mounted = false;
      window.clearTimeout(startupFallbackTimer);
      unsubAuth();
    };
  }, []);

  // Track URL/hash changes to immediately block shop-ID URL manipulation by logged-in owners
  useEffect(() => {
    const syncUrlTamper = () => setUrlTamperState(inspectUrlForShopOverride());
    syncUrlTamper();
    window.addEventListener('popstate', syncUrlTamper);
    window.addEventListener('hashchange', syncUrlTamper);
    return () => {
      window.removeEventListener('popstate', syncUrlTamper);
      window.removeEventListener('hashchange', syncUrlTamper);
    };
  }, []);

  // Resolve legacy owner accounts that do not yet have /users/{uid}.shopId stored
  useEffect(() => {
    if (!user || authSession?.role !== 'owner') {
      setResolvedLegacyShopId(null);
      setServerAccessDenied(null);
      return;
    }
    if (authSession.account.shopId) {
      setResolvedLegacyShopId(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      const sid = await getOwnerShopByUidOnce(user.uid);
      if (cancelled || !sid) return;
      setResolvedLegacyShopId(sid);
      try {
        await bindOwnerShopIdOnce(user.uid, sid);
        if (cancelled) return;
        setAuthSession((prev) =>
          prev && prev.role === 'owner'
            ? {
                ...prev,
                account: { ...prev.account, shopId: sid },
              }
            : prev
        );
      } catch {
        // Non-fatal: resolvedLegacyShopId still binds session to this shop
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user, authSession?.role, authSession?.account.shopId]);

  // Determine the ONE shop strictly owned by the signed-in owner (server-enforced isolation)
  const ownedShopId = useMemo<StoreId | null>(() => {
    if (!user || authSession?.role !== 'owner') return null;
    return authSession.account.shopId ?? resolvedLegacyShopId ?? null;
  }, [
    user,
    authSession?.role,
    authSession?.account.shopId,
    resolvedLegacyShopId,
  ]);

  const urlAccessForbidden = useMemo<{ requestedShopRaw: string } | null>(() => {
    if (authSession?.role !== 'owner') return null;
    if (serverAccessDenied) return serverAccessDenied;
    if (isUrlShopAccessForbidden(ownedShopId, urlTamperState)) {
      return {
        requestedShopRaw:
          urlTamperState.requestedShopRaw ?? 'unauthorized-shop',
      };
    }
    return null;
  }, [authSession?.role, serverAccessDenied, ownedShopId, urlTamperState]);

  // Verify shop ownership server-side (returns 403 Forbidden on unauthorized/tampered shop IDs)
  useEffect(() => {
    if (
      authInitializing ||
      !user ||
      suspendingAuthListeners ||
      authSession?.role !== 'owner'
    ) {
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const idToken = await user.getIdToken();
        if (cancelled) return;

        if (
          urlTamperState.hasShopParam &&
          isUrlShopAccessForbidden(ownedShopId, urlTamperState)
        ) {
          const requestedRaw =
            urlTamperState.requestedShopRaw ?? 'unauthorized-shop';
          await fetch(
            `/api/owner/shops/${encodeURIComponent(requestedRaw)}/access`,
            {
              headers: { Authorization: `Bearer ${idToken}` },
            }
          ).catch(() => null);
          return;
        }

        if (!ownedShopId) return;

        const resp = await fetch(
          `/api/owner/session?shopId=${encodeURIComponent(ownedShopId)}`,
          {
            headers: { Authorization: `Bearer ${idToken}` },
          }
        );
        if (cancelled) return;

        if (resp.status === 403) {
          setServerAccessDenied({ requestedShopRaw: ownedShopId });
        } else if (resp.ok) {
          setServerAccessDenied(null);
        }
      } catch {
        // Network error handled silently; Firestore rules still enforce isolation on DB ops
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    authInitializing,
    user,
    suspendingAuthListeners,
    authSession?.role,
    ownedShopId,
    urlTamperState,
  ]);

  // Subscribe strictly by role:
  // - Customers see all 4 storefronts + live inventories
  // - Shop Owners NEVER subscribe to other shops; they ONLY subscribe to their single owned shop
  useEffect(() => {
    const emptyAllInv = {
      'malgudi-angadi': {},
      'akki-bele-house': {},
      'sakkare-spice': {},
      'chitha-express': {},
    };

    if (
      authInitializing ||
      !user?.uid ||
      suspendingAuthListeners ||
      !authSession
    ) {
      liveStatusOverridesRef.current = {};
      liveMerchantUpiOverridesRef.current = {};
      setShopOwnerships({});
      setAllShopsInventory(emptyAllInv);
      setOwnedShopDoc(null);
      setOwnedShopInventory({});
      return;
    }

    if (authSession.role === 'customer') {
      liveStatusOverridesRef.current = {};
      liveMerchantUpiOverridesRef.current = {};
      setOwnedShopDoc(null);
      setOwnedShopInventory({});

      const unsubOwnerships = subscribeShopOwnerships((next) => {
        setShopOwnerships(() => {
          const merged: Partial<Record<StoreId, ShopOwnershipDoc>> = { ...next };
          const allIds = new Set<string>([
            ...STORES.map((s) => s.id),
            ...Object.keys(next),
            ...Object.keys(liveStatusOverridesRef.current),
            ...Object.keys(liveMerchantUpiOverridesRef.current),
          ]);
          for (const sid of allIds) {
            const fsDoc = next[sid];
            const storeMeta = STORE_MAP[sid];

            const statusOverride = liveStatusOverridesRef.current[sid];
            if (statusOverride) {
              const fieldsMatch =
                fsDoc &&
                fsDoc.openingTime === statusOverride.openingTime &&
                fsDoc.closingTime === statusOverride.closingTime &&
                fsDoc.manualStatus === statusOverride.manualStatus;
              if (
                !fieldsMatch &&
                statusOverride.updatedAtMs - (fsDoc?.updatedAtMs ?? 0) > 1500
              ) {
                const current = merged[sid];
                merged[sid] = {
                  ...(current ?? fsDoc ?? {}),
                  shopId: sid,
                  nameEn: current?.nameEn ?? fsDoc?.nameEn ?? storeMeta?.nameEn ?? sid,
                  ownerUid: current?.ownerUid ?? fsDoc?.ownerUid ?? '',
                  deliveryRadiusKm: current?.deliveryRadiusKm ?? fsDoc?.deliveryRadiusKm,
                  merchantUpiId: current?.merchantUpiId ?? fsDoc?.merchantUpiId,
                  merchantUpiName: current?.merchantUpiName ?? fsDoc?.merchantUpiName,
                  openingTime: statusOverride.openingTime,
                  closingTime: statusOverride.closingTime,
                  manualStatus: statusOverride.manualStatus,
                  updatedAtMs: Math.max(current?.updatedAtMs ?? 0, statusOverride.updatedAtMs),
                  hasPendingWrites: current?.hasPendingWrites ?? fsDoc?.hasPendingWrites,
                };
              } else {
                delete liveStatusOverridesRef.current[sid];
              }
            }

            const upiOverride = liveMerchantUpiOverridesRef.current[sid];
            if (upiOverride) {
              const upiMatches =
                fsDoc &&
                (fsDoc.merchantUpiId ?? '').trim() === upiOverride.merchantUpiId &&
                (fsDoc.merchantUpiName ?? '').trim() === upiOverride.merchantUpiName;
              if (
                !upiMatches &&
                upiOverride.updatedAtMs - (fsDoc?.updatedAtMs ?? 0) > 1500
              ) {
                const current = merged[sid];
                merged[sid] = {
                  ...(current ?? fsDoc ?? {}),
                  shopId: sid,
                  nameEn: current?.nameEn ?? fsDoc?.nameEn ?? storeMeta?.nameEn ?? sid,
                  ownerUid: current?.ownerUid ?? fsDoc?.ownerUid ?? '',
                  deliveryRadiusKm: current?.deliveryRadiusKm ?? fsDoc?.deliveryRadiusKm,
                  merchantUpiId: upiOverride.merchantUpiId,
                  merchantUpiName: upiOverride.merchantUpiName,
                  openingTime: current?.openingTime ?? fsDoc?.openingTime,
                  closingTime: current?.closingTime ?? fsDoc?.closingTime,
                  manualStatus: current?.manualStatus ?? fsDoc?.manualStatus,
                  updatedAtMs: Math.max(current?.updatedAtMs ?? 0, upiOverride.updatedAtMs),
                  hasPendingWrites: current?.hasPendingWrites ?? fsDoc?.hasPendingWrites,
                };
              } else {
                delete liveMerchantUpiOverridesRef.current[sid];
              }
            }
          }
          return merged;
        });
      });

      const unsubLiveStream = subscribeLiveShopStatusStream(
        (ev) => {
          setShopOwnerships((prev) => {
            const existing = prev[ev.shopId];
            if (ev.isSnapshot) {
              if (existing && ev.updatedAtMs <= (existing.updatedAtMs ?? 0) + 2000) {
                return prev;
              }
            } else {
              liveStatusOverridesRef.current[ev.shopId] = ev;
            }
            const storeMeta = STORE_MAP[ev.shopId];
            return {
              ...prev,
              [ev.shopId]: {
                ...(existing ?? {}),
                shopId: ev.shopId,
                nameEn: existing?.nameEn ?? storeMeta?.nameEn ?? ev.shopId,
                ownerUid: existing?.ownerUid ?? '',
                deliveryRadiusKm: existing?.deliveryRadiusKm,
                merchantUpiId: existing?.merchantUpiId,
                merchantUpiName: existing?.merchantUpiName,
                openingTime: ev.openingTime,
                closingTime: ev.closingTime,
                manualStatus: ev.manualStatus,
                updatedAtMs: ev.updatedAtMs,
                hasPendingWrites: existing?.hasPendingWrites,
              },
            };
          });
        },
        (upiEv) => {
          setShopOwnerships((prev) => {
            const existing = prev[upiEv.shopId];
            if (upiEv.isSnapshot) {
              if (existing && upiEv.updatedAtMs <= (existing.updatedAtMs ?? 0) + 2000) {
                return prev;
              }
            } else {
              liveMerchantUpiOverridesRef.current[upiEv.shopId] = upiEv;
            }
            const storeMeta = STORE_MAP[upiEv.shopId];
            return {
              ...prev,
              [upiEv.shopId]: {
                ...(existing ?? {}),
                shopId: upiEv.shopId,
                nameEn: existing?.nameEn ?? storeMeta?.nameEn ?? upiEv.shopId,
                ownerUid: existing?.ownerUid ?? '',
                deliveryRadiusKm: existing?.deliveryRadiusKm,
                merchantUpiId: upiEv.merchantUpiId,
                merchantUpiName: upiEv.merchantUpiName || existing?.merchantUpiName,
                openingTime: existing?.openingTime,
                closingTime: existing?.closingTime,
                manualStatus: existing?.manualStatus,
                updatedAtMs: Math.max(existing?.updatedAtMs ?? 0, upiEv.updatedAtMs),
                hasPendingWrites: existing?.hasPendingWrites,
              },
            };
          });
        }
      );

      return () => {
        liveStatusOverridesRef.current = {};
        liveMerchantUpiOverridesRef.current = {};
        unsubOwnerships();
        unsubLiveStream();
      };
    }

    // Shop Owner: wipe multi-shop customer caches and listen ONLY to the owner's single shop
    liveStatusOverridesRef.current = {};
    liveMerchantUpiOverridesRef.current = {};
    setShopOwnerships({});
    setAllShopsInventory(emptyAllInv);

    if (!ownedShopId || urlAccessForbidden) {
      setOwnedShopDoc(null);
      setOwnedShopInventory({});
      return;
    }

    const unsubSingleShop = subscribeSingleShopOwnership(
      ownedShopId,
      setOwnedShopDoc,
      () => {
        setOwnedShopDoc(null);
      }
    );
    const unsubSingleInv = subscribeSingleShopInventory(
      ownedShopId,
      setOwnedShopInventory,
      () => {
        setOwnedShopInventory({});
      }
    );

    return () => {
      unsubSingleShop();
      unsubSingleInv();
    };
  }, [
    authInitializing,
    user?.uid,
    suspendingAuthListeners,
    authSession?.role,
    authSession?.account.uid,
    ownedShopId,
    urlAccessForbidden,
  ]);

  // Direct targeted /shops/{shopId} refresh whenever customer switches shop or opens checkout
  // Ensures the selected shop's saved Merchant UPI ID is always fetched directly and accurately.
  useEffect(() => {
    if (
      authInitializing ||
      !user?.uid ||
      suspendingAuthListeners ||
      authSession?.role !== 'customer'
    ) {
      return;
    }
    let cancelled = false;
    const targets = Array.from(new Set([cartStoreId, activeStoreId].filter(Boolean)));
    void Promise.all(
      targets.map(async (sid) => {
        const fresh = await fetchSingleShopOwnership(sid);
        if (cancelled || !fresh) return;
        setShopOwnerships((prev) => {
          const existing = prev[sid];
          if (existing && (existing.updatedAtMs ?? 0) > (fresh.updatedAtMs ?? 0) + 1500) {
            return prev;
          }
          return {
            ...prev,
            [sid]: fresh,
          };
        });
      })
    );
    return () => {
      cancelled = true;
    };
  }, [
    authInitializing,
    user?.uid,
    suspendingAuthListeners,
    authSession?.role,
    cartStoreId,
    activeStoreId,
    isBasketOpen,
  ]);

  // Dynamic merged list of ALL registered KiranaSetu shops (preset + newly registered custom shops with saved coordinates)
  const registeredStores = useMemo<StoreInfo[]>(
    () => mergeRegisteredStores(shopOwnerships),
    [shopOwnerships]
  );

  const registeredStoreMap = useMemo<Record<StoreId, StoreInfo>>(
    () => Object.fromEntries(registeredStores.map((s) => [s.id, s])),
    [registeredStores]
  );

  const registeredShopIdsKey = useMemo(
    () => registeredStores.map((s) => s.id).sort().join('|'),
    [registeredStores]
  );

  // Customer-only live inventory subscription across ALL registered shops (including newly registered custom shops)
  useEffect(() => {
    if (
      authInitializing ||
      !user?.uid ||
      suspendingAuthListeners ||
      authSession?.role !== 'customer'
    ) {
      return;
    }
    const shopIds = registeredShopIdsKey
      ? registeredShopIdsKey.split('|').filter(Boolean)
      : STORES.map((s) => s.id);
    const unsubInventory = subscribeAllShopsInventory(
      setAllShopsInventory,
      shopIds
    );
    return () => {
      unsubInventory();
    };
  }, [
    authInitializing,
    user?.uid,
    suspendingAuthListeners,
    authSession?.role,
    registeredShopIdsKey,
  ]);

  // Attach owner-only private Firestore listeners ONLY when authenticated as Shop Owner AND server-confirmed
  const confirmedOwnedShopId = useMemo<StoreId | null>(() => {
    if (
      !ownedShopId ||
      suspendingAuthListeners ||
      authSession?.role !== 'owner' ||
      urlAccessForbidden
    ) {
      return null;
    }
    if (!ownedShopDoc || ownedShopDoc.hasPendingWrites) return null;
    if (ownedShopDoc.ownerUid !== user?.uid) return null;
    return ownedShopId;
  }, [
    ownedShopId,
    ownedShopDoc,
    suspendingAuthListeners,
    authSession?.role,
    urlAccessForbidden,
    user?.uid,
  ]);

  useEffect(() => {
    if (!confirmedOwnedShopId) {
      setOwnedShopCosts({});
      setOwnedShopOrders([]);
      return;
    }
    const unsubCosts = subscribeShopCosts(
      confirmedOwnedShopId,
      setOwnedShopCosts
    );
    const unsubOrders = subscribeShopOrders(
      confirmedOwnedShopId,
      setOwnedShopOrders
    );
    return () => {
      unsubCosts();
      unsubOrders();
    };
  }, [confirmedOwnedShopId]);

  // Subscribe to the signed-in customer's own tracked orders & saved addresses (ONLY when logged in as customer)
  useEffect(() => {
    if (!user || suspendingAuthListeners || authSession?.role !== 'customer') {
      setCustomerOrders([]);
      setSavedAddresses([]);
      return;
    }
    const unsubOrders = subscribeCustomerOrders(user.uid, setCustomerOrders);
    const unsubAddresses = subscribeCustomerAddresses(
      user.uid,
      setSavedAddresses
    );
    return () => {
      unsubOrders();
      unsubAddresses();
    };
  }, [user, suspendingAuthListeners, authSession?.role]);

  // Active saved address (default preferred address or first saved address)
  const activeSavedAddress = useMemo<SavedAddress | null>(() => {
    if (savedAddresses.length === 0) return null;
    const preferredId = authSession?.customer?.activeAddressId;
    if (preferredId) {
      const match = savedAddresses.find((a) => a.id === preferredId);
      if (match) return match;
    }
    return savedAddresses.find((a) => a.isDefault) ?? savedAddresses[0] ?? null;
  }, [savedAddresses, authSession?.customer?.activeAddressId]);

  // Auto-restore customer's confirmed coordinates from saved default address or customer profile
  useEffect(() => {
    if (authSession?.role !== 'customer') return;
    if (activeSavedAddress) {
      setUserLocation({
        lat: activeSavedAddress.lat,
        lng: activeSavedAddress.lng,
      });
    } else if (
      typeof authSession.customer?.lat === 'number' &&
      typeof authSession.customer?.lng === 'number'
    ) {
      setUserLocation({
        lat: authSession.customer.lat,
        lng: authSession.customer.lng,
      });
    }
  }, [
    authSession?.role,
    authSession?.customer?.lat,
    authSession?.customer?.lng,
    activeSavedAddress?.id,
    activeSavedAddress?.lat,
    activeSavedAddress?.lng,
  ]);

  // Persist lightweight UI & cart preferences locally (never persists credentials!)
  useEffect(() => {
    try {
      const payload: PersistedState = {
        lang,
        activeStoreId,
        cartStoreId,
        fulfilmentMode,
        cart,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota errors
    }
  }, [lang, activeStoreId, cartStoreId, fulfilmentMode, cart]);

  // Auto-dismiss transient toast
  useEffect(() => {
    if (!toastMsg) return;
    const timer = setTimeout(() => setToastMsg(null), 3400);
    return () => clearTimeout(timer);
  }, [toastMsg]);

  const activeStore =
    registeredStoreMap[activeStoreId] ??
    STORE_MAP[activeStoreId] ??
    registeredStores[0] ??
    STORES[0];
  const showToast = useCallback((msg: string) => setToastMsg(msg), []);

  const handleCustomerLogout = useCallback(async () => {
    setIsProfileOpen(false);
    setIsBasketOpen(false);
    setIsCustomerOrdersOpen(false);
    setIsChithaOpen(false);
    setIsSmartBasketOpen(false);
    setTempMissingItems([]);
    setGroceryListExclusionNotice(null);
    setIsLocationPickerOpen(false);
    setUserLocation(null);
    setSavedAddresses([]);
    setLocationError(null);
    setLocationPromptDismissed(false);
    setSuspendingAuthListeners(true);
    await new Promise((r) => setTimeout(r, 60));
    try {
      await signOutUser();
      authSessionUidRef.current = null;
      setAuthSession(null);
      showToast(
        lang === 'kn' ? 'ಲಾಗ್ ಔಟ್ ಆಗಿದೆ' : 'Signed out of customer account'
      );
    } finally {
      setSuspendingAuthListeners(false);
    }
  }, [lang, showToast]);

  const handleOwnerLogout = useCallback(async () => {
    setSuspendingAuthListeners(true);
    await new Promise((r) => setTimeout(r, 60));
    try {
      await signOutUser();
      authSessionUidRef.current = null;
      setAuthSession(null);
      setResolvedLegacyShopId(null);
      setOwnedShopDoc(null);
      setOwnedShopInventory({});
      setServerAccessDenied(null);
      clearUrlShopOverride();
      setUrlTamperState(inspectUrlForShopOverride());
      showToast(
        lang === 'kn'
          ? 'ಅಂಗಡಿ ಮಾಲೀಕ ಖಾತೆಯಿಂದ ಲಾಗ್ ಔಟ್ ಆಗಿದೆ'
          : 'Signed out of Shop Owner account'
      );
    } finally {
      setSuspendingAuthListeners(false);
    }
  }, [lang, showToast]);

  const handleReturnToOwnShop = useCallback(() => {
    clearUrlShopOverride();
    setUrlTamperState(inspectUrlForShopOverride());
    setServerAccessDenied(null);
  }, []);

  // Active customer-facing shop catalog (excludes hidden Needs Classification / Needs Review items)
  const activeShopCatalog = useMemo<Product[]>(
    () =>
      buildShopCatalog(
        activeStoreId,
        allShopsInventory[activeStoreId] ?? {}
      ).filter(isCustomerVisibleProduct),
    [activeStoreId, allShopsInventory]
  );

  const activeCatalogMap = useMemo<Record<string, Product>>(
    () => Object.fromEntries(activeShopCatalog.map((p) => [p.id, p])),
    [activeShopCatalog]
  );

  const cartCatalogMap = useMemo<Record<string, Product>>(() => {
    const list = buildShopCatalog(
      cartStoreId,
      allShopsInventory[cartStoreId] ?? {}
    );
    return Object.fromEntries(list.map((p) => [p.id, p]));
  }, [cartStoreId, allShopsInventory]);

  // Helper to resolve a product's unit config at a specific store
  const getUnitConfigForStore = useCallback(
    (product: Product, storeId: StoreId): ProductUnitConfig => {
      const inv = allShopsInventory[storeId]?.[product.id];
      return resolveUnitConfig(product, inv);
    },
    [allShopsInventory]
  );

  const getActiveUnitConfig = useCallback(
    (product: Product): ProductUnitConfig =>
      getUnitConfigForStore(product, activeStoreId),
    [getUnitConfigForStore, activeStoreId]
  );

  const getMinAlertQty = useCallback(
    (product: Product, storeId: StoreId): number => {
      const inv = allShopsInventory[storeId]?.[product.id];
      return resolveMinAlertBaseQty(product, inv);
    },
    [allShopsInventory]
  );

  // Live stock quantity resolver strictly in canonical base units (g / ml / pcs)
  const getStockQty = useCallback(
    (productId: string, storeId: StoreId): number => {
      const inv = allShopsInventory[storeId]?.[productId];
      const prod =
        activeCatalogMap[productId] ||
        cartCatalogMap[productId] ||
        PRODUCTS.find((p) => p.id === productId);
      if (!prod) {
        if (!inv || inv.deleted) return 0;
        return Math.max(0, Math.round(inv.stockBaseQty ?? inv.stockQty));
      }
      return resolveStockBaseQty(prod, storeId, inv);
    },
    [allShopsInventory, activeCatalogMap, cartCatalogMap]
  );

  // Live boolean StockMatrix across ALL registered shops (canonical base-unit aware)
  const liveStockMatrix = useMemo<StockMatrix>(() => {
    const base = buildInitialStockMatrix();
    const matrix: StockMatrix = {};

    for (const p of PRODUCTS) {
      matrix[p.id] = { ...base[p.id] };
    }

    for (const store of registeredStores) {
      const invMap = allShopsInventory[store.id] ?? {};
      for (const rec of Object.values(invMap)) {
        if (isLegacyUnpricedStub(rec)) {
          continue;
        }
        if (!matrix[rec.productId]) {
          matrix[rec.productId] = {};
        }
        const effectiveStock =
          typeof rec.stockBaseQty === 'number'
            ? rec.stockBaseQty
            : rec.stockQty;
        matrix[rec.productId][store.id] = !rec.deleted && effectiveStock > 0;
      }
    }
    return matrix;
  }, [registeredStores, allShopsInventory]);

  const activeCustomerOrdersCount = useMemo(
    () =>
      customerOrders.filter(
        (o) =>
          o.status !== 'Completed' &&
          o.status !== 'Delivered' &&
          o.status !== 'Cancelled' &&
          o.status !== 'Payment Rejected' &&
          o.status !== 'Payment Failed'
      ).length,
    [customerOrders]
  );

  // Compute real Haversine distances from customer's confirmed/detected coordinates
  // (falls back to Shivamogga reference center internally for tie-breaking only; UI never displays fake km before confirmation)
  const storeDistances = useMemo(() => {
    const refLat = userLocation?.lat ?? DEFAULT_MAP_CENTER[0];
    const refLng = userLocation?.lng ?? DEFAULT_MAP_CENTER[1];
    const map = {} as Record<StoreId, number>;
    for (const s of registeredStores) {
      map[s.id] = computeDistanceKm(refLat, refLng, s.lat, s.lng);
    }
    return map;
  }, [registeredStores, userLocation]);

  // Live per-shop maximum delivery radius (from Firestore /shops/{shopId} with store default fallback)
  const storeDeliveryRadii = useMemo(() => {
    const map = {} as Record<StoreId, number>;
    for (const s of registeredStores) {
      map[s.id] =
        shopOwnerships[s.id]?.deliveryRadiusKm ?? s.defaultDeliveryRadiusKm;
    }
    return map;
  }, [registeredStores, shopOwnerships]);

  // Live per-shop delivery availability evaluated via centralized Haversine + per-shop radius check
  const storeServiceability = useMemo(() => {
    const map = {} as Record<StoreId, ShopServiceability>;
    for (const s of registeredStores) {
      const check = checkShopDeliveryAvailability(
        s,
        userLocation,
        storeDeliveryRadii[s.id]
      );
      map[s.id] = {
        storeId: s.id,
        distanceKm: check.distanceKm ?? storeDistances[s.id],
        maxDeliveryRadiusKm: check.maxDeliveryRadiusKm,
        hasConfirmedLocation: check.hasConfirmedLocation,
        isDeliveryAvailable: check.isDeliveryAvailable,
      };
    }
    return map;
  }, [registeredStores, userLocation, storeDistances, storeDeliveryRadii]);

  const handleOpenLocationPicker = useCallback((initialCoords?: UserLocation) => {
    setLocationPickerInitialCoords(initialCoords ?? null);
    setIsLocationPickerOpen(true);
  }, []);

  // Auto-fallback to Self Pickup whenever customer's location is unconfirmed or outside the shop's delivery radius
  useEffect(() => {
    if (fulfilmentMode !== 'shop-delivery') return;
    const relevantStoreId = cart.length > 0 ? cartStoreId : activeStoreId;
    if (
      !userLocation ||
      storeServiceability[relevantStoreId]?.isDeliveryAvailable === false
    ) {
      setFulfilmentMode('self-pickup');
    }
  }, [
    fulfilmentMode,
    userLocation,
    cart.length,
    cartStoreId,
    activeStoreId,
    storeServiceability,
  ]);

  const handleSelectFulfilment = useCallback(
    (mode: FulfilmentMode, targetStoreId?: StoreId) => {
      if (mode === 'shop-delivery') {
        const checkStoreId =
          targetStoreId ?? (cart.length > 0 ? cartStoreId : activeStoreId);
        const svc = storeServiceability[checkStoreId];
        if (!userLocation || !svc?.hasConfirmedLocation) {
          showToast(
            lang === 'kn'
              ? 'ಅಂಗಡಿ ವಿತರಣೆ ಪರಿಶೀಲಿಸಲು ದಯವಿಟ್ಟು ಮೊದಲು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ'
              : 'Please select your location first to check delivery availability'
          );
          setFulfilmentMode('self-pickup');
          handleOpenLocationPicker();
          return;
        }
        if (svc.isDeliveryAvailable === false) {
          const shop =
            registeredStoreMap[checkStoreId] ??
            STORE_MAP[checkStoreId] ??
            activeStore;
          showToast(
            lang === 'kn'
              ? `ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ: ${shop.nameKn} (${svc.maxDeliveryRadiusKm} km) — ಸ್ವಯಂ ಪಿಕಪ್ ಲಭ್ಯವಿದೆ`
              : `Outside Delivery Area: ${shop.nameEn} delivers within ${svc.maxDeliveryRadiusKm} km — Self Pickup available`
          );
          setFulfilmentMode('self-pickup');
          return;
        }
      }
      setFulfilmentMode(mode);
    },
    [
      userLocation,
      cart.length,
      cartStoreId,
      activeStoreId,
      storeServiceability,
      registeredStoreMap,
      activeStore,
      lang,
      showToast,
      handleOpenLocationPicker,
    ]
  );

  const handleRequestLocation = useCallback(
    async (openPickerOnSuccess = false) => {
      setLocationError(null);
      setLocationLoading(true);
      const res = await detectCurrentGpsPosition(lang);
      setLocationLoading(false);

      if (!res.ok) {
        setLocationError(res.message);
        return;
      }

      setUserLocation(res.location);
      if (openPickerOnSuccess) {
        setLocationPickerInitialCoords(res.location);
        setIsLocationPickerOpen(true);
      } else {
        showToast(
          lang === 'kn'
            ? 'ನಿಮ್ಮ ಸ್ಥಳದ ಆಧಾರದ ಮೇಲೆ ಹತ್ತಿರದ ಅಂಗಡಿಗಳ ದೂರ ನವೀಕರಿಸಲಾಗಿದೆ'
            : 'Updated nearby shop distances from your live GPS location'
        );
      }
    },
    [lang, showToast]
  );

  // Direct Shop Catalogue Navigation
  const handleOpenShopCatalogue = (id: StoreId) => {
    setActiveStoreId(id);
    if (cart.length === 0) {
      setCartStoreId(id);
    }
    setDesiredUnavailableIds([]);
    setView('catalogue');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleGoToShops = () => {
    setView('shops');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Distinct item lines in basket
  const totalBasketCount = useMemo(
    () => cart.filter((item) => item.quantity > 0).length,
    [cart]
  );

  // Changes whenever any item is added, removed, or has its quantity updated
  const basketUpdateSignature = useMemo(
    () => cart.map((item) => `${item.productId}:${item.quantity}`).join('|'),
    [cart]
  );

  const activeStoreSubtotal = useMemo(() => {
    if (cartStoreId !== activeStoreId) return 0;
    const sum = cart.reduce((acc, c) => {
      const prod = activeCatalogMap[c.productId];
      if (!prod) return acc;
      const cfg = getUnitConfigForStore(prod, activeStoreId);
      return acc + computeLinePrice(c.quantity, prod.price, cfg);
    }, 0);
    return Math.round(sum * 100) / 100;
  }, [cart, cartStoreId, activeStoreId, activeCatalogMap, getUnitConfigForStore]);

  const handleSelectCategory = useCallback((cat: 'All' | ProductCategory) => {
    setSelectedCategory(cat);
    setSelectedSubcategory('All');
    setSelectedBrand('All');
  }, []);

  // Exact Product Identity Search (EN / KN / HI / Brand / Category / Size) + Category/Subcategory/Brand + Price Sort
  const filteredProducts = useMemo(() => {
    const searched = searchProductsByIdentity(activeShopCatalog, searchQuery);
    const byCategory =
      selectedCategory === 'All'
        ? searched
        : searched.filter((p) => p.category === selectedCategory);
    const bySubcategory =
      selectedSubcategory === 'All'
        ? byCategory
        : byCategory.filter((p) => (p.subcategory || '') === selectedSubcategory);
    const byBrand =
      selectedBrand === 'All'
        ? bySubcategory
        : bySubcategory.filter((p) => (p.brandName || '').trim() === selectedBrand);

    if (priceSort === 'default') return byBrand;

    return [...byBrand].sort((a, b) => {
      const aUnpriced = Boolean(a.priceUnavailable) || a.price <= 0;
      const bUnpriced = Boolean(b.priceUnavailable) || b.price <= 0;
      if (aUnpriced && bUnpriced) return 0;
      if (aUnpriced) return 1;
      if (bUnpriced) return -1;
      return priceSort === 'price-asc' ? a.price - b.price : b.price - a.price;
    });
  }, [
    activeShopCatalog,
    searchQuery,
    selectedCategory,
    selectedSubcategory,
    selectedBrand,
    priceSort,
  ]);

  // Single-shop cart addition using canonical minOrderBaseQty & stepBaseQty with strict stock & price guard
  const handleAddToCart = (productId: string) => {
    const prod = activeCatalogMap[productId];
    if (!prod) return;
    if (prod.priceUnavailable || prod.price <= 0) {
      showToast(
        lang === 'kn'
          ? 'ಈ ವಸ್ತು ಸದ್ಯಕ್ಕೆ ಸ್ಟಾಕ್‌ನಲ್ಲಿಲ್ಲ'
          : 'This item is currently OUT OF STOCK'
      );
      return;
    }
    const unitCfg = getUnitConfigForStore(prod, activeStoreId);
    const availQty = getStockQty(productId, activeStoreId);

    if (availQty < unitCfg.minOrderBaseQty) {
      showToast(
        lang === 'kn'
          ? 'ಈ ವಸ್ತು ಸದ್ಯಕ್ಕೆ ಸ್ಟಾಕ್‌ನಲ್ಲಿಲ್ಲ'
          : 'This item is currently out of stock'
      );
      return;
    }

    setLastOrder(null);
    if (cart.length > 0 && cartStoreId !== activeStoreId) {
      setCartStoreId(activeStoreId);
      setCart([{ productId, quantity: unitCfg.minOrderBaseQty }]);
      showToast(
        lang === 'kn'
          ? `ಬುಟ್ಟಿಯನ್ನು ${activeStore.nameKn} ಗೆ ಬದಲಿಸಲಾಗಿದೆ (ಒಂದೇ ಅಂಗಡಿ ಆರ್ಡರ್)`
          : `Started fresh basket at ${activeStore.nameEn} (orders stay with one shop)`
      );
      return;
    }

    setCartStoreId(activeStoreId);
    setCart((prev) => {
      const idx = prev.findIndex((c) => c.productId === productId);
      if (idx >= 0) {
        const nextQty = prev[idx].quantity + unitCfg.stepBaseQty;
        if (nextQty > availQty) {
          showToast(
            lang === 'kn'
              ? `ಗರಿಷ್ಠ ಲಭ್ಯವಿರುವ ಸ್ಟಾಕ್ (${formatBaseQty(availQty, unitCfg, lang)}) ತಲುಪಿದೆ`
              : `Maximum available stock (${formatBaseQty(availQty, unitCfg, lang)}) reached`
          );
          return prev;
        }
        const next = [...prev];
        next[idx] = { ...next[idx], quantity: nextQty };
        return next;
      }
      return [...prev, { productId, quantity: unitCfg.minOrderBaseQty }];
    });
  };

  const handleUpdateCartQty = (productId: string, deltaBaseQty: number) => {
    const targetStore = cartStoreId;
    const prod = cartCatalogMap[productId] || activeCatalogMap[productId];
    if (!prod) return;
    const unitCfg = getUnitConfigForStore(prod, targetStore);
    const availQty = getStockQty(productId, targetStore);

    setCart((prev) =>
      prev
        .map((item) => {
          if (item.productId !== productId) return item;
          const nextQty = item.quantity + deltaBaseQty;
          if (deltaBaseQty < 0 && nextQty < unitCfg.minOrderBaseQty) {
            return { ...item, quantity: 0 };
          }
          if (deltaBaseQty > 0 && nextQty > availQty) {
            showToast(
              lang === 'kn'
                ? `ಕೇವಲ ${formatBaseQty(availQty, unitCfg, lang)} ಸ್ಟಾಕ್‌ನಲ್ಲಿ ಲಭ್ಯವಿದೆ`
                : `Only ${formatBaseQty(availQty, unitCfg, lang)} available in stock`
            );
            return item;
          }
          return { ...item, quantity: nextQty };
        })
        .filter((item) => item.quantity > 0)
    );
  };

  // Used by ChithaModal (strict single-shop addition in canonical base units with stock cap)
  const handleAddItemsFromChitha = (
    targetStoreId: StoreId,
    items: { productId: string; quantity: number }[],
    switchStoreAndReplace = false
  ) => {
    if (items.length === 0) return;
    setLastOrder(null);
    setActiveStoreId(targetStoreId);
    setView('catalogue');

    const shouldReplace =
      switchStoreAndReplace || (cart.length > 0 && cartStoreId !== targetStoreId);

    const targetCatalog = buildShopCatalog(
      targetStoreId,
      allShopsInventory[targetStoreId] ?? {}
    );
    const targetMap = Object.fromEntries(targetCatalog.map((p) => [p.id, p]));

    setCartStoreId(targetStoreId);
    setCart((prev) => {
      const base = shouldReplace ? [] : [...prev];
      for (const add of items) {
        const prod = targetMap[add.productId];
        if (!prod || prod.priceUnavailable || prod.price <= 0) continue;
        const unitCfg = getUnitConfigForStore(prod, targetStoreId);
        const availQty = getStockQty(add.productId, targetStoreId);
        if (availQty < unitCfg.minOrderBaseQty) continue;

        const idx = base.findIndex((c) => c.productId === add.productId);
        if (idx >= 0) {
          const snapped = snapToValidStep(
            base[idx].quantity + add.quantity,
            unitCfg,
            availQty
          );
          if (snapped > 0) {
            base[idx] = { ...base[idx], quantity: snapped };
          }
        } else {
          const snapped = snapToValidStep(add.quantity, unitCfg, availQty);
          if (snapped > 0) {
            base.push({ productId: add.productId, quantity: snapped });
          }
        }
      }
      return base;
    });

    setDesiredUnavailableIds([]);
    const store =
      registeredStoreMap[targetStoreId] ??
      STORE_MAP[targetStoreId] ??
      activeStore;
    showToast(
      lang === 'kn'
        ? `${store.nameKn} ಬುಟ್ಟಿಗೆ ${items.length} ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಲಾಗಿದೆ`
        : `Added ${items.length} item${items.length > 1 ? 's' : ''} to ${store.nameEn} cart`
    );
  };

  // Switch entire basket to a nearby shop that can fulfil 100% of items & quantities
  const handleSwitchEntireBasketToShop = (
    targetStoreId: StoreId,
    includeProductIds: string[] = []
  ) => {
    const targetCatalog = buildShopCatalog(
      targetStoreId,
      allShopsInventory[targetStoreId] ?? {}
    );
    const targetMap = Object.fromEntries(targetCatalog.map((p) => [p.id, p]));

    const requiredItems: CartItem[] = cart
      .filter((c) => c.quantity > 0)
      .map((c) => ({ ...c }));

    for (const pid of includeProductIds) {
      if (requiredItems.some((c) => c.productId === pid)) continue;
      const prod =
        targetMap[pid] ||
        activeCatalogMap[pid] ||
        cartCatalogMap[pid] ||
        PRODUCTS.find((p) => p.id === pid);
      const minQty = prod ? deriveDefaultUnitConfig(prod).minOrderBaseQty : 1;
      requiredItems.push({ productId: pid, quantity: minQty });
    }

    const allAvailableInFull = requiredItems.every((req) => {
      const prod = targetMap[req.productId];
      if (!prod || prod.priceUnavailable || prod.price <= 0) return false;
      const cap = getStockQty(req.productId, targetStoreId);
      return cap >= req.quantity;
    });

    if (!allAvailableInFull) {
      // Preserve original basket safely & route through Smart Basket Fulfillment review
      if (includeProductIds.length > 0) {
        setTempMissingItems((prev) => {
          const next = [...prev];
          for (const pid of includeProductIds) {
            if (
              cart.some((c) => c.productId === pid && c.quantity > 0) ||
              next.some((c) => c.productId === pid)
            ) {
              continue;
            }
            const prod =
              activeCatalogMap[pid] ||
              cartCatalogMap[pid] ||
              PRODUCTS.find((p) => p.id === pid);
            const minQty = prod
              ? deriveDefaultUnitConfig(prod).minOrderBaseQty
              : 1;
            next.push({ productId: pid, quantity: minQty });
          }
          return next;
        });
      }
      setSmartBasketInitialStep('matches');
      setSmartBasketInitialQuery('');
      setIsSmartBasketOpen(true);
      showToast(
        lang === 'kn'
          ? 'ನಿಮ್ಮ ಮೂಲ ಬುಟ್ಟಿಯನ್ನು ಉಳಿಸಲಾಗಿದೆ — ಎಲ್ಲಾ ವಸ್ತುಗಳಿರುವ ತೆರೆದ ಅಂಗಡಿಯನ್ನು ಪರಿಶೀಲಿಸಿ'
          : 'Original basket preserved — review single-shop availability in Smart Basket Fulfillment'
      );
      return;
    }

    setLastOrder(null);
    setGroceryListExclusionNotice(null);
    setCartStoreId(targetStoreId);
    setActiveStoreId(targetStoreId);
    setView('catalogue');

    setCart(
      requiredItems.map((c) => {
        const prod = targetMap[c.productId]!;
        const unitCfg = getUnitConfigForStore(prod, targetStoreId);
        const cap = getStockQty(c.productId, targetStoreId);
        return {
          ...c,
          quantity: snapToValidStep(c.quantity, unitCfg, cap),
        };
      })
    );

    setTempMissingItems([]);
    setDesiredUnavailableIds([]);
    const dest =
      registeredStoreMap[targetStoreId] ??
      STORE_MAP[targetStoreId] ??
      activeStore;
    showToast(
      lang === 'kn'
        ? `ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು ${dest.nameKn} ಗೆ ಬದಲಿಸಲಾಗಿದೆ`
        : `Switched your entire basket to ${dest.nameEn}`
    );
  };

  // Open Smart Single-Store Basket Fulfillment modal (optionally pre-seeding an unavailable product)
  const handleOpenSmartBasketFulfillment = useCallback(
    (opts?: {
      step?: 'browse' | 'matches';
      prefillQuery?: string;
      addProductId?: string;
    }) => {
      if (opts?.addProductId) {
        const pid = opts.addProductId;
        const prod =
          activeCatalogMap[pid] ||
          cartCatalogMap[pid] ||
          PRODUCTS.find((p) => p.id === pid);
        const minQty = prod
          ? deriveDefaultUnitConfig(prod).minOrderBaseQty
          : 1;
        setTempMissingItems((prev) =>
          prev.some((i) => i.productId === pid)
            ? prev
            : [...prev, { productId: pid, quantity: minQty }]
        );
      }
      setSmartBasketInitialStep(opts?.step ?? 'browse');
      setSmartBasketInitialQuery(opts?.prefillQuery ?? '');
      setIsSmartBasketOpen(true);
    },
    [activeCatalogMap, cartCatalogMap]
  );

  // Atomic verified transfer of the complete combined basket to ONE OPEN shop (never splits orders)
  const handleConfirmSmartBasketTransfer = useCallback(
    ({
      targetStoreId,
      combinedItems,
    }: {
      targetStoreId: StoreId;
      combinedItems: CartItem[];
      revalidation: LiveShopBasketRevalidation;
    }) => {
      if (combinedItems.length === 0) return;
      setLastOrder(null);
      setCartStoreId(targetStoreId);
      setActiveStoreId(targetStoreId);
      setCart(combinedItems.map((c) => ({ ...c })));
      setTempMissingItems([]);
      setDesiredUnavailableIds([]);
      setGroceryListExclusionNotice(null);
      setIsSmartBasketOpen(false);
      setView('catalogue');
      setIsBasketOpen(true);

      const dest =
        registeredStoreMap[targetStoreId] ??
        STORE_MAP[targetStoreId] ??
        activeStore;
      showToast(
        lang === 'kn'
          ? `ಸಂಪೂರ್ಣ ಬುಟ್ಟಿಯನ್ನು (${combinedItems.length} ವಸ್ತುಗಳು) ${dest.nameKn} ಗೆ ವರ್ಗಾಯಿಸಲಾಗಿದೆ — ಒಂದೇ ಅಂಗಡಿ ಚೆಕ್‌ಔಟ್‌ಗೆ ಸಿದ್ಧ`
          : `Transferred entire basket (${combinedItems.length} items) to ${dest.nameEn} — ready for single-shop checkout`
      );
    },
    [registeredStoreMap, activeStore, lang, showToast]
  );

  // Proceed with available items from Chitha grocery list (auto-excludes unavailable items and opens pre-payment checkout summary)
  const handleProceedWithAvailableFromChitha = useCallback(
    ({
      storeId,
      availableItems,
      report,
    }: {
      storeId: StoreId;
      availableItems: { productId: string; quantity: number }[];
      report: GroceryListAvailabilityReport;
    }) => {
      if (availableItems.length === 0) return;
      setLastOrder(null);
      setActiveStoreId(storeId);
      setCartStoreId(storeId);

      const targetCatalog = buildShopCatalog(
        storeId,
        allShopsInventory[storeId] ?? {}
      );
      const targetMap = Object.fromEntries(targetCatalog.map((p) => [p.id, p]));
      const excludedProductIds = new Set(
        report.excludedItems
          .map((e) => e.productId)
          .filter((id): id is string => Boolean(id))
      );

      setCart((prev) => {
        const shouldReplace = cartStoreId !== storeId;
        const base = shouldReplace
          ? []
          : prev.filter((c) => !excludedProductIds.has(c.productId));

        for (const add of availableItems) {
          const prod = targetMap[add.productId];
          if (!prod || prod.priceUnavailable || prod.price <= 0) continue;
          const unitCfg = getUnitConfigForStore(prod, storeId);
          const availQty = getStockQty(add.productId, storeId);
          if (availQty < unitCfg.minOrderBaseQty) continue;

          const idx = base.findIndex((c) => c.productId === add.productId);
          if (idx >= 0) {
            const snapped = snapToValidStep(add.quantity, unitCfg, availQty);
            if (snapped > 0) {
              base[idx] = { ...base[idx], quantity: snapped };
            }
          } else {
            const snapped = snapToValidStep(add.quantity, unitCfg, availQty);
            if (snapped > 0) {
              base.push({ productId: add.productId, quantity: snapped });
            }
          }
        }
        return base;
      });

      if (report.excludedItems.length > 0) {
        setGroceryListExclusionNotice({
          storeId,
          excludedItems: report.excludedItems.map((ex) => {
            const topAlt = ex.nearbySuggestions[0];
            return {
              uid: ex.uid,
              productId: ex.productId,
              nameEn: ex.displayNameEn,
              nameKn: ex.displayNameKn,
              requestedLabel: ex.requestedLabel,
              status:
                ex.status === 'available-nearby'
                  ? 'available-nearby'
                  : 'unavailable-everywhere',
              reasonEn: ex.unavailableReasonEn,
              reasonKn: ex.unavailableReasonKn,
              nearbyShopNameEn: topAlt?.store.nameEn,
              nearbyShopNameKn: topAlt?.store.nameKn,
              nearbyDistanceKm: topAlt?.distanceKm,
            };
          }),
          completeAlternativeShopId: report.completeAlternativeShop?.id ?? null,
          completeAlternativeShopNameEn: report.completeAlternativeShop?.nameEn,
          completeAlternativeShopNameKn: report.completeAlternativeShop?.nameKn,
          completeAlternativeDistanceKm: report.completeAlternativeShop
            ? storeDistances[report.completeAlternativeShop.id]
            : undefined,
        });
      } else {
        setGroceryListExclusionNotice(null);
      }

      setDesiredUnavailableIds([]);
      setView('catalogue');
      setIsBasketOpen(true);

      const dest =
        registeredStoreMap[storeId] ?? STORE_MAP[storeId] ?? activeStore;
      showToast(
        report.excludedItems.length > 0
          ? lang === 'kn'
            ? `${dest.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿರುವ ${availableItems.length} ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಲಾಗಿದೆ (${report.excludedItems.length} ಹೊರಗಿಡಲಾಗಿದೆ)`
            : `Proceeding with ${availableItems.length} available item(s) at ${dest.nameEn} (${report.excludedItems.length} excluded)`
          : lang === 'kn'
            ? `${dest.nameKn} ಬುಟ್ಟಿಗೆ ${availableItems.length} ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಲಾಗಿದೆ`
            : `Added ${availableItems.length} available item(s) to ${dest.nameEn} checkout`
      );
    },
    [
      allShopsInventory,
      cartStoreId,
      getUnitConfigForStore,
      getStockQty,
      storeDistances,
      registeredStoreMap,
      activeStore,
      lang,
      showToast,
    ]
  );

  // Proceed with available items from Smart Single-Store Basket Fulfillment
  const handleProceedWithAvailableFromSmartBasket = useCallback(
    ({
      storeId,
      availableItems,
      excludedItems,
      nearbySuggestionsByProductId,
    }: {
      storeId: StoreId;
      availableItems: CartItem[];
      excludedItems: SingleShopItemStatus[];
      nearbySuggestionsByProductId: Record<
        string,
        { store: StoreInfo; distanceKm: number; lineTotal: number; isOpen: boolean } | null
      >;
    }) => {
      if (availableItems.length === 0) return;
      setLastOrder(null);
      setCartStoreId(storeId);
      setActiveStoreId(storeId);
      setCart(availableItems.map((c) => ({ ...c })));
      setTempMissingItems([]);
      setDesiredUnavailableIds([]);
      setIsSmartBasketOpen(false);

      if (excludedItems.length > 0) {
        setGroceryListExclusionNotice({
          storeId,
          excludedItems: excludedItems.map((ex) => {
            const topAlt = nearbySuggestionsByProductId[ex.productId] ?? null;
            return {
              uid: `smart-${ex.productId}`,
              productId: ex.productId,
              nameEn: ex.nameEn,
              nameKn: ex.nameKn,
              requestedLabel: ex.quantityLabel,
              status: topAlt ? 'available-nearby' : 'unavailable-everywhere',
              reasonEn: topAlt
                ? `Available nearby at ${topAlt.store.nameEn} (${topAlt.distanceKm} km)`
                : 'Out of Stock – Not Available Nearby',
              reasonKn: topAlt
                ? `ಹತ್ತಿರದ ಅಂಗಡಿ: ${topAlt.store.nameKn} (${topAlt.distanceKm} km)`
                : 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ',
              nearbyShopNameEn: topAlt?.store.nameEn,
              nearbyShopNameKn: topAlt?.store.nameKn,
              nearbyDistanceKm: topAlt?.distanceKm,
            };
          }),
        });
      } else {
        setGroceryListExclusionNotice(null);
      }

      setView('catalogue');
      setIsBasketOpen(true);

      const dest =
        registeredStoreMap[storeId] ?? STORE_MAP[storeId] ?? activeStore;
      showToast(
        lang === 'kn'
          ? `${dest.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿರುವ ${availableItems.length} ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಲಾಗಿದೆ`
          : `Proceeding with ${availableItems.length} available item(s) at ${dest.nameEn}`
      );
    },
    [registeredStoreMap, activeStore, lang, showToast]
  );

  // Strip unavailable cart items automatically while preserving pre-payment exclusion breakdown
  const handleRemoveUnavailableCartItems = useCallback(
    (
      productIds: string[],
      excludedSummaries?: GroceryListExcludedSummaryItem[]
    ) => {
      const idSet = new Set(productIds);
      setCart((prev) => prev.filter((item) => !idSet.has(item.productId)));
      if (excludedSummaries && excludedSummaries.length > 0) {
        setGroceryListExclusionNotice((prev) => {
          const existing =
            prev && prev.storeId === cartStoreId ? prev.excludedItems : [];
          const merged = [...existing];
          for (const ex of excludedSummaries) {
            const dup = merged.some(
              (m) =>
                (ex.productId && m.productId === ex.productId) ||
                m.uid === ex.uid
            );
            if (!dup) merged.push(ex);
          }
          return { storeId: cartStoreId, excludedItems: merged };
        });
      }
      showToast(
        lang === 'kn'
          ? 'ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳನ್ನು ಹೊರಗಿಡಲಾಗಿದೆ — ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ'
          : 'Unavailable items excluded — proceeding with available items'
      );
    },
    [cartStoreId, lang, showToast]
  );

  const handleCancelGroceryOrder = useCallback(() => {
    setCart([]);
    setTempMissingItems([]);
    setDesiredUnavailableIds([]);
    setGroceryListExclusionNotice(null);
    setIsBasketOpen(false);
    setIsChithaOpen(false);
    setIsSmartBasketOpen(false);
    showToast(lang === 'kn' ? 'ಆರ್ಡರ್ ರದ್ದುಗೊಳಿಸಲಾಗಿದೆ' : 'Order cancelled');
  }, [lang, showToast]);

  const handleToggleDesiredUnavailable = (productId: string) => {
    setDesiredUnavailableIds((prev) =>
      prev.includes(productId)
        ? prev.filter((id) => id !== productId)
        : [...prev, productId]
    );
  };

  const handlePlaceOrder = (order: PlacedOrder) => {
    setLastOrder(order);
    setCart([]);
    setDesiredUnavailableIds([]);
    setTempMissingItems([]);
    setGroceryListExclusionNotice(null);
    if (order.paymentMethod === 'UPI' && order.paymentStatus === 'Awaiting Verification') {
      showToast(
        lang === 'kn'
          ? `ಆರ್ಡರ್ ${order.orderNumber} UPI ಪಾವತಿ ಸಲ್ಲಿಸಲಾಗಿದೆ — ಪರಿಶೀಲನೆ ಬಾಕಿಯಿದೆ`
          : `Payment submitted for Order ${order.orderNumber} (Awaiting Verification)`
      );
    } else {
      showToast(
        lang === 'kn'
          ? `ಆರ್ಡರ್ ${order.orderNumber} ದೃಢಪಟ್ಟಿದೆ (ನಗದು - COD)!`
          : `Order ${order.orderNumber} confirmed (Cash on Delivery)!`
      );
    }
  };

  const handleSearchChange = (q: string) => {
    setSearchQuery(q);
    if (q.trim() && view === 'shops') {
      setView('catalogue');
    }
  };

  const handleVoiceListDetected = (transcript: string) => {
    setPendingVoiceTranscript(transcript);
    setIsChithaOpen(true);
  };

  const gmpQuotaBanner = gmpQuotaExceeded ? (
    <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
      <span>
        Google Maps Platform quota reached. If you are the app owner, visit{' '}
        <a
          href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
          target="_blank"
          rel="noopener noreferrer"
          className="underline font-semibold text-amber-950 hover:text-amber-800"
        >
          maps developer site
        </a>{' '}
        for instructions to update your account.
      </span>
    </div>
  ) : null;

  const customerProfile: CustomerProfile | null =
    authSession?.role === 'customer'
      ? authSession.customer ?? {
          customerId: authSession.account.uid,
          email: authSession.account.email,
          name: authSession.account.name,
          mobile: authSession.account.phone ?? '',
          address: authSession.account.address ?? '',
        }
      : null;

  const cartStoreServiceabilityResolved: ShopServiceability =
    storeServiceability[cartStoreId] ?? {
      storeId: cartStoreId,
      distanceKm: storeDistances[cartStoreId] ?? 0,
      maxDeliveryRadiusKm: storeDeliveryRadii[cartStoreId] ?? 4,
      hasConfirmedLocation: Boolean(userLocation),
      isDeliveryAvailable: userLocation ? true : null,
    };

  const gmpStatusValue = useMemo(
    () => ({
      hasApiKey: Boolean(mapsApiKey),
      authFailed: gmpAuthFailed,
      quotaExceeded: gmpQuotaExceeded,
      canUseGoogleMaps:
        Boolean(mapsApiKey) && !gmpAuthFailed && !gmpQuotaExceeded,
      configLoaded: mapsConfigLoaded,
    }),
    [mapsApiKey, gmpAuthFailed, gmpQuotaExceeded, mapsConfigLoaded]
  );

  const appTree = (
    <>
      {gmpQuotaBanner}

      {/* ── 0. INITIAL AUTH SESSION CHECK ── */}
      {authInitializing ? (
        <div className="min-h-screen bg-[#FCFBF7] flex flex-col items-center justify-center p-6 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#EAF5EE] border border-[#236B48]/20 flex items-center justify-center mb-3">
            <Store className="w-6 h-6 text-[#236B48]" />
          </div>
          <div className="flex items-center gap-2 text-sm font-medium text-[#5F645E]">
            <Loader2 className="w-4 h-4 animate-spin text-[#236B48]" />
            <span>Loading KiranaSetu...</span>
          </div>
        </div>
      ) : !authSession ? (
        /* ── 1. EMAIL & PASSWORD LOGIN / REGISTRATION / FORGOT PASSWORD SCREEN ── */
        <Suspense
          fallback={
            <div className="min-h-screen bg-[#FCFBF7] flex flex-col items-center justify-center p-6 text-center">
              <div className="flex items-center gap-2 text-sm font-medium text-[#5F645E]">
                <Loader2 className="w-4 h-4 animate-spin text-[#236B48]" />
                <span>Loading sign in...</span>
              </div>
            </div>
          }
        >
          <LoginPage
            lang={lang}
            onToggleLang={() => setLang((prev) => (prev === 'en' ? 'kn' : 'en'))}
            onAuthenticated={({
              user: signedUser,
              account,
              customerProfile: custProf,
            }) => {
              authSessionUidRef.current = signedUser.uid;
              setUser(signedUser);
              setAuthSession({
                role: account.role,
                account,
                customer: custProf,
              });
              if (
                account.role === 'customer' &&
                typeof custProf?.lat === 'number' &&
                typeof custProf?.lng === 'number'
              ) {
                setUserLocation({ lat: custProf.lat, lng: custProf.lng });
              }
              setView('shops');
              showToast(
                lang === 'kn'
                  ? `ಸ್ವಾಗತ, ${account.name}!`
                  : `Welcome, ${account.name}!`
              );
            }}
          />
        </Suspense>
      ) : authSession.role === 'owner' ? (
        /* ── 2. DEDICATED SHOP OWNER DASHBOARD (Strictly Isolated from Customer Storefront & Other Shops) ── */
        <div className="min-h-screen bg-[#FCFBF7] text-[#1F241F]">
          <Suspense
            fallback={
              <div className="min-h-screen bg-[#FCFBF7] flex flex-col items-center justify-center p-6 text-center">
                <div className="flex items-center gap-2 text-sm font-medium text-[#5F645E]">
                  <Loader2 className="w-4 h-4 animate-spin text-[#236B48]" />
                  <span>Loading Shop Owner Portal...</span>
                </div>
              </div>
            }
          >
            <ShopOwnerPortal
              isOpen={true}
              fullPageMode={true}
              onClose={() => {}}
              lang={lang}
              user={user}
              ownerAccount={authSession.account}
              onSignOut={handleOwnerLogout}
              ownedShopDoc={ownedShopDoc}
              ownedShopId={ownedShopId}
              onShopClaimed={(sid) => {
                setServerAccessDenied(null);
                setResolvedLegacyShopId(sid);
                setAuthSession((prev) =>
                  prev && prev.role === 'owner'
                    ? {
                        ...prev,
                        account: { ...prev.account, shopId: sid },
                      }
                    : prev
                );
              }}
              urlAccessForbidden={urlAccessForbidden}
              onReturnToOwnShop={handleReturnToOwnShop}
              shopInventory={ownedShopInventory}
              shopCosts={ownedShopCosts}
              shopOrders={ownedShopOrders}
              onNotify={showToast}
            />
          </Suspense>

          {toastMsg && (
            <div
              role="status"
              aria-live="polite"
              className="fixed top-20 right-4 z-50 flex items-center gap-2 rounded-full border border-[#CEE6D7] bg-white px-4 py-2.5 text-xs font-semibold text-[#1F241F] shadow-[0_10px_28px_-10px_rgba(31,36,31,0.2)]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#236B48]" />
              <span>{toastMsg}</span>
            </div>
          )}
        </div>
      ) : (
        /* ── 3. CUSTOMER EXPERIENCE (Exact Preserved KiranaSetu Homepage & Storefronts; Zero Owner Access) ── */
        <div id="top" className="min-h-screen bg-[#FCFBF7] text-[#1F241F]">
        {/* Sticky Frosted Top Navbar (Exact Preserved Theme; Customer Role Only) */}
      <Navbar
        lang={lang}
        onToggleLang={() => setLang((prev) => (prev === 'en' ? 'kn' : 'en'))}
        activeStore={activeStore}
        view={view}
        onGoToShops={handleGoToShops}
        onOpenShopPortal={() => handleOpenShopCatalogue(activeStoreId)}
        searchQuery={searchQuery}
        onSearchChange={handleSearchChange}
        onVoiceListDetected={handleVoiceListDetected}
        onOpenChitha={() => setIsChithaOpen(true)}
        onOpenCustomerOrders={() => setIsCustomerOrdersOpen(true)}
        activeOrdersCount={activeCustomerOrdersCount}
        totalBasketCount={totalBasketCount}
        basketUpdateSignature={basketUpdateSignature}
        onOpenBasket={() => setIsBasketOpen(true)}
        customerProfile={customerProfile!}
        activeSavedAddress={activeSavedAddress}
        hasConfirmedLocation={Boolean(userLocation)}
        onOpenLocationPicker={() => handleOpenLocationPicker()}
        onOpenProfile={() => setIsProfileOpen(true)}
        onLogout={() => void handleCustomerLogout()}
      />

      {/* Direct Shop Navigation Views */}
      <main>
        {view === 'shops' ? (
          <>
            {/* Blinkit/Zepto-Style Non-Blocking Location Detection & Address Strip */}
            {!activeSavedAddress && !locationPromptDismissed && (
              <section
                aria-label="Delivery Location Detection"
                className="mx-auto max-w-7xl px-4 pt-5 sm:px-6 lg:px-8"
              >
                <div className="rounded-2xl border border-[#CEE6D7] bg-[#F4FAF6] px-4 py-3.5 shadow-[0_2px_10px_-6px_rgba(35,107,72,0.16)]">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-start gap-3 min-w-0">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#236B48] text-white">
                        <MapPin className="h-5 w-5" />
                      </span>
                      <div className="min-w-0">
                        <h2 className="font-display text-base font-semibold text-[#1F241F]">
                          {lang === 'kn'
                            ? 'ನಿಮ್ಮ ವಿತರಣಾ ಸ್ಥಳವನ್ನು ದೃಢೀಕರಿಸಿ'
                            : 'Where should your neighborhood Kirana deliver?'}
                        </h2>
                        <p className="mt-0.5 text-xs text-[#4D5E54]">
                          {lang === 'kn'
                            ? 'ನಿಖರ ಅಂಗಡಿ ದೂರ ಮತ್ತು ತ್ವರಿತ ಚೆಕ್‌ಔಟ್‌ಗಾಗಿ ನಿಮ್ಮ ಪ್ರಸ್ತುತ ಸ್ಥಳವನ್ನು ಗುರುತಿಸಿ ಅಥವಾ ವಿಳಾಸವನ್ನು ಉಳಿಸಿ.'
                            : 'Detect your live GPS location or pin your doorstep on Google Maps to see exact distances to registered Kirana stores.'}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleRequestLocation(true)}
                        disabled={locationLoading}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#236B48] px-4 py-2.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#1B5539] disabled:opacity-60 whitespace-nowrap cursor-pointer"
                      >
                        {locationLoading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Crosshair className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {locationLoading
                            ? lang === 'kn'
                              ? 'ಸ್ಥಳ ಹುಡುಕಲಾಗುತ್ತಿದೆ...'
                              : 'Detecting Location...'
                            : lang === 'kn'
                              ? 'ನನ್ನ ಪ್ರಸ್ತುತ ಸ್ಥಳ ಬಳಸಿ'
                              : 'Use My Current Location'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleOpenLocationPicker()}
                        className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#C7DFD0] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#1F241F] transition-colors hover:bg-[#FCFBF7] whitespace-nowrap cursor-pointer"
                      >
                        <Navigation className="h-3.5 w-3.5 text-[#236B48]" />
                        <span>
                          {lang === 'kn'
                            ? 'ವಿಳಾಸ ಕೈಯಾರೆ ಆಯ್ಕೆಮಾಡಿ'
                            : 'Select Manually'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setLocationPromptDismissed(true)}
                        aria-label="Dismiss location banner"
                        className="rounded-lg p-1.5 text-[#5F645E] hover:bg-[#E4F0E9] hover:text-[#1F241F] cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  {locationError && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F2D4C8] bg-[#FDF0EB] px-3 py-2 text-xs text-[#8E3519]">
                      <span className="flex items-center gap-1.5">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#B84A27]" />
                        <span>{locationError}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleOpenLocationPicker()}
                        className="font-semibold underline hover:text-[#66230E] cursor-pointer"
                      >
                        {lang === 'kn' ? 'ಕೈಯಾರೆ ನಮೂದಿಸಿ' : 'Enter Manually'}
                      </button>
                    </div>
                  )}
                </div>
              </section>
            )}

            {/* 4-Column Pastel Postcard Storefront Cards (Exact Preserved Design + Dynamic Registered Shops) */}
            <StorefrontGrid
              lang={lang}
              activeStoreId={activeStoreId}
              cartStoreId={cartStoreId}
              totalBasketCount={totalBasketCount}
              storeDistances={storeDistances}
              storeDeliveryRadii={storeDeliveryRadii}
              storeServiceability={storeServiceability}
              shopOwnerships={shopOwnerships}
              registeredStores={registeredStores}
              hasConfirmedLocation={Boolean(userLocation)}
              onSelectStore={handleOpenShopCatalogue}
              onOpenLocationPicker={() => handleOpenLocationPicker()}
            />

            {/* Interactive Google Maps Nearby Kirana Locator */}
            <Suspense
              fallback={
                <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
                  <div className="flex items-center justify-center gap-2 rounded-2xl border border-[#E8E2D5] bg-white py-16 text-xs font-medium text-[#5F645E]">
                    <Loader2 className="h-4 w-4 animate-spin text-[#236B48]" />
                    <span>Loading nearby shops map...</span>
                  </div>
                </section>
              }
            >
              <NearbyShopsMap
                lang={lang}
                activeStoreId={activeStoreId}
                userLocation={userLocation}
                activeSavedAddress={activeSavedAddress}
                locationLoading={locationLoading}
                locationError={locationError}
                onRequestLocation={() => void handleRequestLocation(false)}
                onOpenLocationPicker={handleOpenLocationPicker}
                storeDistances={storeDistances}
                storeDeliveryRadii={storeDeliveryRadii}
                shopOwnerships={shopOwnerships}
                registeredStores={registeredStores}
                onOpenShopCatalogue={handleOpenShopCatalogue}
              />
            </Suspense>
          </>
        ) : (
          <>
            {/* Selected Shop Courtyard Banner + Clear Back to Nearby Shops */}
            <CourtyardBanner
              lang={lang}
              activeStore={activeStore}
              ownershipDoc={shopOwnerships[activeStore.id]}
              distanceKm={storeDistances[activeStore.id]}
              hasConfirmedLocation={Boolean(userLocation)}
              onOpenLocationPicker={() => handleOpenLocationPicker()}
              activeStoreSubtotal={activeStoreSubtotal}
              onBackToShops={handleGoToShops}
            />

            {/* Selected Shop Product Catalogue Only */}
            <Suspense
              fallback={
                <div className="mx-auto max-w-7xl px-4 py-12 text-center text-xs text-[#5F645E]">
                  <Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin text-[#236B48]" />
                  <span>Loading shop catalogue...</span>
                </div>
              }
            >
              <ProductGrid
                lang={lang}
                activeStore={activeStore}
                cartStoreId={cartStoreId}
                allShopProducts={activeShopCatalog}
                products={filteredProducts}
                catalogMap={activeCatalogMap}
                selectedCategory={selectedCategory}
                onSelectCategory={handleSelectCategory}
                selectedSubcategory={selectedSubcategory}
                onSelectSubcategory={setSelectedSubcategory}
                selectedBrand={selectedBrand}
                onSelectBrand={setSelectedBrand}
                priceSort={priceSort}
                onPriceSortChange={setPriceSort}
                stockMatrix={liveStockMatrix}
                getStockQty={getStockQty}
                getUnitConfig={getActiveUnitConfig}
                getMinAlertQty={getMinAlertQty}
                storeDistances={storeDistances}
                cart={cart}
                desiredUnavailableIds={desiredUnavailableIds}
                onToggleDesiredUnavailable={handleToggleDesiredUnavailable}
                onClearDesiredUnavailable={() => setDesiredUnavailableIds([])}
                onAddToCart={handleAddToCart}
                onUpdateCartQty={handleUpdateCartQty}
                onSwitchEntireBasketToShop={handleSwitchEntireBasketToShop}
                onResetFilters={() => {
                  setSearchQuery('');
                  setSelectedCategory('All');
                  setSelectedSubcategory('All');
                  setSelectedBrand('All');
                  setPriceSort('default');
                }}
                searchQuery={searchQuery}
                onSearchChange={setSearchQuery}
                registeredStores={registeredStores}
                tempMissingCount={tempMissingItems.length}
                onOpenSmartBasketFulfillment={handleOpenSmartBasketFulfillment}
              />
            </Suspense>
          </>
        )}
      </main>

      {/* Voice Typing + Upload Image / Camera OCR Chitha Modal */}
      {isChithaOpen && (
        <Suspense fallback={null}>
          <ChithaModal
            isOpen={isChithaOpen}
            onClose={() => setIsChithaOpen(false)}
            lang={lang}
            activeStore={activeStore}
            catalog={activeShopCatalog}
            stockMatrix={liveStockMatrix}
            getStockQty={getStockQty}
            getUnitConfig={getActiveUnitConfig}
            storeDistances={storeDistances}
            registeredStores={registeredStores}
            allShopsInventory={allShopsInventory}
            shopOwnerships={shopOwnerships}
            initialTranscript={pendingVoiceTranscript}
            onClearInitialTranscript={() => setPendingVoiceTranscript('')}
            onAddItemsToStore={handleAddItemsFromChitha}
            onProceedWithAvailableItems={handleProceedWithAvailableFromChitha}
            onCancelGroceryOrder={handleCancelGroceryOrder}
          />
        </Suspense>
      )}

      {/* Smart Single-Store Basket Fulfillment Modal (Cross-Shop Catalog + Single OPEN Shop Transfer) */}
      {isSmartBasketOpen && (
        <Suspense fallback={null}>
          <SmartBasketFulfillmentModal
            isOpen={isSmartBasketOpen}
            onClose={() => setIsSmartBasketOpen(false)}
            lang={lang}
            activeStore={activeStore}
            cartStoreId={cartStoreId}
            originalCart={cart}
            tempMissingItems={tempMissingItems}
            onChangeTempMissingItems={setTempMissingItems}
            onUpdateOriginalCartQty={handleUpdateCartQty}
            registeredStores={registeredStores}
            allShopsInventory={allShopsInventory}
            shopOwnerships={shopOwnerships}
            storeDistances={storeDistances}
            storeDeliveryRadii={storeDeliveryRadii}
            userLocation={userLocation}
            initialStep={smartBasketInitialStep}
            initialSearchQuery={smartBasketInitialQuery}
            onConfirmTransferBasket={handleConfirmSmartBasketTransfer}
            onProceedWithAvailableItems={
              handleProceedWithAvailableFromSmartBasket
            }
            onCancelOrder={handleCancelGroceryOrder}
          />
        </Suspense>
      )}

      {/* Single-Shop Floating Bottom Basket Bar & Slide-Over Drawer */}
      {(cart.length > 0 || Boolean(lastOrder) || isBasketOpen) && (
        <Suspense fallback={null}>
          <BasketBarAndDrawer
            lang={lang}
            cartStoreId={cartStoreId}
            cart={cart}
            catalogMap={cartCatalogMap}
            stockMatrix={liveStockMatrix}
            getStockQty={getStockQty}
            getUnitConfigForStore={getUnitConfigForStore}
            storeDistances={storeDistances}
            hasConfirmedLocation={Boolean(userLocation)}
            cartStoreServiceability={cartStoreServiceabilityResolved}
            cartStoreOwnership={shopOwnerships[cartStoreId]}
            fulfilmentMode={fulfilmentMode}
            onSelectFulfilment={(mode) => handleSelectFulfilment(mode, cartStoreId)}
            onOpenLocationPicker={() => {
              setIsBasketOpen(false);
              handleOpenLocationPicker();
            }}
            isDrawerOpen={isBasketOpen}
            onOpenDrawer={() => setIsBasketOpen(true)}
            onCloseDrawer={() => setIsBasketOpen(false)}
            onUpdateCartQty={handleUpdateCartQty}
            onSwitchEntireBasketToShop={(targetId) =>
              handleSwitchEntireBasketToShop(targetId)
            }
            onClearCart={() => {
              setCart([]);
              setGroceryListExclusionNotice(null);
            }}
            onPlaceOrder={handlePlaceOrder}
            lastOrder={lastOrder}
            onDismissLastOrder={() => setLastOrder(null)}
            user={user}
            customerProfile={customerProfile!}
            onOpenCustomerOrders={() => setIsCustomerOrdersOpen(true)}
            registeredStores={registeredStores}
            allShopsInventory={allShopsInventory}
            shopOwnerships={shopOwnerships}
            tempMissingCount={tempMissingItems.length}
            onOpenSmartBasketFulfillment={(step) =>
              handleOpenSmartBasketFulfillment({ step: step ?? 'browse' })
            }
            groceryListExclusionNotice={groceryListExclusionNotice}
            onDismissGroceryListExclusionNotice={() =>
              setGroceryListExclusionNotice(null)
            }
            onRemoveUnavailableCartItems={handleRemoveUnavailableCartItems}
            onCancelOrder={handleCancelGroceryOrder}
            savedAddresses={savedAddresses}
            activeSavedAddress={activeSavedAddress}
            userLocation={userLocation}
            onAddressAndProfileSaved={({ address, name, mobile }) => {
              setUserLocation({ lat: address.lat, lng: address.lng });
              setAuthSession((prev) =>
                prev
                  ? {
                      ...prev,
                      account: {
                        ...prev.account,
                        name,
                        phone: mobile || undefined,
                        address: address.formattedAddress,
                      },
                      customer: {
                        ...(prev.customer ?? customerProfile!),
                        name,
                        mobile,
                        address: address.formattedAddress,
                        activeAddressId: address.id,
                        lat: address.lat,
                        lng: address.lng,
                        updatedAtMs: Date.now(),
                      },
                    }
                  : prev
              );
              showToast(
                lang === 'kn'
                  ? `ವಿತರಣಾ ವಿಳಾಸ ದೃಢೀಕರಿಸಲಾಗಿದೆ (${address.label})`
                  : `Delivery address saved & confirmed (${address.label})`
              );
            }}
          />
        </Suspense>
      )}

      {/* Customer Profile Modal */}
      {isProfileOpen && (
        <Suspense fallback={null}>
          <CustomerProfileModal
            isOpen={isProfileOpen}
            onClose={() => setIsProfileOpen(false)}
            lang={lang}
            profile={customerProfile!}
            firebaseUser={user}
            onProfileUpdated={(updated) => {
              setAuthSession((prev) =>
                prev
                  ? {
                      ...prev,
                      account: {
                        ...prev.account,
                        name: updated.name,
                        phone: updated.mobile || undefined,
                        address: updated.address || undefined,
                      },
                      customer: updated,
                    }
                  : prev
              );
              showToast(
                lang === 'kn' ? 'ಪ್ರೊಫೈಲ್ ನವೀಕರಿಸಲಾಗಿದೆ' : 'Profile updated'
              );
            }}
            onOpenLocationPicker={() => handleOpenLocationPicker()}
            onLogout={() => void handleCustomerLogout()}
          />
        </Suspense>
      )}

      {/* Blinkit/Zepto-Style Location & Saved Address Selector Modal */}
      {user && isLocationPickerOpen && (
        <Suspense fallback={null}>
          <LocationSelectorModal
            isOpen={isLocationPickerOpen}
            onClose={() => {
              setIsLocationPickerOpen(false);
              setLocationPickerInitialCoords(null);
            }}
            lang={lang}
            uid={user.uid}
            activeStoreId={activeStoreId}
            customerProfile={customerProfile!}
            savedAddresses={savedAddresses}
            currentLocation={userLocation}
            initialCoords={locationPickerInitialCoords}
            storeDeliveryRadii={storeDeliveryRadii}
            registeredStores={registeredStores}
            onOpenShopCatalogue={handleOpenShopCatalogue}
            onLocationConfirmed={({ location, address, formattedAddress }) => {
              setUserLocation(location);
              setLocationError(null);
              setAuthSession((prev) =>
                prev
                  ? {
                      ...prev,
                      account: {
                        ...prev.account,
                        address: formattedAddress,
                      },
                      customer: {
                        ...(prev.customer ?? customerProfile!),
                        address: formattedAddress,
                        activeAddressId: address.id,
                        lat: location.lat,
                        lng: location.lng,
                        updatedAtMs: Date.now(),
                      },
                    }
                  : prev
              );
              showToast(
                lang === 'kn'
                  ? `${address.label} ವಿಳಾಸವನ್ನು ದೃಢೀಕರಿಸಲಾಗಿದೆ`
                  : `Delivery location confirmed (${address.label})`
              );
            }}
          />
        </Suspense>
      )}

      {/* Customer Live 6-Stage Order Tracking Drawer */}
      {isCustomerOrdersOpen && (
        <Suspense fallback={null}>
          <CustomerOrdersModal
            isOpen={isCustomerOrdersOpen}
            onClose={() => setIsCustomerOrdersOpen(false)}
            lang={lang}
            user={user}
            orders={customerOrders}
          />
        </Suspense>
      )}

        {/* Light Courtyard Toast Feedback */}
        {toastMsg && (
          <div
            role="status"
            aria-live="polite"
            className="fixed top-20 right-4 z-50 flex items-center gap-2 rounded-full border border-[#CEE6D7] bg-white px-4 py-2.5 text-xs font-semibold text-[#1F241F] shadow-[0_10px_28px_-10px_rgba(31,36,31,0.2)]"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#236B48]" />
            <span>{toastMsg}</span>
          </div>
        )}
      </div>
      )}
    </>
  );

  return (
    <GmpStatusProvider value={gmpStatusValue}>
      {mapsApiKey ? (
        <APIProvider apiKey={mapsApiKey} region="IN" language="en">
          {appTree}
        </APIProvider>
      ) : (
        appTree
      )}
    </GmpStatusProvider>
  );
}
