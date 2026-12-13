import hashlib
import hmac
import logging
import threading
import uuid
from typing import Any, Dict, Optional

import jwt
from fastapi import Depends, Header, HTTPException, status
from jwt import PyJWKClient, PyJWKClientConnectionError, PyJWKClientError
from pydantic import BaseModel, Field, field_validator
from supabase import Client

import config
from database import get_supabase, get_user_db

logger = logging.getLogger(__name__)

_ASYMMETRIC_ALGS = ("ES256", "ES384", "ES512", "RS256", "RS384", "RS512", "EdDSA")
_JWKS_CACHE_TTL_SECONDS = 300
_JWKS_ROTATION_COOLDOWN_SECONDS = 5

_jwk_client_lock = threading.Lock()
_jwk_client: Optional[PyJWKClient] = None
_jwk_client_url: Optional[str] = None


class AuthenticatedUser(BaseModel):
    """Verified user identity extracted from Supabase JWT or paired companion device."""

    id: str
    email: Optional[str] = None
    name: Optional[str] = None
    access_token: str = ""
    app_metadata: Dict[str, Any] = Field(default_factory=dict)
    user_metadata: Dict[str, Any] = Field(default_factory=dict)
    device_id: Optional[str] = None

    @field_validator("id")
    @classmethod
    def _validate_uuid(cls, value: str) -> str:
        try:
            return str(uuid.UUID(str(value)))
        except (ValueError, TypeError, AttributeError) as exc:
            raise ValueError("AuthenticatedUser.id must be a valid UUID") from exc


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


def _get_jwks_url() -> str:
    if config.settings.SUPABASE_JWKS_URL:
        return config.settings.SUPABASE_JWKS_URL.strip()
    if config.settings.SUPABASE_URL:
        return f"{config.settings.SUPABASE_URL.rstrip('/')}/auth/v1/.well-known/jwks.json"
    return ""


def _get_expected_issuer() -> Optional[str]:
    if config.settings.SUPABASE_URL:
        return f"{config.settings.SUPABASE_URL.rstrip('/')}/auth/v1"
    return None


def _get_jwk_client() -> PyJWKClient:
    global _jwk_client, _jwk_client_url
    jwks_url = _get_jwks_url()
    if not jwks_url:
        raise PyJWKClientConnectionError("SUPABASE_JWKS_URL / SUPABASE_URL is not configured")

    with _jwk_client_lock:
        if _jwk_client is None or _jwk_client_url != jwks_url:
            _jwk_client = PyJWKClient(
                jwks_url,
                cache_jwk_set=True,
                lifespan=_JWKS_CACHE_TTL_SECONDS,
                cooldown_duration=_JWKS_ROTATION_COOLDOWN_SECONDS,
                timeout=10,
            )
            _jwk_client_url = jwks_url
        return _jwk_client


def _build_user_from_claims(payload: Dict[str, Any], access_token: str) -> AuthenticatedUser:
    sub = payload.get("sub")
    try:
        user_id = str(uuid.UUID(str(sub)))
    except (ValueError, TypeError, AttributeError):
        raise _unauthorized("Invalid token subject claim")

    app_metadata = payload.get("app_metadata")
    if not isinstance(app_metadata, dict):
        app_metadata = {}

    user_metadata = payload.get("user_metadata")
    if not isinstance(user_metadata, dict):
        user_metadata = {}

    email = payload.get("email")
    name = (
        user_metadata.get("full_name")
        or user_metadata.get("name")
        or (email.split("@")[0] if isinstance(email, str) and "@" in email else None)
    )

    return AuthenticatedUser(
        id=user_id,
        email=email,
        name=name,
        access_token=access_token,
        app_metadata=app_metadata,
        user_metadata=user_metadata,
    )


def _verify_via_supabase_get_user(token: str) -> AuthenticatedUser:
    """Validate token authoritatively against Supabase Auth API (never unverified decode)."""
    try:
        user_response = get_supabase().auth.get_user(token)
        supa_user = getattr(user_response, "user", None) if user_response else None
        if not supa_user or not getattr(supa_user, "id", None):
            raise _unauthorized("Invalid or expired authentication token")

        user_id = str(uuid.UUID(str(supa_user.id)))
        app_metadata = getattr(supa_user, "app_metadata", None)
        user_metadata = getattr(supa_user, "user_metadata", None)
        app_meta_dict = app_metadata if isinstance(app_metadata, dict) else {}
        user_meta_dict = user_metadata if isinstance(user_metadata, dict) else {}
        email = getattr(supa_user, "email", None)
        name = (
            user_meta_dict.get("full_name")
            or user_meta_dict.get("name")
            or (email.split("@")[0] if isinstance(email, str) and "@" in email else None)
        )
        return AuthenticatedUser(
            id=user_id,
            email=email,
            name=name,
            access_token=token,
            app_metadata=app_meta_dict,
            user_metadata=user_meta_dict,
        )
    except HTTPException:
        raise
    except Exception as exc:
        logger.debug("Supabase get_user token validation failed: %s", exc)
        raise _unauthorized("Invalid or expired authentication token")


