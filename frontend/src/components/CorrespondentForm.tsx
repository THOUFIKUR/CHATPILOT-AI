import React, { useState, useEffect, useMemo } from 'react';
import { X, Plus, Check, AlertTriangle, AlertCircle } from 'lucide-react';
import { api } from '../lib/api';

export interface CountryOption {
  id: string;
  name: string;
  flag: string;
  code: string;
  minDigits: number;
  maxDigits: number;
  example: string;
}

export const COUNTRY_OPTIONS: CountryOption[] = [
  { id: 'IN', name: 'India', flag: '🇮🇳', code: '+91', minDigits: 10, maxDigits: 10, example: '9876543210' },
  { id: 'SA', name: 'Saudi Arabia', flag: '🇸🇦', code: '+966', minDigits: 9, maxDigits: 9, example: '501234567' },
  { id: 'US', name: 'United States', flag: '🇺🇸', code: '+1', minDigits: 10, maxDigits: 10, example: '4155550142' },
  { id: 'AE', name: 'UAE', flag: '🇦🇪', code: '+971', minDigits: 9, maxDigits: 9, example: '501234567' },
  { id: 'GB', name: 'UK', flag: '🇬🇧', code: '+44', minDigits: 10, maxDigits: 10, example: '7700900077' },
  { id: 'SG', name: 'Singapore', flag: '🇸🇬', code: '+65', minDigits: 8, maxDigits: 8, example: '81234567' },
  { id: 'CA', name: 'Canada', flag: '🇨🇦', code: '+1', minDigits: 10, maxDigits: 10, example: '4165550142' },
  { id: 'MY', name: 'Malaysia', flag: '🇲🇾', code: '+60', minDigits: 9, maxDigits: 10, example: '123456789' },
  { id: 'AU', name: 'Australia', flag: '🇦🇺', code: '+61', minDigits: 9, maxDigits: 9, example: '412345678' },
];

export const LANGUAGE_OPTIONS = [
  { value: 'Auto', label: 'Auto (Context Match)' },
  { value: 'Tanglish', label: 'Tanglish (Tamil in Latin Script)' },
  { value: 'English', label: 'English' },
  { value: 'Tamil', label: 'Tamil (தமிழ்)' },
  { value: 'Custom', label: 'Custom Language' },
] as const;

export const TONE_PRESETS = [
  'Balanced',
  'Warm & Filial',
  'Professional',
  'Casual',
  'Concise',
  'Formal',
] as const;

export const SAFETY_STATUS_OPTIONS = [
  { value: 'nominal', label: 'Nominal — Standard Guardrails' },
  { value: 'monitored', label: 'Monitored — Extra Audit Logging' },
  { value: 'restricted', label: 'Restricted — Approval Required' },
  { value: 'paused', label: 'Paused — Replies Halted' },
] as const;

export interface CorrespondentRestrictions {
  block_sensitive_otp: boolean;
  block_external_links: boolean;
  require_approval_for_media: boolean;
  custom_restriction_note: string;
}

export const DEFAULT_RESTRICTIONS: CorrespondentRestrictions = {
  block_sensitive_otp: true,
  block_external_links: false,
  require_approval_for_media: false,
  custom_restriction_note: '',
};

export interface CorrespondentFormState {
  displayName: string;
  countryId: string;
  phoneDigits: string;
  isSelected: boolean;
  autoReplyEnabled: boolean;
  replyMode: 'automatic' | 'approval' | 'disabled';
  replyDelay: number;
  preferredLanguage: string;
  customLanguage: string;
  tone: string;
  customInstructions: string;
  safetyStatus: string;
  restrictions: CorrespondentRestrictions;
  confirmDistinctDuplicate: boolean;
}

export interface DuplicateCheckResult {
  duplicatePhoneMatch: any | null;
  duplicateNameMatches: any[];
}

export interface ValidationErrors {
  displayName?: string;
  countryId?: string;
  phoneDigits?: string;
  customLanguage?: string;
  duplicatePhone?: string;
  duplicateName?: string;
}

export function getCountryById(countryId: string): CountryOption | undefined {
  return COUNTRY_OPTIONS.find((c) => c.id === countryId);
}

