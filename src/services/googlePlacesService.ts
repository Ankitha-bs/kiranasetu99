import { computeDistanceKm, STORES } from '../data/stores';
import {
  AddressFormFields,
  FetchedPlaceDetails,
  GoogleShopCategory,
  Language,
  NearbyGoogleShop,
  NearbyShopFilter,
} from '../types';
import { PlaceSearchCandidate } from './locationService';

/**
 * Places API (New) service for KiranaSetu.
 * Uses only modern promise-based Place.searchNearby(), Place.searchByText(), and Place.fetchFields()
 * via useMapsLibrary('places') — zero legacy PlacesService or AutocompleteService calls.
 */

const GROCERY_PRIMARY_TYPES: string[] = [
  'grocery_store',
  'supermarket',
  'convenience_store',
];

const EXTRA_GROCERY_TYPES = new Set<string>([
  'grocery_store',
  'supermarket',
  'convenience_store',
  'asian_grocery_store',
  'food_store',
  'discount_supermarket',
  'hypermarket',
]);

const COMMERCIAL_PRIMARY_TYPES: string[] = [
  'grocery_store',
  'supermarket',
  'convenience_store',
  'market',
];

const CORE_GROCERY_SET = new Set<string>(EXTRA_GROCERY_TYPES);
const COMMERCIAL_TYPE_SET = new Set<string>(COMMERCIAL_PRIMARY_TYPES);

const EXCLUDED_NON_GROCERY_TYPES = new Set<string>([
  'restaurant',
  'cafe',
  'coffee_shop',
  'tea_house',
  'fast_food_restaurant',
  'meal_takeaway',
  'meal_delivery',
  'bakery',
  'ice_cream_shop',
  'sandwich_shop',
  'pizza_restaurant',
  'indian_restaurant',
  'vegetarian_restaurant',
  'south_indian_restaurant',
  'north_indian_restaurant',
  'chinese_restaurant',
  'seafood_restaurant',
  'bar',
  'pub',
  'liquor_store',
  'pharmacy',
  'drugstore',
  'hospital',
  'doctor',
  'dentist',
  'hardware_store',
  'home_goods_store',
  'furniture_store',
  'electronics_store',
  'cell_phone_store',
  'clothing_store',
  'shoe_store',
  'jewelry_store',
  'book_store',
  'beauty_salon',
  'hair_care',
  'shopping_mall',
  'auto_parts_store',
  'car_repair',
  'pet_store',
  'florist',
  'gift_shop',
  'stationery_store',
  'lodging',
  'hotel',
  'bank',
  'atm',
  'gas_station',
  'school',
  'university',
  'hindu_temple',
  'mosque',
  'church',
]);

const GEOGRAPHIC_PRIMARY_TYPE_RE =
  /^(street_address|route|locality|sublocality|sublocality_level_\d+|neighborhood|postal_code|administrative_area_level_\d+|country|colloquial_area|intersection|plus_code)$/;

const NON_GROCERY_NAME_RE =
  /\b(chats?|chaat|canteen|caf[eé]|restaurant|hotel|tiffin|darshini|sweets?|bakery|bakers|cake|ice\s*cream|juice|tea\s*stall|chai|biryani|fast\s*food|dhaba|mess|bar|wine|liquor|pharmacy|medicals?|chemist|clinic|hospital|hardware|paints?|timber|plywood|electricals?|electronics|mobile|mobiles|jewell?ery|jewellers?|textiles?|garments?|saree|tailor|salon|parlour|parlor|furniture|footwear|shoes?|auto\s*parts|tyres?|motors|garage)\b/i;

const TRADERS_NAME_RE = /\btraders\b/i;
const EXPLICIT_GROCERY_NAME_RE =
  /\b(kirana|grocery|groceries|provisions?|super\s*market|supermarket|hypermarket|mini\s*mart|mart|ration|departmental)\b/i;

const KIRANA_GOOGLE_TYPES = new Set<GoogleShopCategory>([
  'grocery_store',
  'convenience_store',
]);

const CACHE_TTL_MS = 20 * 60 * 1000;
const MAX_CACHE_ENTRIES = 60;
const MAX_RETURNED_SHOPS = 20;

interface NearbyCacheEntry {
  expiresAt: number;
  shops: NearbyGoogleShop[];
}

interface TextSearchCacheEntry {
  expiresAt: number;
  results: PlaceSearchCandidate[];
}

