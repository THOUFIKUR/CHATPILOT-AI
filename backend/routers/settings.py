from fastapi import APIRouter, Depends
from typing import Dict, Any
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from database import ensure_user_initialized

router = APIRouter(prefix="/api", tags=["settings"])


def _load_or_init_settings(current_user: AuthenticatedUser, db: Client) -> Dict[str, Any]:
    res = (
        db.table("app_settings")
        .select("*")
        .eq("owner_id", current_user.id)
        .limit(1)
        .execute()
    )
    if not res.data:
        ensure_user_initialized(current_user.id, current_user.name)
        res = (
            db.table("app_settings")
            .select("*")
            .eq("owner_id", current_user.id)
            .limit(1)
            .execute()
        )

    if res.data and res.data[0].get("settings"):
        st = dict(res.data[0]["settings"])
        if "auto_reply" not in st:
            st["auto_reply"] = False
        if "reply_delay_seconds" not in st:
            st["reply_delay_seconds"] = 2
        st["daily_cap_removed"] = True
        return st

    return {
        "auto_reply": False,
        "reply_delay_seconds": 2,
        "reply_delay_min": 2,
        "reply_delay_max": 2,
        "account_safety_status": "nominal",
        "default_language": "Auto",
        "theme": "Atelier Terminal",
        "user_name": current_user.name or "ChatPilot User",
        "daily_cap_removed": True,
        "notification_enabled": True,
    }


def _save_settings(
    new_settings: Dict[str, Any],
    current_user: AuthenticatedUser,
    db: Client,
) -> Dict[str, Any]:
    payload = dict(new_settings)
    payload["daily_cap_removed"] = True

    existing = (
        db.table("app_settings")
        .select("id")
        .eq("owner_id", current_user.id)
        .limit(1)
        .execute()
    )
    if existing.data:
        res = (
            db.table("app_settings")
            .update({"settings": payload})
            .eq("id", existing.data[0]["id"])
            .eq("owner_id", current_user.id)
            .execute()
        )
        return res.data[0]["settings"]

    res = (
        db.table("app_settings")
        .insert({"owner_id": current_user.id, "settings": payload})
        .execute()
    )
    return res.data[0]["settings"]


@router.get("/settings")
async def get_settings(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return _load_or_init_settings(current_user, db)


@router.post("/settings")
async def update_settings(
    new_settings: Dict[str, Any],
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return _save_settings(new_settings, current_user, db)


@router.get("/auto-reply/status")
async def get_auto_reply_status(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    from services.parveen_experiment_service import parveen_experiment_service

    settings_data = _load_or_init_settings(current_user, db)
    is_on = bool(settings_data.get("auto_reply", False))

    status_label = "ARMED // ACTIVE" if is_on else "AUTO-REPLY PAUSED"
    description = (
        "Automatic WhatsApp replies are active for explicitly authorized contacts."
        if is_on else
        "Your contact preferences are saved, but automatic WhatsApp replies are currently paused. Enable Global Auto-Reply when you are ready."
    )

    return {
        "auto_reply_enabled": is_on,
        "status_label": status_label,
        "description": description,
        "account_safety_status": settings_data.get("account_safety_status", "nominal"),
        "reply_delay_seconds": int(settings_data.get("reply_delay_seconds", 2)),
        "daily_cap_removed": True,
        "selected_contacts_active": is_on,
        "experiment_status": parveen_experiment_service.get_status(owner_id=current_user.id),
    }


@router.post("/auto-reply/toggle")
async def toggle_auto_reply(
    payload: Dict[str, Any],
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    from services.parveen_experiment_service import parveen_experiment_service

    enabled = bool(payload.get("enabled", False))
    current_settings = _load_or_init_settings(current_user, db)
    current_settings["auto_reply"] = enabled
    _save_settings(current_settings, current_user, db)

    parveen_experiment_service.set_enabled(owner_id=current_user.id, enabled=enabled)

    status_label = "ARMED // ACTIVE" if enabled else "AUTO-REPLY PAUSED"
    description = (
        "Automatic WhatsApp replies are active for explicitly authorized contacts."
        if enabled else
        "Your contact preferences are saved, but automatic WhatsApp replies are currently paused. Enable Global Auto-Reply when you are ready."
    )

    return {
        "success": True,
        "auto_reply_enabled": enabled,
        "status_label": status_label,
        "description": description,
        "status": parveen_experiment_service.get_status(owner_id=current_user.id),
    }


@router.get("/activity")
async def get_activity(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    res = (
        db.table("activity_logs")
        .select("*")
        .eq("owner_id", current_user.id)
        .order("created_at", desc=True)
        .limit(50)
        .execute()
    )
    return res.data or []
