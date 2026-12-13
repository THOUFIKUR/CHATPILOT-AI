import logging
from typing import Optional
from supabase import create_client, Client
from supabase.lib.client_options import SyncClientOptions
import config

logger = logging.getLogger(__name__)

_DEFAULT_PROVIDER_SPECS = (
    {
        "provider_name": "groq",
        "model_name": "qwen/qwen3.8-27b",
        "priority": 1,
        "is_enabled": True,
        "allow_private_content": True,
        "monthly_budget": 50.0,
        "settings": {"temperature": 0.7, "max_tokens": 150, "top_p": 1.0},
    },
    {
        "provider_name": "gemini",
        "model_name": "gemini-flash-lite-latest",
        "priority": 2,
        "is_enabled": True,
        "allow_private_content": True,
        "monthly_budget": 50.0,
        "settings": {"temperature": 0.7, "max_tokens": 150, "top_p": 1.0},
    },
    {
        "provider_name": "openrouter",
        "model_name": "deepseek/deepseek-chat",
        "priority": 3,
        "is_enabled": True,
        "allow_private_content": True,
        "monthly_budget": 100.0,
        "settings": {"temperature": 0.7, "max_tokens": 150, "top_p": 1.0},
    },
)


def _init_client() -> Optional[Client]:
    """Initialize the service-role admin client when configured."""
    if not config.settings.SUPABASE_URL or not config.settings.SUPABASE_SECRET_KEY:
        logger.warning(
            "[Database] SUPABASE_URL or SUPABASE_SECRET_KEY is not configured; "
            "admin client initialization deferred."
        )
        return None
    opts = SyncClientOptions(auto_refresh_token=False, persist_session=False)
    return create_client(config.settings.SUPABASE_URL, config.settings.SUPABASE_SECRET_KEY, options=opts)


# Service-role admin client: ONLY for admin auth operations, companion webhook
# owner resolution, and explicitly owner_id-filtered background tasks.
supabase: Optional[Client] = _init_client()


def get_supabase() -> Client:
    """Return the service-role admin client (never use unscoped on user data)."""
    global supabase
    if supabase is None:
        supabase = _init_client()
    if supabase is None:
        raise RuntimeError("SUPABASE_URL and SUPABASE_SECRET_KEY must be configured")
    return supabase


def get_user_db(access_token: str) -> Client:
    """
    Create a lightweight, per-request Supabase client scoped to a user's
    verified JWT so Postgres RLS enforces auth.uid() = owner_id.
    """
    if not access_token or not access_token.strip():
        raise ValueError("access_token is required for user-scoped Supabase client")
    if not config.settings.SUPABASE_URL or not config.settings.SUPABASE_PUBLISHABLE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured")

    opts = SyncClientOptions(auto_refresh_token=False, persist_session=False)
    client = create_client(config.settings.SUPABASE_URL, config.settings.SUPABASE_PUBLISHABLE_KEY, options=opts)
    client.postgrest.auth(access_token.strip())
    return client


def get_auth_client() -> Client:
    """
    Create an isolated ephemeral Supabase client using the publishable key for
    auth sign-in/sign-up/OTP calls so the shared admin client is never mutated.
    """
    if not config.settings.SUPABASE_URL or not config.settings.SUPABASE_PUBLISHABLE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY must be configured")
    opts = SyncClientOptions(auto_refresh_token=False, persist_session=False)
    return create_client(config.settings.SUPABASE_URL, config.settings.SUPABASE_PUBLISHABLE_KEY, options=opts)


def log_activity(
    event_type: str,
    description: str,
    conversation_id: Optional[str] = None,
    metadata: Optional[dict] = None,
    owner_id: Optional[str] = None,
):
    """Insert an activity log scoped to an explicit owner_id."""
    if not owner_id:
        logger.warning(
            "[Database] Skipping log_activity('%s') because explicit owner_id was not provided.",
            event_type,
        )
        return
    try:
        get_supabase().table("activity_logs").insert(
            {
                "owner_id": owner_id,
                "event_type": event_type,
                "description": description,
                "related_conversation_id": conversation_id,
                "metadata": metadata or {},
            }
        ).execute()
    except Exception as e:
        logger.error(f"Failed to log activity: {e}")


def ensure_user_initialized(owner_id: str, display_name: Optional[str] = None) -> None:
    """
    Safely and idempotently seed default ai_providers and app_settings for
    the specified owner_id only when missing.
    """
    if not owner_id:
        logger.warning("[Database] Skipping ensure_user_initialized because owner_id is empty.")
        return

    try:
        sb = get_supabase()
        existing_providers_res = (
            sb.table("ai_providers")
            .select("provider_name")
            .eq("owner_id", owner_id)
            .execute()
        )
        existing_names = {
            row.get("provider_name")
            for row in (existing_providers_res.data or [])
            if row.get("provider_name")
        }
        missing_providers = [
            {"owner_id": owner_id, **spec}
            for spec in _DEFAULT_PROVIDER_SPECS
            if spec["provider_name"] not in existing_names
        ]
        if missing_providers:
            sb.table("ai_providers").insert(missing_providers).execute()
            logger.info("Seeded %d default AI providers for owner %s.", len(missing_providers), owner_id)

        existing_settings_res = (
            sb.table("app_settings")
            .select("id")
            .eq("owner_id", owner_id)
            .limit(1)
            .execute()
        )
        if not existing_settings_res.data:
            sb.table("app_settings").insert(
                {
                    "owner_id": owner_id,
                    "settings": {
                        "auto_reply": False,
                        "reply_delay_min": 2,
                        "reply_delay_max": 5,
                        "default_language": "Auto",
                        "theme": "Light",
                        "user_name": (display_name or "ChatPilot User").strip() or "ChatPilot User",
                        "notification_enabled": True,
                    },
                }
            ).execute()
            logger.info("Seeded default app_settings for owner %s.", owner_id)
    except Exception as e:
        logger.warning(f"Per-user initialization note for {owner_id}: {e}")


def initialize_default_data():
    """
    No-op startup compatibility hook for main.py.
    Multi-user provisioning is performed per authenticated user via ensure_user_initialized(owner_id).
    """
    logger.debug("Startup initialize_default_data check: per-user provisioning active.")
