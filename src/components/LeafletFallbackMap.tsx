import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  Language,
  NearbyGoogleShop,
  RegisteredShopDirectoryEntry,
  UserLocation,
} from '../types';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export interface LeafletFallbackMapProps {
  mode: 'shop' | 'customer';
  lang: Language;
  pin: UserLocation;
  cameraTrigger: number;
  existingShops: RegisteredShopDirectoryEntry[];
  discoveredShops?: NearbyGoogleShop[];
  selectedExistingShopId?: string | null;
  selectedDiscoveredShopId?: string | null;
  heightClassName?: string;
  onPinMoved?: (lat: number, lng: number) => void;
  onSelectExistingShop?: (shopId: string) => void;
  onSelectDiscoveredShop?: (shop: NearbyGoogleShop) => void;
  draggablePin?: boolean;
}

export const LeafletFallbackMap: React.FC<LeafletFallbackMapProps> = ({
  mode,
  lang,
  pin,
  cameraTrigger,
  existingShops,
  discoveredShops = [],
  selectedExistingShopId = null,
  selectedDiscoveredShopId = null,
  heightClassName = 'h-[245px]',
  onPinMoved,
  onSelectExistingShop,
  onSelectDiscoveredShop,
  draggablePin = true,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const pinMarkerRef = useRef<L.Marker | null>(null);
  const existingLayerRef = useRef<L.LayerGroup | null>(null);
  const discoveredLayerRef = useRef<L.LayerGroup | null>(null);
  const lastTriggerRef = useRef<number>(0);

  const onPinMovedRef = useRef(onPinMoved);
  onPinMovedRef.current = onPinMoved;
  const onSelectExistingRef = useRef(onSelectExistingShop);
  onSelectExistingRef.current = onSelectExistingShop;
  const onSelectDiscoveredRef = useRef(onSelectDiscoveredShop);
  onSelectDiscoveredRef.current = onSelectDiscoveredShop;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: [pin.lat, pin.lng],
      zoom: 15,
      zoomControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const existingLayer = L.layerGroup().addTo(map);
    const discoveredLayer = L.layerGroup().addTo(map);

    const pinColor = mode === 'shop' ? '#B84A27' : '#1D4ED8';
    const pinLabel =
      mode === 'shop'
        ? lang === 'kn'
          ? 'ಹೊಸ ಅಂಗಡಿ ಪಿನ್'
          : 'NEW SHOP PIN'
        : lang === 'kn'
          ? 'ನಿಮ್ಮ ವಿಳಾಸ ಪಿನ್'
          : 'YOUR DELIVERY PIN';

    const pinIcon = L.divIcon({
      className: '',
      iconSize: [130, 34],
      iconAnchor: [65, 32],
      html: `<div style="display:flex;flex-direction:column;align-items:center;pointer-events:auto;">
        <div style="background:${pinColor};color:#fff;border:2px solid #fff;border-radius:9999px;padding:3px 10px;font-size:10px;font-weight:700;white-space:nowrap;box-shadow:0 4px 12px rgba(0,0,0,0.3);">${escapeHtml(pinLabel)}</div>
        <div style="width:9px;height:9px;margin-top:-5px;transform:rotate(45deg);background:${pinColor};border-right:2px solid #fff;border-bottom:2px solid #fff;"></div>
      </div>`,
    });

    const primaryMarker = L.marker([pin.lat, pin.lng], {
      icon: pinIcon,
      draggable: draggablePin,
      zIndexOffset: 900,
    }).addTo(map);

    if (draggablePin) {
      primaryMarker.on('dragend', () => {
        const pos = primaryMarker.getLatLng();
        onPinMovedRef.current?.(
          Number(pos.lat.toFixed(6)),
          Number(pos.lng.toFixed(6))
        );
      });
    }

    map.on('click', (ev: L.LeafletMouseEvent) => {
      if (!draggablePin) return;
      onPinMovedRef.current?.(
        Number(ev.latlng.lat.toFixed(6)),
        Number(ev.latlng.lng.toFixed(6))
      );
    });

    mapRef.current = map;
    pinMarkerRef.current = primaryMarker;
    existingLayerRef.current = existingLayer;
    discoveredLayerRef.current = discoveredLayer;

    return () => {
      map.remove();
      mapRef.current = null;
      pinMarkerRef.current = null;
      existingLayerRef.current = null;
      discoveredLayerRef.current = null;
    };
  }, [mode, lang, draggablePin]);

  useEffect(() => {
    const marker = pinMarkerRef.current;
    const map = mapRef.current;
    if (!marker || !map) return;
    marker.setLatLng([pin.lat, pin.lng]);
    if (cameraTrigger > 0 && cameraTrigger !== lastTriggerRef.current) {
      lastTriggerRef.current = cameraTrigger;
      map.setView([pin.lat, pin.lng], Math.max(map.getZoom(), 16), {
        animate: true,
      });
    }
  }, [pin.lat, pin.lng, cameraTrigger]);

  useEffect(() => {
    const layer = existingLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const shop of existingShops) {
      const isSelected = selectedExistingShopId === shop.shopId;
      const icon = L.divIcon({
        className: '',
        iconSize: [120, 28],
        iconAnchor: [60, 26],
        html: `<div style="display:flex;flex-direction:column;align-items:center;">
          <div style="background:${isSelected ? '#14532D' : '#236B48'};color:#fff;border:2px solid #fff;border-radius:9999px;padding:2px 8px;font-size:10px;font-weight:700;white-space:nowrap;max-width:125px;overflow:hidden;text-overflow:ellipsis;box-shadow:0 3px 8px rgba(0,0,0,0.28);">${escapeHtml(shop.nameEn)}</div>
          <div style="width:7px;height:7px;margin-top:-4px;transform:rotate(45deg);background:${isSelected ? '#14532D' : '#236B48'};border-right:1.5px solid #fff;border-bottom:1.5px solid #fff;"></div>
        </div>`,
      });
      const marker = L.marker([shop.lat, shop.lng], {
        icon,
        zIndexOffset: isSelected ? 500 : 250,
      });
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        onSelectExistingRef.current?.(shop.shopId);
      });
      marker.bindTooltip(`${shop.nameEn} (Registered KiranaSetu Shop)`);
      marker.addTo(layer);
    }
  }, [existingShops, selectedExistingShopId]);

  useEffect(() => {
    const layer = discoveredLayerRef.current;
    if (!layer) return;
    layer.clearLayers();

    for (const shop of discoveredShops) {
      const isSelected = selectedDiscoveredShopId === shop.id;
      const isSupermarket = shop.category === 'supermarket';
      const accent = isSupermarket ? '#4338CA' : '#0F766E';
      const bg = isSelected ? accent : isSupermarket ? '#EEF2FF' : '#F0FDFA';
      const fg = isSelected ? '#FFFFFF' : isSupermarket ? '#3730A3' : '#115E59';
      const shortName =
        shop.name.length > 18 ? `${shop.name.slice(0, 17).trimEnd()}…` : shop.name;

      const icon = L.divIcon({
        className: '',
        iconSize: [120, 24],
        iconAnchor: [60, 12],
        html: `<div style="display:flex;align-items:center;justify-content:center;">
          <div style="background:${bg};color:${fg};border:1.5px solid ${accent};border-radius:9999px;padding:2px 8px;font-size:10px;font-weight:600;white-space:nowrap;box-shadow:0 2px 8px rgba(15,23,42,0.25);">${escapeHtml(shortName)}</div>
        </div>`,
      });
      const marker = L.marker([shop.lat, shop.lng], {
        icon,
        zIndexOffset: isSelected ? 650 : 120,
      });
      marker.on('click', (e) => {
        L.DomEvent.stopPropagation(e);
        onSelectDiscoveredRef.current?.(shop);
      });
      marker.bindTooltip(
        `${shop.name}${shop.primaryTypeDisplayName ? ` (${shop.primaryTypeDisplayName})` : ''}`
      );
      marker.addTo(layer);
    }
  }, [discoveredShops, selectedDiscoveredShopId]);

  return (
    <div
      ref={containerRef}
      className={`w-full ${heightClassName} z-0`}
      aria-label="Interactive neighborhood map"
    />
  );
};
