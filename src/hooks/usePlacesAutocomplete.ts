import { useCallback, useEffect, useRef, useState } from 'react';
import { useMapsLibrary } from '@vis.gl/react-google-maps';
import {
  isGmpAuthFailed,
  isGmpQuotaExceeded,
  isNonGroceryBusiness,
  notifyGmpQuotaIfNeeded,
} from '../services/googlePlacesService';
import { AddressFormFields } from '../types';
import {
  PlaceSearchCandidate,
  searchNominatimPlaces,
} from '../services/locationService';

export interface AutocompleteOption {
  id: string;
  primaryText: string;
  secondaryText: string;
  fullText: string;
  source: 'google' | 'nominatim';
  /** Present for Google Places API (New) suggestions */
  placePrediction?: google.maps.places.PlacePrediction;
  /** Present for Nominatim / Text Search candidates */
  nominatimCandidate?: PlaceSearchCandidate;
  /** Google Place types attached to the prediction when available */
  types?: string[];
}

export interface ResolvedAutocompletePlace {
  name?: string;
  formattedAddress: string;
  lat: number;
  lng: number;
  fields: AddressFormFields;
  placeId?: string;
  primaryType?: string | null;
  types?: string[];
}

function extractFieldsFromGoogleComponents(
  components: google.maps.places.AddressComponent[] | undefined,
  fallbackDisplayName: string
): AddressFormFields {
  const getComp = (...types: string[]): string => {
    if (!Array.isArray(components)) return '';
    for (const t of types) {
      const match = components.find((c) => c.types?.includes(t));
      if (match?.longText?.trim()) return match.longText.trim();
    }
    return '';
  };

  const houseNumber = getComp('street_number', 'subpremise', 'premise');
  const streetName = getComp('route', 'neighborhood');
  const area = getComp(
    'sublocality_level_1',
    'sublocality',
    'sublocality_level_2',
    'neighborhood',
    'administrative_area_level_3'
  );
  const city = getComp(
    'locality',
    'administrative_area_level_2',
    'administrative_area_level_1'
  );
  const pincode = getComp('postal_code');
  const landmark =
    fallbackDisplayName &&
    fallbackDisplayName !== streetName &&
    fallbackDisplayName !== area &&
    fallbackDisplayName !== city
      ? fallbackDisplayName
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
 * Official Google Maps Places API (New) Autocomplete hook using
 * AutocompleteSuggestion.fetchAutocompleteSuggestions + AutocompleteSessionToken + place.fetchFields,
 * with automatic debounce (320ms) and Nominatim fallback if Google Places quota is reached.
 */
export function usePlacesAutocomplete(options?: {
  biasCenter?: { lat: number; lng: number } | null;
  enabled?: boolean;
  mode?: 'shop' | 'customer';
}) {
  const placesLib = useMapsLibrary('places');
  const [inputValue, setInputValue] = useState('');
  const [suggestions, setSuggestions] = useState<AutocompleteOption[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sessionTokenRef =
    useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const mode = options?.mode ?? 'customer';
  const biasLatKey = options?.biasCenter
    ? options.biasCenter.lat.toFixed(3)
    : '';
  const biasLngKey = options?.biasCenter
    ? options.biasCenter.lng.toFixed(3)
    : '';
  const enabled = options?.enabled ?? true;

  const resetSession = useCallback(() => {
    sessionTokenRef.current = null;
    setSuggestions([]);
    setError(null);
  }, []);

  useEffect(() => {
    if (!enabled) {
      setSuggestions([]);
      setIsLoading(false);
      return;
    }

    const trimmed = inputValue.trim();
    if (trimmed.length < 3) {
      setSuggestions([]);
      setIsLoading(false);
      setError(null);
      return;
    }

    const seq = ++requestSeqRef.current;
    const timer = window.setTimeout(async () => {
      setIsLoading(true);
      setError(null);

      // Primary: Google Maps Places API (New) AutocompleteSuggestion
      if (
        placesLib &&
        !isGmpQuotaExceeded() &&
        !isGmpAuthFailed() &&
        typeof placesLib.AutocompleteSuggestion?.fetchAutocompleteSuggestions ===
          'function'
      ) {
        try {
          if (!sessionTokenRef.current) {
            sessionTokenRef.current = new placesLib.AutocompleteSessionToken();
          }

          const req: google.maps.places.AutocompleteRequest = {
            input: trimmed,
            sessionToken: sessionTokenRef.current,
            includedRegionCodes: ['in'],
          };

          // For customer address autocomplete, bias near current GPS/pin;
          // For shop owners searching remotely from home, avoid tight home-radius bias.
          if (mode !== 'shop' && biasLatKey && biasLngKey) {
            req.locationBias = {
              center: {
                lat: Number(biasLatKey),
                lng: Number(biasLngKey),
              },
              radius: 25000,
            } as unknown as google.maps.places.LocationBias;
          }

          const res =
            await placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions(
              req
            );

          if (seq !== requestSeqRef.current) return;

          const mapped: AutocompleteOption[] = (res.suggestions ?? [])
            .map((s, idx) => {
              const pred = s.placePrediction;
              if (!pred) return null;
              const mainText = pred.mainText?.text?.trim() ?? '';
              const secondaryText = pred.secondaryText?.text?.trim() ?? '';
              const fullText =
                pred.text?.text?.trim() ||
                [mainText, secondaryText].filter(Boolean).join(', ');
              if (!fullText) return null;
              const predTypes = Array.isArray(pred.types)
                ? pred.types.map((t) => String(t))
                : [];
              if (
                mode === 'shop' &&
                isNonGroceryBusiness({ name: mainText, types: predTypes })
              ) {
                return null;
              }
              return {
                id: pred.placeId || `gp_${idx}_${mainText}`,
                primaryText: mainText || fullText,
                secondaryText,
                fullText,
                source: 'google' as const,
                placePrediction: pred,
                types: predTypes,
              };
            })
            .filter((x): x is NonNullable<typeof x> => x !== null)
            .slice(0, 8);

          setSuggestions(mapped);
          setIsLoading(false);
          return;
        } catch (err) {
          notifyGmpQuotaIfNeeded(err);
          // Fall through cleanly to Nominatim fallback below
        }
      }

      // Fallback: OpenStreetMap Nominatim proxy via /api/geocode/search
      if (abortRef.current) abortRef.current.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      try {
        const nomResults = await searchNominatimPlaces(
          trimmed,
          controller.signal
        );
        if (seq !== requestSeqRef.current) return;
        setSuggestions(
          nomResults.slice(0, 6).map((c, idx) => ({
            id: `nom_${idx}_${c.lat.toFixed(5)}_${c.lng.toFixed(5)}`,
            primaryText: c.shortTitle,
            secondaryText: c.subtitle,
            fullText: c.displayName,
            source: 'nominatim' as const,
            nominatimCandidate: c,
          }))
        );
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        if (seq === requestSeqRef.current) {
          setSuggestions([]);
          setError('Could not fetch address suggestions. You can place the pin manually on the map.');
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setIsLoading(false);
        }
      }
    }, 320);

    return () => {
      window.clearTimeout(timer);
    };
  }, [inputValue, placesLib, biasLatKey, biasLngKey, enabled, mode]);

  useEffect(() => {
    return () => {
      if (abortRef.current) abortRef.current.abort();
    };
  }, []);

  const selectSuggestion = useCallback(
    async (
      option: AutocompleteOption
    ): Promise<ResolvedAutocompletePlace | null> => {
      setResolvingId(option.id);
      setError(null);
      try {
        if (option.source === 'google' && option.placePrediction) {
          const place = option.placePrediction.toPlace();
          await place.fetchFields({
            fields: [
              'id',
              'displayName',
              'formattedAddress',
              'location',
              'addressComponents',
              'primaryType',
              'types',
            ],
          });

          // End Places Autocomplete session after place selection (Google billing best practice)
          sessionTokenRef.current = null;

          const loc = place.location;
          if (!loc) {
            setError('Selected place has no map coordinates. Please choose another result or pin manually.');
            return null;
          }
          const lat = typeof loc.lat === 'function' ? loc.lat() : Number(loc.lat);
          const lng = typeof loc.lng === 'function' ? loc.lng() : Number(loc.lng);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
            return null;
          }

          const displayName =
            typeof place.displayName === 'string' ? place.displayName : '';
          const formattedAddress =
            (typeof place.formattedAddress === 'string' &&
              place.formattedAddress.trim()) ||
            option.fullText;

          const fields = extractFieldsFromGoogleComponents(
            place.addressComponents,
            displayName
          );

          setSuggestions([]);
          return {
            name: displayName || undefined,
            formattedAddress,
            lat,
            lng,
            fields,
            placeId: typeof place.id === 'string' ? place.id : undefined,
            primaryType:
              typeof place.primaryType === 'string' ? place.primaryType : null,
            types: Array.isArray(place.types)
              ? place.types.map((t) => String(t))
              : undefined,
          };
        }

        if (option.nominatimCandidate) {
          const c = option.nominatimCandidate;
          setSuggestions([]);
          return {
            name: c.shortTitle || undefined,
            formattedAddress: c.displayName,
            lat: c.lat,
            lng: c.lng,
            fields: c.fields,
            placeId: c.placeId,
            primaryType: c.primaryType ?? null,
            types: c.types,
          };
        }

        return null;
      } catch (err) {
        notifyGmpQuotaIfNeeded(err);
        setError('Could not load details for that location. Try clicking directly on the map.');
        return null;
      } finally {
        setResolvingId(null);
      }
    },
    []
  );

  return {
    inputValue,
    setInputValue,
    suggestions,
    isLoading,
    resolvingId,
    error,
    selectSuggestion,
    resetSession,
  };
}
