"""Desktop 发往 DAB 的模型 Prompt Cache TTL 策略。"""

from __future__ import annotations

from typing import Any

from app.config import config

DEFAULT_PROMPT_CACHE_TTL = "1h"
VALID_PROMPT_CACHE_TTLS = frozenset({"5m", "1h"})


def with_prompt_cache_ttl(extra: dict[str, Any], _model_key: str) -> dict[str, Any]:
    """附加用户选择的合法 TTL；DAB 仅在最终路由到支持时长的站点时消费。

    Desktop 的 ``auto``、``vision`` 等路由别名无法预知最终 Provider，因此不能
    在本层按模型名过滤，否则用户选择 5m 后别名请求仍会静默使用 DAB 默认 1h。
    """
    result = dict(extra)
    configured = config.prompt_cache_ttl
    result["prompt_cache_ttl"] = (
        configured if configured in VALID_PROMPT_CACHE_TTLS else DEFAULT_PROMPT_CACHE_TTL
    )
    return result
