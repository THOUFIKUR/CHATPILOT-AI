from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.style_service import style_service

router = APIRouter(prefix="/api/memory", tags=["memory"])

class MemoryCreate(BaseModel):
    contact_id: Optional[str] = None
    group_id: Optional[str] = None
    memory_key: str
    memory_value: str
    confidence: Optional[float] = 1.0


def _verify_contact_owned(db: Client, contact_id: str, owner_id: str) -> None:
    res = (
        db.table("contacts")
        .select("id")
        .eq("id", contact_id)
        .eq("owner_id", owner_id)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Contact not found")


def _verify_group_owned(db: Client, group_id: str, owner_id: str) -> None:
    res = (
        db.table("chatpilot_groups")
        .select("id")
        .eq("id", group_id)
        .eq("owner_id", owner_id)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Group not found")


@router.get("")
async def get_memory(
    contact_id: Optional[str] = None,
    group_id: Optional[str] = None,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    if contact_id:
        _verify_contact_owned(db, contact_id, current_user.id)
    if group_id:
        _verify_group_owned(db, group_id, current_user.id)

    query = db.table("contact_memory").select("*").eq("owner_id", current_user.id)
    if contact_id:
        query = query.eq("contact_id", contact_id)
    if group_id:
        query = query.eq("group_id", group_id)
    res = query.order("created_at", desc=True).execute()
    return res.data or []

@router.post("")
async def create_memory(
    data: MemoryCreate,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    if data.contact_id:
        _verify_contact_owned(db, data.contact_id, current_user.id)
    if data.group_id:
        _verify_group_owned(db, data.group_id, current_user.id)

    m_data = data.dict()
    m_data["owner_id"] = current_user.id
    res = db.table("contact_memory").insert(m_data).execute()
    if not res.data:
        raise HTTPException(status_code=400, detail="Failed to save memory")
    return res.data[0]

@router.delete("/{memory_id}")
async def delete_memory(
    memory_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    cur = (
        db.table("contact_memory")
        .select("id")
        .eq("id", memory_id)
        .eq("owner_id", current_user.id)
        .execute()
    )
    if not cur.data:
        raise HTTPException(status_code=404, detail="Memory not found")

    db.table("contact_memory").delete().eq("id", memory_id).eq("owner_id", current_user.id).execute()
    return {"success": True, "id": memory_id}

@router.get("/style/{contact_id}")
async def get_contact_style(
    contact_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    _verify_contact_owned(db, contact_id, current_user.id)
    style_data = style_service.get_contact_style(contact_id, owner_id=current_user.id, db=db)
    return style_data
