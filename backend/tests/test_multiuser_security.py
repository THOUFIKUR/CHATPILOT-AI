"""
Multi-User Authentication, Tenant Isolation & Security Verification Suite
=========================================================================
Implements all 14 security and isolation tests from Part 11 of the specification
plus companion device authentication checks against the FastAPI ASGI app
(`backend/main.py`) and live Supabase Auth + PostgREST.

Rules enforced:
- Creates disposable test accounts (test_iso_a_<uuid>@chatpilot-test.local,
  test_iso_b_<uuid>@chatpilot-test.local) and ALWAYS deletes their DB rows and
  Supabase Auth accounts in `finally` teardown.
- NEVER modifies or deletes legacy owner `2b1d6345-be7c-44e6-ac31-3db4e9145b44`
  records (read-only count verification only).
- Does NOT print or log secrets (`SUPABASE_SECRET_KEY`, `custom_api_key`, tokens).
"""

from __future__ import annotations

import asyncio
import base64
import json
import sys
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from unittest.mock import AsyncMock, patch

import httpx
import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

# Ensure backend/ is on sys.path before importing FastAPI app and services
REPO_ROOT = Path(__file__).resolve().parents[2]
BACKEND_DIR = REPO_ROOT / "backend"
FRONTEND_DIR = REPO_ROOT / "frontend"
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import auth_dependencies  # noqa: E402
import config  # noqa: E402
from database import get_supabase  # noqa: E402
from main import app  # noqa: E402
from services.ai_manager import ai_manager  # noqa: E402

LEGACY_OWNER_ID = "2b1d6345-be7c-44e6-ac31-3db4e9145b44"
LEGACY_AUDIT_PATH = BACKEND_DIR / "backups" / "legacy_ownership_audit_20261213.json"

# Tables cleaned up strictly for disposable test user UUIDs in dependency-safe order
_USER_CLEANUP_TABLES = (
    "reply_drafts",
    "messages",
    "conversations",
    "contact_memory",
    "contact_prompts",
    "writing_samples",
    "conversation_summaries",
    "activity_logs",
    "integration_events",
    "ai_usage_logs",
    "ai_providers",
    "app_settings",
    "assistant_session_messages",
    "assistant_sessions",
    "chatpilot_groups",
    "contacts",
    "devices",
)


@dataclass
class IsolatedUserAccount:
    label: str
    id: str
    email: str
    password: str
    name: str
    access_token: str
    refresh_token: str
    device_identifier: str
    companion_token: Optional[str] = None

    def headers(self) -> Dict[str, str]:
        return {"Authorization": f"Bearer {self.access_token}"}


@dataclass
class SecurityTestContext:
    user_a: IsolatedUserAccount
    user_b: IsolatedUserAccount
    legacy_contacts_before: int
    legacy_conversations_before: int
    has_devices_token_hash: bool
    has_ai_providers_custom_api_key: bool
    shared: Dict[str, Any] = field(default_factory=dict)


def _asgi_request(
    method: str,
    path: str,
    headers: Optional[Dict[str, str]] = None,
    json_body: Optional[Any] = None,
    params: Optional[Dict[str, Any]] = None,
    files: Optional[Dict[str, Any]] = None,
) -> httpx.Response:
    """Execute a synchronous HTTP request against the FastAPI ASGI app."""

    async def _do() -> httpx.Response:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://testserver",
            timeout=30.0,
        ) as client:
            return await client.request(
                method=method,
                url=path,
                headers=headers,
                json=json_body,
                params=params,
                files=files,
            )

    return asyncio.run(_do())


def _probe_column_exists(table: str, column: str) -> bool:
    """Read-only check whether a post-migration column exists in remote Supabase."""
    try:
        get_supabase().table(table).select(column).limit(1).execute()
        return True
    except Exception:
        return False


def _legacy_counts() -> Tuple[int, int]:
    """Read-only exact count check for legacy owner 2b1d6345."""
    sb = get_supabase()
    c_res = (
        sb.table("contacts")
        .select("id", count="exact")
        .eq("owner_id", LEGACY_OWNER_ID)
        .execute()
    )
    conv_res = (
        sb.table("conversations")
        .select("id", count="exact")
        .eq("owner_id", LEGACY_OWNER_ID)
        .execute()
    )
    return int(c_res.count or 0), int(conv_res.count or 0)


def _cleanup_user_records(owner_id: str) -> None:
    """Delete all database rows owned strictly by a disposable test user UUID."""
    if not owner_id or owner_id == LEGACY_OWNER_ID:
        raise RuntimeError("Refusing to clean up empty or legacy owner_id")

    sb = get_supabase()
    for table in _USER_CLEANUP_TABLES:
        try:
            sb.table(table).delete().eq("owner_id", owner_id).execute()
        except Exception:
            pass

    for local_file in (
        BACKEND_DIR / "data" / f"parveen_state_{owner_id}.json",
        BACKEND_DIR / "data" / f"file_index_{owner_id}.json",
    ):
        try:
            if local_file.exists():
                local_file.unlink()
        except Exception:
            pass


def _register_disposable_user(label: str, tag: str) -> IsolatedUserAccount:
    email = f"test_iso_{label.lower()}_{tag}@chatpilot-test.local"
    password = f"Ch@tP1lot_{tag}_{label}!"
    full_name = f"Isolation User {label.upper()}"
    device_id = f"dev-iso-{label.lower()}-{tag}"

    resp = _asgi_request(
        "POST",
        "/api/auth/register",
        json_body={
            "email": email,
            "password": password,
            "full_name": full_name,
            "device_name": f"Test Device {label.upper()}",
            "device_type": "windows",
            "device_identifier": device_id,
        },
    )
    assert resp.status_code == 200, f"Registration failed for {label}: {resp.status_code} {resp.text}"
    payload = resp.json()
    user_info = payload.get("user") or {}
    session_info = payload.get("session") or {}
    uid = user_info.get("id")
    access_token = session_info.get("access_token") or ""
    refresh_token = session_info.get("refresh_token") or ""

    if not access_token:
        login_resp = _asgi_request(
            "POST",
            "/api/auth/login",
            json_body={
                "email": email,
                "password": password,
                "device_name": f"Test Device {label.upper()}",
                "device_type": "windows",
                "device_identifier": device_id,
            },
        )
        assert login_resp.status_code == 200, f"Fallback login failed: {login_resp.text}"
        login_data = login_resp.json()
        access_token = (login_data.get("session") or {}).get("access_token", "")
        refresh_token = (login_data.get("session") or {}).get("refresh_token", "")
        companion_token = login_data.get("companion_token")
    else:
        companion_token = payload.get("companion_token")

    assert uid, f"Missing user ID for {label}"
    assert access_token, f"Missing access_token for {label}"

    return IsolatedUserAccount(
        label=label,
        id=str(uuid.UUID(uid)),
        email=email,
        password=password,
        name=full_name,
        access_token=access_token,
        refresh_token=refresh_token,
        device_identifier=device_id,
        companion_token=companion_token,
    )


