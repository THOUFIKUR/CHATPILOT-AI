from fastapi import APIRouter, Depends, UploadFile, File, HTTPException
from pydantic import BaseModel
from typing import List, Dict, Any, Optional
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from services.analytics_service import capture_event
from services.importer_service import importer_service

router = APIRouter(prefix="/api/import", tags=["import"])

class ImportExecuteRequest(BaseModel):
    messages: List[Dict[str, Any]]
    user_sender_name: str
    contact_display_name: str
    phone_or_jid: Optional[str] = None

@router.post("/preview")
async def preview_import(
    file: UploadFile = File(...),
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    if not file.filename or not file.filename.endswith(".txt"):
        capture_event(
            current_user.id,
            "import_backend_failed",
            {"source_type": "whatsapp_txt", "error_code": "unsupported_file_type"},
        )
        raise HTTPException(status_code=400, detail="Only WhatsApp .txt export files are supported")

    try:
        content_bytes = await file.read()
        try:
            content = content_bytes.decode("utf-8")
        except UnicodeDecodeError:
            content = content_bytes.decode("latin-1")

        messages = importer_service.parse_txt(content)
        if not messages:
            capture_event(
                current_user.id,
                "import_backend_failed",
                {"source_type": "whatsapp_txt", "error_code": "no_readable_messages"},
            )
            raise HTTPException(status_code=400, detail="No readable messages found in text file")

        preview = importer_service.analyze_preview(messages)
        preview["parsed_messages"] = messages
        return preview
    except HTTPException:
        raise
    except Exception as exc:
        capture_event(
            current_user.id,
            "import_backend_failed",
            {"source_type": "whatsapp_txt", "error_code": type(exc).__name__},
        )
        raise HTTPException(status_code=500, detail="Failed to process import file")

@router.post("/execute")
async def execute_import(
    req: ImportExecuteRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    try:
        result = await importer_service.execute_import(
            messages=req.messages,
            user_sender_name=req.user_sender_name,
            contact_display_name=req.contact_display_name,
            owner_id=current_user.id,
            phone_or_jid=req.phone_or_jid,
            db=db,
        )
        return result
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))
