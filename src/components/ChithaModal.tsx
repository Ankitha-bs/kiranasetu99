import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Plus,
  RefreshCw,
  Sparkles,
  Store,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { isCustomerVisibleProduct, Product, StockMatrix } from '../data/products';
import { ProductImage } from './ProductImage';
import { STORES, StoreId, StoreInfo } from '../data/stores';
import { buildShopCatalog } from '../services/kiranaDb';
import {
  buildReviewedItemsFromLines,
  ChithaInputEntry,
  evaluateReviewedItems,
  matchSingleQueryToProduct,
  parseLineQuantity,
  ReviewedListItem,
  SAMPLE_CHITHAS,
  splitSpokenOrTypedList,
  StockQtyResolver,
  UnitConfigResolver,
} from '../utils/chithaMatcher';
import {
  evaluateGroceryListAvailability,
  GroceryListAvailabilityReport,
} from '../utils/groceryListAvailability';
import { preprocessImageForOcr } from '../utils/imagePreprocess';
import {
  computeLinePrice,
  formatBaseQty,
  formatPricePerUnit,
  parseRequestedQuantityToBaseQty,
} from '../utils/unitMath';
import { useVoiceRecognition } from '../hooks/useVoiceRecognition';
import {
  Language,
  ShopInventoryRecord,
  ShopOwnershipDoc,
  SpeechLang,
} from '../types';

interface ChithaModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  activeStore: StoreInfo;
  catalog: Product[];
  stockMatrix: StockMatrix;
  getStockQty: StockQtyResolver;
  getUnitConfig: UnitConfigResolver;
  storeDistances: Record<StoreId, number>;
  registeredStores?: StoreInfo[];
  allShopsInventory?: Record<StoreId, Record<string, ShopInventoryRecord>>;
  shopOwnerships?: Partial<Record<StoreId, ShopOwnershipDoc>>;
  initialTranscript?: string;
  onClearInitialTranscript?: () => void;
  onAddItemsToStore: (
    storeId: StoreId,
    items: { productId: string; quantity: number }[],
    switchStoreAndReplace?: boolean
  ) => void;
  onProceedWithAvailableItems?: (payload: {
    storeId: StoreId;
    availableItems: { productId: string; quantity: number }[];
    report: GroceryListAvailabilityReport;
  }) => void;
  onCancelGroceryOrder?: () => void;
}

const SPEECH_LANGS: { code: SpeechLang; label: string }[] = [
  { code: 'en-IN', label: 'EN' },
  { code: 'kn-IN', label: 'ಕನ್ನಡ' },
  { code: 'hi-IN', label: 'हिन्दी' },
];

