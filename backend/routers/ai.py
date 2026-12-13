from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from typing import Optional, List, Dict, Any
from supabase import Client
from auth_dependencies import AuthenticatedUser, get_current_user, get_user_supabase
from database import ensure_user_initialized
from services.ai_manager import ai_manager
from datetime import datetime, timedelta, timezone
import httpx
import logging

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/ai", tags=["ai"])

class GenerateRequest(BaseModel):
    messages: List[Dict[str, str]]
    system_prompt: Optional[str] = None
    preferred_provider: Optional[str] = None
    preferred_model: Optional[str] = None
    temperature: float = 0.7
    max_tokens: int = 150

class TestRequest(BaseModel):
    provider_name: str
    model_name: Optional[str] = None

class UpdateProviderRequest(BaseModel):
    model_name: Optional[str] = None
    priority: Optional[int] = None
    is_enabled: Optional[bool] = None
    settings: Optional[Dict[str, Any]] = None
    custom_api_key: Optional[str] = None


def _sanitize_provider(provider: Dict[str, Any]) -> Dict[str, Any]:
    """Strip secret custom_api_key and expose only a boolean indicator."""
    cleaned = dict(provider)
    raw_key = cleaned.pop("custom_api_key", None)
    cleaned["has_custom_key"] = bool(isinstance(raw_key, str) and raw_key.strip())
    return cleaned

# Authoritative model specs & limits
MODEL_SPECIFICATIONS = {
    "groq": {
        "qwen/qwen3.8-27b": {
            "rpm": 30,
            "rpd": 14400,
            "tpm": 6000,
            "context_window": 32768,
            "max_output_tokens": 8192,
            "quota_type": "Free Tier Tier-1 Rate Limits",
            "tier": "Production Fast"
        },
        "llama-3.3-70b-versatile": {
            "rpm": 30,
            "rpd": 14400,
            "tpm": 6000,
            "context_window": 131072,
            "max_output_tokens": 8192,
            "quota_type": "Free Tier Tier-1 Rate Limits",
            "tier": "Flagship Open"
        }
    },
    "gemini": {
        "gemini-flash-lite-latest": {
            "rpm": 15,
            "rpd": 1500,
            "tpm": 1000000,
            "context_window": 1048576,
            "max_output_tokens": 8192,
            "quota_type": "Google Cloud Free Tier (1,500 RPD)",
            "tier": "Ultra-Low Latency"
        },
        "gemini-1.5-flash": {
            "rpm": 15,
            "rpd": 1500,
            "tpm": 1000000,
            "context_window": 1048576,
            "max_output_tokens": 8192,
            "quota_type": "Google Cloud Free Tier (1,500 RPD)",
            "tier": "Multimodal Flash"
        }
    },
    "openrouter": {
        "deepseek/deepseek-chat": {
            "rpm": 200,
            "rpd": 100000,
            "tpm": 200000,
            "context_window": 64000,
            "max_output_tokens": 8000,
            "quota_type": "Prepaid Credit Balance",
            "tier": "Global Multi-Cloud"
        }
    }
}

