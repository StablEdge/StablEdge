"""agent 节点一次模型调用的缓存会话 ID（Definition 方案第五期）。"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from app.agent.context.cache_boundary import CacheSnapshot, cache_namespace_fingerprint
from app.llm.proxy.context import current_request_purpose

#: 子图 state 里子代理稳定的缓存会话 ID（delegate 在 ``isolated_llm_child_context`` 里取得）。
SUBAGENT_CACHE_NAMESPACE_KEY = "subagent_cache_namespace"


def request_cache_namespace(state: Mapping[str, Any], snapshot: CacheSnapshot, *, base: str) -> str:
    """独立子代理的 epoch 与快照随子图 state（operator 还随实例记忆）走，会话 ID 必须稳定：
    researcher 每次 run 一个，operator 按实例 + 模型 + 规则固定，reset 后 epoch 接着实例的代次往上走。
    其余隔离调用（团队成员、fork skill 等）不留存 epoch 与快照，按整份快照的指纹各用一个 ID。
    """
    stable = state.get(SUBAGENT_CACHE_NAMESPACE_KEY)
    if isinstance(stable, str) and stable:
        return stable
    if current_request_purpose.get() is not None:
        return f"{base}:cache:{cache_namespace_fingerprint(snapshot)[7:]}"
    return base
