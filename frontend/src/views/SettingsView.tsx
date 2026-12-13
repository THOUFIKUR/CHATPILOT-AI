import React, { useState, useEffect } from 'react';
import { 
  Settings as SettingsIcon, 
  Smartphone, 
  ShieldCheck, 
  Check, 
  Lock, 
  Unlock, 
  Radio, 
  AlertTriangle,
  RefreshCw,
  User,
  Key,
  LogOut,
  Monitor,
  PlayCircle,
  Globe
} from 'lucide-react';
import { api, API_BASE, fetchApi } from '../lib/api';
import { track } from '../lib/analytics';
import { TutorialVideoModal } from '../components/TutorialVideoModal';
import {
  supabase,
  getDeviceIdentifier,
  clearUserSessionState,
  getFreshAccessToken,
  getUserInitials,
  type ChatPilotUser,
} from '../lib/supabase';

interface SettingsViewProps {
  user?: ChatPilotUser | null;
  onLogout?: () => void;
  onReplayTutorial?: () => void;
}

const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Paris',
  'Asia/Dubai',
  'Asia/Riyadh',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

export const SettingsView: React.FC<SettingsViewProps> = ({ user, onLogout, onReplayTutorial }) => {
  const [activeTab, setActiveTab] = useState<'general' | 'account' | 'companion'>('general');
  const [autoReply, setAutoReply] = useState(false);
  const [replyDelay, setReplyDelay] = useState(2);
  const [language, setLanguage] = useState('Tanglish / English');
  const [accountSafetyStatus, setAccountSafetyStatus] = useState('nominal');
  const [timezone, setTimezone] = useState<string>(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
    } catch {
      return 'Asia/Kolkata';
    }
  });
  const [rawSettings, setRawSettings] = useState<Record<string, any>>({});
  const [showTutorialModal, setShowTutorialModal] = useState(false);
  const [timezoneSaving, setTimezoneSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [activeDevice, setActiveDevice] = useState<any>(null);
  const [androidDiag, setAndroidDiag] = useState<any>(null);
 ...[truncated]