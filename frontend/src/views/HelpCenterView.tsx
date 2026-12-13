import React, { useState, useMemo } from 'react';
import {
  BookOpen,
  Smartphone,
  BellRing,
  Users,
  Cpu,
  Inbox,
  Sparkles,
  Search,
  CheckCircle2,
  ChevronRight,
  ShieldCheck,
  AlertCircle,
  PlayCircle,
} from 'lucide-react';
import { TutorialVideoModal } from '../components/TutorialVideoModal';

interface GuideSection {
  id: string;
  title: string;
  badge: string;
  summary: string;
  icon: React.ComponentType<{ className?: string }>;
  steps: { title: string; detail: string }[];
  tip: string;
}

const SETUP_GUIDES: GuideSection[] = [
  {
    id: 'mobile-companion',
    title: 'Mobile Companion',
    badge: 'ANDROID BRIDGE',
    summary: 'Pair your Android device to securely bridge WhatsApp notifications to your single active ChatPilot session.',
    icon: Smartphone,
    steps: [
      {
        title: 'Install & Sign In on Android',
        detail: 'Open the ChatPilot AI Android app and sign in with your verified account. Only one active device session is permitted at a time.',
      },
      {
        title: 'Confirm Device Pairing',
        detail: 'Navigate to Settings → Companion to verify that Companion Pairing shows PAIRED and your device name appears under Single Active Device Session.',
      },
      {
        title: 'Disable Battery Restrictions',
        detail: 'Open App Info → Battery Saver and select "No restrictions" (and enable Autostart on HyperOS/MIUI) so the background bridge stays awake.',
      },
      {
        title: 'Run Safe Pipeline Test',
        detail: 'Use "Run Safe Pipeline Test (No WhatsApp Send)" in Settings → Companion to confirm end-to-end cloud connectivity without sending any real message.',
      },
    ],
    tip: 'If you switch between Desktop and Android, ChatPilot prompts to transfer your exclusive active session cleanly.',
  },
  {
    id: 'notification-access',
    title: 'Notification Access',
    badge: 'PERMISSIONS',
    summary: 'Grant Notification Access and keep WhatsApp previews visible so ChatPilot can read incoming messages and dispatch replies.',
    icon: BellRing,
    steps: [
      {
        title: 'Enable Notification Access',
        detail: 'Go to Android Settings → Apps → Special app access → Notification access, and toggle ON "ChatPilot AI Notification Service".',
      },
      {
        title: 'Allow App Notifications (Android 13+)',
        detail: 'In App Info → Notifications, ensure "Allow notifications" is turned ON so the foreground service stays healthy.',
      },
      {
        title: 'Keep WhatsApp Previews Visible',
        detail: 'Ensure WhatsApp chats you want automated are unmuted and message previews are not hidden on the lock screen.',
      },
      {
        title: 'Use Auto-Heal if Listener Sleeps',
        detail: 'If Listener Service shows DISCONNECTED in Settings → Companion, tap "Auto-Heal & Reset Notification Engine" to rebind instantly.',
      },
    ],
    tip: 'ChatPilot enforces a 90-second hash-lock duplicate check so repeated system notifications never trigger double replies.',
  },
  {
    id: 'contacts-dossier',
    title: 'Contacts & Dossier',
    badge: 'CORRESPONDENTS',
    summary: 'Manage authorized contacts like Alex Rivera (+14155550142), E.164 phone normalization, cognitive memory, and per-contact reply rules.',
    icon: Users,
    steps: [
      {
        title: 'Add a Correspondent',
        detail: 'Click "Add Correspondent" in Chats, enter a display name (e.g., Alex Rivera), pick the country dialing code, and enter the phone number (e.g., +14155550142).',
      },
      {
        title: 'Verify E.164 & Duplicate Warnings',
        detail: 'ChatPilot normalizes numbers to E.164 automatically. If two contacts share a name like Maya Lin, confirm they are distinct people instead of merging.',
      },
      {
        title: 'Configure Reply Behavior & Language',
        detail: 'Inside the Correspondent Dossier, choose Automatic, Approval, or Disabled mode, set the dispatch delay (1s–5s), and pick Auto, English, Tanglish, Tamil, or Custom language.',
      },
      {
        title: 'Add Cognitive Memory & Safety Rules',
        detail: 'Save key facts (e.g., Maya Lin prefers concise morning updates) and set safety eligibility or reply restrictions per correspondent.',
      },
    ],
    tip: 'Start new contacts in Approval mode first so you can review drafts in Reply Inbox before switching them to Automatic.',
  },
  {
    id: 'ai-providers',
    title: 'AI Providers',
    badge: 'MODELS & FAILOVER',
    summary: 'Select your primary model across Groq, Gemini, or OpenRouter with automatic rate-limit failover.',
    icon: Cpu,
    steps: [
      {
        title: 'Choose Your Global Active Model',
        detail: 'Open Settings → General and select from Groq (Qwen 3.8-27b), Gemini (Flash Lite Latest), OpenRouter (DeepSeek Chat), or Llama 3.3 70B.',
      },
      {
        title: 'Understand Automatic Failover',
        detail: 'If your primary provider hits a token cap or HTTP 429 rate limit, ChatPilot automatically routes the request to the next healthy provider.',
      },
      {
        title: 'Test Provider Health',
        detail: 'Visit AI Providers in the sidebar to inspect provider status, latency, and run a diagnostic test prompt.',
      },
    ],
    tip: 'Groq Qwen 3.8-27b offers ~0.8s responses for fast everyday replies, while Gemini Flash Lite handles 1M-token context.',
  },
  {
    id: 'reply-inbox',
    title: 'Reply Inbox',
    badge: 'HUMAN-IN-THE-LOOP',
    summary: 'Review, edit, regenerate, or approve AI-generated reply drafts before they are transmitted to WhatsApp.',
    icon: Inbox,
    steps: [
      {
        title: 'Inspect Pending Drafts',
        detail: 'Messages from correspondents in Approval mode appear in Reply Inbox with the incoming message from Alex Rivera or Maya Lin and the proposed draft.',
      },
      {
        title: 'Edit or Regenerate',
        detail: 'Tweak wording inline before sending, or click Regenerate to ask the AI for a fresh phrasing using your latest memory notes.',
      },
      {
        title: 'Approve or Reject',
        detail: 'Click Approve to dispatch the reply via your paired device after the configured delay, or Reject to discard the draft safely.',
      },
    ],
    tip: 'Even when Master Auto-Reply Gate is ON, contacts set to Approval mode always wait for your confirmation.',
  },
  {
    id: 'free-vs-premium',
    title: 'Free vs Premium',
    badge: 'PLANS & QUOTAS',
    summary: 'Understand Free tier limits, timezone-based midnight resets, grandfathering rules, and Premium upgrades.',
    icon: Sparkles,
    steps: [
      {
        title: 'Free Plan Allowance',
        detail: 'Free accounts include up to 3 Contacts, 1 Group, and 10 successful AI-generated replies per day.',
      },
      {
        title: 'Daily Midnight Reset & Timezone',
        detail: 'Your 10 daily AI replies reset at 00:00 in your configured timezone (set in Settings → General). Failed generations or retries never double-charge your quota.',
      },
      {
        title: 'Existing Data Grandfathering',
        detail: 'If you already have more than 3 contacts or 1 group, ChatPilot never deletes or hides them—limits apply only when creating new ones.',
      },
      {
        title: 'Upgrade to Premium',
        detail: 'Upgrade anytime from the Premium view for unlimited contacts, unlimited groups, and unlimited daily AI replies.',
      },
    ],
    tip: 'Check Settings → General to make sure your quota reset timezone matches your local city.',
  },
];

