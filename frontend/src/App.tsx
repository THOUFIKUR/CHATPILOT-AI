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
import { api, API_BASE } from './lib/api';
import { setWindowsCompanionConfig } from './lib/windowsCompanion';
import {
  supabase,
  getDeviceIdentifier,
  clearUserSessionState,
  formatSupabaseUser,
  getUserInitials,
  setAndroidCompanionCredentials,
  getPendingReturnTo,
  isRelaySessionActive,
  type ChatPilotUser,
} from './lib/supabase';
import { initDeepLinkListener, isNativeApp } from './lib/authBrowser';
import {
  identifyUser,
  resetAnalytics,
  trackEvent,
  trackPageView,
} from './lib/analytics';
import { Menu, AlertTriangle, LogOut } from 'lucide-react';

export function App() {
  const isNativeRelay =
    typeof window !== 'undefined' &&
    !isNativeApp() &&
    (() => {
      const params = new URLSearchParams(window.location.search);
      const returnTo = params.get('return_to') || sessionStorage.getItem('chatpilot_return_to');
      return Boolean(returnTo && returnTo.startsWith('chatpilot://'));
    })();

  const [showSplash, setShowSplash] = useState(() => !isNativeRelay);
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<ChatPilotUser | null>(null);
  const [revocationMessage, setRevocationMessage] = useState<string | null>(null);
  const [oauthConflict, setOauthConflict] = useState<{
    activeDevice: { device_name: string; device_type: string; last_active_at?: string };
    pendingUser: ChatPilotUser;
  } | null>(null);
  const [oauthConflictLoading, setOauthConflictLoading] = useState(false);

  const [currentTab, setCurrentTab] = useState('overview');
  const [pendingCount, setPendingCount] = useState(0);
  const [isImporterOpen, setIsImporterOpen] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [upgradeLimitInfo, setUpgradeLimitInfo] = useState<QuotaLimitInfo | null>(null);
  const [isUpgradeModalOpen, setIsUpgradeModalOpen] = useState(false);
  const [isTutorialOpen, setIsTutorialOpen] = useState(false);
  const checkedTutorialForUserRef = useRef<string | null>(null);

  const lastUserIdRef = useRef<string | null>(null);
  const pairedUserIdRef = useRef<string | null>(null);
  const pairingInFlightRef = useRef<string | null>(null);
  const lastTrackedViewRef = useRef<string | null>(null);
  const lastOAuthLoginUserRef = useRef<string | null>(null);

  const resetForUserSwitch = useCallback((nextUserId: string) => {
    if (lastUserIdRef.current && lastUserIdRef.current !== nextUserId) {
      localStorage.removeItem('chatpilot_global_auto_reply');
      sessionStorage.clear();
      setCurrentTab('overview');
      setPendingCount(0);
      setIsImporterOpen(false);
      setIsMobileDrawerOpen(false);
    }
    lastUserIdRef.current = nextUserId;
  }, []);

  const clearAuthAndReset = useCallback((message?: string) => {
    pairedUserIdRef.current = null;
    lastUserIdRef.current = null;
    pairingInFlightRef.current = null;
    lastOAuthLoginUserRef.current = null;
    resetAnalytics();
    clearUserSessionState();
    setUser(null);
    setOauthConflict(null);
    setCurrentTab('overview');
    setPendingCount(0);
    setIsImporterOpen(false);
    setIsMobileDrawerOpen(false);
    if (message) {
      setRevocationMessage(message);
    }
  }, []);

  const pairDeviceForSession = useCallback(async (
    authedUser: ChatPilotUser,
    options?: { force?: boolean; skipIfAlreadyPaired?: boolean }
  ) => {
    if (!authedUser?.id) return false;

    if (options?.skipIfAlreadyPaired && pairedUserIdRef.current === authedUser.id) {
      setUser(authedUser);
      return true;
    }

    if (pairingInFlightRef.current === authedUser.id && !options?.force) {
      return true;
    }

    pairingInFlightRef.current = authedUser.id;
    const dev = getDeviceIdentifier();

    try {
      const pairRes = await api.pairDevice({
        device_identifier: dev.id,
        device_name: dev.name,
        device_type: dev.type,
        force: Boolean(options?.force),
        force_switch: Boolean(options?.force),
      });

      if (pairRes?.conflict) {
        setOauthConflict({
          activeDevice: pairRes.active_device || { device_name: 'Another Device', device_type: 'desktop' },
          pendingUser: authedUser,
        });
        return false;
      }

      const companionToken = pairRes?.companion_token || pairRes?.device_token;
      if (companionToken) {
        setAndroidCompanionCredentials(dev.id, companionToken, authedUser.name);
      }
      const accessToken = localStorage.getItem('chatpilot_access_token');
      if (companionToken || accessToken) {
        void setWindowsCompanionConfig({
          apiBaseUrl: API_BASE,
          deviceId: dev.id,
          deviceToken: companionToken || null,
          accessToken: accessToken || null,
        });
      }

      resetForUserSwitch(authedUser.id);
      pairedUserIdRef.current = authedUser.id;
      localStorage.setItem('chatpilot_user', JSON.stringify(authedUser));
      setUser(authedUser);
      setOauthConflict(null);
      setRevocationMessage(null);
      return true;
    } catch (err: any) {
      const msg = err?.message || '';
      if (msg === 'session_revoked_by_another_device' || msg.includes('401') || msg.toLowerCase().includes('unauthorized')) {
        supabase.auth.signOut().catch(() => {});
        clearAuthAndReset('Your session expired or was revoked. Please sign in again.');
        return false;
      }
      // If backend is temporarily unreachable during cold start, restore verified Supabase user
      console.warn('[App] /auth/pair-device note:', msg);
      resetForUserSwitch(authedUser.id);
      pairedUserIdRef.current = authedUser.id;
      localStorage.setItem('chatpilot_user', JSON.stringify(authedUser));
      setUser(authedUser);
      setOauthConflict(null);
      setRevocationMessage(null);
      return true;
    } finally {
      if (pairingInFlightRef.current === authedUser.id) {
        pairingInFlightRef.current = null;
      }
    }
  }, [clearAuthAndReset, resetForUserSwitch]);

  // Handle verified Supabase session restoration, deep links, auth state changes, and revocation
  useEffect(() => {
    const isBouncingToNative = () => {
      if (isNativeApp()) return false;
      return isRelaySessionActive() || Boolean(getPendingReturnTo());
    };

    // 0. Listen for native deep link auth callback (chatpilot://auth)
    const cleanupDeepLink = initDeepLinkListener(async (authedUser) => {
      console.log('[App] Session established via external browser deep link:', authedUser?.email);
      const formatted = formatSupabaseUser(authedUser);
      if (formatted?.id && lastOAuthLoginUserRef.current !== formatted.id) {
        lastOAuthLoginUserRef.current = formatted.id;
        trackEvent('auth_login_succeeded', {
          method: authedUser?.app_metadata?.provider || 'oauth',
        });
      }
      await pairDeviceForSession(formatted);
    });

    // 1. Restore & verify session authoritatively via Supabase Auth (never trust localStorage alone)
    supabase.auth.getSession().then(async ({ data: { session } }) => {
      if (session?.user && !isBouncingToNative()) {
        const u = formatSupabaseUser(session.user);
        localStorage.setItem('chatpilot_access_token', session.access_token);
        if (session.refresh_token) {
          localStorage.setItem('chatpilot_refresh_token', session.refresh_token);
        }
        await pairDeviceForSession(u, { skipIfAlreadyPaired: true });
      } else if (!session) {
        clearUserSessionState({ clearAndroid: false, preserveReturnTo: true });
        setUser(null);
      }
      setAuthReady(true);
    }).catch(() => {
      setAuthReady(true);
    });

    // 2. React to Supabase Auth state transitions
    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_OUT') {
        clearAuthAndReset();
        return;
      }

      if (session?.user) {
        if (isBouncingToNative()) {
          return;
        }
        localStorage.setItem('chatpilot_access_token', session.access_token);
        if (session.refresh_token) {
          localStorage.setItem('chatpilot_refresh_token', session.refresh_token);
        }
        const u = formatSupabaseUser(session.user);

        if (event === 'TOKEN_REFRESHED') {
          localStorage.setItem('chatpilot_user', JSON.stringify(u));
          setUser((prev) => (prev && prev.id === u.id ? u : prev));
        } else if (event === 'SIGNED_IN') {
          const provider = session.user.app_metadata?.provider;
          if (provider && provider !== 'email' && lastOAuthLoginUserRef.current !== u.id) {
            lastOAuthLoginUserRef.current = u.id;
            trackEvent('auth_login_succeeded', { method: provider });
          }
          await pairDeviceForSession(u, { skipIfAlreadyPaired: true });
        }
      }
    });

    const handleRevoked = (e: any) => {
      supabase.auth.signOut().catch(() => {});
      clearAuthAndReset(
        e.detail?.message || "Your account was signed in on another device. Please log in again to continue."
      );
    };

    window.addEventListener('chatpilot:session_revoked', handleRevoked);
    return () => {
      subscription.unsubscribe();
      window.removeEventListener('chatpilot:session_revoked', handleRevoked);
      cleanupDeepLink();
    };
  }, [clearAuthAndReset, pairDeviceForSession]);

  // Periodic heartbeat session validator (every 30 seconds)
  useEffect(() => {
    if (!user) return;

    const validateActiveSession = async () => {
      try {
        const dev = getDeviceIdentifier();
        const res = await api.validateSession({
          device_identifier: dev.id,
        });
        if (res && res.active === false) {
          supabase.auth.signOut().catch(() => {});
          clearAuthAndReset("Your account was signed in on another device. Please log in again to continue.");
          return;
        }
        const companionToken = res?.companion_token || res?.device_token;
        if (companionToken) {
          setAndroidCompanionCredentials(dev.id, companionToken, user?.name);
        }
      } catch {
        // If 401 session_revoked_by_another_device, api.ts dispatches chatpilot:session_revoked
      }
    };

    const interval = setInterval(validateActiveSession, 30000);
    return () => clearInterval(interval);
  }, [user, clearAuthAndReset]);

  useEffect(() => {
    if (user) {
      identifyUser(user.id);
      checkPending();
    }
  }, [user]);

  useEffect(() => {
    if (showSplash || !authReady || isNativeRelay) {
      return;
    }

    if (!user) {
      if (lastTrackedViewRef.current !== 'auth') {
        lastTrackedViewRef.current = 'auth';
        trackPageView('auth');
      }
      return;
    }

    const viewKey = `tab:${user.id}:${currentTab}`;
    if (lastTrackedViewRef.current !== viewKey) {
      lastTrackedViewRef.current = viewKey;
      trackPageView(currentTab);
      trackEvent('workspace_tab_viewed', { tab_id: currentTab });
    }
  }, [authReady, showSplash, isNativeRelay, user, currentTab]);

  useEffect(() => {
    const handleLimitReached = (e: any) => {
      setUpgradeLimitInfo(e?.detail || null);
      setIsUpgradeModalOpen(true);
    };
    window.addEventListener('chatpilot:limit_reached', handleLimitReached);
    return () => window.removeEventListener('chatpilot:limit_reached', handleLimitReached);
  }, []);

  useEffect(() => {
    if (!user?.id) {
      checkedTutorialForUserRef.current = null;
      return;
    }
    if (checkedTutorialForUserRef.current === user.id) return;
    checkedTutorialForUserRef.current = user.id;

    api.getSettings().then((st) => {
      if (st && !st.tutorial_completed && !st.tutorial_skipped) {
        setIsTutorialOpen(true);
      }
    }).catch(() => {});
  }, [user?.id]);

  const handleTutorialFinish = async (skipped: boolean) => {
    setIsTutorialOpen(false);
    try {
      const current = await api.getSettings();
      await api.updateSettings({
        ...(current || {}),
        tutorial_completed: !skipped,
        tutorial_skipped: skipped,
        tutorial_completed_at: !skipped ? new Date().toISOString() : (current?.tutorial_completed_at || null),
      });
    } catch {}
  };

  const checkPending = async () => {
    try {
      const data = await api.getReplies('pending');
      if (Array.isArray(data)) {
        setPendingCount(data.length);
      }
    } catch {
      // keep fallback
    }
  };

  const handleAuthenticated = (authedUser: ChatPilotUser, options?: { alreadyPaired?: boolean }) => {
    const normalized = formatSupabaseUser({
      id: authedUser.id,
      email: authedUser.email,
      user_metadata: { full_name: authedUser.name },
    });
    if (options?.alreadyPaired) {
      resetForUserSwitch(normalized.id);
      pairedUserIdRef.current = normalized.id;
      localStorage.setItem('chatpilot_user', JSON.stringify(normalized));
      setUser(normalized);
      setOauthConflict(null);
      setRevocationMessage(null);
      return;
    }
    pairDeviceForSession(normalized);
  };

  const handleConfirmOAuthSwitch = async () => {
    if (!oauthConflict) return;
    setOauthConflictLoading(true);
    try {
      await pairDeviceForSession(oauthConflict.pendingUser, { force: true });
    } finally {
      setOauthConflictLoading(false);
    }
  };

  const handleCancelOAuthSwitch = async () => {
    await supabase.auth.signOut().catch(() => {});
    clearAuthAndReset();
  };

  const handleLogout = async () => {
    trackEvent('auth_logout');
    try {
      const dev = getDeviceIdentifier();
      await api.logout({ device_identifier: dev.id });
    } catch {
      // ignore
    }
    try {
      await supabase.auth.signOut();
    } catch {
      // ignore
    }
    clearAuthAndReset();
  };

  // 1. Splash Screen (skip completely when relaying OAuth back to native app)
  if ((showSplash || !authReady) && !isNativeRelay) {
    return <SplashScreen onComplete={() => setShowSplash(false)} />;
  }

  // 2. Authentication Gate (Login / Register / OTP / Device Switch Modal)
  if (!user) {
    return (
      <>
        <AuthView
          onAuthenticated={handleAuthenticated}
          initialRevocationMessage={revocationMessage}
        />
        {oauthConflict && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-in fade-in duration-200">
            <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-md w-full p-6 space-y-5 shadow-2xl animate-in zoom-in-95 duration-200">
              <div className="flex items-center gap-3 text-amber-700">
                <div className="w-10 h-10 rounded-2xl bg-amber-100 flex items-center justify-center">
                  <AlertTriangle className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-serif text-lg font-bold text-[#1b1c1a]">Active Session Detected</h3>
                  <p className="text-xs text-[#76777c] font-sans">Single-device policy enforcement</p>
                </div>
              </div>

              <p className="text-xs text-[#46464b] leading-relaxed">
                Your account is currently active on <strong className="text-[#1b1c1a]">{oauthConflict.activeDevice.device_name}</strong> ({oauthConflict.activeDevice.device_type}).
                To protect your private WhatsApp messages, ChatPilot only allows one active device at a time.
              </p>

              <div className="p-3 bg-[#fbf9f6] rounded-xl border border-[#ede5dc] text-xs text-[#76777c] space-y-1 font-mono">
                <div>DEVICE: {oauthConflict.activeDevice.device_name}</div>
                <div>TYPE: {oauthConflict.activeDevice.device_type.toUpperCase()}</div>
                <div>STATUS: ACTIVE SESSION</div>
              </div>

              <div className="flex flex-col sm:flex-row gap-2 pt-2">
                <button
                  type="button"
                  onClick={handleCancelOAuthSwitch}
                  disabled={oauthConflictLoading}
                  className="flex-1 py-2.5 rounded-xl border border-[#c6c6cb] text-xs font-semibold text-[#46464b] hover:bg-[#f5f3f0] transition"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmOAuthSwitch}
                  disabled={oauthConflictLoading}
                  className="flex-1 py-2.5 rounded-xl bg-[#c84b1a] hover:bg-[#a3370b] text-white text-xs font-serif font-bold shadow-md transition flex items-center justify-center gap-1.5"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>{oauthConflictLoading ? 'Switching...' : 'Sign In Here (Switch)'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </>
    );
  }

  // 3. Authenticated Dashboard Views (keyed by user.id for complete state isolation on user switch)
  const renderContent = () => {
    switch (currentTab) {
      case 'overview':
        return <OverviewView onNavigate={(tab) => setCurrentTab(tab)} />;
      case 'assistant':
        return <AssistantChatView />;
      case 'reply-inbox':
        return <ReplyInboxView onUpdated={checkPending} />;
      case 'chats':
      case 'memory':
        return <ChatsView />;
      case 'groups':
        return <GroupsView user={user} />;
      case 'ai-providers':
        return <AiProvidersView user={user} />;
      case 'activity':
        return <ActivityView />;
      case 'dataset-audit':
        return <DatasetAuditView />;
      case 'premium':
        return <PremiumView />;
      case 'help-center':
        return <HelpCenterView />;
      case 'settings':
        return <SettingsView user={user} onLogout={handleLogout} onReplayTutorial={() => setIsTutorialOpen(true)} />;
      default:
        return <OverviewView onNavigate={(tab) => setCurrentTab(tab)} />;
    }
  };

  const userInitials = getUserInitials(user);
  const deviceInfo = getDeviceIdentifier();

  return (
    <div key={user?.id || 'anon'} className="flex flex-col md:flex-row h-screen bg-[#fbf9f6] text-[#1b1c1a] overflow-hidden font-sans">
      {/* Mobile Top App Bar (Curved, Stylish Safe Area Header) */}
      <header className="md:hidden flex flex-col justify-between px-4 pt-[max(env(safe-area-inset-top,0px),1.85rem)] pb-3 bg-[#fbf9f6]/95 backdrop-blur-md border-b border-[#c6c6cb]/50 shrink-0 z-20 shadow-2xs">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsMobileDrawerOpen(true)}
              className="p-2 rounded-xl border border-[#c6c6cb]/80 bg-white text-[#1b1c1a] hover:bg-[#efeeeb] active:scale-95 transition shadow-2xs"
              aria-label="Open Navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div>
              <div className="flex items-center gap-1.5">
                <span className="font-serif text-lg font-bold tracking-tight text-[#1b1c1a]">ChatPilot AI</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-600"></span>
                <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[#46464b]">
                  {deviceInfo.type === 'android' ? 'Mobile App' : 'Connected'}
                </span>
                <SecretIndicator compact={true} className="ml-1" />
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {pendingCount > 0 && (
              <button
                onClick={() => setCurrentTab('reply-inbox')}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#ac3400] text-white text-[11px] font-mono font-bold uppercase shadow-sm active:scale-95 transition"
              >
                <span>Pending:</span>
                <span className="bg-white text-[#ac3400] px-1.5 py-0.2 rounded-full text-[10px]">
                  {pendingCount}
                </span>
              </button>
            )}
            <button
              onClick={handleLogout}
              title={`Sign Out (${user.name || user.email})`}
              className="w-8 h-8 rounded-full bg-[#1b1c1a] text-white flex items-center justify-center font-serif text-xs font-bold shadow-2xs hover:bg-[#ac3400] transition active:scale-95"
            >
              {userInitials}
            </button>
          </div>
        </div>
      </header>

      {/* Curved Sidebar Navigation */}
      <Sidebar
        currentTab={currentTab}
        onSelectTab={setCurrentTab}
        pendingCount={pendingCount}
        onOpenImporter={() => setIsImporterOpen(true)}
        isOpenMobile={isMobileDrawerOpen}
        onCloseMobile={() => setIsMobileDrawerOpen(false)}
        onLogout={handleLogout}
        user={user}
      />

      {/* Main Responsive Workspace */}
      <main className="flex-1 overflow-y-auto bg-[#fbf9f6] relative">
        {renderContent()}
      </main>

      <ImporterModal
        isOpen={isImporterOpen}
        onClose={() => setIsImporterOpen(false)}
        onSuccess={() => checkPending()}
      />

      <UpgradeModal
        isOpen={isUpgradeModalOpen}
        onClose={() => setIsUpgradeModalOpen(false)}
        limitInfo={upgradeLimitInfo}
        onUpgraded={() => {
          setIsUpgradeModalOpen(false);
          setUpgradeLimitInfo(null);
        }}
      />

      <TutorialVideoModal
        isOpen={isTutorialOpen}
        mode="modal"
        onComplete={() => handleTutorialFinish(false)}
        onSkip={() => handleTutorialFinish(true)}
        onClose={() => setIsTutorialOpen(false)}
      />
    </div>
  );
}

export default App;
