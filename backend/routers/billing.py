import hashlib
import hmac
import logging
import os
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal, Optional

import httpx
import razorpay
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from supabase import Client

from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from database import get_supabase, log_activity
from services.quota_service import get_quota_summary, get_user_subscription, is_valid_timezone

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/billing", tags=["billing"])
alias_router = APIRouter(prefix="/api", tags=["billing"])

PLAN_PRICING_PAISE = {
    "monthly": 7900,    # INR 79 / month
    "yearly": 59900,    # INR 599 / year
}


class TimezoneUpdateRequest(BaseModel):
    timezone: str


class CreateOrderRequest(BaseModel):
    billing_cycle: Literal["monthly", "yearly"] = "monthly"
    amount: Optional[int] = None
    currency: str = "INR"
    receipt: Optional[str] = None


class VerifyPaymentRequest(BaseModel):
    order_id: Optional[str] = None
    payment_id: Optional[str] = None
    signature: Optional[str] = None
    razorpay_order_id: Optional[str] = None
    razorpay_payment_id: Optional[str] = None
    razorpay_signature: Optional[str] = None
    billing_cycle: Literal["monthly", "yearly"] = "monthly"
    payment_method_summary: Optional[str] = None


def _get_sandbox_razorpay_keys() -> tuple[str, str]:
    """
    Return (key_id, key_secret) ONLY if configured for Razorpay test/sandbox mode.
    Live keys (anything other than rzp_test_*) are strictly rejected.
    """
    key_id = os.getenv("RAZORPAY_KEY_ID", "").strip()
    key_secret = os.getenv("RAZORPAY_KEY_SECRET", "").strip()

    if key_id and not key_id.startswith("rzp_test_"):
        raise HTTPException(
            status_code=400,
            detail="Live Razorpay keys are forbidden. Only rzp_test_* sandbox keys or simulation mode are allowed.",
        )

    return key_id, key_secret


def _fetch_recent_payment_events(owner_id: str, db: Client, limit: int = 10) -> list[dict]:
    try:
        res = (
            db.table("payment_events")
            .select("*")
            .eq("owner_id", owner_id)
            .order("created_at", desc=True)
            .limit(limit)
            .execute()
        )
        return res.data or []
    except Exception as exc:
        logger.warning("Failed to fetch payment_events for %s: %s", owner_id, exc)
        return []


def _build_billing_status_payload(owner_id: str, db: Client) -> dict:
    summary = get_quota_summary(owner_id, db=db)
    events = _fetch_recent_payment_events(owner_id, db=db)
    return {
        **summary,
        "pricing": {
            "currency": "INR",
            "monthly_paise": PLAN_PRICING_PAISE["monthly"],
            "yearly_paise": PLAN_PRICING_PAISE["yearly"],
            "monthly_display": "₹79",
            "yearly_display": "₹599",
        },
        "payment_events": events,
        "sandbox_mode": True,
    }


