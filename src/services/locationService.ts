import { computeDistanceKm, STORES } from '../data/stores';
import {
  AddressFormFields,
  FetchedPlaceDetails,
  GoogleShopCategory,
  Language,
  NearbyGoogleShop,
  UserLocation,
} from '../types';

export type GeolocationErrorCode =
  | 'permission-denied'
  | 'unavailable'
  | 'timeout'
  | 'unsupported';

export interface GeolocationResult {
  ok: true;
  location: UserLocation;
  accuracyMeters?: number;
}

export interface GeolocationFailure {
  ok: false;
  code: GeolocationErrorCode;
  message: string;
}

export interface ReverseGeocodeResult {
  fields: AddressFormFields;
  displayName: string;
}

export interface PlaceSearchCandidate {
  displayName: string;
  shortTitle: string;
  subtitle: string;
  lat: number;
  lng: number;
  fields: AddressFormFields;
  placeId?: string;
  matchType?: 'exact' | 'normalized' | 'broader_area';
  primaryType?: string | null;
  primaryTypeDisplayName?: string | null;
  types?: string[];
  rating?: number | null;
  userRatingCount?: number | null;
  googleMapsURI?: string | null;
  source?: 'google_places' | 'nominatim';
}

interface NominatimAddressRaw {
  house_number?: string;
  house_name?: string;
  building?: string;
  flat?: string;
  road?: string;
  pedestrian?: string;
  residential?: string;
  footway?: string;
  street?: string;
  neighbourhood?: string;
  suburb?: string;
  quarter?: string;
  city_district?: string;
  hamlet?: string;
  village?: string;
  amenity?: string;
  shop?: string;
  tourism?: string;
  leisure?: string;
  historic?: string;
  city?: string;
  town?: string;
  municipality?: string;
  county?: string;
  state_district?: string;
  state?: string;
  postcode?: string;
}

interface NominatimResponseRaw {
  display_name?: string;
  lat?: string;
  lon?: string;
  name?: string;
  addresstype?: string;
  type?: string;
  address?: NominatimAddressRaw;
  matchType?: 'exact' | 'normalized' | 'broader_area';
}

export const EMPTY_ADDRESS_FIELDS: AddressFormFields = {
  houseNumber: '',
  streetName: '',
  area: '',
  landmark: '',
  city: '',
  pincode: '',
};

const AREA_LIKE_TYPES = new Set([
  'suburb',
  'neighbourhood',
  'quarter',
  'city_district',
  'locality',
  'village',
  'hamlet',
  'commercial',
  'residential',
]);

export function parseNominatimAddress(
  raw: NominatimResponseRaw
): AddressFormFields {
  const a = raw.address ?? {};
  const houseNumber = (
    a.house_number ||
    a.flat ||
    a.house_name ||
    a.building ||
    ''
  )
    .trim()
    .slice(0, 80);

  const streetName = (
    a.road ||
    a.street ||
    a.residential ||
    a.pedestrian ||
    a.footway ||
    ''
  )
    .trim()
    .slice(0, 120);

  const city = (
    a.city ||
    a.town ||
    a.municipality ||
    a.state_district ||
    a.county ||
    a.state ||
    ''
  )
    .trim()
    .slice(0, 80);

  const rawName = (raw.name || '').trim();
  const featureType = (raw.addresstype || raw.type || '').toLowerCase();

  let area = (
    a.neighbourhood ||
    a.suburb ||
    a.quarter ||
    a.city_district ||
    a.village ||
    a.hamlet ||
    ''
  )
    .trim()
    .slice(0, 120);

  if (
    !area &&
    rawName &&
    rawName.toLowerCase() !== city.toLowerCase() &&
    rawName.toLowerCase() !== streetName.toLowerCase() &&
    AREA_LIKE_TYPES.has(featureType)
  ) {
    area = rawName.slice(0, 120);
  }

  const landmark = (
    a.amenity ||
    a.shop ||
    a.tourism ||
    a.leisure ||
    a.historic ||
    (rawName &&
    rawName.toLowerCase() !== streetName.toLowerCase() &&
    rawName.toLowerCase() !== area.toLowerCase() &&
    rawName.toLowerCase() !== city.toLowerCase()
      ? rawName
      : '')
  )
    .trim()
    .slice(0, 120);

  const pincode = (a.postcode || '').trim().slice(0, 12);

  return {
    houseNumber,
    streetName,
    area,
    landmark,
    city,
    pincode,
  };
}

