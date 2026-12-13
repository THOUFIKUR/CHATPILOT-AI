import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Maximize2,
  Minimize2,
  Captions,
  SkipForward,
  CheckCircle2,
  X,
  ShieldCheck,
  Smartphone,
  Users,
  Brain,
  Cpu,
  Inbox,
  Sparkles,
  Rocket,
  BellRing,
  BatteryCharging,
  ArrowRight,
  Clock,
  Sliders,
} from 'lucide-react';

export interface TutorialVideoModalProps {
  isOpen?: boolean;
  mode?: 'modal' | 'inline';
  videoUrl?: string;
  onComplete?: () => void | Promise<void>;
  onSkip?: () => void | Promise<void>;
  onClose?: () => void;
}

interface TutorialScene {
  id: number;
  title: string;
  subtitle: string;
  startSec: number;
  endSec: number;
  badge: string;
}

interface CaptionCue {
  startSec: number;
  endSec: number;
  text: string;
}

const TOTAL_DURATION_SEC = 110;
const VTT_URL = '/tutorial/welcome-captions.vtt';

const SCENES: TutorialScene[] = [
  { id: 1, title: 'Welcome to ChatPilot AI', subtitle: 'Privacy-first WhatsApp automation', startSec: 0, endSec: 10, badge: '01 · INTRO' },
  { id: 2, title: 'Master Auto-Reply Gate', subtitle: 'Failsafe pause & 2s dispatch delay', startSec: 10, endSec: 22, badge: '02 · SAFETY' },
  { id: 3, title: 'Mobile Companion', subtitle: 'Notification Access & battery setup', startSec: 22, endSec: 35, badge: '03 · ANDROID' },
  { id: 4, title: 'Contacts & Dossier', subtitle: 'E.164 normalization & per-contact rules', startSec: 35, endSec: 48, badge: '04 · CONTACTS' },
  { id: 5, title: 'Cognitive Memory & Style', subtitle: 'Personalized tone for every thread', startSec: 48, endSec: 62, badge: '05 · MEMORY' },
  { id: 6, title: 'AI Providers & Failover', subtitle: 'Groq, Gemini & OpenRouter resilience', startSec: 62, endSec: 74, badge: '06 · MODELS' },
  { id: 7, title: 'Reply Inbox & Approval', subtitle: 'Review, edit & approve AI drafts', startSec: 74, endSec: 86, badge: '07 · INBOX' },
  { id: 8, title: 'Free Plan & Premium', subtitle: '3 contacts · 1 group · 10 replies/day', startSec: 86, endSec: 98, badge: '08 · PLANS' },
  { id: 9, title: "You're Ready to Pilot", subtitle: 'Help Center & Settings replay anytime', startSec: 98, endSec: 110, badge: '09 · LAUNCH' },
];