interface PlaceDetailsCacheEntry {
  expiresAt: number;
  details: FetchedPlaceDetails;
}

const nearbyCache = new Map<string, NearbyCacheEntry>();
const inFlightNearby = new Map<string, Promise<NearbyGoogleShop[]>>();
const textSearchCache = new Map<string, TextSearchCacheEntry>();
const placeDetailsCache = new Map<string, PlaceDetailsCacheEntry>();

export function isGmpQuotaError(err: unknown): boolean {
  if (!err) return false;
  const errObj = err as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    name?: unknown;
  };
  const statusStr = String(errObj.status ?? '').toUpperCase();
  const codeVal = errObj.code;
  const msg = String(errObj.message ?? err).toUpperCase();

  return (
    codeVal === 429 ||
    statusStr === 'RESOURCE_EXHAUSTED' ||
    statusStr === 'OVER_QUERY_LIMIT' ||
    msg.includes('429') ||
    msg.includes('RESOURCE_EXHAUSTED') ||
    msg.includes('OVER_QUERY_LIMIT') ||
    msg.includes('OVERQUOTAMAPERROR') ||
    msg.includes('QUOTAEXCEEDEDERROR') ||
    msg.includes('QUOTA')
  );
}

export function isGmpAuthOrKeyError(err: unknown): boolean {
  if (!err) return false;
  const errObj = err as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
  };
  const statusStr = String(errObj.status ?? '').toUpperCase();
  const codeVal = errObj.code;
  const msg = String(errObj.message ?? err).toUpperCase();
  return (
    codeVal === 401 ||
    codeVal === 403 ||
    statusStr === 'PERMISSION_DENIED' ||
    statusStr === 'REQUEST_DENIED' ||
    msg.includes('API_KEY_INVALID') ||
    msg.includes('INVALIDKEY') ||
    msg.includes('REFERER') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('REQUEST_DENIED') ||
    msg.includes('APINOTACTIVATED') ||
    msg.includes('NOT AUTHORIZED')
  );
}

let gmpQuotaExceededFlag = false;

export function isGmpQuotaExceeded(): boolean {
  return (
    gmpQuotaExceededFlag ||
    Boolean(
      typeof window !== 'undefined' &&
        (window as unknown as { __gmpQuotaExceeded?: boolean })
          .__gmpQuotaExceeded
    )
  );
}

export function isGmpAuthFailed(): boolean {
  return Boolean(
    typeof window !== 'undefined' &&
      (window as unknown as { __gmpAuthFailed?: boolean }).__gmpAuthFailed
  );
}

export function notifyGmpQuotaIfNeeded(err: unknown): boolean {
  if (isGmpQuotaError(err)) {
    gmpQuotaExceededFlag = true;
    if (typeof window !== 'undefined') {
      (
        window as unknown as { __gmpQuotaExceeded?: boolean }
      ).__gmpQuotaExceeded = true;
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
    return true;
  }
  if (isGmpAuthOrKeyError(err)) {
    if (typeof window !== 'undefined') {
      (window as unknown as { __gmpAuthFailed?: boolean }).__gmpAuthFailed =
        true;
      window.dispatchEvent(
        new CustomEvent('gmp-auth-error', {
          detail: { reason: String(err).slice(0, 120) },
        })
      );
    }
  }
  return false;
}

export function getGoogleShopCategoryLabel(
  category: GoogleShopCategory,
  lang: Language
): string {
  switch (category) {
    case 'grocery_store':
      return lang === 'kn' ? 'ದಿನಸಿ ಅಂಗಡಿ' : 'Grocery Store';
    case 'convenience_store':
      return lang === 'kn' ? 'ಕನ್ವೀನಿಯನ್ಸ್ ಅಂಗಡಿ' : 'Convenience Store';
    case 'supermarket':
      return lang === 'kn' ? 'ಸೂಪರ್‌ಮಾರ್ಕೆಟ್' : 'Supermarket';
    case 'commercial_shop':
      return lang === 'kn' ? 'ವಾಣಿಜ್ಯ ಅಂಗಡಿ' : 'Commercial Shop';
  }
}

export function filterNearbyGoogleShops(
  shops: NearbyGoogleShop[],
  filter: NearbyShopFilter
): NearbyGoogleShop[] {
  if (filter === 'supermarket') {
    return shops.filter((s) => s.category === 'supermarket');
  }
  if (filter === 'kirana') {
    return shops.filter((s) => KIRANA_GOOGLE_TYPES.has(s.category));
  }
  return shops;
}

function normalizeName(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\u0C80-\u0CFF]+/g, ' ')
    .trim();
}

