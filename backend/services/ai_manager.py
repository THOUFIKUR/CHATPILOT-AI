import re
import httpx
import time
import logging
from typing import List, Dict, Any, Optional
from config import settings
from database import get_supabase, log_activity
from services._tenant import require_owner_id, resolve_db
from services.analytics_service import capture_event

logger = logging.getLogger(__name__)

DEFAULT_ACTIVE_MODEL: Dict[str, str] = {
    "provider_name": "groq",
    "model_name": "qwen/qwen3.8-27b",
}


class AIProviderManager:
    def __init__(self):
        self._active_models: Dict[str, Dict[str, str]] = {}

    @property
    def supabase(self):
        return get_supabase()

    @staticmethod
    def _default_model_for(provider_name: str) -> str:
        p = (provider_name or "").lower()
        if "groq" in p:
            return "qwen/qwen3.8-27b"
        if "gemini" in p:
            return "gemini-flash-lite-latest"
        if "openrouter" in p:
            return "deepseek/deepseek-chat"
        return "qwen/qwen3.8-27b"

    @staticmethod
    def _sanitize_error(err: Any, custom_key: Optional[str] = None) -> str:
        msg = str(err or "")
        msg = re.sub(r"([?&]key=)[^&\s\"']+", r"\1***", msg)
        msg = re.sub(r"(Bearer\s+)[^\s\"']+", r"\1***", msg, flags=re.IGNORECASE)
        for secret in (
            custom_key,
            settings.GROQ_API_KEY,
            settings.GEMINI_API_KEY,
            settings.OPENROUTER_API_KEY,
            settings.OPENROUTER_API_KEY_ALT,
        ):
            if secret and len(secret) >= 6:
                msg = msg.replace(secret, "***")
        return msg

    @staticmethod
    def _classify_error_code(err: Any) -> str:
        """Map an exception to a safe, non-PII error code without raw text or keys."""
        if isinstance(err, httpx.TimeoutException):
            return "timeout"
        if isinstance(err, httpx.HTTPStatusError):
            return f"http_{err.response.status_code}"
        msg = str(err or "").lower()
        if "429" in msg or "rate limit" in msg or "quota" in msg or "exhausted" in msg:
            return "rate_limited"
        if "401" in msg or "403" in msg or "unauthorized" in msg or "invalid api key" in msg:
            return "auth_error"
        if "empty or blank text" in msg:
            return "empty_response"
        if "not configured" in msg or "api key" in msg:
            return "missing_api_key"
        if "timeout" in msg or "timed out" in msg:
            return "timeout"
        return type(err).__name__

    def _resolve_custom_key(
        self,
        provider_name: str,
        owner_id: Optional[str],
        db=None,
    ) -> Optional[str]:
        if not owner_id:
            return None
        try:
            p_clean = provider_name.lower().strip()
            res = (
                resolve_db(db)
                .table("ai_providers")
                .select("custom_api_key")
                .eq("owner_id", owner_id)
                .ilike("provider_name", f"%{p_clean}%")
                .limit(1)
                .execute()
            )
            if res.data:
                key_val = (res.data[0].get("custom_api_key") or "").strip()
                if key_val:
                    return key_val
        except Exception as e:
            logger.debug(f"Could not inspect custom_api_key for {provider_name}: {e}")
        return None

    def get_active_model(self, owner_id: str, db=None) -> Dict[str, str]:
        """Returns the active model configuration for a specific owner_id."""
        owner_id = require_owner_id(owner_id)
        if owner_id in self._active_models:
            return dict(self._active_models[owner_id])

        try:
            res = (
                resolve_db(db)
                .table("ai_providers")
                .select("provider_name, model_name, priority, is_enabled")
                .eq("owner_id", owner_id)
                .eq("is_enabled", True)
                .order("priority", desc=False)
                .limit(1)
                .execute()
            )
            if res.data:
                row = res.data[0]
                p_name = (row.get("provider_name") or "groq").lower().strip()
                m_name = (row.get("model_name") or "").strip() or self._default_model_for(p_name)
                active = {"provider_name": p_name, "model_name": m_name}
                self._active_models[owner_id] = active
                return dict(active)
        except Exception as e:
            logger.warning(f"Failed to load active model for owner {owner_id}: {e}")

        return dict(DEFAULT_ACTIVE_MODEL)

    def set_active_model(self, provider_name: str, model_name: str, owner_id: str, db=None) -> Dict[str, str]:
        """Sets the active model for owner_id across chatbot and auto-reply."""
        owner_id = require_owner_id(owner_id)
        p_clean = provider_name.lower().strip()
        m_clean = model_name.strip()
        self._active_models[owner_id] = {
            "provider_name": p_clean,
            "model_name": m_clean,
        }
        logger.info(f"Active AI model for owner {owner_id} set to: {p_clean} ({m_clean})")
        try:
            client = resolve_db(db)
            client.table("ai_providers").update({
                "priority": 1,
                "model_name": m_clean,
                "is_enabled": True,
            }).eq("owner_id", owner_id).ilike("provider_name", f"%{p_clean}%").execute()

            others = (
                client.table("ai_providers")
                .select("id, provider_name")
                .eq("owner_id", owner_id)
                .not_.ilike("provider_name", f"%{p_clean}%")
                .execute()
                .data
                or []
            )
            for idx, op in enumerate(others):
                client.table("ai_providers").update({"priority": idx + 2}).eq("id", op["id"]).eq("owner_id", owner_id).execute()
        except Exception as e:
            logger.warning(f"Could not persist active model priority in DB for {owner_id}: {e}")

        return dict(self._active_models[owner_id])

    async def test_provider(
        self,
        provider_name: str,
        model_name: Optional[str] = None,
        owner_id: Optional[str] = None,
        db=None,
    ) -> Dict[str, Any]:
        """Test connection and return latency + sample output."""
        if owner_id is not None:
            owner_id = require_owner_id(owner_id)
        custom_key = self._resolve_custom_key(provider_name, owner_id, db=db) if owner_id else None
        start_time = time.time()
        test_prompt = "Hello! Test connection. Respond with 1 sentence."
        try:
            result = await self.generate_with_provider(
                provider_name=provider_name,
                messages=[{"role": "user", "content": test_prompt}],
                model_name=model_name,
                max_tokens=30,
                api_key=custom_key,
            )
            latency = int((time.time() - start_time) * 1000)
            if owner_id:
                self._log_usage(
                    provider_name=provider_name,
                    model_name=result.get("model") or model_name or self._default_model_for(provider_name),
                    request_status="success",
                    prompt_tokens=result.get("prompt_tokens", 0),
                    completion_tokens=result.get("completion_tokens", 0),
                    estimated_cost=result.get("estimated_cost", 0.0),
                    latency_ms=latency,
                    owner_id=owner_id,
                    db=db,
                )
            return {
                "success": True,
                "provider": provider_name,
                "model": result.get("model"),
                "latency_ms": latency,
                "response": result.get("content"),
            }
        except Exception as e:
            latency = int((time.time() - start_time) * 1000)
            safe_err = self._sanitize_error(e, custom_key)
            resolved_model = model_name or self._default_model_for(provider_name)
            capture_event(
                owner_id or "backend-system",
                "ai_provider_backend_failed",
                {
                    "provider": provider_name,
                    "model": resolved_model,
                    "error_code": self._classify_error_code(e),
                },
            )
            if owner_id:
                self._log_usage(
                    provider_name=provider_name,
                    model_name=resolved_model,
                    request_status="error",
                    prompt_tokens=0,
                    completion_tokens=0,
                    estimated_cost=0.0,
                    latency_ms=latency,
                    error_code=safe_err[:50],
                    owner_id=owner_id,
                    db=db,
                )
            return {
                "success": False,
                "provider": provider_name,
                "latency_ms": latency,
                "error": safe_err,
            }

    async def generate_response(
        self,
        messages: List[Dict[str, str]],
        system_prompt: Optional[str] = None,
        preferred_provider: Optional[str] = None,
        preferred_model: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 200,
        allow_private_content: bool = True,
        owner_id: str = "",
        db=None,
    ) -> Dict[str, Any]:
        """Generate response with fallback across enabled providers for owner_id."""
        owner_id = require_owner_id(owner_id)
        client = resolve_db(db)

        try:
            db_providers = (
                client.table("ai_providers")
                .select("*")
                .eq("owner_id", owner_id)
                .eq("is_enabled", True)
                .order("priority", desc=False)
                .execute()
            )
            provider_list = db_providers.data or []
        except Exception as e:
            logger.warning(f"Failed to fetch AI providers from database for {owner_id}: {e}")
            provider_list = []

        if not provider_list:
            logger.info(f"Using default provider list for {owner_id} (Groq, Gemini, OpenRouter)")
            provider_list = [
                {"provider_name": "groq", "model_name": "qwen/qwen3.8-27b", "priority": 1, "is_enabled": True},
                {"provider_name": "gemini", "model_name": "gemini-flash-lite-latest", "priority": 2, "is_enabled": True},
                {"provider_name": "openrouter", "model_name": "deepseek/deepseek-chat", "priority": 3, "is_enabled": True},
            ]

        owner_custom_keys: Dict[str, Optional[str]] = {}
        for p in provider_list:
            pname = (p.get("provider_name") or "").lower().strip()
            ckey = (p.get("custom_api_key") or "").strip() or None
            if pname and ckey:
                owner_custom_keys[pname] = ckey

        # If no explicit provider given, use the active model chosen by this owner
        if not preferred_provider and not preferred_model:
            active = self.get_active_model(owner_id=owner_id, db=client)
            preferred_provider = active.get("provider_name")
            preferred_model = active.get("model_name")

        if preferred_provider:
            provider_list = sorted(
                provider_list,
                key=lambda p: 0 if p["provider_name"].lower() == preferred_provider.lower() else 1,
            )

        full_messages = []
        if system_prompt:
            full_messages.append({"role": "system", "content": system_prompt})
        full_messages.extend(messages)

        last_error = None
        for prov in provider_list:
            prov_name = prov["provider_name"]
            if preferred_model and prov_name.lower() == (preferred_provider or "").lower():
                model = preferred_model
            else:
                model = prov.get("model_name")
                if not model or model == "llama-3.3-70b-versatile":
                    model = self._default_model_for(prov_name)

            if not allow_private_content and not prov.get("allow_private_content", True):
                logger.info(f"Skipping {prov_name} due to privacy constraint.")
                continue

            custom_key = (prov.get("custom_api_key") or "").strip() or None
            start_t = time.time()
            try:
                logger.info(f"Attempting generation with {prov_name} ({model}) for {owner_id}...")
                res = await self.generate_with_provider(
                    provider_name=prov_name,
                    messages=full_messages,
                    model_name=model,
                    temperature=temperature,
                    max_tokens=max_tokens,
                    api_key=custom_key,
                )
                latency = int((time.time() - start_t) * 1000)

                content_text = (res.get("content") or "").strip()
                if not content_text:
                    raise ValueError(f"Provider {prov_name} returned empty or blank text.")

                self._log_usage(
                    provider_name=prov_name,
                    model_name=res.get("model", model),
                    request_status="success",
                    prompt_tokens=res.get("prompt_tokens", 0),
                    completion_tokens=res.get("completion_tokens", 0),
                    estimated_cost=res.get("estimated_cost", 0.0),
                    latency_ms=latency,
                    owner_id=owner_id,
                    db=client,
                )

                if last_error:
                    err_str = str(last_error).lower()
                    if any(kw in err_str for kw in ("429", "rate limit", "token", "quota", "exhausted", "capacity")):
                        logger.warning(
                            f"Auto-switching active model for {owner_id} to {prov_name} ({model}) due to rate limit/token exhaustion."
                        )
                        self._active_models[owner_id] = {
                            "provider_name": prov_name,
                            "model_name": res.get("model", model),
                        }
                        try:
                            log_activity(
                                event_type="model_failover",
                                description=(
                                    f"Automatic failover: Switched active model to {prov_name} "
                                    f"({res.get('model', model)}) due to token/rate limit on previous provider."
                                ),
                                metadata={
                                    "new_provider": prov_name,
                                    "new_model": res.get("model", model),
                                    "previous_error": str(last_error)[:100],
                                },
                                owner_id=owner_id,
                            )
                        except Exception:
                            pass

                return {
                    "provider": prov_name,
                    "model": res.get("model", model),
                    "content": content_text,
                    "latency_ms": latency,
                    "prompt_tokens": res.get("prompt_tokens", 0),
                    "completion_tokens": res.get("completion_tokens", 0),
                }
            except Exception as e:
                latency = int((time.time() - start_t) * 1000)
                safe_err = self._sanitize_error(e, custom_key)
                logger.warning(f"Provider {prov_name} ({model}) failed or returned empty: {safe_err}. Falling back...")
                capture_event(
                    owner_id or "backend-system",
                    "ai_provider_backend_failed",
                    {
                        "provider": prov_name,
                        "model": model,
                        "error_code": self._classify_error_code(e),
                    },
                )
                self._log_usage(
                    provider_name=prov_name,
                    model_name=model,
                    request_status="error",
                    prompt_tokens=0,
                    completion_tokens=0,
                    estimated_cost=0.0,
                    latency_ms=latency,
                    error_code=safe_err[:50],
                    owner_id=owner_id,
                    db=client,
                )
                last_error = safe_err

        # Last-resort guaranteed fallback: Gemini flash-lite or OpenRouter deepseek
        logger.warning("All configured providers failed. Attempting guaranteed fallback with gemini-flash-lite-latest and deepseek-chat...")
        gem_key = owner_custom_keys.get("gemini")
        try:
            start_t = time.time()
            fallback_res = await self._call_gemini(
                messages=full_messages,
                model="gemini-flash-lite-latest",
                temp=0.7,
                max_tokens=max_tokens,
                api_key=gem_key,
            )
            latency = int((time.time() - start_t) * 1000)
            content_text = (fallback_res.get("content") or "").strip()
            if content_text:
                self._log_usage(
                    "gemini",
                    "gemini-flash-lite-latest",
                    "success",
                    fallback_res.get("prompt_tokens", 0),
                    fallback_res.get("completion_tokens", 0),
                    0.0,
                    latency,
                    owner_id=owner_id,
                    db=client,
                )
                return {
                    "provider": "gemini",
                    "model": "gemini-flash-lite-latest",
                    "content": content_text,
                    "latency_ms": latency,
                    "prompt_tokens": fallback_res.get("prompt_tokens", 0),
                    "completion_tokens": fallback_res.get("completion_tokens", 0),
                }
        except Exception as fb_err1:
            logger.warning(f"Guaranteed Gemini fallback failed: {self._sanitize_error(fb_err1, gem_key)}. Trying OpenRouter deepseek...")
            capture_event(
                owner_id or "backend-system",
                "ai_provider_backend_failed",
                {
                    "provider": "gemini",
                    "model": "gemini-flash-lite-latest",
                    "error_code": self._classify_error_code(fb_err1),
                },
            )
            or_key = owner_custom_keys.get("openrouter")
            try:
                start_t = time.time()
                fallback_res = await self._call_openrouter(
                    messages=full_messages,
                    model="deepseek/deepseek-chat",
                    temp=0.7,
                    max_tokens=max_tokens,
                    api_key=or_key,
                )
                latency = int((time.time() - start_t) * 1000)
                content_text = (fallback_res.get("content") or "").strip()
                if content_text:
                    self._log_usage(
                        "openrouter",
                        "deepseek/deepseek-chat",
                        "success",
                        fallback_res.get("prompt_tokens", 0),
                        fallback_res.get("completion_tokens", 0),
                        0.0,
                        latency,
                        owner_id=owner_id,
                        db=client,
                    )
                    return {
                        "provider": "openrouter",
                        "model": "deepseek/deepseek-chat",
                        "content": content_text,
                        "latency_ms": latency,
                        "prompt_tokens": fallback_res.get("prompt_tokens", 0),
                        "completion_tokens": fallback_res.get("completion_tokens", 0),
                    }
            except Exception as fb_err2:
                logger.error(f"Guaranteed OpenRouter fallback also failed: {self._sanitize_error(fb_err2, or_key)}")
                capture_event(
                    owner_id or "backend-system",
                    "ai_provider_backend_failed",
                    {
                        "provider": "openrouter",
                        "model": "deepseek/deepseek-chat",
                        "error_code": self._classify_error_code(fb_err2),
                    },
                )

        capture_event(
            owner_id or "backend-system",
            "ai_provider_backend_failed",
            {
                "provider": "all",
                "model": "all",
                "error_code": "all_providers_failed",
            },
        )
        raise Exception(f"All AI providers failed. Last error: {self._sanitize_error(last_error)}")

    async def generate_with_provider(
        self,
        provider_name: str,
        messages: List[Dict[str, str]],
        model_name: Optional[str] = None,
        temperature: float = 0.7,
        max_tokens: int = 200,
        api_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        p_name = provider_name.lower()
        if "groq" in p_name:
            return await self._call_groq(messages, model_name or "qwen/qwen3.8-27b", temperature, max_tokens, api_key=api_key)
        elif "gemini" in p_name:
            return await self._call_gemini(messages, model_name or "gemini-flash-lite-latest", temperature, max_tokens, api_key=api_key)
        elif "openrouter" in p_name:
            return await self._call_openrouter(messages, model_name or "deepseek/deepseek-chat", temperature, max_tokens, api_key=api_key)
        else:
            raise ValueError(f"Unsupported AI provider: {provider_name}")

    # Groq thinking/reasoning models require temperature=1 and need reasoning_effort
    GROQ_THINKING_MODELS = {
        "qwen/qwen3.8-27b",
        "qwen/qwen3-32b",
        "qwen/qwen3.5-32b",
    }

    async def _call_groq(
        self,
        messages: List[Dict[str, str]],
        model: str,
        temp: float,
        max_tokens: int,
        api_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        key_to_use = (api_key or settings.GROQ_API_KEY or "").strip()
        url = "https://api.groq.com/openai/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {key_to_use}",
            "Content-Type": "application/json",
            "User-Agent": "ChatPilotAI/1.0",
        }
        is_thinking_model = model in self.GROQ_THINKING_MODELS
        actual_temp = 1.0 if is_thinking_model else temp
        actual_max_tokens = max_tokens * 5 if is_thinking_model else max_tokens

        payload: Dict[str, Any] = {
            "model": model,
            "messages": messages,
            "temperature": actual_temp,
            "max_tokens": actual_max_tokens,
        }
        if is_thinking_model:
            payload["thinking"] = {"type": "disabled"}

        async with httpx.AsyncClient(timeout=30.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code == 400:
                payload.pop("thinking", None)
                payload["temperature"] = temp
                payload["max_tokens"] = max_tokens
                resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code != 200:
                raise Exception(f"Groq API error {resp.status_code}: {self._sanitize_error(resp.text[:200], key_to_use)}")
            data = resp.json()
            usage = data.get("usage", {})
            msg_obj = data["choices"][0]["message"]
            content_text = (msg_obj.get("content") or "").strip()
            if not content_text:
                content_text = (msg_obj.get("reasoning") or "").strip()
            if not content_text:
                finish_reason = data.get("choices", [{}])[0].get("finish_reason", "unknown")
                raise ValueError(f"Groq {model} returned empty content (finish_reason={finish_reason}). Switching to fallback provider.")
            return {
                "content": content_text.strip(),
                "model": data.get("model", model),
                "prompt_tokens": usage.get("prompt_tokens", 0),
                "completion_tokens": usage.get("completion_tokens", 0),
                "estimated_cost": 0.0001,
            }

    async def _call_gemini(
        self,
        messages: List[Dict[str, str]],
        model: str,
        temp: float,
        max_tokens: int,
        api_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        key_to_use = (api_key or settings.GEMINI_API_KEY or "").strip()
        clean_model = model.replace("models/", "")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent?key={key_to_use}"

        system_instruction = None
        contents = []
        for m in messages:
            if m["role"] == "system":
                system_instruction = {"parts": [{"text": m["content"]}]}
            else:
                role = "user" if m["role"] == "user" else "model"
                contents.append({"role": role, "parts": [{"text": m["content"]}]})

        payload: Dict[str, Any] = {
            "contents": contents,
            "generationConfig": {
                "temperature": temp,
                "maxOutputTokens": max_tokens,
            },
        }
        if system_instruction:
            payload["systemInstruction"] = system_instruction

        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, json=payload)
            if resp.status_code != 200:
                raise Exception(f"Gemini API error {resp.status_code}: {self._sanitize_error(resp.text, key_to_use)}")
            data = resp.json()
            candidates = data.get("candidates", [])
            if not candidates or "content" not in candidates[0]:
                raise Exception("Gemini returned empty candidate")
            text = candidates[0]["content"]["parts"][0]["text"].strip()
            usage = data.get("usageMetadata", {})
            return {
                "content": text,
                "model": clean_model,
                "prompt_tokens": usage.get("promptTokenCount", 0),
                "completion_tokens": usage.get("candidatesTokenCount", 0),
                "estimated_cost": 0.0001,
            }

    async def _call_openrouter(
        self,
        messages: List[Dict[str, str]],
        model: str,
        temp: float,
        max_tokens: int,
        api_key: Optional[str] = None,
    ) -> Dict[str, Any]:
        key_to_use = (api_key or settings.OPENROUTER_API_KEY or "").strip()
        url = "https://openrouter.ai/api/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {key_to_use}",
            "Content-Type": "application/json",
            "HTTP-Referer": "https://chatpilot.local",
            "X-Title": "ChatPilot AI",
        }
        payload = {
            "model": model,
            "messages": messages,
            "temperature": temp,
            "max_tokens": max_tokens,
        }
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, headers=headers, json=payload)
            if resp.status_code != 200:
                if not api_key and settings.OPENROUTER_API_KEY_ALT:
                    headers["Authorization"] = f"Bearer {settings.OPENROUTER_API_KEY_ALT}"
                    resp2 = await client.post(url, headers=headers, json=payload)
                    if resp2.status_code == 200:
                        data = resp2.json()
                        usage = data.get("usage", {})
                        return {
                            "content": data["choices"][0]["message"]["content"].strip(),
                            "model": data.get("model", model),
                            "prompt_tokens": usage.get("prompt_tokens", 0),
                            "completion_tokens": usage.get("completion_tokens", 0),
                            "estimated_cost": 0.00005,
                        }
                raise Exception(f"OpenRouter API error {resp.status_code}: {self._sanitize_error(resp.text, key_to_use)}")
            data = resp.json()
            usage = data.get("usage", {})
            return {
                "content": data["choices"][0]["message"]["content"].strip(),
                "model": data.get("model", model),
                "prompt_tokens": usage.get("prompt_tokens", 0),
                "completion_tokens": usage.get("completion_tokens", 0),
                "estimated_cost": 0.00005,
            }

    async def analyze_multimodal(
        self,
        prompt: str,
        mime_type: str,
        file_base64: str,
        model_name: Optional[str] = None,
        owner_id: Optional[str] = None,
        db=None,
    ) -> Dict[str, Any]:
        """
        Multimodal analysis for images, PDF, and audio using Gemini 1.5 Flash.
        """
        if owner_id is not None:
            owner_id = require_owner_id(owner_id)
        custom_key = self._resolve_custom_key("gemini", owner_id, db=db) if owner_id else None
        key_to_use = (custom_key or settings.GEMINI_API_KEY or "").strip()

        clean_model = (model_name or "gemini-1.5-flash").replace("models/", "")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{clean_model}:generateContent?key={key_to_use}"

        payload = {
            "contents": [
                {
                    "parts": [
                        {"text": prompt or "Analyze and explain this content in detail:"},
                        {
                            "inlineData": {
                                "mimeType": mime_type,
                                "data": file_base64,
                            }
                        },
                    ]
                }
            ],
            "generationConfig": {
                "temperature": 0.4,
                "maxOutputTokens": 1000,
            },
        }
        start_t = time.time()
        try:
            async with httpx.AsyncClient(timeout=45.0) as client:
                resp = await client.post(url, json=payload)
                if resp.status_code != 200:
                    raise Exception(f"Gemini Multimodal error {resp.status_code}: {self._sanitize_error(resp.text, key_to_use)}")
                data = resp.json()
                candidates = data.get("candidates", [])
                if not candidates or "content" not in candidates[0]:
                    raise Exception("Gemini returned empty candidate for multimodal analysis")
                analysis_text = candidates[0]["content"]["parts"][0]["text"].strip()
                usage = data.get("usageMetadata", {})
                latency = int((time.time() - start_t) * 1000)
                if owner_id:
                    self._log_usage(
                        provider_name="gemini",
                        model_name=clean_model,
                        request_status="success",
                        prompt_tokens=usage.get("promptTokenCount", 0),
                        completion_tokens=usage.get("candidatesTokenCount", 0),
                        estimated_cost=0.0001,
                        latency_ms=latency,
                        owner_id=owner_id,
                        db=db,
                    )
                return {
                    "success": True,
                    "content": analysis_text,
                    "model": clean_model,
                    "mime_type": mime_type,
                }
        except Exception as e:
            latency = int((time.time() - start_t) * 1000)
            safe_err = self._sanitize_error(e, key_to_use)
            if owner_id:
                self._log_usage(
                    provider_name="gemini",
                    model_name=clean_model,
                    request_status="error",
                    prompt_tokens=0,
                    completion_tokens=0,
                    estimated_cost=0.0,
                    latency_ms=latency,
                    error_code=safe_err[:50],
                    owner_id=owner_id,
                    db=db,
                )
            raise Exception(safe_err)

    async def transcribe_audio(
        self,
        audio_bytes: bytes,
        filename: str = "audio.wav",
        owner_id: Optional[str] = None,
        db=None,
    ) -> Dict[str, Any]:
        """
        Transcribes voice messages and voice inputs using Groq Whisper.
        """
        if owner_id is not None:
            owner_id = require_owner_id(owner_id)
        custom_key = self._resolve_custom_key("groq", owner_id, db=db) if owner_id else None
        key_to_use = (custom_key or settings.GROQ_API_KEY or "").strip()

        url = "https://api.groq.com/openai/v1/audio/transcriptions"
        headers = {
            "Authorization": f"Bearer {key_to_use}",
        }
        files = {
            "file": (filename, audio_bytes, "audio/wav"),
        }
        data = {
            "model": "whisper-large-v3-turbo",
            "response_format": "json",
        }
        start_t = time.time()
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                resp = await client.post(url, headers=headers, data=data, files=files)
                if resp.status_code != 200:
                    data["model"] = "whisper-large-v3"
                    resp2 = await client.post(url, headers=headers, data=data, files=files)
                    if resp2.status_code != 200:
                        raise Exception(f"Groq Whisper error {resp.status_code}: {self._sanitize_error(resp.text, key_to_use)}")
                    resp = resp2
                res_data = resp.json()
                transcription = (res_data.get("text") or "").strip()
                latency = int((time.time() - start_t) * 1000)
                if owner_id:
                    self._log_usage(
                        provider_name="groq",
                        model_name=data["model"],
                        request_status="success",
                        prompt_tokens=0,
                        completion_tokens=0,
                        estimated_cost=0.0001,
                        latency_ms=latency,
                        owner_id=owner_id,
                        db=db,
                    )
                return {
                    "success": True,
                    "text": transcription,
                    "model": data["model"],
                }
        except Exception as e:
            latency = int((time.time() - start_t) * 1000)
            safe_err = self._sanitize_error(e, key_to_use)
            if owner_id:
                self._log_usage(
                    provider_name="groq",
                    model_name=data["model"],
                    request_status="error",
                    prompt_tokens=0,
                    completion_tokens=0,
                    estimated_cost=0.0,
                    latency_ms=latency,
                    error_code=safe_err[:50],
                    owner_id=owner_id,
                    db=db,
                )
            raise Exception(safe_err)

    def _log_usage(
        self,
        provider_name: str,
        model_name: str,
        request_status: str,
        prompt_tokens: int,
        completion_tokens: int,
        estimated_cost: float,
        latency_ms: int,
        error_code: Optional[str] = None,
        owner_id: Optional[str] = None,
        db=None,
    ):
        if not owner_id:
            logger.warning("Skipping ai_usage_logs insert without explicit owner_id.")
            return
        try:
            resolve_db(db).table("ai_usage_logs").insert({
                "owner_id": owner_id,
                "provider_name": provider_name,
                "model_name": model_name,
                "request_status": request_status,
                "prompt_tokens": prompt_tokens,
                "completion_tokens": completion_tokens,
                "estimated_cost": estimated_cost,
                "latency_ms": latency_ms,
                "error_code": error_code,
            }).execute()
        except Exception as e:
            logger.error(f"Error logging AI usage: {e}")


ai_manager = AIProviderManager()
