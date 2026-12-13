import React, { useState, useEffect, useCallback } from 'react';
import {
  Sparkles,
  Check,
  ShieldCheck,
  Clock,
  CreditCard,
  AlertCircle,
  Loader2,
  RefreshCw,
  Users,
  Radio,
  MessageSquare,
  Globe,
  XCircle,
} from 'lucide-react';
import { fetchApi } from '../lib/api';
import { UpgradeModal } from '../components/UpgradeModal';

interface QuotaMetric {
  used: number;
  limit: number | null;
  remaining: number | null;
  grandfathered?: boolean;
  reset_at_iso?: string;
}

interface PaymentEvent {
  id: string;
  provider: string;
  order_id?: string | null;
  payment_id?: string | null;
  amount_paise: number;
  currency: string;
  status: string;
  metadata?: Record<string, any>;
  created_at: string;
}

interface BillingStatus {
  plan_tier: 'free' | 'premium';
  is_premium: boolean;
  timezone: string;
  usage_date: string;
  reset_at_iso: string;
  contacts: QuotaMetric;
  groups: QuotaMetric;
  daily_replies: QuotaMetric;
  subscription: {
    plan_tier: 'free' | 'premium';
    status: 'active' | 'cancelled' | 'past_due';
    billing_cycle: 'monthly' | 'yearly';
    timezone: string;
    razorpay_order_id?: string | null;
    razorpay_payment_id?: string | null;
    payment_method_summary?: string | null;
    last_payment_status?: string | null;
    current_period_start?: string | null;
    current_period_end?: string | null;
    cancel_at_period_end?: boolean;
  };
  pricing?: {
    currency: string;
    monthly_paise: number;
    yearly_paise: number;
    monthly_display: string;
    yearly_display: string;
  };
  payment_events: PaymentEvent[];
  sandbox_mode: boolean;
}

const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'Asia/Riyadh',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
  'UTC',
];