export function haversineMeters(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const R = 6371000;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function sanitizeGoogleMapsUri(uri: string | null | undefined): string | null {
  if (typeof uri !== 'string') return null;
  const trimmed = uri.trim();
  if (
    trimmed.startsWith('https://maps.google.com/') ||
    trimmed.startsWith('https://www.google.com/maps') ||
    trimmed.startsWith('https://maps.app.goo.gl/')
  ) {
    return trimmed;
  }
  return null;
}

export function isGeographicPlaceType(
  primaryType: string | null | undefined,
  types?: string[] | null
): boolean {
  const p = (primaryType ?? '').trim().toLowerCase();
  if (p && GEOGRAPHIC_PRIMARY_TYPE_RE.test(p)) return true;
  if (!p && Array.isArray(types) && types.length > 0) {
    return types.every((t) => {
      const lower = String(t).toLowerCase();
      return lower === 'political' || lower === 'geocode' || GEOGRAPHIC_PRIMARY_TYPE_RE.test(lower);
    });
  }
  return false;
}

export function isNonGroceryBusiness(params: {
  name?: string | null;
  primaryType?: string | null;
  types?: string[] | null;
}): boolean {
  const primary = (params.primaryType ?? '').trim().toLowerCase();
  const types = Array.isArray(params.types)
    ? params.types.map((t) => String(t).toLowerCase())
    : [];
  const name = (params.name ?? '').trim();

  if (primary && EXCLUDED_NON_GROCERY_TYPES.has(primary)) {
    return true;
  }
  if (
    !CORE_GROCERY_SET.has(primary) &&
    types.some((t) => EXCLUDED_NON_GROCERY_TYPES.has(t))
  ) {
    return true;
  }

  if (name) {
    if (NON_GROCERY_NAME_RE.test(name) && !EXPLICIT_GROCERY_NAME_RE.test(name)) {
      return true;
    }
    if (
      TRADERS_NAME_RE.test(name) &&
      !EXPLICIT_GROCERY_NAME_RE.test(name) &&
      primary !== 'grocery_store' &&
      primary !== 'supermarket'
    ) {
      return true;
    }
  }

  return false;
}

export function resolveGroceryCategoryFromTypes(
  primaryType?: string | null,
  types?: string[] | null
): GoogleShopCategory | null {
  const primary = (primaryType ?? '').trim().toLowerCase();
  if (primary === 'supermarket' || primary === 'hypermarket' || primary === 'discount_supermarket') {
    return 'supermarket';
  }
  if (primary === 'convenience_store') {
    return 'convenience_store';
  }
  if (CORE_GROCERY_SET.has(primary)) {
    return 'grocery_store';
  }
  const typeList = Array.isArray(types) ? types : [];
  for (const t of typeList) {
    const lower = String(t).toLowerCase();
    if (lower === 'supermarket' || lower === 'hypermarket' || lower === 'discount_supermarket') {
      return 'supermarket';
    }
    if (lower === 'convenience_store') return 'convenience_store';
    if (CORE_GROCERY_SET.has(lower)) return 'grocery_store';
  }
  return null;
}

export function candidateToNearbyGoogleShop(
  cand: PlaceSearchCandidate,
  centerLat: number,
  centerLng: number
): NearbyGoogleShop | null {
  if (!cand.placeId) return null;
  if (isGeographicPlaceType(cand.primaryType, cand.types)) return null;
  if (
    isNonGroceryBusiness({
      name: cand.shortTitle,
      primaryType: cand.primaryType,
      types: cand.types,
    })
  ) {
    return null;
  }

  const category =
    resolveGroceryCategoryFromTypes(cand.primaryType, cand.types) ??
    'grocery_store';

  return {
    id: cand.placeId,
    name: cand.shortTitle,
    category,
    primaryType: cand.primaryType ?? null,
    primaryTypeDisplayName: cand.primaryTypeDisplayName ?? null,
    lat: cand.lat,
    lng: cand.lng,
    distanceKm: computeDistanceKm(centerLat, centerLng, cand.lat, cand.lng),
    formattedAddress: cand.displayName || null,
    rating: cand.rating ?? null,
    userRatingCount: cand.userRatingCount ?? null,
    googleMapsURI: cand.googleMapsURI ?? null,
    source: cand.source === 'google_places' ? 'google_places' : 'osm',
    osmAddressFields: cand.fields,
  };
}

function resolvePlaceCategory(
  place: google.maps.places.Place,
  includeCommercial: boolean
): GoogleShopCategory | null {
  const primary = (place.primaryType ?? '').toLowerCase();
  const types = Array.isArray(place.types) ? place.types : [];
  const displayName =
    typeof place.displayName === 'string' ? place.displayName.trim() : '';

  if (isNonGroceryBusiness({ name: displayName, primaryType: primary, types })) {
    return null;
  }

  const groceryCategory = resolveGroceryCategoryFromTypes(primary, types);
  if (groceryCategory) {
    return groceryCategory;
  }

  if (includeCommercial) {
    if (
      COMMERCIAL_TYPE_SET.has(primary) ||
      types.some((t) => COMMERCIAL_TYPE_SET.has(String(t).toLowerCase()))
    ) {
      return 'grocery_store';
    }
  }
  return null;
}

export interface RegisteredShopOverlapRef {
  lat: number;
  lng: number;
  nameEn?: string;
  nameKn?: string;
}

export function overlapsRegisteredShop(
  lat: number,
  lng: number,
  name: string,
  registeredShops: RegisteredShopOverlapRef[]
): boolean {
  const normName = normalizeName(name);
  return registeredShops.some((reg) => {
    const distMeters = haversineMeters(lat, lng, reg.lat, reg.lng);
    if (distMeters <= 15) return true;
    if (distMeters <= 55 && normName) {
      return (
        normName === normalizeName(reg.nameEn) ||
        normName === normalizeName(reg.nameKn)
      );
    }
    return false;
  });
}

function parseGooglePlacesToShops(
  places: google.maps.places.Place[],
  centerLat: number,
  centerLng: number,
  maxRadiusKm: number,
  includeCommercial: boolean,
  registeredShops: RegisteredShopOverlapRef[]
): NearbyGoogleShop[] {
  const seenIds = new Set<string>();
  const results: NearbyGoogleShop[] = [];

  for (const place of places) {
    const id = typeof place.id === 'string' ? place.id.trim() : '';
    const loc = place.location;
    if (!id || !loc || seenIds.has(id)) continue;

    const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
    const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const category = resolvePlaceCategory(place, includeCommercial);
    if (!category) continue;

    const distanceKm = computeDistanceKm(centerLat, centerLng, lat, lng);
    if (distanceKm > maxRadiusKm) continue;

    const displayName =
      typeof place.displayName === 'string' ? place.displayName.trim() : '';
    if (!displayName) continue;

    const normName = normalizeName(displayName);

    if (overlapsRegisteredShop(lat, lng, displayName, registeredShops)) {
      continue;
    }

    // Deduplicate near-identical entries from the same coordinates
    const isDuplicate = results.some((existing) => {
      const distMeters = haversineMeters(lat, lng, existing.lat, existing.lng);
      if (distMeters <= 18) return true;
      if (distMeters <= 45 && normName && normName === normalizeName(existing.name)) {
        return true;
      }
      return false;
    });
    if (isDuplicate) continue;

    seenIds.add(id);

    const primaryType =
      typeof place.primaryType === 'string' && place.primaryType.trim()
        ? place.primaryType.trim()
        : null;

    const primaryTypeDisplayName =
      typeof place.primaryTypeDisplayName === 'string' &&
      place.primaryTypeDisplayName.trim()
        ? place.primaryTypeDisplayName.trim()
        : null;

    const formattedAddress =
      typeof place.formattedAddress === 'string' && place.formattedAddress.trim()
        ? place.formattedAddress.trim()
        : null;

    const rating =
      typeof place.rating === 'number' && Number.isFinite(place.rating)
        ? Number(place.rating.toFixed(1))
        : null;

    const userRatingCount =
      typeof place.userRatingCount === 'number' &&
      Number.isFinite(place.userRatingCount)
        ? place.userRatingCount
        : null;

    results.push({
      id,
      name: displayName,
      category,
      primaryType,
      primaryTypeDisplayName,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      distanceKm,
      formattedAddress,
      rating,
      userRatingCount,
      googleMapsURI: sanitizeGoogleMapsUri(place.googleMapsURI),
      source: 'google_places',
    });
  }

  return results
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, MAX_RETURNED_SHOPS);
}

