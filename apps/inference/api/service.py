"""Authenticated inference API and process-scoped inference resources."""

import asyncio
import hmac
from contextlib import asynccontextmanager

from config import Settings
from decision_service import decision_runtime
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from routes import MAX_BYTES, router


@asynccontextmanager
async def lifespan(app):
    app.state.settings = Settings.load()
    app.state.capacity = asyncio.Semaphore(app.state.settings.concurrency)
    async with decision_runtime(app.state.settings.decision_model_path) as decide:
        app.state.decide = decide
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class Boundary:
    """Authenticate and limit actual body bytes before multipart parsing/spooling."""

    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/v1/"):
            return await self.application(scope, receive, send)
        headers = dict(scope["headers"])
        expected = self.application.state.settings.api_key.encode()
        if not hmac.compare_digest(headers.get(b"x-api-key", b""), expected):
            return await JSONResponse({"detail": "Invalid API key"}, 401)(scope, receive, send)
        if scope["method"] == "POST":
            data = bytearray()
            while True:
                event = await receive()
                if event["type"] == "http.disconnect":
                    return
                data.extend(event.get("body", b""))
                if len(data) > MAX_BYTES + 1024 * 1024:
                    return await JSONResponse({"detail": "Upload too large"}, 413)(
                        scope, receive, send
                    )
                if not event.get("more_body"):
                    break
            delivered = False

            async def replay():
                nonlocal delivered
                if not delivered:
                    delivered = True
                    return {
                        "type": "http.request",
                        "body": bytes(data),
                        "more_body": False,
                    }
                return await receive()

            return await self.application(scope, replay, send)
        return await self.application(scope, receive, send)


app.include_router(router)
application = Boundary(app)