export function formatStructuredAddress(fields: AddressFormFields): string {
  const parts: string[] = [];
  const pushUnique = (val?: string) => {
    const clean = (val ?? '').trim();
    if (!clean) return;
    if (!parts.some((p) => p.toLowerCase() === clean.toLowerCase())) {
      parts.push(clean);
    }
  };

  pushUnique(fields.houseNumber);
  pushUnique(fields.streetName);
  pushUnique(fields.area);
  if (fields.landmark.trim()) {
    pushUnique(`Near ${fields.landmark.trim()}`);
  }
  pushUnique(fields.city);

  const base = parts.join(', ');
  const pin = fields.pincode.trim();
  const full = pin ? (base ? `${base} - ${pin}` : pin) : base;
  return full.slice(0, 240);
}

/**
 * Single centralized browser GPS location detector used across the entire app.
 */
export function detectCurrentGpsPosition(
  lang: Language
): Promise<GeolocationResult | GeolocationFailure> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({
        ok: false,
        code: 'unsupported',
        message:
          lang === 'kn'
            ? 'ಈ ಬ್ರೌಸರ್‌ನಲ್ಲಿ GPS ಸ್ಥಳ ಸೇವೆ ಲಭ್ಯವಿಲ್ಲ. ದಯವಿಟ್ಟು ನಕ್ಷೆಯಲ್ಲಿ ಪಿನ್ ಇರಿಸಿ ಅಥವಾ ವಿಳಾಸವನ್ನು ಕೈಯಾರೆ ನಮೂದಿಸಿ.'
            : 'GPS location is not supported on this browser. Please move the map pin or enter your address manually.',
      });
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          ok: true,
          location: {
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
          },
          accuracyMeters: Math.round(pos.coords.accuracy),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          resolve({
            ok: false,
            code: 'permission-denied',
            message:
              lang === 'kn'
                ? 'ಸ್ಥಳ ಅನುಮತಿ ನಿರಾಕರಿಸಲಾಗಿದೆ. ನೀವು ನಕ್ಷೆಯಲ್ಲಿ ಪಿನ್ ಎಳೆದು ಅಥವಾ ವಿಳಾಸವನ್ನು ಕೈಯಾರೆ ನಮೂದಿಸಿ ಮುಂದುವರಿಯಬಹುದು.'
                : 'Location permission was denied. You can drag the map pin or enter your address manually below.',
          });
        } else if (err.code === err.TIMEOUT) {
          resolve({
            ok: false,
            code: 'timeout',
            message:
              lang === 'kn'
                ? 'GPS ಸ್ಥಳ ಪಡೆಯಲು ಸಮಯ ಮೀರಿದೆ. ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ ಅಥವಾ ವಿಳಾಸವನ್ನು ಕೈಯಾರೆ ನಮೂದಿಸಿ.'
                : 'Location detection timed out. Try again or enter your address manually.',
          });
        } else {
          resolve({
            ok: false,
            code: 'unavailable',
            message:
              lang === 'kn'
                ? 'GPS ಸಿಗ್ನಲ್ ಲಭ್ಯವಿಲ್ಲ. ನಕ್ಷೆಯಲ್ಲಿ ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ ಅಥವಾ ವಿಳಾಸವನ್ನು ಕೈಯಾರೆ ನಮೂದಿಸಿ.'
                : 'GPS is currently unavailable. Drop the pin on the map or enter your address manually.',
          });
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 12000,
        maximumAge: 30000,
      }
    );
  });
}