export interface SearchNearbyGoogleShopsParams {
  placesLib: google.maps.PlacesLibrary;
  lat: number;
  lng: number;
  radiusKm?: number;
  forceRefresh?: boolean;
  includeCommercial?: boolean;
  registeredShops?: RegisteredShopOverlapRef[];
}

/**
 * Discovers nearby shops and commercial establishments using Places API (New) `Place.searchNearby`,
 * with spatial caching and in-flight deduplication.
 */
export async function searchNearbyGoogleShops({
  placesLib,
  lat,
  lng,
  radiusKm = 3,
  forceRefresh = false,
  includeCommercial = false,
  registeredShops,
}: SearchNearbyGoogleShopsParams): Promise<NearbyGoogleShop[]> {
  const safeRadiusKm = Math.max(0.5, Math.min(5, radiusKm));
  if (
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return [];
  }

  const effectiveRegistered =
    registeredShops && registeredShops.length > 0 ? registeredShops : STORES;

  const radiusMeters = Math.round(safeRadiusKm * 1000);
  const modeKey = includeCommercial ? 'comm' : 'groc';
  // Quantize to ~110 m grid so tiny GPS drift hits the cache instead of burning quota
  const cacheKey = `${modeKey}:${lat.toFixed(3)},${lng.toFixed(3)},${radiusMeters}`;

  if (!forceRefresh) {
    const cached = nearbyCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.shops
        .filter(
          (s) => !overlapsRegisteredShop(s.lat, s.lng, s.name, effectiveRegistered)
        )
        .map((s) => ({
          ...s,
          distanceKm: computeDistanceKm(lat, lng, s.lat, s.lng),
        }))
        .filter((s) => s.distanceKm <= safeRadiusKm)
        .sort((a, b) => a.distanceKm - b.distanceKm);
    }

    const pending = inFlightNearby.get(cacheKey);
    if (pending) {
      return pending;
    }
  }

  const requestPromise = (async () => {
    try {
      const { Place, SearchNearbyRankPreference } = placesLib;
      const requestedTypes = includeCommercial
        ? COMMERCIAL_PRIMARY_TYPES
        : GROCERY_PRIMARY_TYPES;

      const runSearch = async (primaryTypes: string[]) =>
        Place.searchNearby({
          fields: [
            'id',
            'displayName',
            'location',
            'formattedAddress',
            'primaryType',
            'primaryTypeDisplayName',
            'types',
            'rating',
            'userRatingCount',
            'googleMapsURI',
          ],
          locationRestriction: {
            center: { lat, lng },
            radius: radiusMeters,
          },
          includedPrimaryTypes: primaryTypes,
          maxResultCount: MAX_RETURNED_SHOPS,
          rankPreference: SearchNearbyRankPreference.DISTANCE,
        });

      let response: { places: google.maps.places.Place[] };
      try {
        response = await runSearch(requestedTypes);
      } catch (innerErr) {
        // Fallback once to core grocery types if any commercial type is rejected as INVALID_ARGUMENT
        const errMsg = String(innerErr ?? '').toUpperCase();
        if (includeCommercial && errMsg.includes('INVALID_ARGUMENT')) {
          response = await runSearch(GROCERY_PRIMARY_TYPES);
        } else {
          throw innerErr;
        }
      }

      const rawPlaces = Array.isArray(response?.places) ? response.places : [];
      const parsed = parseGooglePlacesToShops(
        rawPlaces,
        lat,
        lng,
        safeRadiusKm,
        includeCommercial,
        effectiveRegistered
      );

      if (nearbyCache.size >= MAX_CACHE_ENTRIES) {
        nearbyCache.clear();
      }
      nearbyCache.set(cacheKey, {
        expiresAt: Date.now() + CACHE_TTL_MS,
        shops: parsed,
      });

      return parsed;
    } catch (err) {
      notifyGmpQuotaIfNeeded(err);
      throw err;
    }
  })();

  inFlightNearby.set(cacheKey, requestPromise);
  requestPromise.finally(() => {
    if (inFlightNearby.get(cacheKey) === requestPromise) {
      inFlightNearby.delete(cacheKey);
    }
  });

  return requestPromise;
}

