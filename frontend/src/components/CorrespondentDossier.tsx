import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  ChevronDown,
  ChevronUp,
  Save,
  Check,
  Plus,
  Trash2,
  Pencil,
  AlertTriangle,
  AlertCircle,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  COUNTRY_OPTIONS,
  LANGUAGE_OPTIONS,
  TONE_PRESETS,
  SAFETY_STATUS_OPTIONS,
  type CorrespondentFormState,
  type CorrespondentRestrictions,
  getCountryById,
  parsePhoneToCountryAndDigits,
  normalizeInputDigits,
  buildE164Phone,
  checkCorrespondentDuplicates,
  validateCorrespondentForm,
} from './CorrespondentForm';

interface MemoryItem {
  id: string;
  key: string;
  value: string;
  confidence: number;
}

interface CorrespondentDossierProps {
  contact: any | null;
  existingContacts: any[];
  isOpen: boolean;
  onClose: () => void;
  onSaved: (updatedContact: any) => void;
}

function buildInitialStateFromContact(contact: any): CorrespondentFormState {
  const { countryId, phoneDigits } = parsePhoneToCountryAndDigits(contact?.phone_e164);
  const rawRestrictions = contact?.restrictions && typeof contact.restrictions === 'object' ? contact.restrictions : {};
  const restrictions: CorrespondentRestrictions = {
    block_sensitive_otp:
      rawRestrictions.block_sensitive_otp !== undefined ? Boolean(rawRestrictions.block_sensitive_otp) : true,
    block_external_links: Boolean(rawRestrictions.block_external_links),
    require_approval_for_media: Boolean(rawRestrictions.require_approval_for_media),
    custom_restriction_note:
      typeof rawRestrictions.custom_restriction_note === 'string' ? rawRestrictions.custom_restriction_note : '',
  };

  const replyModeRaw = contact?.reply_mode === 'autonomous' ? 'automatic' : contact?.reply_mode || 'approval';
  const replyMode: 'automatic' | 'approval' | 'disabled' =
    replyModeRaw === 'automatic' || replyModeRaw === 'disabled' ? replyModeRaw : 'approval';

  return {
    displayName: contact?.display_name || '',
    countryId,
    phoneDigits,
    isSelected: Boolean(contact?.is_selected),
    autoReplyEnabled: Boolean(contact?.auto_reply_enabled),
    replyMode,
    replyDelay: contact?.reply_delay !== undefined && contact?.reply_delay !== null ? Number(contact.reply_delay) : 2,
    preferredLanguage: contact?.preferred_language || 'Auto',
    customLanguage: contact?.custom_language || '',
    tone: contact?.tone || 'Balanced',
    customInstructions: contact?.custom_instructions || '',
    safetyStatus: contact?.safety_status || 'nominal',
    restrictions,
    confirmDistinctDuplicate: false,
  };
}

