"""Read/terminal lifecycle endpoints for durable Harness tasks."""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from app.agent.context.harness_store import (
    HarnessRevisionConflict,
    load_active,
    mark_lifecycle,
    public_snapshot,
)
from app.config import config
from app.llm.proxy.errors import CATEGORY_HARNESS_STALE, conflict_detail

router = APIRouter()


class AbandonHarnessRequest(BaseModel):
    thread_id: str = Field(min_length=1)
    plan_id: str = Field(min_length=1)
    revision: int = Field(ge=1)


@router.get("/harness/active/{thread_id}")
async def get_active_harness(thread_id: str):
    if not config.harness_resume_enabled:
        return {"success": True, "data": None}
    return {"success": True, "data": public_snapshot(load_active(thread_id))}


@router.post("/harness/abandon")
async def abandon_harness(req: AbandonHarnessRequest):
    try:
        snapshot = mark_lifecycle(
            thread_id=req.thread_id,
            plan_id=req.plan_id,
            lifecycle="abandoned",
            expected_revision=req.revision,
        )
    except HarnessRevisionConflict as exc:
        raise HTTPException(
            status_code=409,
            detail=conflict_detail(str(exc), category=CATEGORY_HARNESS_STALE),
        ) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"success": True, "data": public_snapshot(snapshot)}
