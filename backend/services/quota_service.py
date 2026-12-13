import logging
from datetime import datetime, date, time, timedelta, timezone, tzinfo
from typing import Any, Dict, Optional, Tuple
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from fastapi import HTTPException
from supabase import Client
from database import get_supabase

logger = logging.getLogger(__name__)

FREE_CONTACTS_LIMIT = 3
FREE_GROUPS_LIMIT = 1
FREE_DAILY_REPLIES_LIMIT = 10
DEFAULT_TIMEZONE = "Asia/Kolkata"


# Fallback offsets used ONLY when OS/tzdata is absent (e.g., Windows without tzdata package).
_FALLBACK_TZ_OFFSETS: Dict[str, timedelta] = {
    "UTC": timedelta(0),
    "Etc/UTC": timedelta(0),
    "Asia/Kolkata": timedelta(hours=5, minutes=30),
    "Asia/Calcutta": timedelta(hours=5, minutes=30),
    "Asia/Riyadh": timedelta(hours=3),
    "Asia/Dubai": timedelta(hours=4),
    "Asia/Singapore": timedelta(hours=8),
    "Europe/London": timedelta(0),
    "America/New_York": timedelta(hours=-5),
    "America/Los_Angeles": timedelta(hours=-8),
}


def _try_load_tz(tz_name: str) -> Optional[tzinfo]:
    if tz_name in ("UTC", "Etc/UTC"):
        return timezone.utc
    try:
        return ZoneInfo(tz_name)
    except (ZoneInfoNotFoundError, ValueError):
        if tz_name in _FALLBACK_TZ_OFFSETS:
            return timezone(_FALLBACK_TZ_OFFSETS[tz_name], name=tz_name)
        return None


def is_valid_timezone(tz_name: Optional[str]) -> bool:
    candidate = (tz_name or "").strip()
    if not candidate:
        return False
    return _try_load_tz(candidate) is not None


def resolve_timezone(tz_name: Optional[str]) -> Tuple[str, tzinfo]:
    """Validate an IANA timezone name, falling back to Asia/Kolkata."""
    candidate = (tz_name or "").strip() or DEFAULT_TIMEZONE
    loaded = _try_load_tz(candidate)
    if loaded is not None:
        return candidate, loaded
    logger.warning("Invalid timezone '%s'; falling back to %s", candidate, DEFAULT_TIMEZONE)
    fallback = _try_load_tz(DEFAULT_TIMEZONE) or timezone(timedelta(hours=5, minutes=30), name=DEFAULT_TIMEZONE)
    return DEFAULT_TIMEZONE, fallback


def get_usage_date_and_reset(tz_name: Optional[str], now_utc: Optional[datetime] = None) -> Tuple[date, str, str]:
    """
    Compute the current calendar date in the user's configured timezone and
    the ISO-8601 timestamp of the next midnight reset in that timezone.
    Returns (usage_date, reset_at_iso, resolved_tz_name).
    """
    resolved_name, tz = resolve_timezone(tz_name)
    current_utc = now_utc or datetime.now(timezone.utc)
    if current_utc.tzinfo is None:
        current_utc = current_utc.replace(tzinfo=timezone.utc)
    local_now = current_utc.astimezone(tz)
    usage_date = local_now.date()
    next_midnight = datetime.combine(usage_date + timedelta(days=1), time.min, tzinfo=tz)
    return usage_date, next_midnight.isoformat(), resolved_name


def _parse_iso_dt(value: Optional[str]) -> Optional[datetime]:
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt
    except Exception:
        return None


def is_premium_active(subscription: Optional[Dict[str, Any]], now_utc: Optional[datetime] = None) -> bool:
    """Determine whether a subscription grants active Premium entitlements."""
    if not subscription:
        return False
    if subscription.get("plan_tier") != "premium":
        return False

    status = (subscription.get("status") or "active").lower()
    if status == "past_due":
        return False

    current_utc = now_utc or datetime.now(timezone.utc)
    period_end = _parse_iso_dt(subscription.get("current_period_end"))

    if status == "active":
        if period_end and period_end < current_utc and subscription.get("cancel_at_period_end"):
            return False
        return True

    if status == "cancelled":
        # Cancelled subscriptions retain access until current_period_end if still in the future
        return bool(period_end and period_end > current_utc)

    return False


def _default_subscription(owner_id: str) -> Dict[str, Any]:
    return {
        "owner_id": owner_id,
        "plan_tier": "free",
        "status": "active",
        "billing_cycle": "monthly",
        "timezone": DEFAULT_TIMEZONE,
        "razorpay_order_id": None,
        "razorpay_payment_id": None,
        "razorpay_subscription_id": None,
        "payment_method_summary": None,
        "last_payment_status": None,
        "current_period_start": None,
        "current_period_end": None,
        "cancel_at_period_end": False,
    }


