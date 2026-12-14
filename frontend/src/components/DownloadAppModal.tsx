import React, { useEffect, useState } from 'react';
import {
  X,
  Download,
  Smartphone,
  Monitor,
  ShieldCheck,
  Loader2,
  AlertCircle,
} from 'lucide-react';

const DEFAULT_ANDROID_DOWNLOAD_URL =
  'https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/android/chatpilot-android-latest.apk';

const DEFAULT_WINDOWS_DOWNLOAD_URL =
  'https://bxtqwqarxddrnkshwezg.supabase.co/storage/v1/object/public/chatpilot-downloads/windows/chatpilot-windows-latest.exe';

const ANDROID_APK_URL =
  (import.meta.env.VITE_ANDROID_DOWNLOAD_URL as string | undefined)?.trim() ||
  DEFAULT_ANDROID_DOWNLOAD_URL;

const WINDOWS_INSTALLER_URL =
  (import.meta.env.VITE_WINDOWS_DOWNLOAD_URL as string | undefined)?.trim() ||
  DEFAULT_WINDOWS_DOWNLOAD_URL;

type PlatformKey = 'android' | 'windows';

function buildDirectDownloadUrl(url: string, filename: string): string {
  // Supabase Storage public object URLs support ?download=<filename> so browsers
  // receive Content-Disposition: attachment even across origins.
  if (url.includes('/storage/v1/object/') && !url.includes('download=')) {
    const separator = url.includes('?') ? '&' : '?';
    return `${url}${separator}download=${encodeURIComponent(filename)}`;
  }
  return url;
}

interface DownloadAppModalProps {
  isOpen: boolean;
  onClose: () => void;
}

interface DownloadAppButtonProps {
  onClick: () => void;
  label?: string;
  className?: string;
  title?: string;
}

export const DownloadAppButton: React.FC<DownloadAppButtonProps> = ({
  onClick,
  label = 'Download App',
  className = '',
  title = 'Download Android APK or Windows Desktop App',
}) => {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className={`px-3 py-1.5 rounded-full bg-[#f5f3f0] hover:bg-[#efeeeb] border border-[#c6c6cb] font-mono text-[10px] font-bold flex items-center gap-1.5 text-[#1b1c1a] active:scale-95 transition shrink-0 ${className}`}
    >
      <Download className="w-3 h-3 text-[#ac3400]" />
      <span>{label}</span>
    </button>
  );
};

