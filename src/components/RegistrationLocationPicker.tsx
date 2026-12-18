import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AdvancedMarker,
  AdvancedMarkerAnchorPoint,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import {
  AlertCircle,
  AlertTriangle,
  Building2,
  CheckCircle2,
  Clock,
  Crosshair,
  Loader2,
  MapPin,
  Navigation,
  Phone,
  RefreshCw,
  Search,
  Store,
  X,
} from 'lucide-react';
import {
  computeDistanceKm,
  computeDistanceMeters,
  STORES,
} from '../data/stores';
import {
  ConfirmedLocationPayload,
  FetchedPlaceDetails,
  Language,
  NearbyGoogleShop,
  RegisteredShopDirectoryEntry,
} from '../types';
import {
  detectCurrentGpsPosition,
  fetchOsmShopDetails,
  formatStructuredAddress,
  reverseGeocodeNominatim,
  searchNearbyOsmShopsFallback,
  searchNominatimPlaces,
} from '../services/locationService';
import {
  candidateToNearbyGoogleShop,
  fetchGooglePlaceDetails,
  getGoogleShopCategoryLabel,
  isGeographicPlaceType,
  isGmpAuthFailed,
  isGmpQuotaExceeded,
  isNonGroceryBusiness,
  resolveGroceryCategoryFromTypes,
  searchGooglePlacesText,
  searchNearbyGoogleShops,
} from '../services/googlePlacesService';
import {
  AutocompleteOption,
  usePlacesAutocomplete,
} from '../hooks/usePlacesAutocomplete';
import { useGmpStatus } from '../hooks/useGmpStatus';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const DEFAULT_PICKER_CENTER: [number, number] = [13.9325, 75.5648];
const GMP_ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];
const GMP_MAP_ID = 'DEMO_MAP_ID';

const LeafletFallbackMap = lazyWithRetry(() =>
  import('./LeafletFallbackMap').then((m) => ({
    default: m.LeafletFallbackMap,
  }))
);

interface RegistrationLocationPickerProps {
  mode: 'shop' | 'customer';
  lang: Language;
  /** Existing registered KiranaSetu shops shown on the map with actual saved coordinates */
  existingShops: RegisteredShopDirectoryEntry[];
  /** When claiming a preset shop slot, exclude that slot's own coordinates from duplicate-location warnings */
  ignoreShopIdForDuplicateCheck?: string | null;
  /** Optional initial coordinates (e.g. when editing an existing shop or preset slot) */
  initialCoords?: { lat: number; lng: number } | null;
  initialAddress?: string;
  /** Currently confirmed location value controlled by parent form */
  confirmedLocation: ConfirmedLocationPayload | null;
  onConfirmLocation: (location: ConfirmedLocationPayload | null) => void;
  /** Emits true if the current pin conflicts with an already-registered shop (mode="shop") */
  onDuplicateConflictChange?: (conflict: {
    hasConflict: boolean;
    shopName?: string;
    distanceMeters?: number;
  }) => void;
  /** Emits rich fetched shop details when a discovered nearby shop/commercial establishment marker is selected */
  onShopPlaceSelected?: (details: FetchedPlaceDetails) => void;
}

const MapCameraController: React.FC<{
  target: { lat: number; lng: number };
  trigger: number;
  zoom?: number;
}> = ({ target, trigger, zoom = 16 }) => {
  const map = useMap();
  const lastTriggerRef = useRef(0);

  useEffect(() => {
    if (!map || trigger === 0 || trigger === lastTriggerRef.current) return;
    lastTriggerRef.current = trigger;
    map.panTo({ lat: target.lat, lng: target.lng });
    const currentZoom = map.getZoom() ?? 14;
    if (currentZoom < zoom) {
      map.setZoom(zoom);
    }
  }, [map, target.lat, target.lng, trigger, zoom]);

  return null;
};

const ExistingRegisteredShopMarker: React.FC<{
  shop: RegisteredShopDirectoryEntry;
  isSelected: boolean;
  onSelect: (shopId: string) => void;
  onClose: () => void;
}> = ({ shop, isSelected, onSelect, onClose }) => {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: shop.lat, lng: shop.lng }}
        anchorPoint={AdvancedMarkerAnchorPoint.BOTTOM}
        title={`${shop.nameEn} (Registered KiranaSetu Shop)`}
        onClick={() => onSelect(shop.shopId)}
        zIndex={isSelected ? 40 : 20}
      >
        <div className="flex flex-col items-center cursor-pointer">
          <div className="flex items-center gap-1 rounded-full border-2 border-white bg-[#236B48] px-2 py-0.5 text-[10px] font-bold text-white shadow-md whitespace-nowrap">
            <Store className="h-2.5 w-2.5 shrink-0" />
            <span className="max-w-[110px] truncate">{shop.nameEn}</span>
          </div>
          <div className="h-2 w-2 -mt-1 rotate-45 bg-[#236B48] border-r border-b border-white" />
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={onClose} maxWidth={230}>
          <div className="p-0.5 text-[#1F241F]">
            <p className="text-xs font-bold">{shop.nameEn}</p>
            <p className="mt-0.5 text-[11px] text-[#5F645E]">{shop.address}</p>
            <p className="mt-1 inline-flex items-center gap-1 rounded-full bg-[#EAF5EE] px-2 py-0.5 text-[10px] font-semibold text-[#236B48]">
              {shop.claimed
                ? 'Already Registered KiranaSetu Shop'
                : 'KiranaSetu Courtyard Shop'}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