async function safeReadJson<T>(res: Response): Promise<T | null> {
  const text = (await res.text()).trim();
  if (!text || (!text.startsWith('{') && !text.startsWith('['))) {
    return null;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/**
 * Reverse geocodes coordinates using free OpenStreetMap Nominatim
 * (via local /api/geocode/reverse proxy with compliant User-Agent, falling back gracefully).
 */
export async function reverseGeocodeNominatim(
  lat: number,
  lng: number,
  signal?: AbortSignal
): Promise<ReverseGeocodeResult> {
  const params = new URLSearchParams({
    lat: lat.toFixed(6),
    lon: lng.toFixed(6),
  });

  let raw: NominatimResponseRaw | null = null;
  try {
    const res = await fetch(`/api/geocode/reverse?${params.toString()}`, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (res.ok) {
      raw = await safeReadJson<NominatimResponseRaw>(res);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Fall through to direct Nominatim fallback below
  }

  if (!raw) {
    const directUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(
      lat.toFixed(6)
    )}&lon=${encodeURIComponent(lng.toFixed(6))}&addressdetails=1&zoom=18`;
    const fallbackRes = await fetch(directUrl, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!fallbackRes.ok) {
      throw new Error('Reverse geocoding failed');
    }
    raw = await safeReadJson<NominatimResponseRaw>(fallbackRes);
    if (!raw) {
      throw new Error('Reverse geocoding returned an invalid response');
    }
  }

  const fields = parseNominatimAddress(raw);
  const displayName =
    (raw.display_name || '').trim() || formatStructuredAddress(fields);

  return { fields, displayName };
}

const placeSearchCache = new Map<
  string,
  { expiresAt: number; results: PlaceSearchCandidate[] }
>();

function splitDisplayName(
  displayName: string,
  preferredName?: string
): { shortTitle: string; subtitle: string } {
  const parts = displayName
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  const first = (preferredName || '').trim() || parts[0] || displayName;
  const rest =
    parts.length > 1
      ? (parts[0].toLowerCase() === first.toLowerCase()
          ? parts.slice(1)
          : parts
        ).join(', ')
      : '';
  return { shortTitle: first, subtitle: rest };
}

/**
 * Searches free OpenStreetMap Nominatim places via /api/geocode/search (explicit submit only),
 * automatically falling back to direct Nominatim search if the local API returns non-JSON/HTML.
 */
export async function searchNominatimPlaces(
  query: string,
  signal?: AbortSignal
): Promise<PlaceSearchCandidate[]> {
  const clean = query
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '')
    .trim();
  if (clean.length < 2) return [];

  const cacheKey = clean.toLowerCase();
  const cached = placeSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.results;
  }

  let items: NominatimResponseRaw[] | null = null;
  let serverErrorMessage: string | null = null;

  try {
    const res = await fetch(
      `/api/geocode/search?q=${encodeURIComponent(clean)}`,
      {
        headers: { Accept: 'application/json' },
        signal,
      }
    );

    const parsed = await safeReadJson<NominatimResponseRaw[] | { error?: unknown }>(res);
    if (res.ok && Array.isArray(parsed)) {
      items = parsed;
    } else if (
      parsed &&
      !Array.isArray(parsed) &&
      typeof parsed.error === 'string' &&
      parsed.error.trim()
    ) {
      serverErrorMessage = parsed.error.trim();
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    // Fall through to direct OpenStreetMap Nominatim fallback
  }

  // Fallback directly to public OpenStreetMap Nominatim if proxy returned HTML/non-JSON or failed
  if (!items) {
    const splitCompound = clean
      .replace(/\bbazaar\b/gi, 'Bazar')
      .replace(
        /\b([a-z]{3,})(puram|pura|nagara|nagar|pete|halli|koppa|kere|layout|colony|extension)\b/gi,
        '$1 $2'
      );
    const deAspirated = splitCompound
      .replace(/bh/gi, 'b')
      .replace(/dh/gi, 'd')
      .replace(/gh/gi, 'g');
    const directQueries = Array.from(
      new Set(
        [
          clean,
          splitCompound,
          deAspirated,
          /karnataka|india/i.test(clean) ? '' : `${clean}, Karnataka, India`,
        ].filter(Boolean)
      )
    );

    for (const term of directQueries) {
      try {
        const directUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&q=${encodeURIComponent(
          term
        )}&addressdetails=1&dedupe=1&limit=8&countrycodes=in`;
        const directRes = await fetch(directUrl, {
          headers: { Accept: 'application/json' },
          signal,
        });
        if (!directRes.ok) continue;
        const directParsed = await safeReadJson<NominatimResponseRaw[]>(directRes);
        if (Array.isArray(directParsed) && directParsed.length > 0) {
          items = directParsed;
          break;
        }
        if (Array.isArray(directParsed)) {
          items = [];
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          throw err;
        }
      }
    }
  }

  if (!items) {
    throw new Error(
      serverErrorMessage ||
        'Location search is temporarily busy. Please try again in a moment.'
    );
  }

  const results = items
    .map((item): PlaceSearchCandidate | null => {
      const lat = Number(item.lat);
      const lng = Number(item.lon);
      const displayName = String(item.display_name ?? '').trim();
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || !displayName) {
        return null;
      }
      const { shortTitle, subtitle } = splitDisplayName(displayName, item.name);
      const parsedFields = parseNominatimAddress(item);
      // Ensure area is populated from the matched place title when Nominatim omits a suburb tag
      if (
        !parsedFields.area &&
        shortTitle &&
        shortTitle.toLowerCase() !== parsedFields.city.toLowerCase() &&
        shortTitle.toLowerCase() !== parsedFields.streetName.toLowerCase()
      ) {
        parsedFields.area = shortTitle.slice(0, 120);
      }
      return {
        displayName,
        shortTitle,
        subtitle,
        lat: Number(lat.toFixed(6)),
        lng: Number(lng.toFixed(6)),
        fields: parsedFields,
        matchType: item.matchType,
      };
    })
    .filter((x): x is PlaceSearchCandidate => Boolean(x));

  if (placeSearchCache.size > 60) {
    placeSearchCache.clear();
  }
  placeSearchCache.set(cacheKey, {
    expiresAt: Date.now() + 5 * 60 * 1000,
    results,
  });

  return results;
}