export const DownloadAppModal: React.FC<DownloadAppModalProps> = ({ isOpen, onClose }) => {
  const [downloadingPlatform, setDownloadingPlatform] = useState<PlatformKey | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setDownloadingPlatform(null);
      setDownloadError(null);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const handleDownload = async (
    platform: PlatformKey,
    url: string,
    filename: string,
    label: string
  ) => {
    if (downloadingPlatform) return;
    setDownloadingPlatform(platform);
    setDownloadError(null);

    try {
      const response = await fetch(url, { method: 'HEAD' });
      if (!response.ok) {
        throw new Error(
          `${label} build is currently unavailable (HTTP ${response.status}). Please try again later.`
        );
      }

      const directUrl = buildDirectDownloadUrl(url, filename);
      const link = document.createElement('a');
      link.href = directUrl;
      link.download = filename;
      link.rel = 'noopener noreferrer';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (err) {
      const message =
        err instanceof Error && err.message
          ? err.message
          : `Unable to download ${label} build. Please check your connection and try again.`;
      setDownloadError(
        message === 'Failed to fetch'
          ? `Unable to reach the download server for ${label}. Please check your connection and try again.`
          : message
      );
    } finally {
      setDownloadingPlatform(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 overflow-y-auto"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="download-app-modal-title"
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[#fbf9f6] border border-[#c6c6cb] shadow-2xl overflow-hidden text-[#1b1c1a] font-sans"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-[#1b1c1a] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white/10 flex items-center justify-center">
              <Download className="w-4 h-4 text-[#ffb59d]" />
            </div>
            <div>
              <h2 id="download-app-modal-title" className="font-serif text-lg font-bold leading-tight">
                Download ChatPilot Apps
              </h2>
              <p className="font-mono text-[10px] text-white/70 uppercase tracking-wider">
                Android Companion &amp; Windows Desktop
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition"
            aria-label="Close download modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {/* Android Companion Card */}
            <div className="rounded-xl bg-white border border-[#c6c6cb]/80 p-4 flex flex-col justify-between space-y-4 shadow-2xs">
              <div className="space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#ffdbd0]/70 text-[#ac3400] flex items-center justify-center shrink-0">
                    <Smartphone className="w-4.5 h-4.5" />
                  </div>
                  <div>
                    <h3 className="font-serif text-sm font-bold text-[#1b1c1a] leading-snug">
                      Android Companion (APK)
                    </h3>
                    <span className="font-mono text-[10px] text-[#76777c] uppercase">
                      Mobile Listener
                    </span>
                  </div>
                </div>

                <ul className="space-y-1.5 text-xs text-[#46464b] pt-1">
                  <li className="flex items-start gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#ac3400] shrink-0 mt-0.5" />
                    <span>Enable <strong>Install unknown apps</strong> when prompted by Android.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#ac3400] shrink-0 mt-0.5" />
                    <span>Grant <strong>Notification Access</strong> after opening to sync chats.</span>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={() =>
                  handleDownload(
                    'android',
                    ANDROID_APK_URL,
                    'chatpilot-android-latest.apk',
                    'Android APK'
                  )
                }
                disabled={downloadingPlatform !== null}
                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#ac3400] hover:bg-[#8e2b00] disabled:opacity-60 disabled:cursor-not-allowed text-white font-mono text-xs font-bold shadow-xs active:scale-[0.98] transition cursor-pointer"
              >
                {downloadingPlatform === 'android' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Starting Download...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5" />
                    <span>Download APK</span>
                  </>
                )}
              </button>
            </div>

            {/* Windows Desktop Card */}
            <div className="rounded-xl bg-white border border-[#c6c6cb]/80 p-4 flex flex-col justify-between space-y-4 shadow-2xs">
              <div className="space-y-2.5">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-[#efeeeb] text-[#1b1c1a] flex items-center justify-center shrink-0">
                    <Monitor className="w-4.5 h-4.5" />
                  </div>
                  <div>
                    <h3 className="font-serif text-sm font-bold text-[#1b1c1a] leading-snug">
                      Windows Desktop App
                    </h3>
                    <span className="font-mono text-[10px] text-[#76777c] uppercase">
                      Windows 11 x64
                    </span>
                  </div>
                </div>

                <ul className="space-y-1.5 text-xs text-[#46464b] pt-1">
                  <li className="flex items-start gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#1b1c1a] shrink-0 mt-0.5" />
                    <span>Native <strong>Windows 11 x64</strong> installer package.</span>
                  </li>
                  <li className="flex items-start gap-2">
                    <ShieldCheck className="w-3.5 h-3.5 text-[#1b1c1a] shrink-0 mt-0.5" />
                    <span>Run the installer and sign in with your ChatPilot account.</span>
                  </li>
                </ul>
              </div>

              <button
                type="button"
                onClick={() =>
                  handleDownload(
                    'windows',
                    WINDOWS_INSTALLER_URL,
                    'chatpilot-windows-latest.exe',
                    'Windows Installer'
                  )
                }
                disabled={downloadingPlatform !== null}
                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#1b1c1a] hover:bg-[#323330] disabled:opacity-60 disabled:cursor-not-allowed text-white font-mono text-xs font-bold shadow-xs active:scale-[0.98] transition cursor-pointer"
              >
                {downloadingPlatform === 'windows' ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 text-[#ffb59d] animate-spin" />
                    <span>Starting Download...</span>
                  </>
                ) : (
                  <>
                    <Download className="w-3.5 h-3.5 text-[#ffb59d]" />
                    <span>Download Installer</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {downloadError && (
            <div
              role="alert"
              className="rounded-xl bg-[#ffdad6]/60 border border-[#ba1a1a]/30 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#93000a]"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1">{downloadError}</span>
              <button
                type="button"
                onClick={() => setDownloadError(null)}
                className="text-[#93000a]/70 hover:text-[#93000a] transition"
                aria-label="Dismiss download error"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <div className="pt-2 border-t border-[#c6c6cb]/50 flex items-center justify-between text-[11px] text-[#76777c]">
            <span className="font-mono">Direct Official Builds • v0.1.0</span>
          </div>
        </div>
      </div>
    </div>
  );
};