export const CorrespondentDossier: React.FC<CorrespondentDossierProps> = ({
  contact,
  existingContacts,
  isOpen,
  onClose,
  onSaved,
}) => {
  const [form, setForm] = useState<CorrespondentFormState>(() => buildInitialStateFromContact(contact));
  const [initialSnapshot, setInitialSnapshot] = useState<string>('');
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    basic: true,
    reply: true,
    style: false,
    memory: false,
    safety: false,
  });

  const [submitted, setSubmitted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const [showUnsavedPrompt, setShowUnsavedPrompt] = useState(false);

  // Memory state (Section D)
  const [memoryList, setMemoryList] = useState<MemoryItem[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryError, setMemoryError] = useState<string | null>(null);
  const [isAddingMemory, setIsAddingMemory] = useState(false);
  const [newKey, setNewKey] = useState('');
  const [newVal, setNewVal] = useState('');
  const [newConfidence, setNewConfidence] = useState(1.0);

  // Edit memory state
  const [editingMemoryId, setEditingMemoryId] = useState<string | null>(null);
  const [editKey, setEditKey] = useState('');
  const [editVal, setEditVal] = useState('');
  const [editConfidence, setEditConfidence] = useState(1.0);

  useEffect(() => {
    if (!isOpen || !contact) return;
    const nextState = buildInitialStateFromContact(contact);
    setForm(nextState);
    setInitialSnapshot(JSON.stringify({ ...nextState, confirmDistinctDuplicate: false }));
    setSubmitted(false);
    setSaveSuccess(false);
    setServerError(null);
    setShowUnsavedPrompt(false);
    setIsAddingMemory(false);
    setEditingMemoryId(null);
    setMemoryError(null);

    let active = true;
    const loadMemory = async () => {
      setMemoryLoading(true);
      try {
        const memRes = await api.getMemory(contact.id);
        if (!active) return;
        const mData = Array.isArray(memRes) ? memRes : [];
        setMemoryList(
          mData.map((m: any) => ({
            id: m.id,
            key: m.memory_key || 'Fact',
            value: m.memory_value || '',
            confidence: m.confidence !== undefined && m.confidence !== null ? Number(m.confidence) : 1.0,
          }))
        );
      } catch {
        if (active) setMemoryList([]);
      } finally {
        if (active) setMemoryLoading(false);
      }
    };
    loadMemory();
    return () => {
      active = false;
    };
  }, [isOpen, contact?.id]);

  const selectedCountry = getCountryById(form.countryId);
  const e164Preview = buildE164Phone(form.countryId, form.phoneDigits);

  const duplicates = useMemo(
    () => checkCorrespondentDuplicates(form.displayName, e164Preview, existingContacts, contact?.id),
    [form.displayName, e164Preview, existingContacts, contact?.id]
  );

  const errors = useMemo(() => validateCorrespondentForm(form, duplicates), [form, duplicates]);

  const isDirty = useMemo(() => {
    if (!initialSnapshot) return false;
    const currentComparable = JSON.stringify({ ...form, confirmDistinctDuplicate: false });
    return currentComparable !== initialSnapshot;
  }, [form, initialSnapshot]);

  if (!isOpen || !contact) return null;

  const toggleSection = (sec: string) => {
    setOpenSections((prev) => ({ ...prev, [sec]: !prev[sec] }));
  };

  const requestClose = () => {
    if (isDirty && !saving) {
      setShowUnsavedPrompt(true);
    } else {
      onClose();
    }
  };

  const handleSave = async () => {
    setSubmitted(true);
    setServerError(null);
    setSaveSuccess(false);

    if (Object.keys(errors).length > 0) {
      if (errors.displayName || errors.countryId || errors.phoneDigits || errors.duplicatePhone || errors.duplicateName) {
        setOpenSections((p) => ({ ...p, basic: true }));
      } else if (errors.customLanguage) {
        setOpenSections((p) => ({ ...p, style: true }));
      }
      return;
    }

    setSaving(true);
    try {
      const payload = {
        display_name: form.displayName.trim(),
        phone_e164: e164Preview || null,
        is_selected: form.isSelected,
        auto_reply_enabled: form.autoReplyEnabled,
        reply_mode: form.replyMode,
        reply_delay: form.replyDelay,
        preferred_language: form.preferredLanguage,
        custom_language: form.preferredLanguage === 'Custom' ? form.customLanguage.trim() : '',
        tone: form.tone,
        custom_instructions: form.customInstructions,
        safety_status: form.safetyStatus,
        restrictions: form.restrictions,
        confirm_distinct_duplicate: form.confirmDistinctDuplicate,
      };
      const updated = await api.updateContact(contact.id, payload);
      setInitialSnapshot(JSON.stringify({ ...form, confirmDistinctDuplicate: false }));
      setSaveSuccess(true);
      onSaved(updated);
      setTimeout(() => setSaveSuccess(false), 2500);
    } catch (err: any) {
      setServerError(err?.message || 'Failed to save correspondent settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleAddMemory = async () => {
    if (!newKey.trim() || !newVal.trim()) {
      setMemoryError('Both memory key and value are required.');
      return;
    }
    setMemoryError(null);
    try {
      const res = await api.createMemory({
        contact_id: contact.id,
        memory_key: newKey.trim(),
        memory_value: newVal.trim(),
        confidence: newConfidence,
      });
      setMemoryList((prev) => [
        {
          id: res.id,
          key: res.memory_key || newKey.trim(),
          value: res.memory_value || newVal.trim(),
          confidence: res.confidence !== undefined ? Number(res.confidence) : newConfidence,
        },
        ...prev,
      ]);
      setNewKey('');
      setNewVal('');
      setNewConfidence(1.0);
      setIsAddingMemory(false);
    } catch (err: any) {
      setMemoryError(err?.message || 'Failed to add memory entry.');
    }
  };

  const startEditMemory = (m: MemoryItem) => {
    setEditingMemoryId(m.id);
    setEditKey(m.key);
    setEditVal(m.value);
    setEditConfidence(m.confidence);
    setMemoryError(null);
  };

  const handleSaveEditMemory = async (memId: string) => {
    if (!editKey.trim() || !editVal.trim()) {
      setMemoryError('Both memory key and value are required.');
      return;
    }
    setMemoryError(null);
    try {
      const res = await api.updateMemory(memId, {
        memory_key: editKey.trim(),
        memory_value: editVal.trim(),
        confidence: editConfidence,
      });
      setMemoryList((prev) =>
        prev.map((m) =>
          m.id === memId
            ? {
                id: memId,
                key: res.memory_key || editKey.trim(),
                value: res.memory_value || editVal.trim(),
                confidence: res.confidence !== undefined ? Number(res.confidence) : editConfidence,
              }
            : m
        )
      );
      setEditingMemoryId(null);
    } catch (err: any) {
      setMemoryError(err?.message || 'Failed to update memory entry.');
    }
  };

  const handleDeleteMemory = async (memId: string) => {
    setMemoryError(null);
    try {
      await api.deleteMemory(memId);
      setMemoryList((prev) => prev.filter((m) => m.id !== memId));
    } catch (err: any) {
      setMemoryError(err?.message || 'Failed to delete memory entry.');
    }
  };

  const initials =
    (form.displayName || 'U')
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 2)
      .toUpperCase() || 'CP';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs transition-opacity animate-in fade-in duration-200"
      onClick={requestClose}
    >
      <div
        className="w-full max-w-xl bg-white h-full shadow-2xl flex flex-col justify-between border-l border-[#c6c6cb] animate-in slide-in-from-right duration-300"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-4 sm:p-6 border-b border-[#c6c6cb]/60 flex items-center justify-between bg-[#fbf9f6] shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 sm:w-12 sm:h-12 rounded-2xl bg-[#1b1c1a] text-white flex items-center justify-center font-mono text-sm sm:text-base font-bold shadow-2xs shrink-0">
              {initials}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] text-[#ac3400] uppercase font-bold tracking-widest">
                  CORRESPONDENT DOSSIER
                </span>
                {isDirty && (
                  <span className="font-mono text-[9px] font-bold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 uppercase">
                    Unsaved
                  </span>
                )}
              </div>
              <h2 className="font-serif text-lg sm:text-xl font-bold text-[#1b1c1a] truncate">
                {form.displayName || 'Unnamed Correspondent'}
              </h2>
              <p className="font-mono text-xs text-[#76777c] truncate">
                {e164Preview || 'No phone recorded'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={requestClose}
            aria-label="Close Correspondent Dossier"
            className="p-2 rounded-xl hover:bg-[#efeeeb] text-[#46464b] hover:text-[#1b1c1a] transition shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Unsaved Changes Confirmation Banner */}
        {showUnsavedPrompt && (
          <div className="px-4 sm:px-6 py-3 bg-amber-50 border-b border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 shrink-0">
            <p className="font-mono text-[11px] text-amber-900 font-semibold">
              You have unsaved changes. Discard and close?
            </p>
            <div className="flex items-center gap-2 self-end sm:self-auto">
              <button
                type="button"
                onClick={() => setShowUnsavedPrompt(false)}
                className="px-3 py-1.5 rounded-lg border border-amber-300 bg-white font-mono text-[10px] font-bold text-[#1b1c1a]"
              >
                Keep Editing
              </button>
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 rounded-lg bg-rose-600 text-white font-mono text-[10px] font-bold"
              >
                Discard & Close
              </button>
            </div>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {serverError && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-mono text-xs flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{serverError}</span>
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
                {e164Preview} is already assigned to <strong>{duplicates.duplicatePhoneMatch.display_name}</strong>.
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
                <span className="font-mono text-[11px] font-bold">Confirm different person</span>
              </label>
              {submitted && errors.duplicateName && (
                <p className="font-mono text-[10px] text-rose-700 font-semibold">{errors.duplicateName}</p>
              )}
            </div>
          )}

          {/* Section A: Basic Information */}
          <div className="border border-[#c6c6cb]/60 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => toggleSection('basic')}
              className="w-full px-4 py-3 bg-[#f5f3f0] flex items-center justify-between font-mono text-xs font-bold text-[#1b1c1a] uppercase tracking-wider"
            >
              <span>Section A — Basic Information</span>
              {openSections.basic ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {openSections.basic && (
              <div className="p-4 bg-white space-y-3 font-sans text-xs">
                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Display Name <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    value={form.displayName}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        displayName: e.target.value,
                        confirmDistinctDuplicate: false,
                      }))
                    }
                    placeholder="e.g. Alex Rivera"
                    className={`w-full p-2.5 bg-white border rounded-xl font-serif text-sm text-[#1b1c1a] focus:outline-none ${
                      submitted && errors.displayName ? 'border-rose-400' : 'border-[#c6c6cb] focus:border-[#1b1c1a]'
                    }`}
                  />
                  {submitted && errors.displayName && (
                    <p className="font-mono text-[10px] text-rose-600 mt-1">{errors.displayName}</p>
                  )}
                </div>

                <div>
                  <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                    <label className="font-mono text-[10px] uppercase font-bold text-[#46464b]">
                      Country & WhatsApp Number
                    </label>
                    <span
                      className={`font-mono text-[9px] font-bold px-2 py-0.5 rounded-full border uppercase ${
                        e164Preview && !errors.phoneDigits
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                          : 'bg-amber-50 text-amber-800 border-amber-300'
                      }`}
                    >
                      {e164Preview && !errors.phoneDigits ? '✓ Valid E.164' : 'Verify Number'}
                    </span>
                  </div>

                  <div className="space-y-2">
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
                      className="w-full p-2.5 bg-white border border-[#c6c6cb] rounded-xl font-mono text-xs font-bold text-[#1b1c1a] focus:outline-none focus:border-[#1b1c1a]"
                    >
                      <option value="">-- Select Country --</option>
                      {COUNTRY_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.flag} {opt.name} ({opt.code}) —{' '}
                          {opt.minDigits === opt.maxDigits
                            ? `${opt.minDigits} digits`
                            : `${opt.minDigits}-${opt.maxDigits} digits`}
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
                        className={`flex-1 p-2.5 bg-white border rounded-xl font-mono text-xs text-[#1b1c1a] focus:outline-none ${
                          (submitted || form.phoneDigits.length > 0) && errors.phoneDigits
                            ? 'border-rose-400'
                            : 'border-[#c6c6cb] focus:border-[#1b1c1a]'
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
                  </div>

                  {(submitted || form.phoneDigits.length > 0) && errors.phoneDigits && (
                    <p className="mt-1.5 font-mono text-[10px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                      {errors.phoneDigits}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between pt-2">
                  <div>
                    <p className="font-serif font-bold text-sm text-[#1b1c1a]">Target Contact Selection</p>
                    <p className="font-serif text-xs text-[#76777c]">
                      Include this correspondent in active processing targets
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, isSelected: !p.isSelected }))}
                    aria-label="Toggle Target Contact Selection"
                    className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${
                      form.isSelected ? 'bg-[#ac3400]' : 'bg-[#c6c6cb]'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white transition-transform absolute top-[4px] left-[4px] ${
                        form.isSelected ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Section B: Reply Behavior */}
          <div className="border border-[#c6c6cb]/60 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => toggleSection('reply')}
              className="w-full px-4 py-3 bg-[#f5f3f0] flex items-center justify-between font-mono text-xs font-bold text-[#1b1c1a] uppercase tracking-wider"
            >
              <span>Section B — Reply Behavior</span>
              {openSections.reply ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {openSections.reply && (
              <div className="p-4 bg-white space-y-4 font-sans text-xs">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="font-serif font-bold text-sm text-[#1b1c1a]">Auto-Reply Enabled</p>
                    <p className="font-serif text-xs text-[#76777c]">Authorize response generation for this sender</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setForm((p) => ({ ...p, autoReplyEnabled: !p.autoReplyEnabled }))}
                    aria-label="Toggle Auto-Reply Enabled"
                    className={`w-10 h-6 rounded-full transition-colors relative shrink-0 ${
                      form.autoReplyEnabled ? 'bg-[#1b1c1a]' : 'bg-[#c6c6cb]'
                    }`}
                  >
                    <div
                      className={`w-4 h-4 rounded-full bg-white transition-transform absolute top-[4px] left-[4px] ${
                        form.autoReplyEnabled ? 'translate-x-4' : 'translate-x-0'
                      }`}
                    />
                  </button>
                </div>

                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Reply Mode:
                  </label>
                  <select
                    value={form.replyMode}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        replyMode: e.target.value as 'automatic' | 'approval' | 'disabled',
                      }))
                    }
                    className="w-full p-2.5 bg-white border border-[#c6c6cb] rounded-xl font-mono text-xs font-bold text-[#1b1c1a]"
                  >
                    <option value="automatic">Automatic (Auto-Submit Clean Reply)</option>
                    <option value="approval">Manual Approval (Stage in Reply Inbox)</option>
                    <option value="disabled">Disabled (Do not reply)</option>
                  </select>
                </div>

                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Configured Dispatch Delay:
                  </label>
                  <div className="flex gap-2">
                    {[1, 2, 3, 5].map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, replyDelay: s }))}
                        className={`flex-1 py-1.5 rounded-xl font-mono text-xs font-bold border transition ${
                          form.replyDelay === s
                            ? 'bg-[#1b1c1a] text-white border-[#1b1c1a]'
                            : 'bg-white text-[#46464b] border-[#c6c6cb]'
                        }`}
                      >
                        {s}s
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Section C: Language & Persona Style */}
          <div className="border border-[#c6c6cb]/60 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => toggleSection('style')}
              className="w-full px-4 py-3 bg-[#f5f3f0] flex items-center justify-between font-mono text-xs font-bold text-[#1b1c1a] uppercase tracking-wider"
            >
              <span>Section C — Language & Persona Style</span>
              {openSections.style ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {openSections.style && (
              <div className="p-4 bg-white space-y-4 font-sans text-xs">
                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Preferred Response Language:
                  </label>
                  <select
                    value={form.preferredLanguage}
                    onChange={(e) => setForm((p) => ({ ...p, preferredLanguage: e.target.value }))}
                    className="w-full p-2.5 bg-white border border-[#c6c6cb] rounded-xl font-mono text-xs font-bold text-[#1b1c1a]"
                  >
                    {LANGUAGE_OPTIONS.map((lang) => (
                      <option key={lang.value} value={lang.value}>
                        {lang.label}
                      </option>
                    ))}
                  </select>

                  {form.preferredLanguage === 'Custom' && (
                    <div className="mt-2">
                      <input
                        type="text"
                        value={form.customLanguage}
                        onChange={(e) => setForm((p) => ({ ...p, customLanguage: e.target.value }))}
                        placeholder="Enter custom language (e.g. Arabic, French, Hindi)"
                        className="w-full p-2.5 border border-[#c6c6cb] rounded-xl font-serif text-xs text-[#1b1c1a] bg-white"
                      />
                      {submitted && errors.customLanguage && (
                        <p className="font-mono text-[10px] text-rose-600 mt-1">{errors.customLanguage}</p>
                      )}
                    </div>
                  )}
                </div>

                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Persona / Tone Preference:
                  </label>
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {TONE_PRESETS.map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setForm((p) => ({ ...p, tone: preset }))}
                        className={`px-2.5 py-1 rounded-full font-mono text-[10px] font-bold border transition ${
                          form.tone === preset
                            ? 'bg-[#1b1c1a] text-white border-[#1b1c1a]'
                            : 'bg-[#fbf9f6] text-[#46464b] border-[#c6c6cb]'
                        }`}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                  <input
                    type="text"
                    value={form.tone}
                    onChange={(e) => setForm((p) => ({ ...p, tone: e.target.value }))}
                    placeholder="Or type a custom tone (e.g. Warm, concise, supportive)"
                    className="w-full p-2.5 border border-[#c6c6cb] rounded-xl font-serif text-xs text-[#1b1c1a] bg-white"
                  />
                </div>

                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Custom Instructions For This Contact:
                  </label>
                  <textarea
                    rows={3}
                    value={form.customInstructions}
                    onChange={(e) => setForm((p) => ({ ...p, customInstructions: e.target.value }))}
                    placeholder="e.g. Keep replies concise and friendly. Confirm meeting times clearly."
                    className="w-full p-3 border border-[#c6c6cb] rounded-xl font-serif text-xs text-[#1b1c1a] bg-white focus:outline-none"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Section D: Cognitive Memory */}
          <div className="border border-[#c6c6cb]/60 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => toggleSection('memory')}
              className="w-full px-4 py-3 bg-[#f5f3f0] flex items-center justify-between font-mono text-xs font-bold text-[#1b1c1a] uppercase tracking-wider"
            >
              <span>Section D — Cognitive Memory ({memoryList.length})</span>
              {openSections.memory ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {openSections.memory && (
              <div className="p-4 bg-white space-y-3 font-sans text-xs">
                {memoryError && (
                  <p className="font-mono text-[10px] text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-2.5 py-1.5">
                    {memoryError}
                  </p>
                )}

                {memoryLoading ? (
                  <p className="font-serif text-xs text-[#76777c]">Loading memories...</p>
                ) : memoryList.length === 0 ? (
                  <p className="font-serif text-xs text-[#76777c] italic">
                    No custom facts recorded for this correspondent.
                  </p>
                ) : (
                  memoryList.map((m) => (
                    <div
                      key={m.id}
                      className="p-2.5 bg-[#f5f3f0] rounded-xl border border-[#c6c6cb]/40 space-y-2"
                    >
                      {editingMemoryId === m.id ? (
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={editKey}
                            onChange={(e) => setEditKey(e.target.value)}
                            placeholder="Memory Key"
                            className="w-full p-2 border border-[#c6c6cb] rounded-lg font-mono text-xs bg-white"
                          />
                          <input
                            type="text"
                            value={editVal}
                            onChange={(e) => setEditVal(e.target.value)}
                            placeholder="Memory Value"
                            className="w-full p-2 border border-[#c6c6cb] rounded-lg font-serif text-xs bg-white"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <label className="font-mono text-[10px] text-[#46464b]">
                              Confidence: {Math.round(editConfidence * 100)}%
                            </label>
                            <input
                              type="range"
                              min={0.1}
                              max={1}
                              step={0.1}
                              value={editConfidence}
                              onChange={(e) => setEditConfidence(Number(e.target.value))}
                              className="w-28 accent-[#ac3400]"
                            />
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditingMemoryId(null)}
                              className="px-3 py-1 font-mono text-[10px] rounded-lg border border-[#c6c6cb] bg-white"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveEditMemory(m.id)}
                              className="px-3 py-1 font-mono text-[10px] font-bold rounded-lg bg-[#1b1c1a] text-white"
                            >
                              Update
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-mono text-[10px] font-bold text-[#ac3400] uppercase">
                                {m.key}
                              </span>
                              <span className="font-mono text-[9px] text-[#76777c] bg-white px-1.5 py-0.5 rounded border border-[#c6c6cb]/40">
                                {Math.round((m.confidence ?? 1) * 100)}%
                              </span>
                            </div>
                            <p className="font-serif text-xs text-[#1b1c1a] mt-0.5 break-words">{m.value}</p>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => startEditMemory(m)}
                              aria-label={`Edit memory ${m.key}`}
                              className="text-[#76777c] hover:text-[#1b1c1a] transition p-1"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteMemory(m.id)}
                              aria-label={`Delete memory ${m.key}`}
                              className="text-[#76777c] hover:text-rose-600 transition p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))
                )}

                {isAddingMemory ? (
                  <div className="p-3 bg-[#fbf9f6] border border-[#c6c6cb] rounded-xl space-y-2">
                    <input
                      type="text"
                      placeholder="Key (e.g. Relationship, Role, Timezone)"
                      value={newKey}
                      onChange={(e) => setNewKey(e.target.value)}
                      className="w-full p-2 border border-[#c6c6cb]/60 rounded-lg font-mono text-xs bg-white"
                    />
                    <input
                      type="text"
                      placeholder="Fact / Memory Value"
                      value={newVal}
                      onChange={(e) => setNewVal(e.target.value)}
                      className="w-full p-2 border border-[#c6c6cb]/60 rounded-lg font-serif text-xs bg-white"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-mono text-[10px] text-[#46464b]">
                        Confidence: {Math.round(newConfidence * 100)}%
                      </label>
                      <input
                        type="range"
                        min={0.1}
                        max={1}
                        step={0.1}
                        value={newConfidence}
                        onChange={(e) => setNewConfidence(Number(e.target.value))}
                        className="w-28 accent-[#ac3400]"
                      />
                    </div>
                    <div className="flex gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setIsAddingMemory(false)}
                        className="px-3 py-1 font-mono text-[10px] rounded-lg border border-[#c6c6cb]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleAddMemory}
                        className="px-3 py-1 font-mono text-[10px] font-bold rounded-lg bg-[#1b1c1a] text-white"
                      >
                        Save Fact
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setIsAddingMemory(true)}
                    className="w-full py-2 border border-dashed border-[#c6c6cb] rounded-xl font-mono text-[11px] font-bold text-[#46464b] hover:text-[#1b1c1a] hover:border-[#1b1c1a] flex items-center justify-center gap-1.5 transition"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Memory Directive</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Section E: Safety & Eligibility */}
          <div className="border border-[#c6c6cb]/60 rounded-2xl overflow-hidden shadow-2xs">
            <button
              type="button"
              onClick={() => toggleSection('safety')}
              className="w-full px-4 py-3 bg-[#f5f3f0] flex items-center justify-between font-mono text-xs font-bold text-[#1b1c1a] uppercase tracking-wider"
            >
              <span>Section E — Safety & Eligibility</span>
              {openSections.safety ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {openSections.safety && (
              <div className="p-4 bg-white space-y-4 font-sans text-xs">
                <div>
                  <label className="font-mono text-[10px] uppercase font-bold text-[#46464b] block mb-1">
                    Safety Status:
                  </label>
                  <select
                    value={form.safetyStatus}
                    onChange={(e) => setForm((p) => ({ ...p, safetyStatus: e.target.value }))}
                    className="w-full p-2.5 bg-white border border-[#c6c6cb] rounded-xl font-mono text-xs font-bold text-[#1b1c1a]"
                  >
                    {SAFETY_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Eligibility & Permission Summary */}
                <div className="p-3 bg-[#fbf9f6] rounded-xl border border-[#c6c6cb]/50 space-y-2">
                  <span className="font-mono text-[10px] font-bold uppercase text-[#46464b] block">
                    Eligibility & Permissions
                  </span>
                  <div className="flex items-center justify-between">
                    <span className="font-serif text-xs text-[#1b1c1a]">Eligible for AI Processing</span>
                    <span className="font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-[#efeeeb]">
                      {form.isSelected ? 'Eligible' : 'Excluded'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="font-serif text-xs text-[#1b1c1a]">Auto-Reply Permission</span>
                    <span className="font-mono text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-[#efeeeb]">
                      {form.autoReplyEnabled ? form.replyMode : 'Off'}
                    </span>
                  </div>
                </div>

                {/* Reply Restrictions */}
                <div className="space-y-2">
                  <span className="font-mono text-[10px] font-bold uppercase text-[#46464b] block">
                    Reply Restrictions
                  </span>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.restrictions.block_sensitive_otp}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          restrictions: { ...p.restrictions, block_sensitive_otp: e.target.checked },
                        }))
                      }
                      className="w-4 h-4 accent-[#ac3400] rounded"
                    />
                    <span className="font-serif text-xs text-[#1b1c1a]">
                      Block financial credentials, CVV & OTP disclosure
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.restrictions.block_external_links}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          restrictions: { ...p.restrictions, block_external_links: e.target.checked },
                        }))
                      }
                      className="w-4 h-4 accent-[#ac3400] rounded"
                    />
                    <span className="font-serif text-xs text-[#1b1c1a]">
                      Block outbound external URLs in auto-replies
                    </span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={form.restrictions.require_approval_for_media}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          restrictions: { ...p.restrictions, require_approval_for_media: e.target.checked },
                        }))
                      }
                      className="w-4 h-4 accent-[#ac3400] rounded"
                    />
                    <span className="font-serif text-xs text-[#1b1c1a]">
                      Require manual approval when incoming message has media
                    </span>
                  </label>
                  <input
                    type="text"
                    value={form.restrictions.custom_restriction_note}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        restrictions: { ...p.restrictions, custom_restriction_note: e.target.value },
                      }))
                    }
                    placeholder="Optional restriction note (e.g. No replies after 10 PM)"
                    className="w-full p-2.5 border border-[#c6c6cb] rounded-xl font-serif text-xs text-[#1b1c1a] bg-white"
                  />
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="p-4 sm:p-6 border-t border-[#c6c6cb]/60 bg-[#fbf9f6] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={requestClose}
              className="px-4 py-2.5 rounded-xl border border-[#c6c6cb] font-mono text-xs font-bold text-[#46464b] hover:text-[#1b1c1a] hover:bg-[#efeeeb] transition uppercase"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="px-3 py-2.5 rounded-xl font-mono text-xs font-bold text-[#76777c] hover:text-[#1b1c1a] transition uppercase"
            >
              Close
            </button>
          </div>

          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="px-5 sm:px-6 py-2.5 rounded-xl bg-[#ac3400] hover:bg-[#832600] active:scale-95 text-white font-mono text-xs font-bold uppercase tracking-wider flex items-center gap-2 shadow-2xs transition disabled:opacity-50"
          >
            {saveSuccess ? (
              <>
                <Check className="w-4 h-4" />
                <span>Saved Successfully</span>
              </>
            ) : (
              <>
                <Save className="w-4 h-4" />
                <span>{saving ? 'Saving...' : 'Save Settings'}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
