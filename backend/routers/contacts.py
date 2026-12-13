import json
import re
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional, List, Dict, Any
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.quota_service import check_contact_creation_quota
from utils.phone_utils import normalize_phone_e164, phones_match

router = APIRouter(prefix="/api/contacts", tags=["contacts"])

E164_REGEX = re.compile(r"^\+[1-9]\d{6,14}$")
ALLOWED_REPLY_MODES = {"automatic", "approval", "disabled"}


class ContactCreate(BaseModel):
    display_name: str
    phone_e164: Optional[str] = None
    whatsapp_jid: Optional[str] = None
    is_selected: bool = False
    auto_reply_enabled: bool = False
    reply_mode: str = "approval"
    preferred_language: str = "Auto"
    reply_delay: Optional[int] = 2
    custom_instructions: Optional[str] = None
    safety_status: Optional[str] = "nominal"
    tone: Optional[str] = None
    custom_language: Optional[str] = None
    restrictions: Optional[Any] = None
    notes: Optional[str] = None
    confirm_distinct_duplicate: bool = False


class ContactUpdate(BaseModel):
    display_name: Optional[str] = None
    phone_e164: Optional[str] = None
    whatsapp_jid: Optional[str] = None
    is_selected: Optional[bool] = None
    auto_reply_enabled: Optional[bool] = None
    reply_mode: Optional[str] = None
    preferred_language: Optional[str] = None
    reply_delay: Optional[int] = None
    custom_instructions: Optional[str] = None
    safety_status: Optional[str] = None
    tone: Optional[str] = None
    custom_language: Optional[str] = None
    restrictions: Optional[Any] = None
    notes: Optional[str] = None
    confirm_distinct_duplicate: bool = False


def parse_contact_record(raw: Dict[str, Any]) -> Dict[str, Any]:
    """Extracts custom fields from notes JSON pack while preserving user_notes."""
    c = dict(raw)
    notes_val = c.get("notes") or ""
    if isinstance(notes_val, str) and notes_val.startswith("{") and notes_val.endswith("}"):
        try:
            parsed = json.loads(notes_val)
            if isinstance(parsed, dict):
                for key in (
                    "custom_instructions",
                    "reply_delay",
                    "safety_status",
                    "tone",
                    "custom_language",
                    "restrictions",
                ):
                    if key in parsed:
                        c[key] = parsed[key]
                if "user_notes" in parsed:
                    c["notes"] = parsed["user_notes"]
        except Exception:
            pass

    if c.get("reply_delay") is None:
        c["reply_delay"] = 2
    if not c.get("safety_status"):
        c["safety_status"] = "nominal"
    if c.get("tone") is None:
        c["tone"] = ""
    if c.get("custom_language") is None:
        c["custom_language"] = ""
    if c.get("restrictions") is None:
        c["restrictions"] = {}
    return c


def _pack_notes_json(
    user_notes: Optional[str],
    custom_instructions: Optional[str],
    reply_delay: Optional[int],
    safety_status: Optional[str],
    tone: Optional[str],
    custom_language: Optional[str],
    restrictions: Any,
) -> str:
    notes_pack = {
        "user_notes": user_notes or "",
        "custom_instructions": custom_instructions,
        "reply_delay": reply_delay if reply_delay is not None else 2,
        "safety_status": safety_status or "nominal",
        "tone": tone or "",
        "custom_language": custom_language or "",
        "restrictions": restrictions if restrictions is not None else {},
    }
    return json.dumps(notes_pack)


def _normalize_and_validate_phone(raw_phone: Optional[str]) -> Optional[str]:
    if not raw_phone or not raw_phone.strip():
        return None
    norm = normalize_phone_e164(raw_phone)
    if not norm or not E164_REGEX.match(norm):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "INVALID_PHONE",
                "message": "Invalid phone number. Use E.164 format with country code (e.g. +14155550142).",
            },
        )
    return norm


def _normalize_reply_mode(mode: Optional[str]) -> Optional[str]:
    if mode is None:
        return None
    normalized = "automatic" if mode == "autonomous" else mode
    if normalized not in ALLOWED_REPLY_MODES:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "INVALID_REPLY_MODE",
                "message": f"reply_mode must be one of: {', '.join(sorted(ALLOWED_REPLY_MODES))}",
            },
        )
    return normalized