@pytest.fixture(scope="module")
def sec_ctx():
    """
    Provisions two disposable test accounts (User A and User B) against live
    Supabase Auth + FastAPI ASGI app, and guarantees deletion in `finally`.
    """
    tag = uuid.uuid4().hex[:10]
    legacy_contacts_before, legacy_conversations_before = _legacy_counts()
    has_token_hash = _probe_column_exists("devices", "token_hash")
    has_custom_api_key = _probe_column_exists("ai_providers", "custom_api_key")

    user_a: Optional[IsolatedUserAccount] = None
    user_b: Optional[IsolatedUserAccount] = None

    try:
        user_a = _register_disposable_user("a", tag)
        user_b = _register_disposable_user("b", tag)

        yield SecurityTestContext(
            user_a=user_a,
            user_b=user_b,
            legacy_contacts_before=legacy_contacts_before,
            legacy_conversations_before=legacy_conversations_before,
            has_devices_token_hash=has_token_hash,
            has_ai_providers_custom_api_key=has_custom_api_key,
        )
    finally:
        admin_sb = get_supabase()
        for user in (user_a, user_b):
            if user is not None:
                try:
                    _cleanup_user_records(user.id)
                except Exception:
                    pass
                try:
                    admin_sb.auth.admin.delete_user(user.id)
                except Exception:
                    pass


# ---------------------------------------------------------------------------
# TEST 1 — Registration & Distinct UUIDs
# ---------------------------------------------------------------------------
def test_01_registration_distinct_uuids(sec_ctx: SecurityTestContext):
    """TEST 1: User A and User B receive distinct verified Supabase Auth UUIDs."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    assert ua.id != ub.id
    assert ua.email != ub.email
    assert str(uuid.UUID(ua.id)) == ua.id
    assert str(uuid.UUID(ub.id)) == ub.id

    verified_a = auth_dependencies.verify_supabase_jwt(ua.access_token)
    verified_b = auth_dependencies.verify_supabase_jwt(ub.access_token)
    assert verified_a.id == ua.id
    assert verified_b.id == ub.id
    assert verified_a.email == ua.email
    assert verified_b.email == ub.email


# ---------------------------------------------------------------------------
# TEST 2 — Contacts Isolation
# ---------------------------------------------------------------------------
def test_02_contacts_isolation(sec_ctx: SecurityTestContext):
    """TEST 2: Contacts created under User A are invisible to User B and vice versa."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    r_a1 = _asgi_request(
        "POST",
        "/api/contacts",
        headers=ua.headers(),
        json_body={
            "display_name": "Alice IsoA",
            "phone_e164": "+919000100001",
            "is_selected": True,
            "auto_reply_enabled": True,
            "reply_mode": "approval",
        },
    )
    assert r_a1.status_code == 200, r_a1.text
    contact_a1 = r_a1.json()
    assert contact_a1["owner_id"] == ua.id

    r_a2 = _asgi_request(
        "POST",
        "/api/contacts",
        headers=ua.headers(),
        json_body={
            "display_name": "Bob IsoA",
            "phone_e164": "+919000100002",
        },
    )
    assert r_a2.status_code == 200, r_a2.text
    contact_a2 = r_a2.json()
    assert contact_a2["owner_id"] == ua.id

    # User B sees 0 of User A's contacts
    list_b_before = _asgi_request("GET", "/api/contacts", headers=ub.headers())
    assert list_b_before.status_code == 200
    b_ids_before = {c["id"] for c in list_b_before.json()}
    assert contact_a1["id"] not in b_ids_before
    assert contact_a2["id"] not in b_ids_before
    assert len(b_ids_before) == 0

    # Create contact under User B (even with same phone number as User A's contact)
    r_b1 = _asgi_request(
        "POST",
        "/api/contacts",
        headers=ub.headers(),
        json_body={
            "display_name": "Charlie IsoB",
            "phone_e164": "+919000100001",
        },
    )
    assert r_b1.status_code == 200, r_b1.text
    contact_b1 = r_b1.json()
    assert contact_b1["owner_id"] == ub.id
    assert contact_b1["id"] != contact_a1["id"]

    # User A cannot retrieve or mutate User B's contact
    list_a = _asgi_request("GET", "/api/contacts", headers=ua.headers())
    assert list_a.status_code == 200
    a_ids = {c["id"] for c in list_a.json()}
    assert {contact_a1["id"], contact_a2["id"]}.issubset(a_ids)
    assert contact_b1["id"] not in a_ids

    assert _asgi_request(
        "PUT",
        f"/api/contacts/{contact_b1['id']}",
        headers=ua.headers(),
        json_body={"display_name": "Hijacked"},
    ).status_code in (403, 404)

    assert _asgi_request(
        "DELETE",
        f"/api/contacts/{contact_b1['id']}",
        headers=ua.headers(),
    ).status_code in (403, 404)

    sec_ctx.shared["contact_a1"] = contact_a1
    sec_ctx.shared["contact_b1"] = contact_b1


# ---------------------------------------------------------------------------
# TEST 3 — Conversations Isolation
# ---------------------------------------------------------------------------
def test_03_conversations_isolation(sec_ctx: SecurityTestContext):
    """TEST 3: Conversations created via chat import are strictly isolated across User A and User B."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    imp_a = _asgi_request(
        "POST",
        "/api/import/execute",
        headers=ua.headers(),
        json_body={
            "user_sender_name": ua.name,
            "contact_display_name": "Alice IsoA",
            "phone_or_jid": "919000100001@s.whatsapp.net",
            "messages": [
                {
                    "sender": "Alice IsoA",
                    "body": "Hey User A secret message alpha-991",
                    "raw_timestamp": "2026-12-13 10:00:00",
                },
                {
                    "sender": ua.name,
                    "body": "Sure da machi, let us meet tomorrow at 5",
                    "raw_timestamp": "2026-12-13 10:01:00",
                },
            ],
        },
    )
    assert imp_a.status_code == 200, imp_a.text
    imp_a_data = imp_a.json()
    conv_a_id = imp_a_data["conversation_id"]
    assert conv_a_id

    imp_b = _asgi_request(
        "POST",
        "/api/import/execute",
        headers=ub.headers(),
        json_body={
            "user_sender_name": ub.name,
            "contact_display_name": "Charlie IsoB",
            "phone_or_jid": "919000100001@s.whatsapp.net",
            "messages": [
                {
                    "sender": "Charlie IsoB",
                    "body": "Hey User B secret message beta-772",
                    "raw_timestamp": "2026-12-13 10:05:00",
                },
                {
                    "sender": ub.name,
                    "body": "Sounds good, talk soon beta",
                    "raw_timestamp": "2026-12-13 10:06:00",
                },
            ],
        },
    )
    assert imp_b.status_code == 200, imp_b.text
    imp_b_data = imp_b.json()
    conv_b_id = imp_b_data["conversation_id"]
    assert conv_b_id
    assert conv_a_id != conv_b_id

    sec_ctx.shared["conv_a_id"] = conv_a_id
    sec_ctx.shared["conv_b_id"] = conv_b_id
    sec_ctx.shared["imp_contact_a_id"] = imp_a_data["contact_id"]
    sec_ctx.shared["imp_contact_b_id"] = imp_b_data["contact_id"]

    convs_a = _asgi_request("GET", "/api/conversations", headers=ua.headers())
    convs_b = _asgi_request("GET", "/api/conversations", headers=ub.headers())
    assert convs_a.status_code == 200, convs_a.text
    assert convs_b.status_code == 200, convs_b.text

    a_conv_ids = {c["id"] for c in convs_a.json()}
    b_conv_ids = {c["id"] for c in convs_b.json()}
    assert conv_a_id in a_conv_ids and conv_b_id not in a_conv_ids
    assert conv_b_id in b_conv_ids and conv_a_id not in b_conv_ids


# ---------------------------------------------------------------------------
# TEST 4 — Messages Isolation
# ---------------------------------------------------------------------------
def test_04_messages_isolation(sec_ctx: SecurityTestContext):
    """TEST 4: Messages under User A's conversation return 404/403 to User B (and vice versa)."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b
    conv_a_id = sec_ctx.shared["conv_a_id"]
    conv_b_id = sec_ctx.shared["conv_b_id"]

    msg_a = _asgi_request(
        "GET", "/api/messages", headers=ua.headers(), params={"conversation_id": conv_a_id}
    )
    assert msg_a.status_code == 200
    a_msgs = msg_a.json()
    assert len(a_msgs) >= 2
    assert all(m["owner_id"] == ua.id for m in a_msgs)
    sec_ctx.shared["msg_a_id"] = a_msgs[0]["id"]

    msg_b = _asgi_request(
        "GET", "/api/messages", headers=ub.headers(), params={"conversation_id": conv_b_id}
    )
    assert msg_b.status_code == 200
    b_msgs = msg_b.json()
    assert len(b_msgs) >= 2
    assert all(m["owner_id"] == ub.id for m in b_msgs)
    sec_ctx.shared["msg_b_id"] = b_msgs[0]["id"]

    cross_b_reads_a = _asgi_request(
        "GET", "/api/messages", headers=ub.headers(), params={"conversation_id": conv_a_id}
    )
    assert cross_b_reads_a.status_code in (403, 404)
    assert "alpha-991" not in cross_b_reads_a.text

    cross_a_reads_b = _asgi_request(
        "GET", "/api/messages", headers=ua.headers(), params={"conversation_id": conv_b_id}
    )
    assert cross_a_reads_b.status_code in (403, 404)
    assert "beta-772" not in cross_a_reads_b.text


