import React, { useState, useEffect } from 'react';
import { Search, Plus, Settings2 } from 'lucide-react';
import { api } from '../lib/api';
import { CorrespondentForm } from '../components/CorrespondentForm';
import { CorrespondentDossier } from '../components/CorrespondentDossier';

export const ChatsView: React.FC = () => {
  const [contacts, setContacts] = useState<any[]>([]);
  const [selectedContact, setSelectedContact] = useState<any>(null);
  const [search, setSearch] = useState('');
  const [activeFilter, setActiveFilter] = useState<'all' | 'selected' | 'automatic' | 'approval'>('all');
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);

  useEffect(() => {
    loadContacts(1);
  }, []);

  const loadContacts = async (retriesLeft = 1) => {
    try {
      setLoading(true);
      setFetchError(null);
      const data = await api.getContacts();
      const list = Array.isArray(data) ? data : [];
      setContacts(list);
      if (list.length > 0 && !selectedContact) {
        setSelectedContact(list[0]);
      }
    } catch (e: any) {
      console.error('Failed to load contacts', e);
      if (retriesLeft > 0) {
        setTimeout(() => loadContacts(retriesLeft - 1), 1500);
      } else {
        setFetchError(e.message || 'Unable to sync correspondents registry. Please verify backend connection.');
      }
    } finally {
      setLoading(false);
    }
  };

  const openContactDossier = (c: any) => {
    if (!c) return;
    setSelectedContact(c);
    setDrawerOpen(true);
  };

  const handleToggleSelected = async (c: any, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextVal = !c.is_selected;
    setContacts((prev) => prev.map((item) => (item.id === c.id ? { ...item, is_selected: nextVal } : item)));
    if (selectedContact?.id === c.id) {
      setSelectedContact((prev: any) => (prev ? { ...prev, is_selected: nextVal } : prev));
    }
    try {
      await api.updateContact(c.id, { is_selected: nextVal });
    } catch (err) {
      console.error(err);
    }
  };

  const handleToggleAutoReply = async (c: any, e: React.MouseEvent) => {
    e.stopPropagation();
    const nextVal = !c.auto_reply_enabled;
    setContacts((prev) => prev.map((item) => (item.id === c.id ? { ...item, auto_reply_enabled: nextVal } : item)));
    if (selectedContact?.id === c.id) {
      setSelectedContact((prev: any) => (prev ? { ...prev, auto_reply_enabled: nextVal } : prev));
    }
    try {
      await api.updateContact(c.id, { auto_reply_enabled: nextVal });
    } catch (err) {
      console.error(err);
    }
  };

  const handleContactCreated = (created: any) => {
    if (created && created.id) {
      setContacts((prev) => [created, ...prev.filter((item) => item.id !== created.id)]);
      setSelectedContact(created);
    } else {
      loadContacts(1);
    }
  };

  const handleContactSaved = (updated: any) => {
    if (!updated) return;
    setSelectedContact(updated);
    setContacts((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
  };

  const filteredContacts = contacts.filter((c) => {
    const matchesSearch =
      (c.display_name || '').toLowerCase().includes(search.toLowerCase()) ||
      (c.phone_e164 || '').includes(search);
    if (!matchesSearch) return false;
    if (activeFilter === 'selected') return Boolean(c.is_selected);
    if (activeFilter === 'automatic') return c.reply_mode === 'automatic';
    if (activeFilter === 'approval') return c.reply_mode === 'approval';
    return true;
  });

  return (
    <div className="flex flex-col w-full min-h-screen bg-[#fbf9f6] text-[#1b1c1a] p-4 md:p-8 space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between pb-4 border-b border-[#c6c6cb]/60 gap-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-[10px] text-[#ac3400] uppercase font-bold tracking-widest mb-1">
            <span className="w-2.5 h-2.5 rounded-full bg-[#ac3400]"></span>
            <span>CONTACTS & GOVERNANCE</span>
          </div>
          <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#1b1c1a]">
            Correspondents Directory
          </h1>
          <p className="font-serif text-xs md:text-sm text-[#46464b] mt-1">
            Manage authorized contacts, auto-reply permissions, custom response cadence, and cognitive memories.
          </p>
        </div>

        {/* Filter Tabs */}
        <div className="inline-flex overflow-x-auto max-w-full p-1 bg-[#efeeeb] border border-[#c6c6cb]/60 rounded-full font-mono text-xs font-bold self-start md:self-auto shadow-2xs">
          {(['all', 'selected', 'automatic', 'approval'] as const).map((filter) => (
            <button
              key={filter}
              type="button"
              onClick={() => setActiveFilter(filter)}
              className={`px-3 sm:px-3.5 py-1.5 rounded-full uppercase transition-all duration-200 whitespace-nowrap ${
                activeFilter === filter
                  ? 'bg-[#1b1c1a] text-white shadow-2xs'
                  : 'text-[#46464b] hover:text-[#1b1c1a]'
              }`}
            >
              {filter === 'all' ? `All (${contacts.length})` : filter}
            </button>
          ))}
        </div>
      </div>

      {/* Search Bar & Add Correspondent */}
      <div className="flex items-center gap-2 sm:gap-3">
        <div className="flex-1 flex items-center gap-3 bg-white border border-[#c6c6cb]/60 rounded-2xl px-3.5 sm:px-4 py-2.5 shadow-2xs min-w-0">
          <Search className="w-4 h-4 text-[#76777c] shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search correspondents by name or E.164 phone..."
            className="bg-transparent border-none outline-none w-full font-serif text-sm text-[#1b1c1a] placeholder:text-[#76777c] min-w-0"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="text-xs text-[#76777c] hover:text-[#1b1c1a] shrink-0"
            >
              Clear
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() => setShowAddModal(true)}
          className="flex items-center gap-1.5 px-3.5 sm:px-4 py-2.5 bg-[#ac3400] hover:bg-[#832600] active:scale-95 text-white font-mono text-xs font-bold uppercase rounded-2xl shadow-2xs transition shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span className="hidden sm:inline">Add Correspondent</span>
          <span className="sm:hidden">Add</span>
        </button>
      </div>

      {/* Contacts List */}
      <div className="bg-white border border-[#c6c6cb]/60 rounded-2xl shadow-2xs overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#c6c6cb]/40 bg-[#f5f3f0] flex items-center justify-between font-mono text-[11px] font-bold text-[#46464b] uppercase tracking-wider">
          <span>Correspondent ({filteredContacts.length})</span>
          <div className="hidden sm:flex items-center gap-8 mr-4">
            <span>Selected</span>
            <span>Auto-Reply</span>
            <span>Mode</span>
            <span>Settings</span>
          </div>
        </div>

        {loading ? (
          <div className="p-12 text-center font-serif text-sm text-[#76777c]">
            Loading correspondents registry...
          </div>
        ) : fetchError ? (
          <div className="p-12 text-center font-serif text-sm space-y-3">
            <p className="text-rose-600 font-semibold">{fetchError}</p>
            <button
              type="button"
              onClick={() => loadContacts(1)}
              className="px-4 py-2 rounded-xl bg-[#1b1c1a] text-white font-mono text-xs font-bold hover:bg-[#2c2d2a] transition"
            >
              Retry Sync
            </button>
          </div>
        ) : filteredContacts.length === 0 ? (
          <div className="p-12 text-center font-serif text-sm text-[#76777c]">
            No correspondents match your search criteria.
          </div>
        ) : (
          <div className="divide-y divide-[#c6c6cb]/30">
            {filteredContacts.map((c) => {
              const initial =
                (c.display_name || 'U')
                  .replace(/[^a-zA-Z0-9]/g, '')
                  .slice(0, 2)
                  .toUpperCase() || 'CP';
              const isItemActive = selectedContact?.id === c.id;

              return (
                <div
                  key={c.id}
                  onClick={() => openContactDossier(c)}
                  className={`p-4 hover:bg-[#f5f3f0]/70 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer ${
                    isItemActive && drawerOpen ? 'bg-[#efeeeb]/60' : ''
                  }`}
                >
                  {/* Left: Avatar & Name */}
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-2xl bg-[#1b1c1a] text-white flex items-center justify-center font-mono text-xs font-bold shadow-2xs shrink-0">
                      {initial}
                    </div>
                    <div className="min-w-0">
                      <h3 className="font-serif font-bold text-sm text-[#1b1c1a] flex items-center gap-2 truncate">
                        <span className="truncate">{c.display_name}</span>
                        {c.is_selected && <span className="w-1.5 h-1.5 rounded-full bg-[#ac3400] shrink-0"></span>}
                      </h3>
                      <p className="font-mono text-[11px] text-[#76777c] truncate">
                        {c.phone_e164 || 'No phone recorded'}
                      </p>
                    </div>
                  </div>

                  {/* Right: Controls */}
                  <div
                    className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-6 w-full sm:w-auto pt-1 sm:pt-0 border-t sm:border-t-0 border-[#c6c6cb]/20"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className="flex items-center gap-3 sm:gap-6">
                      {/* Selected Toggle */}
                      <div className="flex items-center gap-1.5">
                        <span className="sm:hidden font-mono text-[10px] text-[#76777c] uppercase">Sel</span>
                        <button
                          type="button"
                          aria-label={`Toggle selected for ${c.display_name}`}
                          onClick={(e) => handleToggleSelected(c, e)}
                          className={`w-9 h-5 rounded-full transition-colors relative shadow-inner ${
                            c.is_selected ? 'bg-[#ac3400]' : 'bg-[#c6c6cb]'
                          }`}
                        >
                          <div
                            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] left-[3px] shadow-sm ${
                              c.is_selected ? 'translate-x-4' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>

                      {/* Auto-Reply Toggle */}
                      <div className="flex items-center gap-1.5">
                        <span className="sm:hidden font-mono text-[10px] text-[#76777c] uppercase">Auto</span>
                        <button
                          type="button"
                          aria-label={`Toggle auto-reply for ${c.display_name}`}
                          onClick={(e) => handleToggleAutoReply(c, e)}
                          className={`w-9 h-5 rounded-full transition-colors relative shadow-inner ${
                            c.auto_reply_enabled ? 'bg-[#1b1c1a]' : 'bg-[#c6c6cb]'
                          }`}
                        >
                          <div
                            className={`w-3.5 h-3.5 rounded-full bg-white transition-transform absolute top-[3px] left-[3px] shadow-sm ${
                              c.auto_reply_enabled ? 'translate-x-4' : 'translate-x-0'
                            }`}
                          />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 sm:gap-4">
                      {/* Reply Mode Badge */}
                      <span
                        title={
                          c.reply_mode === 'automatic' && !c.phone_e164?.trim()
                            ? 'Phone number missing — add number to auto-send reliably'
                            : undefined
                        }
                        className={`font-mono text-[10px] font-bold px-2.5 py-0.5 rounded-full border uppercase ${
                          c.reply_mode === 'automatic'
                            ? c.phone_e164?.trim()
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-300'
                              : 'bg-rose-50 text-rose-800 border-rose-300'
                            : c.reply_mode === 'disabled'
                            ? 'bg-rose-50 text-rose-800 border-rose-300'
                            : 'bg-[#efeeeb] text-[#46464b] border-[#c6c6cb]/60'
                        }`}
                      >
                        {c.reply_mode === 'automatic' && !c.phone_e164?.trim()
                          ? 'automatic · no number'
                          : c.reply_mode || 'approval'}
                      </span>

                      {/* Open Dossier */}
                      <button
                        type="button"
                        onClick={() => openContactDossier(c)}
                        className="p-1.5 rounded-xl hover:bg-[#efeeeb] text-[#46464b] hover:text-[#1b1c1a] border border-[#c6c6cb]/40 transition"
                        title="Open Correspondent Dossier"
                        aria-label={`Open settings for ${c.display_name}`}
                      >
                        <Settings2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Reusable Correspondent Dossier Drawer */}
      <CorrespondentDossier
        contact={selectedContact}
        existingContacts={contacts}
        isOpen={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        onSaved={handleContactSaved}
      />

      {/* Reusable Add Correspondent Dialog */}
      <CorrespondentForm
        isOpen={showAddModal}
        existingContacts={contacts}
        onClose={() => setShowAddModal(false)}
        onCreated={handleContactCreated}
      />
    </div>
  );
};
