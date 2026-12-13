import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Sidebar } from './components/Sidebar';
import { OverviewView } from './views/OverviewView';
import { AssistantChatView } from './views/AssistantChatView';
import { DatasetAuditView } from './views/DatasetAuditView';
import { ChatsView } from './views/ChatsView';
import { GroupsView } from './views/GroupsView';
import { AiProvidersView } from './views/AiProvidersView';
import { ReplyInboxView } from './views/ReplyInboxView';
import { ActivityView } from './views/ActivityView';
import { SettingsView } from './views/SettingsView';
import { PremiumView } from './views/PremiumView';
import { HelpCenterView } from './views/HelpCenterView';
import { AuthView } from './views/AuthView';
import { SplashScreen } from './components/SplashScreen';
import { ImporterModal } from './components/ImporterModal';
import { SecretIndicator } from './components/SecretIndicator';
import { UpgradeModal, type QuotaLimitInfo } from './components/UpgradeModal';
import { TutorialVideoModal } from './components/TutorialVideoModal';
import { api } from './lib/api';
import {
  supabase,
  getDeviceIdentifier,
  clearUserSessionState,
  formatSupabaseUser,
  getUserInitials,
  setAndroidCompanionCredentials,
  type ChatPilotUser,
} from './lib/supabase';
import { initDeepLinkListener, isNativeApp } from './lib/authBrowser';
import { Menu, AlertTriangle, LogOut } from 'lucide-react';
import { identifyUser, resetAnalytics, track } from './lib/analytics';

export function App() {
  const [showSplash, setShowSplash] = useState(true);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<ChatPilotUser | null>(null);
  const [revocationMessage, setRevocationMessage] = useState<string | null>(null);
  const [oauthConflict, setOauthConflict] = useState<{
    activeDevice: { device_name: string; device_type: string; last_active_at?: string };
    pendingUser: ChatPilotUser;
  } | null>(null);
...[truncated]