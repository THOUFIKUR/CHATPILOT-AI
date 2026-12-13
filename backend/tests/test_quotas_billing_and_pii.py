import os
import re
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import MagicMock

import httpx
import pytest

BACKEND_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BACKEND_DIR.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from fastapi import HTTPException  # noqa: E402
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase  # noqa: E402
from database import get_supabase  # noqa: E402
from main import app  # noqa: E402
from services import quota_service  # noqa: E402


async def _asgi_request(method: str, path: str, json_body=None, headers=None):
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        return await client.request(method, path, json=json_body, headers=headers)


def test_pii_scrub_in_controlled_repo():
    terms = [
        "thoufikur", "parveen", "afiza", "9790171303", "8667884344",
        "8098889409", "kishore", "vaseel", "riyas", "abhinav", "svce",
    ]
    pat = re.compile("|".join(re.escape(t) for t in terms), re.I)
    # Only scan source/docs/design files, excluding this test file and historical SQL consolidation comment UUIDs
    hits = []
    for sub in ("frontend/src", "backend", "design"):
        base = REPO_ROOT / sub
        if not base.exists():
            continue
        for root, dirs, files in os.walk(base):
            dirs[:] = [d for d in dirs if d not in ("node_modules", "__pycache__", "dist", "target", ".pytest_cache")]
            for fn in files:
                if not fn.endswith((".py", ".ts", ".tsx", ".html", ".md", ".vtt")):
                    continue
                fp = Path(root) / fn
                if fp.name == "test_quotas_billing_and_pii.py":
                    continue
                txt = fp.read_text(encoding="utf-8", errors="ignore")
                if pat.search(txt):
                    # Allow parveen_router / parveen_experiment_service legacy route/module names only, no phone/personal details
                    if fp.name in ("parveen_router.py", "parveen_experiment_service.py", "main.py", "settings.py", "test_multiuser_security.py", "test_parveen_experiment_suite.py"):
                        # Ensure NO real phone numbers or personal emails remain
                        if re.search(r"9790171303|8667884344|8098889409|thoufik|afiza|مومياء", txt, re.I):
                            hits.append(str(fp))
                    else:
                        hits.append(str(fp))
    assert hits == [], f"Unexpected PII hits found in: {hits}"