# ---------------------------------------------------------------------------
# TEST 5 — Memories & Writing Samples Isolation
# ---------------------------------------------------------------------------
def test_05_memories_and_writing_samples_isolation(sec_ctx: SecurityTestContext):
    """TEST 5: Contact memory and writing samples/style profiles are isolated per account."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b
    contact_a_id = sec_ctx.shared["imp_contact_a_id"]
    contact_b_id = sec_ctx.shared["imp_contact_b_id"]

    # Create memory for User A
    mem_create = _asgi_request(
        "POST",
        "/api/memory",
        headers=ua.headers(),
        json_body={
            "contact_id": contact_a_id,
            "memory_key": "secret_project_a",
            "memory_value": "TopSecretAlphaMemory",
            "confidence": 0.95,
        },
    )
    assert mem_create.status_code == 200, mem_create.text
    mem_a = mem_create.json()
    assert mem_a["owner_id"] == ua.id
    sec_ctx.shared["mem_a_id"] = mem_a["id"]

    # User B cannot see, query, add to, or delete User A's memory
    b_mem_list = _asgi_request("GET", "/api/memory", headers=ub.headers())
    assert b_mem_list.status_code == 200
    assert all(m["id"] != mem_a["id"] for m in b_mem_list.json())
    assert "TopSecretAlphaMemory" not in b_mem_list.text

    assert _asgi_request(
        "GET", "/api/memory", headers=ub.headers(), params={"contact_id": contact_a_id}
    ).status_code in (403, 404)

    assert _asgi_request(
        "POST",
        "/api/memory",
        headers=ub.headers(),
        json_body={
            "contact_id": contact_a_id,
            "memory_key": "injected",
            "memory_value": "bad",
        },
    ).status_code in (403, 404)

    assert _asgi_request(
        "DELETE", f"/api/memory/{mem_a['id']}", headers=ub.headers()
    ).status_code in (403, 404)

    # Confirm User A's memory still exists
    a_mem_after = _asgi_request(
        "GET", "/api/memory", headers=ua.headers(), params={"contact_id": contact_a_id}
    )
    assert a_mem_after.status_code == 200
    assert any(m["id"] == mem_a["id"] for m in a_mem_after.json())

    # Writing samples / style isolation
    style_a = _asgi_request("GET", f"/api/memory/style/{contact_a_id}", headers=ua.headers())
    assert style_a.status_code == 200
    assert "Sure da machi" in json.dumps(style_a.json())

    style_b_on_a = _asgi_request("GET", f"/api/memory/style/{contact_a_id}", headers=ub.headers())
    assert style_b_on_a.status_code in (403, 404)

    style_b = _asgi_request("GET", f"/api/memory/style/{contact_b_id}", headers=ub.headers())
    assert style_b.status_code == 200
    assert "Sure da machi" not in json.dumps(style_b.json())


# ---------------------------------------------------------------------------
# TEST 6 — Settings & AI Providers Isolation + Secret Hygiene
# ---------------------------------------------------------------------------
def test_06_settings_and_ai_providers_isolation(sec_ctx: SecurityTestContext):
    """
    TEST 6: Independent app_settings and ai_providers per account; custom_api_key
    secrets are never returned in GET/PUT responses (has_custom_key only).
    """
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    # App settings isolation
    set_a = _asgi_request(
        "POST",
        "/api/settings",
        headers=ua.headers(),
        json_body={"auto_reply": True, "reply_delay_seconds": 7, "user_name": "IsoUserA"},
    )
    assert set_a.status_code == 200
    assert set_a.json()["reply_delay_seconds"] == 7

    get_b_sett = _asgi_request("GET", "/api/settings", headers=ub.headers())
    assert get_b_sett.status_code == 200
    assert get_b_sett.json().get("auto_reply") is False
    assert get_b_sett.json().get("reply_delay_seconds") != 7

    set_b = _asgi_request(
        "POST",
        "/api/settings",
        headers=ub.headers(),
        json_body={"auto_reply": False, "reply_delay_seconds": 11, "user_name": "IsoUserB"},
    )
    assert set_b.status_code == 200

    get_a_sett = _asgi_request("GET", "/api/settings", headers=ua.headers())
    assert get_a_sett.status_code == 200
    assert get_a_sett.json().get("auto_reply") is True
    assert get_a_sett.json().get("reply_delay_seconds") == 7

    # Auto-reply status isolation
    ar_a = _asgi_request("GET", "/api/auto-reply/status", headers=ua.headers())
    ar_b = _asgi_request("GET", "/api/auto-reply/status", headers=ub.headers())
    assert ar_a.status_code == 200 and ar_b.status_code == 200
    assert ar_a.json()["auto_reply_enabled"] is True
    assert ar_b.json()["auto_reply_enabled"] is False

    # AI providers isolation
    prov_a_resp = _asgi_request("GET", "/api/ai/providers", headers=ua.headers())
    prov_b_resp = _asgi_request("GET", "/api/ai/providers", headers=ub.headers())
    assert prov_a_resp.status_code == 200 and prov_b_resp.status_code == 200
    prov_a = prov_a_resp.json()
    prov_b = prov_b_resp.json()
    assert len(prov_a) >= 3 and len(prov_b) >= 3
    assert all(p["owner_id"] == ua.id for p in prov_a)
    assert all(p["owner_id"] == ub.id for p in prov_b)
    for p in prov_a + prov_b:
        assert "custom_api_key" not in p
        assert "has_custom_key" in p

    prov_a_id = prov_a[0]["id"]
    prov_b_id = prov_b[0]["id"]
    assert prov_a_id != prov_b_id

    # Cross-user provider update rejected with 404
    cross_put = _asgi_request(
        "PUT",
        f"/api/ai/providers/{prov_a_id}",
        headers=ub.headers(),
        json_body={"model_name": "hijacked-model"},
    )
    assert cross_put.status_code in (403, 404)

    # Own-user model update works independently without affecting User B
    own_put = _asgi_request(
        "PUT",
        f"/api/ai/providers/{prov_a_id}",
        headers=ua.headers(),
        json_body={"model_name": "llama-3.3-70b-versatile"},
    )
    assert own_put.status_code == 200
    assert own_put.json()["model_name"] == "llama-3.3-70b-versatile"
    assert "custom_api_key" not in own_put.json()

    # Custom API key secret hygiene check
    secret_val = "sk-chatpilot-secret-key-do-not-leak-98765"
    if sec_ctx.has_ai_providers_custom_api_key:
        key_put = _asgi_request(
            "PUT",
            f"/api/ai/providers/{prov_a_id}",
            headers=ua.headers(),
            json_body={"custom_api_key": secret_val},
        )
        assert key_put.status_code == 200, key_put.text
        assert secret_val not in key_put.text
        assert "custom_api_key" not in key_put.json()
        assert key_put.json()["has_custom_key"] is True

        prov_a_after = _asgi_request("GET", "/api/ai/providers", headers=ua.headers())
        assert secret_val not in prov_a_after.text
        assert all("custom_api_key" not in p for p in prov_a_after.json())
        matched = next(p for p in prov_a_after.json() if p["id"] == prov_a_id)
        assert matched["has_custom_key"] is True

        clear_put = _asgi_request(
            "PUT",
            f"/api/ai/providers/{prov_a_id}",
            headers=ua.headers(),
            json_body={"custom_api_key": ""},
        )
        assert clear_put.status_code == 200
        assert clear_put.json()["has_custom_key"] is False
    else:
        # Pre-migration fallback verification: exercise ASGI PUT/GET /api/ai/providers
        # with an in-memory stub DB while remote ai_providers.custom_api_key awaits SQL migration.
        stub_rows = [
            {
                "id": prov_a_id,
                "owner_id": ua.id,
                "provider_name": "groq",
                "model_name": "llama-3.3-70b-versatile",
                "priority": 1,
                "is_enabled": True,
                "settings": {},
                "custom_api_key": None,
            }
        ]

        class _StubResp:
            def __init__(self, data):
                self.data = data

        class _StubProvidersQuery:
            def __init__(self, rows):
                self._rows = rows
                self._filters: Dict[str, Any] = {}
                self._update_data: Optional[Dict[str, Any]] = None

            def select(self, *_a, **_kw):
                return self

            def update(self, data):
                self._update_data = dict(data)
                return self

            def eq(self, col, val):
                self._filters[col] = val
                return self

            def order(self, *_a, **_kw):
                return self

            def execute(self):
                matched = [
                    r for r in self._rows
                    if all(r.get(k) == v for k, v in self._filters.items())
                ]
                if self._update_data is not None:
                    for r in matched:
                        r.update(self._update_data)
                return _StubResp([dict(r) for r in matched])

        class _StubProviderDB:
            def table(self, name):
                assert name == "ai_providers"
                return _StubProvidersQuery(stub_rows)

        app.dependency_overrides[auth_dependencies.get_user_supabase] = lambda: _StubProviderDB()
        try:
            key_put = _asgi_request(
                "PUT",
                f"/api/ai/providers/{prov_a_id}",
                headers=ua.headers(),
                json_body={"custom_api_key": secret_val},
            )
            assert key_put.status_code == 200, key_put.text
            assert secret_val not in key_put.text
            assert "custom_api_key" not in key_put.json()
            assert key_put.json()["has_custom_key"] is True
            assert stub_rows[0]["custom_api_key"] == secret_val

            prov_get = _asgi_request("GET", "/api/ai/providers", headers=ua.headers())
            assert prov_get.status_code == 200
            assert secret_val not in prov_get.text
            assert prov_get.json()[0]["has_custom_key"] is True

            clear_put = _asgi_request(
                "PUT",
                f"/api/ai/providers/{prov_a_id}",
                headers=ua.headers(),
                json_body={"custom_api_key": ""},
            )
            assert clear_put.status_code == 200
            assert clear_put.json()["has_custom_key"] is False
            assert stub_rows[0]["custom_api_key"] is None
        finally:
            app.dependency_overrides.pop(auth_dependencies.get_user_supabase, None)


# ---------------------------------------------------------------------------
# TEST 7 — Reply Drafts Isolation
# ---------------------------------------------------------------------------
def test_07_reply_drafts_isolation(sec_ctx: SecurityTestContext):
    """TEST 7: User B cannot read, approve, reject, or regenerate User A's reply drafts."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b
    conv_a_id = sec_ctx.shared["conv_a_id"]

    # Create a real draft for User A via /api/diagnostics/simulate with mocked LLM call
    fake_ai = AsyncMock(
        return_value={
            "content": "Sure, I will ping you shortly",
            "provider": "groq",
            "model": "qwen/qwen3.8-27b",
        }
    )
    with patch.object(ai_manager, "generate_response", fake_ai):
        sim_resp = _asgi_request(
            "POST",
            "/api/diagnostics/simulate",
            headers=ua.headers(),
            json_body={
                "sender_name": "Alice IsoA",
                "message": "Hey, can you confirm our coffee catchup?",
                "contact_id": sec_ctx.shared["imp_contact_a_id"],
                "conversation_id": conv_a_id,
            },
        )
    assert sim_resp.status_code == 200, sim_resp.text
    draft_a_id = sim_resp.json().get("draft_id")
    assert draft_a_id, f"Expected draft_id from simulate: {sim_resp.json()}"
    sec_ctx.shared["draft_a_id"] = draft_a_id

    # User A sees the draft; User B sees 0 of User A's drafts
    replies_a = _asgi_request("GET", "/api/replies", headers=ua.headers())
    replies_b = _asgi_request("GET", "/api/replies", headers=ub.headers())
    assert replies_a.status_code == 200 and replies_b.status_code == 200
    assert any(r["id"] == draft_a_id for r in replies_a.json())
    assert all(r["id"] != draft_a_id for r in replies_b.json())
    assert "Sure, I will ping you shortly" not in replies_b.text

    # User B cannot approve, reject, or regenerate User A's draft
    for endpoint in (
        f"/api/replies/{draft_a_id}/approve",
        f"/api/replies/{draft_a_id}/reject",
        f"/api/replies/{draft_a_id}/regenerate",
    ):
        with patch.object(ai_manager, "generate_response", fake_ai):
            cross = _asgi_request("POST", endpoint, headers=ub.headers(), json_body={})
        assert cross.status_code in (403, 404), f"Expected 403/404 on {endpoint}, got {cross.status_code}: {cross.text}"

    # Also test body-ID forms (/api/replies/approve, /reject, /regenerate)
    for endpoint in ("/api/replies/approve", "/api/replies/reject", "/api/replies/regenerate"):
        with patch.object(ai_manager, "generate_response", fake_ai):
            cross = _asgi_request("POST", endpoint, headers=ub.headers(), json_body={"id": draft_a_id})
        assert cross.status_code in (403, 404)

    # User A can still regenerate and approve their own draft
    with patch.object(
        ai_manager,
        "generate_response",
        AsyncMock(return_value={"content": "Updated User A draft", "provider": "groq", "model": "qwen/qwen3.8-27b"}),
    ):
        regen_a = _asgi_request("POST", f"/api/replies/{draft_a_id}/regenerate", headers=ua.headers(), json_body={})
    assert regen_a.status_code == 200, regen_a.text
    assert regen_a.json()["draft"]["draft_text"] == "Updated User A draft"


