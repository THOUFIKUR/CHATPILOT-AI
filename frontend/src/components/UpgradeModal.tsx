import React, { useState, useEffect } from 'react';
import {
  X,
  Sparkles,
  Check,
  ShieldCheck,
  AlertTriangle,
  CreditCard,
  Loader2,
  CheckCircle2,
} from 'lucide-react';
import { fetchApi } from '../lib/api';

export interface QuotaLimitInfo {
  code?: string;
  limit_type?: 'contacts' | 'groups' | 'daily_replies' | string;
  limit?: number;
  current?: number;
  reset_at_iso?: string | null;
  message?: string;
}

interface UpgradeModalProps {
  isOpen: boolean;
  onClose: () => void;
  onUpgraded?: () => void;
  limitInfo?: QuotaLimitInfo | null;
  defaultCycle?: 'monthly' | 'yearly';
}

interface SandboxOrder {
  order_id: string;
  amount_paise: number;
  currency: string;
  billing_cycle: 'monthly' | 'yearly';
  key_id: string;
  sandbox_mode: 'razorpay_test' | 'simulation';
  name: string;
  description: string;
}

const SANDBOX_METHODS = [
  { id: 'UPI • Sandbox (success@razorpay)', label: 'UPI (Sandbox)', detail: 'success@razorpay' },
  { id: 'Test Card •••• 4242', label: 'Test Card', detail: 'Visa •••• 4242' },
  { id: 'Netbanking • Sandbox', label: 'Netbanking', detail: 'Test Bank' },
];