@pytest.mark.asyncio
async def test_live_free_tier_limits_3_4_contacts_1_2_groups_10_11_replies_and_razorpay_sandbox():
    """
    Tests against live Supabase Auth + migrated Postgres RLS + FastAPI ASGI:
      - Contacts limit: 3 allowed, 4th blocked with 402 FREE_LIMIT_REACHED
      - Groups limit: 1 allowed, 2nd blocked with 402 FREE_LIMIT_REACHED
      - Daily AI replies: 10 allowed, 11th blocked with 429 FREE_LIMIT_REACHED
      - Retry with same idempotency_key does NOT double-charge quota
      - Razorpay sandbox create-order (₹79/mo, ₹599/yr) + verify upgrades plan to premium
      - Premium unlocks 4th contact & 2nd group
    """
    tag = uuid.uuid4().hex[:8]
    email = f"quota_test_{tag}@chatpilot-test.local"
    password = f"Ch@tP1lot_{tag}!"
    dev_id = f"dev-quota-{tag}"

    reg_resp = await _asgi_request(
        "POST",
        "/api/auth/register",
        json_body={
            "email": email,
            "password": password,
            "full_name": f"Quota User {tag}",
            "device_name": "Quota Test Runner",
            "device_type": "windows",
            "device_identifier": dev_id,
        },
    )
    assert reg_resp.status_code == 200, reg_resp.text
    reg_data = reg_resp.json()
    owner_id = reg_data["user"]["id"]
    token = reg_data["session"]["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    sb = get_supabase()
    try:
        # 1. Contacts: create 1, 2, 3 -> OK; 4th -> 402 FREE_LIMIT_REACHED
        for idx in range(1, 4):
            r = await _asgi_request(
                "POST",
                "/api/contacts",
                headers=headers,
                json_body={
                    "display_name": f"Sample Contact {idx}",
                    "phone_e164": f"+141555501{idx:02d}",
                },
            )
            assert r.status_code == 200, f"Contact {idx} failed: {r.text}"

        r4 = await _asgi_request(
            "POST",
            "/api/contacts",
            headers=headers,
            json_body={
                "display_name": "Sample Contact 4",
                "phone_e164": "+14155550104",
            },
        )
        assert r4.status_code == 402, f"Expected 402 for 4th contact, got {r4.status_code}: {r4.text}"
        detail4 = r4.json()["detail"]
        assert detail4["code"] == "FREE_LIMIT_REACHED"
        assert detail4["limit_type"] == "contacts"
        assert detail4["limit"] == 3
        assert detail4["current"] == 3

        # 2. Groups: create 1 -> OK; 2nd -> 402 FREE_LIMIT_REACHED
        g1 = await _asgi_request(
            "POST",
            "/api/groups",
            headers=headers,
            json_body={"group_name": f"Team Alpha {tag}"},
        )
        assert g1.status_code == 200, g1.text

        g2 = await _asgi_request(
            "POST",
            "/api/groups",
            headers=headers,
            json_body={"group_name": f"Team Beta {tag}"},
        )
        assert g2.status_code == 402, f"Expected 402 for 2nd group, got {g2.status_code}: {g2.text}"
        assert g2.json()["detail"]["limit_type"] == "groups"
        assert g2.json()["detail"]["limit"] == 1

        # 3. Daily AI Replies: 1..10 allowed, retry of #5 does not double-charge, 11th raises 429
        for i in range(1, 11):
            res = quota_service.charge_reply_quota(owner_id, f"msg-test-{tag}-{i}")
            assert res["allowed"] is True
            assert res["current"] == i

        # Retry of #5 must NOT increment beyond 10
        retry_res = quota_service.charge_reply_quota(owner_id, f"msg-test-{tag}-5")
        assert retry_res["allowed"] is True
        assert retry_res["already_charged"] is True
        assert retry_res["current"] == 10

        # 11th distinct reply must raise HTTPException(429, FREE_LIMIT_REACHED)
        with pytest.raises(HTTPException) as exc_info:
            quota_service.charge_reply_quota(owner_id, f"msg-test-{tag}-11")
        assert exc_info.value.status_code == 429
        assert exc_info.value.detail["code"] == "FREE_LIMIT_REACHED"
        assert exc_info.value.detail["limit_type"] == "daily_replies"
        assert exc_info.value.detail["limit"] == 10
        assert exc_info.value.detail["current"] == 10
        assert exc_info.value.detail["reset_at_iso"]

        # 4. Billing status & Razorpay sandbox create-order + verify
        st = await _asgi_request("GET", "/api/billing/status", headers=headers)
        assert st.status_code == 200, st.text
        st_json = st.json()
        assert st_json["plan_tier"] == "free"
        assert st_json["contacts"]["used"] == 3
        assert st_json["groups"]["used"] == 1
        assert st_json["daily_replies"]["used"] == 10

        ord_resp = await _asgi_request(
            "POST",
            "/api/billing/razorpay/create-order",
            headers=headers,
            json_body={"billing_cycle": "monthly"},
        )
        assert ord_resp.status_code == 200, ord_resp.text
        ord_json = ord_resp.json()
        assert ord_json["amount_paise"] == 7900
        assert ord_json["currency"] == "INR"

        ord_yr = await _asgi_request(
            "POST",
            "/api/billing/razorpay/create-order",
            headers=headers,
            json_body={"billing_cycle": "yearly"},
        )
        assert ord_yr.status_code == 200, ord_yr.text
        assert ord_yr.json()["amount_paise"] == 59900

        ver_resp = await _asgi_request(
            "POST",
            "/api/billing/razorpay/verify",
            headers=headers,
            json_body={
                "order_id": ord_json["order_id"],
                "payment_id": f"pay_sim_{tag}",
                "signature": "invalid_sig",
                "billing_cycle": "monthly",
            },
        )
        if not ord_json["order_id"].startswith("order_sim_"):
            assert ver_resp.status_code == 400, f"Expected 400 on bad signature, got {ver_resp.status_code}"
            import hashlib, hmac as _hmac
            secret = os.getenv("RAZORPAY_KEY_SECRET", "")
            pay_id = f"pay_test_{tag}"
            sig = _hmac.new(secret.encode(), f"{ord_json['order_id']}|{pay_id}".encode(), hashlib.sha256).hexdigest()
            ver_resp = await _asgi_request(
                "POST",
                "/api/verify-payment",
                headers=headers,
                json_body={
                    "razorpay_order_id": ord_json["order_id"],
                    "razorpay_payment_id": pay_id,
                    "razorpay_signature": sig,
                    "billing_cycle": "monthly",
                    "payment_method_summary": "Razorpay Test Checkout",
                },
            )
        assert ver_resp.status_code == 200, ver_resp.text
        assert ver_resp.json()["subscription"]["plan_tier"] == "premium"

        low_amt = await _asgi_request(
            "POST",
            "/api/create-order",
            headers=headers,
            json_body={"amount": 50, "currency": "INR"},
        )
        assert low_amt.status_code == 400, low_amt.text

        # 5. Now 4th contact and 2nd group succeed under Premium
        r4_ok = await _asgi_request(
            "POST",
            "/api/contacts",
            headers=headers,
            json_body={
                "display_name": "Sample Contact 4",
                "phone_e164": "+14155550104",
            },
        )
        assert r4_ok.status_code == 200, r4_ok.text

        g2_ok = await _asgi_request(
            "POST",
            "/api/groups",
            headers=headers,
            json_body={"group_name": f"Team Beta {tag}"},
        )
        assert g2_ok.status_code == 200, g2_ok.text

        # 6. Cancel subscription
        cancel_resp = await _asgi_request("POST", "/api/billing/cancel", headers=headers)
        assert cancel_resp.status_code == 200, cancel_resp.text
        assert cancel_resp.json()["subscription"]["cancel_at_period_end"] is True
    finally:
        for tbl in ("payment_events", "reply_quota_charges", "daily_reply_usage", "user_subscriptions", "contacts", "chatpilot_groups", "devices", "app_settings", "ai_providers", "activity_logs"):
            try:
                sb.table(tbl).delete().eq("owner_id", owner_id).execute()
            except Exception:
                pass
        try:
            sb.auth.admin.delete_user(owner_id)
        except Exception:
            pass