export function extractAddressFieldsFromGooglePlace(
  place: Pick<google.maps.places.Place, 'addressComponents' | 'displayName'>
): AddressFormFields {
  const components = Array.isArray(place.addressComponents)
    ? place.addressComponents
    : [];

  const getComp = (...wantedTypes: string[]): string => {
    for (const wanted of wantedTypes) {
      const match = components.find((c) => c.types?.includes(wanted));
      if (match?.longText) return match.longText.trim();
    }
    return '';
  };

  const displayName =
    typeof place.displayName === 'string' ? place.displayName.trim() : '';
  const houseNumber = getComp('street_number', 'premise', 'subpremise');
  const streetName = getComp('route');
  const area = getComp(
    'sublocality_level_1',
    'sublocality_level_2',
    'sublocality',
    'neighborhood',
    'administrative_area_level_3'
  );
  const city = getComp(
    'locality',
    'administrative_area_level_3',
    'administrative_area_level_2',
    'administrative_area_level_1'
  );
  const pincode = getComp('postal_code').replace(/\D/g, '').slice(0, 6);
  const landmark =
    displayName &&
    displayName.toLowerCase() !== area.toLowerCase() &&
    displayName.toLowerCase() !== city.toLowerCase()
      ? displayName
      : '';

  return {
    houseNumber,
    streetName,
    area,
    landmark,
    city,
    pincode,
  };
}