def get_user_subscription(owner_id: str, db: Optional[Client] = None) -> Dict[str, Any]:
    """Fetch the user's subscription record or return a safe Free-tier default."""
    client = db or get_supabase()
    try:
        res = (
            client.table("user_subscriptions")
            .select("*")
            .eq("owner_id", owner_id)
            .limit(1)
            .execute()
        )
        if res.data:
            row = dict(res.data[0])
            row["timezone"] = resolve_timezone(row.get("timezone"))[0]
            return row
    except Exception as exc:
        logger.warning("Failed to fetch user_subscriptions for %s: %s", owner_id, exc)
    return _default_subscription(owner_id)


def _count_rows(client: Client, table_name: str, owner_id: str) -> int:
    res = (
        client.table(table_name)
        .select("id", count="exact")
        .eq("owner_id", owner_id)
        .execute()
    )
    if getattr(res, "count", None) is not None:
        return int(res.count)
    return len(res.data or [])


def _get_daily_reply_count(client: Client, owner_id: str, usage_date: date) -> int:
    try:
        res = (
            client.table("daily_reply_usage")
            .select("successful_replies_count")
            .eq("owner_id", owner_id)
            .eq("usage_date", usage_date.isoformat())
            .limit(1)
            .execute()
        )
        if res.data:
            return int(res.data[0].get("successful_replies_count") or 0)
    except Exception as exc:
        logger.warning("Failed to fetch daily_reply_usage for %s: %s", owner_id, exc)
    return 0


def _has_existing_charge(client: Client, owner_id: str, idempotency_key: str) -> bool:
    if not idempotency_key:
        return False
    try:
        res = (
            client.table("reply_quota_charges")
            .select("id")
            .eq("owner_id", owner_id)
            .eq("idempotency_key", idempotency_key)
            .limit(1)
            .execute()
        )
        return bool(res.data)
    except Exception:
        return False


def build_limit_error(
    *,
    limit_type: str,
    limit: int,
    current: int,
    reset_at_iso: Optional[str],
    message: str,
    status_code: int = 402,
) -> HTTPException:
    return HTTPException(
        status_code=status_code,
        detail={
            "code": "FREE_LIMIT_REACHED",
            "limit_type": limit_type,
            "limit": limit,
            "current": current,
            "reset_at_iso": reset_at_iso,
            "message": message,
        },
    )


def check_contact_creation_quota(owner_id: str, db: Optional[Client] = None) -> Dict[str, Any]:
    """
    Enforce the Free-tier 3-contact limit ONLY on new contact creation.
    Grandfathered contacts (>3) are never deleted or hidden.
    """
    client = db or get_supabase()
    sub = get_user_subscription(owner_id, db=client)
    _, reset_at_iso, _ = get_usage_date_and_reset(sub.get("timezone"))

    if is_premium_active(sub):
        return {"allowed": True, "plan_tier": "premium", "limit": None}

    current_count = _count_rows(client, "contacts", owner_id)
    if current_count >= FREE_CONTACTS_LIMIT:
        raise build_limit_error(
            limit_type="contacts",
            limit=FREE_CONTACTS_LIMIT,
            current=current_count,
            reset_at_iso=reset_at_iso,
            status_code=402,
            message=(
                f"Free plan allows up to {FREE_CONTACTS_LIMIT} contacts "
                f"(you currently have {current_count}). Upgrade to Premium for unlimited contacts."
            ),
        )
    return {
        "allowed": True,
        "plan_tier": "free",
        "limit": FREE_CONTACTS_LIMIT,
        "current": current_count,
    }


def check_group_creation_quota(owner_id: str, db: Optional[Client] = None) -> Dict[str, Any]:
    """
    Enforce the Free-tier 1-group limit ONLY on new group creation.
    Grandfathered groups (>1) are never deleted or hidden.
    """
    client = db or get_supabase()
    sub = get_user_subscription(owner_id, db=client)
    _, reset_at_iso, _ = get_usage_date_and_reset(sub.get("timezone"))

    if is_premium_active(sub):
        return {"allowed": True, "plan_tier": "premium", "limit": None}

    current_count = _count_rows(client, "chatpilot_groups", owner_id)
    if current_count >= FREE_GROUPS_LIMIT:
        raise build_limit_error(
            limit_type="groups",
            limit=FREE_GROUPS_LIMIT,
            current=current_count,
            reset_at_iso=reset_at_iso,
            status_code=402,
            message=(
                f"Free plan allows up to {FREE_GROUPS_LIMIT} WhatsApp group "
                f"(you currently have {current_count}). Upgrade to Premium for unlimited groups."
            ),
        )
    return {
        "allowed": True,
        "plan_tier": "free",
        "limit": FREE_GROUPS_LIMIT,
        "current": current_count,
    }


