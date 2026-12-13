import asyncio
import os
import sys
import uuid
from typing import Any, Dict, List
import httpx
from fastapi import FastAPI

BACKEND_DIR = os.path.dirname(os.path.abspath(__file__))
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from routers import contacts, memory


class MockResponse:
    def __init__(self, data: List[Dict[str, Any]]):
        self.data = data


class MockQuery:
    def __init__(self, table_name: str, store: Dict[str, List[Dict[str, Any]]]):
        self.table_name = table_name
        self.store = store
        self._op = "select"
        self._filters: List[tuple[str, Any]] = []
        self._payload: Any = None
        self._order_col: str | None = None
        self._order_desc: bool = False

    def select(self, *_args, **_kwargs):
        self._op = "select"
        return self

    def insert(self, payload: Dict[str, Any]):
        self._op = "insert"
        self._payload = dict(payload)
        return self

    def update(self, payload: Dict[str, Any]):
        self._op = "update"
        self._payload = dict(payload)
        return self

    def delete(self):
        self._op = "delete"
        return self

    def eq(self, col: str, val: Any):
        self._filters.append((col, val))
        return self

    def order(self, col: str, desc: bool = False):
        self._order_col = col
        self._order_desc = desc
        return self

    def _matches(self, row: Dict[str, Any]) -> bool:
        return all(row.get(k) == v for k, v in self._filters)

    def execute(self):
        rows = self.store.setdefault(self.table_name, [])
        if self._op == "select":
            matched = [dict(r) for r in rows if self._matches(r)]
            if self._order_col:
                matched.sort(key=lambda r: r.get(self._order_col, ""), reverse=self._order_desc)
            return MockResponse(matched)

        if self._op == "insert":
            rec = dict(self._payload)
            rec.setdefault("id", str(uuid.uuid4()))
            rec.setdefault("created_at", f"{len(rows):06d}")
            rows.append(rec)
            return MockResponse([dict(rec)])

        if self._op == "update":
            updated = []
            for r in rows:
                if self._matches(r):
                    r.update(self._payload)
                    updated.append(dict(r))
            return MockResponse(updated)

        if self._op == "delete":
            kept = []
            deleted = []
            for r in rows:
                if self._matches(r):
                    deleted.append(dict(r))
                else:
                    kept.append(r)
            self.store[self.table_name] = kept
            return MockResponse(deleted)

        return MockResponse([])


class MockSupabase:
    def __init__(self):
        self.store: Dict[str, List[Dict[str, Any]]] = {
            "contacts": [],
            "contact_memory": [],
            "chatpilot_groups": [],
        }

    def table(self, name: str):
        return MockQuery(name, self.store)


