import { StoreInfo } from '../data/stores';
import { Language, ShopOwnershipDoc, ShopStatusMode } from '../types';

const HHMM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidHHMM(value: string | undefined | null): value is string {
  return typeof value === 'string' && HHMM_REGEX.test(value.trim());
}

export function parseTimeToMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return h * 60 + m;
}

/**
 * Formats 24-hour "HH:MM" into a clean 12-hour label such as "8:00 AM" or "10:30 PM".
 */
export function formatTime12h(hhmm: string, _lang: Language = 'en'): string {
  if (!isValidHHMM(hhmm)) return hhmm;
  const [hStr, mStr] = hhmm.split(':');
  const hours24 = Number(hStr);
  const minutes = Number(mStr);
  const period = hours24 >= 12 ? 'PM' : 'AM';
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  const minPadded = String(minutes).padStart(2, '0');
  return `${hours12}:${minPadded} ${period}`;
}

export interface Time12hParts {
  hour12: number; // 1..12
  minute: number; // 0..59
  period: 'AM' | 'PM';
}

export function to12HourParts(hhmm: string): Time12hParts {
  if (!isValidHHMM(hhmm)) {
    return { hour12: 8, minute: 0, period: 'AM' };
  }
  const [hStr, mStr] = hhmm.split(':');
  const hours24 = Number(hStr);
  const minute = Number(mStr);
  const period: 'AM' | 'PM' = hours24 >= 12 ? 'PM' : 'AM';
  const hour12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return { hour12, minute, period };
}

