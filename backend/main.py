import sys
import os

# Ensure backend directory is in sys.path
backend_dir = os.path.dirname(os.path.abspath(__file__))
if backend_dir not in sys.path:
    sys.path.insert(0, backend_dir)

import jwt
import uvicorn
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from database import initialize_default_data
from services.analytics_service import capture_event, shutdown_analytics
from routers import (
    contacts, groups, conversations, memory, ai, replies, 
    importer, diagnostics, settings, webhooks, assistant, package_importer_router,
    parveen_router, auth, connectors, billing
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


def _extract_distinct_id(request: Request) -> str:
    """Safely extract PostHog distinct_id from header or unverified JWT sub claim."""
    header_id = (request.headers.get("x-posthog-distinct-id") or "").strip()
    if header_id:
        return header_id

    auth_header = (request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        token = auth_header[7:].strip()
        if token:
            try:
                payload = jwt.decode(
                    token,
                    options={"verify_signature": False, "verify_exp": False},
                )
                sub = payload.get("sub") if isinstance(payload, dict) else None
                if isinstance(sub, str) and sub.strip():
                    return sub.strip()
            except Exception:
                pass

    return "anonymous"


@app.middleware("http")
async def posthog_failure_middleware(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception as exc:
        capture_event(
            _extract_distinct_id(request),
            "api_request_failed",
            {
                "path": request.url.path,
                "method": request.method,
                "status_code": 500,
                "error_type": type(exc).__name__,
            },
        )
        raise

    if response.status_code >= 400:
        error_type = (
            "http_client_error" if response.status_code < 500 else "http_server_error"
        )
        capture_event(
            _extract_distinct_id(request),
            "api_request_failed",
            {
                "path": request.url.path,
                "method": request.method,
                "status_code": response.status_code,
                "error_type": error_type,
            },
        )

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

@app.on_event("shutdown")
async def on_shutdown():
    shutdown_analytics()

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