const DiscoveredPlaceMarker: React.FC<{
  shop: NearbyGoogleShop;
  lang: Language;
  isSelected: boolean;
  isConfirmedForShop: boolean;
  hasDuplicateConflict: boolean;
  fetchingDetails: boolean;
  fetchedDetails: FetchedPlaceDetails | null;
  onSelect: (shop: NearbyGoogleShop) => void;
  onClose: () => void;
}> = ({
  shop,
  lang,
  isSelected,
  isConfirmedForShop,
  hasDuplicateConflict,
  fetchingDetails,
  fetchedDetails,
  onSelect,
  onClose,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const isSupermarket = shop.category === 'supermarket';
  const accent = isSupermarket ? '#4338CA' : '#0F766E';
  const softBg = isSupermarket ? '#EEF2FF' : '#F0FDFA';
  const softFg = isSupermarket ? '#3730A3' : '#115E59';
  const shortLabel =
    shop.name.length > 20 ? `${shop.name.slice(0, 19).trimEnd()}…` : shop.name;

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: shop.lat, lng: shop.lng }}
        anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
        title={`${shop.name} — Click to fetch details & confirm shop`}
        onClick={() => onSelect(shop)}
        zIndex={isSelected ? 45 : 15}
      >
        <div
          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 whitespace-nowrap cursor-pointer transition-transform ${
            isSelected ? 'scale-105' : 'hover:scale-105'
          }`}
          style={{
            borderColor: accent,
            borderWidth: '1.5px',
            backgroundColor: isSelected ? accent : softBg,
            color: isSelected ? '#FFFFFF' : softFg,
            boxShadow: '0 3px 10px -3px rgba(15,23,42,0.28)',
          }}
        >
          <Store
            className="h-2.5 w-2.5 shrink-0"
            style={{ color: isSelected ? '#FFFFFF' : accent }}
          />
          <span className="text-[10px] font-semibold leading-tight">
            {shortLabel}
          </span>
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow anchor={marker} onCloseClick={onClose} maxWidth={265}>
          <div className="p-0.5 text-[#1F241F] min-w-[210px]">
            <div className="flex items-center gap-1.5 mb-1">
              <span
                className="rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                style={{ backgroundColor: softBg, color: softFg }}
              >
                {shop.primaryTypeDisplayName ||
                  getGoogleShopCategoryLabel(shop.category, lang)}
              </span>
              <span className="text-[9.5px] font-medium text-[#5F645E]">
                {shop.source === 'osm' ? 'OSM Places' : 'Google Places'}
              </span>
            </div>
            <p className="text-xs font-bold leading-snug">
              {fetchedDetails?.name || shop.name}
            </p>
            <p className="mt-0.5 text-[11px] text-[#5F645E]">
              {fetchedDetails?.formattedAddress ||
                shop.formattedAddress ||
                `${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)}`}
            </p>
            {fetchedDetails?.phone && (
              <p className="mt-1 flex items-center gap-1 text-[10.5px] text-[#4D524C]">
                <Phone className="h-2.5 w-2.5 shrink-0 text-[#236B48]" />
                <span>{fetchedDetails.phone}</span>
              </p>
            )}
            {fetchedDetails?.openingHoursText && (
              <p className="mt-0.5 flex items-center gap-1 text-[10px] text-[#5F645E]">
                <Clock className="h-2.5 w-2.5 shrink-0 text-[#236B48]" />
                <span className="truncate">{fetchedDetails.openingHoursText}</span>
              </p>
            )}
            <div
              className={`mt-1.5 flex items-center gap-1 text-[10px] font-semibold ${
                hasDuplicateConflict ? 'text-rose-700' : 'text-[#236B48]'
              }`}
            >
              {fetchingDetails ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Fetching full shop details...</span>
                </>
              ) : hasDuplicateConflict ? (
                <>
                  <AlertTriangle className="h-3 w-3 shrink-0" />
                  <span>Within 50 m of an already-registered shop</span>
                </>
              ) : isConfirmedForShop ? (
                <>
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                  <span>Details fetched &amp; shop confirmed</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3 w-3 shrink-0" />
                  <span>Selected &amp; populated form</span>
                </>
              )}
            </div>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

export const RegistrationLocationPicker: React.FC<
  RegistrationLocationPickerProps
> = ({
  mode,
  lang,
  existingShops,
  ignoreShopIdForDuplicateCheck,
  initialCoords,
  initialAddress,
  confirmedLocation,
  onConfirmLocation,
  onDuplicateConflictChange,
  onShopPlaceSelected,
}) => {
  const gmp = useGmpStatus();
  const placesLib = useMapsLibrary('places');

  const [pin, setPin] = useState<{ lat: number; lng: number }>(() => ({
    lat:
      confirmedLocation?.lat ?? initialCoords?.lat ?? DEFAULT_PICKER_CENTER[0],
    lng:
      confirmedLocation?.lng ?? initialCoords?.lng ?? DEFAULT_PICKER_CENTER[1],
  }));
  const [cameraTrigger, setCameraTrigger] = useState(0);
  const [selectedExistingShopId, setSelectedExistingShopId] = useState<
    string | null
  >(null);

  // Nearby grocery shop & remote searched shop discovery state (shop mode)
  const [discoveredShops, setDiscoveredShops] = useState<NearbyGoogleShop[]>(
    []
  );
  const [searchedShops, setSearchedShops] = useState<NearbyGoogleShop[]>([]);
  const [discoveringNearby, setDiscoveringNearby] = useState(false);
  const [discoveryNote, setDiscoveryNote] = useState<string | null>(null);
  const [selectedDiscoveredShopId, setSelectedDiscoveredShopId] = useState<
    string | null
  >(null);
  const [fetchingPlaceDetails, setFetchingPlaceDetails] = useState(false);
  const [selectedPlaceDetails, setSelectedPlaceDetails] =
    useState<FetchedPlaceDetails | null>(null);
  const [scanTrigger, setScanTrigger] = useState(0);

  const [formattedAddress, setFormattedAddress] = useState(
    confirmedLocation?.formattedAddress || initialAddress || ''
  );
  const [houseNumber, setHouseNumber] = useState(
    confirmedLocation?.houseNumber || ''
  );
  const [streetName, setStreetName] = useState(
    confirmedLocation?.streetName || ''
  );
  const [area, setArea] = useState(confirmedLocation?.area || '');
  const [landmark, setLandmark] = useState(confirmedLocation?.landmark || '');
  const [city, setCity] = useState(confirmedLocation?.city || '');
  const [pincode, setPincode] = useState(confirmedLocation?.pincode || '');
  const [placeId, setPlaceId] = useState<string | undefined>(
    confirmedLocation?.placeId
  );

  const [detectingGps, setDetectingGps] = useState(false);
  const [gpsStatusMsg, setGpsStatusMsg] = useState<string | null>(null);
  const [gpsDenied, setGpsDenied] = useState(false);
  const [geocoding, setGeocoding] = useState(false);
  const [searchingManual, setSearchingManual] = useState(false);
  const [manualSearchResults, setManualSearchResults] = useState<
    AutocompleteOption[]
  >([]);
  const [manualSearchError, setManualSearchError] = useState<string | null>(
    null
  );
  const [showDropdown, setShowDropdown] = useState(false);
  const [hasInteractedWithPin, setHasInteractedWithPin] = useState(
    Boolean(confirmedLocation)
  );

  const geocodeAbortRef = useRef<AbortController | null>(null);
  const geocodeTimerRef = useRef<number | null>(null);
  const placeDetailsAbortRef = useRef<AbortController | null>(null);
  const autoDetectedOnceRef = useRef(false);
  const lastDiscoveredKeyRef = useRef<string | null>(null);
  const lastScanTriggerRef = useRef(0);

  const autocomplete = usePlacesAutocomplete({
    biasCenter: pin,
    enabled: true,
    mode,
  });

  // Fallback list of existing shops so map always renders saved coordinates
  const displayShops = useMemo<RegisteredShopDirectoryEntry[]>(() => {
    if (existingShops.length > 0) return existingShops;
    return STORES.map((s) => ({
      shopId: s.id,
      nameEn: s.nameEn,
      nameKn: s.nameKn,
      areaEn: s.areaEn,
      address: s.addressEn,
      lat: s.lat,
      lng: s.lng,
      claimed: false,
      isCustomShop: false,
    }));
  }, [existingShops]);

  // Merge explicitly searched grocery shops with nearby discovered grocery shops
  const visibleMapShops = useMemo<NearbyGoogleShop[]>(() => {
    const merged: NearbyGoogleShop[] = [];
    const seenIds = new Set<string>();

    for (const shop of [...searchedShops, ...discoveredShops]) {
      if (!shop.id || seenIds.has(shop.id)) continue;
      if (isNonGroceryBusiness({ name: shop.name, primaryType: shop.primaryType })) {
        continue;
      }
      const overlapsExisting = displayShops.some(
        (reg) => computeDistanceMeters(shop.lat, shop.lng, reg.lat, reg.lng) <= 15
      );
      if (overlapsExisting) continue;
      seenIds.add(shop.id);
      merged.push(shop);
    }

    return merged;
  }, [searchedShops, discoveredShops, displayShops]);

  // Duplicate location proximity check for mode="shop" (within 50 meters of an existing registered shop)
  const proximityConflict = useMemo(() => {
    if (mode !== 'shop') return null;
    for (const shop of displayShops) {
      if (
        ignoreShopIdForDuplicateCheck &&
        shop.shopId === ignoreShopIdForDuplicateCheck
      ) {
        continue;
      }
      const distM = computeDistanceMeters(pin.lat, pin.lng, shop.lat, shop.lng);
      if (distM <= 50) {
        return { shop, distanceMeters: distM };
      }
    }
    return null;
  }, [mode, displayShops, ignoreShopIdForDuplicateCheck, pin.lat, pin.lng]);

  useEffect(() => {
    onDuplicateConflictChange?.(
      proximityConflict
        ? {
            hasConflict: true,
            shopName: proximityConflict.shop.nameEn,
            distanceMeters: proximityConflict.distanceMeters,
          }
        : { hasConflict: false }
    );
  }, [proximityConflict, onDuplicateConflictChange]);

  // Nearest registered KiranaSetu shop preview for customers
  const nearestShopPreview = useMemo(() => {
    if (displayShops.length === 0) return null;
    let best: { shop: RegisteredShopDirectoryEntry; distanceKm: number } | null =
      null;
    for (const shop of displayShops) {
      const distKm = computeDistanceKm(pin.lat, pin.lng, shop.lat, shop.lng);
      if (!best || distKm < best.distanceKm) {
        best = { shop, distanceKm: distKm };
      }
    }
    return best;
  }, [displayShops, pin.lat, pin.lng]);

  const buildPayload = useCallback(
    (overrides?: Partial<ConfirmedLocationPayload>): ConfirmedLocationPayload => {
      const nextHouse = overrides?.houseNumber ?? houseNumber;
      const nextStreet = overrides?.streetName ?? streetName;
      const nextArea = overrides?.area ?? area;
      const nextLandmark = overrides?.landmark ?? landmark;
      const nextCity = overrides?.city ?? city;
      const nextPincode = overrides?.pincode ?? pincode;
      const nextLat = overrides?.lat ?? pin.lat;
      const nextLng = overrides?.lng ?? pin.lng;
      const structured = formatStructuredAddress({
        houseNumber: nextHouse,
        streetName: nextStreet,
        area: nextArea,
        landmark: nextLandmark,
        city: nextCity,
        pincode: nextPincode,
      });
      const candidateFormatted = (
        overrides?.formattedAddress ?? formattedAddress
      ).trim();
      const resolvedFormatted = candidateFormatted || structured;

      return {
        formattedAddress:
          resolvedFormatted.length >= 5
            ? resolvedFormatted.slice(0, 240)
            : structured.slice(0, 240),
        lat: Number(nextLat.toFixed(6)),
        lng: Number(nextLng.toFixed(6)),
        houseNumber: nextHouse.trim().slice(0, 80),
        streetName: nextStreet.trim().slice(0, 120),
        area: nextArea.trim().slice(0, 120),
        landmark: nextLandmark.trim().slice(0, 120),
        city: nextCity.trim().slice(0, 80),
        pincode: nextPincode.trim().slice(0, 12),
        placeId: overrides?.placeId ?? placeId,
      };
    },
    [
      houseNumber,
      streetName,
      area,
      landmark,
      city,
      pincode,
      pin.lat,
      pin.lng,
      formattedAddress,
      placeId,
    ]
  );

  const runReverseGeocode = useCallback(
    (lat: number, lng: number, autoConfirmAfterGeocode = false) => {
      if (geocodeTimerRef.current) window.clearTimeout(geocodeTimerRef.current);
      if (geocodeAbortRef.current) geocodeAbortRef.current.abort();

      setGeocoding(true);
      geocodeTimerRef.current = window.setTimeout(async () => {
        const controller = new AbortController();
        geocodeAbortRef.current = controller;
        try {
          const res = await reverseGeocodeNominatim(lat, lng, controller.signal);
          setFormattedAddress(res.displayName);
          setHouseNumber((prev) => prev || res.fields.houseNumber);
          setStreetName(res.fields.streetName);
          setArea(res.fields.area);
          setLandmark(res.fields.landmark);
          setCity(res.fields.city);
          setPincode(res.fields.pincode);
          setPlaceId(undefined);

          if (autoConfirmAfterGeocode && res.displayName.trim().length >= 5) {
            onConfirmLocation({
              formattedAddress: res.displayName.trim().slice(0, 240),
              lat: Number(lat.toFixed(6)),
              lng: Number(lng.toFixed(6)),
              houseNumber: res.fields.houseNumber.trim().slice(0, 80),
              streetName: res.fields.streetName.trim().slice(0, 120),
              area: res.fields.area.trim().slice(0, 120),
              landmark: res.fields.landmark.trim().slice(0, 120),
              city: res.fields.city.trim().slice(0, 80),
              pincode: res.fields.pincode.trim().slice(0, 12),
            });
          }
        } catch (err) {
          if (err instanceof DOMException && err.name === 'AbortError') return;
        } finally {
          setGeocoding(false);
        }
      }, 280);
    },
    [onConfirmLocation]
  );

  // Discover nearby shops and commercial establishments around the map pin (mode="shop")
  const pinDiscoverLatKey = pin.lat.toFixed(3);
  const pinDiscoverLngKey = pin.lng.toFixed(3);
  const displayShopsRef = useRef(displayShops);
  displayShopsRef.current = displayShops;

  useEffect(() => {
    if (mode !== 'shop' || !gmp.configLoaded) return;

    const useGooglePlaces =
      Boolean(placesLib) &&
      gmp.canUseGoogleMaps &&
      !isGmpQuotaExceeded() &&
      !isGmpAuthFailed();
    const providerKey = useGooglePlaces ? 'gmp' : 'osm';
    const requestKey = `${providerKey}:${pinDiscoverLatKey},${pinDiscoverLngKey},${scanTrigger}`;
    if (lastDiscoveredKeyRef.current === requestKey) return;

    const forceRefresh = scanTrigger !== lastScanTriggerRef.current;
    lastScanTriggerRef.current = scanTrigger;

    let cancelled = false;
    const controller = new AbortController();
    const latNum = Number(pinDiscoverLatKey);
    const lngNum = Number(pinDiscoverLngKey);

    setDiscoveringNearby(true);
    setDiscoveryNote(null);

    const runDiscovery = async () => {
      try {
        let shops: NearbyGoogleShop[] = [];
        if (useGooglePlaces && placesLib) {
          try {
            shops = await searchNearbyGoogleShops({
              placesLib,
              lat: latNum,
              lng: lngNum,
              radiusKm: 2,
              forceRefresh,
              includeCommercial: false,
              registeredShops: displayShopsRef.current,
            });
          } catch {
            // Gracefully fall back to Overpass if Places JS errors or is blocked
            shops = await searchNearbyOsmShopsFallback({
              lat: latNum,
              lng: lngNum,
              radiusKm: 2,
              includeCommercial: false,
              registeredShops: displayShopsRef.current,
              signal: controller.signal,
            });
          }
        } else {
          shops = await searchNearbyOsmShopsFallback({
            lat: latNum,
            lng: lngNum,
            radiusKm: 2,
            includeCommercial: false,
            registeredShops: displayShopsRef.current,
            signal: controller.signal,
          });
        }

        if (cancelled) return;
        lastDiscoveredKeyRef.current = requestKey;
        setDiscoveredShops(shops);
        if (shops.length === 0) {
          setDiscoveryNote(
            lang === 'kn'
              ? 'ಈ ಪ್ರದೇಶದ ಸುತ್ತ ದಿನಸಿ/ಕಿರಾಣಿ ಅಂಗಡಿಗಳು ಕಂಡುಬಂದಿಲ್ಲ — ಹುಡುಕಿ ಅಥವಾ ನಕ್ಷೆಯಲ್ಲಿ ಪಿನ್ ಇರಿಸಿ.'
              : 'No nearby grocery or kirana stores listed right here — search your shop name/area above or drop the pin manually.'
          );
        }
      } catch {
        if (cancelled) return;
        lastDiscoveredKeyRef.current = requestKey;
        setDiscoveryNote(null);
      } finally {
        if (!cancelled) {
          setDiscoveringNearby(false);
        }
      }
    };

    const timer = window.setTimeout(() => {
      void runDiscovery();
    }, 320);

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [
    mode,
    gmp.configLoaded,
    gmp.canUseGoogleMaps,
    placesLib,
    pinDiscoverLatKey,
    pinDiscoverLngKey,
    scanTrigger,
    lang,
  ]);

  const handleDetectGps = useCallback(
    async (silentIfDenied = false) => {
      setDetectingGps(true);
      setGpsStatusMsg(null);
      setGpsDenied(false);
      try {
        const result = await detectCurrentGpsPosition(lang);
        if (!result.ok) {
          setGpsDenied(true);
          setGpsStatusMsg(
            silentIfDenied
              ? lang === 'kn'
                ? 'GPS ಅನುಮತಿ ನಿರಾಕರಿಸಲಾಗಿದೆ — ಕೆಳಗಿನ ನಕ್ಷೆಯಲ್ಲಿ ಕ್ಲಿಕ್ ಮಾಡಿ ಅಥವಾ ಹುಡುಕಿ ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ.'
                : 'Location access not granted — search above or click/drag the pin on the map to set your exact location manually.'
              : result.message
          );
          return;
        }
        const coords = result.location;
        setPin({ lat: coords.lat, lng: coords.lng });
        setCameraTrigger((n) => n + 1);
        setHasInteractedWithPin(true);
        setSelectedDiscoveredShopId(null);
        setSelectedPlaceDetails(null);
        setGpsStatusMsg(
          lang === 'kn'
            ? 'ನಿಮ್ಮ ಪ್ರಸ್ತುತ GPS ಸ್ಥಳವನ್ನು ಗುರುತಿಸಲಾಗಿದೆ. ಹತ್ತಿರದ ಅಂಗಡಿಯನ್ನು ಕ್ಲಿಕ್ ಮಾಡಿ ಅಥವಾ ಪಿನ್ ಎಳೆಯಿರಿ.'
            : 'Current location detected via GPS. Click a nearby shop marker to auto-fill details, or drag the pin.'
        );
        runReverseGeocode(coords.lat, coords.lng, mode === 'customer');
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Location permission denied. Search or click on the map to place your pin manually.';
        setGpsDenied(true);
        setGpsStatusMsg(
          silentIfDenied
            ? lang === 'kn'
              ? 'GPS ಅನುಮತಿ ನಿರಾಕರಿಸಲಾಗಿದೆ — ಕೆಳಗಿನ ನಕ್ಷೆಯಲ್ಲಿ ಕ್ಲಿಕ್ ಮಾಡಿ ಅಥವಾ ಹುಡುಕಿ ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಆಯ್ಕೆಮಾಡಿ.'
              : 'Location access not granted — search above or click/drag the pin on the map to set your exact location manually.'
            : msg
        );
      } finally {
        setDetectingGps(false);
      }
    },
    [lang, mode, runReverseGeocode]
  );

  // Automatically detect GPS location on mount in shop mode (with graceful manual fallback if denied)
  useEffect(() => {
    if (mode !== 'shop' || autoDetectedOnceRef.current) return;
    autoDetectedOnceRef.current = true;
    if (initialCoords) {
      setPin(initialCoords);
      setCameraTrigger((n) => n + 1);
      if (!initialAddress) {
        runReverseGeocode(initialCoords.lat, initialCoords.lng, false);
      }
      return;
    }
    void handleDetectGps(true);
  }, [mode, initialCoords, initialAddress, handleDetectGps, runReverseGeocode]);

  // Sync pin ONLY when parent changes initialCoords (e.g. claiming preset shop slots)
  useEffect(() => {
    if (!initialCoords) return;
    setPin(initialCoords);
    setCameraTrigger((n) => n + 1);
    if (initialAddress) {
      setFormattedAddress(initialAddress);
    }
  }, [initialCoords?.lat, initialCoords?.lng, initialAddress]);

  useEffect(() => {
    return () => {
      if (geocodeTimerRef.current) window.clearTimeout(geocodeTimerRef.current);
      if (geocodeAbortRef.current) geocodeAbortRef.current.abort();
      if (placeDetailsAbortRef.current) placeDetailsAbortRef.current.abort();
    };
  }, []);

  const applyResolvedDetailsToForm = useCallback(
    (
      details: FetchedPlaceDetails,
      options?: { autoPopulateShop?: boolean }
    ) => {
      const nextLat = Number(details.lat.toFixed(6));
      const nextLng = Number(details.lng.toFixed(6));
      setPin({ lat: nextLat, lng: nextLng });
      setCameraTrigger((n) => n + 1);
      setHasInteractedWithPin(true);
      setSelectedPlaceDetails(details);

      const structured = formatStructuredAddress(details.fields);
      const nextFormatted = (details.formattedAddress || structured).slice(
        0,
        240
      );

      setFormattedAddress(nextFormatted);
      setHouseNumber(details.fields.houseNumber || '');
      setStreetName(details.fields.streetName || '');
      setArea(details.fields.area || '');
      setLandmark(details.fields.landmark || '');
      setCity(details.fields.city || '');
      setPincode(details.fields.pincode || '');
      setPlaceId(details.id);

      if (mode === 'shop' && options?.autoPopulateShop !== false) {
        onShopPlaceSelected?.(details);
      }

      const payload: ConfirmedLocationPayload = {
        formattedAddress: nextFormatted,
        lat: nextLat,
        lng: nextLng,
        houseNumber: details.fields.houseNumber.slice(0, 80),
        streetName: details.fields.streetName.slice(0, 120),
        area: details.fields.area.slice(0, 120),
        landmark: details.fields.landmark.slice(0, 120),
        city: details.fields.city.slice(0, 80),
        pincode: details.fields.pincode.slice(0, 12),
        placeId: details.id,
      };

      if (mode === 'customer') {
        onConfirmLocation(payload);
      } else {
        const hasConflict = displayShopsRef.current.some((s) => {
          if (
            ignoreShopIdForDuplicateCheck &&
            s.shopId === ignoreShopIdForDuplicateCheck
          ) {
            return false;
          }
          return computeDistanceMeters(nextLat, nextLng, s.lat, s.lng) <= 50;
        });
        onConfirmLocation(hasConflict || nextFormatted.length < 5 ? null : payload);
      }
    },
    [ignoreShopIdForDuplicateCheck, mode, onConfirmLocation, onShopPlaceSelected]
  );

  const upsertSearchedShopMarker = useCallback(
    (
      details: Pick<
        FetchedPlaceDetails,
        | 'id'
        | 'name'
        | 'formattedAddress'
        | 'lat'
        | 'lng'
        | 'primaryType'
        | 'primaryTypeDisplayName'
        | 'googleMapsURI'
        | 'source'
        | 'fields'
      >,
      types?: string[]
    ) => {
      if (!details.id || !details.name.trim()) return;
      if (isGeographicPlaceType(details.primaryType, types)) return;
      if (
        isNonGroceryBusiness({
          name: details.name,
          primaryType: details.primaryType,
          types,
        })
      ) {
        return;
      }

      const category =
        resolveGroceryCategoryFromTypes(details.primaryType, types) ??
        'grocery_store';

      const markerShop: NearbyGoogleShop = {
        id: details.id,
        name: details.name.trim(),
        category,
        primaryType: details.primaryType ?? null,
        primaryTypeDisplayName: details.primaryTypeDisplayName ?? null,
        lat: Number(details.lat.toFixed(6)),
        lng: Number(details.lng.toFixed(6)),
        distanceKm: 0,
        formattedAddress: details.formattedAddress || null,
        rating: null,
        userRatingCount: null,
        googleMapsURI: details.googleMapsURI ?? null,
        source: details.source === 'osm' ? 'osm' : 'google_places',
        osmAddressFields: details.fields,
      };

      setSearchedShops((prev) => [
        markerShop,
        ...prev.filter((s) => s.id !== markerShop.id),
      ]);
      setSelectedDiscoveredShopId(markerShop.id);
    },
    []
  );

  // Clicking a nearby or searched grocery shop marker fetches full place details, fills form & confirms coordinates
  const handleSelectDiscoveredShop = useCallback(
    async (shop: NearbyGoogleShop) => {
      if (placeDetailsAbortRef.current) placeDetailsAbortRef.current.abort();
      const controller = new AbortController();
      placeDetailsAbortRef.current = controller;

      setSelectedExistingShopId(null);
      setSelectedDiscoveredShopId(shop.id);
      setSearchedShops((prev) =>
        prev.some((s) => s.id === shop.id) ? prev : [shop, ...prev]
      );
      setPin({ lat: shop.lat, lng: shop.lng });
      setCameraTrigger((n) => n + 1);
      setHasInteractedWithPin(true);
      setFetchingPlaceDetails(true);
      setGpsStatusMsg(null);
      setShowDropdown(false);

      try {
        let details: FetchedPlaceDetails | null = null;
        if (
          shop.source !== 'osm' &&
          placesLib &&
          gmp.canUseGoogleMaps &&
          !isGmpQuotaExceeded() &&
          !isGmpAuthFailed()
        ) {
          try {
            details = await fetchGooglePlaceDetails(placesLib, shop.id);
          } catch {
            details = null;
          }
        }

        if (!details) {
          details = await fetchOsmShopDetails(shop, controller.signal);
        }

        if (controller.signal.aborted) return;

        // Fill any missing name/address cleanly using the discovered marker fallback
        const mergedDetails: FetchedPlaceDetails = {
          ...details,
          name: details.name || shop.name,
          formattedAddress:
            details.formattedAddress ||
            shop.formattedAddress ||
            `${shop.name}, ${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)}`,
          primaryTypeDisplayName:
            details.primaryTypeDisplayName || shop.primaryTypeDisplayName,
        };

        applyResolvedDetailsToForm(mergedDetails, { autoPopulateShop: true });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Fallback so clicking a marker always selects its coordinates and known info
        applyResolvedDetailsToForm(
          {
            id: shop.id,
            name: shop.name,
            formattedAddress:
              shop.formattedAddress ||
              `${shop.name} (${shop.lat.toFixed(5)}, ${shop.lng.toFixed(5)})`,
            lat: shop.lat,
            lng: shop.lng,
            fields: shop.osmAddressFields ?? {
              houseNumber: '',
              streetName: '',
              area: '',
              landmark: shop.name,
              city: '',
              pincode: '',
            },
            primaryType: shop.primaryType,
            primaryTypeDisplayName: shop.primaryTypeDisplayName,
            phone: shop.phone,
            openingHoursText: shop.openingHoursText,
            googleMapsURI: shop.googleMapsURI,
            source: shop.source ?? 'osm',
          },
          { autoPopulateShop: true }
        );
      } finally {
        if (placeDetailsAbortRef.current === controller) {
          setFetchingPlaceDetails(false);
        }
      }
    },
    [applyResolvedDetailsToForm, gmp.canUseGoogleMaps, placesLib]
  );

  const handlePinMoved = useCallback(
    (lat: number, lng: number) => {
      setSelectedDiscoveredShopId(null);
      setSelectedPlaceDetails(null);
      setPin({ lat, lng });
      setHasInteractedWithPin(true);
      onConfirmLocation(null);
      runReverseGeocode(lat, lng, false);
    },
    [onConfirmLocation, runReverseGeocode]
  );

  const handleSelectAutocomplete = async (option: AutocompleteOption) => {
    const resolved = await autocomplete.selectSuggestion(option);
    if (!resolved) return;
    setShowDropdown(false);
    setManualSearchResults([]);
    setManualSearchError(null);
    autocomplete.setInputValue(resolved.formattedAddress);

    // If this was a Google Place in shop mode, fetch full details & pin the shop marker on the map
    if (
      mode === 'shop' &&
      resolved.placeId &&
      placesLib &&
      gmp.canUseGoogleMaps &&
      !isGmpQuotaExceeded() &&
      !isGmpAuthFailed()
    ) {
      try {
        const fullDetails = await fetchGooglePlaceDetails(
          placesLib,
          resolved.placeId
        );
        if (fullDetails) {
          const isAreaOnly = isGeographicPlaceType(
            fullDetails.primaryType,
            resolved.types
          );
          if (!isAreaOnly) {
            upsertSearchedShopMarker(fullDetails, resolved.types);
            applyResolvedDetailsToForm(fullDetails, {
              autoPopulateShop: true,
            });
          } else {
            setSelectedDiscoveredShopId(null);
            setSelectedPlaceDetails(null);
            applyResolvedDetailsToForm(fullDetails, {
              autoPopulateShop: false,
            });
            setGpsStatusMsg(
              lang === 'kn'
                ? `${fullDetails.name || resolved.formattedAddress} ಪ್ರದೇಶಕ್ಕೆ ನಕ್ಷೆ ಸರಿಸಲಾಗಿದೆ — ನಿಮ್ಮ ದಿನಸಿ ಅಂಗಡಿ ಐಕಾನ್ ಕ್ಲಿಕ್ ಮಾಡಿ.`
                : `Map moved to ${fullDetails.name || resolved.formattedAddress}. Click your grocery shop icon on the map to fetch full details and confirm.`
            );
          }
          return;
        }
      } catch {
        // Fall through to resolved autocomplete fields
      }
    }

    const isAreaOnly = isGeographicPlaceType(
      resolved.primaryType,
      resolved.types
    );
    const hasShopName = Boolean(
      mode === 'shop' && !isAreaOnly && resolved.name?.trim()
    );

    if (hasShopName && resolved.placeId) {
      const shopDetails: FetchedPlaceDetails = {
        id: resolved.placeId,
        name: resolved.name!.trim(),
        formattedAddress: resolved.formattedAddress,
        lat: resolved.lat,
        lng: resolved.lng,
        fields: resolved.fields,
        primaryType: resolved.primaryType ?? null,
        primaryTypeDisplayName: null,
        phone: null,
        openingHoursText: null,
        googleMapsURI: null,
        source: 'google_places',
      };
      upsertSearchedShopMarker(shopDetails, resolved.types);
      applyResolvedDetailsToForm(shopDetails, { autoPopulateShop: true });
      return;
    }

    setPin({ lat: resolved.lat, lng: resolved.lng });
    setCameraTrigger((n) => n + 1);
    setHasInteractedWithPin(true);
    setFormattedAddress(resolved.formattedAddress);
    setHouseNumber(resolved.fields.houseNumber || '');
    setStreetName(resolved.fields.streetName || '');
    setArea(resolved.fields.area || '');
    setLandmark(resolved.fields.landmark || '');
    setCity(resolved.fields.city || '');
    setPincode(resolved.fields.pincode || '');
    setPlaceId(resolved.placeId);

    const payload: ConfirmedLocationPayload = {
      formattedAddress: resolved.formattedAddress.slice(0, 240),
      lat: Number(resolved.lat.toFixed(6)),
      lng: Number(resolved.lng.toFixed(6)),
      houseNumber: resolved.fields.houseNumber.slice(0, 80),
      streetName: resolved.fields.streetName.slice(0, 120),
      area: resolved.fields.area.slice(0, 120),
      landmark: resolved.fields.landmark.slice(0, 120),
      city: resolved.fields.city.slice(0, 80),
      pincode: resolved.fields.pincode.slice(0, 12),
      placeId: resolved.placeId,
    };

    if (mode === 'customer') {
      onConfirmLocation(payload);
    } else {
      const hasConflict = displayShops.some((s) => {
        if (
          ignoreShopIdForDuplicateCheck &&
          s.shopId === ignoreShopIdForDuplicateCheck
        ) {
          return false;
        }
        return (
          computeDistanceMeters(resolved.lat, resolved.lng, s.lat, s.lng) <= 50
        );
      });
      onConfirmLocation(hasConflict ? null : payload);
    }
  };

  // Explicit manual search submit (Enter key or Search button click)
  const handleManualSearchSubmit = async () => {
    const q = autocomplete.inputValue.trim();
    if (q.length < 2) return;

    setSearchingManual(true);
    setManualSearchError(null);
    setManualSearchResults([]);
    setShowDropdown(true);

    try {
      let candidates = [];
      if (
        placesLib &&
        gmp.canUseGoogleMaps &&
        !isGmpQuotaExceeded() &&
        !isGmpAuthFailed()
      ) {
        try {
          candidates = await searchGooglePlacesText(placesLib, q, pin, {
            shopMode: mode === 'shop',
          });
        } catch {
          candidates = await searchNominatimPlaces(q);
        }
      } else {
        candidates = await searchNominatimPlaces(q);
      }

      if (candidates.length === 0) {
        setManualSearchError(
          lang === 'kn'
            ? `"${q}" ಗೆ ಯಾವುದೇ ದಿನಸಿ ಅಂಗಡಿ ಅಥವಾ ಸ್ಥಳ ಕಂಡುಬಂದಿಲ್ಲ.`
            : mode === 'shop'
              ? `No matching grocery shop or area found for "${q}". Try adding your town/area (e.g., "Sri Lakshmi Kirana, Shivamogga").`
              : `No matching location found for "${q}". Try adding your city (e.g., "Gandhi Bazaar, Shivamogga").`
        );
        return;
      }

      // In shop mode, immediately render all matching grocery shop candidates on the map
      // and pan the map to the remote location so the owner can see & click their exact shop icon!
      if (mode === 'shop') {
        const matchedMapShops = candidates
          .map((c) => candidateToNearbyGoogleShop(c, pin.lat, pin.lng))
          .filter((s): s is NearbyGoogleShop => s !== null);

        if (matchedMapShops.length > 0) {
          setSearchedShops(matchedMapShops);
        }

        const primaryFocus = matchedMapShops[0] ?? candidates[0];
        setPin({ lat: primaryFocus.lat, lng: primaryFocus.lng });
        setCameraTrigger((n) => n + 1);
        setHasInteractedWithPin(true);
      }

      const mapped: AutocompleteOption[] = candidates.map((c, idx) => ({
        id: c.placeId || `manual_${idx}_${c.lat.toFixed(5)}_${c.lng.toFixed(5)}`,
        primaryText: c.shortTitle,
        secondaryText: c.subtitle,
        fullText: c.displayName,
        source: 'nominatim' as const,
        nominatimCandidate: c,
        types: c.types,
      }));

      if (mapped.length === 1) {
        await handleSelectAutocomplete(mapped[0]);
      } else {
        setManualSearchResults(mapped);
        if (mode === 'shop') {
          setGpsStatusMsg(
            lang === 'kn'
              ? 'ನಕ್ಷೆಯಲ್ಲಿ ತೋರಿಸಲಾದ ನಿಮ್ಮ ದಿನಸಿ ಅಂಗಡಿ ಐಕಾನ್ ಅನ್ನು ಕ್ಲಿಕ್ ಮಾಡಿ ವಿವರ ದೃಢೀಕರಿಸಿ.'
              : 'Map moved to search results. Click your grocery shop icon on the map (or choose from the list) to fetch all details and confirm.'
          );
        }
      }
    } catch {
      setManualSearchError(
        'Search is temporarily busy. Click directly on the map to place your pin.'
      );
    } finally {
      setSearchingManual(false);
    }
  };

  const handleConfirmClick = () => {
    if (mode === 'shop' && proximityConflict) {
      onConfirmLocation(null);
      return;
    }
    const payload = buildPayload();
    if (payload.formattedAddress.trim().length < 5) {
      return;
    }
    onConfirmLocation(payload);
  };

  const isConfirmed =
    Boolean(confirmedLocation) &&
    Math.abs((confirmedLocation?.lat ?? 0) - pin.lat) < 0.0005 &&
    Math.abs((confirmedLocation?.lng ?? 0) - pin.lng) < 0.0005 &&
    (confirmedLocation?.formattedAddress.trim().length ?? 0) >= 5;

  const activeDropdownOptions =
    autocomplete.suggestions.length > 0
      ? autocomplete.suggestions
      : manualSearchResults;

  const useInteractiveGoogleMap = gmp.canUseGoogleMaps;

  return (
    <div className="rounded-2xl border border-[#E5DFD3] bg-[#FCFBF7] p-3.5 space-y-3">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className={`flex h-7 w-7 items-center justify-center rounded-lg ${
              mode === 'shop'
                ? 'bg-[#FDF0EB] text-[#B84A27]'
                : 'bg-[#EAF5EE] text-[#236B48]'
            }`}
          >
            <MapPin className="h-4 w-4" />
          </span>
          <div>
            <p className="text-xs font-bold text-[#1F241F]">
              {mode === 'shop'
                ? lang === 'kn'
                  ? 'Google Maps ಅಂಗಡಿ ಸ್ಥಳ ನೋಂದಣಿ *'
                  : 'Google Maps Shop Discovery & Location Pin *'
                : lang === 'kn'
                  ? 'ಕಡ್ಡಾಯ ಗ್ರಾಹಕ ವಿತರಣಾ ವಿಳಾಸ (Google Maps) *'
                  : 'Mandatory Delivery Address (Google Maps) *'}
            </p>
            <p className="text-[11px] text-[#5F645E]">
              {mode === 'shop'
                ? lang === 'kn'
                  ? 'ಹತ್ತಿರದ ಅಂಗಡಿ ಮಾರ್ಕರ್ ಕ್ಲಿಕ್ ಮಾಡಿ ವಿವರ ತುಂಬಿ ಅಥವಾ ಹೊಸ ಪಿನ್ ಎಳೆಯಿರಿ.'
                  : 'Click a discovered shop marker to auto-fill details, search a location, or drag the terracotta pin.'
                : lang === 'kn'
                  ? 'ವಿಳಾಸ ಹುಡುಕಿ ಅಥವಾ ನಕ್ಷೆಯಲ್ಲಿ ಪಿನ್ ಇರಿಸಿ ದೃಢೀಕರಿಸಿ (ಕಡ್ಡಾಯ)'
                  : 'Search via Google Maps autocomplete or place the pin on your home/delivery location.'}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void handleDetectGps(false)}
          disabled={detectingGps}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#CFE2D5] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#236B48] hover:bg-[#EAF5EE] disabled:opacity-60 cursor-pointer"
        >
          {detectingGps ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Crosshair className="h-3.5 w-3.5" />
          )}
          <span>
            {detectingGps
              ? lang === 'kn'
                ? 'ಪತ್ತೆ ಹಚ್ಚಲಾಗುತ್ತಿದೆ...'
                : 'Detecting...'
              : lang === 'kn'
                ? 'GPS ಸ್ಥಳ ಪಡೆಯಿರಿ'
                : 'Use Current GPS'}
          </span>
        </button>
      </div>

      {/* Location Search & Places Autocomplete Input (with explicit Search button & Enter handling) */}
      <div className="relative">
        <div className="flex gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6E736C]" />
            <input
              type="text"
              value={autocomplete.inputValue}
              onChange={(e) => {
                autocomplete.setInputValue(e.target.value);
                setManualSearchResults([]);
                setManualSearchError(null);
                setShowDropdown(true);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.stopPropagation();
                  void handleManualSearchSubmit();
                }
              }}
              onFocus={() => setShowDropdown(true)}
              placeholder={
                mode === 'shop'
                  ? lang === 'kn'
                    ? 'ನಿಮ್ಮ ದಿನಸಿ/ಕಿರಾಣಿ ಅಂಗಡಿ ಹೆಸರು ಅಥವಾ ಪ್ರದೇಶ ಹುಡುಕಿ...'
                    : 'Search your grocery/kirana shop name or shop area (e.g., "Lakshmi Kirana, Shivamogga")...'
                  : lang === 'kn'
                    ? 'ನಿಮ್ಮ ವಿಳಾಸ, ರಸ್ತೆ ಅಥವಾ ಪ್ರದೇಶ ಹುಡುಕಿ...'
                    : 'Search your street, apartment, or area...'
              }
              className="w-full rounded-xl border border-[#DFD8CA] bg-white py-2.5 pl-9 pr-8 text-xs text-[#1F241F] placeholder:text-[#7A7E77] focus:border-[#236B48] focus:outline-none"
            />
            {(autocomplete.isLoading || searchingManual) && (
              <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-[#236B48]" />
            )}
            {!autocomplete.isLoading &&
              !searchingManual &&
              autocomplete.inputValue && (
                <button
                  type="button"
                  onClick={() => {
                    autocomplete.setInputValue('');
                    autocomplete.resetSession();
                    setManualSearchResults([]);
                    setManualSearchError(null);
                    setSearchedShops([]);
                    setShowDropdown(false);
                  }}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded-full p-1 text-[#6E736C] hover:bg-[#F3EFE6] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
          </div>

          <button
            type="button"
            onClick={() => void handleManualSearchSubmit()}
            disabled={
              searchingManual || autocomplete.inputValue.trim().length < 2
            }
            className="inline-flex items-center gap-1 rounded-xl border border-[#CFE2D5] bg-[#EAF5EE] px-3 py-2 text-xs font-semibold text-[#1E5C3E] hover:bg-[#DCF0E3] disabled:opacity-50 cursor-pointer shrink-0"
          >
            <Search className="h-3.5 w-3.5" />
            <span>{lang === 'kn' ? 'ಹುಡುಕಿ' : 'Search'}</span>
          </button>
        </div>

        {/* Autocomplete / Search Dropdown */}
        {showDropdown && activeDropdownOptions.length > 0 && (
          <div className="absolute left-0 right-0 top-full z-30 mt-1 max-h-56 overflow-y-auto rounded-xl border border-[#DFD8CA] bg-white shadow-lg divide-y divide-[#F3EEE5]">
            {activeDropdownOptions.map((opt) => (
              <button
                key={opt.id}
                type="button"
                disabled={autocomplete.resolvingId === opt.id}
                onClick={() => void handleSelectAutocomplete(opt)}
                className="flex w-full items-start gap-2.5 px-3 py-2.5 text-left hover:bg-[#F8F5EE] transition-colors cursor-pointer"
              >
                {autocomplete.resolvingId === opt.id ? (
                  <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin text-[#236B48]" />
                ) : (
                  <MapPin className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#236B48]" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-[#1F241F]">
                    {opt.primaryText}
                  </p>
                  {opt.secondaryText && (
                    <p className="truncate text-[11px] text-[#6A6F68]">
                      {opt.secondaryText}
                    </p>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}

        {manualSearchError && (
          <p className="mt-1.5 text-[11px] font-medium text-[#B84A27]">
            {manualSearchError}
          </p>
        )}
      </div>

      {gpsStatusMsg && (
        <div
          className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            gpsDenied
              ? 'border-[#F0DDB4] bg-[#FEF9EE] text-[#80520B]'
              : 'border-[#CEE6D7] bg-[#EAF5EE] text-[#1E5C3E]'
          }`}
        >
          <Navigation className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <span>{gpsStatusMsg}</span>
        </div>
      )}

      {/* Selected Discovered Place Summary Banner */}
      {mode === 'shop' && (fetchingPlaceDetails || selectedPlaceDetails) && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-2 text-[11px] text-[#1E293B]">
          <div className="flex items-start gap-2 min-w-0">
            {fetchingPlaceDetails ? (
              <Loader2 className="h-3.5 w-3.5 mt-0.5 shrink-0 animate-spin text-[#0F766E]" />
            ) : (
              <Building2 className="h-3.5 w-3.5 mt-0.5 shrink-0 text-[#0F766E]" />
            )}
            <div className="min-w-0">
              <p className="font-semibold text-[#0F172A] truncate">
                {fetchingPlaceDetails
                  ? 'Fetching shop details from Places API...'
                  : `Selected Place: ${selectedPlaceDetails?.name}`}
              </p>
              {selectedPlaceDetails && !fetchingPlaceDetails && (
                <p className="text-[10.5px] text-[#475569] truncate">
                  {[
                    selectedPlaceDetails.primaryTypeDisplayName,
                    selectedPlaceDetails.phone,
                    `${selectedPlaceDetails.lat.toFixed(5)}, ${selectedPlaceDetails.lng.toFixed(5)}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              )}
            </div>
          </div>
          {selectedPlaceDetails && !fetchingPlaceDetails && (
            <button
              type="button"
              onClick={() => {
                setSelectedDiscoveredShopId(null);
                setSelectedPlaceDetails(null);
              }}
              aria-label="Clear selected place highlight"
              className="rounded p-0.5 text-[#64748B] hover:bg-[#E2E8F0] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Interactive Map Canvas (Google Maps primary + OpenStreetMap Leaflet fallback when key missing/restricted) */}
      <div className="relative overflow-hidden rounded-xl border border-[#DFD8CA] bg-[#EDE8DD]">
        <div className="h-[255px] w-full">
          {useInteractiveGoogleMap ? (
            <GoogleMap
              mapId={GMP_MAP_ID}
              internalUsageAttributionIds={GMP_ATTRIBUTION_IDS}
              defaultCenter={pin}
              defaultZoom={15}
              gestureHandling="greedy"
              streetViewControl={false}
              mapTypeControl={false}
              fullscreenControl={false}
              clickableIcons={false}
              onClick={(ev) => {
                const latLng = ev.detail?.latLng;
                if (!latLng) return;
                setSelectedExistingShopId(null);
                handlePinMoved(latLng.lat, latLng.lng);
              }}
              style={{ width: '100%', height: '100%' }}
            >
              <MapCameraController
                target={pin}
                trigger={cameraTrigger}
                zoom={16}
              />

              {/* Discovered & Searched Grocery/Kirana Shops (Shop Mode) */}
              {mode === 'shop' &&
                visibleMapShops.map((shop) => (
                  <DiscoveredPlaceMarker
                    key={shop.id}
                    shop={shop}
                    lang={lang}
                    isSelected={selectedDiscoveredShopId === shop.id}
                    isConfirmedForShop={
                      selectedDiscoveredShopId === shop.id && isConfirmed
                    }
                    hasDuplicateConflict={
                      selectedDiscoveredShopId === shop.id &&
                      Boolean(proximityConflict)
                    }
                    fetchingDetails={
                      fetchingPlaceDetails &&
                      selectedDiscoveredShopId === shop.id
                    }
                    fetchedDetails={
                      selectedDiscoveredShopId === shop.id
                        ? selectedPlaceDetails
                        : null
                    }
                    onSelect={(clicked) =>
                      void handleSelectDiscoveredShop(clicked)
                    }
                    onClose={() => setSelectedDiscoveredShopId(null)}
                  />
                ))}

              {/* Already-Registered KiranaSetu Shops (Actual Saved Coordinates) */}
              {displayShops.map((shop) => (
                <ExistingRegisteredShopMarker
                  key={shop.shopId}
                  shop={shop}
                  isSelected={selectedExistingShopId === shop.shopId}
                  onSelect={(id) => {
                    setSelectedDiscoveredShopId(null);
                    setSelectedExistingShopId(id);
                  }}
                  onClose={() => setSelectedExistingShopId(null)}
                />
              ))}

              {/* Movable Pin — Distinct Terracotta for New Shop, Distinct Cobalt for Customer */}
              <AdvancedMarker
                position={pin}
                draggable
                zIndex={50}
                title={
                  mode === 'shop'
                    ? 'Drag to your exact new shop storefront'
                    : 'Drag to your exact delivery location'
                }
                onDragEnd={(ev) => {
                  const latLng = ev.latLng;
                  if (!latLng) return;
                  handlePinMoved(latLng.lat(), latLng.lng());
                }}
              >
                <div className="flex flex-col items-center cursor-grab active:cursor-grabbing">
                  <div
                    className={`flex items-center gap-1 rounded-full border-2 border-white px-2.5 py-1 text-[10.5px] font-bold text-white shadow-lg whitespace-nowrap ${
                      mode === 'shop' ? 'bg-[#B84A27]' : 'bg-[#1D4ED8]'
                    }`}
                  >
                    <MapPin className="h-3 w-3 shrink-0" />
                    <span>
                      {mode === 'shop'
                        ? lang === 'kn'
                          ? 'ಹೊಸ ಅಂಗಡಿ ಪಿನ್'
                          : 'NEW SHOP PIN'
                        : lang === 'kn'
                          ? 'ನಿಮ್ಮ ವಿಳಾಸ ಪಿನ್'
                          : 'YOUR DELIVERY PIN'}
                    </span>
                  </div>
                  <div
                    className={`h-2.5 w-2.5 -mt-1.5 rotate-45 border-r-2 border-b-2 border-white ${
                      mode === 'shop' ? 'bg-[#B84A27]' : 'bg-[#1D4ED8]'
                    }`}
                  />
                </div>
              </AdvancedMarker>
            </GoogleMap>
          ) : !gmp.configLoaded ? (
            <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-[#5F645E]">
              <Loader2 className="h-4 w-4 animate-spin text-[#236B48]" />
              <span>Loading interactive map...</span>
            </div>
          ) : (
            <Suspense
              fallback={
                <div className="flex h-full w-full items-center justify-center gap-2 text-xs text-[#5F645E]">
                  <Loader2 className="h-4 w-4 animate-spin text-[#236B48]" />
                  <span>Loading interactive map...</span>
                </div>
              }
            >
              <LeafletFallbackMap
                mode={mode}
                lang={lang}
                pin={pin}
                cameraTrigger={cameraTrigger}
                existingShops={displayShops}
                discoveredShops={mode === 'shop' ? visibleMapShops : []}
                selectedExistingShopId={selectedExistingShopId}
                selectedDiscoveredShopId={selectedDiscoveredShopId}
                heightClassName="h-[255px]"
                onPinMoved={(lat, lng) => {
                  setSelectedExistingShopId(null);
                  handlePinMoved(lat, lng);
                }}
                onSelectExistingShop={(id) => {
                  setSelectedDiscoveredShopId(null);
                  setSelectedExistingShopId(id);
                }}
                onSelectDiscoveredShop={(clicked) =>
                  void handleSelectDiscoveredShop(clicked)
                }
              />
            </Suspense>
          )}
        </div>

        {/* Map Legend & Scan Strip */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E5DFD3] bg-white/95 px-3 py-1.5 text-[10.5px] text-[#5F645E]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1 font-semibold text-[#1F241F]">
              <span
                className={`h-2.5 w-2.5 rounded-full ${
                  mode === 'shop' ? 'bg-[#B84A27]' : 'bg-[#1D4ED8]'
                }`}
              />
              {mode === 'shop' ? 'New Shop Pin' : 'Delivery Pin'}
            </span>
            <span className="inline-flex items-center gap-1 font-medium text-[#236B48]">
              <span className="h-2.5 w-2.5 rounded-full bg-[#236B48]" />
              KiranaSetu ({displayShops.length})
            </span>
            {mode === 'shop' && (
              <span className="inline-flex items-center gap-1 font-medium text-[#0F766E]">
                <span className="h-2.5 w-2.5 rounded-full bg-[#0F766E]" />
                Grocery Shops ({visibleMapShops.length})
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            {mode === 'shop' && (
              <button
                type="button"
                onClick={() => setScanTrigger((n) => n + 1)}
                disabled={discoveringNearby}
                className="inline-flex items-center gap-1 rounded-md border border-[#CFE2D5] bg-[#F4FAF6] px-2 py-0.5 text-[10px] font-semibold text-[#236B48] hover:bg-[#EAF5EE] disabled:opacity-60 cursor-pointer"
              >
                {discoveringNearby ? (
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-2.5 w-2.5" />
                )}
                <span>Scan Grocery Shops</span>
              </button>
            )}
            <span className="font-mono text-[10px] tabular-nums text-[#6E736C]">
              {pin.lat.toFixed(5)}, {pin.lng.toFixed(5)}
            </span>
          </div>
        </div>
      </div>

      {/* Quick-Pick Strip of Nearby & Searched Grocery Shops (Shop Mode) */}
      {mode === 'shop' && visibleMapShops.length > 0 && (
        <div className="rounded-xl border border-[#DCE6DF] bg-white px-3 py-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#1F241F]">
              Grocery &amp; Kirana Shops ({visibleMapShops.length}) — click a map icon or shop below to fetch details &amp; confirm:
            </span>
          </div>
          <div className="flex gap-1.5 overflow-x-auto pb-1 soft-scroll">
            {visibleMapShops.slice(0, 12).map((shop) => {
              const active = selectedDiscoveredShopId === shop.id;
              return (
                <button
                  key={shop.id}
                  type="button"
                  onClick={() => void handleSelectDiscoveredShop(shop)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'border-[#0F766E] bg-[#0F766E] text-white'
                      : 'border-[#DCE6DF] bg-[#FCFBF7] text-[#1F241F] hover:border-[#0F766E]/60 hover:bg-[#F0FDFA]'
                  }`}
                >
                  <Store className="h-3 w-3 shrink-0" />
                  <span className="max-w-[160px] truncate">{shop.name}</span>
                  {shop.distanceKm > 0 && (
                    <span
                      className={`text-[10px] tabular-nums ${
                        active ? 'text-white/85' : 'text-[#5F645E]'
                      }`}
                    >
                      {shop.distanceKm} km
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {mode === 'shop' && discoveryNote && visibleMapShops.length === 0 && (
        <p className="text-[11px] text-[#5F645E]">{discoveryNote}</p>
      )}

      {/* Duplicate Location Proximity Alert (Shop Mode) */}
      {mode === 'shop' && proximityConflict && (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600" />
          <div>
            <p className="font-semibold">
              Duplicate Shop Location Detected ({proximityConflict.distanceMeters} m away)
            </p>
            <p className="mt-0.5 text-[11px] leading-relaxed">
              <strong>{proximityConflict.shop.nameEn}</strong> is already registered at this
              location. Drag the terracotta pin to your own storefront before confirming.
            </p>
          </div>
        </div>
      )}

      {/* Editable Complete Address & Missing Detail Fields */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <label className="text-[11px] font-semibold text-[#1F241F]">
            {mode === 'shop'
              ? lang === 'kn'
                ? 'ಸಂಪೂರ್ಣ ಅಂಗಡಿ ವಿಳಾಸ *'
                : 'Complete Shop Address *'
              : lang === 'kn'
                ? 'ಸಂಪೂರ್ಣ ವಿತರಣಾ ವಿಳಾಸ *'
                : 'Complete Delivery Address *'}
          </label>
          {(geocoding || fetchingPlaceDetails) && (
            <span className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[#236B48]">
              <Loader2 className="h-3 w-3 animate-spin" />
              Fetching details...
            </span>
          )}
        </div>
        <textarea
          rows={2}
          value={formattedAddress}
          onChange={(e) => {
            const val = e.target.value;
            setFormattedAddress(val);
            if (isConfirmed && val.trim().length >= 5) {
              onConfirmLocation(buildPayload({ formattedAddress: val.trim() }));
            } else if (val.trim().length < 5) {
              onConfirmLocation(null);
            }
          }}
          placeholder={
            mode === 'shop'
              ? 'Select a shop marker above or pin on the map to auto-fill complete address, or enter manually...'
              : 'Select from Google Maps above or drop the pin to auto-fill your full delivery address...'
          }
          className="w-full rounded-xl border border-[#DFD8CA] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none resize-none"
        />

        {/* Structured Editable Detail Fields (Allow Entering Any Missing Information Manually) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            value={houseNumber}
            onChange={(e) => {
              const v = e.target.value;
              setHouseNumber(v);
              if (isConfirmed) {
                onConfirmLocation(buildPayload({ houseNumber: v }));
              }
            }}
            placeholder={
              mode === 'shop'
                ? 'Shop / Door No. (e.g. #14, Ground Floor)'
                : 'House / Flat No. (e.g. #42, 2nd Cross)'
            }
            className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none"
          />
          <input
            type="text"
            value={area}
            onChange={(e) => {
              const v = e.target.value;
              setArea(v);
              if (isConfirmed) {
                onConfirmLocation(buildPayload({ area: v }));
              }
            }}
            placeholder="Area / Locality (e.g. Gandhi Bazaar)"
            className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none"
          />
          <input
            type="text"
            value={city}
            onChange={(e) => {
              const v = e.target.value;
              setCity(v);
              if (isConfirmed) {
                onConfirmLocation(buildPayload({ city: v }));
              }
            }}
            placeholder="City (e.g. Shivamogga)"
            className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="text"
              value={pincode}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9]/g, '').slice(0, 6);
                setPincode(v);
                if (isConfirmed) {
                  onConfirmLocation(buildPayload({ pincode: v }));
                }
              }}
              placeholder="Pincode"
              className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none"
            />
            <input
              type="text"
              value={landmark}
              onChange={(e) => {
                const v = e.target.value;
                setLandmark(v);
                if (isConfirmed) {
                  onConfirmLocation(buildPayload({ landmark: v }));
                }
              }}
              placeholder="Landmark"
              className="w-full rounded-xl border border-[#E5DFD3] bg-white px-3 py-2 text-xs text-[#1F241F] placeholder:text-[#8A8F87] focus:border-[#236B48] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {/* Confirm Location Action Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pt-1">
        <div className="min-w-0 flex-1 text-[11px]">
          {isConfirmed ? (
            <div className="flex items-center gap-1.5 font-semibold text-[#236B48]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span className="truncate">
                {mode === 'shop'
                  ? 'Shop location & coordinates confirmed'
                  : 'Delivery address & coordinates confirmed'}
                {mode === 'customer' && nearestShopPreview
                  ? ` · Nearest shop: ${nearestShopPreview.shop.nameEn} (${nearestShopPreview.distanceKm} km)`
                  : ''}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-[#7A5416]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {formattedAddress.trim().length < 5
                  ? 'Select a place or click on the map to load address'
                  : hasInteractedWithPin
                    ? 'Click Confirm to lock these coordinates for registration'
                    : 'Verify your map pin and click Confirm Location'}
              </span>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleConfirmClick}
          disabled={
            geocoding ||
            fetchingPlaceDetails ||
            buildPayload().formattedAddress.trim().length < 5 ||
            Boolean(mode === 'shop' && proximityConflict)
          }
          className={`inline-flex items-center justify-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
            isConfirmed
              ? 'border border-[#B7DEC6] bg-[#EAF5EE] text-[#1E5C3E]'
              : mode === 'shop'
                ? 'bg-[#B84A27] text-white hover:bg-[#9E3E20]'
                : 'bg-[#236B48] text-white hover:bg-[#1B5539]'
          }`}
        >
          <CheckCircle2 className="h-3.5 w-3.5" />
          <span>
            {isConfirmed
              ? mode === 'shop'
                ? 'Shop Location Confirmed'
                : 'Address Confirmed'
              : mode === 'shop'
                ? 'Confirm Shop Location'
                : 'Confirm Address & Pin'}
          </span>
        </button>
      </div>
    </div>
  );
};
