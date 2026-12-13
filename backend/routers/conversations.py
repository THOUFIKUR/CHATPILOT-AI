from fastapi import APIRouter, Depends, Query, HTTPException
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase

router = APIRouter(prefix="/api", tags=["conversations"])

@router.get("/conversations")
async def get_conversations(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    res = (
        db.table("conversations")
        .select("*, contacts!conversations_contact_id_fkey(*)")
        .eq("owner_id", current_user.id)
        .order("updated_at", desc=True)
        .execute()
    )
    return res.data or []

@router.get("/messages")
async def get_messages(
    conversation_id: str = Query(...),
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    conv_res = (
        db.table("conversations")
        .select("id")
        .eq("id", conversation_id)
        .eq("owner_id", current_user.id)
        .execute()
    )
    if not conv_res.data:
        raise HTTPException(status_code=404, detail="Conversation not found")

    res = (
        db.table("messages")
        .select("*")
        .eq("conversation_id", conversation_id)
        .eq("owner_id", current_user.id)
        .order("created_at", desc=False)
        .limit(100)
        .execute()
    )
    return res.data or []
