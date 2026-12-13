import logging
import secrets
from datetime import datetime, timezone
from typing import Optional, Dict, Any, Tuple
from fastapi import APIRouter, HTTPException, Header, Depends
from pydantic import BaseModel
from database import get_supabase, get_auth_client, ensure_user_initialized
from auth_dependencies import (
    AuthenticatedUser,
    get_current_user,
    verify_supabase_jwt,
    extract_bearer_token,
    hash_companion_token,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginRequest(BaseModel):
    email: str
    password: str
    device_name: str = "Windows Workstation"
    device_type: str = "windows"
    device_identifier: str


class SwitchDeviceRequest(BaseModel):
    email: str
    password: str
    device_name: str
    device_type: str
    device_identifier: str


class PairDeviceRequest(BaseModel):
    device_identifier: str
    device_name: str = "Windows Workstation"
    device_type: str = "windows"
    force_switch: bool = False


class ValidateSessionRequest(BaseModel):
    device_identifier: str
    user_id: Optional[str] = None  # Ignored; authoritative user comes from verified JWT
    device_name: Optional[str] = None
    device_type: Optional[str] = None
    rotate_companion_token: bool = False


class RegisterRequest(BaseModel):
    email: str
    password: str
    full_name: str
    phone: Optional[str] = None
    device_name: Optional[str] = None
    device_type: Optional[str] = None
    device_identifier: Optional[str] = None


class ForgotPasswordRequest(BaseModel):
    email: str
    redirect_to: Optional[str] = None


class VerifyOtpRequest(BaseModel):
    email: str
    token: str


class ResetPasswordRequest(BaseModel):
    new_password: str
    email: Optional[str] = None
    access_token: Optional[str] = None


class ChangePasswordRequest(BaseModel):
    email: Optional[str] = None
    current_password: str
    new_password: str


class LogoutRequest(BaseModel):
    device_identifier: str
    user_id: Optional[str] = None  # Ignored; authoritative user comes from verified JWT


def _is_missing_token_hash_column_error(exc: Exception) -> bool:
    msg = str(exc).lower()
    return "token_hash" in msg and ("column" in msg or "pgrst204" in msg or "schema cache" in msg)


def _write_device_row(
    sb,
    existing_row_id: Optional[str],
    payload: Dict[str, Any],
) -> bool:
    """Persist device payload, degrading cleanly if token_hash migration hasn't run yet."""
    try:
        if existing_row_id:
            sb.table("devices").update(payload).eq("id", existing_row_id).execute()
        else:
            sb.table("devices").insert(payload).execute()
        return True
    except Exception as exc:
        if "token_hash" in payload and _is_missing_token_hash_column_error(exc):
            logger.warning("devices.token_hash column missing; saving device without token_hash.")
            fallback_payload = {k: v for k, v in payload.items() if k != "token_hash"}
            if existing_row_id:
                sb.table("devices").update(fallback_payload).eq("id", existing_row_id).execute()
            else:
                sb.table("devices").insert(fallback_payload).execute()
            return False
        raise


def _activate_device_session(
    owner_id: str,
    device_identifier: str,
    device_name: str,
    device_type: str,
    issue_new_token: bool = True,
) -> Tuple[str, Optional[str]]:
    """
    Deactivate all other devices for owner_id, activate this device, and persist a
    fresh SHA-256 hashed companion token when requested or missing.
    """
    sb = get_supabase()
    now = datetime.now(timezone.utc).isoformat()

    # Deactivate all other active device sessions for this owner
    sb.table("devices").update({"is_active": False}).eq("owner_id", owner_id).execute()

    # Look up existing device strictly scoped by (owner_id, device_identifier)
    try:
        existing_res = (
            sb.table("devices")
            .select("id, token_hash")
            .eq("owner_id", owner_id)
            .eq("device_identifier", device_identifier)
            .limit(1)
            .execute()
        )
    except Exception as exc:
        if _is_missing_token_hash_column_error(exc):
            existing_res = (
                sb.table("devices")
                .select("id")
                .eq("owner_id", owner_id)
                .eq("device_identifier", device_identifier)
                .limit(1)
                .execute()
            )
        else:
            raise

    existing_row = existing_res.data[0] if existing_res.data else None
    existing_id = existing_row.get("id") if existing_row else None
    has_existing_hash = bool(existing_row and existing_row.get("token_hash"))

    companion_token: Optional[str] = None
    if issue_new_token or not has_existing_hash:
        companion_token = secrets.token_urlsafe(32)

    upsert_data: Dict[str, Any] = {
        "owner_id": owner_id,
        "device_name": device_name,
        "device_type": device_type,
        "device_identifier": device_identifier,
        "is_active": True,
        "last_seen_at": now,
    }
    if companion_token is not None:
        upsert_data["token_hash"] = hash_companion_token(companion_token)

    persisted_with_hash = _write_device_row(sb, existing_id, upsert_data)
    if not persisted_with_hash:
        companion_token = None

    return now, companion_token


def _display_name_from_user(user_obj: Any, fallback_email: Optional[str] = None) -> str:
    metadata = getattr(user_obj, "user_metadata", None) or {}
    email = getattr(user_obj, "email", None) or fallback_email or ""
    return (
        metadata.get("full_name")
        or metadata.get("name")
        or (email.split("@")[0] if "@" in email else "ChatPilot User")
    )


@router.post("/login")
async def login(req: LoginRequest):
    """
    Authenticates via Supabase Auth and checks for single-active-device conflicts.
    """
    try:
        auth_client = get_auth_client()
        try:
            auth_res = auth_client.auth.sign_in_with_password({
                "email": str(req.email),
                "password": req.password,
            })
        except Exception as auth_err:
            err_str = str(auth_err)
            if "Email not confirmed" in err_str or "email_not_confirmed" in err_str:
                admin_client = get_supabase()
                user_list = admin_client.auth.admin.list_users()
                target_u = next(
                    (u for u in user_list if (u.email or "").lower() == str(req.email).lower()),
                    None,
                )
                if target_u:
                    admin_client.auth.admin.update_user_by_id(target_u.id, {"email_confirm": True})
                    auth_res = get_auth_client().auth.sign_in_with_password({
                        "email": str(req.email),
                        "password": req.password,
                    })
                else:
                    raise auth_err
            else:
                raise auth_err

        user = auth_res.user
        session = auth_res.session

        if not user:
            raise HTTPException(status_code=401, detail="Authentication failed: user not found")

        user_id = str(user.id)
        display_name = _display_name_from_user(user, req.email)

        # Check existing active devices for this user
        dev_res = (
            get_supabase()
            .table("devices")
            .select("id, device_identifier, device_name, device_type, last_seen_at")
            .eq("owner_id", user_id)
            .eq("is_active", True)
            .execute()
        )
        active_devices = dev_res.data or []
        other_active = [d for d in active_devices if d.get("device_identifier") != req.device_identifier]

        if other_active:
            other = other_active[0]
            logger.info(f"Active session conflict detected: User {req.email} is active on {other.get('device_name')}")
            return {
                "status": "conflict",
                "conflict": True,
                "active_device": {
                    "device_name": other.get("device_name", "Another Device"),
                    "device_type": other.get("device_type", "desktop"),
                    "last_active_at": other.get("last_seen_at"),
                },
                "temp_user_id": user_id,
                "message": "Account already active on another device",
            }

        now, companion_token = _activate_device_session(
            owner_id=user_id,
            device_identifier=req.device_identifier,
            device_name=req.device_name,
            device_type=req.device_type,
            issue_new_token=True,
        )
        ensure_user_initialized(user_id, display_name=display_name)

        return {
            "status": "success",
            "conflict": False,
            "user": {
                "id": user_id,
                "email": user.email,
                "name": display_name,
            },
            "session": {
                "access_token": session.access_token if session else "",
                "refresh_token": session.refresh_token if session else "",
                "expires_at": session.expires_at if session else 0,
            },
            "companion_token": companion_token,
            "device_identifier": req.device_identifier,
            "active_device": {
                "device_identifier": req.device_identifier,
                "device_name": req.device_name,
                "device_type": req.device_type,
                "last_active_at": now,
            },
        }

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Login error: {e}")
        err_msg = str(e)
        if "Invalid login credentials" in err_msg or "invalid_credentials" in err_msg:
            raise HTTPException(status_code=401, detail="Invalid email or password")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/confirm-switch")
async def confirm_switch_device(req: SwitchDeviceRequest):
    """
    Revokes the previous device and activates the new device atomically.
    """
    try:
        auth_res = get_auth_client().auth.sign_in_with_password({
            "email": str(req.email),
            "password": req.password,
        })
        user = auth_res.user
        session = auth_res.session
        if not user:
            raise HTTPException(status_code=401, detail="Authentication failed")

        user_id = str(user.id)
        display_name = _display_name_from_user(user, req.email)

        now, companion_token = _activate_device_session(
            owner_id=user_id,
            device_identifier=req.device_identifier,
            device_name=req.device_name,
            device_type=req.device_type,
            issue_new_token=True,
        )
        ensure_user_initialized(user_id, display_name=display_name)

        logger.info(f"Switched active device for {req.email} to {req.device_name} ({req.device_identifier})")

        return {
            "status": "success",
            "message": "Previous device revoked. New device activated.",
            "user": {
                "id": user_id,
                "email": user.email,
                "name": display_name,
            },
            "session": {
                "access_token": session.access_token if session else "",
                "refresh_token": session.refresh_token if session else "",
                "expires_at": session.expires_at if session else 0,
            },
            "companion_token": companion_token,
            "device_identifier": req.device_identifier,
            "active_device": {
                "device_identifier": req.device_identifier,
                "device_name": req.device_name,
                "device_type": req.device_type,
                "last_active_at": now,
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Switch device error: {e}")
        err_msg = str(e)
        if "Invalid login credentials" in err_msg or "invalid_credentials" in err_msg:
            raise HTTPException(status_code=401, detail="Invalid email or password")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/pair-device")
async def pair_device(
    req: PairDeviceRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Pairs the caller's device for OAuth/deep-link sessions authenticated directly with
    Supabase Auth, enforcing single-active-device policy and issuing a companion token.
    """
    try:
        user_id = current_user.id
        sb = get_supabase()
        dev_res = (
            sb.table("devices")
            .select("id, device_identifier, device_name, device_type, last_seen_at")
            .eq("owner_id", user_id)
            .eq("is_active", True)
            .execute()
        )
        active_devices = dev_res.data or []
        other_active = [d for d in active_devices if d.get("device_identifier") != req.device_identifier]

        if other_active and not req.force_switch:
            other = other_active[0]
            return {
                "status": "conflict",
                "conflict": True,
                "active_device": {
                    "device_name": other.get("device_name", "Another Device"),
                    "device_type": other.get("device_type", "desktop"),
                    "last_active_at": other.get("last_seen_at"),
                },
                "message": "Account already active on another device",
            }

        now, companion_token = _activate_device_session(
            owner_id=user_id,
            device_identifier=req.device_identifier,
            device_name=req.device_name,
            device_type=req.device_type,
            issue_new_token=True,
        )
        ensure_user_initialized(user_id, display_name=current_user.name)

        return {
            "status": "success",
            "conflict": False,
            "user": {
                "id": user_id,
                "email": current_user.email,
                "name": current_user.name,
            },
            "companion_token": companion_token,
            "device_identifier": req.device_identifier,
            "active_device": {
                "device_identifier": req.device_identifier,
                "device_name": req.device_name,
                "device_type": req.device_type,
                "last_active_at": now,
            },
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Pair device error for user {current_user.id}: {e}")
        raise HTTPException(status_code=500, detail="Failed to pair device")


@router.post("/validate-session")
async def validate_session(
    req: ValidateSessionRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Authoritative backend check: verifies the caller's JWT and checks whether
    the device_identifier is currently active for that authenticated user.
    If another device took over, returns HTTP 401 with session_revoked_by_another_device.
    """
    try:
        user_id = current_user.id
        sb = get_supabase()

        dev_res = (
            sb.table("devices")
            .select("id, device_identifier, device_name")
            .eq("owner_id", user_id)
            .eq("is_active", True)
            .execute()
        )
        active_devices = dev_res.data or []
        other_active = [d for d in active_devices if d.get("device_identifier") != req.device_identifier]

        if other_active:
            other = other_active[0]
            logger.info(
                f"Device {req.device_identifier} session was revoked by active device: {other.get('device_name')}"
            )
            raise HTTPException(status_code=401, detail="session_revoked_by_another_device")

        now, companion_token = _activate_device_session(
            owner_id=user_id,
            device_identifier=req.device_identifier,
            device_name=req.device_name or "Active Workstation",
            device_type=req.device_type or "windows",
            issue_new_token=req.rotate_companion_token,
        )
        if companion_token is not None:
            ensure_user_initialized(user_id, display_name=current_user.name)

        return {
            "valid": True,
            "active": True,
            "device_identifier": req.device_identifier,
            "companion_token": companion_token,
            "last_active_at": now,
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Error validating session: {e}")
        raise HTTPException(status_code=503, detail="Unable to validate session")


@router.post("/register")
async def register(req: RegisterRequest):
    """
    Registers a new account via Supabase Auth with automatic email confirmation,
    provisions per-user defaults, and optionally pairs the caller's device.
    """
    try:
        admin_client = get_supabase()
        try:
            admin_res = admin_client.auth.admin.create_user({
                "email": str(req.email),
                "password": req.password,
                "email_confirm": True,
                "user_metadata": {
                    "name": req.full_name,
                    "full_name": req.full_name,
                },
            })
            created_user = getattr(admin_res, "user", admin_res)
            user_id = str(created_user.id)
            user_email = created_user.email
        except Exception as admin_err:
            auth_res = get_auth_client().auth.sign_up({
                "email": str(req.email),
                "password": req.password,
                "options": {
                    "data": {
                        "name": req.full_name,
                        "full_name": req.full_name,
                    }
                },
            })
            if not auth_res.user:
                raise admin_err
            user_id = str(auth_res.user.id)
            user_email = auth_res.user.email
            try:
                admin_client.auth.admin.update_user_by_id(user_id, {"email_confirm": True})
            except Exception:
                pass

        ensure_user_initialized(user_id, display_name=req.full_name)

        session_payload: Dict[str, Any] = {}
        companion_token: Optional[str] = None
        try:
            login_res = get_auth_client().auth.sign_in_with_password({
                "email": str(req.email),
                "password": req.password,
            })
            if login_res.session:
                session_payload = {
                    "access_token": login_res.session.access_token,
                    "refresh_token": login_res.session.refresh_token,
                    "expires_at": login_res.session.expires_at,
                }
        except Exception as sign_in_err:
            logger.warning(f"Post-register sign-in note for {req.email}: {sign_in_err}")

        if req.device_identifier:
            _, companion_token = _activate_device_session(
                owner_id=user_id,
                device_identifier=req.device_identifier,
                device_name=req.device_name or "Windows Workstation",
                device_type=req.device_type or "windows",
                issue_new_token=True,
            )

        response: Dict[str, Any] = {
            "status": "success",
            "message": "Account created and verified successfully.",
            "user": {
                "id": user_id,
                "email": user_email,
                "name": req.full_name,
            },
        }
        if session_payload:
            response["session"] = session_payload
        if req.device_identifier:
            response["device_identifier"] = req.device_identifier
            response["companion_token"] = companion_token
        return response
    except Exception as e:
        logger.error(f"Registration error: {e}")
        err_msg = str(e)
        if "User already registered" in err_msg or "already exists" in err_msg:
            raise HTTPException(status_code=409, detail="An account with this email address already exists")
        raise HTTPException(status_code=400, detail=err_msg)


@router.post("/forgot-password")
async def forgot_password(req: ForgotPasswordRequest):
    """
    Sends password recovery email via Supabase Auth.
    """
    try:
        options = {"redirect_to": req.redirect_to} if req.redirect_to else None
        get_auth_client().auth.reset_password_for_email(str(req.email), options=options)
        return {
            "status": "success",
            "message": "Recovery email sent. Check your inbox.",
        }
    except Exception as e:
        logger.error(f"Forgot password error: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/verify-recovery-otp")
async def verify_recovery_otp(req: VerifyOtpRequest):
    """
    Verifies recovery OTP token via Supabase Auth.
    """
    try:
        res = get_auth_client().auth.verify_otp({
            "email": str(req.email),
            "token": req.token,
            "type": "recovery",
        })
        session = res.session
        user_id = str(res.user.id) if res.user else None
        return {
            "status": "success",
            "access_token": session.access_token if session else "",
            "user_id": user_id,
        }
    except Exception as e:
        logger.error(f"OTP verification error: {e}")
        raise HTTPException(status_code=400, detail="Invalid or expired recovery code")


@router.post("/reset-password")
async def reset_password(
    req: ResetPasswordRequest,
    authorization: Optional[str] = Header(None),
):
    """
    Updates user password ONLY after cryptographically verifying a recovery/user access token.
    Never allows unauthenticated password reset by email alone.
    """
    try:
        token: Optional[str] = None
        if authorization:
            token = extract_bearer_token(authorization)
        elif req.access_token and req.access_token.strip():
            token = req.access_token.strip()

        if not token:
            raise HTTPException(
                status_code=401,
                detail="Verified access token is required to reset password",
            )

        verified_user = verify_supabase_jwt(token)

        if req.email and verified_user.email:
            if req.email.strip().lower() != verified_user.email.strip().lower():
                raise HTTPException(status_code=403, detail="Access token does not match the provided email")

        if len(req.new_password) < 6:
            raise HTTPException(status_code=400, detail="Password must be at least 6 characters long")

        get_supabase().auth.admin.update_user_by_id(verified_user.id, {"password": req.new_password})
        logger.info(f"Password reset successfully completed for user {verified_user.id}")
        return {
            "status": "success",
            "message": "Password updated successfully.",
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Reset password error: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/change-password")
async def change_password(
    req: ChangePasswordRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Requires a verified access token AND verifies the current password before updating.
    """
    try:
        if not current_user.email:
            raise HTTPException(status_code=400, detail="Authenticated user has no email address")

        if req.email and req.email.strip().lower() != current_user.email.strip().lower():
            raise HTTPException(status_code=403, detail="Email does not match authenticated user")

        if len(req.new_password) < 6:
            raise HTTPException(status_code=400, detail="New password must be at least 6 characters long")

        try:
            auth_res = get_auth_client().auth.sign_in_with_password({
                "email": current_user.email,
                "password": req.current_password,
            })
        except Exception:
            raise HTTPException(status_code=401, detail="Current password verification failed")

        if not auth_res.user or str(auth_res.user.id) != current_user.id:
            raise HTTPException(status_code=401, detail="Current password verification failed")

        get_supabase().auth.admin.update_user_by_id(current_user.id, {"password": req.new_password})

        return {
            "status": "success",
            "message": "Password updated successfully.",
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Change password error: {e}")
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/logout")
async def logout(
    req: LogoutRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Revokes the active device session and clears companion token hash on logout.
    """
    try:
        sb = get_supabase()
        update_payload: Dict[str, Any] = {"is_active": False, "token_hash": None}
        try:
            (
                sb.table("devices")
                .update(update_payload)
                .eq("owner_id", current_user.id)
                .eq("device_identifier", req.device_identifier)
                .execute()
            )
        except Exception as exc:
            if _is_missing_token_hash_column_error(exc):
                (
                    sb.table("devices")
                    .update({"is_active": False})
                    .eq("owner_id", current_user.id)
                    .eq("device_identifier", req.device_identifier)
                    .execute()
                )
            else:
                raise
        return {"status": "success", "message": "Signed out successfully."}
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Logout error: {e}")
        raise HTTPException(status_code=500, detail="Failed to revoke device session")


@router.get("/active-device")
async def get_active_device(current_user: AuthenticatedUser = Depends(get_current_user)):
    """
    Returns current active device info for the authenticated user.
    """
    res = (
        get_supabase()
        .table("devices")
        .select("id, owner_id, device_type, device_name, device_identifier, is_active, last_seen_at, created_at")
        .eq("owner_id", current_user.id)
        .eq("is_active", True)
        .execute()
    )
    if res.data:
        device_row = dict(res.data[0])
        device_row.pop("token_hash", None)
        return device_row
    return {
        "device_name": None,
        "device_type": None,
        "device_identifier": None,
        "is_active": False,
        "last_seen_at": None,
    }
