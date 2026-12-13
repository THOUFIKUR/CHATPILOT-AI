from fastapi import APIRouter, HTTPException, Depends
from typing import List, Dict, Any, Optional
from pydantic import BaseModel
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.assistant_service import assistant_service

router = APIRouter(prefix="/api/assistant", tags=["assistant"])

class CreateSessionRequest(BaseModel):
    title: str = "New Inquest"

class RenameSessionRequest(BaseModel):
    title: str

class ChatRequest(BaseModel):
    prompt: Optional[str] = None
    message: Optional[str] = None
    context_refs: List[Dict[str, Any]] = []
    attachments: Optional[List[Dict[str, Any]]] = []
    provider: Optional[str] = None
    model: Optional[str] = None
    contact_filter: Optional[str] = None

def _ensure_session_owned(db: Client, session_id: str, owner_id: str) -> None:
    """Verify the assistant session exists and belongs to owner_id; raise 404 otherwise."""
    res = (
        db.table("assistant_sessions")
        .select("id")
        .eq("id", session_id)
        .eq("owner_id", owner_id)
        .limit(1)
        .execute()
    )
    if not res.data:
        raise HTTPException(status_code=404, detail="Session not found")


@router.get("/sessions")
def get_sessions(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return assistant_service.list_sessions(owner_id=current_user.id, db=db)


@router.post("/sessions")
def create_session(
    req: CreateSessionRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return assistant_service.create_session(
        title=req.title,
        owner_id=current_user.id,
        db=db,
    )


@router.patch("/sessions/{session_id}")
def rename_session(
    session_id: str,
    req: RenameSessionRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    _ensure_session_owned(db, session_id, current_user.id)
    res = assistant_service.rename_session(
        session_id=session_id,
        new_title=req.title,
        owner_id=current_user.id,
        db=db,
    )
    if res is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return res


@router.delete("/sessions/{session_id}")
def delete_session(
    session_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    _ensure_session_owned(db, session_id, current_user.id)
    res = assistant_service.delete_session(
        session_id=session_id,
        owner_id=current_user.id,
        db=db,
    )
    if res is None:
        raise HTTPException(status_code=404, detail="Session not found")
    return res


@router.get("/sessions/{session_id}/messages")
def get_messages(
    session_id: str,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    _ensure_session_owned(db, session_id, current_user.id)
    return assistant_service.get_session_messages(
        session_id=session_id,
        owner_id=current_user.id,
        db=db,
    )


@router.post("/sessions/{session_id}/chat")
@router.post("/sessions/{session_id}/messages")
async def send_chat(
    session_id: str,
    req: ChatRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    _ensure_session_owned(db, session_id, current_user.id)
    user_prompt = (req.prompt or req.message or "").strip()
    if not user_prompt:
        raise HTTPException(status_code=400, detail="Prompt cannot be empty")

    # If contact_filter provided, add to context_refs
    refs = list(req.context_refs or [])
    if req.contact_filter and req.contact_filter != "all":
        refs.append({"type": "contact", "name": req.contact_filter})

    res = await assistant_service.chat(
        session_id=session_id,
        prompt=user_prompt,
        context_refs=refs,
        attachments=req.attachments or [],
        provider=req.provider,
        model=req.model,
        owner_id=current_user.id,
        owner_name=current_user.name or "User",
        db=db,
    )
    return {
        "reply": res.get("content", ""),
        "content": res.get("content", ""),
        "assistant_message": res,
        **res
    }