/**
 * Fetches rich place details for a selected Google Place ID using Places API (New) `place.fetchFields()`,
 * cached in memory for 20 minutes.
 */
export async function fetchGooglePlaceDetails(
  placesLib: google.maps.PlacesLibrary,
  placeId: string
): Promise<FetchedPlaceDetails | null> {
  const cleanId = placeId.trim();
  if (!cleanId) return null;

  const cached = placeDetailsCache.get(cleanId);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.details;
  }

  try {
    const { Place } = placesLib;
    const place = new Place({ id: cleanId });
    await place.fetchFields({
      fields: [
        'id',
        'displayName',
        'formattedAddress',
        'location',
        'addressComponents',
        'primaryType',
        'primaryTypeDisplayName',
        'nationalPhoneNumber',
        'regularOpeningHours',
        'googleMapsURI',
      ],
    });

    const loc = place.location;
    if (!loc) return null;

    const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
    const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const name =
      typeof place.displayName === 'string' && place.displayName.trim()
        ? place.displayName.trim()
        : '';
    const formattedAddress =
      typeof place.formattedAddress === 'string' && place.formattedAddress.trim()
        ? place.formattedAddress.trim()
        : name;

    const fields = extractAddressFieldsFromGooglePlace(place);
    const weekdayDescriptions = Array.isArray(
      place.regularOpeningHours?.weekdayDescriptions
    )
      ? place.regularOpeningHours.weekdayDescriptions
      : [];

    const details: FetchedPlaceDetails = {
      id: typeof place.id === 'string' && place.id ? place.id : cleanId,
      name,
      formattedAddress,
      lat: Number(lat.toFixed(6)),
      lng: Number(lng.toFixed(6)),
      fields,
      primaryType:
        typeof place.primaryType === 'string' ? place.primaryType : null,
      primaryTypeDisplayName:
        typeof place.primaryTypeDisplayName === 'string'
          ? place.primaryTypeDisplayName
          : null,
      phone:
        typeof place.nationalPhoneNumber === 'string'
          ? place.nationalPhoneNumber.trim()
          : null,
      openingHoursText:
        weekdayDescriptions.length > 0 ? weekdayDescriptions[0] : null,
      googleMapsURI: sanitizeGoogleMapsUri(place.googleMapsURI),
      source: 'google_places',
    };

    if (placeDetailsCache.size >= MAX_CACHE_ENTRIES) {
      placeDetailsCache.clear();
    }
    placeDetailsCache.set(cleanId, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      details,
    });

    return details;
  } catch (err) {
    notifyGmpQuotaIfNeeded(err);
    throw err;
  }
}

/**
 * Manual place/area/shop search powered by Places API (New) `Place.searchByText`,
 * triggered strictly on explicit user submit (1 request per search, cached in memory).
 */
