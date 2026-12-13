from typing import Optional
from supabase import Client
from database import get_supabase


def require_owner_id(owner_id: Optional[str]) -> str:
    """Validate that an explicit non-blank owner_id was provided."""
    if not owner_id or not str(owner_id).strip():
        raise ValueError("owner_id is required")
    return str(owner_id).strip()


def resolve_db(db: Optional[Client] = None) -> Client:
    """Prefer caller-supplied user-scoped Supabase client; fall back to admin client."""
    return db if db is not None else get_supabase()
