"""Authenticated inference API and process-scoped inference resources."""

import asyncio
from contextlib import asynccontextmanager

from config import Settings
from fastapi import FastAPI
from middleware.authentication import AuthenticationMiddleware
from routes import decisions, geometry, health, ocr
from services.decisions import decision_runtime


@asynccontextmanager
async def lifespan(app):
    app.state.settings = Settings.load()
    app.state.capacity = asyncio.Semaphore(app.state.settings.concurrency)
    async with decision_runtime(app.state.settings.decision_model_path) as decide:
        app.state.decide = decide
        yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
for module in (health, geometry, ocr, decisions):
    app.include_router(module.router)
application = AuthenticationMiddleware(app)
