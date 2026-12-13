import os
from dotenv import load_dotenv

# Check backend/.env first, then root .env
backend_env = os.path.join(os.path.dirname(__file__), ".env")
root_env = os.path.join(os.path.dirname(os.path.dirname(__file__)), ".env")

if os.path.exists(backend_env):
    load_dotenv(backend_env, override=True)
elif os.path.exists(root_env):
    load_dotenv(root_env, override=True)
else:
    load_dotenv(override=True)


class Settings:
    SUPABASE_URL: str = os.getenv("SUPABASE_URL", "https://bxtqwqarxddrnkshwezg.supabase.co")
    SUPABASE_PUBLISHABLE_KEY: str = os.getenv("SUPABASE_PUBLISHABLE_KEY", "sb_publishable_sNGNyPCqbfKu5Tum52iaUA_K5J9ODd_")

    # Service-role key must come from environment configuration (never hardcoded in source).
    _raw_secret: str = os.getenv("SUPABASE_SECRET_KEY", "").strip()
    SUPABASE_SECRET_KEY: str = "" if _raw_secret.startswith("sb_publishable_") else _raw_secret

    SUPABASE_JWKS_URL: str = os.getenv("SUPABASE_JWKS_URL", "").strip() or (
        f"{SUPABASE_URL.rstrip('/')}/auth/v1/.well-known/jwks.json" if SUPABASE_URL else ""
    )

    GROQ_API_KEY: str = os.getenv("GROQ_API_KEY", "")
    GEMINI_API_KEY: str = os.getenv("GEMINI_API_KEY", "")
    OPENROUTER_API_KEY: str = os.getenv("OPENROUTER_API_KEY", "")
    OPENROUTER_API_KEY_ALT: str = os.getenv("OPENROUTER_API_KEY_ALT", "")

    # Historical single-tenant UUID retained ONLY for offline migration scripts.
    # STRICTLY DO NOT USE as a runtime authentication or ownership fallback.
    LEGACY_OWNER_ID: str = os.getenv(
        "LEGACY_OWNER_ID",
        os.getenv("DEFAULT_OWNER_ID", "2b1d6345-be7c-44e6-ac31-3db4e9145b44"),
    )
    # Deprecated alias kept solely for backward-compatible imports in legacy migration scripts.
    DEFAULT_OWNER_ID: str = LEGACY_OWNER_ID

    PORT: int = int(os.getenv("PORT", "8000"))
    HOST: str = os.getenv("HOST", "127.0.0.1")


settings = Settings()