const FALLBACK_CUES: CaptionCue[] = [
  { startSec: 0, endSec: 5, text: 'Welcome to ChatPilot AI — your privacy-first WhatsApp automation companion.' },
  { startSec: 5, endSec: 10, text: "Let's take a quick tour to get your workspace and mobile bridge ready in under two minutes." },
  { startSec: 10, endSec: 16, text: 'Scene 2: Master Auto-Reply Gate. By default, automatic replies start paused for your safety.' },
  { startSec: 16, endSec: 22, text: "Toggle the Master Gate when you're ready, and rely on the 2-second dispatch delay before any message sends." },
  { startSec: 22, endSec: 28.5, text: 'Scene 3: Mobile Companion. Pair your Android companion app to bridge live WhatsApp notifications securely.' },
  { startSec: 28.5, endSec: 35, text: 'Enable Notification Access and set Battery Saver to No Restrictions so background capture never sleeps.' },
  { startSec: 35, endSec: 41.5, text: 'Scene 4: Contacts & Correspondent Dossier. Add contacts like Alex Rivera at +14155550142 with E.164 normalization.' },
  { startSec: 41.5, endSec: 48, text: 'Configure per-contact reply modes, language preferences, and custom instructions inside each Dossier.' },
  { startSec: 48, endSec: 55, text: 'Scene 5: Cognitive Memory & Persona. Save key facts and tone rules so replies to Maya Lin sound like you.' },
  { startSec: 55, endSec: 62, text: 'Whether you prefer concise English, Tanglish, or warm professional replies, ChatPilot adapts per correspondent.' },
  { startSec: 62, endSec: 68, text: 'Scene 6: AI Providers & Failover. Pick Groq, Gemini, or OpenRouter as your active model.' },
  { startSec: 68, endSec: 74, text: 'If one provider hits a rate limit, automatic failover switches to a healthy model without dropping messages.' },
  { startSec: 74, endSec: 80, text: 'Scene 7: Reply Inbox & Approval Mode. Prefer to review first? Keep contacts in Approval mode.' },
  { startSec: 80, endSec: 86, text: 'Edit, regenerate, or approve AI-drafted replies in the Reply Inbox before anything reaches WhatsApp.' },
  { startSec: 86, endSec: 92, text: 'Scene 8: Free Plan & Premium. Start free with 3 contacts, 1 group, and 10 AI replies per day.' },
  { startSec: 92, endSec: 98, text: 'Daily quotas reset at midnight in your chosen timezone, and you can upgrade anytime for unlimited scale.' },
  { startSec: 98, endSec: 104, text: "Scene 9: You're Ready to Pilot. Open the Help Center anytime for step-by-step setup guides." },
  { startSec: 104, endSec: 110, text: 'Or replay this walkthrough from Settings → General whenever you need a refresher. Happy piloting!' },
];

function parseVttTimestamp(ts: string): number {
  const clean = ts.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return 0;
}

function parseWebVtt(raw: string): CaptionCue[] {
  const blocks = raw.replace(/\r\n/g, '\n').split(/\n\n+/);
  const cues: CaptionCue[] = [];
  for (const block of blocks) {
    const lines = block.trim().split('\n').filter(Boolean);
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const [startStr, endStr] = lines[arrowIdx].split('-->').map((s) => s.trim().split(' ')[0]);
    const text = lines.slice(arrowIdx + 1).join(' ').trim();
    if (text) {
      cues.push({
        startSec: parseVttTimestamp(startStr),
        endSec: parseVttTimestamp(endStr),
        text,
      });
    }
  }
  return cues;
}