def _check_duplicates(
    db: Client,
    owner_id: str,
    display_name: Optional[str],
    norm_phone: Optional[str],
    confirm_distinct_duplicate: bool,
    exclude_contact_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """Checks for duplicate normalized phone and duplicate display_name within owner's contacts."""
    res = (
        db.table("contacts")
        .select("id, display_name, phone_e164")
        .eq("owner_id", owner_id)
        .execute()
    )
    others = [c for c in (res.data or []) if c.get("id") != exclude_contact_id]

    if norm_phone:
        for c in others:
            if phones_match(c.get("phone_e164"), norm_phone):
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "DUPLICATE_PHONE",
                        "message": f"A correspondent with phone {norm_phone} already exists ({c.get('display_name')}).",
                        "existing_contact": {
                            "id": c.get("id"),
                            "display_name": c.get("display_name"),
                            "phone_e164": c.get("phone_e164"),
                        },
                    },
                )

    if display_name:
        target_name = display_name.strip().lower()
        name_matches = [
            {
                "id": c.get("id"),
                "display_name": c.get("display_name"),
                "phone_e164": c.get("phone_e164"),
            }
            for c in others
            if (c.get("display_name") or "").strip().lower() == target_name
        ]
        if name_matches:
            if not confirm_distinct_duplicate:
                raise HTTPException(
                    status_code=409,
                    detail={
                        "code": "DUPLICATE_NAME",
                        "message": f"Another correspondent named '{display_name.strip()}' already exists. Confirm they are a different person to save separately.",
                        "matching_contacts": name_matches,
                        "requires_confirmation": True,
                    },
                )
            return {
                "has_duplicate_name": True,
                "confirmed_distinct": True,
                "matching_contacts": name_matches,
            }

    return None