export const ChithaModal: React.FC<ChithaModalProps> = ({
  isOpen,
  onClose,
  lang,
  activeStore,
  catalog,
  stockMatrix,
  getStockQty,
  getUnitConfig,
  storeDistances,
  registeredStores = STORES,
  allShopsInventory,
  shopOwnerships = {},
  initialTranscript,
  onClearInitialTranscript,
  onAddItemsToStore,
  onProceedWithAvailableItems,
  onCancelGroceryOrder,
}) => {
  const [chithaText, setChithaText] = useState<string>('');
  const [reviewedItems, setReviewedItems] = useState<ReviewedListItem[]>([]);
  const [reviewMode, setReviewMode] = useState<'entry' | 'review-list'>('entry');
  const [editingUnmatchedUid, setEditingUnmatchedUid] = useState<string | null>(null);
  const [speechLang, setSpeechLang] = useState<SpeechLang>(
    lang === 'kn' ? 'kn-IN' : 'en-IN'
  );

  // Image upload & camera capture state
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string>('image/jpeg');
  const [imageLabel, setImageLabel] = useState<string | null>(null);
  const [isScanningImage, setIsScanningImage] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);

  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const ocrAbortRef = useRef<AbortController | null>(null);

  // Union catalog across ALL registered shops so items available only at nearby shops are still recognized
  const crossShopCatalog = useMemo<Product[]>(() => {
    const map = new Map<string, Product>();
    for (const p of catalog) {
      map.set(p.id, p);
    }
    if (allShopsInventory) {
      for (const store of registeredStores) {
        const shopProds = buildShopCatalog(
          store.id,
          allShopsInventory[store.id] ?? {}
        ).filter(isCustomerVisibleProduct);
        for (const p of shopProds) {
          if (!map.has(p.id)) {
            map.set(p.id, p);
          }
        }
      }
    }
    return Array.from(map.values());
  }, [catalog, allShopsInventory, registeredStores]);

  // Sync default speech lang when UI language toggles
  useEffect(() => {
    setSpeechLang((prev) =>
      prev === 'hi-IN' ? 'hi-IN' : lang === 'kn' ? 'kn-IN' : 'en-IN'
    );
  }, [lang]);

  // Reset review mode when modal opens
  useEffect(() => {
    if (isOpen) {
      setReviewMode('entry');
      setEditingUnmatchedUid(null);
    }
  }, [isOpen]);

  // Helper to merge parsed lines into reviewed items (canonical base units)
  const appendLinesToReview = (entries: ChithaInputEntry[]) => {
    if (entries.length === 0) return;
    const newlyParsed = buildReviewedItemsFromLines(
      entries,
      crossShopCatalog,
      getUnitConfig
    );
    setReviewedItems((prev) => {
      const next = [...prev];
      for (const item of newlyParsed) {
        if (item.product) {
          const existingIdx = next.findIndex(
            (x) => x.product?.id === item.product?.id
          );
          if (existingIdx >= 0) {
            next[existingIdx] = {
              ...next[existingIdx],
              quantity: next[existingIdx].quantity + item.quantity,
            };
            continue;
          }
        }
        next.push(item);
      }
      return next;
    });
  };

  // Load spoken transcript if opened via navbar mic
  useEffect(() => {
    if (isOpen && initialTranscript && initialTranscript.trim()) {
      const lines = splitSpokenOrTypedList(initialTranscript);
      setChithaText((prev) =>
        prev ? `${prev}\n${lines.join('\n')}` : lines.join('\n')
      );
      appendLinesToReview(lines.map((rawLine) => ({ rawLine })));
      onClearInitialTranscript?.();
    }
  }, [isOpen, initialTranscript, onClearInitialTranscript]);

  // Voice recognition hook (requests mic permission ONLY when clicked)
  const voice = useVoiceRecognition({
    speechLang,
    onFinalTranscript: (transcript) => {
      const lines = splitSpokenOrTypedList(transcript);
      if (lines.length === 0) return;
      setChithaText((prev) =>
        prev.trim() ? `${prev.trim()}\n${lines.join('\n')}` : lines.join('\n')
      );
      appendLinesToReview(lines.map((rawLine) => ({ rawLine })));
    },
  });

  // Clean up camera stream whenever modal closes or camera stops
  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsCameraOpen(false);
  };

  useEffect(() => {
    if (!isOpen) {
      stopCameraStream();
      voice.stopListening();
      ocrAbortRef.current?.abort();
      ocrAbortRef.current = null;
    }
    return () => {
      ocrAbortRef.current?.abort();
      ocrAbortRef.current = null;
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, [isOpen]);

  // Attach MediaStream to <video> element once camera view opens
  useEffect(() => {
    if (isCameraOpen && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [isCameraOpen]);

  const analysis = useMemo(
    () =>
      evaluateReviewedItems(
        reviewedItems,
        activeStore.id,
        stockMatrix,
        storeDistances,
        getStockQty,
        registeredStores
      ),
    [
      reviewedItems,
      activeStore.id,
      stockMatrix,
      storeDistances,
      getStockQty,
      registeredStores,
    ]
  );

  // Comprehensive per-item availability report across selected shop + nearby shops
  const availabilityReport = useMemo<GroceryListAvailabilityReport>(
    () =>
      evaluateGroceryListAvailability({
        reviewedItems,
        selectedStore: activeStore,
        registeredStores,
        allShopsInventory: allShopsInventory ?? ({} as Record<StoreId, Record<string, ShopInventoryRecord>>),
        shopOwnerships,
        storeDistances,
        lang,
      }),
    [
      reviewedItems,
      activeStore,
      registeredStores,
      allShopsInventory,
      shopOwnerships,
      storeDistances,
      lang,
    ]
  );

  if (!isOpen) return null;

  // Run OCR against server-side /api/ocr-chitha (fast minimal-thinking Gemini Vision + weight extraction)
  const runImageOcr = async (
    dataUrl: string,
    mimeType: string,
    label: string
  ) => {
    ocrAbortRef.current?.abort();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 28000);

    setImagePreviewUrl(dataUrl);
    setImageMimeType(mimeType);
    setImageLabel(label);
    setOcrError(null);
    setIsScanningImage(true);

    try {
      const res = await fetch('/api/ocr-chitha', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          imageBase64: dataUrl,
          mimeType,
        }),
      });
      const rawText = (await res.text()).trim();
      let payload: {
        items?: Array<{
          rawText: string;
          itemName: string;
          quantityValue?: number;
          quantityUnit?: string;
          quantity?: number;
        }>;
        error?: string;
      } | null = null;

      if (rawText.startsWith('{')) {
        try {
          payload = JSON.parse(rawText);
        } catch {
          payload = null;
        }
      }

      if (!res.ok || !payload) {
        setOcrError(
          payload?.error ||
            'Could not read grocery list image right now. Please try again.'
        );
        return;
      }

      const extracted = payload.items ?? [];
      if (extracted.length === 0) {
        setOcrError(
          lang === 'kn'
            ? 'ಚಿತ್ರದಲ್ಲಿ ಯಾವುದೇ ದಿನಸಿ ಪಟ್ಟಿ ಕಂಡುಬಂದಿಲ್ಲ. ದಯವಿಟ್ಟು ಸ್ಪಷ್ಟವಾದ ಫೋಟೋ ತೆಗೆಯಿರಿ.'
            : 'No readable grocery items were found in this image. Please try a clearer photo.'
        );
        return;
      }

      const textLines = extracted.map((i) => {
        const val = i.quantityValue ?? i.quantity ?? 1;
        const unit = (i.quantityUnit || '').trim();
        if (unit) return `${i.itemName} – ${val} ${unit}`;
        return val > 1 ? `${i.itemName} – ${val}` : i.itemName;
      });
      setChithaText((prev) =>
        prev.trim()
          ? `${prev.trim()}\n${textLines.join('\n')}`
          : textLines.join('\n')
      );
      appendLinesToReview(
        extracted.map((i) => ({
          rawLine: i.itemName || i.rawText,
          quantityValue: i.quantityValue ?? i.quantity ?? 1,
          quantityUnit: i.quantityUnit ?? '',
        }))
      );
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        setOcrError(
          lang === 'kn'
            ? 'ಚಿತ್ರ ಓದಲು ಹೆಚ್ಚು ಸಮಯ ತೆಗೆದುಕೊಂಡಿದೆ. ದಯವಿಟ್ಟು Retry Photo ಒತ್ತಿ ಅಥವಾ ಹತ್ತಿರದ ಫೋಟೋ ಬಳಸಿ.'
            : 'Reading this photo timed out. Tap Retry Photo or try a clearer cropped photo.'
        );
      } else {
        setOcrError(
          lang === 'kn'
            ? 'ಸರ್ವರ್ ಸಂಪರ್ಕದಲ್ಲಿ ದೋಷವಾಗಿದೆ. ದಯವಿಟ್ಟು ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ.'
            : 'Network error while reading the image. Please check your connection and retry.'
        );
      }
    } finally {
      window.clearTimeout(timeoutId);
      if (ocrAbortRef.current === controller) {
        ocrAbortRef.current = null;
      }
      setIsScanningImage(false);
    }
  };

  const handleImageFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('image/') && !/\.(heic|heif|jpg|jpeg|png|webp)$/i.test(file.name)) {
      setOcrError('Please select a valid image file (JPG, PNG, WebP, or HEIC).');
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      setOcrError('Image file is too large (max 20 MB).');
      return;
    }

    setOcrError(null);
    setImageLabel(file.name);
    setIsScanningImage(true);
    const tempObjectUrl = URL.createObjectURL(file);
    setImagePreviewUrl(tempObjectUrl);
    try {
      const processed = await preprocessImageForOcr(file, 1024, 0.76);
      URL.revokeObjectURL(tempObjectUrl);
      await runImageOcr(processed.dataUrl, processed.mimeType, file.name);
    } catch (err) {
      URL.revokeObjectURL(tempObjectUrl);
      setImagePreviewUrl(null);
      setIsScanningImage(false);
      setOcrError(
        err instanceof Error
          ? err.message
          : 'Could not prepare image for reading. Please try another photo.'
      );
    }
  };

  const handleOpenCamera = async () => {
    setCameraError(null);
    setOcrError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Camera capture is not supported in this browser. Please use Upload Image instead.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setIsCameraOpen(true);
    } catch (err: unknown) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError(
          'Camera permission was denied. Please allow camera access in your browser or use Upload Image.'
        );
      } else {
        setCameraError(
          'Could not access camera on this device. Please use Upload Image instead.'
        );
      }
    }
  };

  const handleCapturePhoto = () => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;

    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.76);
    stopCameraStream();
    void runImageOcr(dataUrl, 'image/jpeg', 'Camera Photo');
  };

  const handleParseTypedText = (text: string) => {
    setChithaText(text);
    const lines = splitSpokenOrTypedList(text);
    setReviewedItems(
      buildReviewedItemsFromLines(
        lines.map((rawLine) => ({ rawLine })),
        crossShopCatalog,
        getUnitConfig
      )
    );
  };

  const handleStepMatchedQty = (uid: string, direction: 1 | -1) => {
    setReviewedItems((prev) =>
      prev
        .map((item) => {
          if (item.uid !== uid || !item.product) return item;
          const unitCfg = getUnitConfig(item.product);
          const nextQty = item.quantity + direction * unitCfg.stepBaseQty;
          if (nextQty < unitCfg.minOrderBaseQty) {
            return { ...item, quantity: 0 };
          }
          return { ...item, quantity: nextQty };
        })
        .filter((item) => item.quantity > 0)
    );
  };

  const handleRemoveItem = (uid: string) => {
    setReviewedItems((prev) => prev.filter((item) => item.uid !== uid));
  };

  const handleFixUnmatchedText = (uid: string, correctedText: string) => {
    const parsed = parseLineQuantity(correctedText);
    const matchedProduct = matchSingleQueryToProduct(parsed.cleaned, crossShopCatalog);
    setReviewedItems((prev) => {
      const target = prev.find((i) => i.uid === uid);
      if (matchedProduct && target) {
        const unitCfg = getUnitConfig(matchedProduct);
        const baseQty = parseRequestedQuantityToBaseQty(
          parsed.qtyUnit ? parsed.qtyValue : target.requestedValue ?? parsed.qtyValue,
          parsed.qtyUnit || target.requestedUnit || '',
          unitCfg
        );
        const existingIdx = prev.findIndex(
          (i) => i.product?.id === matchedProduct.id && i.uid !== uid
        );
        if (existingIdx >= 0) {
          return prev
            .map((i, idx) =>
              idx === existingIdx
                ? { ...i, quantity: i.quantity + baseQty }
                : i
            )
            .filter((i) => i.uid !== uid);
        }
        return prev.map((i) =>
          i.uid === uid
            ? {
                ...i,
                rawLine: correctedText,
                quantity: baseQty,
                product: matchedProduct,
              }
            : i
        );
      }
      return prev.map((i) =>
        i.uid === uid ? { ...i, rawLine: correctedText } : i
      );
    });
  };

  const handleAssignUnmatchedToProduct = (uid: string, productId: string) => {
    const prod = crossShopCatalog.find((p) => p.id === productId);
    if (!prod) return;
    const unitCfg = getUnitConfig(prod);
    setReviewedItems((prev) => {
      const target = prev.find((i) => i.uid === uid);
      if (!target) return prev;
      const baseQty = parseRequestedQuantityToBaseQty(
        target.requestedValue ?? 1,
        target.requestedUnit ?? '',
        unitCfg
      );
      const existingIdx = prev.findIndex(
        (i) => i.product?.id === prod.id && i.uid !== uid
      );
      if (existingIdx >= 0) {
        return prev
          .map((i, idx) =>
            idx === existingIdx
              ? { ...i, quantity: i.quantity + baseQty }
              : i
          )
          .filter((i) => i.uid !== uid);
      }
      return prev.map((i) =>
        i.uid === uid
          ? { ...i, product: prod, rawLine: prod.nameEn, quantity: baseQty }
          : i
      );
    });
    setEditingUnmatchedUid(null);
  };

  const availableSelectedItemsPayload = availabilityReport.includedItems
    .filter((i) => i.productId)
    .map((i) => ({
      productId: i.productId!,
      quantity: i.requestedBaseQty,
    }));

  const handleProceedAvailableToCheckout = () => {
    if (availableSelectedItemsPayload.length === 0) return;
    if (onProceedWithAvailableItems) {
      onProceedWithAvailableItems({
        storeId: activeStore.id,
        availableItems: availableSelectedItemsPayload,
        report: availabilityReport,
      });
    } else {
      onAddItemsToStore(activeStore.id, availableSelectedItemsPayload, false);
    }
    onClose();
  };

  const handleCancelOrderAction = () => {
    setChithaText('');
    setReviewedItems([]);
    setImagePreviewUrl(null);
    setImageLabel(null);
    setOcrError(null);
    setReviewMode('entry');
    onCancelGroceryOrder?.();
    onClose();
  };

  const handleSwitchAndAddComplete = (altShop: StoreInfo) => {
    const altItems = availabilityReport.items
      .filter((i) => i.productId)
      .map((i) => {
        const suggestion = i.nearbySuggestions.find(
          (s) => s.store.id === altShop.id
        );
        return {
          productId: suggestion?.matchedProductId ?? i.productId!,
          quantity: i.requestedBaseQty,
        };
      });
    if (altItems.length === 0) return;
    onAddItemsToStore(altShop.id, altItems, true);
    onClose();
  };

  const bestCompleteAltShop =
    availabilityReport.completeAlternativeShop ??
    analysis.completeAlternativeShops[0] ??
    null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F241F]/28 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Upload Chitha grocery list"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-[#E7E1D3] bg-[#FCFBF7] shadow-[0_24px_60px_-20px_rgba(31,36,31,0.28)]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header (preserved exact theme) */}
        <div
          className="flex items-start justify-between gap-4 border-b border-[#ECE7DC] px-6 py-4"
          style={{ backgroundColor: activeStore.washHex }}
        >
          <div className="flex items-start gap-3">
            <span
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white shadow-2xs"
              style={{ color: activeStore.accentHex }}
            >
              <FileText className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-display text-xl font-semibold text-[#1F241F]">
                {lang === 'kn'
                  ? 'ದಿನಸಿ ಚೀಟಿ — ಧ್ವನಿ, ಫೋಟೋ ಅಥವಾ ಪಟ್ಟಿ'
                  : 'Chitha Grocery List — Voice, Photo, or Text'}
              </h2>
              <p className="mt-0.5 text-xs text-[#4D524C]">
                {lang === 'kn'
                  ? `${activeStore.nameKn} ನಲ್ಲಿ ಸ್ಟಾಕ್ ಪರಿಶೀಲಿಸಿ. ತೂಕ/ಪ್ರಮಾಣ (ಗ್ರಾಂ, ಕೆಜಿ, ಲೀ) ಸಹ ಗುರುತಿಸಲಾಗುತ್ತದೆ.`
                  : `Checking live stock at ${activeStore.nameEn} including weights & units (g, kg, ml, L, pcs).`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Chitha modal"
            className="rounded-full bg-white/80 p-2 text-[#4E534D] transition-colors hover:bg-white hover:text-[#1F241F]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body */}
        {reviewMode === 'review-list' ? (
          <div className="flex-1 overflow-y-auto p-6 soft-scroll space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#ECE7DC] pb-3">
              <div>
                <h3 className="font-display text-base font-semibold text-[#1F241F]">
                  {lang === 'kn'
                    ? 'ಸಂಪೂರ್ಣ ದಿನಸಿ ಪಟ್ಟಿ ಲಭ್ಯತೆ ವಿವರ'
                    : 'Review Grocery List — Complete Availability Status'}
                </h3>
                <p className="mt-0.5 text-xs text-[#5F645E] tabular-nums">
                  {availabilityReport.includedItems.length}{' '}
                  {lang === 'kn' ? 'ಸೇರಿಸಲಾಗಿದೆ' : 'Included'} ·{' '}
                  {availabilityReport.nearbyOnlyItems.length}{' '}
                  {lang === 'kn' ? 'ಹತ್ತಿರದ ಅಂಗಡಿಯಲ್ಲಿ' : 'Available Nearby'} ·{' '}
                  {availabilityReport.unavailableEverywhereItems.length}{' '}
                  {lang === 'kn' ? 'ಎಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ' : 'Out of Stock – Not Available Nearby'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setReviewMode('entry')}
                className="rounded-xl border border-[#DFD8C8] bg-white px-3 py-1.5 text-xs font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
              >
                {lang === 'kn' ? '← ಪಟ್ಟಿಗೆ ಹಿಂತಿರುಗಿ' : '← Back to List Editor'}
              </button>
            </div>

            {availabilityReport.items.length === 0 ? (
              <p className="py-8 text-center text-xs text-[#666B64]">
                {lang === 'kn'
                  ? 'ಪಟ್ಟಿಯಲ್ಲಿ ಯಾವುದೇ ವಸ್ತುಗಳಿಲ್ಲ.'
                  : 'No items in your grocery list yet.'}
              </p>
            ) : (
              <div className="space-y-2.5">
                {availabilityReport.items.map((item) => {
                  const topAlt = item.nearbySuggestions[0] ?? null;
                  const isIncluded = item.status === 'available-selected';
                  const isNearbyOnly = item.status === 'available-nearby';
                  return (
                    <div
                      key={item.uid}
                      className={`flex flex-col gap-2 rounded-2xl border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                        isIncluded
                          ? 'border-[#CEE6D7] bg-[#F9FCFA]'
                          : isNearbyOnly
                            ? 'border-[#EED9B7] bg-[#FFFDF7]'
                            : 'border-[#F2D4C8] bg-[#FFF8F6]'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-[#ECE7DC] bg-white p-1">
                          {item.image ? (
                            <ProductImage
                              src={item.image}
                              alt={item.displayNameEn}
                              fallbackIconClassName="h-4 w-4 text-[#9EA29A]"
                            />
                          ) : (
                            <FileText className="h-4 w-4 text-[#9EA29A]" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-[#1F241F]">
                            {lang === 'kn' ? item.displayNameKn : item.displayNameEn}{' '}
                            <span className="font-normal text-[#5F645E]">
                              ({item.requestedLabel})
                            </span>
                          </p>
                          {isIncluded ? (
                            <p className="mt-0.5 text-[11px] font-semibold text-[#1E5C3E]">
                              {lang === 'kn'
                                ? `${activeStore.nameKn} ನಲ್ಲಿ ಲಭ್ಯ — ಆರ್ಡರ್‌ನಲ್ಲಿ ಸೇರಿಸಲಾಗಿದೆ`
                                : `In Stock at ${activeStore.nameEn} · Included in Order`}
                            </p>
                          ) : isNearbyOnly && topAlt ? (
                            <div className="mt-0.5 space-y-0.5 text-[11px]">
                              <p className="font-semibold text-[#8E5B0C]">
                                {lang === 'kn'
                                  ? `${activeStore.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ — ಆರ್ಡರ್‌ನಿಂದ ಹೊರಗಿಡಲಾಗಿದೆ`
                                  : `Unavailable at ${activeStore.nameEn} · Excluded from this order`}
                              </p>
                              <p className="text-[#4E534D]">
                                {lang === 'kn'
                                  ? `ಪರ್ಯಾಯ ಅಂಗಡಿ: ${topAlt.store.nameKn} (${topAlt.distanceKm} km · ${topAlt.isOpen ? 'ತೆರೆದಿದೆ' : 'ಮುಚ್ಚಿದೆ'} · ₹${topAlt.lineTotal})`
                                  : `Suggested nearby shop: ${topAlt.store.nameEn} (${topAlt.distanceKm} km · ${topAlt.isOpen ? 'Open now' : 'Closed now'} · ₹${topAlt.lineTotal})`}
                              </p>
                            </div>
                          ) : (
                            <p className="mt-0.5 text-[11px] font-semibold text-[#A23B1D]">
                              {lang === 'kn'
                                ? item.unavailableReasonKn
                                : item.unavailableReasonEn}{' '}
                              ·{' '}
                              <span className="font-normal">
                                {lang === 'kn'
                                  ? 'ಆರ್ಡರ್‌ನಿಂದ ಸ್ವಯಂಚಾಲಿತವಾಗಿ ಹೊರಗಿಡಲಾಗಿದೆ'
                                  : 'Automatically excluded from order'}
                              </span>
                            </p>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center justify-between gap-3 sm:justify-end shrink-0">
                        <span
                          className={`text-xs font-bold tabular-nums ${
                            isIncluded ? 'text-[#236B48]' : 'text-[#7A7E77]'
                          }`}
                        >
                          {isIncluded ? `₹${item.selectedShopLineTotal}` : 'Excluded'}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Updated Total Summary inside Review View */}
            <div className="rounded-2xl border border-[#CEE6D7] bg-[#F4FAF6] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#1E5C3E]">
                  {lang === 'kn'
                    ? `ಲಭ್ಯವಿರುವ ${availabilityReport.includedItems.length} ವಸ್ತುಗಳ ನವೀಕರಿಸಿದ ಮೊತ್ತ (ಲಭ್ಯವಿಲ್ಲದ ವಸ್ತುಗಳನ್ನು ಹೊರತುಪಡಿಸಿ):`
                    : `Updated Order Subtotal (${availabilityReport.includedItems.length} available items, excluding ${availabilityReport.excludedItems.length} unavailable):`}
                </span>
                <span className="text-base font-bold text-[#1F241F] tabular-nums">
                  ₹{availabilityReport.includedTotalBeforeDelivery}
                </span>
              </div>
              {availabilityReport.includedDiscount > 0 && (
                <p className="mt-1 text-[11px] text-[#236B48] tabular-nums">
                  {lang === 'kn'
                    ? `₹${availabilityReport.includedDiscount} ಬುಟ್ಟಿ ರಿಯಾಯಿತಿ ಅನ್ವಯಿಸಲಾಗಿದೆ`
                    : `Includes ₹${availabilityReport.includedDiscount} shop discount`}
                </p>
              )}
            </div>
          </div>
        ) : (
        <div className="grid flex-1 grid-cols-1 gap-5 overflow-y-auto p-6 soft-scroll md:grid-cols-2">
          {/* Left Column: Voice Typing + Upload Image + Take Photo + Text Area */}
          <div className="flex flex-col gap-3">
            {/* Voice Typing Controls */}
            <div className="rounded-2xl border border-[#ECE7DC] bg-white p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={voice.toggleListening}
                    className="inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold transition-all whitespace-nowrap"
                    style={
                      voice.isListening
                        ? {
                            backgroundColor: '#B84A27',
                            color: '#FFFFFF',
                          }
                        : {
                            backgroundColor: activeStore.washHex,
                            color: activeStore.accentHex,
                            border: `1px solid ${activeStore.borderHex}`,
                          }
                    }
                  >
                    {voice.isListening ? (
                      <>
                        <MicOff className="h-3.5 w-3.5" />
                        <span>
                          {lang === 'kn' ? 'ನಿಲ್ಲಿಸಿ' : 'Stop Listening'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Mic className="h-3.5 w-3.5" />
                        <span>
                          {lang === 'kn' ? 'ಧ್ವನಿ ಟೈಪಿಂಗ್' : 'Voice Typing'}
                        </span>
                      </>
                    )}
                  </button>
                </div>

                {/* Speech Language Switcher: EN / ಕನ್ನಡ / हिन्दी */}
                <div
                  className="inline-flex items-center rounded-full border border-[#E5DFD3] bg-[#F8F5EE] p-0.5 text-[11px] font-semibold"
                  role="group"
                  aria-label="Voice typing language"
                >
                  {SPEECH_LANGS.map((sl) => (
                    <button
                      key={sl.code}
                      type="button"
                      onClick={() => setSpeechLang(sl.code)}
                      className={`rounded-full px-2.5 py-1 transition-all ${
                        speechLang === sl.code
                          ? 'bg-white text-[#1F241F] shadow-2xs'
                          : 'text-[#6B7069]'
                      }`}
                    >
                      {sl.label}
                    </button>
                  ))}
                </div>
              </div>

              {voice.isListening && (
                <p className="mt-2 text-xs text-[#236B48]">
                  {voice.interimText
                    ? `“${voice.interimText}”`
                    : lang === 'kn'
                      ? 'ಈಗ ಮಾತನಾಡಿ... (ಉದಾ: ಸೋನಾ ಮಸೂರಿ ಅಕ್ಕಿ 2 ಕೆಜಿ, ತೊಗರಿ ಬೇಳೆ 500 ಗ್ರಾಂ)'
                      : 'Listening... Speak items & weights (e.g. "Rice 2 kg, Toor Dal 500 g")'}
                </p>
              )}

              {voice.error && (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-[#B84A27]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{voice.error}</span>
                </p>
              )}
            </div>

            {/* Image Upload & Take Photo Controls */}
            <div className="rounded-2xl border border-[#ECE7DC] bg-white p-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={isScanningImage}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#E2DACA] bg-[#FCFBF7] px-3 py-2 text-xs font-semibold text-[#1F241F] transition-colors hover:bg-[#F8F5EE] disabled:opacity-50 whitespace-nowrap"
                >
                  <Upload className="h-3.5 w-3.5 text-[#236B48]" />
                  <span>
                    {lang === 'kn' ? 'ಚಿತ್ರ ಅಪ್‌ಲೋಡ್' : 'Upload Image'}
                  </span>
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handleImageFileUpload}
                  className="hidden"
                />

                <button
                  type="button"
                  disabled={isScanningImage}
                  onClick={() => {
                    if (isCameraOpen) stopCameraStream();
                    else void handleOpenCamera();
                  }}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#E2DACA] bg-[#FCFBF7] px-3 py-2 text-xs font-semibold text-[#1F241F] transition-colors hover:bg-[#F8F5EE] disabled:opacity-50 whitespace-nowrap"
                >
                  <Camera className="h-3.5 w-3.5 text-[#236B48]" />
                  <span>
                    {isCameraOpen
                      ? lang === 'kn'
                        ? 'ಕ್ಯಾಮೆರಾ ಮುಚ್ಚಿ'
                        : 'Close Camera'
                      : lang === 'kn'
                        ? 'ಫೋಟೋ ತೆಗೆಯಿರಿ'
                        : 'Take Photo'}
                  </span>
                </button>
              </div>

              {/* Live Camera Capture View */}
              {isCameraOpen && (
                <div className="mt-3 overflow-hidden rounded-xl border border-[#ECE7DC] bg-[#FAF7F0]">
                  <video
                    ref={videoRef}
                    playsInline
                    muted
                    className="h-44 w-full object-cover"
                  />
                  <div className="flex items-center justify-between gap-2 bg-[#F8F5EE] px-3 py-2">
                    <span className="text-[11px] text-[#5F645E]">
                      {lang === 'kn'
                        ? 'ನಿಮ್ಮ ಚೀಟಿಯನ್ನು ಸ್ಪಷ್ಟವಾಗಿ ಕ್ಯಾಮೆರಾ ಮುಂದೆ ಹಿಡಿಯಿರಿ'
                        : 'Hold handwritten or printed list steady'}
                    </span>
                    <button
                      type="button"
                      onClick={handleCapturePhoto}
                      className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white"
                      style={{ backgroundColor: activeStore.accentHex }}
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span>{lang === 'kn' ? 'ಸೆರೆಹಿಡಿಯಿರಿ' : 'Capture'}</span>
                    </button>
                  </div>
                </div>
              )}

              {cameraError && (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-[#B84A27]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{cameraError}</span>
                </p>
              )}

              {/* Uploaded / Captured List Preview + OCR Status */}
              {imagePreviewUrl && (
                <div className="mt-3 flex items-center gap-3 rounded-xl border border-[#EFEAE0] bg-[#FCFBF7] p-2">
                  <img
                    src={imagePreviewUrl}
                    alt="Uploaded grocery list"
                    className="h-14 w-14 shrink-0 rounded-lg border border-[#ECE7DC] object-cover"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs font-semibold text-[#1F241F]">
                      {imageLabel ?? 'Grocery list image'}
                    </p>
                    {isScanningImage ? (
                      <p className="mt-0.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-[#236B48]">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        <span>
                          {lang === 'kn'
                            ? 'ಪಟ್ಟಿ ಮತ್ತು ತೂಕವನ್ನು ಓದಲಾಗುತ್ತಿದೆ...'
                            : 'Reading grocery items & weights...'}
                        </span>
                      </p>
                    ) : ocrError ? (
                      <button
                        type="button"
                        onClick={() =>
                          void runImageOcr(
                            imagePreviewUrl,
                            imageMimeType,
                            imageLabel ?? 'Grocery list image'
                          )
                        }
                        className="mt-1 inline-flex items-center gap-1 rounded-md bg-[#EAF5EE] px-2 py-0.5 text-[11px] font-semibold text-[#236B48] hover:bg-[#dceee2]"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>{lang === 'kn' ? 'ಮತ್ತೆ ಪ್ರಯತ್ನಿಸಿ' : 'Retry Photo'}</span>
                      </button>
                    ) : (
                      <p className="mt-0.5 text-[11px] text-[#5F645E]">
                        {lang === 'kn'
                          ? 'ಬಲಭಾಗದಲ್ಲಿ ಗುರುತಿಸಿದ ವಸ್ತುಗಳನ್ನು ಪರಿಶೀಲಿಸಿ'
                          : 'Review recognized items & weights on the right'}
                      </p>
                    )}
                  </div>
                  {!isScanningImage && (
                    <button
                      type="button"
                      onClick={() => {
                        setImagePreviewUrl(null);
                        setImageLabel(null);
                        setOcrError(null);
                      }}
                      aria-label="Remove preview image"
                      className="rounded-full p-1 text-[#7A7E77] hover:bg-[#F3EFE6]"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              {ocrError && (
                <p className="mt-2 flex items-start gap-1.5 text-xs text-[#B84A27]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{ocrError}</span>
                </p>
              )}
            </div>

            {/* Typed / Pasted Grocery List Input */}
            <div className="flex flex-1 flex-col">
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="chitha-textarea"
                  className="text-[11px] font-semibold uppercase tracking-wider text-[#666B64]"
                >
                  {lang === 'kn'
                    ? 'ಅಥವಾ ಪಟ್ಟಿ ಟೈಪ್ ಮಾಡಿ (EN / ಕನ್ನಡ / हिन्दी)'
                    : 'Or Type / Paste List (with weights e.g. 500 g, 2 kg)'}
                </label>
                {chithaText && (
                  <button
                    type="button"
                    onClick={() => {
                      setChithaText('');
                      setReviewedItems([]);
                      setImagePreviewUrl(null);
                      setOcrError(null);
                    }}
                    className="text-[11px] font-semibold text-[#7A7E77] hover:text-[#1F241F]"
                  >
                    {lang === 'kn' ? 'ಅಳಿಸಿ' : 'Clear all'}
                  </button>
                )}
              </div>

              <textarea
                id="chitha-textarea"
                value={chithaText}
                onChange={(e) => handleParseTypedText(e.target.value)}
                rows={5}
                placeholder={
                  lang === 'kn'
                    ? 'ಪ್ರತಿ ಸಾಲಿನಲ್ಲಿ ಒಂದು ವಸ್ತು:\nಸೋನಾ ಮಸೂರಿ ಅಕ್ಕಿ - 2 ಕೆಜಿ\nತೊಗರಿ ಬೇಳೆ - 500 ಗ್ರಾಂ\nಬೆಲ್ಲ - 1 ಕೆಜಿ'
                    : 'Type one item per line with weight or quantity:\nSona Masoori Rice - 2 kg\nToor Dal - 500 g\nMustard Seeds - 250 g'
                }
                className="w-full flex-1 resize-none rounded-2xl border border-[#E5DFD3] bg-white p-3 text-sm leading-relaxed text-[#1F241F] placeholder:text-[#989C94] focus:border-[#236B48] focus:outline-none focus:ring-2 focus:ring-[#236B48]/10"
              />

              {/* Quick Sample Chithas */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-semibold text-[#7A7E77]">
                  {lang === 'kn' ? 'ಮಾದರಿ:' : 'Samples:'}
                </span>
                {SAMPLE_CHITHAS.map((sample) => (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() => handleParseTypedText(sample.text)}
                    className="rounded-lg border border-[#E5DFD3] bg-[#F8F5EE] px-2.5 py-1 text-[11px] font-semibold text-[#3C413B] transition-colors hover:bg-[#EFEAE0]"
                  >
                    {lang === 'kn' ? sample.titleKn : sample.titleEn}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Right Column: Auto-Checked Availability & Smart Fulfillment */}
          <div className="flex flex-col rounded-2xl border border-[#ECE7DC] bg-white p-4">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-[#F2EDE3] pb-2.5">
              <h3 className="text-sm font-semibold text-[#1F241F]">
                {lang === 'kn'
                  ? 'ಗುರುತಿಸಿದ ವಸ್ತುಗಳ ಲಭ್ಯತೆ'
                  : 'Availability Check & Items'}
              </h3>
              <p className="text-[11px] font-semibold text-[#5F645E] tabular-nums">
                <span className="text-[#236B48]">
                  {availabilityReport.includedItems.length}{' '}
                  {lang === 'kn' ? 'ಲಭ್ಯ' : 'in stock'}
                </span>
                {availabilityReport.nearbyOnlyItems.length > 0 && (
                  <>
                    {' · '}
                    <span className="text-[#9A6008]">
                      {availabilityReport.nearbyOnlyItems.length}{' '}
                      {lang === 'kn' ? 'ಹತ್ತಿರದಲ್ಲಿ' : 'nearby'}
                    </span>
                  </>
                )}
                {availabilityReport.unavailableEverywhereItems.length > 0 && (
                  <>
                    {' · '}
                    <span className="text-[#B84A27]">
                      {availabilityReport.unavailableEverywhereItems.length}{' '}
                      {lang === 'kn' ? 'ಎಲ್ಲೂ ಇಲ್ಲ' : 'unavailable'}
                    </span>
                  </>
                )}
              </p>
            </div>

            {reviewedItems.length === 0 ? (
              <div className="flex flex-1 flex-col items-center justify-center py-10 text-center text-xs text-[#7E837B]">
                <FileText className="mb-2 h-7 w-7 opacity-40" />
                {lang === 'kn'
                  ? 'ಧ್ವನಿ ಟೈಪಿಂಗ್, ಚಿತ್ರ ಅಪ್‌ಲೋಡ್, ಫೋಟೋ ಅಥವಾ ಪಟ್ಟಿ ಬಳಸಿ ವಸ್ತುಗಳನ್ನು ಸೇರಿಸಿ.'
                  : 'Use Voice Typing, Upload Image, Take Photo, or type your list on the left to check stock across shops.'}
              </div>
            ) : (
              <div className="flex-1 space-y-2.5 overflow-y-auto pr-1 soft-scroll max-h-[300px]">
                <ul className="space-y-2">
                  {availabilityReport.items.map((rep) => {
                    const matchedItem = reviewedItems.find((r) => r.uid === rep.uid);
                    const topAlt = rep.nearbySuggestions[0] ?? null;
                    const isIncluded = rep.status === 'available-selected';
                    const isNearbyOnly = rep.status === 'available-nearby';
                    const isEditingThis = editingUnmatchedUid === rep.uid;

                    return (
                      <li
                        key={rep.uid}
                        className={`rounded-xl border px-2.5 py-2 ${
                          isIncluded
                            ? 'border-[#ECE7DC] bg-[#FCFBF7]'
                            : isNearbyOnly
                              ? 'border-[#EED9B7] bg-[#FFFDF7]'
                              : 'border-[#F2D4C8] bg-[#FFF9F7]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-start gap-2.5">
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-[#F0EBE1] bg-white p-1">
                              {rep.image ? (
                                <ProductImage
                                  src={rep.image}
                                  alt={rep.displayNameEn}
                                  fallbackIconClassName="h-4 w-4 text-[#9EA29A]"
                                />
                              ) : (
                                <FileText className="h-4 w-4 text-[#9EA29A]" />
                              )}
                            </div>
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-[#1F241F]">
                                {lang === 'kn' ? rep.displayNameKn : rep.displayNameEn}
                              </p>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] tabular-nums">
                                {isIncluded ? (
                                  <>
                                    <span className="font-semibold text-[#1F241F]">
                                      ₹{rep.selectedShopLineTotal}
                                    </span>
                                    {rep.unitConfig && (
                                      <span className="text-[#5F645E]">
                                        ({formatPricePerUnit(rep.selectedShopPrice, rep.unitConfig, lang)})
                                      </span>
                                    )}
                                    <span className="font-semibold text-[#236B48]">
                                      · {lang === 'kn' ? 'ಲಭ್ಯ' : 'In Stock'}
                                    </span>
                                  </>
                                ) : isNearbyOnly && topAlt ? (
                                  <span className="font-semibold text-[#8E5B0C]">
                                    {lang === 'kn'
                                      ? `${activeStore.nameKn} ನಲ್ಲಿ ಇಲ್ಲ · ಹತ್ತಿರದ ಅಂಗಡಿ: ${topAlt.store.nameKn} (${topAlt.distanceKm} km · ₹${topAlt.lineTotal})`
                                      : `Not at ${activeStore.nameEn} · Try ${topAlt.store.nameEn} (${topAlt.distanceKm} km${topAlt.isOpen ? '' : ', Closed'} · ₹${topAlt.lineTotal})`}
                                  </span>
                                ) : (
                                  <span className="font-semibold text-[#B84A27]">
                                    {lang === 'kn'
                                      ? rep.unavailableReasonKn
                                      : rep.unavailableReasonEn}
                                  </span>
                                )}
                              </div>

                              {rep.isUnmatchedQuery && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditingUnmatchedUid(
                                      isEditingThis ? null : rep.uid
                                    )
                                  }
                                  className="mt-1 text-[10.5px] font-semibold text-[#5F645E] underline hover:text-[#1F241F] cursor-pointer"
                                >
                                  {isEditingThis
                                    ? lang === 'kn'
                                      ? 'ಮುಚ್ಚಿ'
                                      : 'Hide manual match'
                                    : lang === 'kn'
                                      ? 'ಬೇರೆ ವಸ್ತುವಿಗೆ ಹೊಂದಿಸಿ (ಐಚ್ಛಿಕ)'
                                      : 'Match manually (optional)'}
                                </button>
                              )}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            {matchedItem?.product ? (
                              <div className="inline-flex items-center rounded-lg border border-[#ECE7DC] bg-white p-0.5">
                                <button
                                  type="button"
                                  onClick={() => handleStepMatchedQty(rep.uid, -1)}
                                  aria-label="Decrease quantity"
                                  className="flex h-6 w-6 items-center justify-center rounded-md text-[#1F241F] hover:bg-[#F8F5EE]"
                                >
                                  <Minus className="h-3 w-3" />
                                </button>
                                <span className="min-w-[46px] px-1 text-center text-[11px] font-bold tabular-nums whitespace-nowrap">
                                  {rep.requestedLabel}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleStepMatchedQty(rep.uid, 1)}
                                  aria-label="Increase quantity"
                                  className="flex h-6 w-6 items-center justify-center rounded-md text-white"
                                  style={{ backgroundColor: activeStore.accentHex }}
                                >
                                  <Plus className="h-3 w-3" />
                                </button>
                              </div>
                            ) : (
                              <span className="px-1.5 text-[11px] font-semibold text-[#6B7069] tabular-nums">
                                {rep.requestedLabel}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(rep.uid)}
                              aria-label="Remove item"
                              className="rounded-lg p-1 text-[#8A8E86] hover:bg-[#FDF0EB] hover:text-[#B84A27]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Optional manual match editor (never forced) */}
                        {rep.isUnmatchedQuery && isEditingThis && matchedItem && (
                          <div className="mt-2 space-y-1.5 border-t border-[#F2D4C8] pt-2">
                            <input
                              type="text"
                              value={matchedItem.rawLine}
                              onChange={(e) =>
                                handleFixUnmatchedText(rep.uid, e.target.value)
                              }
                              aria-label="Edit unmatched grocery item"
                              className="w-full rounded-md border border-[#E5DFD3] bg-white px-2 py-1 text-xs text-[#1F241F] focus:border-[#236B48] focus:outline-none"
                            />
                            <select
                              defaultValue=""
                              onChange={(e) => {
                                if (e.target.value) {
                                  handleAssignUnmatchedToProduct(
                                    rep.uid,
                                    e.target.value
                                  );
                                }
                              }}
                              className="w-full rounded-md border border-[#E5DFD3] bg-[#F8F5EE] px-2 py-1 text-[11px] font-medium text-[#474C47] focus:border-[#236B48] focus:outline-none"
                            >
                              <option value="">
                                {lang === 'kn'
                                  ? 'ಕ್ಯಾಟಲಾಗ್ ವಸ್ತು ಆಯ್ಕೆಮಾಡಿ...'
                                  : 'Pick from catalogue...'}
                              </option>
                              {crossShopCatalog.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.nameEn} ({p.nameKn}) —{' '}
                                  {Boolean(p.priceUnavailable) || p.price <= 0
                                    ? lang === 'kn'
                                      ? 'ಸ್ಟಾಕ್ ಇಲ್ಲ'
                                      : 'OUT OF STOCK'
                                    : formatPricePerUnit(p.price, getUnitConfig(p), lang)}
                                </option>
                              ))}
                            </select>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}

            {/* Automatic Unavailable Items Notification + 3 Required Options */}
            {availabilityReport.excludedItems.length > 0 && (
              <div
                data-testid="chitha-unavailable-notification"
                className="mt-3 rounded-xl border border-[#F2D4C8] bg-[#FDF6F3] p-3 text-xs space-y-2"
              >
                <div className="flex items-start gap-2">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#B84A27]" />
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-semibold text-[#8E3519]">
                      {availabilityReport.unavailableEverywhereItems.length > 0
                        ? lang === 'kn'
                          ? `${availabilityReport.unavailableEverywhereItems.length} ವಸ್ತುಗಳು ಈ ಅಂಗಡಿಯಲ್ಲಿ ಮತ್ತು ಹತ್ತಿರದಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ`
                          : `${availabilityReport.unavailableEverywhereItems.length} item(s) unavailable anywhere (Out of Stock – Not Available Nearby)`
                        : lang === 'kn'
                          ? `${availabilityReport.nearbyOnlyItems.length} ವಸ್ತುಗಳು ${activeStore.nameKn} ನಲ್ಲಿ ಲಭ್ಯವಿಲ್ಲ (ಹತ್ತಿರದ ಅಂಗಡಿಯಲ್ಲಿ ಲಭ್ಯ)`
                          : `${availabilityReport.nearbyOnlyItems.length} item(s) unavailable at ${activeStore.nameEn} (found at nearby shop)`}
                    </p>

                    <ul className="space-y-0.5 text-[11px] text-[#6B3B2B]">
                      {availabilityReport.excludedItems.slice(0, 4).map((ex) => (
                        <li key={ex.uid} className="truncate">
                          • <strong>{lang === 'kn' ? ex.displayNameKn : ex.displayNameEn}</strong> ({ex.requestedLabel}):{' '}
                          {ex.status === 'available-nearby' && ex.nearbySuggestions[0]
                            ? lang === 'kn'
                              ? `${ex.nearbySuggestions[0].store.nameKn} (${ex.nearbySuggestions[0].distanceKm} km) ನಲ್ಲಿ ಲಭ್ಯ`
                              : `Available nearby at ${ex.nearbySuggestions[0].store.nameEn} (${ex.nearbySuggestions[0].distanceKm} km)`
                            : lang === 'kn'
                              ? 'ಸ್ಟಾಕ್ ಇಲ್ಲ – ಹತ್ತಿರದ ಅಂಗಡಿಗಳಲ್ಲೂ ಲಭ್ಯವಿಲ್ಲ'
                              : 'Out of Stock – Not Available Nearby'}
                        </li>
                      ))}
                      {availabilityReport.excludedItems.length > 4 && (
                        <li className="text-[10.5px] font-medium">
                          +{availabilityReport.excludedItems.length - 4}{' '}
                          {lang === 'kn' ? 'ಇನ್ನಷ್ಟು ವಸ್ತುಗಳು' : 'more items'}
                        </li>
                      )}
                    </ul>

                    {bestCompleteAltShop && (
                      <p className="pt-0.5 text-[11px] font-medium text-[#1E5C3E]">
                        <Sparkles className="mr-1 inline h-3 w-3" />
                        {lang === 'kn'
                          ? `${bestCompleteAltShop.nameKn} (${storeDistances[bestCompleteAltShop.id]} km) ನಿಮ್ಮ ಸಂಪೂರ್ಣ ಪಟ್ಟಿಯನ್ನು ಹೊಂದಿದೆ.`
                          : `${bestCompleteAltShop.nameEn} (${storeDistances[bestCompleteAltShop.id]} km) has all items in stock as one single-shop order.`}
                      </p>
                    )}

                    <p className="pt-0.5 text-[11px] font-semibold text-[#1F241F] tabular-nums">
                      {lang === 'kn'
                        ? `ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳ ನವೀಕರಿಸಿದ ಮೊತ್ತ: ₹${availabilityReport.includedTotalBeforeDelivery}`
                        : `Updated Total (${availabilityReport.includedItems.length} available): ₹${availabilityReport.includedTotalBeforeDelivery}`}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {availabilityReport.includedItems.length > 0 && (
                    <button
                      type="button"
                      data-testid="chitha-proceed-available-btn"
                      onClick={handleProceedAvailableToCheckout}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#236B48] px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1B5539] cursor-pointer"
                    >
                      <CheckCircle2 className="h-3 w-3" />
                      <span>
                        {lang === 'kn'
                          ? 'ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ'
                          : 'Proceed with Available Items'}
                      </span>
                    </button>
                  )}

                  <button
                    type="button"
                    data-testid="chitha-review-list-btn"
                    onClick={() => setReviewMode('review-list')}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#D9D2C3] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#1F241F] hover:bg-[#F8F5EE] cursor-pointer"
                  >
                    <FileText className="h-3 w-3 text-[#236B48]" />
                    <span>
                      {lang === 'kn'
                        ? 'ದಿನಸಿ ಪಟ್ಟಿ ಪರಿಶೀಲಿಸಿ'
                        : 'Review Grocery List'}
                    </span>
                  </button>

                  <button
                    type="button"
                    data-testid="chitha-cancel-order-btn"
                    onClick={handleCancelOrderAction}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#F2D4C8] bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#A23B1D] hover:bg-[#FDF0EB] cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                    <span>{lang === 'kn' ? 'ಆರ್ಡರ್ ರದ್ದುಮಾಡಿ' : 'Cancel Order'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
        )}

        {/* Modal Footer Actions (Strict Single-Shop Ordering) */}
        <div className="flex flex-col gap-2.5 border-t border-[#ECE7DC] bg-[#F8F5EE] px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-xs text-[#5F645E] tabular-nums">
            <span>
              {lang === 'kn'
                ? `${activeStore.nameKn}: ${availabilityReport.includedItems.length}/${availabilityReport.items.length} ಲಭ್ಯ`
                : `${activeStore.nameEn}: ${availabilityReport.includedItems.length} of ${availabilityReport.items.length} items available`}
            </span>
            {availabilityReport.includedItems.length > 0 && (
              <span className="ml-2 font-bold text-[#1F241F]">
                · ₹{availabilityReport.includedTotalBeforeDelivery}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {bestCompleteAltShop && (
              <button
                type="button"
                onClick={() => handleSwitchAndAddComplete(bestCompleteAltShop)}
                className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white transition-opacity hover:opacity-95 whitespace-nowrap cursor-pointer"
                style={{ backgroundColor: bestCompleteAltShop.accentHex }}
              >
                <Store className="h-3.5 w-3.5" />
                <span>
                  {lang === 'kn'
                    ? `${bestCompleteAltShop.nameKn} ಗೆ ಬದಲಿಸಿ (ಎಲ್ಲಾ ${availabilityReport.items.length})`
                    : `Switch to ${bestCompleteAltShop.nameEn} (All ${availabilityReport.items.length})`}
                </span>
              </button>
            )}

            {reviewMode === 'review-list' ? (
              <>
                <button
                  type="button"
                  onClick={handleCancelOrderAction}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#F2D4C8] bg-white px-4 py-2.5 text-xs font-semibold text-[#A23B1D] hover:bg-[#FDF0EB] whitespace-nowrap cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>{lang === 'kn' ? 'ಆರ್ಡರ್ ರದ್ದುಮಾಡಿ' : 'Cancel Order'}</span>
                </button>
                <button
                  type="button"
                  disabled={availableSelectedItemsPayload.length === 0}
                  onClick={handleProceedAvailableToCheckout}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold text-white transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  style={{ backgroundColor: activeStore.accentHex }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    {lang === 'kn'
                      ? `ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ (${availableSelectedItemsPayload.length})`
                      : `Proceed with Available Items (${availableSelectedItemsPayload.length})`}
                  </span>
                </button>
              </>
            ) : (
              <>
                {availabilityReport.items.length > 0 &&
                  availabilityReport.excludedItems.length === 0 && (
                    <button
                      type="button"
                      onClick={() => setReviewMode('review-list')}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#DFD8C8] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#1F241F] hover:bg-[#FCFBF7] whitespace-nowrap cursor-pointer"
                    >
                      <FileText className="h-3.5 w-3.5 text-[#236B48]" />
                      <span>
                        {lang === 'kn'
                          ? 'ದಿನಸಿ ಪಟ್ಟಿ ಪರಿಶೀಲಿಸಿ'
                          : 'Review Grocery List'}
                      </span>
                    </button>
                  )}

                <button
                  type="button"
                  disabled={availableSelectedItemsPayload.length === 0}
                  onClick={handleProceedAvailableToCheckout}
                  className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold transition-opacity hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap cursor-pointer"
                  style={
                    bestCompleteAltShop
                      ? {
                          backgroundColor: '#FFFFFF',
                          border: '1px solid #DFD8C8',
                          color: '#1F241F',
                        }
                      : {
                          backgroundColor: activeStore.accentHex,
                          color: '#FFFFFF',
                        }
                  }
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>
                    {availabilityReport.excludedItems.length > 0
                      ? lang === 'kn'
                        ? `ಲಭ್ಯವಿರುವ ವಸ್ತುಗಳೊಂದಿಗೆ ಮುಂದುವರಿಯಿರಿ (${availableSelectedItemsPayload.length})`
                        : `Proceed with Available Items (${availableSelectedItemsPayload.length})`
                      : lang === 'kn'
                        ? `${activeStore.nameKn} ಬುಟ್ಟಿಗೆ ಸೇರಿಸಿ (${availableSelectedItemsPayload.length})`
                        : `Proceed with Available Items (${availableSelectedItemsPayload.length})`}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