def check_reply_quota(
    owner_id: str,
    idempotency_key: Optional[str] = None,
    db: Optional[Client] = None,
) -> Dict[str, Any]:
    """
    Pre-generation quota check for AI-generated replies.
    Does NOT increment usage — only verifies the user has remaining daily quota
    or that this idempotency_key was already charged (safe retry).
    """
    client = db or get_supabase()
    sub = get_user_subscription(owner_id, db=client)
    usage_date, reset_at_iso, tz_name = get_usage_date_and_reset(sub.get("timezone"))

    if is_premium_active(sub):
        return {
            "allowed": True,
            "plan_tier": "premium",
            "limit": None,
            "current": 0,
            "usage_date": usage_date.isoformat(),
            "reset_at_iso": reset_at_iso,
            "timezone": tz_name,
        }

    if idempotency_key and _has_existing_charge(client, owner_id, idempotency_key):
        current_count = _get_daily_reply_count(client, owner_id, usage_date)
        return {
            "allowed": True,
            "already_charged": True,
            "plan_tier": "free",
            "limit": FREE_DAILY_REPLIES_LIMIT,
            "current": current_count,
            "usage_date": usage_date.isoformat(),
            "reset_at_iso": reset_at_iso,
            "timezone": tz_name,
        }

    current_count = _get_daily_reply_count(client, owner_id, usage_date)
    if current_count >= FREE_DAILY_REPLIES_LIMIT:
        raise build_limit_error(
            limit_type="daily_replies",
            limit=FREE_DAILY_REPLIES_LIMIT,
            current=current_count,
            reset_at_iso=reset_at_iso,
            status_code=429,
            message=(
                f"Daily free limit of {FREE_DAILY_REPLIES_LIMIT} AI replies reached. "
                f"Resets at midnight ({tz_name}) or upgrade to Premium for unlimited replies."
            ),
        )

    return {
        "allowed": True,
        "already_charged": False,
        "plan_tier": "free",
        "limit": FREE_DAILY_REPLIES_LIMIT,
        "current": current_count,
        "usage_date": usage_date.isoformat(),
        "reset_at_iso": reset_at_iso,
        "timezone": tz_name,
    }