# ---------------------------------------------------------------------------
# TEST 8 — Assistant Sessions Isolation
# ---------------------------------------------------------------------------
def test_08_assistant_sessions_isolation(sec_ctx: SecurityTestContext):
    """TEST 8: User B cannot list, rename, delete, view messages, or chat in User A's assistant session (404)."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    create_a = _asgi_request(
        "POST",
        "/api/assistant/sessions",
        headers=ua.headers(),
        json_body={"title": "User A Confidential Session"},
    )
    assert create_a.status_code == 200, create_a.text
    sess_a_id = create_a.json()["id"]
    sec_ctx.shared["session_a_id"] = sess_a_id

    # User A chats in their session
    with patch.object(
        ai_manager,
        "generate_response",
        AsyncMock(return_value={"content": "Private answer for User A", "provider": "groq", "model": "qwen/qwen3.8-27b"}),
    ):
        chat_a = _asgi_request(
            "POST",
            f"/api/assistant/sessions/{sess_a_id}/chat",
            headers=ua.headers(),
            json_body={"prompt": "Summarize my contacts"},
        )
    assert chat_a.status_code == 200, chat_a.text

    # User B listing sessions sees 0 of User A's sessions
    list_b = _asgi_request("GET", "/api/assistant/sessions", headers=ub.headers())
    assert list_b.status_code == 200
    assert all(s["id"] != sess_a_id for s in list_b.json())
    assert "User A Confidential Session" not in list_b.text

    # User B receives 404 on rename, delete, get messages, and chat (/chat & /messages)
    assert _asgi_request(
        "PATCH",
        f"/api/assistant/sessions/{sess_a_id}",
        headers=ub.headers(),
        json_body={"title": "Hacked Title"},
    ).status_code == 404

    assert _asgi_request(
        "DELETE",
        f"/api/assistant/sessions/{sess_a_id}",
        headers=ub.headers(),
    ).status_code == 404

    assert _asgi_request(
        "GET",
        f"/api/assistant/sessions/{sess_a_id}/messages",
        headers=ub.headers(),
    ).status_code == 404

    assert _asgi_request(
        "POST",
        f"/api/assistant/sessions/{sess_a_id}/chat",
        headers=ub.headers(),
        json_body={"prompt": "Read User A secrets"},
    ).status_code == 404

    assert _asgi_request(
        "POST",
        f"/api/assistant/sessions/{sess_a_id}/messages",
        headers=ub.headers(),
        json_body={"message": "Read User A secrets"},
    ).status_code == 404

    # Verify User A's session title and messages remain intact
    msgs_a = _asgi_request("GET", f"/api/assistant/sessions/{sess_a_id}/messages", headers=ua.headers())
    assert msgs_a.status_code == 200
    assert len(msgs_a.json()) >= 2


# ---------------------------------------------------------------------------
# TEST 9 — Unauthorized API Requests (HTTP 401) + Companion Device Auth
# ---------------------------------------------------------------------------
def test_09_unauthorized_requests_and_companion_auth(sec_ctx: SecurityTestContext):
    """
    TEST 9: Every protected endpoint returns HTTP 401 without Bearer token, and
    /api/webhooks/whatsapp returns 401 without valid companion device credentials or Bearer token.
    Also tests companion device auth (X-Device-Id + X-Device-Token).
    """
    sample_id = str(uuid.uuid4())
    protected_routes: List[Tuple[str, str, Optional[Dict[str, Any]]]] = [
        ("GET", "/api/contacts", None),
        ("POST", "/api/contacts", {"display_name": "X"}),
        ("PUT", f"/api/contacts/{sample_id}", {"display_name": "X"}),
        ("DELETE", f"/api/contacts/{sample_id}", None),
        ("GET", "/api/groups", None),
        ("POST", "/api/groups", {"group_name": "G"}),
        ("PUT", f"/api/groups/{sample_id}", {"group_name": "G"}),
        ("DELETE", f"/api/groups/{sample_id}", None),
        ("GET", "/api/conversations", None),
        ("GET", f"/api/messages?conversation_id={sample_id}", None),
        ("GET", "/api/memory", None),
        ("POST", "/api/memory", {"memory_key": "k", "memory_value": "v"}),
        ("DELETE", f"/api/memory/{sample_id}", None),
        ("GET", f"/api/memory/style/{sample_id}", None),
        ("GET", "/api/ai/providers", None),
        ("PUT", f"/api/ai/providers/{sample_id}", {"model_name": "m"}),
        ("POST", "/api/ai/test", {"provider_name": "groq"}),
        ("POST", "/api/ai/generate", {"messages": [{"role": "user", "content": "hi"}]}),
        ("GET", "/api/ai/usage", None),
        ("GET", "/api/ai/active-model", None),
        ("POST", "/api/ai/active-model", {"provider_name": "groq", "model_name": "qwen/qwen3.8-27b"}),
        ("POST", "/api/ai/multimodal/analyze", {"mime_type": "image/png", "file_base64": ""}),
        ("POST", "/api/ai/transcribe", {"audio_base64": ""}),
        ("GET", "/api/replies", None),
        ("POST", f"/api/replies/{sample_id}/approve", {}),
        ("POST", f"/api/replies/{sample_id}/reject", {}),
        ("POST", f"/api/replies/{sample_id}/regenerate", {}),
        ("POST", "/api/import/execute", {"messages": [], "user_sender_name": "U", "contact_display_name": "C"}),
        ("GET", "/api/diagnostics", None),
        ("POST", "/api/diagnostics/simulate", {"sender_name": "A", "message": "Hi"}),
        ("GET", "/api/settings", None),
        ("POST", "/api/settings", {"auto_reply": False}),
        ("GET", "/api/auto-reply/status", None),
        ("POST", "/api/auto-reply/toggle", {"enabled": False}),
        ("GET", "/api/activity", None),
        ("POST", "/api/webhooks/whatsapp", {"sender": "Alice", "message": "Hello"}),
        ("GET", "/api/assistant/sessions", None),
        ("POST", "/api/assistant/sessions", {"title": "T"}),
        ("PATCH", f"/api/assistant/sessions/{sample_id}", {"title": "T"}),
        ("DELETE", f"/api/assistant/sessions/{sample_id}", None),
        ("GET", f"/api/assistant/sessions/{sample_id}/messages", None),
        ("POST", f"/api/assistant/sessions/{sample_id}/chat", {"prompt": "hi"}),
        ("GET", "/api/dataset/dry-run", None),
        ("POST", "/api/dataset/execute-import", {}),
        ("GET", "/api/dataset/style-profiles", None),
        ("POST", f"/api/dataset/style-profiles/{sample_id}/review", {"review_status": "approved"}),
        ("GET", "/api/dataset/relationships", None),
        ("POST", f"/api/dataset/relationships/{sample_id}/confirm", {"relationship_type": "friend"}),
        ("POST", "/api/dataset/policy/classify", {"message": "hi"}),
        ("GET", "/api/experiment/parveen/status", None),
        ("POST", "/api/experiment/parveen/start", None),
        ("POST", "/api/experiment/parveen/stop", None),
        ("POST", "/api/experiment/parveen/mode", None),
        ("POST", "/api/experiment/parveen/emergency-stop", None),
        ("POST", "/api/experiment/parveen/reset", None),
        ("POST", "/api/experiment/parveen/simulate-notification", {"message": "hi"}),
        ("GET", "/api/experiment/parveen/diagnostics", None),
        ("POST", "/api/auth/pair-device", {"device_identifier": "dev-x"}),
        ("POST", "/api/auth/validate-session", {"device_identifier": "dev-x"}),
        ("POST", "/api/auth/change-password", {"current_password": "x", "new_password": "y"}),
        ("POST", "/api/auth/logout", {"device_identifier": "dev-x"}),
        ("GET", "/api/auth/active-device", None),
        ("POST", "/api/auth/reset-password", {"new_password": "newpassword123", "email": "a@b.com"}),
        ("GET", "/api/connectors", None),
        ("PUT", f"/api/connectors/{sample_id}/status", {"status": "connected"}),
        ("POST", f"/api/connectors/{sample_id}/toggle", {"enabled": True}),
        ("POST", f"/api/connectors/{sample_id}/test", None),
        ("POST", "/api/connectors/mcp/add", {"name": "m", "command_or_url": "http://localhost"}),
        ("POST", "/api/connectors/execute", {"tool_name": "t", "arguments": {}}),
    ]

    for method, path, body in protected_routes:
        resp = _asgi_request(method, path, json_body=body)
        assert resp.status_code == 401, f"Expected 401 on {method} {path}, got {resp.status_code}: {resp.text}"

    # Multipart /api/import/preview also requires auth
    preview_unauth = _asgi_request(
        "POST",
        "/api/import/preview",
        files={"file": ("chat.txt", b"12/13/26, 10:00 AM - Alice: Hi\n", "text/plain")},
    )
    assert preview_unauth.status_code == 401

    # Public /api/health must not leak private contact counts
    health = _asgi_request("GET", "/api/health")
    assert health.status_code == 200
    assert "contacts_count" not in health.json()

    # Post-migration Supabase REST anon key must be denied (401 / 42501)
    anon_headers = {
        "apikey": config.settings.SUPABASE_PUBLISHABLE_KEY,
        "Authorization": f"Bearer {config.settings.SUPABASE_PUBLISHABLE_KEY}",
    }
    for tbl in (
        "contacts",
        "conversations",
        "messages",
        "ai_providers",
        "devices",
        "app_settings",
        "assistant_sessions",
        "reply_drafts",
    ):
        anon_res = httpx.get(
            f"{config.settings.SUPABASE_URL.rstrip('/')}/rest/v1/{tbl}?select=id&limit=1",
            headers=anon_headers,
            timeout=10.0,
        )
        assert anon_res.status_code == 401, f"Expected anon 401 on {tbl}, got {anon_res.status_code}: {anon_res.text}"
        assert "42501" in anon_res.text

    # Forged unsigned/tampered JWT rejected with 401
    fake_jwt = base64.urlsafe_b64encode(b'{"alg":"none"}').decode().rstrip("=") + "." + base64.urlsafe_b64encode(
        json.dumps({"sub": sec_ctx.user_a.id, "aud": "authenticated", "exp": int(time.time()) + 3600}).encode()
    ).decode().rstrip("=") + "."
    assert _asgi_request("GET", "/api/contacts", headers={"Authorization": f"Bearer {fake_jwt}"}).status_code == 401

    # Companion device header checks on /api/webhooks/whatsapp
    assert _asgi_request(
        "POST",
        "/api/webhooks/whatsapp",
        headers={"X-Device-Id": sec_ctx.user_a.device_identifier},
        json_body={"sender": "Alice", "message": "Hi"},
    ).status_code == 401

    assert _asgi_request(
        "POST",
        "/api/webhooks/whatsapp",
        headers={"X-Device-Id": sec_ctx.user_a.device_identifier, "X-Device-Token": "wrong-token"},
        json_body={"sender": "Alice", "message": "Hi"},
    ).status_code == 401

    # Valid Bearer JWT works on /api/webhooks/whatsapp (test_mode=True)
    wh_bearer = _asgi_request(
        "POST",
        "/api/webhooks/whatsapp",
        headers=sec_ctx.user_a.headers(),
        json_body={"sender": "Alice IsoA", "message": "Ping", "test_mode": True},
    )
    assert wh_bearer.status_code == 200, wh_bearer.text

    # Companion device X-Device-Id + X-Device-Token verification
    if sec_ctx.has_devices_token_hash and sec_ctx.user_a.companion_token:
        wh_dev = _asgi_request(
            "POST",
            "/api/webhooks/whatsapp",
            headers={
                "X-Device-Id": sec_ctx.user_a.device_identifier,
                "X-Device-Token": sec_ctx.user_a.companion_token,
            },
            json_body={"sender": "Alice IsoA", "message": "Companion ping", "test_mode": True},
        )
        assert wh_dev.status_code == 200, wh_dev.text
    else:
        # Pre-migration DB check: verify SHA-256 companion auth logic via auth_dependencies
        raw_tok = "companion-secret-token-test-123"
        tok_hash = auth_dependencies.hash_companion_token(raw_tok)

        class _StubResult:
            def __init__(self, data):
                self.data = data

        class _StubDevicesQuery:
            def __init__(self, rows):
                self._rows = rows
                self._filters = {}

            def select(self, *_a, **_kw):
                return self

            def eq(self, col, val):
                self._filters[col] = val
                return self

            def execute(self):
                matched = [
                    r for r in self._rows
                    if all(r.get(k) == v for k, v in self._filters.items())
                ]
                return _StubResult(matched)

        class _StubSB:
            def __init__(self, rows):
                self._rows = rows

            def table(self, name):
                assert name == "devices"
                return _StubDevicesQuery(self._rows)

        active_rows = [
            {
                "id": "dev-row-1",
                "owner_id": sec_ctx.user_a.id,
                "device_identifier": sec_ctx.user_a.device_identifier,
                "device_name": "Test Device A",
                "is_active": True,
                "token_hash": tok_hash,
            }
        ]
        with patch.object(auth_dependencies, "get_supabase", return_value=_StubSB(active_rows)):
            resolved = auth_dependencies.get_companion_device_owner(
                x_device_id=sec_ctx.user_a.device_identifier,
                x_device_token=raw_tok,
                authorization=None,
            )
            assert resolved.id == sec_ctx.user_a.id

            # Revoked device (is_active=False) must be rejected with 401
            active_rows[0]["is_active"] = False
            with pytest.raises(Exception) as exc_info:
                auth_dependencies.get_companion_device_owner(
                    x_device_id=sec_ctx.user_a.device_identifier,
                    x_device_token=raw_tok,
                    authorization=None,
                )
            assert getattr(exc_info.value, "status_code", None) == 401


# ---------------------------------------------------------------------------
# TEST 10 — Forged Ownership Rejection / Server-Side Override
# ---------------------------------------------------------------------------
def test_10_forged_ownership_ignored(sec_ctx: SecurityTestContext):
    """TEST 10: Sending User A's UUID in owner_id/user_id as User B is ignored; record belongs strictly to User B."""
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    # Forged owner_id/user_id on contact creation
    c_resp = _asgi_request(
        "POST",
        "/api/contacts",
        headers=ub.headers(),
        json_body={
            "display_name": "Forged Owner Contact",
            "phone_e164": "+919000100099",
            "owner_id": ua.id,
            "user_id": ua.id,
        },
    )
    assert c_resp.status_code == 200, c_resp.text
    forged_c = c_resp.json()
    assert forged_c["owner_id"] == ub.id
    assert forged_c["owner_id"] != ua.id

    # User A must NOT see that contact
    a_contacts = _asgi_request("GET", "/api/contacts", headers=ua.headers()).json()
    assert all(c["id"] != forged_c["id"] for c in a_contacts)

    # Forged owner_id/user_id on group creation
    g_resp = _asgi_request(
        "POST",
        "/api/groups",
        headers=ub.headers(),
        json_body={
            "group_name": "Forged Group B",
            "owner_id": ua.id,
            "user_id": ua.id,
        },
    )
    assert g_resp.status_code == 200, g_resp.text
    forged_g = g_resp.json()
    assert forged_g["owner_id"] == ub.id
    sec_ctx.shared["group_b_id"] = forged_g["id"]

    # Forged user_id on validate-session & logout uses verified JWT (User B), not User A
    val_resp = _asgi_request(
        "POST",
        "/api/auth/validate-session",
        headers=ub.headers(),
        json_body={
            "device_identifier": ub.device_identifier,
            "user_id": ua.id,
        },
    )
    assert val_resp.status_code == 200
    assert val_resp.json()["valid"] is True

    # Ensure User A's device was NOT deactivated by User B's forged validate-session
    active_a = _asgi_request("GET", "/api/auth/active-device", headers=ua.headers())
    assert active_a.status_code == 200
    assert active_a.json()["is_active"] is True
    assert active_a.json()["device_identifier"] == ua.device_identifier