@router.get("")
async def get_contacts(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    res = (
        db.table("contacts")
        .select("*")
        .eq("owner_id", current_user.id)
        .order("created_at", desc=True)
        .execute()
    )
    data = res.data or []
    return [parse_contact_record(c) for c in data]


@router.post("")
async def create_contact(
    contact: ContactCreate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    clean_name = (contact.display_name or "").strip()
    if not clean_name:
        raise HTTPException(
            status_code=422,
            detail={"code": "INVALID_NAME", "message": "Display name is required."},
        )

    data = contact.dict()
    data.pop("user_id", None)
    confirm_distinct = bool(data.pop("confirm_distinct_duplicate", False))
    data["owner_id"] = current_user.id
    data["display_name"] = clean_name
    data["reply_mode"] = _normalize_reply_mode(data.get("reply_mode")) or "approval"

    norm_phone = _normalize_and_validate_phone(data.get("phone_e164"))
    data["phone_e164"] = norm_phone

    duplicate_warning = _check_duplicates(
        db=db,
        owner_id=current_user.id,
        display_name=clean_name,
        norm_phone=norm_phone,
        confirm_distinct_duplicate=confirm_distinct,
    )

    if norm_phone and not data.get("whatsapp_jid"):
        data["whatsapp_jid"] = f"{norm_phone.lstrip('+')}@s.whatsapp.net"
    elif not data.get("whatsapp_jid"):
        data["whatsapp_jid"] = f"{clean_name.lower().replace(' ', '')}@s.whatsapp.net"

    data["notes"] = _pack_notes_json(
        user_notes=data.get("notes"),
        custom_instructions=data.pop("custom_instructions", None),
        reply_delay=data.pop("reply_delay", 2),
        safety_status=data.pop("safety_status", "nominal"),
        tone=data.pop("tone", None),
        custom_language=data.pop("custom_language", None),
        restrictions=data.pop("restrictions", None),
    )

    check_contact_creation_quota(current_user.id, db=db)

    res = db.table("contacts").insert(data).execute()
    if not res.data:
        raise HTTPException(status_code=400, detail="Failed to create contact")

    created = parse_contact_record(res.data[0])
    if duplicate_warning:
        created["duplicate_name_warning"] = duplicate_warning
    return created


@router.put("/{contact_id}")
async def update_contact(
    contact_id: str,
    updates: ContactUpdate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    cur = (
        db.table("contacts")
        .select("*")
        .eq("id", contact_id)
        .eq("owner_id", current_user.id)
        .execute()
    )
    if not cur.data:
        raise HTTPException(status_code=404, detail="Contact not found")

    current_rec = cur.data[0]
    parsed_cur = parse_contact_record(current_rec)

    raw_updates = updates.dict(exclude_unset=True)
    confirm_distinct = bool(raw_updates.pop("confirm_distinct_duplicate", False))
    raw_updates.pop("owner_id", None)
    raw_updates.pop("user_id", None)

    update_dict: Dict[str, Any] = {}
    for k, v in raw_updates.items():
        if v is not None or k in ("phone_e164", "custom_instructions", "tone", "custom_language", "restrictions", "notes"):
            update_dict[k] = v

    if "display_name" in update_dict:
        clean_name = (update_dict["display_name"] or "").strip()
        if not clean_name:
            raise HTTPException(
                status_code=422,
                detail={"code": "INVALID_NAME", "message": "Display name cannot be empty."},
            )
        update_dict["display_name"] = clean_name

    if "phone_e164" in update_dict:
        norm_phone = _normalize_and_validate_phone(update_dict["phone_e164"])
        update_dict["phone_e164"] = norm_phone
        if norm_phone and "whatsapp_jid" not in update_dict:
            update_dict["whatsapp_jid"] = f"{norm_phone.lstrip('+')}@s.whatsapp.net"

    if "reply_mode" in update_dict and update_dict["reply_mode"] is not None:
        update_dict["reply_mode"] = _normalize_reply_mode(update_dict["reply_mode"])

    # Check duplicates if name or phone is being updated
    check_name = update_dict.get("display_name") if "display_name" in update_dict else None
    check_phone = update_dict.get("phone_e164") if "phone_e164" in update_dict else None
    duplicate_warning = None
    if check_name is not None or check_phone is not None:
        duplicate_warning = _check_duplicates(
            db=db,
            owner_id=current_user.id,
            display_name=check_name,
            norm_phone=check_phone,
            confirm_distinct_duplicate=confirm_distinct,
            exclude_contact_id=contact_id,
        )

    custom_inst = update_dict.pop("custom_instructions", parsed_cur.get("custom_instructions"))
    delay_val = update_dict.pop("reply_delay", parsed_cur.get("reply_delay", 2))
    safety_val = update_dict.pop("safety_status", parsed_cur.get("safety_status", "nominal"))
    tone_val = update_dict.pop("tone", parsed_cur.get("tone", ""))
    custom_lang_val = update_dict.pop("custom_language", parsed_cur.get("custom_language", ""))
    restrictions_val = update_dict.pop("restrictions", parsed_cur.get("restrictions", {}))
    notes_val = update_dict.pop("notes", parsed_cur.get("notes", ""))

    update_dict["notes"] = _pack_notes_json(
        user_notes=notes_val,
        custom_instructions=custom_inst,
        reply_delay=delay_val,
        safety_status=safety_val,
        tone=tone_val,
        custom_language=custom_lang_val,
        restrictions=restrictions_val,
    )

    res = (
        db.table("contacts")
        .update(update_dict)
        .eq("id", contact_id)
        .eq("owner_id", current_user.id)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Contact not found")

    updated = parse_contact_record(res.data[0])
    if duplicate_warning:
        updated["duplicate_name_warning"] = duplicate_warning
    return updated


@router.delete("/{contact_id}")
async def delete_contact(
    contact_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    cur = (
        db.table("contacts")
        .select("id")
        .eq("id", contact_id)
        .eq("owner_id", current_user.id)
        .execute()
    )
    if not cur.data:
        raise HTTPException(status_code=404, detail="Contact not found")

    db.table("contacts").delete().eq("id", contact_id).eq("owner_id", current_user.id).execute()
    return {"success": True, "id": contact_id}
