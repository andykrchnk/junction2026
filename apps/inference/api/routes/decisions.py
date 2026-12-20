from adapters.mlx import DecisionFailure, InvalidDecision
from fastapi import APIRouter, HTTPException, Request
from pydantic import ValidationError
from schemas.decisions import DecisionInput
from services.decisions import DecisionBusy

router = APIRouter()


@router.get("/v1/decisions")
async def availability(request: Request):
    return {"ready": request.app.state.decide is not None}


@router.post("/v1/decisions")
async def decisions(request: Request):
    decide = request.app.state.decide
    if decide is None:
        raise HTTPException(503, "Local decisions unavailable")
    try:
        body = DecisionInput.model_validate_json(await request.body())
    except ValidationError:
        # Keep drawing data out of validation responses.
        raise HTTPException(422, "Invalid decision request") from None
    try:
        return await decide(body)
    except DecisionBusy as error:
        raise HTTPException(503, "Decision model busy", headers={"Retry-After": "1"}) from error
    except InvalidDecision as error:
        raise HTTPException(422, str(error)) from error
    except DecisionFailure as error:
        raise HTTPException(502, str(error)) from error
