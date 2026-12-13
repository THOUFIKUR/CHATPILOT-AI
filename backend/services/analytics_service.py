import logging
import threading
from typing import Any, Dict, Optional

from posthog import Posthog

from config import settings

logger = logging.getLogger(__name__)

FORBIDDEN_KEYS = frozenset({
    "message",
    "prompt",
    "reply",
    "draft_text",
    "phone",
    "password",
    "api_key",
    "token",
    "content",
    "exception",
    "traceback",
})

_client_lock = threading.Lock()
_posthog_client: Optional[Posthog] = None
_client_initialized = False


def _get_client() -> Optional[Posthog]:
    """Lazily initialize and return the PostHog client when configured."""
    global _posthog_client, _client_initialized
    if _client_initialized:
        return _posthog_client

    with _client_lock:
        if _client_initialized:
            return _posthog_client

        token = (settings.POSTHOG_PROJECT_TOKEN or "").strip()
        if not token:
            _client_initialized = True
            _posthog_client = None
            return None

        try:
            _posthog_client = Posthog(
                project_api_key=token,
                host=settings.POSTHOG_HOST,
                enable_exception_autocapture=False,
            )
        except Exception as exc:
            logger.warning("Failed to initialize PostHog client: %s", type(exc).__name__)
            _posthog_client = None
        finally:
            _client_initialized = True

        return _posthog_client


def _sanitize_value(value: Any) -> Any:
    """Recursively strip forbidden keys from nested dicts and lists."""
    if isinstance(value, dict):
        return {
            str(k): _sanitize_value(v)
            for k, v in value.items()
            if str(k).strip().lower() not in FORBIDDEN_KEYS
        }
    if isinstance(value, list):
        return [_sanitize_value(item) for item in value]
    return value


def _sanitize_properties(properties: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Strip forbidden keys and attach standard ChatPilot backend metadata."""
    cleaned: Dict[str, Any] = {}
    if isinstance(properties, dict):
        cleaned = _sanitize_value(properties)

    cleaned["product"] = "chatpilot_ai"
    cleaned["environment"] = settings.ENVIRONMENT
    cleaned["platform"] = "backend"
    return cleaned


def capture_event(
    distinct_id: Optional[str],
    event: str,
    properties: Optional[Dict[str, Any]] = None,
) -> None:
    """Safely capture a PostHog event with PII/secret stripping."""
    if not event:
        return

    client = _get_client()
    if client is None:
        return

    safe_distinct_id = str(distinct_id).strip() if distinct_id else "anonymous"
    if not safe_distinct_id:
        safe_distinct_id = "anonymous"

    safe_properties = _sanitize_properties(properties)
    try:
        client.capture(
            event,
            distinct_id=safe_distinct_id,
            properties=safe_properties,
        )
    except Exception as exc:
        logger.debug("PostHog capture_event failed for %s: %s", event, type(exc).__name__)


def shutdown_analytics() -> None:
    """Flush and shut down the PostHog client if initialized."""
    global _posthog_client, _client_initialized
    with _client_lock:
        client = _posthog_client
        _posthog_client = None
        _client_initialized = False

    if client is not None:
        try:
            client.shutdown()
        except Exception as exc:
            logger.debug("PostHog shutdown failed: %s", type(exc).__name__)
