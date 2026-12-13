import React, { useEffect } from 'react';
import {
  X,
  Download,
  Smartphone,
  Monitor,
  ExternalLink,
  ShieldCheck,
} from 'lucide-react';

const DEFAULT_RELEASES_URL = 'https://github.com/THOUFIKUR/CHATPILOT-AI/releases/latest';

const ANDROID_APK_URL =
  (import.meta.env.VITE_ANDROID_APK_URL as string | undefined)?.trim() || DEFAULT_RELEASES_URL;

const WINDOWS_INSTALLER_URL =
  (import.meta.env.VITE_WINDOWS_INSTALLER_URL as string | undefined)?.trim() || DEFAULT_RELEASES_URL;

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
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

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

              <a
                href={ANDROID_APK_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#ac3400] hover:bg-[#8e2b00] text-white font-mono text-xs font-bold shadow-xs active:scale-[0.98] transition"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download APK</span>
                <ExternalLink className="w-3 h-3 opacity-80" />
              </a>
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

              <a
                href={WINDOWS_INSTALLER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-2 px-3.5 py-2.5 rounded-xl bg-[#1b1c1a] hover:bg-[#323330] text-white font-mono text-xs font-bold shadow-xs active:scale-[0.98] transition"
              >
                <Download className="w-3.5 h-3.5 text-[#ffb59d]" />
                <span>Download Installer</span>
                <ExternalLink className="w-3 h-3 opacity-80" />
              </a>
            </div>
          </div>

          <div className="pt-2 border-t border-[#c6c6cb]/50 flex items-center justify-between text-[11px] text-[#76777c]">
            <span className="font-mono">Official GitHub Releases</span>
            <a
              href={DEFAULT_RELEASES_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-mono font-bold text-[#ac3400] hover:underline"
            >
              <span>View all releases</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      </div>
    </div>
  );
};
