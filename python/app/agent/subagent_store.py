"""Host-backed repository for reusable operator subagents."""

from __future__ import annotations

import uuid
from typing import Any

from app.agent.context.config import TOKEN_ESTIMATE_STATE_KEY
from app.agent.runtime.constants import CHECKPOINT_SCHEMA_KEY, CHECKPOINT_SCHEMA_VERSION
from app.agent.runtime.message_codec import decode_messages, encode_messages
from app.config import config
from app.security_proxy import RustSecurityProxy

#: 本进程的 epoch：拼在租约 run_id 前（``<epoch>|<worker_id>``），每次请求都带上。
#: 宿主据此释放不属于当前进程的租约——进程崩溃或重启后，旧进程的子代理已不在跑，
#: 不释放就会在列表里「假活」到租约过期（2 小时），reset 也被拒。
PROCESS_EPOCH = uuid.uuid4().hex
#: 与宿主 ``subagent_state::RUN_OWNER_SEPARATOR`` 一致。
RUN_OWNER_SEPARATOR = "|"


def owned_run_id(run_id: str) -> str:
    """带上本进程 epoch 的租约 run_id；调用方始终传 worker_id。"""
    return f"{PROCESS_EPOCH}{RUN_OWNER_SEPARATOR}{run_id}"


_PERSISTED_STATE_KEYS = (
    "tool_results",
    "active_skills",
    "invoked_skills",
    "iteration",
    "max_iterations",
    "model_config",
    "last_api_usage",
    "last_usage_message_index",
    "compact_failure_count",
    "cache_epoch",
    # 会话 ID 按实例稳定之后，上次快照是下一轮判断缓存边界与前缀漂移的基线。
    "cache_snapshot",
    # 模型在实例历史里已看到的 head 取值：下一轮任务消息只写变化的键。
    "definition_seen",
    "definition_head_values",
    "structure_fingerprint",
    "scope_fingerprint",
    "model_config_fingerprint",
    "context_token_estimate",
    # 字符估算的校准比例：实例跨 run 沿用，不用每次从默认值重新收敛。
    TOKEN_ESTIMATE_STATE_KEY,
    "project_agent_instructions",
    "project_agent_instructions_fingerprint",
    "project_agent_instructions_source",
    "project_instructions_snapshot",
    "project_instruction_active_snapshots",
    "project_instruction_active_bundle_fingerprint",
    "project_instruction_index",
    "project_instruction_index_revision",
    "project_instruction_index_complete",
    "project_instruction_refresh_count",
    "project_instruction_shell_working_directories",
)


def encode_checkpoint(state: dict[str, Any]) -> dict[str, Any]:
    # 消息走 se.msg/1（与旧版 messages_to_dict 形状一致）；版本键不进白名单，旧版本读到会忽略。
    encoded: dict[str, Any] = {CHECKPOINT_SCHEMA_KEY: CHECKPOINT_SCHEMA_VERSION}
    encoded.update({key: state.get(key) for key in _PERSISTED_STATE_KEYS if key in state})
    encoded["messages"] = encode_messages(state.get("messages") or [])
    return encoded


def restore_instance_state(instance: dict[str, Any]) -> dict[str, Any]:
    """acquire 返回的实例记忆。

    reset 会删掉检查点并把实例的 cache_epoch 加一（代次）：会话 ID 不变，新历史必须接着这个
    代次往上走，否则会回到 epoch 1 撞上旧历史登记过的前缀。
    """
    state = decode_checkpoint(instance.get("state"))
    try:
        generation = max(1, int(instance.get("cache_epoch") or 1))
    except (TypeError, ValueError):
        generation = 1
    try:
        restored = max(1, int(state.get("cache_epoch") or 1))
    except (TypeError, ValueError):
        restored = 1
    if state or generation > 1:
        state["cache_epoch"] = max(generation, restored)
    return state


def decode_checkpoint(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        return {}
    decoded = {key: payload.get(key) for key in _PERSISTED_STATE_KEYS if key in payload}
    raw_messages = payload.get("messages")
    if isinstance(raw_messages, list):
        decoded["messages"] = decode_messages(raw_messages)
    return decoded


class SubagentStore:
    def __init__(self) -> None:
        self._proxy = RustSecurityProxy(config.rust_security_url)

    async def _call(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await self._proxy.subagent_state({**payload, "owner_epoch": PROCESS_EPOCH})

    async def list(self, parent_thread_id: str) -> list[dict[str, Any]]:
        response = await self._call({"action": "list", "parent_thread_id": parent_thread_id})
        return [dict(item) for item in response.get("instances") or [] if isinstance(item, dict)]

    async def acquire(
        self,
        *,
        parent_thread_id: str,
        instance_id: str,
        agent_name: str,
        capability: str,
        child_thread_id: str,
        run_id: str,
        model_key: str,
        rules_fingerprint: str,
    ) -> dict[str, Any]:
        response = await self._call(
            {
                "action": "acquire",
                "parent_thread_id": parent_thread_id,
                "instance_id": instance_id,
                "agent_name": agent_name,
                "capability": capability,
                "child_thread_id": child_thread_id,
                "run_id": owned_run_id(run_id),
                "model_key": model_key,
                "rules_fingerprint": rules_fingerprint,
            }
        )
        return dict(response.get("instance") or {})

    async def commit(
        self,
        *,
        parent_thread_id: str,
        instance_id: str,
        run_id: str,
        expected_revision: int,
        state: dict[str, Any],
        routing: dict[str, Any],
        model_key: str,
        rules_fingerprint: str,
    ) -> dict[str, Any]:
        response = await self._call(
            {
                "action": "commit",
                "parent_thread_id": parent_thread_id,
                "instance_id": instance_id,
                "run_id": owned_run_id(run_id),
                "expected_revision": expected_revision,
                "state": encode_checkpoint(state),
                "routing": routing,
                "model_key": model_key,
                "rules_fingerprint": rules_fingerprint,
                "cache_epoch": max(1, int(state.get("cache_epoch", 1))),
                "structure_fingerprint": str(state.get("structure_fingerprint") or ""),
            }
        )
        return dict(response.get("instance") or {})

    async def release(
        self,
        *,
        parent_thread_id: str,
        instance_id: str,
        run_id: str,
    ) -> None:
        await self._call(
            {
                "action": "release",
                "parent_thread_id": parent_thread_id,
                "instance_id": instance_id,
                "run_id": owned_run_id(run_id),
            }
        )

    async def reset(self, *, parent_thread_id: str, instance_id: str) -> dict[str, Any]:
        response = await self._call(
            {
                "action": "reset",
                "parent_thread_id": parent_thread_id,
                "instance_id": instance_id,
            }
        )
        return dict(response.get("instance") or {})
