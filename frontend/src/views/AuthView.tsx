import React, { useState, useRef, useEffect } from 'react';
import {
  Lock,
  Mail,
  User,
  Phone,
  Eye,
  EyeOff,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  Smartphone,
  Monitor,
  LogOut,
  Sparkles,
  Zap,
  Layers,
  LayoutGrid,
  KeyRound,
  Check,
  Send
} from 'lucide-react';
import { api } from '../lib/api';
import {
  supabase,
  getDeviceIdentifier,
  formatSupabaseUser,
  setAndroidCompanionCredentials,
  type ChatPilotUser,
} from '../lib/supabase';
import { MobileWelcomeView } from './MobileWelcomeView';
import { getAuthWebUrl, isNativeApp, openAuthInSystemBrowser } from '../lib/authBrowser';
import { track } from '../lib/analytics';

interface AuthViewProps {
  onAuthenticated: (user: ChatPilotUser, options?: { alreadyPaired?: boolean }) => void;
  initialRevocationMessage?: string | null;
}

function formatFriendlyAuthError(rawMsg: string): { message: string; isUnverified: boolean } {
  const lower = rawMsg.toLowerCase();
  if (lower.includes('email not confirmed') || lower.includes('unverified') || lower.includes('confirm your email')) {
    return {
      message: 'Your email address is not verified yet. Please check your inbox or resend the verification email.',
      isUnverified: true,
    };
  }
  if (lower.includes('access_denied') || lower.includes('cancel') || lower.includes('user denied')) {
    return {
      message: 'Sign-in was cancelled. You can try again whenever you are ready.',
      isUnverified: false,
    };
  }
  if (lower.includes('expired') || lower.includes('invalid_grant') || lower.includes('otp_expired')) {
    return {
      message: 'Your authentication link or session has expired. Please request a new one.',
      isUnverified: false,
    };
  }
  if (lower.includes('invalid login credentials') || lower.includes('invalid credentials')) {
    return {
      message: 'Invalid email or password. Please verify your credentials.',
      isUnverified: false,
    };
  }
  return { message: rawMsg, isUnverified: false ...[truncated]ation</em> ➔ <em>Providers</em>.</li>
                <li>Find <strong>{oauthBlockedModal.provider}</strong> and toggle it <strong>ON</strong>.</li>
                <li>Enter your Client ID and Client Secret from your {oauthBlockedModal.provider} Developer Console.</li>
                <li>Set the authorized OAuth Redirect URI to the address below:</li>
              </ol>

              <div className="p-3 bg-[#fbf9f6] border border-[#ede5dc] rounded-xl flex items-center justify-between gap-2 font-mono text-[11px] text-[#1b1c1a]">
                <span className="truncate">{oauthBlockedModal.callbackUrl}</span>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(oauthBlockedModal.callbackUrl);
                    setSuccessMsg('Callback URL copied to clipboard!');
                    setTimeout(() => setSuccessMsg(null), 3000);
                  }}
                  className="px-2.5 py-1 bg-white hover:bg-[#ede5dc] border border-[#c6c6cb] rounded-lg text-xs font-sans font-semibold transition shrink-0"
                >
                  Copy URL
                </button>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="button"
                onClick={() => setOauthBlockedModal(null)}
                className="w-full py-2.5 rounded-xl bg-[#1b1c1a] hover:bg-[#2c2d2a] text-white text-xs font-serif font-bold transition"
              >
                I Understand
              </button>
            </div>
          </div>
        </div>
      )}
      {conflictModal?.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 animate-in fade-in duration-200">
          <div className="bg-white border border-[#c6c6cb] rounded-3xl max-w-md w-full p-6 space-y-5 shadow-2xl animate-in zoom-in-95 duration-200">
            <div className="flex items-cent...[truncated]