interface OverpassElementRaw {
  type?: 'node' | 'way' | 'relation';
  id?: number;
  lat?: number;
  lon?: number;
  center?: { lat?: number; lon?: number };
  tags?: Record<string, string | undefined>;
}

const OSM_TYPE_LABELS: Record<string, string> = {
  grocery: 'Grocery Store',
  convenience: 'Convenience / Kirana Store',
  supermarket: 'Supermarket',
  greengrocer: 'Produce / Vegetable Shop',
  dairy: 'Dairy & Milk Parlour',
  spices: 'Spices & Condiments',
};

const CLIENT_OSM_EXCLUDED_AMENITIES = new Set([
  'restaurant',
  'cafe',
  'fast_food',
  'food_court',
  'canteen',
  'ice_cream',
  'bar',
  'pub',
  'pharmacy',
  'clinic',
  'hospital',
  'bank',
  'fuel',
]);

const CLIENT_NON_GROCERY_NAME_RE =
  /\b(chats?|chaat|canteen|caf[eé]|restaurant|hotel|tiffin|darshini|sweets?|bakery|bakers|cake|ice\s*cream|juice|tea\s*stall|chai|biryani|fast\s*food|dhaba|mess|bar|wine|liquor|pharmacy|medicals?|chemist|clinic|hospital|hardware|paints?|timber|plywood|electricals?|electronics|mobile|mobiles|jewell?ery|jewellers?|textiles?|garments?|saree|tailor|salon|parlour|parlor|furniture|footwear|shoes?|auto\s*parts|tyres?|motors|garage)\b/i;
