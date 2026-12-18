import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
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
  ArrowRight,
  CheckCircle2,
  Clock,
  Compass,
  Crosshair,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  MapPin,
  Navigation,
  PackageCheck,
  RefreshCw,
  Search,
  Star,
  Store,
  Tag,
  Truck,
  X,
} from 'lucide-react';
import {
  computeDistanceKm,
  isWithinDeliveryRadius,
  sortStoresByEligibility,
  STORES,
  StoreId,
  StoreInfo,
} from '../data/stores';
import {
  Language,
  NearbyGoogleShop,
  NearbyShopFilter,
  SavedAddress,
  ShopOwnershipDoc,
  UserLocation,
} from '../types';
import { evaluateLiveShopStatus } from '../utils/shopHours';
import {
  PlaceSearchCandidate,
  searchNearbyOsmShopsFallback,
  searchNominatimPlaces,
} from '../services/locationService';
import {
  candidateToNearbyGoogleShop,
  filterNearbyGoogleShops,
  getGoogleShopCategoryLabel,
  isGeographicPlaceType,
  isGmpAuthFailed,
  isGmpQuotaError,
  isGmpQuotaExceeded,
  overlapsRegisteredShop,
  searchGooglePlacesText,
  searchNearbyGoogleShops,
} from '../services/googlePlacesService';
import { useGmpStatus } from '../hooks/useGmpStatus';
import { lazyWithRetry } from '../utils/lazyWithRetry';

const LeafletFallbackMap = lazyWithRetry(() =>
  import('./LeafletFallbackMap').then((m) => ({
    default: m.LeafletFallbackMap,
  }))
);

export const DEFAULT_MAP_CENTER: [number, number] = [13.9325, 75.5648];
const GOOGLE_MAPS_ATTRIBUTION_IDS = ['gmp_mcp_codeassist_v1_aistudio'];

interface GoogleMapCircleProps {
  centerLat: number;
  centerLng: number;
  radiusMeters: number;
  strokeColor: string;
  fillColor: string;
  fillOpacity: number;
  strokeWeight?: number;
}

/**
 * Renders a native google.maps.Circle stored strictly in useRef to avoid
 * React state mutation loops.
 */