@router.get("/status")
async def get_billing_status(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return _build_billing_status_payload(current_user.id, db)


@router.put("/timezone")
@router.post("/timezone")
async def update_billing_timezone(
    req: TimezoneUpdateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    tz_candidate = (req.timezone or "").strip()
    if not is_valid_timezone(tz_candidate):
        raise HTTPException(status_code=400, detail=f"Invalid IANA timezone: '{tz_candidate}'")

    sub = get_user_subscription(current_user.id, db=db)
    payload = {
        "owner_id": current_user.id,
        "plan_tier": sub.get("plan_tier", "free"),
        "status": sub.get("status", "active"),
        "billing_cycle": sub.get("billing_cycle", "monthly"),
        "timezone": tz_candidate,
    }
    db.table("user_subscriptions").upsert(payload, on_conflict="owner_id").execute()
    return _build_billing_status_payload(current_user.id, db)


@router.post("/razorpay/create-order")
@alias_router.post("/create-order")
async def create_razorpay_sandbox_order(
    req: CreateOrderRequest = CreateOrderRequest(),
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    billing_cycle = req.billing_cycle
    amount_paise = req.amount if req.amount is not None else PLAN_PRICING_PAISE[billing_cycle]
    if amount_paise < 100:
        raise HTTPException(status_code=400, detail="Minimum order amount is 100 paise (INR 1.00)")

    currency = (req.currency or "INR").strip().upper() or "INR"
    receipt = (req.receipt or f"cp_{current_user.id[:8]}_{uuid.uuid4().hex[:8]}").strip()
    key_id, key_secret = _get_sandbox_razorpay_keys()

    order_id = f"order_sim_{uuid.uuid4().hex[:16]}"
    sandbox_mode = "simulation"
    checkout_key_id = key_id or "rzp_test_sandbox_sim"

    if key_id and key_secret:
        try:
            rzp_client = razorpay.Client(auth=(key_id, key_secret))
            rj = rzp_client.order.create({
                "amount": amount_paise,
                "currency": currency,
                "receipt": receipt,
                "notes": {
                    "owner_id": current_user.id,
                    "billing_cycle": billing_cycle,
                    "environment": "sandbox",
                },
            })
            order_id = rj.get("id") or order_id
            sandbox_mode = "razorpay_test"
            checkout_key_id = key_id
        except razorpay.errors.BadRequestError as exc:
            logger.error("Razorpay bad request during order creation: %s", exc)
            raise HTTPException(status_code=400, detail=f"Razorpay order error: {exc}")
        except razorpay.errors.SignatureVerificationError as exc:
            logger.error("Razorpay auth error during order creation: %s", exc)
            raise HTTPException(status_code=401, detail="Razorpay authentication failed")
        except Exception as exc:
            err_str = str(exc)
            if "401" in err_str or "Authentication" in err_str:
                raise HTTPException(status_code=401, detail="Razorpay authentication failed")
            logger.error("Razorpay order creation API failed: %s", exc)
            raise HTTPException(status_code=500, detail=f"Razorpay API error: {err_str}")

    db.table("payment_events").insert({
        "owner_id": current_user.id,
        "provider": "razorpay_sandbox",
        "order_id": order_id,
        "amount_paise": amount_paise,
        "currency": currency,
        "status": "created",
        "metadata": {
            "billing_cycle": billing_cycle,
            "sandbox_mode": sandbox_mode,
            "receipt": receipt,
        },
    }).execute()

    return {
        "order_id": order_id,
        "amount": amount_paise,
        "amount_paise": amount_paise,
        "currency": currency,
        "billing_cycle": billing_cycle,
        "key_id": checkout_key_id,
        "sandbox_mode": sandbox_mode,
        "name": "ChatPilot AI Premium",
        "description": f"ChatPilot AI Premium ({billing_cycle.capitalize()}) — Sandbox Test",
    }


@router.post("/razorpay/verify")
@alias_router.post("/verify-payment")
async def verify_razorpay_sandbox_payment(
    req: VerifyPaymentRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    order_id = (req.razorpay_order_id or req.order_id or "").strip()
    if not order_id:
        raise HTTPException(status_code=400, detail="order_id / razorpay_order_id is required")

    # Verify the order belongs to this user
    order_res = (
        db.table("payment_events")
        .select("*")
        .eq("owner_id", current_user.id)
        .eq("order_id", order_id)
        .order("created_at", desc=True)
        .limit(1)
        .execute()
    )
    if not order_res.data:
        raise HTTPException(status_code=404, detail="Sandbox order not found for this account")

    order_row = order_res.data[0]
    order_meta = order_row.get("metadata") or {}
    billing_cycle = order_meta.get("billing_cycle") or req.billing_cycle
    if billing_cycle not in PLAN_PRICING_PAISE:
        billing_cycle = "monthly"
    amount_paise = int(order_row.get("amount_paise") or PLAN_PRICING_PAISE[billing_cycle])

    is_simulation = order_id.startswith("order_sim_") or order_meta.get("sandbox_mode") == "simulation"
    raw_payment_id = (req.razorpay_payment_id or req.payment_id or "").strip()
    raw_signature = (req.razorpay_signature or req.signature or "").strip()
    payment_id = raw_payment_id or f"pay_sim_{uuid.uuid4().hex[:16]}"

    if not is_simulation:
        _, key_secret = _get_sandbox_razorpay_keys()
        if not key_secret:
            raise HTTPException(status_code=400, detail="RAZORPAY_KEY_SECRET is not configured for test verification")
        if not raw_payment_id or not raw_signature:
            raise HTTPException(status_code=400, detail="razorpay_payment_id and razorpay_signature are required")
        expected_sig = hmac.new(
            key_secret.encode("utf-8"),
            f"{order_id}|{raw_payment_id}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        if not hmac.compare_digest(expected_sig, raw_signature):
            db.table("payment_events").insert({
                "owner_id": current_user.id,
                "provider": "razorpay_sandbox",
                "order_id": order_id,
                "payment_id": raw_payment_id,
                "amount_paise": amount_paise,
                "currency": "INR",
                "status": "failed",
                "metadata": {"reason": "signature_mismatch", "billing_cycle": billing_cycle},
            }).execute()
            raise HTTPException(status_code=400, detail="Invalid Razorpay sandbox payment signature")

    now_utc = datetime.now(timezone.utc)
    period_days = 365 if billing_cycle == "yearly" else 30
    period_end = now_utc + timedelta(days=period_days)

    existing_sub = get_user_subscription(current_user.id, db=db)
    method_summary = (req.payment_method_summary or "").strip() or (
        "Razorpay Sandbox Simulation" if is_simulation else "Razorpay Test Mode"
    )

    sub_payload = {
        "owner_id": current_user.id,
        "plan_tier": "premium",
        "status": "active",
        "billing_cycle": billing_cycle,
        "timezone": existing_sub.get("timezone", "Asia/Kolkata"),
        "razorpay_order_id": order_id,
        "razorpay_payment_id": payment_id,
        "payment_method_summary": method_summary,
        "last_payment_status": "captured",
        "current_period_start": now_utc.isoformat(),
        "current_period_end": period_end.isoformat(),
        "cancel_at_period_end": False,
    }
    db.table("user_subscriptions").upsert(sub_payload, on_conflict="owner_id").execute()

    db.table("payment_events").insert({
        "owner_id": current_user.id,
        "provider": "razorpay_sandbox",
        "order_id": order_id,
        "payment_id": payment_id,
        "amount_paise": amount_paise,
        "currency": "INR",
        "status": "captured",
        "metadata": {
            "billing_cycle": billing_cycle,
            "sandbox_mode": "simulation" if is_simulation else "razorpay_test",
            "payment_method_summary": method_summary,
        },
    }).execute()

    log_activity(
        event_type="subscription_upgraded",
        description=f"Upgraded to Premium ({billing_cycle}) via Razorpay Sandbox",
        metadata={"order_id": order_id, "payment_id": payment_id, "billing_cycle": billing_cycle},
        owner_id=current_user.id,
    )

    return {
        "success": True,
        **_build_billing_status_payload(current_user.id, db),
    }


@router.post("/cancel")
async def cancel_subscription(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    sub = get_user_subscription(current_user.id, db=db)
    if sub.get("plan_tier") != "premium":
        raise HTTPException(status_code=400, detail="No active Premium subscription to cancel")
    if sub.get("last_payment_status") == "lifetime" or sub.get("payment_method_summary") == "Lifetime Premium":
        raise HTTPException(status_code=400, detail="Lifetime Premium subscriptions do not expire or require cancellation")

    db.table("user_subscriptions").update({
        "status": "cancelled",
        "cancel_at_period_end": True,
    }).eq("owner_id", current_user.id).execute()

    log_activity(
        event_type="subscription_cancelled",
        description="Cancelled Premium auto-renewal (access retained until period end)",
        metadata={"current_period_end": sub.get("current_period_end")},
        owner_id=current_user.id,
    )

    return {
        "success": True,
        "message": "Subscription cancelled. Premium features remain active until the end of your current billing period.",
        **_build_billing_status_payload(current_user.id, db),
    }