const CLIENT_TRADERS_NAME_RE = /\btraders\b/i;
const CLIENT_EXPLICIT_GROCERY_NAME_RE =
  /\b(kirana|grocery|groceries|provisions?|super\s*market|supermarket|hypermarket|mini\s*mart|mart|ration|departmental)\b/i;

/**
 * Fallback discovery of nearby shops & commercial establishments via local /api/osm/nearby-shops
 * when Google Maps Places API key is missing, restricted, or quota-exhausted.
 */
export async function searchNearbyOsmShopsFallback(params: {
  lat: number;
  lng: number;
  radiusKm?: number;
  includeCommercial?: boolean;
  registeredShops?: Array<{
    lat: number;
    lng: number;
    nameEn?: string;
    nameKn?: string;
  }>;
  signal?: AbortSignal;
}): Promise<NearbyGoogleShop[]> {
  const {
    lat,
    lng,
    radiusKm = 3,
    includeCommercial = false,
    registeredShops = STORES,
    signal,
  } = params;

  const radiusMeters = Math.max(500, Math.min(5000, Math.round(radiusKm * 1000)));
  const qs = new URLSearchParams({
    lat: lat.toFixed(5),
    lng: lng.toFixed(5),
    radius: String(radiusMeters),
    ...(includeCommercial ? { includeCommercial: '1' } : {}),
  });

  const res = await fetch(`/api/osm/nearby-shops?${qs.toString()}`, {
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!res.ok) {
    throw new Error('Could not load nearby establishments right now.');
  }

  const parsed = await safeReadJson<{ elements?: OverpassElementRaw[] }>(res);
  const elements = Array.isArray(parsed?.elements) ? parsed.elements : [];

  const results: NearbyGoogleShop[] = [];
  const seenCoords = new Set<string>();

  for (const el of elements) {
    const elLat =
      typeof el.lat === 'number'
        ? el.lat
        : typeof el.center?.lat === 'number'
          ? el.center.lat
          : NaN;
    const elLng =
      typeof el.lon === 'number'
        ? el.lon
        : typeof el.center?.lon === 'number'
          ? el.center.lon
          : NaN;
    if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) continue;

    const tags = el.tags ?? {};
    const rawName = (tags.name || tags['name:en'] || '').trim();
    if (!rawName) continue;

    const shopTag = (tags.shop || '').trim().toLowerCase();
    const amenityTag = (tags.amenity || '').trim().toLowerCase();
    if (amenityTag && CLIENT_OSM_EXCLUDED_AMENITIES.has(amenityTag)) continue;
    if (
      CLIENT_NON_GROCERY_NAME_RE.test(rawName) &&
      !CLIENT_EXPLICIT_GROCERY_NAME_RE.test(rawName)
    ) {
      continue;
    }
    if (
      CLIENT_TRADERS_NAME_RE.test(rawName) &&
      !CLIENT_EXPLICIT_GROCERY_NAME_RE.test(rawName) &&
      shopTag !== 'supermarket' &&
      shopTag !== 'grocery'
    ) {
      continue;
    }

    let category: GoogleShopCategory | null = null;
    if (shopTag === 'supermarket') category = 'supermarket';
    else if (shopTag === 'grocery') category = 'grocery_store';
    else if (
      shopTag === 'convenience' ||
      shopTag === 'greengrocer' ||
      shopTag === 'dairy' ||
      shopTag === 'spices'
    ) {
      category = shopTag === 'convenience' ? 'convenience_store' : 'grocery_store';
    }
    if (!category) continue;

    const distKm = computeDistanceKm(lat, lng, elLat, elLng);
    if (distKm > radiusKm) continue;

    const norm = rawName.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const overlapsReg = registeredShops.some((reg) => {
      const regDistKm = computeDistanceKm(elLat, elLng, reg.lat, reg.lng);
      if (regDistKm <= 0.015) return true;
      if (regDistKm <= 0.055 && norm) {
        return (
          norm === (reg.nameEn ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() ||
          norm === (reg.nameKn ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
        );
      }
      return false;
    });
    if (overlapsReg) continue;

    const coordKey = `${elLat.toFixed(4)},${elLng.toFixed(4)},${norm}`;
    if (seenCoords.has(coordKey)) continue;
    seenCoords.add(coordKey);

    const osmFields: AddressFormFields = {
      houseNumber: (tags['addr:housenumber'] || '').trim(),
      streetName: (tags['addr:street'] || '').trim(),
      area: (tags['addr:suburb'] || tags['addr:neighbourhood'] || '').trim(),
      landmark: '',
      city: (tags['addr:city'] || '').trim(),
      pincode: (tags['addr:postcode'] || '').replace(/\D/g, '').slice(0, 6),
    };
    const tagAddress =
      (tags['addr:full'] || '').trim() || formatStructuredAddress(osmFields);

    results.push({
      id: `osm:${el.type ?? 'node'}:${el.id ?? results.length}`,
      name: rawName,
      category,
      primaryType: shopTag || amenityTag || null,
      primaryTypeDisplayName:
        OSM_TYPE_LABELS[shopTag] ||
        OSM_TYPE_LABELS[amenityTag] ||
        'Commercial Shop',
      lat: Number(elLat.toFixed(6)),
      lng: Number(elLng.toFixed(6)),
      distanceKm: distKm,
      formattedAddress: tagAddress || null,
      rating: null,
      userRatingCount: null,
      googleMapsURI: `https://www.google.com/maps/search/?api=1&query=${elLat.toFixed(6)},${elLng.toFixed(6)}`,
      phone: (tags.phone || tags['contact:phone'] || '').trim() || null,
      openingHoursText: (tags.opening_hours || '').trim() || null,
      source: 'osm',
      osmAddressFields: osmFields,
    });
  }

  return results.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 20);
}

/**
 * Resolves full address & details for an OSM-discovered shop using its coordinates & Nominatim reverse geocoding.
 */
export async function fetchOsmShopDetails(
  shop: NearbyGoogleShop,
  signal?: AbortSignal
): Promise<FetchedPlaceDetails> {
  let revFields = shop.osmAddressFields ?? { ...EMPTY_ADDRESS_FIELDS };
  let formattedAddress = shop.formattedAddress ?? '';

  try {
    const rev = await reverseGeocodeNominatim(shop.lat, shop.lng, signal);
    formattedAddress =
      formattedAddress && formattedAddress.length >= 10
        ? formattedAddress
        : rev.displayName;
    revFields = {
      houseNumber: revFields.houseNumber || rev.fields.houseNumber,
      streetName: revFields.streetName || rev.fields.streetName,
      area: revFields.area || rev.fields.area,
      landmark: revFields.landmark || shop.name,
      city: revFields.city || rev.fields.city,
      pincode: revFields.pincode || rev.fields.pincode,
    };
  } catch {
    if (!formattedAddress) {
      formattedAddress =
        formatStructuredAddress(revFields) ||
        `${shop.name}, ${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)}`;
    }
  }

  return {
    id: shop.id,
    name: shop.name,
    formattedAddress,
    lat: shop.lat,
    lng: shop.lng,
    fields: revFields,
    primaryType: shop.primaryType,
    primaryTypeDisplayName: shop.primaryTypeDisplayName,
    phone: shop.phone,
    openingHoursText: shop.openingHoursText,
    googleMapsURI: shop.googleMapsURI,
    source: 'osm',
  };
}