# ---------------------------------------------------------------------------
# TEST 11 — Cross-User Object Access Matrix
# ---------------------------------------------------------------------------
def test_11_cross_user_object_access(sec_ctx: SecurityTestContext):
    """
    TEST 11: User B supplying User A's contact, conversation, message, session,
    group, memory, or draft UUIDs receives 404/403 and zero protected data.
    """
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    # Create a group for User A
    g_a = _asgi_request(
        "POST",
        "/api/groups",
        headers=ua.headers(),
        json_body={"group_name": "User A Private Group"},
    )
    assert g_a.status_code == 200, g_a.text
    group_a_id = g_a.json()["id"]

    contact_a_id = sec_ctx.shared["imp_contact_a_id"]
    conv_a_id = sec_ctx.shared["conv_a_id"]
    session_a_id = sec_ctx.shared["session_a_id"]
    mem_a_id = sec_ctx.shared["mem_a_id"]
    draft_a_id = sec_ctx.shared["draft_a_id"]

    checks: List[Tuple[str, str, Optional[Dict[str, Any]]]] = [
        ("PUT", f"/api/contacts/{contact_a_id}", {"display_name": "X"}),
        ("DELETE", f"/api/contacts/{contact_a_id}", None),
        ("GET", f"/api/messages?conversation_id={conv_a_id}", None),
        ("POST", "/api/diagnostics/simulate", {"sender_name": "X", "message": "Hi", "contact_id": contact_a_id}),
        ("POST", "/api/diagnostics/simulate", {"sender_name": "X", "message": "Hi", "conversation_id": conv_a_id}),
        ("PATCH", f"/api/assistant/sessions/{session_a_id}", {"title": "X"}),
        ("DELETE", f"/api/assistant/sessions/{session_a_id}", None),
        ("GET", f"/api/assistant/sessions/{session_a_id}/messages", None),
        ("POST", f"/api/assistant/sessions/{session_a_id}/chat", {"prompt": "Hi"}),
        ("PUT", f"/api/groups/{group_a_id}", {"group_name": "X"}),
        ("DELETE", f"/api/groups/{group_a_id}", None),
        ("GET", f"/api/memory?contact_id={contact_a_id}", None),
        ("GET", f"/api/memory?group_id={group_a_id}", None),
        ("GET", f"/api/memory/style/{contact_a_id}", None),
        ("DELETE", f"/api/memory/{mem_a_id}", None),
        ("POST", f"/api/replies/{draft_a_id}/approve", {}),
        ("POST", f"/api/replies/{draft_a_id}/reject", {}),
        ("POST", f"/api/replies/{draft_a_id}/regenerate", {}),
    ]

    for method, path, body in checks:
        resp = _asgi_request(method, path, headers=ub.headers(), json_body=body)
        assert resp.status_code in (403, 404), (
            f"Cross-user access leak on {method} {path}: {resp.status_code} {resp.text}"
        )


