from fastapi import APIRouter, Depends
from typing import Optional
from pydantic import BaseModel
from auth_dependencies import AuthenticatedUser, get_current_user
from services.parveen_experiment_service import parveen_experiment_service

router = APIRouter(prefix="/api/experiment/parveen", tags=["parveen_experiment"])

class SimulateNotificationRequest(BaseModel):
    notification_id: Optional[str] = None
    source_app: str = "WhatsApp"
    sender: str = "Alex Rivera"
    sender_phone: Optional[str] = "+14155550142"
    message: str
    is_outgoing: bool = False
    title: Optional[str] = None
    has_native_reply_action: bool = False
    simulate_sending: bool = True

@router.get("/status")
def get_parveen_experiment_status(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Returns the current lifecycle and one-shot state of the single-contact sandbox."""
    return parveen_experiment_service.get_status(owner_id=current_user.id)


@router.post("/start")
def start_parveen_experiment(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Starts or resumes the single-contact sandbox."""
    return parveen_experiment_service.start_experiment(owner_id=current_user.id)


@router.post("/stop")
def stop_parveen_experiment(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Pauses the single-contact sandbox."""
    return parveen_experiment_service.stop_experiment(owner_id=current_user.id)


@router.post("/mode")
def set_parveen_mode(
    mode: str = "automatic",
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Sets reply mode: 'automatic' (auto-submit), 'manual' (pre-fill chat only), or 'off'."""
    return parveen_experiment_service.set_reply_mode(mode, owner_id=current_user.id)


@router.post("/emergency-stop")
def emergency_stop_parveen_experiment(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Global emergency stop: immediately halts all processing and disables experiment."""
    return parveen_experiment_service.emergency_stop(owner_id=current_user.id)


@router.post("/reset")
def reset_parveen_experiment(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Resets the experiment state to allow another one-shot test."""
    return parveen_experiment_service.reset_experiment(owner_id=current_user.id)


@router.post("/simulate-notification")
async def simulate_parveen_notification(
    req: SimulateNotificationRequest,
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """
    Simulates or receives an incoming notification event for the single-contact sandbox.
    Runs full validation, safety checks, style personalization, and one-shot enforcement.
    """
    event = req.model_dump()
    result = await parveen_experiment_service.process_notification_event(
        event,
        owner_id=current_user.id,
    )
    return result


@router.get("/diagnostics")
def get_parveen_diagnostics(
    current_user: AuthenticatedUser = Depends(get_current_user),
):
    """Retrieves the recent diagnostic logs and audit trail for the experiment."""
    state = parveen_experiment_service.get_state(owner_id=current_user.id)
    diagnostics = state.get("diagnostic_logs", []) if isinstance(state, dict) else []
    return {
        "status": parveen_experiment_service.get_status(owner_id=current_user.id),
        "diagnostics": diagnostics,
    }