const GoogleMapCircle: React.FC<GoogleMapCircleProps> = ({
  centerLat,
  centerLng,
  radiusMeters,
  strokeColor,
  fillColor,
  fillOpacity,
  strokeWeight = 1.5,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const circleRef = useRef<google.maps.Circle | null>(null);

  useEffect(() => {
    if (!map || !mapsLib) return;
    const circle = new mapsLib.Circle({
      map,
      center: { lat: centerLat, lng: centerLng },
      radius: radiusMeters,
      strokeColor,
      strokeOpacity: 0.7,
      strokeWeight,
      fillColor,
      fillOpacity,
      clickable: false,
    });
    circleRef.current = circle;
    return () => {
      circle.setMap(null);
      if (circleRef.current === circle) {
        circleRef.current = null;
      }
    };
  }, [
    map,
    mapsLib,
    centerLat,
    centerLng,
    radiusMeters,
    strokeColor,
    fillColor,
    fillOpacity,
    strokeWeight,
  ]);

  return null;
};

interface RegisteredShopMarkerProps {
  store: StoreInfo;
  ownershipDoc?: ShopOwnershipDoc;
  liveNow: Date;
  isSelected: boolean;
  isActiveStore: boolean;
  distanceKm: number;
  deliveryRadiusKm: number;
  hasConfirmedLocation: boolean;
  lang: Language;
  onSelectMarker: (id: StoreId) => void;
  onCloseInfo: (id: StoreId) => void;
  onEnterShop?: (id: StoreId) => void;
}

const RegisteredShopMarker: React.FC<RegisteredShopMarkerProps> = ({
  store,
  ownershipDoc,
  liveNow,
  isSelected,
  isActiveStore,
  distanceKm,
  deliveryRadiusKm,
  hasConfirmedLocation,
  lang,
  onSelectMarker,
  onCloseInfo,
  onEnterShop,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const isDeliveryEligible = hasConfirmedLocation
    ? isWithinDeliveryRadius(distanceKm, deliveryRadiusKm)
    : null;
  const label = lang === 'kn' ? store.nameKn : store.nameEn;
  const liveStatus = evaluateLiveShopStatus(store, ownershipDoc, liveNow);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: store.lat, lng: store.lng }}
        anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
        title={`${store.nameEn} — ${store.addressEn}`}
        zIndex={isSelected ? 520 : isActiveStore ? 260 : 140}
        onClick={() => onSelectMarker(store.id)}
      >
        <div
          className={`inline-flex items-center gap-1.5 rounded-full border-2 px-2.5 py-1 whitespace-nowrap cursor-pointer transition-transform duration-150 ${
            isSelected ? 'scale-105' : 'hover:scale-105'
          }`}
          style={{
            borderColor: store.accentHex,
            backgroundColor: isSelected ? store.accentHex : '#FFFFFF',
            color: isSelected ? '#FFFFFF' : store.accentHex,
            boxShadow: isSelected
              ? '0 8px 18px -6px rgba(31,36,31,0.38), 0 0 0 3px rgba(35,107,72,0.18)'
              : '0 4px 12px -4px rgba(31,36,31,0.28)',
          }}
        >
          <span className="font-display text-xs font-bold leading-none">
            {store.monogram}
          </span>
          <span className="text-[11px] font-semibold leading-none">
            {label}
          </span>
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow
          anchor={marker}
          pixelOffset={[0, -14]}
          maxWidth={275}
          onCloseClick={() => onCloseInfo(store.id)}
        >
          <div className="p-0.5 text-[#1F241F] min-w-[220px]">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="mb-1 flex flex-wrap items-center gap-1">
                  <span className="inline-flex items-center gap-1 rounded bg-[#EAF5EE] px-1.5 py-0.5 text-[9.5px] font-semibold text-[#1E5C3E]">
                    <Store className="h-2.5 w-2.5" />
                    {lang === 'kn' ? 'KiranaSetu ನೋಂದಾಯಿತ' : 'KiranaSetu Registered'}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                      liveStatus.isOpen
                        ? 'bg-[#EAF5EE] text-[#1D5A3C]'
                        : 'bg-[#FDF0EB] text-[#A23B1D]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        liveStatus.isOpen ? 'bg-[#236B48]' : 'bg-[#B84A27]'
                      }`}
                    />
                    {liveStatus.isOpen ? 'OPEN' : 'CLOSED'}
                  </span>
                </div>
                <p className="font-display text-sm font-semibold leading-snug text-[#1F241F] m-0">
                  {lang === 'kn' ? store.nameKn : store.nameEn}
                </p>
                <p className="font-kannada text-[11px] text-[#5F645E] m-0">
                  {lang === 'kn' ? store.nameEn : store.nameKn}
                </p>
              </div>
              <span className="inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums text-[#1F241F] shrink-0">
                {store.rating.toFixed(1)}
                <Star
                  className="h-3 w-3 fill-current"
                  style={{ color: store.accentHex }}
                />
              </span>
            </div>

            <p className="mt-1.5 mb-0 text-[11px] leading-snug text-[#535852]">
              {lang === 'kn' ? store.addressKn : store.addressEn}
            </p>

            <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] font-medium text-[#4D524C] tabular-nums">
              <span className="inline-flex items-center gap-0.5 font-semibold">
                <MapPin className="h-3 w-3" style={{ color: store.accentHex }} />
                {hasConfirmedLocation
                  ? `${distanceKm} km`
                  : lang === 'kn'
                    ? store.areaKn
                    : store.areaEn}
              </span>
              <span>•</span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3 text-[#7A7E77]" />
                {lang === 'kn'
                  ? liveStatus.formattedDetailedKn
                  : liveStatus.formattedDetailedEn}
              </span>
            </div>

            {/* Delivery Serviceability Status inside Map InfoWindow */}
            <div className="mt-2">
              {hasConfirmedLocation ? (
                isDeliveryEligible ? (
                  <div className="inline-flex items-center gap-1 rounded-md border border-[#CEE6D7] bg-[#EAF5EE] px-2 py-1 text-[11px] font-semibold text-[#1E5C3E] tabular-nums">
                    <CheckCircle2 className="h-3 w-3 shrink-0 text-[#236B48]" />
                    <span>
                      {lang === 'kn' ? 'ವಿತರಣೆ ಲಭ್ಯವಿದೆ' : 'Delivery Available'} (≤{' '}
                      {deliveryRadiusKm} km)
                    </span>
                  </div>
                ) : (
                  <div className="rounded-md border border-[#F2D4C8] bg-[#FDF0EB] px-2 py-1 text-[11px]">
                    <p className="m-0 flex items-center gap-1 font-semibold text-[#9E3C1D]">
                      <PackageCheck className="h-3 w-3 shrink-0 text-[#B84A27]" />
                      <span>
                        {lang === 'kn'
                          ? 'ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ'
                          : 'Outside Delivery Area'}
                      </span>
                    </p>
                    <p className="m-0 mt-0.5 text-[10px] text-[#7A4432] tabular-nums">
                      {lang === 'kn'
                        ? `ಗರಿಷ್ಠ ${deliveryRadiusKm} km • ಸ್ವಯಂ ಪಿಕಪ್ ಲಭ್ಯವಿದೆ`
                        : `Max radius ${deliveryRadiusKm} km • Self Pickup available`}
                    </p>
                  </div>
                )
              ) : (
                <div className="inline-flex items-center gap-1 rounded-md border border-[#ECE7DC] bg-[#FCFBF7] px-2 py-1 text-[11px] font-medium text-[#535852] tabular-nums">
                  <Truck className="h-3 w-3 shrink-0 text-[#236B48]" />
                  <span>
                    {lang === 'kn'
                      ? `${deliveryRadiusKm} km ವರೆಗೆ ವಿತರಣೆ`
                      : `Delivers within ${deliveryRadiusKm} km`}
                  </span>
                </div>
              )}
            </div>

            <div
              className="mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold"
              style={{
                backgroundColor: store.washHex,
                color: store.accentHex,
              }}
            >
              <Tag className="h-3 w-3 shrink-0" />
              <span>
                {lang === 'kn' ? store.discountLabelKn : store.discountLabelEn}
              </span>
            </div>

            {onEnterShop && (
              <button
                type="button"
                onClick={() => onEnterShop(store.id)}
                className="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-95 cursor-pointer"
                style={{ backgroundColor: store.accentHex }}
              >
                <span>
                  {lang === 'kn'
                    ? 'ಅಂಗಡಿ ಕ್ಯಾಟಲಾಗ್ ತೆರೆಯಿರಿ'
                    : 'Open Shop Catalogue'}
                </span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface GooglePlaceShopMarkerProps {
  shop: NearbyGoogleShop;
  isSelected: boolean;
  lang: Language;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
}

const GooglePlaceShopMarker: React.FC<GooglePlaceShopMarkerProps> = ({
  shop,
  isSelected,
  lang,
  onSelect,
  onClose,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const isSupermarket = shop.category === 'supermarket';
  const categoryLabel = getGoogleShopCategoryLabel(shop.category, lang);
  const shortLabel =
    shop.name.length > 18 ? `${shop.name.slice(0, 17).trimEnd()}…` : shop.name;

  const accent = isSupermarket ? '#4338CA' : '#0F766E';
  const softBg = isSupermarket ? '#EEF2FF' : '#F0FDFA';
  const softFg = isSupermarket ? '#3730A3' : '#115E59';

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: shop.lat, lng: shop.lng }}
        anchorPoint={AdvancedMarkerAnchorPoint.CENTER}
        title={`${shop.name} (${categoryLabel}) — Google Places`}
        zIndex={isSelected ? 480 : 60}
        onClick={() => onSelect(shop.id)}
      >
        <div
          className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 whitespace-nowrap cursor-pointer transition-transform duration-150 ${
            isSelected ? 'scale-105' : 'hover:scale-105'
          }`}
          style={{
            borderColor: accent,
            borderWidth: '1.5px',
            backgroundColor: isSelected ? accent : softBg,
            color: isSelected ? '#FFFFFF' : softFg,
            boxShadow: isSelected
              ? '0 8px 18px -6px rgba(15,23,42,0.4)'
              : '0 3px 10px -3px rgba(15,23,42,0.28)',
          }}
        >
          <span
            className="h-1.5 w-1.5 rounded-full shrink-0"
            style={{ backgroundColor: isSelected ? '#FFFFFF' : accent }}
          />
          <span className="text-[10.5px] font-semibold leading-tight">
            {shortLabel}
          </span>
        </div>
      </AdvancedMarker>

      {isSelected && marker && (
        <InfoWindow
          anchor={marker}
          pixelOffset={[0, -12]}
          maxWidth={270}
          onCloseClick={() => onClose(shop.id)}
        >
          <div className="p-0.5 text-[#1F241F] min-w-[215px]">
            <div className="flex flex-wrap items-center gap-1.5 mb-1.5">
              <span className="inline-flex items-center gap-1 rounded-md border border-[#CBD5E1] bg-[#F1F5F9] px-1.5 py-0.5 text-[10px] font-semibold text-[#334155]">
                <Compass
                  className={`h-2.5 w-2.5 ${isSupermarket ? 'text-[#4338CA]' : 'text-[#0F766E]'}`}
                />
                Google Places
              </span>
              <span
                className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                  isSupermarket
                    ? 'bg-[#EEF2FF] text-[#3730A3]'
                    : 'bg-[#E6F4F1] text-[#0F766E]'
                }`}
              >
                {shop.primaryTypeDisplayName || categoryLabel}
              </span>
            </div>

            <div className="flex items-start justify-between gap-2">
              <p className="font-display text-sm font-semibold leading-snug text-[#1F241F] m-0">
                {shop.name}
              </p>
              {shop.rating !== null && (
                <span className="inline-flex items-center gap-0.5 text-[11px] font-semibold tabular-nums text-[#1F241F] shrink-0">
                  {shop.rating.toFixed(1)}
                  <Star className="h-3 w-3 fill-[#D97706] text-[#D97706]" />
                  {shop.userRatingCount !== null && (
                    <span className="text-[10px] font-normal text-[#64748B]">
                      ({shop.userRatingCount})
                    </span>
                  )}
                </span>
              )}
            </div>

            {shop.formattedAddress && (
              <p className="mt-1.5 mb-0 text-[11px] leading-snug text-[#535852]">
                {shop.formattedAddress}
              </p>
            )}

            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] font-medium text-[#4D524C] tabular-nums">
              <span
                className={`inline-flex items-center gap-0.5 font-semibold ${
                  isSupermarket ? 'text-[#4338CA]' : 'text-[#0F766E]'
                }`}
              >
                <MapPin className="h-3 w-3" />
                {shop.distanceKm} km
              </span>
              {shop.googleMapsURI && (
                <a
                  href={shop.googleMapsURI}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[#1D4ED8] hover:underline"
                >
                  <span>{lang === 'kn' ? 'Google Maps ನಲ್ಲಿ ನೋಡಿ' : 'View on Google Maps'}</span>
                  <ExternalLink className="h-2.5 w-2.5" />
                </a>
              )}
            </div>

            <p className="mt-2 mb-0 rounded-md border border-[#E2E8F0] bg-[#F8FAFC] px-2 py-1.5 text-[10px] leading-snug text-[#475569]">
              {lang === 'kn'
                ? 'KiranaSetu ನಲ್ಲಿ ನೋಂದಾಯಿತವಾಗಿಲ್ಲ • ಆನ್‌ಲೈನ್ ಆರ್ಡರ್ KiranaSetu ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳಲ್ಲಿ ಮಾತ್ರ ಲಭ್ಯ.'
                : 'Not registered on KiranaSetu • Online ordering is available at KiranaSetu registered shops.'}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface UserPinMarkerProps {
  position: UserLocation;
  draggablePin: boolean;
  lang: Language;
  eligibleCount: number;
  totalRegisteredShops: number;
  nearestStore: StoreInfo;
  nearestDistanceKm: number;
  onPinMove?: (loc: UserLocation) => void;
}

const UserPinMarker: React.FC<UserPinMarkerProps> = ({
  position,
  draggablePin,
  lang,
  eligibleCount,
  totalRegisteredShops,
  nearestStore,
  nearestDistanceKm,
  onPinMove,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();
  const [showInfo, setShowInfo] = useState(false);

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={{ lat: position.lat, lng: position.lng }}
        anchorPoint={
          draggablePin
            ? AdvancedMarkerAnchorPoint.BOTTOM
            : AdvancedMarkerAnchorPoint.CENTER
        }
        draggable={draggablePin}
        zIndex={650}
        title={
          draggablePin
            ? lang === 'kn'
              ? 'ನಿಮ್ಮ ವಿತರಣಾ ಸ್ಥಳವನ್ನು ಸರಿಪಡಿಸಲು ಎಳೆಯಿರಿ'
              : 'Drag to fine-tune your delivery location'
            : lang === 'kn'
              ? 'ನಿಮ್ಮ ಸ್ಥಳ'
              : 'Your delivery location'
        }
        onClick={() => {
          if (!draggablePin) {
            setShowInfo((prev) => !prev);
          }
        }}
        onDragEnd={(e) => {
          if (draggablePin && onPinMove && e.latLng) {
            onPinMove({
              lat: Number(e.latLng.lat().toFixed(6)),
              lng: Number(e.latLng.lng().toFixed(6)),
            });
          }
        }}
      >
        {draggablePin ? (
          <div className="flex flex-col items-center cursor-grab active:cursor-grabbing select-none">
            <div className="mb-1 rounded-full bg-[#1F241F] px-2.5 py-0.5 text-[10px] font-semibold text-white whitespace-nowrap shadow-md">
              {lang === 'kn' ? 'ಪಿನ್ ಎಳೆದು ಸರಿಪಡಿಸಿ' : 'Drag pin to adjust'}
            </div>
            <svg
              width="34"
              height="42"
              viewBox="0 0 34 42"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              style={{ filter: 'drop-shadow(0 6px 10px rgba(35,107,72,0.38))' }}
            >
              <path
                d="M17 1C8.71573 1 2 7.71573 2 16C2 26.5 17 40.5 17 40.5C17 40.5 32 26.5 32 16C32 7.71573 25.2843 1 17 1Z"
                fill="#236B48"
                stroke="#FFFFFF"
                strokeWidth="2.5"
              />
              <circle cx="17" cy="16" r="6" fill="#FFFFFF" />
              <circle cx="17" cy="16" r="2.5" fill="#236B48" />
            </svg>
          </div>
        ) : (
          <div
            className="relative flex h-7 w-7 items-center justify-center cursor-pointer"
            aria-label="Your current location"
          >
            <span className="absolute inset-0 rounded-full bg-[#236B48]/25" />
            <span className="relative flex h-4.5 w-4.5 items-center justify-center rounded-full border-2 border-white bg-[#236B48] shadow-md">
              <span className="h-1.5 w-1.5 rounded-full bg-white" />
            </span>
          </div>
        )}
      </AdvancedMarker>

      {!draggablePin && showInfo && marker && (
        <InfoWindow
          anchor={marker}
          pixelOffset={[0, -14]}
          maxWidth={240}
          onCloseClick={() => setShowInfo(false)}
        >
          <div className="text-xs text-[#1F241F]">
            <p className="font-semibold text-[#236B48] m-0">
              {lang === 'kn' ? 'ನಿಮ್ಮ ದೃಢೀಕರಿಸಿದ ಸ್ಥಳ' : 'Your Delivery Location'}
            </p>
            <p className="mt-1 mb-0 text-[11px] text-[#5F645E] tabular-nums">
              {eligibleCount > 0
                ? lang === 'kn'
                  ? `${eligibleCount}/${totalRegisteredShops} ಅಂಗಡಿಗಳಿಂದ ವಿತರಣೆ ಲಭ್ಯ • ಹತ್ತಿರ: ${nearestStore.nameKn} (${nearestDistanceKm} km)`
                  : `Delivery available from ${eligibleCount} of ${totalRegisteredShops} shops • Nearest: ${nearestStore.nameEn} (${nearestDistanceKm} km)`
                : lang === 'kn'
                  ? 'ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯ ಹೊರಗೆ • ಸ್ವಯಂ ಪಿಕಪ್ ಲಭ್ಯವಿದೆ'
                  : 'Outside shop delivery zones • Self Pickup available'}
            </p>
          </div>
        </InfoWindow>
      )}
    </>
  );
};

interface GoogleMapCameraControllerProps {
  registeredStores: StoreInfo[];
  selectedStoreId: StoreId | null;
  selectedGoogleShop: NearbyGoogleShop | null;
  focusLat: number | null;
  focusLng: number | null;
  discoveredShops: NearbyGoogleShop[];
  showDiscoveredShops: boolean;
  fitDiscoveredTrigger: number;
  draggablePin: boolean;
  recenterTrigger: number;
  discoveryRadiusKm?: number;
}

const GoogleMapCameraController: React.FC<GoogleMapCameraControllerProps> = ({
  registeredStores,
  selectedStoreId,
  selectedGoogleShop,
  focusLat,
  focusLng,
  discoveredShops,
  showDiscoveredShops,
  fitDiscoveredTrigger,
  draggablePin,
  recenterTrigger,
  discoveryRadiusKm,
}) => {
  const map = useMap();
  const coreLib = useMapsLibrary('core');

  const selectedShopLat = selectedGoogleShop?.lat ?? null;
  const selectedShopLng = selectedGoogleShop?.lng ?? null;

  useEffect(() => {
    if (!map) return;
    if (selectedStoreId) {
      const target = registeredStores.find((s) => s.id === selectedStoreId);
      if (target) {
        map.panTo({ lat: target.lat, lng: target.lng });
        const curZ = map.getZoom() ?? 14;
        if (curZ < 15) map.setZoom(15);
      }
    } else if (selectedShopLat !== null && selectedShopLng !== null) {
      map.panTo({ lat: selectedShopLat, lng: selectedShopLng });
      const curZ = map.getZoom() ?? 14;
      if (curZ < 15) map.setZoom(15);
    } else if (focusLat !== null && focusLng !== null) {
      map.panTo({ lat: focusLat, lng: focusLng });
      const radiusZoom =
        discoveryRadiusKm === 1.5
          ? 15
          : discoveryRadiusKm === 5
            ? 13
            : 14;
      const targetZoom =
        typeof discoveryRadiusKm === 'number'
          ? radiusZoom
          : draggablePin
            ? Math.min(Math.max(map.getZoom() ?? 14, 14), 15)
            : 14;
      if (map.getZoom() !== targetZoom) {
        map.setZoom(targetZoom);
      }
    }
  }, [
    map,
    registeredStores,
    selectedStoreId,
    selectedShopLat,
    selectedShopLng,
    focusLat,
    focusLng,
    draggablePin,
    recenterTrigger,
    discoveryRadiusKm,
  ]);

  const discoveredShopsRef = useRef<NearbyGoogleShop[]>(discoveredShops);
  discoveredShopsRef.current = discoveredShops;
  const discoveryRadiusRef = useRef<number | undefined>(discoveryRadiusKm);
  discoveryRadiusRef.current = discoveryRadiusKm;

  useEffect(() => {
    if (
      !map ||
      !coreLib ||
      fitDiscoveredTrigger === 0 ||
      !showDiscoveredShops ||
      focusLat === null ||
      focusLng === null ||
      selectedStoreId ||
      selectedShopLat !== null
    ) {
      return;
    }

    const nearbyToFrame = discoveredShopsRef.current.slice(0, 6);
    if (nearbyToFrame.length === 0) return;

    const bounds = new coreLib.LatLngBounds();
    bounds.extend({ lat: focusLat, lng: focusLng });
    for (const s of nearbyToFrame) {
      bounds.extend({ lat: s.lat, lng: s.lng });
    }

    map.fitBounds(bounds, { top: 44, right: 44, bottom: 44, left: 44 });
    const listener = google.maps.event.addListenerOnce(map, 'idle', () => {
      const curRadius = discoveryRadiusRef.current;
      const maxZoomForRadius =
        curRadius === 1.5 ? 15 : curRadius === 5 ? 13 : 14;
      const z = map.getZoom();
      if (typeof z === 'number' && z > maxZoomForRadius) {
        map.setZoom(maxZoomForRadius);
      }
    });
    return () => {
      google.maps.event.removeListener(listener);
    };
  }, [
    map,
    coreLib,
    fitDiscoveredTrigger,
    showDiscoveredShops,
    focusLat,
    focusLng,
    selectedStoreId,
    selectedShopLat,
  ]);

  return null;
};

export interface KiranaGoogleMapProps {
  lang: Language;
  activeStoreId: StoreId;
  userLocation: UserLocation | null;
  pinLocation?: UserLocation | null;
  draggablePin?: boolean;
  onPinMove?: (loc: UserLocation) => void;
  onRecenterGps?: () => void;
  recenterLoading?: boolean;
  recenterTrigger?: number;
  selectedStoreId: StoreId | null;
  onSelectStoreId: (id: StoreId | null) => void;
  storeDistances: Record<StoreId, number>;
  storeDeliveryRadii: Record<StoreId, number>;
  shopOwnerships?: Partial<Record<StoreId, ShopOwnershipDoc>>;
  liveNow?: Date;
  hasConfirmedLocation: boolean;
  onOpenShopCatalogue?: (id: StoreId) => void;
  heightClassName?: string;
  discoveredShops?: NearbyGoogleShop[];
  showDiscoveredShops?: boolean;
  fitDiscoveredTrigger?: number;
  selectedGoogleShopId?: string | null;
  onSelectGoogleShopId?: (id: string | null) => void;
  exploredArea?: { label: string; location: UserLocation } | null;
  discoveryRadiusKm?: number;
  registeredStores?: StoreInfo[];
}

/**
 * Single reusable Google Maps JavaScript API canvas shared by the homepage
 * NearbyShopsMap and the LocationSelectorModal.
 */
export const KiranaGoogleMap: React.FC<KiranaGoogleMapProps> = ({
  lang,
  activeStoreId,
  userLocation,
  pinLocation,
  draggablePin = false,
  onPinMove,
  onRecenterGps,
  recenterLoading = false,
  recenterTrigger = 0,
  selectedStoreId,
  onSelectStoreId,
  storeDistances,
  storeDeliveryRadii,
  shopOwnerships,
  liveNow,
  hasConfirmedLocation,
  onOpenShopCatalogue,
  heightClassName = 'h-[360px] sm:h-[400px]',
  discoveredShops = [],
  showDiscoveredShops = true,
  fitDiscoveredTrigger = 0,
  selectedGoogleShopId = null,
  onSelectGoogleShopId,
  exploredArea = null,
  discoveryRadiusKm,
  registeredStores = STORES,
}) => {
  const gmp = useGmpStatus();
  const effectiveNow = liveNow ?? new Date();
  const effectivePin = pinLocation ?? userLocation;
  const focusLocation = exploredArea?.location ?? effectivePin;

  const selectedGoogleShop = useMemo(
    () =>
      selectedGoogleShopId
        ? discoveredShops.find((s) => s.id === selectedGoogleShopId) ?? null
        : null,
    [selectedGoogleShopId, discoveredShops]
  );

  const orderedStores = useMemo(
    () =>
      sortStoresByEligibility(
        registeredStores,
        storeDistances,
        storeDeliveryRadii,
        hasConfirmedLocation
      ),
    [registeredStores, storeDistances, storeDeliveryRadii, hasConfirmedLocation]
  );

  const nearestStore = orderedStores[0] ?? registeredStores[0] ?? STORES[0];
  const eligibleCount = useMemo(() => {
    if (!hasConfirmedLocation) return 0;
    return registeredStores.filter((s) =>
      isWithinDeliveryRadius(
        storeDistances[s.id] ?? s.distanceKm,
        storeDeliveryRadii[s.id] ?? s.defaultDeliveryRadiusKm
      )
    ).length;
  }, [registeredStores, hasConfirmedLocation, storeDistances, storeDeliveryRadii]);

  const selectedStoreObj = useMemo(
    () =>
      selectedStoreId
        ? registeredStores.find((s) => s.id === selectedStoreId) ?? null
        : null,
    [registeredStores, selectedStoreId]
  );

  const initialCenter = effectivePin
    ? { lat: effectivePin.lat, lng: effectivePin.lng }
    : { lat: DEFAULT_MAP_CENTER[0], lng: DEFAULT_MAP_CENTER[1] };

  const fallbackExistingShops = useMemo(
    () =>
      registeredStores.map((s) => ({
        shopId: s.id,
        nameEn: s.nameEn,
        nameKn: s.nameKn,
        areaEn: s.areaEn,
        address: s.addressEn,
        lat: s.lat,
        lng: s.lng,
        claimed: true,
        isCustomShop: false,
      })),
    [registeredStores]
  );

  if (!gmp.canUseGoogleMaps) {
    return (
      <div className={`relative isolate z-0 w-full ${heightClassName}`}>
        {!gmp.configLoaded ? (
          <div className="flex h-full w-full items-center justify-center gap-2 bg-[#F3EFE6] text-xs text-[#5F645E]">
            <Loader2 className="h-4 w-4 animate-spin text-[#236B48]" />
            <span>Loading map...</span>
          </div>
        ) : (
          <Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center gap-2 bg-[#F3EFE6] text-xs text-[#5F645E]">
                <Loader2 className="h-4 w-4 animate-spin text-[#236B48]" />
                <span>Loading map...</span>
              </div>
            }
          >
            <LeafletFallbackMap
              mode="customer"
              lang={lang}
              pin={focusLocation ?? initialCenter}
              cameraTrigger={recenterTrigger}
              existingShops={fallbackExistingShops}
              discoveredShops={showDiscoveredShops ? discoveredShops : []}
              selectedExistingShopId={selectedStoreId}
              selectedDiscoveredShopId={selectedGoogleShopId}
              heightClassName="h-full"
              draggablePin={draggablePin}
              onPinMoved={(lat, lng) => onPinMove?.({ lat, lng })}
              onSelectExistingShop={(id) => {
                onSelectGoogleShopId?.(null);
                onSelectStoreId(id as StoreId);
              }}
              onSelectDiscoveredShop={(shop) => {
                onSelectStoreId(null);
                onSelectGoogleShopId?.(shop.id);
              }}
            />
          </Suspense>
        )}
      </div>
    );
  }

  return (
    <div className={`relative isolate z-0 w-full ${heightClassName}`}>
      <GoogleMap
        mapId="DEMO_MAP_ID"
        internalUsageAttributionIds={GOOGLE_MAPS_ATTRIBUTION_IDS}
        defaultCenter={initialCenter}
        defaultZoom={14}
        gestureHandling="greedy"
        streetViewControl={false}
        mapTypeControl={false}
        fullscreenControl={false}
        clickableIcons={false}
        className="h-full w-full"
        onClick={(e) => {
          onSelectStoreId(null);
          onSelectGoogleShopId?.(null);
          const latLng = e.detail.latLng;
          if (draggablePin && onPinMove && latLng) {
            onPinMove({
              lat: Number(latLng.lat.toFixed(6)),
              lng: Number(latLng.lng.toFixed(6)),
            });
          }
        }}
      >
        <GoogleMapCameraController
          registeredStores={registeredStores}
          selectedStoreId={selectedStoreId}
          selectedGoogleShop={selectedGoogleShop}
          focusLat={focusLocation?.lat ?? null}
          focusLng={focusLocation?.lng ?? null}
          discoveredShops={discoveredShops}
          showDiscoveredShops={showDiscoveredShops}
          fitDiscoveredTrigger={fitDiscoveredTrigger}
          draggablePin={draggablePin}
          recenterTrigger={recenterTrigger}
          discoveryRadiusKm={discoveryRadiusKm}
        />

        {/* Customer Location / Movable Delivery Pin */}
        {effectivePin && (
          <UserPinMarker
            position={effectivePin}
            draggablePin={draggablePin}
            lang={lang}
            eligibleCount={eligibleCount}
            totalRegisteredShops={registeredStores.length}
            nearestStore={nearestStore}
            nearestDistanceKm={storeDistances[nearestStore.id] ?? nearestStore.distanceKm}
            onPinMove={onPinMove}
          />
        )}

        {/* Active Radius Circle around Current Location or Explored Area (1.5 / 3 / 5 km) */}
        {focusLocation &&
          typeof discoveryRadiusKm === 'number' &&
          discoveryRadiusKm > 0 &&
          (hasConfirmedLocation || Boolean(exploredArea)) && (
            <GoogleMapCircle
              centerLat={focusLocation.lat}
              centerLng={focusLocation.lng}
              radiusMeters={discoveryRadiusKm * 1000}
              strokeColor="#0F766E"
              fillColor="#0F766E"
              fillOpacity={0.05}
              strokeWeight={1.5}
            />
          )}

        {/* Selected Registered Shop Delivery Radius Circle */}
        {selectedStoreObj && (
          <GoogleMapCircle
            centerLat={selectedStoreObj.lat}
            centerLng={selectedStoreObj.lng}
            radiusMeters={
              (storeDeliveryRadii[selectedStoreObj.id] ??
                selectedStoreObj.defaultDeliveryRadiusKm) * 1000
            }
            strokeColor={selectedStoreObj.accentHex}
            fillColor={selectedStoreObj.accentHex}
            fillOpacity={0.08}
          />
        )}

        {/* Explored Area Search Pin */}
        {exploredArea && (
          <AdvancedMarker
            position={{
              lat: exploredArea.location.lat,
              lng: exploredArea.location.lng,
            }}
            anchorPoint={AdvancedMarkerAnchorPoint.BOTTOM}
            zIndex={430}
          >
            <div className="flex flex-col items-center pointer-events-none select-none">
              <div className="mb-1 rounded-full bg-[#0F766E] px-2.5 py-0.5 text-[10px] font-semibold text-white whitespace-nowrap shadow-md">
                {exploredArea.label}
              </div>
              <div className="h-3.5 w-3.5 rounded-full border-2 border-white bg-[#0F766E] shadow-md" />
            </div>
          </AdvancedMarker>
        )}

        {/* Discovered Google Places Nearby Shops (Separate Visual Style from Registered Shops) */}
        {showDiscoveredShops &&
          discoveredShops.map((placeShop) => (
            <GooglePlaceShopMarker
              key={placeShop.id}
              shop={placeShop}
              isSelected={selectedGoogleShopId === placeShop.id}
              lang={lang}
              onSelect={(id) => {
                onSelectStoreId(null);
                onSelectGoogleShopId?.(id);
              }}
              onClose={(closedId) =>
                onSelectGoogleShopId?.(
                  selectedGoogleShopId === closedId ? null : selectedGoogleShopId
                )
              }
            />
          ))}

        {/* Registered KiranaSetu Shop Markers (Always Prominent) */}
        {registeredStores.map((store) => (
          <RegisteredShopMarker
            key={store.id}
            store={store}
            ownershipDoc={shopOwnerships?.[store.id]}
            liveNow={effectiveNow}
            isSelected={selectedStoreId === store.id}
            isActiveStore={activeStoreId === store.id}
            distanceKm={storeDistances[store.id] ?? store.distanceKm}
            deliveryRadiusKm={
              storeDeliveryRadii[store.id] ?? store.defaultDeliveryRadiusKm
            }
            hasConfirmedLocation={hasConfirmedLocation}
            lang={lang}
            onSelectMarker={(id) => {
              onSelectGoogleShopId?.(null);
              onSelectStoreId(id);
            }}
            onCloseInfo={(closedId) =>
              onSelectStoreId(selectedStoreId === closedId ? null : selectedStoreId)
            }
            onEnterShop={onOpenShopCatalogue}
          />
        ))}
      </GoogleMap>

      {/* Floating Recenter-to-GPS Map Button */}
      {onRecenterGps && (
        <button
          type="button"
          onClick={onRecenterGps}
          disabled={recenterLoading}
          title={
            lang === 'kn'
              ? 'ನನ್ನ ಪ್ರಸ್ತುತ GPS ಸ್ಥಳಕ್ಕೆ ಮರುಕೇಂದ್ರೀಕರಿಸಿ'
              : 'Recenter to my current GPS location'
          }
          aria-label="Recenter map to current GPS location"
          className="absolute left-3 bottom-6 z-20 inline-flex items-center gap-1.5 rounded-full border border-[#DCE6DF] bg-white/95 px-3 py-2 text-xs font-semibold text-[#1F241F] shadow-md backdrop-blur-xs transition-colors hover:border-[#236B48] hover:text-[#236B48] disabled:opacity-60 cursor-pointer"
        >
          {recenterLoading ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-[#236B48]" />
          ) : (
            <Crosshair className="h-3.5 w-3.5 text-[#236B48]" />
          )}
          <span className="hidden sm:inline">
            {lang === 'kn' ? 'GPS ಮರುಕೇಂದ್ರೀಕರಿಸಿ' : 'Recenter GPS'}
          </span>
        </button>
      )}
    </div>
  );
};

interface MapSearchOption {
  id: string;
  kind: 'registered' | 'google_place';
  title: string;
  subtitle: string;
  distanceKm?: number;
  isShop: boolean;
  store?: StoreInfo;
  candidate?: PlaceSearchCandidate;
}

interface NearbyShopsMapProps {
  lang: Language;
  activeStoreId: StoreId;
  userLocation: UserLocation | null;
  activeSavedAddress: SavedAddress | null;
  locationLoading: boolean;
  locationError: string | null;
  onRequestLocation: () => void;
  onOpenLocationPicker: (initialCoords?: UserLocation) => void;
  storeDistances: Record<StoreId, number>;
  storeDeliveryRadii: Record<StoreId, number>;
  shopOwnerships?: Partial<Record<StoreId, ShopOwnershipDoc>>;
  registeredStores?: StoreInfo[];
  onOpenShopCatalogue: (id: StoreId) => void;
}

export const NearbyShopsMap: React.FC<NearbyShopsMapProps> = ({
  lang,
  activeStoreId,
  userLocation,
  activeSavedAddress,
  locationLoading,
  locationError,
  onRequestLocation,
  onOpenLocationPicker,
  storeDistances,
  storeDeliveryRadii,
  shopOwnerships,
  registeredStores = STORES,
  onOpenShopCatalogue,
}) => {
  const gmp = useGmpStatus();
  const placesLib = useMapsLibrary('places');

  const [selectedMarkerId, setSelectedMarkerId] = useState<StoreId | null>(null);
  const [selectedGoogleShopId, setSelectedGoogleShopId] = useState<string | null>(
    null
  );
  const [recenterTrigger, setRecenterTrigger] = useState(0);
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

  // Google Places API (New) Nearby Shop Discovery State
  const [showGoogleShops, setShowGoogleShops] = useState(true);
  const [shopFilter, setShopFilter] = useState<NearbyShopFilter>('all');
  const [discoveryRadiusKm, setDiscoveryRadiusKm] = useState<number>(3);
  const [discoveredShops, setDiscoveredShops] = useState<NearbyGoogleShop[]>([]);
  const [discoveringPlaces, setDiscoveringPlaces] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [hasLoadedPlacesOnce, setHasLoadedPlacesOnce] = useState(false);
  const [fitDiscoveredTrigger, setFitDiscoveredTrigger] = useState(0);
  const [manualRefreshSeq, setManualRefreshSeq] = useState(0);

  // Manual Shop / Area Search State
  const [exploreQuery, setExploreQuery] = useState('');
  const [searchingArea, setSearchingArea] = useState(false);
  const [areaCandidates, setAreaCandidates] = useState<MapSearchOption[]>([]);
  const [areaSearchError, setAreaSearchError] = useState<string | null>(null);
  const [exploredArea, setExploredArea] = useState<{
    label: string;
    location: UserLocation;
  } | null>(null);
  const [searchedGoogleShop, setSearchedGoogleShop] =
    useState<NearbyGoogleShop | null>(null);
  const [searchedRegisteredStoreId, setSearchedRegisteredStoreId] =
    useState<StoreId | null>(null);

  const areaAbortRef = useRef<AbortController | null>(null);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const lastRefreshSeqRef = useRef<number>(0);
  const shopFilterRef = useRef<NearbyShopFilter>(shopFilter);
  shopFilterRef.current = shopFilter;

  const hasConfirmedLocation = Boolean(userLocation);

  const activeDiscoveryCenter = useMemo<UserLocation>(() => {
    if (exploredArea) return exploredArea.location;
    if (userLocation) return userLocation;
    return { lat: DEFAULT_MAP_CENTER[0], lng: DEFAULT_MAP_CENTER[1] };
  }, [exploredArea, userLocation]);

  // Accurate distances from current active center (user GPS or explored area)
  const effectiveStoreDistances = useMemo<Record<StoreId, number>>(() => {
    if (!exploredArea && userLocation) return storeDistances;
    const distMap: Record<StoreId, number> = {};
    for (const store of registeredStores) {
      distMap[store.id] = computeDistanceKm(
        activeDiscoveryCenter.lat,
        activeDiscoveryCenter.lng,
        store.lat,
        store.lng
      );
    }
    return distMap;
  }, [
    exploredArea,
    userLocation,
    storeDistances,
    registeredStores,
    activeDiscoveryCenter.lat,
    activeDiscoveryCenter.lng,
  ]);

  // Strictly enforce selected radius (1.5 / 3 / 5 km) for discovered shops,
  // while keeping an explicitly searched shop visible when user searched by name.
  const radiusScopedDiscoveredShops = useMemo(() => {
    const withinRadius = discoveredShops.filter(
      (s) => s.distanceKm <= discoveryRadiusKm
    );
    if (!searchedGoogleShop) return withinRadius;
    return [
      searchedGoogleShop,
      ...withinRadius.filter((s) => s.id !== searchedGoogleShop.id),
    ];
  }, [discoveredShops, discoveryRadiusKm, searchedGoogleShop]);

  const kiranaGoogleShops = useMemo(
    () => filterNearbyGoogleShops(radiusScopedDiscoveredShops, 'kirana'),
    [radiusScopedDiscoveredShops]
  );
  const supermarketGoogleShops = useMemo(
    () => filterNearbyGoogleShops(radiusScopedDiscoveredShops, 'supermarket'),
    [radiusScopedDiscoveredShops]
  );
  const visibleGoogleShops = useMemo(
    () => filterNearbyGoogleShops(radiusScopedDiscoveredShops, shopFilter),
    [radiusScopedDiscoveredShops, shopFilter]
  );

  // Strictly enforce selected radius (1.5 / 3 / 5 km) for KiranaSetu registered shops too,
  // unless that specific registered shop was explicitly searched in the search bar.
  const visibleRegisteredStores = useMemo(() => {
    return registeredStores.filter((store) => {
      if (searchedRegisteredStoreId && store.id === searchedRegisteredStoreId) {
        return true;
      }
      const dist = effectiveStoreDistances[store.id] ?? store.distanceKm;
      return dist <= discoveryRadiusKm;
    });
  }, [
    registeredStores,
    effectiveStoreDistances,
    discoveryRadiusKm,
    searchedRegisteredStoreId,
  ]);

  const centerLatKey = activeDiscoveryCenter.lat.toFixed(4);
  const centerLngKey = activeDiscoveryCenter.lng.toFixed(4);

  const activeCenterLabel = useMemo(() => {
    if (exploredArea) return exploredArea.label;
    if (activeSavedAddress) {
      return (
        activeSavedAddress.area ||
        activeSavedAddress.city ||
        activeSavedAddress.label
      );
    }
    if (userLocation) {
      return lang === 'kn' ? 'ನಿಮ್ಮ ಪ್ರಸ್ತುತ ಸ್ಥಳ' : 'Your GPS Location';
    }
    return lang === 'kn' ? 'ಶಿವಮೊಗ್ಗ ಕೇಂದ್ರ' : 'Shivamogga Center';
  }, [exploredArea, activeSavedAddress, userLocation, lang]);

  // Clear explored area / searched overrides whenever customer updates their confirmed GPS or saved delivery location
  const prevUserLocKeyRef = useRef<string | null>(
    userLocation
      ? `${userLocation.lat.toFixed(5)},${userLocation.lng.toFixed(5)}`
      : null
  );
  useEffect(() => {
    const nextKey = userLocation
      ? `${userLocation.lat.toFixed(5)},${userLocation.lng.toFixed(5)}`
      : null;
    if (nextKey && nextKey !== prevUserLocKeyRef.current) {
      setExploredArea(null);
      setSearchedGoogleShop(null);
      setSearchedRegisteredStoreId(null);
      setSelectedGoogleShopId(null);
      setSelectedMarkerId(null);
      setRecenterTrigger((t) => t + 1);
    }
    prevUserLocKeyRef.current = nextKey;
  }, [userLocation?.lat, userLocation?.lng]);

  // Keep selected markers valid when radius filter tightens (e.g. 5 km -> 1.5 km)
  useEffect(() => {
    if (
      selectedMarkerId &&
      !visibleRegisteredStores.some((s) => s.id === selectedMarkerId)
    ) {
      setSelectedMarkerId(null);
    }
  }, [selectedMarkerId, visibleRegisteredStores]);

  useEffect(() => {
    if (
      selectedGoogleShopId &&
      !visibleGoogleShops.some((s) => s.id === selectedGoogleShopId)
    ) {
      setSelectedGoogleShopId(null);
    }
  }, [selectedGoogleShopId, visibleGoogleShops]);

  const registeredStoresRef = useRef(registeredStores);
  registeredStoresRef.current = registeredStores;

  // Cached Places API (New) discovery (with OSM Overpass fallback) triggered strictly on primitive key changes
  useEffect(() => {
    if (!showGoogleShops || !gmp.configLoaded) return;

    const useGooglePlaces =
      Boolean(placesLib) &&
      gmp.canUseGoogleMaps &&
      !isGmpQuotaExceeded() &&
      !isGmpAuthFailed();
    const providerKey = useGooglePlaces ? 'gmp' : 'osm';
    const requestKey = `${providerKey}:${centerLatKey},${centerLngKey},${discoveryRadiusKm},${manualRefreshSeq}`;
    if (lastFetchedKeyRef.current === requestKey) return;

    let cancelled = false;
    const controller = new AbortController();
    const forceRefresh = manualRefreshSeq !== lastRefreshSeqRef.current;
    lastRefreshSeqRef.current = manualRefreshSeq;
    const latNum = Number(centerLatKey);
    const lngNum = Number(centerLngKey);

    setDiscoveringPlaces(true);
    setPlacesError(null);

    const run = async () => {
      if (useGooglePlaces && placesLib) {
        try {
          return await searchNearbyGoogleShops({
            placesLib,
            lat: latNum,
            lng: lngNum,
            radiusKm: discoveryRadiusKm,
            forceRefresh,
            registeredShops: registeredStoresRef.current,
          });
        } catch {
          return await searchNearbyOsmShopsFallback({
            lat: latNum,
            lng: lngNum,
            radiusKm: discoveryRadiusKm,
            registeredShops: registeredStoresRef.current,
            signal: controller.signal,
          });
        }
      }
      return await searchNearbyOsmShopsFallback({
        lat: latNum,
        lng: lngNum,
        radiusKm: discoveryRadiusKm,
        registeredShops: registeredStoresRef.current,
        signal: controller.signal,
      });
    };

    run()
      .then((shops) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = requestKey;
        setDiscoveredShops(shops);
        setHasLoadedPlacesOnce(true);
        setDiscoveringPlaces(false);
        const activeMatches = filterNearbyGoogleShops(
          shops,
          shopFilterRef.current
        );
        if (activeMatches.length > 0) {
          setFitDiscoveredTrigger((n) => n + 1);
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        lastFetchedKeyRef.current = requestKey;
        setDiscoveringPlaces(false);
        if (isGmpQuotaError(err)) {
          setPlacesError(
            lang === 'kn'
              ? 'Google Maps ದೈನಂದಿನ ಕೋಟಾ ಮಿತಿ ತಲುಪಿದೆ. ನೋಂದಾಯಿತ KiranaSetu ಅಂಗಡಿಗಳು ಇನ್ನೂ ಲಭ್ಯವಿವೆ.'
              : 'Google Maps daily quota reached. Registered KiranaSetu shops remain available.'
          );
        } else {
          setPlacesError(
            lang === 'kn'
              ? 'ಹತ್ತಿರದ ಅಂಗಡಿಗಳನ್ನು ಲೋಡ್ ಮಾಡಲು ಸಾಧ್ಯವಾಗಲಿಲ್ಲ. ದಯವಿಟ್ಟು ನಂತರ ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
              : 'Could not load nearby grocery shops right now. Please try again.'
          );
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    placesLib,
    gmp.configLoaded,
    gmp.canUseGoogleMaps,
    showGoogleShops,
    centerLatKey,
    centerLngKey,
    discoveryRadiusKm,
    manualRefreshSeq,
    lang,
  ]);

  useEffect(() => {
    return () => {
      if (areaAbortRef.current) {
        areaAbortRef.current.abort();
      }
    };
  }, []);

  const handleSelectMapSearchOption = (option: MapSearchOption) => {
    setAreaCandidates([]);
    setAreaSearchError(null);
    setExploreQuery(option.title);

    if (option.kind === 'registered' && option.store) {
      setExploredArea(null);
      setSearchedGoogleShop(null);
      setSearchedRegisteredStoreId(option.store.id);
      setSelectedGoogleShopId(null);
      setSelectedMarkerId(option.store.id);
      setRecenterTrigger((t) => t + 1);
      return;
    }

    const cand = option.candidate;
    if (!cand) return;

    const isAreaOnly =
      cand.source !== 'google_places' ||
      isGeographicPlaceType(cand.primaryType, cand.types);
    if (!isAreaOnly) {
      const matchingRegistered = registeredStores.find((reg) =>
        overlapsRegisteredShop(cand.lat, cand.lng, cand.shortTitle, [reg])
      );
      if (matchingRegistered) {
        setExploredArea(null);
        setSearchedGoogleShop(null);
        setSearchedRegisteredStoreId(matchingRegistered.id);
        setSelectedGoogleShopId(null);
        setSelectedMarkerId(matchingRegistered.id);
        setRecenterTrigger((t) => t + 1);
        return;
      }

      const distOrigin = userLocation ?? activeDiscoveryCenter;
      const mappedShop =
        candidateToNearbyGoogleShop(cand, distOrigin.lat, distOrigin.lng) ??
        ({
          id:
            cand.placeId ||
            `search:${cand.lat.toFixed(5)},${cand.lng.toFixed(5)}`,
          name: cand.shortTitle,
          category: 'grocery_store',
          primaryType: cand.primaryType ?? 'grocery_store',
          primaryTypeDisplayName:
            cand.primaryTypeDisplayName ?? 'Grocery Store',
          lat: cand.lat,
          lng: cand.lng,
          distanceKm: computeDistanceKm(
            distOrigin.lat,
            distOrigin.lng,
            cand.lat,
            cand.lng
          ),
          formattedAddress: cand.displayName || null,
          rating: cand.rating ?? null,
          userRatingCount: cand.userRatingCount ?? null,
          googleMapsURI: cand.googleMapsURI ?? null,
          source: cand.source === 'google_places' ? 'google_places' : 'osm',
        } satisfies NearbyGoogleShop);

      setExploredArea(null);
      setSearchedRegisteredStoreId(null);
      setSearchedGoogleShop(mappedShop);
      setShowGoogleShops(true);
      setShopFilter('all');
      setSelectedMarkerId(null);
      setSelectedGoogleShopId(mappedShop.id);
      setRecenterTrigger((t) => t + 1);
      return;
    }

    setSearchedGoogleShop(null);
    setSearchedRegisteredStoreId(null);
    setSelectedMarkerId(null);
    setSelectedGoogleShopId(null);
    setExploredArea({
      label: cand.shortTitle,
      location: { lat: cand.lat, lng: cand.lng },
    });
    setShowGoogleShops(true);
    setRecenterTrigger((t) => t + 1);
  };

  const handleExploreAreaSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = exploreQuery.trim();
    if (q.length < 2) return;

    if (areaAbortRef.current) {
      areaAbortRef.current.abort();
    }
    const controller = new AbortController();
    areaAbortRef.current = controller;

    setSearchingArea(true);
    setAreaSearchError(null);
    setAreaCandidates([]);

    const normQuery = q.toLowerCase();
    const distOrigin = userLocation ?? activeDiscoveryCenter;
    const matchedRegistered: MapSearchOption[] = registeredStores
      .filter((store) => {
        const hay = `${store.nameEn} ${store.nameKn} ${store.areaEn} ${store.addressEn} ${store.specialtyEn}`.toLowerCase();
        return hay.includes(normQuery);
      })
      .map((store) => ({
        id: `reg:${store.id}`,
        kind: 'registered' as const,
        title: lang === 'kn' ? store.nameKn : store.nameEn,
        subtitle: lang === 'kn' ? store.addressKn : store.addressEn,
        distanceKm: computeDistanceKm(
          distOrigin.lat,
          distOrigin.lng,
          store.lat,
          store.lng
        ),
        isShop: true,
        store,
      }));

    try {
      let results: PlaceSearchCandidate[] = [];
      if (placesLib) {
        try {
          results = await searchGooglePlacesText(
            placesLib,
            q,
            activeDiscoveryCenter,
            { shopMode: true }
          );
        } catch {
          // Graceful fallback to Nominatim if Places text search is unavailable/quota-limited
          results = await searchNominatimPlaces(q, controller.signal);
        }
      } else {
        results = await searchNominatimPlaces(q, controller.signal);
      }

      if (controller.signal.aborted) return;

      const googleOptions: MapSearchOption[] = results
        .filter(
          (cand) =>
            !matchedRegistered.some(
              (m) =>
                m.store &&
                overlapsRegisteredShop(cand.lat, cand.lng, cand.shortTitle, [
                  m.store,
                ])
            )
        )
        .map((cand, idx) => ({
          id: cand.placeId || `gp:${cand.lat}-${cand.lng}-${idx}`,
          kind: 'google_place' as const,
          title: cand.shortTitle,
          subtitle: cand.subtitle,
          distanceKm: computeDistanceKm(
            distOrigin.lat,
            distOrigin.lng,
            cand.lat,
            cand.lng
          ),
          isShop:
            cand.source === 'google_places' &&
            !isGeographicPlaceType(cand.primaryType, cand.types),
          candidate: cand,
        }));

      const combined = [...matchedRegistered, ...googleOptions];

      if (combined.length === 0) {
        setAreaSearchError(
          lang === 'kn'
            ? `"${q}" ಗೆ ಯಾವುದೇ ಅಂಗಡಿ ಅಥವಾ ಸ್ಥಳ ಕಂಡುಬಂದಿಲ್ಲ.`
            : `No matching grocery shop or area found for "${q}". Try adding the area/city (e.g., "Sri Lakshmi Kirana, Shivamogga").`
        );
        return;
      }

      if (combined.length === 1) {
        handleSelectMapSearchOption(combined[0]);
      } else {
        setAreaCandidates(combined);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      if (matchedRegistered.length > 0) {
        if (matchedRegistered.length === 1) {
          handleSelectMapSearchOption(matchedRegistered[0]);
        } else {
          setAreaCandidates(matchedRegistered);
        }
        return;
      }
      setAreaSearchError(
        err instanceof Error && err.message
          ? err.message
          : lang === 'kn'
            ? 'ಹುಡುಕಾಟ ತಾತ್ಕಾಲಿಕವಾಗಿ ಲಭ್ಯವಿಲ್ಲ.'
            : 'Search is temporarily unavailable.'
      );
    } finally {
      if (areaAbortRef.current === controller) {
        setSearchingArea(false);
      }
    }
  };

  const handleResetExploredArea = () => {
    setExploredArea(null);
    setSearchedGoogleShop(null);
    setSearchedRegisteredStoreId(null);
    setExploreQuery('');
    setAreaCandidates([]);
    setAreaSearchError(null);
    setSelectedGoogleShopId(null);
    setSelectedMarkerId(null);
    setRecenterTrigger((t) => t + 1);
  };

  const sortedStores = useMemo(
    () =>
      sortStoresByEligibility(
        visibleRegisteredStores,
        effectiveStoreDistances,
        storeDeliveryRadii,
        hasConfirmedLocation || Boolean(exploredArea)
      ),
    [
      visibleRegisteredStores,
      hasConfirmedLocation,
      exploredArea,
      effectiveStoreDistances,
      storeDeliveryRadii,
    ]
  );

  const allNearestRegisteredStore = useMemo(() => {
    let best: { store: StoreInfo; distKm: number } | null = null;
    for (const store of registeredStores) {
      const distKm = effectiveStoreDistances[store.id] ?? store.distanceKm;
      if (!best || distKm < best.distKm) {
        best = { store, distKm };
      }
    }
    return best;
  }, [registeredStores, effectiveStoreDistances]);

  const eligibleShopCount = useMemo(() => {
    if (!hasConfirmedLocation) return 0;
    return visibleRegisteredStores.filter((s) =>
      isWithinDeliveryRadius(
        effectiveStoreDistances[s.id] ?? s.distanceKm,
        storeDeliveryRadii[s.id] ?? s.defaultDeliveryRadiusKm
      )
    ).length;
  }, [
    visibleRegisteredStores,
    hasConfirmedLocation,
    effectiveStoreDistances,
    storeDeliveryRadii,
  ]);

  const nearestStore =
    sortedStores[0] ?? allNearestRegisteredStore?.store ?? registeredStores[0] ?? STORES[0];

  return (
    <section
      aria-label="Nearby Kirana Shops Map"
      className="mx-auto max-w-7xl px-4 pt-2 pb-16 sm:px-6 lg:px-8"
    >
      <div className="overflow-hidden rounded-2xl border border-[#ECE7DC] bg-white shadow-[0_2px_10px_-6px_rgba(31,36,31,0.08)]">
        {/* Map Header Bar matching Frosted Ivory theme */}
        <div className="flex flex-col gap-3 border-b border-[#ECE7DC] bg-[#F8F5EE] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <MapPin className="h-4 w-4 text-[#236B48] shrink-0" />
              <h2 className="font-display text-lg font-semibold text-[#1F241F]">
                {lang === 'kn'
                  ? 'ನಕ್ಷೆಯಲ್ಲಿ ಹತ್ತಿರದ ಕಿರಾಣಾ ಅಂಗಡಿಗಳು'
                  : 'Nearby Kirana Shops Map'}
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-[#5F645E]">
              {hasConfirmedLocation
                ? visibleRegisteredStores.length > 0 && eligibleShopCount > 0
                  ? lang === 'kn'
                    ? `${discoveryRadiusKm} km ವ್ಯಾಪ್ತಿಯಲ್ಲಿ ${eligibleShopCount}/${visibleRegisteredStores.length} ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳಿಂದ ವಿತರಣೆ ಲಭ್ಯ • ಅತಿ ಹತ್ತಿರ: ${nearestStore.nameKn} (${effectiveStoreDistances[nearestStore.id] ?? nearestStore.distanceKm} km)${
                        activeSavedAddress ? ` • ${activeSavedAddress.label}` : ''
                      }`
                    : `${eligibleShopCount} of ${visibleRegisteredStores.length} registered shop${visibleRegisteredStores.length === 1 ? '' : 's'} within ${discoveryRadiusKm} km deliver here • Nearest: ${nearestStore.nameEn} (${effectiveStoreDistances[nearestStore.id] ?? nearestStore.distanceKm} km)${
                        activeSavedAddress ? ` • ${activeSavedAddress.label}` : ''
                      }`
                  : lang === 'kn'
                    ? `${discoveryRadiusKm} km ವ್ಯಾಪ್ತಿಯಲ್ಲಿ ವಿತರಣಾ ವ್ಯಾಪ್ತಿಯೊಳಗಿನ ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳಿಲ್ಲ (ಅತಿ ಹತ್ತಿರ: ${nearestStore.nameKn} — ${effectiveStoreDistances[nearestStore.id] ?? nearestStore.distanceKm} km).`
                    : `No registered shops delivering within ${discoveryRadiusKm} km (nearest: ${nearestStore.nameEn} at ${effectiveStoreDistances[nearestStore.id] ?? nearestStore.distanceKm} km) • Try 3 km / 5 km or search a shop by name.`
                : lang === 'kn'
                  ? 'ನಿಖರ ದೂರ ಮತ್ತು ವಿತರಣಾ ಲಭ್ಯತೆ ಪರಿಶೀಲಿಸಲು ನಿಮ್ಮ ಸ್ಥಳವನ್ನು ಗುರುತಿಸಿ, ಅಥವಾ ಯಾವುದೇ ಅಂಗಡಿ / ಪ್ರದೇಶವನ್ನು ಹುಡುಕಿ.'
                  : 'Detect your current location for nearby shops within 1.5 / 3 / 5 km, or search any particular grocery shop on the map.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onOpenLocationPicker(userLocation ?? undefined)}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-[#DCE6DF] bg-[#EAF5EE] px-3.5 text-xs font-semibold text-[#236B48] transition-colors hover:bg-[#DCF0E3] whitespace-nowrap cursor-pointer"
            >
              <Navigation className="h-3.5 w-3.5" />
              <span>
                {activeSavedAddress
                  ? lang === 'kn'
                    ? 'ವಿಳಾಸ ಬದಲಿಸಿ'
                    : 'Change Address'
                  : lang === 'kn'
                    ? 'ವಿಳಾಸ / ಪಿನ್ ಆಯ್ಕೆಮಾಡಿ'
                    : 'Set Delivery Address'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setExploredArea(null);
                setSearchedGoogleShop(null);
                setSearchedRegisteredStoreId(null);
                setExploreQuery('');
                setAreaCandidates([]);
                setAreaSearchError(null);
                setSelectedGoogleShopId(null);
                setSelectedMarkerId(null);
                setRecenterTrigger((t) => t + 1);
                onRequestLocation();
              }}
              disabled={locationLoading}
              className="inline-flex h-9 items-center justify-center gap-1.5 rounded-full border border-[#E2DACA] bg-white px-4 text-xs font-semibold text-[#1F241F] shadow-[0_1px_2px_rgba(31,36,31,0.03)] transition-colors hover:border-[#236B48]/40 hover:bg-[#FCFBF7] disabled:opacity-60 whitespace-nowrap cursor-pointer"
            >
              {locationLoading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#236B48]" />
              ) : (
                <Crosshair className="h-3.5 w-3.5 text-[#236B48]" />
              )}
              <span>
                {locationLoading
                  ? lang === 'kn'
                    ? 'ಸ್ಥಳ ಹುಡುಕಲಾಗುತ್ತಿದೆ...'
                    : 'Detecting...'
                  : lang === 'kn'
                    ? 'ನನ್ನ ಪ್ರಸ್ತುತ ಸ್ಥಳ ಬಳಸಿ'
                    : 'Use My Current Location'}
              </span>
            </button>
          </div>
        </div>

        {/* Google Places Nearby Discovery & Area/Shop Search Toolbar */}
        <div className="border-b border-[#ECE7DC] bg-[#FCFBF7] px-4 py-3 space-y-2.5">
          <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
            {/* Search a Particular Shop or Area */}
            <form
              onSubmit={handleExploreAreaSearch}
              className="relative flex-1 max-w-xl"
            >
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#7A7E77]" />
              <input
                type="text"
                value={exploreQuery}
                onChange={(e) => {
                  setExploreQuery(e.target.value);
                  setAreaSearchError(null);
                  if (!e.target.value.trim()) {
                    setAreaCandidates([]);
                  }
                }}
                placeholder={
                  lang === 'kn'
                    ? 'ನಿರ್ದಿಷ್ಟ ಅಂಗಡಿ ಅಥವಾ ಪ್ರದೇಶ ಹುಡುಕಿ (ಉದಾ: Malgudi Angadi, Gandhi Bazaar)'
                    : 'Search a particular grocery shop or area (e.g., Malgudi Angadi or Gandhi Bazaar)'
                }
                aria-label="Search a particular grocery shop or area"
                className="w-full rounded-xl border border-[#E5DFD3] bg-white py-2 pl-9 pr-28 text-xs text-[#1F241F] placeholder:text-[#8A8E86] focus:border-[#236B48] focus:outline-none"
              />
              {exploreQuery.length > 0 && !searchingArea && (
                <button
                  type="button"
                  onClick={handleResetExploredArea}
                  aria-label="Clear search"
                  className="absolute right-[78px] top-1/2 -translate-y-1/2 rounded-md p-1 text-[#7A7E77] hover:bg-[#ECE7DC]/70 hover:text-[#1F241F] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                type="submit"
                disabled={searchingArea || exploreQuery.trim().length < 2}
                className="absolute right-1.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 rounded-lg bg-[#E6F4F1] px-2.5 py-1 text-[11px] font-semibold text-[#0F766E] hover:bg-[#D5ECE7] disabled:opacity-45 cursor-pointer"
              >
                {searchingArea ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <Search className="h-3 w-3" />
                )}
                <span>{lang === 'kn' ? 'ಹುಡುಕಿ' : 'Search'}</span>
              </button>
            </form>

            {/* Category Filter (All / Grocery & Kirana / Supermarkets) + Radius + Toggle + Refresh */}
            <div className="flex flex-wrap items-center gap-2">
              <div
                className="inline-flex items-center rounded-lg border border-[#E5DFD3] bg-white p-0.5 text-[11px] font-semibold"
                role="group"
                aria-label="Nearby Google Places shop category filter"
              >
                <button
                  type="button"
                  onClick={() => {
                    setShopFilter('all');
                    setSelectedGoogleShopId(null);
                    setShowGoogleShops(true);
                    if (discoveredShops.length > 0) {
                      setFitDiscoveredTrigger((n) => n + 1);
                    }
                  }}
                  className={`rounded-md px-2 py-1 transition-colors tabular-nums cursor-pointer ${
                    shopFilter === 'all'
                      ? 'bg-[#1F241F] text-white'
                      : 'text-[#535852] hover:bg-[#F3EFE6]'
                  }`}
                >
                  {lang === 'kn'
                    ? `ಎಲ್ಲಾ (${radiusScopedDiscoveredShops.length})`
                    : `All (${radiusScopedDiscoveredShops.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShopFilter('kirana');
                    setSelectedGoogleShopId(null);
                    setShowGoogleShops(true);
                    if (kiranaGoogleShops.length > 0) {
                      setFitDiscoveredTrigger((n) => n + 1);
                    }
                  }}
                  className={`rounded-md px-2 py-1 transition-colors tabular-nums cursor-pointer ${
                    shopFilter === 'kirana'
                      ? 'bg-[#0F766E] text-white'
                      : 'text-[#535852] hover:bg-[#F3EFE6]'
                  }`}
                >
                  {lang === 'kn'
                    ? `ಕಿರಾಣಾ & ದಿನಸಿ (${kiranaGoogleShops.length})`
                    : `Grocery & Kirana (${kiranaGoogleShops.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShopFilter('supermarket');
                    setSelectedGoogleShopId(null);
                    setShowGoogleShops(true);
                    if (supermarketGoogleShops.length > 0) {
                      setFitDiscoveredTrigger((n) => n + 1);
                    }
                  }}
                  className={`rounded-md px-2 py-1 transition-colors tabular-nums cursor-pointer ${
                    shopFilter === 'supermarket'
                      ? 'bg-[#4338CA] text-white'
                      : 'text-[#535852] hover:bg-[#F3EFE6]'
                  }`}
                >
                  {lang === 'kn'
                    ? `ಸೂಪರ್‌ಮಾರ್ಕೆಟ್ (${supermarketGoogleShops.length})`
                    : `Supermarkets (${supermarketGoogleShops.length})`}
                </button>
              </div>

              <div
                className="inline-flex items-center rounded-lg border border-[#E5DFD3] bg-white p-0.5 text-[11px] font-semibold"
                role="group"
                aria-label="Nearby shop discovery radius"
              >
                {[1.5, 3, 5].map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => {
                      setDiscoveryRadiusKm(r);
                      setSearchedGoogleShop(null);
                      setSearchedRegisteredStoreId(null);
                      setRecenterTrigger((t) => t + 1);
                    }}
                    className={`rounded-md px-2 py-1 transition-colors tabular-nums cursor-pointer ${
                      discoveryRadiusKm === r
                        ? 'bg-[#0F766E] text-white'
                        : 'text-[#535852] hover:bg-[#F3EFE6]'
                    }`}
                  >
                    {r} km
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setShowGoogleShops((prev) => !prev)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                  showGoogleShops
                    ? 'border-[#BFE3DC] bg-[#E6F4F1] text-[#0F766E]'
                    : 'border-[#E5DFD3] bg-white text-[#5F645E] hover:bg-[#F3EFE6]'
                }`}
              >
                {showGoogleShops ? (
                  <Eye className="h-3.5 w-3.5" />
                ) : (
                  <EyeOff className="h-3.5 w-3.5" />
                )}
                <span>
                  {lang === 'kn'
                    ? showGoogleShops
                      ? 'ಹತ್ತಿರದ ಅಂಗಡಿ ಮರೆಮಾಡಿ'
                      : 'ಹತ್ತಿರದ ಅಂಗಡಿ ತೋರಿಸಿ'
                    : showGoogleShops
                      ? 'Hide Nearby'
                      : 'Show Nearby'}
                </span>
              </button>

              <button
                type="button"
                disabled={discoveringPlaces || !showGoogleShops || !placesLib}
                onClick={() => {
                  lastFetchedKeyRef.current = null;
                  setManualRefreshSeq((n) => n + 1);
                }}
                title={
                  lang === 'kn'
                    ? 'ಹತ್ತಿರದ ಅಂಗಡಿಗಳನ್ನು ಮರುಲೋಡ್ ಮಾಡಿ'
                    : 'Refresh nearby Google Places shops'
                }
                className="inline-flex items-center gap-1 rounded-lg border border-[#E5DFD3] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#474C47] hover:bg-[#F3EFE6] disabled:opacity-45 cursor-pointer"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${discoveringPlaces ? 'animate-spin text-[#0F766E]' : ''}`}
                />
                <span className="hidden sm:inline">
                  {lang === 'kn' ? 'ರಿಫ್ರೆಶ್' : 'Refresh'}
                </span>
              </button>
            </div>
          </div>

          {/* Active Exploration Area Pill / Status Line */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 text-[#535852]">
              <span className="inline-flex items-center gap-1 font-medium">
                <Compass className="h-3.5 w-3.5 text-[#0F766E]" />
                {lang === 'kn'
                  ? `ಹುಡುಕಾಟ ಕೇಂದ್ರ: ${activeCenterLabel} (${discoveryRadiusKm} km)`
                  : `Showing shops within ${discoveryRadiusKm} km of ${activeCenterLabel}`}
              </span>
              {(exploredArea || searchedGoogleShop || searchedRegisteredStoreId) && (
                <button
                  type="button"
                  onClick={handleResetExploredArea}
                  className="inline-flex items-center gap-1 rounded-md border border-[#DCE6DF] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#236B48] hover:bg-[#EAF5EE] cursor-pointer"
                >
                  <X className="h-2.5 w-2.5" />
                  <span>
                    {hasConfirmedLocation
                      ? lang === 'kn'
                        ? 'ನನ್ನ ಸ್ಥಳಕ್ಕೆ ಹಿಂತಿರುಗಿ'
                        : 'Back to My Location'
                      : lang === 'kn'
                        ? 'ಮರುಹೊಂದಿಸಿ'
                        : 'Reset Search'}
                  </span>
                </button>
              )}
            </div>

            {discoveringPlaces ? (
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#0F766E]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>
                  {lang === 'kn'
                    ? 'Google Places ನಿಂದ ಹತ್ತಿರದ ದಿನಸಿ ಅಂಗಡಿಗಳನ್ನು ಹುಡುಕಲಾಗುತ್ತಿದೆ...'
                    : 'Discovering nearby grocery & supermarket shops...'}
                </span>
              </span>
            ) : showGoogleShops && hasLoadedPlacesOnce && !placesError ? (
              <span className="text-[#475569] tabular-nums">
                {visibleGoogleShops.length > 0
                  ? lang === 'kn'
                    ? `${visibleGoogleShops.length} ಹತ್ತಿರದ Google Places ಅಂಗಡಿಗಳು ಕಂಡುಬಂದಿವೆ (ವಿವರಗಳಿಗೆ ಪಿನ್ ಒತ್ತಿ)`
                    : `Found ${visibleGoogleShops.length} grocery shop${visibleGoogleShops.length === 1 ? '' : 's'} within ${discoveryRadiusKm} km (tap any pin)`
                  : lang === 'kn'
                    ? `${discoveryRadiusKm} km ವ್ಯಾಪ್ತಿಯಲ್ಲಿ ಈ ವರ್ಗದ ಅಂಗಡಿಗಳು ಕಂಡುಬಂದಿಲ್ಲ`
                    : `No matching stores found within ${discoveryRadiusKm} km — try 3 km or 5 km`}
              </span>
            ) : null}
          </div>

          {/* Search Candidates Dropdown (Registered Shops, Google Shops, or Areas) */}
          {areaCandidates.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-[#BFE3DC] bg-white">
              <div className="flex items-center justify-between border-b border-[#E6F4F1] bg-[#F2FAF8] px-3 py-1.5 text-[11px] font-semibold text-[#0F766E]">
                <span>
                  {lang === 'kn'
                    ? 'ಅಂಗಡಿ ಅಥವಾ ಪ್ರದೇಶವನ್ನು ಆಯ್ಕೆಮಾಡಿ'
                    : 'Select a matching shop or area'}
                </span>
                <button
                  type="button"
                  onClick={() => setAreaCandidates([])}
                  className="text-[#5F645E] hover:text-[#1F241F] cursor-pointer"
                >
                  {lang === 'kn' ? 'ಮುಚ್ಚಿ' : 'Close'}
                </button>
              </div>
              <ul className="divide-y divide-[#F1F5F9] max-h-48 overflow-y-auto soft-scroll">
                {areaCandidates.map((opt) => (
                  <li key={opt.id}>
                    <button
                      type="button"
                      onClick={() => handleSelectMapSearchOption(opt)}
                      className="flex w-full items-start gap-2 px-3 py-2 text-left text-xs hover:bg-[#F2FAF8] cursor-pointer"
                    >
                      {opt.kind === 'registered' ? (
                        <Store className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#236B48]" />
                      ) : (
                        <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#0F766E]" />
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <p className="font-semibold text-[#1F241F] truncate">
                            {opt.title}
                          </p>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`rounded px-1.5 py-0.5 text-[9.5px] font-semibold ${
                                opt.kind === 'registered'
                                  ? 'bg-[#EAF5EE] text-[#1E5C3E]'
                                  : opt.isShop
                                    ? 'bg-[#E6F4F1] text-[#0F766E]'
                                    : 'bg-[#F1F5F9] text-[#475569]'
                              }`}
                            >
                              {opt.kind === 'registered'
                                ? 'KiranaSetu'
                                : opt.isShop
                                  ? 'Grocery Shop'
                                  : 'Area'}
                            </span>
                            {typeof opt.distanceKm === 'number' && (
                              <span className="text-[10.5px] font-medium text-[#5F645E] tabular-nums">
                                {opt.distanceKm} km
                              </span>
                            )}
                          </div>
                        </div>
                        {opt.subtitle && (
                          <p className="text-[11px] text-[#5F645E] line-clamp-1">
                            {opt.subtitle}
                          </p>
                        )}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {areaSearchError && (
            <div className="flex items-center gap-2 rounded-xl border border-[#F0E1C6] bg-[#FFF9EF] px-3 py-2 text-xs text-[#7D5211]">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#B47818]" />
              <span>{areaSearchError}</span>
            </div>
          )}

          {placesError && showGoogleShops && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#F2D4C8] bg-[#FDF0EB] px-3 py-2 text-xs text-[#8E3519]">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-[#B84A27]" />
                <span>{placesError}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  lastFetchedKeyRef.current = null;
                  setManualRefreshSeq((n) => n + 1);
                }}
                className="font-semibold underline hover:text-[#66230E] cursor-pointer"
              >
                {lang === 'kn' ? 'ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ' : 'Retry'}
              </button>
            </div>
          )}
        </div>

        {/* Location Error Notice (if user denied permission or GPS unavailable) */}
        {locationError && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#F2D4C8] bg-[#FDF0EB] px-4 py-2.5 text-xs text-[#8E3519]">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-[#B84A27]" />
              <span>{locationError}</span>
            </div>
            <button
              type="button"
              onClick={() => onOpenLocationPicker(userLocation ?? undefined)}
              className="font-semibold underline text-[#8E3519] hover:text-[#66230E] cursor-pointer"
            >
              {lang === 'kn' ? 'ಕೈಯಾರೆ ವಿಳಾಸ ನಮೂದಿಸಿ' : 'Enter Address Manually'}
            </button>
          </div>
        )}

        {/* Shared Interactive Google Maps Canvas */}
        <KiranaGoogleMap
          lang={lang}
          activeStoreId={activeStoreId}
          userLocation={userLocation}
          pinLocation={userLocation}
          draggablePin={Boolean(userLocation) && !exploredArea}
          onPinMove={(moved) => onOpenLocationPicker(moved)}
          onRecenterGps={() => {
            setExploredArea(null);
            setSearchedGoogleShop(null);
            setSearchedRegisteredStoreId(null);
            setSelectedGoogleShopId(null);
            setSelectedMarkerId(null);
            setRecenterTrigger((t) => t + 1);
            onRequestLocation();
          }}
          recenterLoading={locationLoading}
          recenterTrigger={recenterTrigger}
          selectedStoreId={selectedMarkerId}
          onSelectStoreId={setSelectedMarkerId}
          storeDistances={effectiveStoreDistances}
          storeDeliveryRadii={storeDeliveryRadii}
          shopOwnerships={shopOwnerships}
          liveNow={liveNow}
          hasConfirmedLocation={hasConfirmedLocation}
          onOpenShopCatalogue={onOpenShopCatalogue}
          discoveredShops={visibleGoogleShops}
          showDiscoveredShops={showGoogleShops}
          fitDiscoveredTrigger={fitDiscoveredTrigger}
          selectedGoogleShopId={selectedGoogleShopId}
          onSelectGoogleShopId={setSelectedGoogleShopId}
          exploredArea={exploredArea}
          discoveryRadiusKm={discoveryRadiusKm}
          registeredStores={visibleRegisteredStores}
        />

        {/* Map Legend + Registered KiranaSetu Shops & Separate Discovered Google Places Footer */}
        <div className="space-y-2.5 border-t border-[#ECE7DC] bg-[#FCFBF7] px-4 py-3">
          {/* Clear Visual Distinction Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#535852]">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 font-semibold text-[#1F241F]">
                <span className="inline-flex h-4 items-center rounded-full border-2 border-[#236B48] bg-white px-1.5 text-[9px] font-bold text-[#236B48]">
                  MA
                </span>
                <span>
                  {lang === 'kn'
                    ? `KiranaSetu ಅಂಗಡಿಗಳು (${visibleRegisteredStores.length})`
                    : `KiranaSetu Within ${discoveryRadiusKm} km (${visibleRegisteredStores.length})`}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#115E59]">
                <span className="inline-flex h-4 items-center gap-1 rounded-full border border-[#0F766E] bg-[#F0FDFA] px-1.5 text-[9px] font-semibold text-[#115E59]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#0F766E]" />
                  GP
                </span>
                <span>
                  {lang === 'kn'
                    ? `Google Places ದಿನಸಿ/ಕಿರಾಣಾ (${showGoogleShops ? kiranaGoogleShops.length : 0})`
                    : `Google Places Grocery & Convenience (${showGoogleShops ? kiranaGoogleShops.length : 0})`}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 font-medium text-[#3730A3]">
                <span className="inline-flex h-4 items-center gap-1 rounded-full border border-[#4338CA] bg-[#EEF2FF] px-1.5 text-[9px] font-semibold text-[#3730A3]">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#4338CA]" />
                  SM
                </span>
                <span>
                  {lang === 'kn'
                    ? `ಸೂಪರ್‌ಮಾರ್ಕೆಟ್‌ಗಳು (${showGoogleShops ? supermarketGoogleShops.length : 0})`
                    : `Supermarkets (${showGoogleShops ? supermarketGoogleShops.length : 0})`}
                </span>
              </span>
            </div>
            <span className="text-[11px] text-[#7A7E77]">
              {activeCenterLabel}
            </span>
          </div>

          {/* Registered KiranaSetu Shops Quick Strip (strictly within selected radius, plus explicit search match) */}
          {sortedStores.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              {sortedStores.map((store) => {
                const radiusKm =
                  storeDeliveryRadii[store.id] ?? store.defaultDeliveryRadiusKm;
                const distVal = effectiveStoreDistances[store.id] ?? store.distanceKm;
                const eligible = hasConfirmedLocation
                  ? isWithinDeliveryRadius(distVal, radiusKm)
                  : null;
                const liveStatus = evaluateLiveShopStatus(
                  store,
                  shopOwnerships?.[store.id],
                  liveNow
                );
                return (
                  <button
                    key={store.id}
                    type="button"
                    onClick={() => {
                      setSelectedGoogleShopId(null);
                      setSelectedMarkerId(store.id);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer"
                    style={{
                      backgroundColor:
                        selectedMarkerId === store.id
                          ? store.accentHex
                          : store.washHex,
                      borderColor: store.borderHex,
                      color:
                        selectedMarkerId === store.id
                          ? '#FFFFFF'
                          : store.accentHex,
                    }}
                  >
                    <span>{store.monogram}</span>
                    <span>{lang === 'kn' ? store.nameKn : store.nameEn}</span>
                    <span
                      data-testid={`map-live-status-${store.id}`}
                      className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                        selectedMarkerId === store.id
                          ? 'bg-white/20 text-white'
                          : liveStatus.isOpen
                            ? 'bg-[#236B48]/15 text-[#1D5A3C]'
                            : 'bg-[#B84A27]/15 text-[#A23B1D]'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          selectedMarkerId === store.id
                            ? 'bg-white'
                            : liveStatus.isOpen
                              ? 'bg-[#236B48]'
                              : 'bg-[#B84A27]'
                        }`}
                      />
                      {liveStatus.isOpen ? 'OPEN' : 'CLOSED'}
                    </span>
                    <span className="opacity-75 tabular-nums">
                      ({distVal} km)
                    </span>
                    {eligible !== null && (
                      <span
                        className={`rounded-full px-1.5 py-0.5 text-[9px] font-bold ${
                          selectedMarkerId === store.id
                            ? 'bg-white/20 text-white'
                            : eligible
                              ? 'bg-[#236B48]/15 text-[#1E5C3E]'
                              : 'bg-[#B84A27]/15 text-[#9E3C1D]'
                        }`}
                      >
                        {eligible
                          ? lang === 'kn'
                            ? 'ವಿತರಣೆ'
                            : 'Delivery'
                          : lang === 'kn'
                            ? 'ಪಿಕಪ್'
                            : 'Pickup'}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="text-[11px] text-[#5F645E]">
              {allNearestRegisteredStore
                ? lang === 'kn'
                  ? `${discoveryRadiusKm} km ವ್ಯಾಪ್ತಿಯಲ್ಲಿ KiranaSetu ನೋಂದಾಯಿತ ಅಂಗಡಿಗಳಿಲ್ಲ (ಹತ್ತಿರ: ${allNearestRegisteredStore.store.nameKn} — ${allNearestRegisteredStore.distKm} km).`
                  : `No KiranaSetu registered shops within ${discoveryRadiusKm} km of ${activeCenterLabel} (nearest is ${allNearestRegisteredStore.store.nameEn} at ${allNearestRegisteredStore.distKm} km — use 5 km or search by shop name above).`
                : `No KiranaSetu registered shops within ${discoveryRadiusKm} km.`}
            </p>
          )}

          {/* Separate Nearby Google Places Shops Quick-Jump Strip */}
          {showGoogleShops && visibleGoogleShops.length > 0 && (
            <div className="border-t border-[#EFEAE0] pt-2">
              <p className="mb-1.5 flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">
                <Store
                  className={`h-3 w-3 ${shopFilter === 'supermarket' ? 'text-[#4338CA]' : 'text-[#0F766E]'}`}
                />
                <span>
                  {shopFilter === 'supermarket'
                    ? lang === 'kn'
                      ? `Google Places ಸೂಪರ್‌ಮಾರ್ಕೆಟ್‌ಗಳು — ನೋಂದಾಯಿತವಲ್ಲ (${visibleGoogleShops.length})`
                      : `Nearby Supermarkets via Google Places — Not Registered (${visibleGoogleShops.length})`
                    : shopFilter === 'kirana'
                      ? lang === 'kn'
                        ? `Google Places ದಿನಸಿ/ಕಿರಾಣಾ ಅಂಗಡಿಗಳು — ನೋಂದಾಯಿತವಲ್ಲ (${visibleGoogleShops.length})`
                        : `Nearby Grocery & Convenience Shops via Google Places — Not Registered (${visibleGoogleShops.length})`
                      : lang === 'kn'
                        ? `Google Places ಹತ್ತಿರದ ಅಂಗಡಿಗಳು — ನೋಂದಾಯಿತವಲ್ಲ (${visibleGoogleShops.length})`
                        : `Nearby Shops via Google Places near ${activeCenterLabel} — Not Registered (${visibleGoogleShops.length})`}
                </span>
              </p>
              <div className="flex gap-1.5 overflow-x-auto pb-1 soft-scroll">
                {visibleGoogleShops.slice(0, 16).map((shop) => {
                  const isSel = selectedGoogleShopId === shop.id;
                  const isSupermarket = shop.category === 'supermarket';
                  return (
                    <button
                      key={shop.id}
                      type="button"
                      onClick={() => {
                        setSelectedMarkerId(null);
                        setSelectedGoogleShopId(shop.id);
                      }}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                        isSel
                          ? isSupermarket
                            ? 'border-[#4338CA] bg-[#4338CA] text-white'
                            : 'border-[#0F766E] bg-[#0F766E] text-white'
                          : isSupermarket
                            ? 'border-[#C7D2FE] bg-white text-[#3730A3] hover:border-[#4338CA]/50 hover:bg-[#EEF2FF]'
                            : 'border-[#CBD5E1] bg-white text-[#334155] hover:border-[#0F766E]/50 hover:bg-[#F2FAF8]'
                      }`}
                    >
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isSel
                            ? 'bg-white'
                            : isSupermarket
                              ? 'bg-[#4338CA]'
                              : 'bg-[#0F766E]'
                        }`}
                      />
                      <span>{shop.name}</span>
                      <span className="opacity-70 tabular-nums text-[10px]">
                        ({shop.distanceKm} km)
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