# ---------------------------------------------------------------------------
# TEST 12 — Account Switching (Frontend State Reset + Sequential API Switch)
# ---------------------------------------------------------------------------
def test_12_account_switching_frontend_and_api(sec_ctx: SecurityTestContext):
    """
    TEST 12: Verify clearUserSessionState / App.tsx key reset behavior AND
    sequential User A -> logout -> User B session API isolation on the same device.
    """
    # 1. Verify frontend state-isolation implementation in supabase.ts & App.tsx
    supa_ts = (FRONTEND_DIR / "src" / "lib" / "supabase.ts").read_text(encoding="utf-8")
    app_tsx = (FRONTEND_DIR / "src" / "App.tsx").read_text(encoding="utf-8")

    assert "export function clearUserSessionState" in supa_ts
    for required_key in (
        "'chatpilot_access_token'",
        "'chatpilot_refresh_token'",
        "'chatpilot_user'",
        "'chatpilot_global_auto_reply'",
        "'chatpilot_companion_token'",
    ):
        assert required_key in supa_ts
    assert "sessionStorage.clear()" in supa_ts
    assert "clearAndroidCompanionCredentials()" in supa_ts

    assert "clearUserSessionState()" in app_tsx
    assert "supabase.auth.getSession()" in app_tsx
    assert "key={user?.id || 'anon'}" in app_tsx
    assert "resetForUserSwitch" in app_tsx

    # 2. Sequential API session switch on the same workstation device identifier
    ua, ub = sec_ctx.user_a, sec_ctx.user_b
    shared_dev = f"dev-workstation-switch-{uuid.uuid4().hex[:8]}"

    login_a = _asgi_request(
        "POST",
        "/api/auth/confirm-switch",
        json_body={
            "email": ua.email,
            "password": ua.password,
            "device_name": "Shared Workstation",
            "device_type": "windows",
            "device_identifier": shared_dev,
        },
    )
    assert login_a.status_code == 200, login_a.text
    token_a = login_a.json()["session"]["access_token"]

    contacts_as_a = _asgi_request("GET", "/api/contacts", headers={"Authorization": f"Bearer {token_a}"})
    assert contacts_as_a.status_code == 200
    assert any(c["display_name"] == "Alice IsoA" for c in contacts_as_a.json())

    logout_a = _asgi_request(
        "POST",
        "/api/auth/logout",
        headers={"Authorization": f"Bearer {token_a}"},
        json_body={"device_identifier": shared_dev, "user_id": ub.id},
    )
    assert logout_a.status_code == 200

    active_after_logout = _asgi_request(
        "GET", "/api/auth/active-device", headers={"Authorization": f"Bearer {token_a}"}
    )
    assert active_after_logout.status_code == 200
    assert active_after_logout.json()["is_active"] is False

    # Now User B logs in on the exact same workstation device
    login_b = _asgi_request(
        "POST",
        "/api/auth/confirm-switch",
        json_body={
            "email": ub.email,
            "password": ub.password,
            "device_name": "Shared Workstation",
            "device_type": "windows",
            "device_identifier": shared_dev,
        },
    )
    assert login_b.status_code == 200, login_b.text
    token_b = login_b.json()["session"]["access_token"]

    contacts_as_b = _asgi_request("GET", "/api/contacts", headers={"Authorization": f"Bearer {token_b}"})
    assert contacts_as_b.status_code == 200
    assert all(c["display_name"] != "Alice IsoA" for c in contacts_as_b.json())
    assert all(c["owner_id"] == ub.id for c in contacts_as_b.json())