function formatTime(sec: number): string {
  const clamped = Math.max(0, Math.min(TOTAL_DURATION_SEC, Math.floor(sec)));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export const TutorialVideoModal: React.FC<TutorialVideoModalProps> = ({
  isOpen = true,
  mode = 'modal',
  videoUrl,
  onComplete,
  onSkip,
  onClose,
}) => {
  const configuredVideoUrl = useMemo(() => {
    const fromProp = (videoUrl || '').trim();
    const fromEnv = ((import.meta as any).env?.VITE_TUTORIAL_VIDEO_URL || '').trim();
    return fromProp || fromEnv;
  }, [videoUrl]);

  const hasExternalVideo = Boolean(configuredVideoUrl);

  const [isPlaying, setIsPlaying] = useState(mode === 'modal');
  const [currentTime, setCurrentTime] = useState(0);
  const [captionsEnabled, setCaptionsEnabled] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [cues, setCues] = useState<CaptionCue[]>(FALLBACK_CUES);
  const [hasFinished, setHasFinished] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const lastTickRef = useRef<number | null>(null);

  // Load WebVTT cues for interactive walkthrough sync
  useEffect(() => {
    let active = true;
    fetch(VTT_URL)
      .then((res) => (res.ok ? res.text() : ''))
      .then((text) => {
        if (!active || !text) return;
        const parsed = parseWebVtt(text);
        if (parsed.length > 0) setCues(parsed);
      })
      .catch(() => {
        // Keep FALLBACK_CUES silently
      });
    return () => {
      active = false;
    };
  }, []);

  // Reset timeline when modal opens
  useEffect(() => {
    if (mode === 'modal' && isOpen) {
      setCurrentTime(0);
      setHasFinished(false);
      setIsPlaying(true);
    }
  }, [mode, isOpen]);

  // Interactive 110s timeline timer (when no external MP4 URL is configured)
  useEffect(() => {
    if (hasExternalVideo || !isPlaying) {
      lastTickRef.current = null;
      return;
    }
    if (mode === 'modal' && !isOpen) return;

    lastTickRef.current = performance.now();
    const interval = window.setInterval(() => {
      const now = performance.now();
      const delta = lastTickRef.current ? (now - lastTickRef.current) / 1000 : 0.1;
      lastTickRef.current = now;

      setCurrentTime((prev) => {
        const next = prev + delta;
        if (next >= TOTAL_DURATION_SEC) {
          setIsPlaying(false);
          setHasFinished(true);
          return TOTAL_DURATION_SEC;
        }
        return next;
      });
    }, 100);

    return () => window.clearInterval(interval);
  }, [hasExternalVideo, isPlaying, mode, isOpen]);

  // Sync fullscreen state
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const currentScene = useMemo(() => {
    return (
      SCENES.find((s) => currentTime >= s.startSec && currentTime < s.endSec) ||
      SCENES[SCENES.length - 1]
    );
  }, [currentTime]);

  const activeCue = useMemo(() => {
    return cues.find((c) => currentTime >= c.startSec && currentTime <= c.endSec) || null;
  }, [cues, currentTime]);

  const togglePlay = useCallback(() => {
    if (hasExternalVideo && videoRef.current) {
      if (videoRef.current.paused) {
        videoRef.current.play().catch(() => {});
        setIsPlaying(true);
      } else {
        videoRef.current.pause();
        setIsPlaying(false);
      }
      return;
    }
    if (currentTime >= TOTAL_DURATION_SEC) {
      setCurrentTime(0);
      setHasFinished(false);
      setIsPlaying(true);
      return;
    }
    setIsPlaying((p) => !p);
  }, [hasExternalVideo, currentTime]);

  const seekTo = useCallback(
    (sec: number) => {
      const clamped = Math.max(0, Math.min(TOTAL_DURATION_SEC, sec));
      setCurrentTime(clamped);
      setHasFinished(clamped >= TOTAL_DURATION_SEC);
      if (hasExternalVideo && videoRef.current) {
        videoRef.current.currentTime = clamped;
      }
    },
    [hasExternalVideo]
  );

  const handleReplay = useCallback(() => {
    setHasFinished(false);
    seekTo(0);
    setIsPlaying(true);
    if (hasExternalVideo && videoRef.current) {
      videoRef.current.currentTime = 0;
      videoRef.current.play().catch(() => {});
    }
  }, [hasExternalVideo, seekTo]);

  const handleToggleFullscreen = useCallback(async () => {
    const el = playerContainerRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Fullscreen not supported in some embedded webviews
    }
  }, []);

  const handleComplete = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await onComplete?.();
      onClose?.();
    } finally {
      setSubmitting(false);
    }
  }, [onComplete, onClose, submitting]);

  const handleSkip = useCallback(async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      if (onSkip) {
        await onSkip();
      } else {
        await onComplete?.();
      }
      onClose?.();
    } finally {
      setSubmitting(false);
    }
  }, [onSkip, onComplete, onClose, submitting]);

  // Keyboard shortcuts in modal mode
  useEffect(() => {
    if (mode !== 'modal' || !isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleSkip();
      } else if (e.key === ' ' && (e.target as HTMLElement)?.tagName !== 'BUTTON') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight') {
        seekTo(currentTime + 5);
      } else if (e.key === 'ArrowLeft') {
        seekTo(currentTime - 5);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, isOpen, handleSkip, togglePlay, seekTo, currentTime]);

  if (mode === 'modal' && !isOpen) {
    return null;
  }

  const progressPct = Math.min(100, Math.max(0, (currentTime / TOTAL_DURATION_SEC) * 100));
  const sceneElapsed = Math.max(0, currentTime - currentScene.startSec);

  const renderAnimatedScene = () => {
    switch (currentScene.id) {
      case 1:
        return (
          <div className="flex flex-col items-center justify-center text-center h-full px-4 md:px-10 gap-3 md:gap-4">
            <div className="w-14 h-14 md:w-16 md:h-16 rounded-2xl bg-[#ac3400] text-white flex items-center justify-center shadow-lg animate-pulse">
              <Sparkles className="w-7 h-7 md:w-8 md:h-8" />
            </div>
            <div className="space-y-1.5">
              <span className="inline-block px-2.5 py-0.5 rounded-full bg-white/10 border border-white/15 font-mono text-[10px] tracking-widest uppercase text-[#ffb59d]">
                CHATPILOT AI · GETTING STARTED
              </span>
              <h3 className="font-serif text-xl sm:text-2xl md:text-3xl font-bold text-white tracking-tight">
                Your Privacy-First WhatsApp Copilot
              </h3>
              <p className="font-sans text-xs sm:text-sm text-[#d6d3cd] max-w-md mx-auto">
                Automated, context-aware replies that respect your tone, contacts, and safety boundaries.
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {['E.164 Contacts', 'Approval Mode', 'Multi-Model Failover'].map((tag) => (
                <span
                  key={tag}
                  className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 font-mono text-[10px] text-[#efeeeb]"
                >
                  {tag}
                </span>
              ))}
            </div>
          </div>
        );

      case 2: {
        const armed = sceneElapsed > 4.5;
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-4">
            <div className="w-full max-w-md bg-[#242523] border border-white/15 rounded-2xl p-4 md:p-5 space-y-3 shadow-xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <ShieldCheck className={`w-5 h-5 ${armed ? 'text-emerald-400' : 'text-[#ffb59d]'}`} />
                  <span className="font-serif font-bold text-sm md:text-base text-white">
                    Master Auto-Reply Gate
                  </span>
                </div>
                <div
                  className={`w-12 h-6 rounded-full p-0.5 transition-colors duration-500 ${
                    armed ? 'bg-[#ac3400]' : 'bg-[#46464b]'
                  }`}
                >
                  <div
                    className={`w-5 h-5 rounded-full bg-white transition-transform duration-500 ${
                      armed ? 'translate-x-6' : 'translate-x-0'
                    }`}
                  />
                </div>
              </div>
              <div className="p-3 rounded-xl bg-black/40 border border-white/10 font-mono text-[11px] flex items-center justify-between">
                <span className="text-[#c6c6cb]">STATUS:</span>
                <span className={`font-bold ${armed ? 'text-emerald-400' : 'text-amber-300'}`}>
                  {armed ? 'ARMED // ACTIVE' : 'PAUSED BY DEFAULT'}
                </span>
              </div>
              <div className="flex items-center justify-between text-[11px] font-mono text-[#d6d3cd]">
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-[#ffb59d]" />
                  DISPATCH DELAY
                </span>
                <span className="px-2 py-0.5 rounded bg-white/10 text-white font-bold">2s DEFAULT</span>
              </div>
            </div>
          </div>
        );
      }

      case 3:
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="w-full max-w-sm bg-[#242523] border border-white/15 rounded-2xl p-4 space-y-2.5 shadow-xl">
              <div className="flex items-center justify-between pb-2 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-[#ffb59d]" />
                  <span className="font-serif font-bold text-sm text-white">Android Companion Bridge</span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-bold">
                  PAIRED
                </span>
              </div>
              {[
                { icon: BellRing, label: 'Notification Access', status: 'ENABLED' },
                { icon: BatteryCharging, label: 'Battery Saver', status: 'NO RESTRICTIONS' },
                { icon: ShieldCheck, label: 'Listener Service', status: 'CONNECTED' },
              ].map((row) => (
                <div
                  key={row.label}
                  className="flex items-center justify-between p-2.5 rounded-xl bg-black/30 border border-white/10 font-mono text-[11px]"
                >
                  <span className="flex items-center gap-2 text-[#efeeeb]">
                    <row.icon className="w-3.5 h-3.5 text-[#ffb59d]" />
                    {row.label}
                  </span>
                  <span className="text-emerald-400 font-bold">{row.status}</span>
                </div>
              ))}
            </div>
          </div>
        );

      case 4:
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="w-full max-w-md bg-[#242523] border border-white/15 rounded-2xl p-4 md:p-5 space-y-3 shadow-xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-[#ac3400] text-white font-serif font-bold flex items-center justify-center">
                    AR
                  </div>
                  <div>
                    <p className="font-serif font-bold text-sm md:text-base text-white">Alex Rivera</p>
                    <p className="font-mono text-[11px] text-[#ffb59d]">+14155550142 · E.164 VERIFIED</p>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-bold">
                  ELIGIBLE
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2 font-mono text-[10px]">
                <div className="p-2.5 rounded-xl bg-black/35 border border-white/10">
                  <span className="text-[#a0a0a6] block">REPLY MODE</span>
                  <span className="text-white font-bold">AUTOMATIC · 2s</span>
                </div>
                <div className="p-2.5 rounded-xl bg-black/35 border border-white/10">
                  <span className="text-[#a0a0a6] block">LANGUAGE</span>
                  <span className="text-white font-bold">ENGLISH / AUTO</span>
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-black/35 border border-white/10 font-sans text-xs text-[#d6d3cd]">
                <span className="font-mono text-[10px] text-[#ffb59d] block mb-0.5">CUSTOM INSTRUCTIONS</span>
                “Keep replies friendly and concise; confirm meeting times clearly.”
              </div>
            </div>
          </div>
        );

      case 5:
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="w-full max-w-md bg-[#242523] border border-white/15 rounded-2xl p-4 md:p-5 space-y-3 shadow-xl">
              <div className="flex items-center justify-between pb-2 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <Brain className="w-4 h-4 text-[#ffb59d]" />
                  <span className="font-serif font-bold text-sm text-white">Cognitive Memory · Maya Lin</span>
                </div>
                <span className="font-mono text-[10px] text-[#d6d3cd]">PERSONA SYNCED</span>
              </div>
              <div className="space-y-2">
                {[
                  { k: 'preferred_tone', v: 'Warm, concise morning check-ins', conf: '96%' },
                  { k: 'schedule_note', v: 'Design standup weekdays at 10:00 AM', conf: '92%' },
                  { k: 'language_mix', v: 'English with casual sign-offs', conf: '98%' },
                ].map((mem) => (
                  <div
                    key={mem.k}
                    className="p-2.5 rounded-xl bg-black/35 border border-white/10 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono text-[10px] text-[#ffb59d] block">{mem.k}</span>
                      <span className="font-sans text-xs text-white truncate block">{mem.v}</span>
                    </div>
                    <span className="shrink-0 px-2 py-0.5 rounded bg-white/10 font-mono text-[10px] text-emerald-300 font-bold">
                      {mem.conf}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        );

      case 6: {
        const failoverActive = sceneElapsed > 5;
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="w-full max-w-md bg-[#242523] border border-white/15 rounded-2xl p-4 md:p-5 space-y-2.5 shadow-xl">
              <div className="flex items-center justify-between pb-2 border-b border-white/10">
                <div className="flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-[#ffb59d]" />
                  <span className="font-serif font-bold text-sm text-white">AI Provider Failover</span>
                </div>
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 font-mono text-[10px] font-bold">
                  AUTO-FAILOVER ON
                </span>
              </div>
              {[
                { name: 'Groq · Qwen 3.8-27b', status: failoverActive ? 'RATE LIMIT (429)' : 'PRIMARY ACTIVE', ok: !failoverActive },
                { name: 'Gemini · Flash Lite', status: failoverActive ? 'FAILOVER ACTIVE' : 'STANDBY READY', ok: true },
                { name: 'OpenRouter · DeepSeek', status: 'STANDBY READY', ok: true },
              ].map((p) => (
                <div
                  key={p.name}
                  className={`p-2.5 rounded-xl border font-mono text-[11px] flex items-center justify-between ${
                    p.status.includes('ACTIVE')
                      ? 'bg-[#ac3400]/25 border-[#ac3400] text-white'
                      : 'bg-black/30 border-white/10 text-[#d6d3cd]'
                  }`}
                >
                  <span>{p.name}</span>
                  <span className={`font-bold text-[10px] ${p.ok ? 'text-emerald-300' : 'text-amber-300'}`}>
                    {p.status}
                  </span>
                </div>
              ))}
            </div>
          </div>
        );
      }

      case 7:
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="w-full max-w-md bg-[#242523] border border-white/15 rounded-2xl p-4 md:p-5 space-y-3 shadow-xl">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Inbox className="w-4 h-4 text-[#ffb59d]" />
                  <span className="font-serif font-bold text-sm text-white">Reply Inbox · Approval Draft</span>
                </div>
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 font-mono text-[10px] font-bold">
                  PENDING REVIEW
                </span>
              </div>
              <div className="p-3 rounded-xl bg-black/35 border border-white/10 space-y-1.5 text-left">
                <p className="font-mono text-[10px] text-[#a0a0a6]">TO: Alex Rivera (+14155550142)</p>
                <p className="font-sans text-xs sm:text-sm text-white">
                  “Hey Alex! Yes, 2:30 PM works great for me. I'll share the updated deck right before we hop on.”
                </p>
              </div>
              <div className="flex items-center gap-2 font-mono text-[10px] font-bold">
                <span className="flex-1 py-2 rounded-lg bg-[#ac3400] text-white text-center">APPROVE & SEND</span>
                <span className="px-3 py-2 rounded-lg bg-white/10 text-white text-center">EDIT</span>
                <span className="px-3 py-2 rounded-lg bg-white/10 text-[#d6d3cd] text-center">REGENERATE</span>
              </div>
            </div>
          </div>
        );

      case 8:
        return (
          <div className="flex flex-col items-center justify-center h-full px-4 md:px-10 gap-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 w-full max-w-lg">
              <div className="bg-[#242523] border border-white/15 rounded-2xl p-4 space-y-2">
                <span className="font-mono text-[10px] text-[#a0a0a6] uppercase">FREE PLAN</span>
                <p className="font-serif text-lg font-bold text-white">Starter Tier</p>
                <ul className="font-mono text-[11px] text-[#d6d3cd] space-y-1">
                  <li>• 3 Authorized Contacts</li>
                  <li>• 1 Managed Group</li>
                  <li>• 10 AI Replies / Day</li>
                </ul>
              </div>
              <div className="bg-[#ac3400]/20 border border-[#ac3400] rounded-2xl p-4 space-y-2">
                <span className="font-mono text-[10px] text-[#ffb59d] uppercase">PREMIUM TIER</span>
                <p className="font-serif text-lg font-bold text-white">Unlimited Pilot</p>
                <ul className="font-mono text-[11px] text-white space-y-1">
                  <li>• Unlimited Contacts</li>
                  <li>• Unlimited Groups</li>
                  <li>• Unlimited AI Replies</li>
                </ul>
              </div>
            </div>
            <span className="font-mono text-[10px] text-[#d6d3cd]">
              Daily quota resets at midnight in your configured Settings timezone.
            </span>
          </div>
        );

      default:
        return (
          <div className="flex flex-col items-center justify-center text-center h-full px-4 md:px-10 gap-3">
            <div className="w-14 h-14 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 flex items-center justify-center">
              <Rocket className="w-7 h-7" />
            </div>
            <h3 className="font-serif text-xl sm:text-2xl font-bold text-white">You're Ready to Pilot</h3>
            <p className="font-sans text-xs sm:text-sm text-[#d6d3cd] max-w-md">
              Explore step-by-step setup guides in the Help Center or replay this walkthrough anytime from Settings → General.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1 font-mono text-[10px] text-emerald-300">
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" /> Help Center Ready
              </span>
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center gap-1">
                <Sliders className="w-3 h-3" /> Settings Replay Saved
              </span>
            </div>
          </div>
        );
    }
  };

  const playerContent = (
    <div
      ref={playerContainerRef}
      className={`bg-[#181917] text-white rounded-2xl border border-[#c6c6cb]/30 overflow-hidden shadow-2xl flex flex-col ${
        isFullscreen ? 'w-screen h-screen rounded-none' : 'w-full'
      }`}
    >
      {/* Top Bar */}
      <div className="px-4 py-2.5 bg-[#1b1c1a] border-b border-white/10 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <span className="px-2 py-0.5 rounded bg-[#ac3400] font-mono text-[10px] font-bold tracking-wider uppercase shrink-0">
            {currentScene.badge}
          </span>
          <div className="truncate">
            <span className="font-serif font-bold text-xs sm:text-sm text-white">{currentScene.title}</span>
            <span className="hidden sm:inline font-mono text-[11px] text-[#a0a0a6] ml-2">
              — {currentScene.subtitle}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono text-[11px] text-[#d6d3cd] mr-1">
            {formatTime(currentTime)} / {formatTime(TOTAL_DURATION_SEC)}
          </span>
          {mode === 'modal' && (
            <button
              type="button"
              onClick={handleSkip}
              disabled={submitting}
              aria-label="Close tutorial"
              className="p-1.5 rounded-lg text-[#d6d3cd] hover:text-white hover:bg-white/10 transition"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Responsive Stage: 9:16 on mobile portrait, 16:9 on desktop/tablet */}
      <div className="relative w-full aspect-[9/16] sm:aspect-video max-h-[64vh] bg-gradient-to-br from-[#1b1c1a] via-[#1f201d] to-[#2a1a14] overflow-hidden">
        {hasExternalVideo ? (
          <video
            ref={videoRef}
            src={configuredVideoUrl}
            className="w-full h-full object-contain bg-black"
            playsInline
            onTimeUpdate={(e) => {
              const t = e.currentTarget.currentTime;
              setCurrentTime(t);
              if (e.currentTarget.ended) {
                setIsPlaying(false);
                setHasFinished(true);
              }
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
          >
            <track kind="captions" src={VTT_URL} srcLang="en" label="English" default />
          </video>
        ) : (
          renderAnimatedScene()
        )}

        {/* Live WebVTT / Synced Captions Overlay */}
        {captionsEnabled && activeCue && (
          <div className="absolute bottom-3 left-3 right-3 flex justify-center pointer-events-none">
            <div className="max-w-2xl px-3.5 py-2 rounded-xl bg-black/80 backdrop-blur-sm border border-white/15 text-center shadow-lg">
              <p className="font-sans text-xs sm:text-sm text-white leading-snug">{activeCue.text}</p>
            </div>
          </div>
        )}

        {/* Tap to Play/Pause overlay button when paused */}
        {!isPlaying && !hasExternalVideo && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="Play walkthrough"
            className="absolute top-3 right-3 px-3 py-1.5 rounded-full bg-black/70 hover:bg-[#ac3400] border border-white/20 text-white font-mono text-[10px] font-bold uppercase flex items-center gap-1.5 transition"
          >
            <Play className="w-3 h-3 fill-current" />
            <span>{currentTime >= TOTAL_DURATION_SEC ? 'Replay' : 'Paused'}</span>
          </button>
        )}
      </div>

      {/* Timeline Scrubbing Bar + Scene Markers */}
      <div className="px-4 pt-3 pb-2 bg-[#1b1c1a] border-t border-white/10 space-y-2">
        <div className="relative flex items-center">
          <input
            type="range"
            min={0}
            max={TOTAL_DURATION_SEC}
            step={0.5}
            value={currentTime}
            aria-label="Seek tutorial timeline"
            onChange={(e) => seekTo(parseFloat(e.target.value))}
            className="w-full h-1.5 bg-white/15 rounded-lg appearance-none cursor-pointer accent-[#ac3400]"
            style={{
              background: `linear-gradient(to right, #ac3400 ${progressPct}%, rgba(255,255,255,0.18) ${progressPct}%)`,
            }}
          />
        </div>

        {/* Scene Marker Pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {SCENES.map((scene) => {
            const active = scene.id === currentScene.id;
            return (
              <button
                key={scene.id}
                type="button"
                onClick={() => seekTo(scene.startSec)}
                className={`shrink-0 px-2 py-1 rounded-lg font-mono text-[10px] font-bold transition border ${
                  active
                    ? 'bg-[#ac3400] text-white border-[#ac3400]'
                    : 'bg-white/5 text-[#c6c6cb] border-white/10 hover:bg-white/10 hover:text-white'
                }`}
                title={`${scene.title} (${formatTime(scene.startSec)})`}
              >
                {scene.id}. {scene.title.split(' ')[0]}
              </button>
            );
          })}
        </div>

        {/* Controls & Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlay}
              className="px-3 py-1.5 rounded-xl bg-white text-[#1b1c1a] hover:bg-[#efeeeb] font-mono text-xs font-bold uppercase flex items-center gap-1.5 transition"
            >
              {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5 fill-current" />}
              <span>{isPlaying ? 'Pause' : hasFinished ? 'Replay' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={handleReplay}
              className="px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white font-mono text-xs font-bold uppercase flex items-center gap-1.5 transition"
              title="Replay Tutorial"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Replay Tutorial</span>
            </button>

            <button
              type="button"
              onClick={() => setCaptionsEnabled((c) => !c)}
              className={`px-2.5 py-1.5 rounded-xl font-mono text-xs font-bold uppercase flex items-center gap-1.5 border transition ${
                captionsEnabled
                  ? 'bg-[#ac3400]/25 border-[#ac3400] text-white'
                  : 'bg-white/5 border-white/15 text-[#c6c6cb]'
              }`}
              title="Toggle Captions"
            >
              <Captions className="w-3.5 h-3.5" />
              <span>CC</span>
            </button>

            <button
              type="button"
              onClick={handleToggleFullscreen}
              className="p-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-white transition"
              title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
              aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            {mode === 'modal' && (
              <button
                type="button"
                onClick={handleSkip}
                disabled={submitting}
                className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/15 text-[#efeeeb] font-mono text-xs font-bold uppercase flex items-center gap-1.5 transition"
              >
                <SkipForward className="w-3.5 h-3.5" />
                <span>Skip Tutorial</span>
              </button>
            )}

            {(mode === 'modal' || onComplete) && (
              <button
                type="button"
                onClick={handleComplete}
                disabled={submitting}
                className="px-4 py-1.5 rounded-xl bg-[#ac3400] hover:bg-[#8f2b00] text-white font-mono text-xs font-bold uppercase flex items-center gap-1.5 transition shadow-sm"
              >
                <span>{submitting ? 'Saving...' : 'Continue'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (mode === 'inline') {
    return playerContent;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-3 sm:p-6 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label="ChatPilot AI Getting Started Tutorial"
    >
      <div className="w-full max-w-4xl my-auto">{playerContent}</div>
    </div>
  );
};

export default TutorialVideoModal;