function loadRazorpayCheckoutScript(): Promise<boolean> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      resolve(false);
      return;
    }
    if ((window as any).Razorpay) {
      resolve(true);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve(true);
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export const UpgradeModal: React.FC<UpgradeModalProps> = ({
  isOpen,
  onClose,
  onUpgraded,
  limitInfo,
  defaultCycle = 'monthly',
}) => {
  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>(defaultCycle);
  const [loading, setLoading] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [sandboxOrder, setSandboxOrder] = useState<SandboxOrder | null>(null);
  const [selectedMethod, setSelectedMethod] = useState(SANDBOX_METHODS[0].id);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      setSandboxOrder(null);
      setError(null);
      setSuccessMsg(null);
      setLoading(false);
      setVerifying(false);
    } else {
      setBillingCycle(defaultCycle);
    }
  }, [isOpen, defaultCycle]);

  if (!isOpen) return null;

  const priceDisplay = billingCycle === 'yearly' ? '₹599' : '₹79';
  const periodLabel = billingCycle === 'yearly' ? '/year' : '/month';

  const handleStartCheckout = async () => {
    setLoading(true);
    setError(null);
    try {
      const order: SandboxOrder = await fetchApi('/billing/razorpay/create-order', {
        method: 'POST',
        body: JSON.stringify({ billing_cycle: billingCycle }),
      });

      if (order.sandbox_mode === 'razorpay_test') {
        const loaded = await loadRazorpayCheckoutScript();
        if (loaded && (window as any).Razorpay) {
          const checkoutKey = order.key_id || (import.meta.env.VITE_RAZORPAY_KEY_ID as string | undefined) || '';
          const rzp = new (window as any).Razorpay({
            key: checkoutKey,
            amount: order.amount_paise,
            currency: order.currency,
            name: order.name,
            description: order.description,
            order_id: order.order_id,
            handler: async (response: any) => {
              setVerifying(true);
              setError(null);
              try {
                await fetchApi('/billing/razorpay/verify', {
                  method: 'POST',
                  body: JSON.stringify({
                    order_id: response.razorpay_order_id || order.order_id,
                    payment_id: response.razorpay_payment_id,
                    signature: response.razorpay_signature,
                    razorpay_order_id: response.razorpay_order_id || order.order_id,
                    razorpay_payment_id: response.razorpay_payment_id,
                    razorpay_signature: response.razorpay_signature,
                    billing_cycle: billingCycle,
                    payment_method_summary: 'Razorpay Test Checkout',
                  }),
                });
                setSuccessMsg('Premium activated via Razorpay Test Mode!');
                onUpgraded?.();
              } catch (err: any) {
                setError(err?.message || 'Payment verification failed');
              } finally {
                setVerifying(false);
              }
            },
            modal: {
              ondismiss: () => {
                setLoading(false);
                setVerifying(false);
                setError('Payment checkout dismissed before completion.');
              },
            },
            theme: { color: '#1b1c1a' },
          });
          rzp.on('payment.failed', (resp: any) => {
            setLoading(false);
            setVerifying(false);
            setError(resp?.error?.description || 'Razorpay payment failed. Please try again.');
          });
          rzp.open();
          setLoading(false);
          return;
        }
      }

      // Safe sandbox simulation fallback when keys aren't configured or offline
      setSandboxOrder(order);
    } catch (err: any) {
      setError(err?.message || 'Failed to initiate sandbox checkout');
    } finally {
      setLoading(false);
    }
  };

  const handleCompleteSimulation = async () => {
    if (!sandboxOrder) return;
    setVerifying(true);
    setError(null);
    try {
      await fetchApi('/billing/razorpay/verify', {
        method: 'POST',
        body: JSON.stringify({
          order_id: sandboxOrder.order_id,
          billing_cycle: sandboxOrder.billing_cycle,
          payment_method_summary: selectedMethod,
        }),
      });
      setSuccessMsg('Premium activated via Razorpay Sandbox!');
      setSandboxOrder(null);
      onUpgraded?.();
    } catch (err: any) {
      setError(err?.message || 'Sandbox verification failed');
    } finally {
      setVerifying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="w-full max-w-lg rounded-2xl bg-[#fbf9f6] border border-[#c6c6cb] shadow-2xl overflow-hidden text-[#1b1c1a] font-sans">
        {/* Header */}
        <div className="px-6 py-4 bg-[#1b1c1a] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Sparkles className="w-5 h-5 text-[#ffb59d]" />
            <div>
              <h2 className="font-serif text-lg font-bold leading-tight">Upgrade to ChatPilot Premium</h2>
              <p className="font-mono text-[10px] text-white/70 uppercase tracking-wider">
                Razorpay Sandbox • Test Mode Only
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition"
            aria-label="Close upgrade modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          {/* Limit Reached Context Banner */}
          {limitInfo && (
            <div className="rounded-xl bg-[#ffdbd0]/60 border border-[#ac3400]/30 p-3.5 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 text-[#ac3400] shrink-0 mt-0.5" />
              <div className="text-xs text-[#1b1c1a] space-y-1">
                <p className="font-semibold text-[#ac3400]">
                  {limitInfo.limit_type === 'contacts' && 'Free Contact Limit Reached (3/3)'}
                  {limitInfo.limit_type === 'groups' && 'Free Group Limit Reached (1/1)'}
                  {limitInfo.limit_type === 'daily_replies' && 'Daily AI Reply Limit Reached (10/10)'}
                  {!['contacts', 'groups', 'daily_replies'].includes(limitInfo.limit_type || '') && 'Free Plan Limit Reached'}
                </p>
                {limitInfo.message && <p className="text-[#46464b]">{limitInfo.message}</p>}
                {limitInfo.reset_at_iso && limitInfo.limit_type === 'daily_replies' && (
                  <p className="font-mono text-[10px] text-[#76777c]">
                    Resets at: {new Date(limitInfo.reset_at_iso).toLocaleString()}
                  </p>
                )}
              </div>
            </div>
          )}

          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-700">
              {error}
            </div>
          )}

          {successMsg ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-5 text-center space-y-3">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
              <p className="font-semibold text-sm text-emerald-900">{successMsg}</p>
              <p className="text-xs text-emerald-700">
                Unlimited contacts, groups, and daily AI replies are now active on your account.
              </p>
              <button
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-[#1b1c1a] text-white text-xs font-semibold hover:opacity-90 transition"
              >
                Done
              </button>
            </div>
          ) : sandboxOrder ? (
            /* Sandbox Payment Simulator Step */
            <div className="rounded-xl border border-[#c6c6cb] bg-[#efeeeb]/60 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-mono uppercase text-[#76777c]">Sandbox Order</p>
                  <p className="font-mono text-xs font-semibold">{sandboxOrder.order_id}</p>
                </div>
                <div className="text-right">
                  <p className="font-serif text-xl font-bold">{priceDisplay}</p>
                  <p className="font-mono text-[10px] text-[#76777c]">INR • Test Mode</p>
                </div>
              </div>

              <div className="space-y-2">
                <p className="text-xs font-semibold text-[#46464b]">Select Sandbox Payment Method</p>
                {SANDBOX_METHODS.map((m) => (
                  <label
                    key={m.id}
                    className={`flex items-center justify-between p-2.5 rounded-xl border cursor-pointer text-xs transition ${
                      selectedMethod === m.id
                        ? 'border-[#1b1c1a] bg-white font-semibold'
                        : 'border-[#c6c6cb]/70 bg-white/50 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="sandbox_method"
                        checked={selectedMethod === m.id}
                        onChange={() => setSelectedMethod(m.id)}
                        className="accent-[#1b1c1a]"
                      />
                      <span>{m.label}</span>
                    </div>
                    <span className="font-mono text-[10px] text-[#76777c]">{m.detail}</span>
                  </label>
                ))}
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  onClick={() => setSandboxOrder(null)}
                  disabled={verifying}
                  className="px-3.5 py-2.5 rounded-xl border border-[#c6c6cb] text-xs font-semibold text-[#46464b] hover:bg-white transition"
                >
                  Back
                </button>
                <button
                  onClick={handleCompleteSimulation}
                  disabled={verifying}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1b1c1a] text-white text-xs font-semibold hover:opacity-90 disabled:opacity-60 transition"
                >
                  {verifying ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <ShieldCheck className="w-4 h-4 text-[#ffb59d]" />
                  )}
                  {verifying ? 'Verifying Sandbox Payment...' : `Pay ${priceDisplay} (Sandbox)`}
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Billing Cycle Toggle */}
              <div className="flex items-center justify-center gap-2 p-1 rounded-xl bg-[#efeeeb] border border-[#c6c6cb]/60">
                <button
                  onClick={() => setBillingCycle('monthly')}
                  className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    billingCycle === 'monthly'
                      ? 'bg-[#1b1c1a] text-white shadow-xs'
                      : 'text-[#46464b] hover:text-[#1b1c1a]'
                  }`}
                >
                  Monthly — ₹79/mo
                </button>
                <button
                  onClick={() => setBillingCycle('yearly')}
                  className={`flex-1 py-2 px-3 rounded-lg text-xs font-semibold transition ${
                    billingCycle === 'yearly'
                      ? 'bg-[#1b1c1a] text-white shadow-xs'
                      : 'text-[#46464b] hover:text-[#1b1c1a]'
                  }`}
                >
                  Yearly — ₹599/yr <span className="text-[#ffb59d] ml-1">(Save 37%)</span>
                </button>
              </div>

              {/* Honest Plan Comparison */}
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-[#c6c6cb] bg-white p-3.5 space-y-2">
                  <p className="font-mono text-[10px] uppercase text-[#76777c] font-bold">Free Plan</p>
                  <p className="font-serif text-lg font-bold">₹0</p>
                  <ul className="space-y-1.5 text-[#46464b]">
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-[#76777c]" /> Up to 3 contacts</li>
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-[#76777c]" /> 1 WhatsApp group</li>
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-[#76777c]" /> 10 AI replies / day</li>
                  </ul>
                </div>

                <div className="rounded-xl border-2 border-[#1b1c1a] bg-white p-3.5 space-y-2">
                  <p className="font-mono text-[10px] uppercase text-[#ac3400] font-bold">Premium</p>
                  <p className="font-serif text-lg font-bold">
                    {priceDisplay}
                    <span className="text-xs font-sans font-normal text-[#76777c]">{periodLabel}</span>
                  </p>
                  <ul className="space-y-1.5 text-[#1b1c1a] font-medium">
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-emerald-600" /> Unlimited contacts</li>
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-emerald-600" /> Unlimited groups</li>
                    <li className="flex items-center gap-1.5"><Check className="w-3.5 h-3.5 text-emerald-600" /> Unlimited AI replies</li>
                  </ul>
                </div>
              </div>

              {/* CTA */}
              <button
                onClick={handleStartCheckout}
                disabled={loading}
                className="w-full flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-[#1b1c1a] text-white text-xs font-semibold hover:opacity-90 disabled:opacity-60 transition"
              >
                {loading ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CreditCard className="w-4 h-4 text-[#ffb59d]" />
                )}
                {loading ? 'Creating Sandbox Order...' : `Continue with Razorpay Sandbox (${priceDisplay}${periodLabel})`}
              </button>
              <p className="text-center font-mono text-[10px] text-[#76777c]">
                No real money is charged. Runs strictly in Razorpay test/sandbox mode.
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
