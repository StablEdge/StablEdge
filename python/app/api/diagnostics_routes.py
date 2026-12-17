"""`/api/v1/diagnostics`：排障用的运行期开关。

目前只有模型请求记录：打开后每次调用把发往上游的完整请求与返回的用量写到宿主日志目录，
用于逐轮比对前缀与缓存命中。开关只在本进程有效，不落盘。
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel

from app.api._envelope import ApiEnvelope, ApiSuccess, ok
from app.llm.proxy.capture_switch import capture_dir, capture_enabled, env_forced, set_capture_enabled

router = APIRouter()


class LlmCaptureSnapshot(BaseModel):
    enabled: bool
    #: 环境变量强制打开时为 True，此时界面上的按钮关不掉记录。
    env_forced: bool
    directory: str


class LlmCaptureUpdate(BaseModel):
    enabled: bool


def _snapshot() -> LlmCaptureSnapshot:
    return LlmCaptureSnapshot(
        enabled=capture_enabled(), env_forced=env_forced(), directory=str(capture_dir().resolve())
    )


@router.get("/llm-capture", response_model=ApiEnvelope(LlmCaptureSnapshot))
async def get_llm_capture() -> ApiSuccess[LlmCaptureSnapshot]:
    return ok(_snapshot())


@router.put("/llm-capture", response_model=ApiEnvelope(LlmCaptureSnapshot))
async def update_llm_capture(req: LlmCaptureUpdate) -> ApiSuccess[LlmCaptureSnapshot]:
    set_capture_enabled(req.enabled)
    return ok(_snapshot())
