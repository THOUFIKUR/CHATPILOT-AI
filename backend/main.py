import sys
import os
import atexit
import logging

# Ensure backend directory is in sys.path
backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from posthog import Posthog
from posthog.integrations.asgi import PosthogASGIMiddleware
from database import initialize_default_data
from routers import (
    contacts, groups, conversations, memory, ai, replies, 
    importer, diagnostics, settings, webhooks, assistant, package_importer_router,
    parveen_router, auth, connectors, billing
)

logger = logging.getLogger(__name__)
_posthog_token = os.getenv("POSTHOG_PROJECT_TOKEN", "").strip()
_posthog_host = os.getenv("POSTHOG_HOST", "https://eu.i.posthog.com").strip()
posthog_client = None
if _posthog_token:
    posthog_client = Posthog(
        _posthog_token,
        host=_posthog_host,
        enable_exception_autocapture=False,
        debug=False,
    )
    atexit.register(posthog_client.shutdown)
else:
    logger.warning(
        "POSTHOG_PROJECT_TOKEN variable required by PostHog is missing or un-configured; "
        "server-side analytics events will be skipped."
    )

app = FastAPI(
    title="ChatPilot AI API",
    description="Backend service for Windows-first Personal WhatsApp AI Assistant",
    version="1.0.0"
)

# CORS configuration for desktop and web interfaces
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r".*",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

if posthog_client is not None:
    app.add_middleware(PosthogASGIMiddleware, client=posthog_client)

@app.middleware("http")
async def capture_api_failures(request: Request, call_next):
    response = await call_next(request)
    if posthog_client is not None and response.status_code >= 500 and request.url.path.startswith("/api/"):
        # Tracing IDs are correlation metadata only, never authentication.
        distinct_id = request.headers.get("x-posthog-distinct-id")
        if distinct_id:
            try:
                posthog_client.capture(
                    distinct_id=distinct_id,
                    event="chatpilot_api_request_failed",
                    properties={
                        "product": "chatpilot_ai",
                        "http_method": request.method,
                        "status_code": response.status_code,
                    },
                )
            except Exception:
                logger.debug("PostHog failure event could not be queued", exc_info=False)
    return response

# Include routers
app.include_router(contacts.router)
app.include_router(groups.router)
app.include_router(conversations.router)
app.include_router(memory.router)
app.include_router(ai.router)
app.include_router(replies.router)
app.include_router(importer.router)
app.include_router(diagnostics.router)
app.include_router(settings.router)
app.include_router(webhooks.router)
app.include_router(assistant.router)
app.include_router(package_importer_router.router)
app.include_router(parveen_router.router)
app.include_router(auth.router)
app.include_router(connectors.router)
app.include_router(billing.router)
app.include_router(billing.alias_router)

@app.on_event("startup")
async def on_startup():
    initialize_default_data()

@app.get("/api/health")
async def health_check():
    db_status = "connected"
    try:
        from database import get_supabase
        get_supabase()
    except Exception:
        db_status = "unavailable"

    return {
        "status": "healthy" if db_status == "connected" else "degraded",
        "app": "ChatPilot AI",
        "version": "1.0.0",
        "services": {
            "database": db_status,
            "ai_providers": ["Groq", "Gemini", "OpenRouter"],
            "bridge": "ready"
        }
    }

@app.get("/")
async def root():
    return {"message": "ChatPilot AI API is running"}

if __name__ == "__main__":
    uvicorn.run("main:app", host="127.0.0.1", port=8000, reload=True)