export function parsePhoneToCountryAndDigits(rawPhone?: string | null): {
  countryId: string;
  phoneDigits: string;
} {
  const raw = (rawPhone || '').trim();
  if (!raw) return { countryId: 'US', phoneDigits: '' };

  const sorted = [...COUNTRY_OPTIONS].sort((a, b) => b.code.length - a.code.length);
  for (const opt of sorted) {
    if (raw.startsWith(opt.code)) {
      let digits = raw.slice(opt.code.length).replace(/\D/g, '');
      if ((opt.code === '+966' || opt.code === '+91') && digits.startsWith('0')) {
        digits = digits.slice(1);
      }
      return {
        countryId: opt.id,
        phoneDigits: digits.slice(0, opt.maxDigits),
      };
    }
  }

  const digitsOnly = raw.replace(/\D/g, '');
  if (digitsOnly.startsWith('05') && digitsOnly.length === 10) {
    return { countryId: 'SA', phoneDigits: digitsOnly.slice(1) };
  }
  if (digitsOnly.startsWith('5') && digitsOnly.length === 9) {
    return { countryId: 'SA', phoneDigits: digitsOnly };
  }
  if (digitsOnly.length === 10 && /^[6-9]/.test(digitsOnly)) {
    return { countryId: 'IN', phoneDigits: digitsOnly };
  }

  return {
    countryId: '',
    phoneDigits: digitsOnly.slice(0, 12),
  };
}

export function normalizeInputDigits(country: CountryOption | undefined, rawValue: string): string {
  let digits = rawValue.replace(/\D/g, '');
  if (!country) return digits.slice(0, 12);

  const codeDigits = country.code.replace(/\D/g, '');
  if (digits.startsWith(codeDigits) && digits.length > country.maxDigits) {
    digits = digits.slice(codeDigits.length);
  }
  if ((country.code === '+966' || country.code === '+91') && digits.startsWith('0') && digits.length > country.minDigits) {
    digits = digits.slice(1);
  }
  return digits.slice(0, country.maxDigits);
}

export function buildE164Phone(countryId: string, phoneDigits: string): string {
  const country = getCountryById(countryId);
  if (!country || !phoneDigits) return '';
  return `${country.code}${phoneDigits}`;
}

export function normalizeE164ForComparison(rawPhone?: string | null): string {
  if (!rawPhone) return '';
  const { countryId, phoneDigits } = parsePhoneToCountryAndDigits(rawPhone);
  if (countryId && phoneDigits) {
    return buildE164Phone(countryId, phoneDigits);
  }
  const digits = rawPhone.replace(/\D/g, '');
  return digits ? `+${digits}` : '';
}

export function checkCorrespondentDuplicates(
  displayName: string,
  e164Phone: string,
  existingContacts: any[],
  excludeContactId?: string
): DuplicateCheckResult {
  const others = (existingContacts || []).filter((c) => c && c.id !== excludeContactId);
  const normPhone = normalizeE164ForComparison(e164Phone);
  const normName = displayName.trim().toLowerCase();

  const duplicatePhoneMatch = normPhone
    ? others.find((c) => normalizeE164ForComparison(c.phone_e164) === normPhone) || null
    : null;

  const duplicateNameMatches = normName
    ? others.filter((c) => (c.display_name || '').trim().toLowerCase() === normName)
    : [];

  return { duplicatePhoneMatch, duplicateNameMatches };
}

export function validateCorrespondentForm(
  state: CorrespondentFormState,
  duplicates: DuplicateCheckResult
): ValidationErrors {
  const errors: ValidationErrors = {};
  const country = getCountryById(state.countryId);

  if (!state.displayName.trim()) {
    errors.displayName = 'Display name is required.';
  }

  const hasDigits = state.phoneDigits.length > 0;
  if (hasDigits && !country) {
    errors.countryId = 'Select a country dialing code for this phone number.';
  } else if (country && hasDigits) {
    if (state.phoneDigits.length < country.minDigits || state.phoneDigits.length > country.maxDigits) {
      errors.phoneDigits =
        country.minDigits === country.maxDigits
          ? `${country.name} (${country.code}) requires exactly ${country.minDigits} digits.`
          : `${country.name} (${country.code}) requires ${country.minDigits}–${country.maxDigits} digits.`;
    }
  } else if (state.replyMode === 'automatic' && !hasDigits) {
    errors.phoneDigits = 'A valid WhatsApp E.164 phone number is required for Automatic reply mode.';
  }

  if (state.preferredLanguage === 'Custom' && !state.customLanguage.trim()) {
    errors.customLanguage = 'Enter a custom response language.';
  }

  if (duplicates.duplicatePhoneMatch) {
    errors.duplicatePhone = `Phone number already belongs to ${duplicates.duplicatePhoneMatch.display_name}.`;
  }

  if (duplicates.duplicateNameMatches.length > 0 && !state.confirmDistinctDuplicate) {
    errors.duplicateName = 'Confirm this is a different person before saving.';
  }

  return errors;
}

interface CorrespondentFormProps {
  isOpen: boolean;
  existingContacts: any[];
  onClose: () => void;
  onCreated: (createdContact: any) => void;
}