export async function searchGooglePlacesText(
  placesLib: google.maps.PlacesLibrary,
  query: string,
  biasCenter?: { lat: number; lng: number } | null,
  options?: { shopMode?: boolean }
): Promise<PlaceSearchCandidate[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const shopMode = Boolean(options?.shopMode);
  const hasBias =
    Boolean(biasCenter) &&
    Number.isFinite(biasCenter?.lat) &&
    Number.isFinite(biasCenter?.lng);
  const biasKey = hasBias
    ? `${biasCenter!.lat.toFixed(2)},${biasCenter!.lng.toFixed(2)}`
    : 'nobias';
  const cacheKey = `${shopMode ? 'shop' : 'all'}:${biasKey}:${trimmed
    .toLowerCase()
    .replace(/\s+/g, ' ')}`;
  const cached = textSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  try {
    const { Place } = placesLib;
    const req: google.maps.places.SearchByTextRequest = {
      textQuery: trimmed,
      fields: [
        'id',
        'displayName',
        'formattedAddress',
        'location',
        'addressComponents',
        'primaryType',
        'primaryTypeDisplayName',
        'types',
        'rating',
        'userRatingCount',
        'googleMapsURI',
      ],
      region: 'IN',
      maxResultCount: 10,
    };

    if (hasBias && biasCenter) {
      req.locationBias = {
        center: biasCenter,
        radius: 50000,
      };
    }

    const response = await Place.searchByText(req);

    const rawPlaces = Array.isArray(response?.places) ? response.places : [];
    const seen = new Set<string>();
    const candidates: PlaceSearchCandidate[] = [];

    for (const place of rawPlaces) {
      const loc = place.location;
      if (!loc) continue;
      const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
      const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

      const key = `${lat.toFixed(5)},${lng.toFixed(5)}`;
      if (seen.has(key)) continue;

      const primaryType =
        typeof place.primaryType === 'string' && place.primaryType.trim()
          ? place.primaryType.trim()
          : null;
      const primaryTypeDisplayName =
        typeof place.primaryTypeDisplayName === 'string' &&
        place.primaryTypeDisplayName.trim()
          ? place.primaryTypeDisplayName.trim()
          : null;
      const types = Array.isArray(place.types)
        ? place.types.map((t) => String(t))
        : [];
      const shortTitle =
        typeof place.displayName === 'string' && place.displayName.trim()
          ? place.displayName.trim()
          : '';

      if (
        shopMode &&
        !isGeographicPlaceType(primaryType, types) &&
        isNonGroceryBusiness({ name: shortTitle, primaryType, types })
      ) {
        continue;
      }

      seen.add(key);

      const displayName =
        typeof place.formattedAddress === 'string' && place.formattedAddress.trim()
          ? place.formattedAddress.trim()
          : shortTitle || `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

      const resolvedTitle = shortTitle || displayName.split(',')[0].trim();
      const subtitle =
        displayName.toLowerCase() === resolvedTitle.toLowerCase()
          ? ''
          : displayName;

      candidates.push({
        displayName,
        shortTitle: resolvedTitle,
        subtitle,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        fields: extractAddressFieldsFromGooglePlace(place),
        placeId: typeof place.id === 'string' ? place.id : undefined,
        matchType: 'exact',
        primaryType,
        primaryTypeDisplayName,
        types,
        rating:
          typeof place.rating === 'number' && Number.isFinite(place.rating)
            ? Number(place.rating.toFixed(1))
            : null,
        userRatingCount:
          typeof place.userRatingCount === 'number' &&
          Number.isFinite(place.userRatingCount)
            ? place.userRatingCount
            : null,
        googleMapsURI: sanitizeGoogleMapsUri(place.googleMapsURI),
        source: 'google_places',
      });
    }

    // In shop mode, prioritize actual grocery/supermarket/convenience stores first
    if (shopMode && candidates.length > 1) {
      candidates.sort((a, b) => {
        const aIsGeo = isGeographicPlaceType(a.primaryType, a.types) ? 1 : 0;
        const bIsGeo = isGeographicPlaceType(b.primaryType, b.types) ? 1 : 0;
        if (aIsGeo !== bIsGeo) return aIsGeo - bIsGeo;
        const aScore = resolveGroceryCategoryFromTypes(a.primaryType, a.types) ? 0 : 1;
        const bScore = resolveGroceryCategoryFromTypes(b.primaryType, b.types) ? 0 : 1;
        return aScore - bScore;
      });
    }

    if (textSearchCache.size >= MAX_CACHE_ENTRIES) {
      textSearchCache.clear();
    }
    textSearchCache.set(cacheKey, {
      expiresAt: Date.now() + CACHE_TTL_MS,
      results: candidates,
    });

    return candidates;
  } catch (err) {
    notifyGmpQuotaIfNeeded(err);
    throw err;
  }
}
