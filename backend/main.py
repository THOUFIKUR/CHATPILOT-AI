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
        # Tracing IDs are correlation metadat...[truncated]