const INITIAL_CREATE_STATE: CorrespondentFormState = {
  displayName: '',
  countryId: 'US',
  phoneDigits: '',
  isSelected: true,
  autoReplyEnabled: true,
  replyMode: 'automatic',
  replyDelay: 2,
  preferredLanguage: 'Auto',
  customLanguage: '',
  tone: 'Balanced',
  customInstructions: '',
  safetyStatus: 'nominal',
  restrictions: { ...DEFAULT_RESTRICTIONS },
  confirmDistinctDuplicate: false,
};

export const CorrespondentForm: React.FC<CorrespondentFormProps> = ({
  isOpen,
  existingContacts,
  onClose,
  onCreated,
}) => {
  const [form, setForm] = useState<CorrespondentFormState>(INITIAL_CREATE_STATE);
  const [submitted, setSubmitted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setForm(INITIAL_CREATE_STATE);
      setSubmitted(false);
      setServerError(null);
      setSuccess(false);
      setShowUnsavedPrompt(false);
    }
  }, [isOpen]);

  const selectedCountry = getCountryById(form.countryId);
  const e164Preview = buildE164Phone(form.countryId, form.phoneDigits);

  const duplicates = useMemo(
    () => checkCorrespondentDuplicates(form.displayName, e164Preview, existingContacts),
    [form.displayName, e164Preview, existingContacts]
  );

  const errors = useMemo(() => validateCorrespondentForm(form, duplicates), [form, duplicates]);

  const isDirty = useMemo(() => {
    return (
      form.displayName.trim() !== '' ||
      form.phoneDigits !== '' ||
      form.customLanguage.trim() !== '' ||
      form.confirmDistinctDuplicate
    );
  }, [form]);

  if (!isOpen) return null;

  const requestClose = () => {
    if (isDirty && !success && !loading) {
      setShowUnsavedPrompt(true);
    } else {
      onClose();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitted(true);
    setServerError(null);

    if (Object.keys(errors).length > 0) {
      return;
    }

    setLoading(true);
    try {
      const payload = {
        display_name: form.displayName.trim(),
        phone_e164: e164Preview || null,
        whatsapp_jid: e164Preview ? `${e164Preview.replace(/[^0-9]/g, '')}@s.whatsapp.net` : null,
        is_selected: form.isSelected,
        auto_reply_enabled: form.autoReplyEnabled,
        reply_mode: form.replyMode,
        reply_delay: form.replyDelay,
        preferred_language: form.preferredLanguage,
        custom_language: form.preferredLanguage === 'Custom' ? form.customLanguage.trim() : '',
        tone: form.tone,
        safety_status: form.safetyStatus,
        restrictions: form.restrictions,
        confirm_distinct_duplicate: form.confirmDistinctDuplicate,
      };
      const created = await api.createContact(payload);
      setSuccess(true);
      setTimeout(() => {
        onCreated(created);
        onClose();
      }, 600);
    } catch (err: any) {
      setServerError(err?.message || 'Failed to create correspondent.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/40 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50"
      onClick={requestClose}
    >
      <div
        className="bg-white border border-[#c6c6cb] rounded-3xl w-full max-w-lg max-h-[92vh] flex flex-col shadow-xl overflow-hidden animate-in fade-in zoom-in-95 duration-200"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 sm:p-6 border-b border-[#c6c6cb]/40 flex items-center justify-between bg-[#fbf9f6] shrink-0">
          <div>
            <span className="font-mono text-[10px] text-[#ac3400] font-bold uppercase tracking-widest">
              NEW CORRESPONDENT ENTRY
            </span>
            <h3 className="font-serif text-xl font-bold text-[#1b1c1a] mt-0.5">
              Add Correspondent
            </h3>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="Close Add Correspondent dialog"
            className="w-8 h-8 rounded-full hover:bg-[#efeeeb] flex items-center justify-center text-[#76777c] hover:text-[#1b1c1a] transition"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {showUnsavedPrompt && (
          <div className="px-5 py-3 bg-amber-50 border-b border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
            <p className="font-mono text-[11px] text-amber-900 font-semibold">
              You have unsaved changes. Discard and close?
            </p>
            <div className="flex items-center gap-2 self-end sm:self-auto">
              <button
                type="button"
                onClick={() => setShowUnsavedPrompt(false)}
                className="px-3 py-1 rounded-lg border border-amber-300 bg-white font-mono text-[10px] font-bold text-[#1b1c1a]"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1 rounded-lg bg-rose-600 text-white font-mono text-[10px] font-bold"
              >
                Discard & Close
              </button>
            </div>
          </div>
        )}

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 overflow-y-auto flex-1">
          {serverError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-mono text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{serverError}</span>
            </div>
          )}
          {success && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700 font-mono text-xs flex items-center gap-2">
              <Check className="w-4 h-4 shrink-0" />
              <span>Correspondent added successfully!</span>
            </div>
          )}

          {/* Duplicate Phone Warning */}
          {duplicates.duplicatePhoneMatch && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 space-y-1">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>Duplicate Phone Number Detected</span>
              </div>
              <p className="font-serif text-xs">
                {e164Preview} is already assigned to <strong>{duplicates.duplicatePhoneMatch.display_name}</strong>. Use a different number or edit the existing correspondent.
              </p>
            </div>
          )}

          {/* Duplicate Name Warning */}
          {duplicates.duplicateNameMatches.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-2">
              <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Duplicate Name Warning</span>
              </div>
              <p className="font-serif text-xs">
                Another correspondent named <strong>{form.displayName.trim()}</strong> already exists (
                {duplicates.duplicateNameMatches.map((m) => m.phone_e164 || 'no phone').join(', ')}).
              </p>
              <label className="flex items-center gap-2 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={form.confirmDistinctDuplicate}
                  onChange={(e) => setForm((p) => ({ ...p, confirmDistinctDuplicate: e.target.checked }))}
                  className="w-4 h-4 accent-[#ac3400] rounded"
                />
                <span className="font-mono text-[11px] font-bold">
                  Confirm different person
                </span>
              </label>
              {submitted && errors.duplicateName && (
                <p className="font-mono text-[10px] text-rose-700 font-semibold">{errors.duplicateName}</p>
              )}
            </div>
          )}

          {/* Display Name */}
          <div className="space-y-1">
            <label className="font-mono text-xs font-bold text-[#46464b] uppercase">
              Display Name <span className="text-rose-500">*</span>
            </label>
            <input
              type="text"
              value={form.displayName}
              onChange={(e) => setForm((p) => ({ ...p, displayName: e.target.value, confirmDistinctDuplicate: false }))}
              placeholder="e.g. Alex Rivera"
              className={`w-full px-4 py-2.5 rounded-xl border bg-[#fbf9f6] text-[#1b1c1a] font-serif text-sm focus:outline-none ${
                submitted && errors.displayName ? 'border-rose-400' : 'border-[#c6c6cb] focus:border-[#ac3400]'
              }`}
            />
            {submitted && errors.displayName && (
              <p className="font-mono text-[10px] text-rose-600">{errors.displayName}</p>
            )}
          </div>

          {/* Country + Phone E.164 */}
          <div className="space-y-2">
            <label className="font-mono text-xs font-bold text-[#46464b] uppercase block">
              Country & WhatsApp Number
            </label>
            <select
              value={form.countryId}
              onChange={(e) => {
                const nextCountry = getCountryById(e.target.value);
                setForm((p) => ({
                  ...p,
                  countryId: e.target.value,
                  phoneDigits: normalizeInputDigits(nextCountry, p.phoneDigits),
                }));
              }}
              className="w-full px-3 py-2.5 rounded-xl border border-[#c6c6cb] bg-[#fbf9f6] font-mono text-xs font-bold text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
            >
              <option value="">-- Select Country --</option>
              {COUNTRY_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.flag} {opt.name} ({opt.code}) — {opt.minDigits === opt.maxDigits ? `${opt.minDigits} digits` : `${opt.minDigits}-${opt.maxDigits} digits`}
                </option>
              ))}
            </select>

            <div className="flex items-center gap-2">
              <div className="px-3 py-2.5 bg-[#f5f3f0] border border-[#c6c6cb] rounded-xl font-mono text-xs font-bold text-[#1b1c1a] min-w-[74px] text-center select-none">
                {selectedCountry ? `${selectedCountry.flag} ${selectedCountry.code}` : '+--'}
              </div>
              <input
                type="tel"
                inputMode="numeric"
                value={form.phoneDigits}
                onChange={(e) =>
                  setForm((p) => ({
                    ...p,
                    phoneDigits: normalizeInputDigits(selectedCountry, e.target.value),
                  }))
                }
                placeholder={selectedCountry ? `e.g. ${selectedCountry.example}` : '4155550142'}
                className={`flex-1 px-3 py-2.5 rounded-xl border bg-[#fbf9f6] font-mono text-xs text-[#1b1c1a] focus:outline-none ${
                  (submitted || form.phoneDigits.length > 0) && errors.phoneDigits
                    ? 'border-rose-400'
                    : 'border-[#c6c6cb] focus:border-[#ac3400]'
                }`}
              />
            </div>

            <div className="flex items-center justify-between font-mono text-[10px] text-[#76777c]">
              <span>
                E.164 Preview: <strong className="text-[#1b1c1a]">{e164Preview || '+14155550142'}</strong>
              </span>
              {selectedCountry && (
                <span>
                  {form.phoneDigits.length}/{selectedCountry.maxDigits} digits
                </span>
              )}
            </div>
            {(submitted || form.phoneDigits.length > 0) && errors.phoneDigits && (
              <p className="font-mono text-[10px] text-rose-600">{errors.phoneDigits}</p>
            )}
          </div>

          {/* Toggles */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div className="p-3 bg-[#f5f3f0] rounded-xl border border-[#c6c6cb]/40 space-y-1">
              <span className="font-mono text-[10px] font-bold uppercase text-[#46464b] block">
                Target Selection
              </span>
              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.isSelected}
                  onChange={(e) => setForm((p) => ({ ...p, isSelected: e.target.checked }))}
                  className="w-4 h-4 accent-[#ac3400] rounded"
                />
                <span className="font-serif text-xs font-semibold text-[#1b1c1a]">
                  Active Contact
                </span>
              </label>
            </div>

            <div className="p-3 bg-[#f5f3f0] rounded-xl border border-[#c6c6cb]/40 space-y-1">
              <span className="font-mono text-[10px] font-bold uppercase text-[#46464b] block">
                Auto-Reply Permission
              </span>
              <label className="flex items-center gap-2 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={form.autoReplyEnabled}
                  onChange={(e) => setForm((p) => ({ ...p, autoReplyEnabled: e.target.checked }))}
                  className="w-4 h-4 accent-[#ac3400] rounded"
                />
                <span className="font-serif text-xs font-semibold text-[#1b1c1a]">
                  Enable Auto-Reply
                </span>
              </label>
            </div>
          </div>

          {/* Reply Mode */}
          <div className="space-y-1.5">
            <label className="font-mono text-xs font-bold text-[#46464b] uppercase">
              Reply Mode
            </label>
            <div className="grid grid-cols-3 gap-2">
              {(
                [
                  { id: 'automatic', label: 'Automatic' },
                  { id: 'approval', label: 'Approval' },
                  { id: 'disabled', label: 'Disabled' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setForm((p) => ({ ...p, replyMode: m.id }))}
                  className={`py-2 px-2 rounded-xl font-mono text-[11px] font-bold uppercase border transition ${
                    form.replyMode === m.id
                      ? 'bg-[#1b1c1a] text-white border-[#1b1c1a]'
                      : 'bg-[#fbf9f6] text-[#46464b] border-[#c6c6cb]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* Language */}
          <div className="space-y-1.5">
            <label className="font-mono text-xs font-bold text-[#46464b] uppercase">
              Preferred Response Language
            </label>
            <select
              value={form.preferredLanguage}
              onChange={(e) => setForm((p) => ({ ...p, preferredLanguage: e.target.value }))}
              className="w-full px-4 py-2 rounded-xl border border-[#c6c6cb] bg-[#fbf9f6] text-[#1b1c1a] font-serif text-sm focus:outline-none focus:border-[#ac3400]"
            >
              {LANGUAGE_OPTIONS.map((lang) => (
                <option key={lang.value} value={lang.value}>
                  {lang.label}
                </option>
              ))}
            </select>

            {form.preferredLanguage === 'Custom' && (
              <div className="pt-1">
                <input
                  type="text"
                  value={form.customLanguage}
                  onChange={(e) => setForm((p) => ({ ...p, customLanguage: e.target.value }))}
                  placeholder="Specify custom language (e.g. Arabic, French, Hindi)"
                  className="w-full px-3 py-2 rounded-xl border border-[#c6c6cb] bg-white font-serif text-xs text-[#1b1c1a] focus:outline-none focus:border-[#ac3400]"
                />
                {submitted && errors.customLanguage && (
                  <p className="font-mono text-[10px] text-rose-600 mt-1">{errors.customLanguage}</p>
                )}
              </div>
            )}
          </div>

          {/* Footer Actions */}
          <div className="pt-4 border-t border-[#c6c6cb]/40 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2.5 rounded-xl border border-[#c6c6cb] font-mono text-xs font-bold text-[#46464b] hover:bg-[#efeeeb] uppercase transition"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-5 py-2.5 rounded-xl bg-[#ac3400] hover:bg-[#832600] active:scale-95 text-white font-mono text-xs font-bold uppercase tracking-wider flex items-center gap-2 shadow-2xs transition disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              <span>{loading ? 'Creating...' : 'Save Settings'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