def verify_supabase_jwt(token: str) -> AuthenticatedUser:
    """
    Cryptographically verify a Supabase Bearer JWT using asymmetric JWKS (ES256/RS256/EdDSA)
    with TTL caching and key-rotation refresh, falling back to Supabase Auth get_user()
    when JWKS is unreachable or the token uses an algorithm without a JWKS key.
    Never decodes JWT claims without signature verification.
    """
    clean_token = (token or "").strip()
    if not clean_token or any(ch.isspace() for ch in clean_token):
        raise _unauthorized("Malformed Bearer token")

    try:
        header = jwt.get_unverified_header(clean_token)
    except jwt.InvalidTokenError:
        raise _unauthorized("Malformed JWT header")

    if not isinstance(header, dict) or not header.get("alg"):
        raise _unauthorized("Malformed JWT header")

    alg = str(header["alg"])
    if alg.lower() == "none":
        raise _unauthorized("Unsupported JWT algorithm")

    if alg in _ASYMMETRIC_ALGS and _get_jwks_url():
        try:
            jwk_client = _get_jwk_client()
            signing_key = jwk_client.get_signing_key_from_jwt(clean_token)
            expected_issuer = _get_expected_issuer()
            decode_kwargs: Dict[str, Any] = {
                "algorithms": list(_ASYMMETRIC_ALGS),
                "audience": "authenticated",
                "options": {
                    "verify_signature": True,
                    "verify_exp": True,
                    "verify_aud": True,
                    "verify_iss": bool(expected_issuer),
                    "require": ["exp", "sub", "aud"] + (["iss"] if expected_issuer else []),
                },
                "leeway": 10,
            }
            if expected_issuer:
                decode_kwargs["issuer"] = expected_issuer

            payload = jwt.decode(clean_token, signing_key.key, **decode_kwargs)
            return _build_user_from_claims(payload, clean_token)
        except jwt.ExpiredSignatureError:
            raise _unauthorized("Authentication token has expired")
        except jwt.InvalidTokenError:
            raise _unauthorized("Invalid authentication token")
        except PyJWKClientConnectionError as conn_err:
            logger.warning("JWKS endpoint unreachable (%s); falling back to Supabase get_user", conn_err)
            return _verify_via_supabase_get_user(clean_token)
        except PyJWKClientError:
            raise _unauthorized("Unknown token signing key")

    # Non-JWKS algorithm (e.g. symmetric HS256): validate remotely via Supabase Auth.
    return _verify_via_supabase_get_user(clean_token)


def extract_bearer_token(authorization: Optional[str]) -> str:
    if not authorization:
        raise _unauthorized("Missing Authorization header")
    scheme, _, token = authorization.strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        raise _unauthorized("Invalid Authorization header format; expected Bearer token")
    return token.strip()


def get_current_user(authorization: Optional[str] = Header(None)) -> AuthenticatedUser:
    """FastAPI dependency that verifies the caller's Bearer JWT and returns AuthenticatedUser."""
    token = extract_bearer_token(authorization)
    return verify_supabase_jwt(token)


def get_user_supabase(user: AuthenticatedUser = Depends(get_current_user)) -> Client:
    """
    Return a per-request Supabase client scoped to the verified user's JWT so
    Postgres RLS enforces auth.uid() = owner_id without mutating any shared client.
    """
    if not user.access_token:
        raise _unauthorized("User Bearer token is required for user-scoped database access")
    return get_user_db(user.access_token)


def hash_companion_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def get_companion_device_owner(
    x_device_id: Optional[str] = Header(None),
    x_device_token: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
) -> AuthenticatedUser:
    """
    Authenticate companion webhook requests from Android/Windows via either:
      (a) X-Device-Id + X-Device-Token (SHA-256 verified against active devices.token_hash), or
      (b) Valid user Bearer JWT.
    Never falls back to any default/legacy owner ID.
    """
    dev_id = (x_device_id or "").strip()
    dev_token = (x_device_token or "").strip()

    if dev_id and dev_token:
        expected_hash = hash_companion_token(dev_token)
        try:
            res = (
                get_supabase()
                .table("devices")
                .select("id, owner_id, device_identifier, device_name, is_active, token_hash")
                .eq("device_identifier", dev_id)
                .eq("is_active", True)
                .execute()
            )
            rows = res.data or []
        except Exception as exc:
            logger.error("Companion device lookup failed for %s: %s", dev_id, exc)
            raise _unauthorized("Companion device authentication unavailable")

        for row in rows:
            stored_hash = row.get("token_hash")
            if (
                row.get("is_active") is True
                and isinstance(stored_hash, str)
                and stored_hash
                and hmac.compare_digest(stored_hash, expected_hash)
            ):
                try:
                    owner_id = str(uuid.UUID(str(row.get("owner_id"))))
                except (ValueError, TypeError, AttributeError):
                    raise _unauthorized("Invalid companion device owner")
                return AuthenticatedUser(
                    id=owner_id,
                    name=row.get("device_name"),
                    access_token="",
                    app_metadata={"auth_method": "companion_device"},
                    user_metadata={},
                    device_id=dev_id,
                )

        raise _unauthorized("Invalid or revoked companion device credentials")

    if dev_id or dev_token:
        raise _unauthorized("Both X-Device-Id and X-Device-Token headers are required")

    if authorization:
        return get_current_user(authorization)

    raise _unauthorized("Authentication required: provide X-Device-Id + X-Device-Token or Bearer token")