def charge_reply_quota(
    owner_id: str,
    idempotency_key: str,
    db: Optional[Client] = None,
) -> Dict[str, Any]:
    """
    Idempotently and atomically charge 1 successful AI-generated reply against
    the user's daily quota. Retries with the same idempotency_key (e.g.
    source_message_id or correlation_id) will NOT double-charge.
    """
    if not idempotency_key or not str(idempotency_key).strip():
        raise ValueError("idempotency_key is required for charge_reply_quota")

    clean_key = str(idempotency_key).strip()
    admin_client = get_supabase()
    read_client = db or admin_client
    sub = get_user_subscription(owner_id, db=read_client)
    usage_date, reset_at_iso, tz_name = get_usage_date_and_reset(sub.get("timezone"))

    if is_premium_active(sub):
        return {
            "allowed": True,
            "charged": False,
            "already_charged": False,
            "plan_tier": "premium",
            "limit": None,
            "current": 0,
            "usage_date": usage_date.isoformat(),
            "reset_at_iso": reset_at_iso,
            "timezone": tz_name,
        }

    # Prefer atomic Postgres RPC (service_role)
    try:
        rpc_res = admin_client.rpc(
            "charge_reply_quota_atomic",
            {
                "p_owner_id": owner_id,
                "p_idempotency_key": clean_key,
                "p_usage_date": usage_date.isoformat(),
                "p_daily_limit": FREE_DAILY_REPLIES_LIMIT,
            },
        ).execute()
        rows = rpc_res.data or []
        if rows:
            row = rows[0]
            allowed = bool(row.get("allowed", False))
            current_count = int(row.get("current_count") or 0)
            if not allowed:
                raise build_limit_error(
                    limit_type="daily_replies",
                    limit=FREE_DAILY_REPLIES_LIMIT,
                    current=current_count,
                    reset_at_iso=reset_at_iso,
                    status_code=429,
                    message=(
                        f"Daily free limit of {FREE_DAILY_REPLIES_LIMIT} AI replies reached. "
                        f"Resets at midnight ({tz_name}) or upgrade to Premium for unlimited replies."
                    ),
                )
            return {
                "allowed": True,
                "charged": bool(row.get("charged", False)),
                "already_charged": bool(row.get("already_charged", False)),
                "plan_tier": "free",
                "limit": FREE_DAILY_REPLIES_LIMIT,
                "current": current_count,
                "usage_date": usage_date.isoformat(),
                "reset_at_iso": reset_at_iso,
                "timezone": tz_name,
            }
    except HTTPException:
        raise
    except Exception as rpc_exc:
        logger.warning("charge_reply_quota_atomic RPC unavailable, using table fallback: %s", rpc_exc)

    # Fallback path if RPC is not yet deployed or mocked in tests
    if _has_existing_charge(read_client, owner_id, clean_key):
        current_count = _get_daily_reply_count(read_client, owner_id, usage_date)
        return {
            "allowed": True,
            "charged": False,
            "already_charged": True,
            "plan_tier": "free",
            "limit": FREE_DAILY_REPLIES_LIMIT,
            "current": current_count,
            "usage_date": usage_date.isoformat(),
            "reset_at_iso": reset_at_iso,
            "timezone": tz_name,
        }

    current_count = _get_daily_reply_count(read_client, owner_id, usage_date)
    if current_count >= FREE_DAILY_REPLIES_LIMIT:
        raise build_limit_error(
            limit_type="daily_replies",
            limit=FREE_DAILY_REPLIES_LIMIT,
            current=current_count,
            reset_at_iso=reset_at_iso,
            status_code=429,
            message=(
                f"Daily free limit of {FREE_DAILY_REPLIES_LIMIT} AI replies reached. "
                f"Resets at midnight ({tz_name}) or upgrade to Premium for unlimited replies."
            ),
        )

    try:
        read_client.table("reply_quota_charges").insert({
            "owner_id": owner_id,
            "idempotency_key": clean_key,
            "usage_date": usage_date.isoformat(),
        }).execute()
    except Exception:
        # Unique conflict from concurrent retry -> treat as already charged
        return {
            "allowed": True,
            "charged": False,
            "already_charged": True,
            "plan_tier": "free",
            "limit": FREE_DAILY_REPLIES_LIMIT,
            "current": _get_daily_reply_count(read_client, owner_id, usage_date),
            "usage_date": usage_date.isoformat(),
            "reset_at_iso": reset_at_iso,
            "timezone": tz_name,
        }

    new_count = current_count + 1
    read_client.table("daily_reply_usage").upsert(
        {
            "owner_id": owner_id,
            "usage_date": usage_date.isoformat(),
            "successful_replies_count": new_count,
        },
        on_conflict="owner_id,usage_date",
    ).execute()

    return {
        "allowed": True,
        "charged": True,
        "already_charged": False,
        "plan_tier": "free",
        "limit": FREE_DAILY_REPLIES_LIMIT,
        "current": new_count,
        "usage_date": usage_date.isoformat(),
        "reset_at_iso": reset_at_iso,
        "timezone": tz_name,
    }


def get_quota_summary(owner_id: str, db: Optional[Client] = None) -> Dict[str, Any]:
    """Return full usage & limit summary for the billing/status endpoint."""
    client = db or get_supabase()
    sub = get_user_subscription(owner_id, db=client)
    premium = is_premium_active(sub)
    usage_date, reset_at_iso, tz_name = get_usage_date_and_reset(sub.get("timezone"))

    contacts_used = _count_rows(client, "contacts", owner_id)
    groups_used = _count_rows(client, "chatpilot_groups", owner_id)
    replies_used = _get_daily_reply_count(client, owner_id, usage_date)

    return {
        "plan_tier": "premium" if premium else "free",
        "is_premium": premium,
        "timezone": tz_name,
        "usage_date": usage_date.isoformat(),
        "reset_at_iso": reset_at_iso,
        "contacts": {
            "used": contacts_used,
            "limit": None if premium else FREE_CONTACTS_LIMIT,
            "remaining": None if premium else max(0, FREE_CONTACTS_LIMIT - contacts_used),
            "grandfathered": (not premium) and contacts_used > FREE_CONTACTS_LIMIT,
        },
        "groups": {
            "used": groups_used,
            "limit": None if premium else FREE_GROUPS_LIMIT,
            "remaining": None if premium else max(0, FREE_GROUPS_LIMIT - groups_used),
            "grandfathered": (not premium) and groups_used > FREE_GROUPS_LIMIT,
        },
        "daily_replies": {
            "used": replies_used,
            "limit": None if premium else FREE_DAILY_REPLIES_LIMIT,
            "remaining": None if premium else max(0, FREE_DAILY_REPLIES_LIMIT - replies_used),
            "reset_at_iso": reset_at_iso,
        },
        "subscription": sub,
    }
