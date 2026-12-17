"""兜底模型链：`GET/PUT /api/v1/settings/fallback-models`。

与 ``settings_routes`` 同挂在 settings 域，单独成文件是因为后者已超行数上限。sidecar 只记内存：
真源在前端持久化的 modelStore，sidecar 就绪 / 用户修改时整表推送。这里不按可用清单校验
——清单会随账号变化，失效的 key 在切换时被 ``select_fallback_model`` 跳过，不必让保存失败。
"""

from __future__ import annotations

from fastapi import APIRouter
from pydantic import BaseModel, Field

from app.agent.model_failover import fallback_chain_store
from app.agent.model_failover_constants import MAX_FALLBACK_CHAIN_LENGTH
from app.api._envelope import ApiEnvelope, ApiError, ApiSuccess, err, ok
from app.llm.model_key import require_concrete_model_key

router = APIRouter()

FALLBACK_MODELS_PATH = "/fallback-models"


class FallbackModels(BaseModel):
    """有序的兜底模型链；越靠前越先尝试。"""

    models: list[str] = Field(default_factory=list, max_length=MAX_FALLBACK_CHAIN_LENGTH)


@router.get(FALLBACK_MODELS_PATH, response_model=ApiEnvelope(FallbackModels))
async def get_fallback_models() -> ApiSuccess[FallbackModels]:
    return ok(FallbackModels(models=fallback_chain_store.get()))


@router.put(FALLBACK_MODELS_PATH, response_model=ApiEnvelope(FallbackModels))
async def update_fallback_models(req: FallbackModels) -> ApiSuccess[FallbackModels] | ApiError:
    """整表替换兜底链；任一 key 不是具体模型 key 时整表拒绝，不做部分写入。"""
    concrete: list[str] = []
    for key in req.models:
        try:
            concrete.append(require_concrete_model_key(key))
        except ValueError as exc:
            return err(str(exc))
    return ok(FallbackModels(models=fallback_chain_store.set(concrete)))
