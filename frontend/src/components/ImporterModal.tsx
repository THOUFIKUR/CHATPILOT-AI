import React, { useState, useEffect } from 'react';
import { X, UploadCloud, CheckCircle2, AlertCircle, FileText, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { track } from '../lib/analytics';

interface ImporterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: () => void;
}

export const ImporterModal: React.FC<ImporterModalProps> = ({ isOpen, onClose, onSuccess }) => {
  const [preview, setPreview] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [userSender, setUserSender] = useState('');
  const [contactName, setContactName] = useState('');
  const [result, setResult] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setPreview(null);
      setResult(null);
      setUserSender('');
      setContactName('');
      setError(null);
      setLoading(false);
      setImporting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const selected = e.target.files?.[0];
    if (!selected) return;
    setLoading(true);
    setPreview(null);
    setResult(null);
    setError(null);

    const formData = new FormData();
    formData.append('file', selected);

    try {
      const data = await api.previewImport(formData);
      setPreview(data);
      const senders = Object.keys(data.senders || {});
      if (senders.length > 0) {
        setUserSender(senders[0]);
        setContactName(senders[1] || senders[0]);
      }
    } catch (err: any) {
      setError(err?.message || 'Error reading file');
    } finally {
      setLoading(false);
    }
  };

  const handleExecuteImport = async () => {
    if (!preview || !userSender || !contactName) return;
    setImporting(true);
    setError(null);
    track('chatpilot_corpus_import_started');
    try {
      const res = await api.exe...[truncated]