# ---------------------------------------------------------------------------
# TEST 13 — Different Authentication Providers (Ownership Follows `sub` UUID)
# ---------------------------------------------------------------------------
def test_13_different_auth_providers_follow_sub_uuid(sec_ctx: SecurityTestContext):
    """
    TEST 13: Ownership follows verified Supabase Auth UUID (`sub` claim in JWT),
    independent of provider metadata (`google` vs `email`).
    """
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    # Generate an ephemeral ES256 keypair and mock PyJWKClient to verify JWT claim parsing
    private_key = ec.generate_private_key(ec.SECP256R1())
    public_key = private_key.public_key()

    class _FakeSigningKey:
        key = public_key

    class _FakeJWKClient:
        def get_signing_key_from_jwt(self, _token):
            return _FakeSigningKey()

    issuer = f"{config.settings.SUPABASE_URL.rstrip('/')}/auth/v1"
    now = int(time.time())

    google_token_a = jwt.encode(
        {
            "sub": ua.id,
            "aud": "authenticated",
            "iss": issuer,
            "exp": now + 600,
            "email": ua.email,
            "app_metadata": {"provider": "google", "providers": ["google"]},
            "user_metadata": {"full_name": ua.name},
        },
        private_key,
        algorithm="ES256",
        headers={"kid": "test-kid"},
    )
    email_token_a = jwt.encode(
        {
            "sub": ua.id,
            "aud": "authenticated",
            "iss": issuer,
            "exp": now + 600,
            "email": ua.email,
            "app_metadata": {"provider": "email", "providers": ["email"]},
            "user_metadata": {"full_name": ua.name},
        },
        private_key,
        algorithm="ES256",
        headers={"kid": "test-kid"},
    )
    google_token_b = jwt.encode(
        {
            "sub": ub.id,
            "aud": "authenticated",
            "iss": issuer,
            "exp": now + 600,
            "email": ua.email,  # Even if email metadata collided, sub MUST govern ownership
            "app_metadata": {"provider": "google", "providers": ["google"]},
            "user_metadata": {"full_name": ua.name},
        },
        private_key,
        algorithm="ES256",
        headers={"kid": "test-kid"},
    )

    with patch.object(auth_dependencies, "_get_jwk_client", return_value=_FakeJWKClient()):
        parsed_google_a = auth_dependencies.verify_supabase_jwt(google_token_a)
        parsed_email_a = auth_dependencies.verify_supabase_jwt(email_token_a)
        parsed_google_b = auth_dependencies.verify_supabase_jwt(google_token_b)

    assert parsed_google_a.id == ua.id
    assert parsed_email_a.id == ua.id
    assert parsed_google_a.app_metadata.get("provider") == "google"
    assert parsed_email_a.app_metadata.get("provider") == "email"
    assert parsed_google_b.id == ub.id
    assert parsed_google_b.id != ua.id