export const HelpCenterView: React.FC = () => {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGuideId, setSelectedGuideId] = useState<string>(SETUP_GUIDES[0].id);

  const filteredGuides = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return SETUP_GUIDES;
    return SETUP_GUIDES.filter(
      (g) =>
        g.title.toLowerCase().includes(q) ||
        g.badge.toLowerCase().includes(q) ||
        g.summary.toLowerCase().includes(q) ||
        g.steps.some((s) => s.title.toLowerCase().includes(q) || s.detail.toLowerCase().includes(q))
    );
  }, [searchQuery]);

  const activeGuide = useMemo(() => {
    return (
      filteredGuides.find((g) => g.id === selectedGuideId) ||
      filteredGuides[0] ||
      SETUP_GUIDES[0]
    );
  }, [filteredGuides, selectedGuideId]);

  const ActiveIcon = activeGuide.icon;

  return (
    <div className="flex flex-col w-full min-h-screen bg-[#fbf9f6] text-[#1b1c1a] p-4 md:p-8 space-y-6">
      {/* Masthead Header */}
      <div className="pb-4 border-b border-[#c6c6cb]/60 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 font-mono text-[10px] text-[#ac3400] uppercase font-bold tracking-widest mb-1">
            <span className="w-2.5 h-2.5 rounded-full bg-[#ac3400]" />
            <span>DOCUMENTATION // WALKTHROUGH & SETUP GUIDES</span>
          </div>
          <h1 className="font-serif text-2xl md:text-3xl font-bold tracking-tight text-[#1b1c1a]">
            Help Center & Video Walkthrough
          </h1>
          <p className="font-serif text-xs md:text-sm text-[#46464b] mt-1">
            Watch the 110-second interactive tour or browse step-by-step setup guides for every ChatPilot workflow.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-[#76777c] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search guides (e.g. Alex Rivera, quota)..."
            className="w-full pl-9 pr-3 py-2 bg-white border border-[#c6c6cb] rounded-xl font-sans text-xs text-[#1b1c1a] placeholder:text-[#76777c] focus:outline-none focus:border-[#ac3400]"
          />
        </div>
      </div>

      {/* Embedded Tutorial Video Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PlayCircle className="w-4 h-4 text-[#ac3400]" />
            <h2 className="font-serif font-bold text-lg text-[#1b1c1a]">
              Welcome & Getting Started Walkthrough
            </h2>
          </div>
          <span className="font-mono text-[10px] font-bold px-2.5 py-1 rounded-full bg-[#efeeeb] text-[#46464b] border border-[#c6c6cb]/60">
            9 SCENES · 1:50
          </span>
        </div>

        <TutorialVideoModal mode="inline" />
      </section>

      {/* Setup Guides Grid */}
      <section className="space-y-4">
        <div className="flex items-center gap-2">
          <BookOpen className="w-4 h-4 text-[#ac3400]" />
          <h2 className="font-serif font-bold text-lg text-[#1b1c1a]">Setup & Operator Guides</h2>
        </div>

        {filteredGuides.length === 0 ? (
          <div className="bg-white border border-[#c6c6cb]/60 rounded-2xl p-8 text-center space-y-2">
            <AlertCircle className="w-6 h-6 text-[#ac3400] mx-auto" />
            <p className="font-serif font-bold text-base text-[#1b1c1a]">No matching guides found</p>
            <p className="font-sans text-xs text-[#46464b]">
              Try searching for "Companion", "Notification", "Contacts", "AI", "Inbox", or "Premium".
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Guide Selector List */}
            <div className="lg:col-span-4 space-y-2.5">
              {filteredGuides.map((guide) => {
                const Icon = guide.icon;
                const isSelected = guide.id === activeGuide.id;
                return (
                  <button
                    key={guide.id}
                    type="button"
                    onClick={() => setSelectedGuideId(guide.id)}
                    className={`w-full text-left p-4 rounded-2xl border transition flex items-start justify-between gap-3 ${
                      isSelected
                        ? 'bg-white border-[#ac3400] ring-1 ring-[#ac3400] shadow-xs'
                        : 'bg-[#efeeeb]/70 border-[#c6c6cb]/60 hover:bg-white hover:border-[#1b1c1a]'
                    }`}
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                          isSelected ? 'bg-[#ac3400] text-white' : 'bg-white text-[#1b1c1a] border border-[#c6c6cb]/60'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <span className="font-mono text-[9px] font-bold uppercase tracking-wider text-[#76777c] block">
                          {guide.badge}
                        </span>
                        <h3 className="font-serif font-bold text-sm text-[#1b1c1a]">{guide.title}</h3>
                        <p className="font-sans text-xs text-[#46464b] line-clamp-2 mt-0.5">{guide.summary}</p>
                      </div>
                    </div>
                    <ChevronRight
                      className={`w-4 h-4 shrink-0 mt-1 ${isSelected ? 'text-[#ac3400]' : 'text-[#76777c]'}`}
                    />
                  </button>
                );
              })}
            </div>

            {/* Active Guide Detail Panel */}
            <div className="lg:col-span-8 bg-white border border-[#c6c6cb]/60 rounded-2xl p-5 md:p-6 shadow-2xs space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#c6c6cb]/40">
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-[#1b1c1a] text-white flex items-center justify-center shrink-0">
                    <ActiveIcon className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-mono text-[10px] font-bold uppercase tracking-wider text-[#ac3400]">
                      {activeGuide.badge}
                    </span>
                    <h3 className="font-serif font-bold text-xl text-[#1b1c1a]">{activeGuide.title}</h3>
                  </div>
                </div>
                <span className="self-start sm:self-auto px-3 py-1 rounded-full bg-[#efeeeb] font-mono text-[10px] font-bold text-[#46464b]">
                  {activeGuide.steps.length} STEPS
                </span>
              </div>

              <p className="font-serif text-sm text-[#46464b] leading-relaxed">{activeGuide.summary}</p>

              <div className="space-y-3">
                {activeGuide.steps.map((step, idx) => (
                  <div
                    key={step.title}
                    className="p-4 rounded-xl bg-[#fbf9f6] border border-[#c6c6cb]/60 flex items-start gap-3"
                  >
                    <div className="w-6 h-6 rounded-full bg-[#1b1c1a] text-white font-mono text-xs font-bold flex items-center justify-center shrink-0 mt-0.5">
                      {idx + 1}
                    </div>
                    <div className="space-y-1">
                      <h4 className="font-serif font-bold text-sm text-[#1b1c1a]">{step.title}</h4>
                      <p className="font-sans text-xs text-[#46464b] leading-relaxed">{step.detail}</p>
                    </div>
                  </div>
                ))}
              </div>

              <div className="p-4 rounded-xl bg-[#fff9f7] border border-[#ffb59d] flex items-start gap-3">
                <ShieldCheck className="w-4 h-4 text-[#ac3400] shrink-0 mt-0.5" />
                <div className="space-y-0.5">
                  <span className="font-mono text-[10px] font-bold uppercase text-[#ac3400] block">
                    OPERATOR PRO TIP
                  </span>
                  <p className="font-sans text-xs text-[#1b1c1a] leading-relaxed">{activeGuide.tip}</p>
                </div>
              </div>

              {/* Fictional Example Reference */}
              <div className="p-3.5 rounded-xl bg-[#f5f3f0] border border-[#c6c6cb]/50 flex items-center justify-between flex-wrap gap-2 font-mono text-[11px] text-[#46464b]">
                <span className="flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                  <span>Sample Correspondent: Alex Rivera (+14155550142) · Maya Lin</span>
                </span>
                <span className="text-[10px] text-[#76777c]">ZERO-PII DOCUMENTATION</span>
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

export default HelpCenterView;
