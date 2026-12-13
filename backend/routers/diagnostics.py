from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.reply_service import reply_engine

router = APIRouter(prefix="/api/diagnostics", tags=["diagnostics"])

class SimulateRequest(BaseModel):
    sender_name: str
    message: str
    contact_id: Optional[str] = None
    conversation_id: Optional[str] = None

@router.get("")
async def get_diagnostics(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    # Fetch recent activity and devices strictly for the authenticated owner
    events_res = (
        db.table("activity_logs")
        .select("*")
        .eq("owner_id", current_user.id)
        .order("created_at", desc=True)
        .limit(20)
        .execute()
    )
    devices_res = (
        db.table("devices")
        .select("id, owner_id, device_type, device_name, device_identifier, is_active, last_seen_at, created_at")
        .eq("owner_id", current_user.id)
        .execute()
    )
    return {
        "status": "online",
        "service": "ChatPilot AI Engine",
        "recent_activities": events_res.data or [],
        "devices": devices_res.data or [],
    }

@router.post("/simulate")
async def simulate_incoming_message(
    req: SimulateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """Simulates an incoming WhatsApp notification event."""
    try:
        if req.contact_id:
            c_res = (
                db.table("contacts")
                .select("id")
                .eq("id", req.contact_id)
                .eq("owner_id", current_user.id)
                .execute()
            )
            if not c_res.data:
                raise HTTPException(status_code=404, detail="Contact not found")

        if req.conversation_id:
            conv_res = (
                db.table("conversations")
                .select("id")
                .eq("id", req.conversation_id)
                .eq("owner_id", current_user.id)
                .execute()
            )
            if not conv_res.data:
                raise HTTPException(status_code=404, detail="Conversation not found")

        # Record integration event
        db.table("integration_events").insert({
            "owner_id": current_user.id,
            "source": "windows_simulator",
            "event_type": "whatsapp_incoming_message",
            "processing_status": "received",
            "safe_metadata": {"sender": req.sender_name, "preview": req.message[:50]},
        }).execute()

        res = await reply_engine.process_incoming_message(
            sender_name=req.sender_name,
            message_body=req.message,
            owner_id=current_user.id,
            contact_id=req.contact_id,
            conversation_id=req.conversation_id,
            owner_name=current_user.name or "User",
            db=db,
        )
        return res
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