# ---------------------------------------------------------------------------
# TEST 14 — Legacy Data Protection & Isolation
# ---------------------------------------------------------------------------
def test_14_legacy_data_intact_and_isolated(sec_ctx: SecurityTestContext):
    """
    TEST 14: Legacy owner 2b1d6345-be7c-44e6-ac31-3db4e9145b44 contact/conversation
    counts remain intact (read-only) and User A / User B see 0 legacy records.
    """
    ua, ub = sec_ctx.user_a, sec_ctx.user_b

    # Verify audit baseline matches live read-only counts
    if LEGACY_AUDIT_PATH.exists():
        audit_data = json.loads(LEGACY_AUDIT_PATH.read_text(encoding="utf-8"))
        expected_contacts = audit_data["tables"]["contacts"]["counts_by_owner_id"][LEGACY_OWNER_ID]
        expected_convs = audit_data["tables"]["conversations"]["counts_by_owner_id"][LEGACY_OWNER_ID]
        assert sec_ctx.legacy_contacts_before == expected_contacts
        assert sec_ctx.legacy_conversations_before == expected_convs

    contacts_now, convs_now = _legacy_counts()
    assert contacts_now == sec_ctx.legacy_contacts_before
    assert convs_now == sec_ctx.legacy_conversations_before

    # Fetch one legacy conversation UUID read-only to confirm User A / User B get 404 on it
    legacy_conv_row = (
        get_supabase()
        .table("conversations")
        .select("id")
        .eq("owner_id", LEGACY_OWNER_ID)
        .limit(1)
        .execute()
    )
    assert legacy_conv_row.data
    legacy_conv_id = legacy_conv_row.data[0]["id"]

    for user in (ua, ub):
        u_contacts = _asgi_request("GET", "/api/contacts", headers=user.headers()).json()
        u_convs = _asgi_request("GET", "/api/conversations", headers=user.headers()).json()
        u_replies = _asgi_request("GET", "/api/replies", headers=user.headers()).json()
        assert all(c["owner_id"] != LEGACY_OWNER_ID for c in u_contacts)
        assert all(cv["owner_id"] != LEGACY_OWNER_ID for cv in u_convs)
        assert all(r.get("owner_id") != LEGACY_OWNER_ID for r in u_replies)

        # Direct access to legacy conversation returns 404
        assert _asgi_request(
            "GET",
            "/api/messages",
            headers=user.headers(),
            params={"conversation_id": legacy_conv_id},
        ).status_code in (403, 404)

        # Legacy server-disk dataset endpoints forbidden (403) for non-legacy users
        assert _asgi_request("GET", "/api/dataset/dry-run", headers=user.headers()).status_code == 403
        assert _asgi_request("POST", "/api/dataset/execute-import", headers=user.headers(), json_body={}).status_code == 403