export const PremiumView: React.FC = () => {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('monthly');
  const [timezoneInput, setTimezoneInput] = useState('Asia/Kolkata');
  const [savingTz, setSavingTz] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isUpgradeOpen, setIsUpgradeOpen] = useState(false);

  const loadBillingStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data: BillingStatus = await fetchApi('/billing/status');
      setStatus(data);
      setTimezoneInput(data.timezone || 'Asia/Kolkata');
      if (data.subscription?.billing_cycle === 'yearly' || data.subscription?.billing_cycle === 'monthly') {
        setBillingCycle(data.subscription.billing_cycle);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to load subscription & quota status');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadBillingStatus();
  }, [loadBillingStatus]);

  const handleSaveTimezone = async (nextTz: string) => {
    setTimezoneInput(nextTz);
    setSavingTz(true);
    setFeedback(null);
    setError(null);
    try {
      const updated: BillingStatus = await fetchApi('/billing/timezone', {
        method: 'PUT',
        body: JSON.stringify({ timezone: nextTz }),
      });
      setStatus(updated);
      setFeedback(`Daily reply reset timezone updated to ${updated.timezone}.`);
    } catch (err: any) {
      setError(err?.message || 'Failed to update timezone');
    } finally {
      setSavingTz(false);
    }
  };

  const handleCancelSubscription = async () => {
    setCancelling(true);
    setFeedback(null);
    setError(null);
    try {
      const res = await fetchApi('/billing/cancel', { method: 'POST' });
      setStatus(res);
      setConfirmCancel(false);
      setFeedback(
        res.message || 'Auto-renewal cancelled. Premium access remains active until period end.'
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to cancel subscription');
    } finally {
      setCancelling(false);
    }
  };

  const formatDate = (iso?: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    } catch {
      return iso;
    }
  };

  const formatDateTime = (iso?: string | null) => {
    if (!iso) return '—';
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    } catch {
      return iso;
    }
  };

  if (loading && !status) {
    return (
      <div className="p-6 md:p-8 flex items-center justify-center min-h-[320px] text-[#46464b]">
        <Loader2 className="w-5 h-5 animate-spin mr-2" />
        <span className="text-sm font-medium">Loading subscription & quota details...</span>
      </div>
    );
  }

  const isPremium = Boolean(status?.is_premium);
  const sub = status?.subscription;
  const isLifetime =
    sub?.last_payment_status === 'lifetime' ||
    sub?.payment_method_summary === 'Lifetime Premium';
  const priceDisplay = billingCycle === 'yearly' ? '₹599' : '₹79';
  const periodLabel = billingCycle === 'yearly' ? '/year' : '/month';

  return (
    <div className="p-4 sm:p-6 md:p-8 max-w-5xl mx-auto space-y-6 text-[#1b1c1a] font-sans">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="font-serif text-2xl font-bold tracking-tight">Subscription & Quotas</h1>
            <span className="px-2 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase bg-[#efeeeb] border border-[#c6c6cb] text-[#46464b]">
              Razorpay Sandbox
            </span>
          </div>
          <p className="text-xs text-[#46464b] mt-1">
            Manage your ChatPilot plan, daily AI reply reset timezone, and sandbox billing history.
          </p>
        </div>

        <button
          onClick={loadBillingStatus}
          disabled={loading}
          className="self-start sm:self-auto inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#c6c6cb] bg-white text-xs font-medium text-[#46464b] hover:bg-[#efeeeb] transition"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 flex items-center gap-2.5 text-xs text-red-700">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 flex items-center gap-2.5 text-xs text-emerald-800">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{feedback}</span>
        </div>
      )}

      {/* Upgrade Banner or Active Subscription Management Card */}
      {!isPremium ? (
        <div className="rounded-2xl bg-[#1b1c1a] text-white p-5 sm:p-6 flex flex-col md:flex-row md:items-center md:justify-between gap-4 shadow-sm">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#ffdbd0]/20 text-[#ffb59d] font-mono text-[10px] font-bold uppercase">
              <Sparkles className="w-3 h-3" /> Free Plan
            </div>
            <h2 className="font-serif text-xl font-bold">
              Unlock Unlimited Contacts, Groups & Daily AI Replies
            </h2>
            <p className="text-xs text-white/75 max-w-xl">
              Free accounts include up to 3 contacts, 1 WhatsApp group, and 10 AI-generated replies per day.
              Upgrade to Premium from ₹79/month or ₹599/year in Razorpay Sandbox.
            </p>
          </div>
          <button
            onClick={() => setIsUpgradeOpen(true)}
            className="shrink-0 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-[#ffb59d] text-[#1b1c1a] text-xs font-bold hover:opacity-95 transition"
          >
            <CreditCard className="w-4 h-4" />
            Upgrade to Premium
          </button>
        </div>
      ) : (
        <div className="rounded-2xl bg-white border border-[#c6c6cb] p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-mono text-[10px] font-bold uppercase">
                  <Sparkles className="w-3 h-3" /> Premium Active
                </span>
                {sub?.cancel_at_period_end && (
                  <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 font-mono text-[10px] font-bold uppercase">
                    Cancels at Period End
                  </span>
                )}
              </div>
              <h2 className="font-serif text-xl font-bold">
                ChatPilot Premium (
                {isLifetime
                  ? 'Lifetime Access'
                  : sub?.billing_cycle === 'yearly'
                  ? 'Yearly — ₹599/yr'
                  : 'Monthly — ₹79/mo'}
                )
              </h2>
              <p className="text-xs text-[#46464b]">
                {isLifetime
                  ? 'Lifetime Premium access — active forever with no renewal needed.'
                  : sub?.cancel_at_period_end
                  ? `Access remains active until ${formatDate(sub?.current_period_end)}.`
                  : `Current period renews on ${formatDate(sub?.current_period_end)}.`}
              </p>
            </div>

            {!isLifetime && !sub?.cancel_at_period_end && (
              <div>
                {!confirmCancel ? (
                  <button
                    onClick={() => setConfirmCancel(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#c6c6cb] text-xs font-semibold text-[#46464b] hover:bg-[#efeeeb] transition"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    Cancel Subscription
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleCancelSubscription}
                      disabled={cancelling}
                      className="px-3.5 py-2 rounded-xl bg-[#ac3400] text-white text-xs font-semibold hover:opacity-90 disabled:opacity-60 transition"
                    >
                      {cancelling ? 'Cancelling...' : 'Confirm Cancel'}
                    </button>
                    <button
                      onClick={() => setConfirmCancel(false)}
                      disabled={cancelling}
                      className="px-3 py-2 rounded-xl border border-[#c6c6cb] text-xs font-medium text-[#46464b] hover:bg-[#efeeeb]"
                    >
                      Keep Plan
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-[#c6c6cb]/50 text-xs">
            <div>
              <p className="font-mono text-[10px] uppercase text-[#76777c]">Payment Method</p>
              <p className="font-medium mt-0.5">{sub?.payment_method_summary || 'Razorpay Sandbox'}</p>
            </div>
            <div>
              <p className="font-mono text-[10px] uppercase text-[#76777c]">Last Payment Status</p>
              <p className="font-medium mt-0.5 capitalize">{sub?.last_payment_status || 'captured'}</p>
            </div>
            <div>
              <p className="font-mono text-[10px] uppercase text-[#76777c]">Current Period</p>
              <p className="font-medium mt-0.5">
                {isLifetime
                  ? 'Lifetime (No expiry)'
                  : `${formatDate(sub?.current_period_start)} → ${formatDate(sub?.current_period_end)}`}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Current Usage & Timezone Reset */}
      {status && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* Contacts */}
          <div className="rounded-2xl bg-white border border-[#c6c6cb] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46464b]">
                <Users className="w-4 h-4 text-[#76777c]" /> Contacts
              </span>
              {status.contacts.grandfathered && (
                <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-mono text-[9px] font-bold">
                  Grandfathered
                </span>
              )}
            </div>
            <p className="font-serif text-2xl font-bold">
              {status.contacts.used}
              <span className="text-sm font-sans font-normal text-[#76777c]">
                {' '}
                / {status.contacts.limit === null ? 'Unlimited' : status.contacts.limit}
              </span>
            </p>
            <p className="text-[11px] text-[#76777c]">
              {status.contacts.grandfathered
                ? 'Existing contacts are preserved. Upgrade to add new contacts.'
                : 'Limit applies only when creating new contacts.'}
            </p>
          </div>

          {/* Groups */}
          <div className="rounded-2xl bg-white border border-[#c6c6cb] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46464b]">
                <Radio className="w-4 h-4 text-[#76777c]" /> WhatsApp Groups
              </span>
              {status.groups.grandfathered && (
                <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-800 font-mono text-[9px] font-bold">
                  Grandfathered
                </span>
              )}
            </div>
            <p className="font-serif text-2xl font-bold">
              {status.groups.used}
              <span className="text-sm font-sans font-normal text-[#76777c]">
                {' '}
                / {status.groups.limit === null ? 'Unlimited' : status.groups.limit}
              </span>
            </p>
            <p className="text-[11px] text-[#76777c]">
              {status.groups.grandfathered
                ? 'Existing groups are preserved. Upgrade to add new groups.'
                : 'Limit applies only when adding new WhatsApp groups.'}
            </p>
          </div>

          {/* Daily Replies */}
          <div className="rounded-2xl bg-white border border-[#c6c6cb] p-4 space-y-2">
            <div className="flex items-center justify-between">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#46464b]">
                <MessageSquare className="w-4 h-4 text-[#76777c]" /> Daily AI Replies
              </span>
              <span className="font-mono text-[10px] text-[#76777c]">{status.usage_date}</span>
            </div>
            <p className="font-serif text-2xl font-bold">
              {status.daily_replies.used}
              <span className="text-sm font-sans font-normal text-[#76777c]">
                {' '}
                / {status.daily_replies.limit === null ? 'Unlimited' : status.daily_replies.limit}
              </span>
            </p>
            <div className="flex items-center gap-1.5 text-[11px] text-[#76777c]">
              <Clock className="w-3.5 h-3.5 shrink-0" />
              <span>Resets midnight ({status.timezone}): {formatDateTime(status.reset_at_iso)}</span>
            </div>
          </div>
        </div>
      )}

      {/* Timezone Configuration */}
      <div className="rounded-2xl bg-white border border-[#c6c6cb] p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <Globe className="w-4 h-4 text-[#46464b] mt-0.5 shrink-0" />
          <div>
            <p className="text-xs font-semibold">Daily Quota Reset Timezone</p>
            <p className="text-[11px] text-[#76777c]">
              Your 10-reply daily Free quota resets at 00:00 in this timezone.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={timezoneInput}
            onChange={(e) => handleSaveTimezone(e.target.value)}
            disabled={savingTz}
            className="px-3 py-2 rounded-xl border border-[#c6c6cb] bg-[#fbf9f6] text-xs font-medium focus:outline-none focus:border-[#1b1c1a]"
          >
            {!COMMON_TIMEZONES.includes(timezoneInput) && (
              <option value={timezoneInput}>{timezoneInput}</option>
            )}
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
          {savingTz && <Loader2 className="w-4 h-4 animate-spin text-[#76777c]" />}
        </div>
      </div>

      {/* Pricing & Honest Feature Comparison */}
      <div className="rounded-2xl bg-white border border-[#c6c6cb] p-5 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="font-serif text-lg font-bold">Compare Plans</h3>
            <p className="text-xs text-[#46464b]">Transparent limits — no hidden restrictions.</p>
          </div>
          <div className="inline-flex p-1 rounded-xl bg-[#efeeeb] border border-[#c6c6cb]/60 self-start">
            <button
              onClick={() => setBillingCycle('monthly')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                billingCycle === 'monthly' ? 'bg-[#1b1c1a] text-white' : 'text-[#46464b]'
              }`}
            >
              Monthly (₹79)
            </button>
            <button
              onClick={() => setBillingCycle('yearly')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
                billingCycle === 'yearly' ? 'bg-[#1b1c1a] text-white' : 'text-[#46464b]'
              }`}
            >
              Yearly (₹599 • Save 37%)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Free Tier */}
          <div className="rounded-xl border border-[#c6c6cb] p-5 space-y-4 bg-[#fbf9f6]">
            <div>
              <p className="font-mono text-[10px] uppercase font-bold text-[#76777c]">Free</p>
              <p className="font-serif text-3xl font-bold mt-1">
                ₹0 <span className="text-xs font-sans font-normal text-[#76777c]">forever</span>
              </p>
            </div>
            <ul className="space-y-2.5 text-xs text-[#46464b]">
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-[#76777c] shrink-0" />
                Up to 3 contacts (existing contacts &gt;3 grandfathered)
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-[#76777c] shrink-0" />
                1 WhatsApp group (existing groups &gt;1 grandfathered)
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-[#76777c] shrink-0" />
                10 successful AI-generated replies per day
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-[#76777c] shrink-0" />
                Daily reset at midnight in your configured timezone
              </li>
            </ul>
            <div className="pt-2">
              <span className="inline-block px-3 py-1.5 rounded-lg bg-[#efeeeb] text-[11px] font-semibold text-[#46464b]">
                {!isPremium ? 'Current Plan' : 'Included Base Tier'}
              </span>
            </div>
          </div>

          {/* Premium Tier */}
          <div className="rounded-xl border-2 border-[#1b1c1a] p-5 space-y-4 bg-white">
            <div className="flex items-start justify-between">
              <div>
                <p className="font-mono text-[10px] uppercase font-bold text-[#ac3400]">Premium</p>
                <p className="font-serif text-3xl font-bold mt-1">
                  {priceDisplay}
                  <span className="text-xs font-sans font-normal text-[#76777c]">{periodLabel}</span>
                </p>
              </div>
              <span className="px-2 py-0.5 rounded-full bg-[#ffdbd0] text-[#ac3400] font-mono text-[10px] font-bold">
                SANDBOX
              </span>
            </div>
            <ul className="space-y-2.5 text-xs text-[#1b1c1a] font-medium">
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                Unlimited contacts
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                Unlimited WhatsApp groups
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                Unlimited AI-generated replies per day
              </li>
              <li className="flex items-center gap-2">
                <Check className="w-4 h-4 text-emerald-600 shrink-0" />
                Instant Razorpay sandbox/test checkout & cancellation anytime
              </li>
            </ul>
            <div className="pt-2">
              {isPremium ? (
                isLifetime ? (
                  <span className="inline-block px-3 py-1.5 rounded-lg bg-emerald-100 text-[11px] font-semibold text-emerald-800">
                    Active Plan (Lifetime)
                  </span>
                ) : sub?.billing_cycle === billingCycle ? (
                  <span className="inline-block px-3 py-1.5 rounded-lg bg-emerald-100 text-[11px] font-semibold text-emerald-800">
                    Active Plan ({billingCycle === 'yearly' ? 'Yearly — ₹599/yr' : 'Monthly — ₹79/mo'})
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-block px-3 py-1.5 rounded-lg bg-[#efeeeb] text-[11px] font-semibold text-[#46464b]">
                      Current Plan: {sub?.billing_cycle === 'yearly' ? 'Yearly (₹599/yr)' : 'Monthly (₹79/mo)'}
                    </span>
                    <button
                      onClick={() => setIsUpgradeOpen(true)}
                      className="px-3.5 py-1.5 rounded-lg bg-[#1b1c1a] text-white text-[11px] font-semibold hover:opacity-90 transition"
                    >
                      Switch to {billingCycle === 'yearly' ? 'Yearly (₹599/yr)' : 'Monthly (₹79/mo)'}
                    </button>
                  </div>
                )
              ) : (
                <button
                  onClick={() => setIsUpgradeOpen(true)}
                  className="w-full py-2.5 px-4 rounded-xl bg-[#1b1c1a] text-white text-xs font-semibold hover:opacity-90 transition"
                >
                  Upgrade via Razorpay Sandbox ({priceDisplay}{periodLabel})
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Payment Events History */}
      <div className="rounded-2xl bg-white border border-[#c6c6cb] p-5 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="font-serif text-base font-bold">Sandbox Payment History</h3>
          <span className="font-mono text-[10px] text-[#76777c]">razorpay_sandbox</span>
        </div>
        {!status?.payment_events?.length ? (
          <p className="text-xs text-[#76777c] py-3">No sandbox payment events recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#c6c6cb]/60 font-mono text-[10px] uppercase text-[#76777c]">
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Order ID</th>
                  <th className="py-2 pr-3">Payment ID</th>
                  <th className="py-2 pr-3">Amount</th>
                  <th className="py-2 pr-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#c6c6cb]/40">
                {status.payment_events.map((ev) => (
                  <tr key={ev.id}>
                    <td className="py-2.5 pr-3 whitespace-nowrap text-[#46464b]">
                      {formatDateTime(ev.created_at)}
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-[11px]">{ev.order_id || '—'}</td>
                    <td className="py-2.5 pr-3 font-mono text-[11px]">{ev.payment_id || '—'}</td>
                    <td className="py-2.5 pr-3 font-semibold">
                      ₹{(ev.amount_paise / 100).toFixed(0)} {ev.currency}
                    </td>
                    <td className="py-2.5 pr-3">
                      <span
                        className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-bold uppercase ${
                          ev.status === 'captured'
                            ? 'bg-emerald-100 text-emerald-800'
                            : ev.status === 'failed'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-[#efeeeb] text-[#46464b]'
                        }`}
                      >
                        {ev.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <UpgradeModal
        isOpen={isUpgradeOpen}
        onClose={() => setIsUpgradeOpen(false)}
        onUpgraded={loadBillingStatus}
        defaultCycle={billingCycle}
      />
    </div>
  );
};