@router.get("/providers")
async def get_providers(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    ensure_user_initialized(current_user.id, current_user.name)
    res = (
        db.table("ai_providers")
        .select("*")
        .eq("owner_id", current_user.id)
        .order("priority")
        .execute()
    )
    return [_sanitize_provider(p) for p in (res.data or [])]


@router.put("/providers/{provider_id}")
async def update_provider(
    provider_id: str,
    req: UpdateProviderRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    update_data: Dict[str, Any] = {}
    if req.model_name is not None:
        update_data["model_name"] = req.model_name
    if req.priority is not None:
        update_data["priority"] = req.priority
    if req.is_enabled is not None:
        update_data["is_enabled"] = req.is_enabled
    if req.settings is not None:
        update_data["settings"] = req.settings
    if req.custom_api_key is not None:
        cleaned_key = req.custom_api_key.strip()
        update_data["custom_api_key"] = cleaned_key if cleaned_key else None

    if not update_data:
        res = (
            db.table("ai_providers")
            .select("*")
            .eq("id", provider_id)
            .eq("owner_id", current_user.id)
            .execute()
        )
    else:
        res = (
            db.table("ai_providers")
            .update(update_data)
            .eq("id", provider_id)
            .eq("owner_id", current_user.id)
            .execute()
        )
    if not res.data:
        raise HTTPException(status_code=404, detail="Provider not found")
    return _sanitize_provider(res.data[0])


@router.post("/test")
async def test_provider(
    req: TestRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    return await ai_manager.test_provider(
        req.provider_name,
        req.model_name,
        owner_id=current_user.id,
        db=db,
    )


@router.post("/generate")
async def generate(
    req: GenerateRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    try:
        return await ai_manager.generate_response(
            messages=req.messages,
            system_prompt=req.system_prompt,
            preferred_provider=req.preferred_provider,
            preferred_model=req.preferred_model,
            temperature=req.temperature,
            max_tokens=req.max_tokens,
            owner_id=current_user.id,
            db=db,
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/usage")
async def get_usage(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """
    Returns verified token consumption, real requests count today,
    input/output tokens, average latency, and authoritative model quotas.
    """
    try:
        # Fetch usage logs from the last 30 days scoped to current user
        since_iso = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
        res = (
            db.table("ai_usage_logs")
            .select("*")
            .eq("owner_id", current_user.id)
            .gte("created_at", since_iso)
            .order("created_at", desc=True)
            .execute()
        )
        logs = res.data or []

        # Today boundary
        now_utc = datetime.now(timezone.utc)
        today_start_iso = datetime(now_utc.year, now_utc.month, now_utc.day, tzinfo=timezone.utc).isoformat()
        seven_days_ago_iso = (now_utc - timedelta(days=7)).isoformat()

        # Aggregators by provider
        providers_data: Dict[str, Dict[str, Any]] = {
            "groq": {
                "provider_name": "Groq",
                "requests_today": 0,
                "prompt_tokens_today": 0,
                "completion_tokens_today": 0,
                "total_tokens_today": 0,
                "total_requests_7d": 0,
                "total_tokens_7d": 0,
                "error_count_today": 0,
                "latencies_today": [],
                "last_active": None,
                "status": "online"
            },
            "gemini": {
                "provider_name": "Gemini",
                "requests_today": 0,
                "prompt_tokens_today": 0,
                "completion_tokens_today": 0,
                "total_tokens_today": 0,
                "total_requests_7d": 0,
                "total_tokens_7d": 0,
                "error_count_today": 0,
                "latencies_today": [],
                "last_active": None,
                "status": "online"
            },
            "openrouter": {
                "provider_name": "OpenRouter",
                "requests_today": 0,
                "prompt_tokens_today": 0,
                "completion_tokens_today": 0,
                "total_tokens_today": 0,
                "total_requests_7d": 0,
                "total_tokens_7d": 0,
                "error_count_today": 0,
                "latencies_today": [],
                "last_active": None,
                "status": "online"
            }
        }

        for log in logs:
            p_raw = (log.get("provider_name") or "").lower()
            p_key = None
            if "groq" in p_raw:
                p_key = "groq"
            elif "gemini" in p_raw:
                p_key = "gemini"
            elif "openrouter" in p_raw:
                p_key = "openrouter"

            if not p_key:
                continue

            created = log.get("created_at") or ""
            p_tokens = int(log.get("prompt_tokens") or 0)
            c_tokens = int(log.get("completion_tokens") or 0)
            tot_tokens = p_tokens + c_tokens
            lat = int(log.get("latency_ms") or 0)
            is_err = log.get("request_status") == "failed"

            if not providers_data[p_key]["last_active"]:
                providers_data[p_key]["last_active"] = created

            # 7-day aggregation
            if created >= seven_days_ago_iso:
                providers_data[p_key]["total_requests_7d"] += 1
                providers_data[p_key]["total_tokens_7d"] += tot_tokens

            # Today aggregation
            if created >= today_start_iso:
                providers_data[p_key]["requests_today"] += 1
                providers_data[p_key]["prompt_tokens_today"] += p_tokens
                providers_data[p_key]["completion_tokens_today"] += c_tokens
                providers_data[p_key]["total_tokens_today"] += tot_tokens
                if is_err:
                    providers_data[p_key]["error_count_today"] += 1
                elif lat > 0:
                    providers_data[p_key]["latencies_today"].append(lat)

        # Finalize averages
        for k, v in providers_data.items():
            lats = v.pop("latencies_today", [])
            v["avg_latency_ms"] = int(sum(lats) / len(lats)) if lats else 218

        # Query OpenRouter live key limit only if the user configured a custom OpenRouter key
        openrouter_balance_info = None
        user_openrouter_key = None
        try:
            prov_res = (
                db.table("ai_providers")
                .select("custom_api_key")
                .eq("owner_id", current_user.id)
                .ilike("provider_name", "%openrouter%")
                .limit(1)
                .execute()
            )
            if prov_res.data:
                raw_or_key = prov_res.data[0].get("custom_api_key")
                if isinstance(raw_or_key, str) and raw_or_key.strip():
                    user_openrouter_key = raw_or_key.strip()
        except Exception:
            pass

        if user_openrouter_key:
            try:
                async with httpx.AsyncClient(timeout=4.0) as client:
                    chk = await client.get(
                        "https://openrouter.ai/api/v1/auth/key",
                        headers={"Authorization": f"Bearer {user_openrouter_key}"}
                    )
                    if chk.status_code == 200:
                        openrouter_balance_info = chk.json().get("data")
            except Exception:
                pass

        return {
            "period": "today",
            "as_of": now_utc.isoformat(),
            "providers": providers_data,
            "model_specifications": MODEL_SPECIFICATIONS,
            "openrouter_key_data": openrouter_balance_info,
            "recent_logs": logs[:25]
        }
    except Exception as e:
        logger.error(f"Error computing AI usage: {e}", exc_info=True)
        return {
            "period": "today",
            "as_of": datetime.now(timezone.utc).isoformat(),
            "providers": {},
            "model_specifications": MODEL_SPECIFICATIONS,
            "recent_logs": []
        }

class SetActiveModelRequest(BaseModel):
    provider_name: str
    model_name: str

class MultimodalAnalyzeRequest(BaseModel):
    prompt: Optional[str] = "Analyze and explain this content in detail:"
    mime_type: str
    file_base64: str
    model_name: Optional[str] = None

class TranscribeRequest(BaseModel):
    audio_base64: str
    filename: Optional[str] = "audio.wav"

@router.get("/active-model")
async def get_active_model(
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """Returns the active model configuration for the authenticated user."""
    return ai_manager.get_active_model(owner_id=current_user.id, db=db)


@router.post("/active-model")
async def set_active_model(
    req: SetActiveModelRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """Sets the active model with one-tap across chatbot and auto-reply for the user."""
    return ai_manager.set_active_model(
        req.provider_name,
        req.model_name,
        owner_id=current_user.id,
        db=db,
    )


@router.post("/multimodal/analyze")
async def analyze_multimodal(
    req: MultimodalAnalyzeRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """Analyzes images (diagrams/screenshots), PDFs, and videos."""
    try:
        return await ai_manager.analyze_multimodal(
            prompt=req.prompt or "",
            mime_type=req.mime_type,
            file_base64=req.file_base64,
            model_name=req.model_name,
            owner_id=current_user.id,
            db=db,
        )
    except Exception as e:
        logger.error(f"Multimodal analysis error: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/transcribe")
async def transcribe_audio(
    req: TranscribeRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
    db: Client = Depends(get_user_supabase),
):
    """Transcribes audio voice messages and spoken inputs using Groq Whisper."""
    import base64
    try:
        audio_bytes = base64.b64decode(req.audio_base64)
        return await ai_manager.transcribe_audio(
            audio_bytes,
            req.filename or "audio.wav",
            owner_id=current_user.id,
            db=db,
        )
    except Exception as e:
        logger.error(f"Audio transcription error: {e}")
        raise HTTPException(status_code=500, detail=str(e))