export function from12HourParts(parts: Time12hParts): string {
  const h12 = Math.max(1, Math.min(12, Math.trunc(parts.hour12)));
  const min = Math.max(0, Math.min(59, Math.trunc(parts.minute)));
  let hours24 = h12 % 12;
  if (parts.period === 'PM') {
    hours24 += 12;
  }
  return `${String(hours24).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export interface BusinessHoursValidation {
  valid: boolean;
  durationMinutes: number;
  durationLabel: string;
  error?: string;
}

export function computeBusinessDurationMinutes(
  openingTime: string,
  closingTime: string
): number {
  if (!isValidHHMM(openingTime) || !isValidHHMM(closingTime)) return 0;
  const openMinutes = parseTimeToMinutes(openingTime);
  const closeMinutes = parseTimeToMinutes(closingTime);
  if (openMinutes === closeMinutes) return 0;
  return closeMinutes > openMinutes
    ? closeMinutes - openMinutes
    : 1440 - openMinutes + closeMinutes;
}

export function formatDurationLabel(minutes: number): string {
  if (minutes <= 0) return '0 mins';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  if (hrs === 0) return `${mins} mins`;
  if (mins === 0) return `${hrs} hr${hrs === 1 ? '' : 's'}`;
  return `${hrs} hr${hrs === 1 ? '' : 's'} ${mins} mins`;
}

/**
 * Validates realistic daily kirana shop business hours (prevents accidental 24-hour
 * wrap-arounds, swapped AM/PM, or sub-hour windows).
 */
export function validateBusinessHours(
  openingTime: string,
  closingTime: string
): BusinessHoursValidation {
  if (!isValidHHMM(openingTime) || !isValidHHMM(closingTime)) {
    return {
      valid: false,
      durationMinutes: 0,
      durationLabel: '0 mins',
      error: 'Please select valid opening and closing times.',
    };
  }

  const openMinutes = parseTimeToMinutes(openingTime);
  const closeMinutes = parseTimeToMinutes(closingTime);

  if (openMinutes === closeMinutes) {
    return {
      valid: false,
      durationMinutes: 0,
      durationLabel: '0 mins',
      error: 'Opening time and closing time cannot be the same.',
    };
  }

  const durationMinutes = computeBusinessDurationMinutes(openingTime, closingTime);
  const durationLabel = formatDurationLabel(durationMinutes);

  // If closing is earlier in clock time than opening and extends past 2:00 AM (120 mins),
  // it is almost always an AM/PM selection mistake or unintended 24-hour wrap.
  if (closeMinutes < openMinutes && closeMinutes > 120) {
    return {
      valid: false,
      durationMinutes,
      durationLabel,
      error:
        'Closing time must be after opening time (check AM/PM, e.g. Opening – 8:00 AM, Closing – 10:30 PM).',
    };
  }

  if (durationMinutes < 60) {
    return {
      valid: false,
      durationMinutes,
      durationLabel,
      error: 'Shop must remain open for at least 1 hour per day.',
    };
  }

  if (durationMinutes > 18 * 60) {
    return {
      valid: false,
      durationMinutes,
      durationLabel,
      error:
        'Daily business hours cannot exceed 18 hours so normal shops are not treated as 24-hour stores.',
    };
  }

  return {
    valid: true,
    durationMinutes,
    durationLabel,
  };
}

/**
 * Evaluates whether `now` falls inside the daily `[openingTime, closingTime)` schedule.
 * Supports same-day windows (e.g. 8:00 AM – 10:30 PM) and realistic late-night windows (up to 2:00 AM)
 * without erroneously treating corrupted/wrapped times as 24-hour stores.
 */
export function isWithinSchedule(
  openingTime: string,
  closingTime: string,
  now: Date = new Date()
): boolean {
  if (!isValidHHMM(openingTime) || !isValidHHMM(closingTime)) {
    return true;
  }
  const openMinutes = parseTimeToMinutes(openingTime);
  const closeMinutes = parseTimeToMinutes(closingTime);
  if (openMinutes === closeMinutes) {
    return false;
  }
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  if (closeMinutes > openMinutes) {
    const duration = closeMinutes - openMinutes;
    // Guard against legacy 00:00–23:59 placeholder behaving as 24-hour store
    if (duration >= 23 * 60) {
      return nowMinutes >= 7 * 60 && nowMinutes < 22 * 60;
    }
    return nowMinutes >= openMinutes && nowMinutes < closeMinutes;
  }
  const duration = 1440 - openMinutes + closeMinutes;
  if (duration > 18 * 60) {
    return false;
  }
  return nowMinutes >= openMinutes || nowMinutes < closeMinutes;
}

export interface LiveShopStatusInfo {
  openingTime: string;
  closingTime: string;
  manualStatus: ShopStatusMode;
  scheduledOpen: boolean;
  isOpen: boolean;
  isManualOverride: boolean;
  formattedOpeningEn: string;
  formattedClosingEn: string;
  formattedHoursEn: string;
  formattedHoursKn: string;
  formattedDetailedEn: string;
  formattedDetailedKn: string;
}

/**
 * Computes real-time shop OPEN/CLOSED status combining:
 * 1. Owner's explicit manual override ('open' | 'closed'), if set
 * 2. Automatic real-time schedule evaluation against openingTime & closingTime ('auto')
 */
export function evaluateLiveShopStatus(
  store: StoreInfo,
  ownershipDoc?: ShopOwnershipDoc | null,
  now: Date = new Date()
): LiveShopStatusInfo {
  const openingTime = isValidHHMM(ownershipDoc?.openingTime)
    ? ownershipDoc.openingTime.trim()
    : store.defaultOpeningTime;
  const closingTime = isValidHHMM(ownershipDoc?.closingTime)
    ? ownershipDoc.closingTime.trim()
    : store.defaultClosingTime;
  const manualStatus: ShopStatusMode =
    ownershipDoc?.manualStatus === 'open' ||
    ownershipDoc?.manualStatus === 'closed'
      ? ownershipDoc.manualStatus
      : 'auto';

  const scheduledOpen = isWithinSchedule(openingTime, closingTime, now);
  const isOpen =
    manualStatus === 'open'
      ? true
      : manualStatus === 'closed'
        ? false
        : scheduledOpen;

  const formattedOpeningEn = formatTime12h(openingTime, 'en');
  const formattedClosingEn = formatTime12h(closingTime, 'en');
  const formattedRangeEn = `${formattedOpeningEn} – ${formattedClosingEn}`;
  const formattedRangeKn = `${formatTime12h(openingTime, 'kn')} – ${formatTime12h(closingTime, 'kn')}`;

  return {
    openingTime,
    closingTime,
    manualStatus,
    scheduledOpen,
    isOpen,
    isManualOverride: manualStatus !== 'auto',
    formattedOpeningEn,
    formattedClosingEn,
    formattedHoursEn: formattedRangeEn,
    formattedHoursKn: formattedRangeKn,
    formattedDetailedEn: `Opening – ${formattedOpeningEn}, Closing – ${formattedClosingEn}`,
    formattedDetailedKn: `ತೆರೆಯುವ ಸಮಯ – ${formattedOpeningEn}, ಮುಚ್ಚುವ ಸಮಯ – ${formattedClosingEn}`,
  };
}