class AsgiSyncClient:
    def __init__(self, app: FastAPI):
        self.app = app

    def request(self, method: str, path: str, **kwargs):
        async def _call():
            transport = httpx.ASGITransport(app=self.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as ac:
                return await ac.request(method, path, **kwargs)

        return asyncio.run(_call())

    def post(self, path: str, **kwargs):
        return self.request("POST", path, **kwargs)

    def put(self, path: str, **kwargs):
        return self.request("PUT", path, **kwargs)

    def get(self, path: str, **kwargs):
        return self.request("GET", path, **kwargs)


def _make_client(db: MockSupabase, user_id: str):
    app = FastAPI()
    app.include_router(contacts.router)
    app.include_router(memory.router)

    async def _override_user():
        return AuthenticatedUser(id=user_id, email=f"{user_id}@example.com", access_token="tok")

    async def _override_db():
        return db

    app.dependency_overrides[get_current_user] = _override_user
    app.dependency_overrides[get_user_supabase] = _override_db
    return AsgiSyncClient(app)


OWNER_A = "11111111-1111-1111-1111-111111111111"
OWNER_B = "22222222-2222-2222-2222-222222222222"


def test_memory_put_endpoint_and_owner_scoping():
    db = MockSupabase()
    c_a = _make_client(db, OWNER_A)
    c_b = _make_client(db, OWNER_B)

    contact_res = c_a.post("/api/contacts", json={"display_name": "Alex Rivera", "phone_e164": "+14155550142"})
    assert contact_res.status_code == 200
    contact_id = contact_res.json()["id"]

    mem_res = c_a.post(
        "/api/memory",
        json={
            "contact_id": contact_id,
            "memory_key": "Role",
            "memory_value": "Product Designer",
            "confidence": 0.9,
        },
    )
    assert mem_res.status_code == 200
    mem_id = mem_res.json()["id"]

    # Wrong owner cannot update
    wrong_owner = c_b.put(f"/api/memory/{mem_id}", json={"memory_value": "Hacked"})
    assert wrong_owner.status_code == 404

    # Invalid empty value rejected
    invalid_val = c_a.put(f"/api/memory/{mem_id}", json={"memory_value": "   "})
    assert invalid_val.status_code == 422

    # Invalid confidence rejected
    invalid_conf = c_a.put(f"/api/memory/{mem_id}", json={"confidence": 1.5})
    assert invalid_conf.status_code == 422

    # Valid update
    upd = c_a.put(
        f"/api/memory/{mem_id}",
        json={"memory_key": "Occupation", "memory_value": "Staff Designer", "confidence": 0.8},
    )
    assert upd.status_code == 200
    body = upd.json()
    assert body["memory_key"] == "Occupation"
    assert body["memory_value"] == "Staff Designer"
    assert body["confidence"] == 0.8


def test_contacts_e164_extra_fields_and_duplicate_handling():
    db = MockSupabase()
    client = _make_client(db, OWNER_A)

    # 1. Saudi +966 normalization from local 05xxxxxxxx -> +9665xxxxxxxx
    res_sa = client.post(
        "/api/contacts",
        json={
            "display_name": "Maya Lin",
            "phone_e164": "0501234567",
            "preferred_language": "Custom",
            "custom_language": "Arabic",
            "tone": "Professional",
            "reply_delay": 3,
            "safety_status": "monitored",
            "restrictions": {"block_sensitive_otp": True, "block_external_links": True},
            "custom_instructions": "Keep formal.",
            "notes": "Client account",
        },
    )
    assert res_sa.status_code == 200
    sa_data = res_sa.json()
    assert sa_data["phone_e164"] == "+966501234567"
    assert sa_data["tone"] == "Professional"
    assert sa_data["custom_language"] == "Arabic"
    assert sa_data["restrictions"]["block_external_links"] is True
    assert sa_data["reply_delay"] == 3
    assert sa_data["safety_status"] == "monitored"
    assert sa_data["custom_instructions"] == "Keep formal."
    assert sa_data["notes"] == "Client account"

    # 2. India +91 normalization from 10-digit local -> +91xxxxxxxxxx
    res_in = client.post(
        "/api/contacts",
        json={"display_name": "Alex Rivera", "phone_e164": "9876543210"},
    )
    assert res_in.status_code == 200
    assert res_in.json()["phone_e164"] == "+919876543210"

    # 3. Duplicate normalized phone (with redundant 0) must be rejected with 409 DUPLICATE_PHONE
    dup_phone = client.post(
        "/api/contacts",
        json={"display_name": "Someone Else", "phone_e164": "+9660501234567"},
    )
    assert dup_phone.status_code == 409
    assert dup_phone.json()["detail"]["code"] == "DUPLICATE_PHONE"

    # 4. Duplicate display name without confirmation -> 409 DUPLICATE_NAME
    dup_name = client.post(
        "/api/contacts",
        json={"display_name": "Alex Rivera", "phone_e164": "+14155550142"},
    )
    assert dup_name.status_code == 409
    assert dup_name.json()["detail"]["code"] == "DUPLICATE_NAME"

    # 5. Duplicate display name WITH confirm_distinct_duplicate=True -> creates distinct record
    distinct_res = client.post(
        "/api/contacts",
        json={
            "display_name": "Alex Rivera",
            "phone_e164": "+14155550142",
            "confirm_distinct_duplicate": True,
        },
    )
    assert distinct_res.status_code == 200
    distinct_data = distinct_res.json()
    assert distinct_data["id"] != res_in.json()["id"]
    assert distinct_data["phone_e164"] == "+14155550142"
    assert distinct_data["duplicate_name_warning"]["confirmed_distinct"] is True

    # 6. PUT edits display_name, phone_e164 (+44), tone, restrictions without losing other fields
    upd_res = client.put(
        f"/api/contacts/{distinct_data['id']}",
        json={
            "display_name": "Alex Rivera (UK)",
            "phone_e164": "+447700900077",
            "tone": "Concise",
            "safety_status": "restricted",
        },
    )
    assert upd_res.status_code == 200
    upd_data = upd_res.json()
    assert upd_data["display_name"] == "Alex Rivera (UK)"
    assert upd_data["phone_e164"] == "+447700900077"
    assert upd_data["tone"] == "Concise"
    assert upd_data["safety_status"] == "restricted"

    # 7. Invalid phone rejected with 422
    bad_phone = client.post("/api/contacts", json={"display_name": "Bad Phone", "phone_e164": "123"})
    assert bad_phone.status_code == 422
