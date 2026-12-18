import React, { useEffect, useState } from 'react';
import {
  X,
  User as UserIcon,
  Mail,
  Phone,
  MapPin,
  CheckCircle2,
  LogOut,
  Loader2,
  AlertCircle,
  ShieldCheck,
} from 'lucide-react';
import { User } from 'firebase/auth';
import { CustomerProfile, Language } from '../types';
import {
  updateUserAccountProfile,
  upsertCustomerProfileDoc,
  validateCustomerAddressServer,
} from '../services/kiranaDb';

interface CustomerProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  lang: Language;
  profile: CustomerProfile;
  firebaseUser: User | null;
  onProfileUpdated: (updated: CustomerProfile) => void;
  onOpenLocationPicker: () => void;
  onLogout: () => void;
}

export const CustomerProfileModal: React.FC<CustomerProfileModalProps> = ({
  isOpen,
  onClose,
  lang,
  profile,
  firebaseUser,
  onProfileUpdated,
  onOpenLocationPicker,
  onLogout,
}) => {
  const [name, setName] = useState(profile.name);
  const [mobile, setMobile] = useState(profile.mobile);
  const [address, setAddress] = useState(profile.address);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const hasSavedCoordinates =
    typeof profile.lat === 'number' &&
    Number.isFinite(profile.lat) &&
    typeof profile.lng === 'number' &&
    Number.isFinite(profile.lng) &&
    !(Math.abs(profile.lat) < 0.0001 && Math.abs(profile.lng) < 0.0001);

  useEffect(() => {
    if (isOpen) {
      setName(profile.name);
      setMobile(profile.mobile);
      setAddress(profile.address);
      setSavedOk(false);
      setError(null);
    }
  }, [isOpen, profile]);

  if (!isOpen) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedOk(false);
    const cleanName = name.trim();
    const cleanAddress = address.trim();

    if (cleanName.length < 2) {
      setError(
        lang === 'kn'
          ? 'ದಯವಿಟ್ಟು ನಿಮ್ಮ ಪೂರ್ಣ ಹೆಸರನ್ನು ನಮೂದಿಸಿ (ಕನಿಷ್ಠ 2 ಅಕ್ಷರಗಳು).'
          : 'Please enter your full name (at least 2 characters).'
      );
      return;
    }

    if (cleanAddress.length < 5) {
      setError(
        lang === 'kn'
          ? 'ಮಾನ್ಯವಾದ ವಿತರಣಾ ವಿಳಾಸ ಕಡ್ಡಾಯವಾಗಿದೆ (ಕನಿಷ್ಠ 5 ಅಕ್ಷರಗಳು).'
          : 'A valid delivery address (at least 5 characters) is mandatory and cannot be empty.'
      );
      return;
    }

    const addressWasEditedManually =
      cleanAddress !== (profile.address ?? '').trim();

    if (!hasSavedCoordinates || addressWasEditedManually) {
      setError(
        lang === 'kn'
          ? 'ನಿಖರ ಅಕ್ಷಾಂಶ/ರೇಖಾಂಶ (GPS) ದೃಢೀಕರಿಸಲು ಕೆಳಗಿನ "Google Maps ನಲ್ಲಿ ವಿಳಾಸ ಪಿನ್ ಮಾಡಿ / ನವೀಕರಿಸಿ" ಬಟನ್ ಬಳಸಿ.'
          : 'Please use "Update / Pin Address on Google Maps" below to confirm your address and map coordinates.'
      );
      return;
    }

    setSaving(true);
    try {
      const serverCheck = await validateCustomerAddressServer({
        formattedAddress: cleanAddress,
        lat: profile.lat!,
        lng: profile.lng!,
        houseNumber: '',
        streetName: '',
        area: '',
        landmark: '',
        city: '',
        pincode: '',
      });
      if (!serverCheck.valid) {
        setError(
          serverCheck.error ||
            'Your delivery address and Google Maps coordinates could not be verified.'
        );
        return;
      }

      const updated: CustomerProfile = {
        ...profile,
        name: cleanName,
        mobile: mobile.trim(),
        address: serverCheck.normalizedAddress || cleanAddress,
        lat: profile.lat,
        lng: profile.lng,
        updatedAtMs: Date.now(),
      };

      if (firebaseUser) {
        await Promise.all([
          updateUserAccountProfile(firebaseUser.uid, {
            name: updated.name,
            phone: updated.mobile,
            address: updated.address,
          }),
          upsertCustomerProfileDoc(updated),
        ]);
      }

      onProfileUpdated(updated);
      setSavedOk(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-[#1F241F]/40 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="bg-[#FFFFFF] w-full max-w-md rounded-2xl border border-[#ECE7DC] shadow-xl overflow-hidden">
        <div className="px-5 py-4 bg-[#F8F5EE] border-b border-[#ECE7DC] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#EAF5EE] border border-[#236B48]/20 flex items-center justify-center">
              <UserIcon className="w-4 h-4 text-[#236B48]" />
            </div>
            <div>
              <h3 className="font-display text-lg font-semibold text-[#1F241F]">
                {lang === 'en' ? 'Customer Profile' : 'ಗ್ರಾಹಕ ಪ್ರೊಫೈಲ್'}
              </h3>
              <p className="text-[11px] text-[#5F645E]">
                {lang === 'en'
                  ? 'Manage your account & delivery details'
                  : 'ನಿಮ್ಮ ಖಾತೆ ಮತ್ತು ವಿತರಣಾ ವಿವರಗಳನ್ನು ನಿರ್ವಹಿಸಿ'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-[#5F645E] hover:bg-[#ECE7DC]/60 cursor-pointer"
            aria-label="Close profile"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-4">
          <div className="p-3 rounded-xl bg-[#FCFBF7] border border-[#ECE7DC] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs min-w-0">
              <Mail className="w-3.5 h-3.5 text-[#236B48] shrink-0" />
              <span className="font-semibold text-[#1F241F] truncate">
                {profile.email || firebaseUser?.email || '—'}
              </span>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#236B48] shrink-0">
              <ShieldCheck className="w-3.5 h-3.5" />
              Customer
            </span>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1F241F] mb-1">
              {lang === 'en' ? 'Full Name *' : 'ಪೂರ್ಣ ಹೆಸರು *'}
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              className="w-full px-3.5 py-2 rounded-xl bg-[#FCFBF7] border border-[#ECE7DC] text-sm text-[#1F241F] focus:outline-none focus:border-[#236B48]"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#1F241F] mb-1">
              <span className="inline-flex items-center gap-1">
                <Phone className="w-3.5 h-3.5 text-[#236B48]" />
                {lang === 'en'
                  ? 'Contact Phone (for Delivery / Pickup)'
                  : 'ಸಂಪರ್ಕ ಫೋನ್ ಸಂಖ್ಯೆ'}
              </span>
            </label>
            <input
              type="tel"
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              placeholder="+91 98450 12345"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FCFBF7] border border-[#ECE7DC] text-sm text-[#1F241F] focus:outline-none focus:border-[#236B48]"
            />
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1">
              <label className="block text-xs font-semibold text-[#1F241F]">
                <span className="inline-flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-[#236B48]" />
                  {lang === 'en'
                    ? 'Confirmed Delivery Address *'
                    : 'ದೃಢೀಕೃತ ವಿತರಣಾ ವಿಳಾಸ *'}
                </span>
              </label>
              {hasSavedCoordinates ? (
                <span className="text-[10px] font-mono text-[#236B48] tabular-nums">
                  {profile.lat!.toFixed(4)}, {profile.lng!.toFixed(4)}
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-[#B84A27]">
                  {lang === 'en' ? 'Pin required' : 'ಪಿನ್ ಅಗತ್ಯವಿದೆ'}
                </span>
              )}
            </div>
            <input
              type="text"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
              minLength={5}
              placeholder="#42, 4th Main, Gandhi Bazaar"
              className="w-full px-3.5 py-2 rounded-xl bg-[#FCFBF7] border border-[#ECE7DC] text-sm text-[#1F241F] focus:outline-none focus:border-[#236B48]"
            />
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenLocationPicker();
              }}
              className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-[#236B48] hover:underline cursor-pointer"
            >
              <MapPin className="w-3.5 h-3.5" />
              <span>
                {lang === 'en'
                  ? 'Update / Pin Address on Google Maps (Home / Work / Other)'
                  : 'Google Maps ನಲ್ಲಿ ವಿಳಾಸ ಪಿನ್ ಮಾಡಿ / ನವೀಕರಿಸಿ'}
              </span>
            </button>
          </div>

          {error && (
            <div className="flex items-start gap-2 p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {savedOk && (
            <div className="flex items-center gap-2 p-2.5 rounded-xl bg-[#EAF5EE] border border-[#236B48]/25 text-xs text-[#236B48] font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {lang === 'en' ? 'Profile saved.' : 'ಪ್ರೊಫೈಲ್ ಉಳಿಸಲಾಗಿದೆ.'}
              </span>
            </div>
          )}

          <div className="flex items-center gap-2.5 pt-2">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 py-2.5 px-4 rounded-xl bg-[#236B48] hover:bg-[#1c563a] text-white text-sm font-semibold transition-colors flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
            >
              {saving && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>{lang === 'en' ? 'Save Profile' : 'ಉಳಿಸಿ'}</span>
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="py-2.5 px-3.5 rounded-xl bg-[#FFFFFF] border border-rose-200 text-rose-700 hover:bg-rose-50 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>{lang === 'en' ? 'Log Out' : 'ಲಾಗ್ ಔಟ್'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
