"""空闲子代理实例落库（方案 5e「空闲实例持久化」）。

内存里的空闲实例（``registry._idle``）是续跑的主路径；这里另外经宿主 ``/secure/subagent-idle`` 把它落到
user.db，应用重启后主 Agent 追问或用户续聊时按需从库里重建。续跑模板是 ``delegate_run.SubagentRun``，
本包不导入 tools：模板与 JSON 的互转由调用方经 :func:`set_codec` 注入。

- 落库：``lifecycle._park`` 后调 :func:`save`；同一实例再次交付时覆盖。模板编码后整体 zlib 压缩、base64
  装进信封 ``{codec, report_id, data}``；报告全文不落库，宿主 get 时按信封里的 ``report_id`` 从报告文件读回
  ``report_content``。压缩后仍超过上限只留内存。
- 删库：实例被回收（过期、重置、对话关闭）时 ``registry._forget`` 调 :func:`forget`。
- 重建：内存里找不到时 :func:`ensure_loaded` 按 worker_id 或实例线程查库、解码后挂回空闲。
  续跑中途应用退出时库里还是上一轮交付的样子，重启后从上一轮接着续。
- 失败都只记日志：落库是锦上添花，读写失败时退回「重启即不可续聊」。
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import time
import zlib
from collections.abc import Callable
from typing import Any

from app.agent.subagent_runtime import registry
from app.agent.subagent_runtime.constants import (
    IDLE_INSTANCE_TTL_SECONDS,
    SUBAGENT_IDLE_CODEC,
    SUBAGENT_IDLE_PAYLOAD_MAX_BYTES,
)
from app.agent.subagent_runtime.registry import IdleInstance

logger = logging.getLogger(__name__)

ACTION_SAVE = "save"
ACTION_LIST = "list"
ACTION_GET = "get"
ACTION_DELETE = "delete"
MS_PER_SECOND = 1000
#: 实例元数据里的报告键（信封里明文带一份给宿主读报告）与宿主读回的报告全文。
REPORT_ID_KEY = "report_id"
REPORT_CONTENT_KEY = "report_content"

#: 模板 → 可落库的 dict（不可落库时返回 None）。
Encoder = Callable[[Any], dict[str, Any] | None]
#: 落库的 dict → 模板（缺依赖、预设已删等重建不了时返回 None）。
Decoder = Callable[[dict[str, Any]], Any]

_codec: tuple[Encoder, Decoder] | None = None
_pending: set[asyncio.Task] = set()


def set_codec(encode: Encoder, decode: Decoder) -> None:
    global _codec
    _codec = (encode, decode)


async def _post(payload: dict[str, Any]) -> dict[str, Any]:
    from app.config import config as app_config
    from app.security_proxy import RustSecurityProxy

    return await RustSecurityProxy(app_config.rust_security_url).subagent_idle(payload)


def pack(payload: dict[str, Any]) -> dict[str, Any]:
    """压缩成落库信封。"""
    raw = json.dumps(payload, ensure_ascii=False).encode()
    return {
        "codec": SUBAGENT_IDLE_CODEC,
        REPORT_ID_KEY: str(payload.get(REPORT_ID_KEY) or ""),
        "data": base64.b64encode(zlib.compress(raw)).decode("ascii"),
    }


def unpack(stored: Any) -> dict[str, Any] | None:
    """解开落库信封；不认识的格式返回 None。"""
    if not isinstance(stored, dict) or stored.get("codec") != SUBAGENT_IDLE_CODEC:
        return None
    try:
        payload = json.loads(zlib.decompress(base64.b64decode(str(stored.get("data") or ""))))
    except (ValueError, zlib.error):
        return None
    return payload if isinstance(payload, dict) else None


def _encode(idle: IdleInstance) -> dict[str, Any] | None:
    if _codec is None:
        return None
    try:
        payload = _codec[0](idle.template)
    except Exception:
        logger.exception("encode idle subagent failed")
        return None
    if payload is None:
        return None
    payload = {
        **payload,
        "parent_thread_id": idle.parent_thread_id,
        "instance_thread_id": idle.instance_thread_id,
        "worker_id": idle.worker_id,
        "name": idle.name,
        "title": idle.title,
        "dialog": idle.dialog,
        "interactive": idle.interactive,
    }
    try:
        packed = pack(payload)
    except (TypeError, ValueError):
        logger.warning("idle subagent payload is not JSON serializable; kept in memory only")
        return None
    size = len(packed["data"])
    if size > SUBAGENT_IDLE_PAYLOAD_MAX_BYTES:
        logger.info("idle subagent payload %d bytes over limit after compression; kept in memory only", size)
        return None
    return packed


async def save(idle: IdleInstance) -> bool:
    """把刚挂起的空闲实例落库；返回是否写成。"""
    # 压缩几 MB 的记忆要几十毫秒，不占事件循环。
    payload = await asyncio.to_thread(_encode, idle)
    if payload is None:
        return False
    try:
        await _post(
            {
                "action": ACTION_SAVE,
                "parent_thread_id": idle.parent_thread_id,
                "instance_thread_id": idle.instance_thread_id,
                "worker_ids": registry.worker_ids_of(idle.parent_thread_id, idle.instance_thread_id),
                "payload": payload,
                "idle_since_ms": int(idle.idle_since * MS_PER_SECOND),
            }
        )
    except Exception as error:
        logger.warning("save idle subagent failed: %s", type(error).__name__)
        return False
    return True


async def _delete(parent_thread_id: str, instance_thread_id: str) -> None:
    try:
        await _post(
            {"action": ACTION_DELETE, "parent_thread_id": parent_thread_id, "instance_thread_id": instance_thread_id}
        )
    except Exception as error:
        logger.debug("delete idle subagent failed: %s", type(error).__name__)


def forget(idle: IdleInstance) -> None:
    """回收钩子（同步）：在事件循环里异步删库；没有循环时跳过（宿主按 2 小时过期兜底）。"""
    try:
        task = asyncio.get_running_loop().create_task(_delete(idle.parent_thread_id, idle.instance_thread_id))
    except RuntimeError:
        return
    _pending.add(task)
    task.add_done_callback(_pending.discard)


def _match(items: list[Any], key: str) -> dict[str, Any] | None:
    for item in items:
        if not isinstance(item, dict):
            continue
        if item.get("instance_thread_id") == key or key in (item.get("worker_ids") or []):
            return item
    return None


async def ensure_loaded(parent_thread_id: str, key: str) -> bool:
    """内存里没有这个实例时从库里重建并挂回空闲；返回内存里现在是否有它。"""
    if registry.find_idle(parent_thread_id, key) is not None:
        return True
    if _codec is None or registry.resolve_live(parent_thread_id, key) or registry.reserved(parent_thread_id, key):
        return False
    try:
        listed = await _post({"action": ACTION_LIST, "parent_thread_id": parent_thread_id})
        item = _match(list(listed.get("instances") or []), key)
        if item is None:
            return False
        instance_thread_id = str(item.get("instance_thread_id") or "")
        got = await _post(
            {"action": ACTION_GET, "parent_thread_id": parent_thread_id, "instance_thread_id": instance_thread_id}
        )
    except Exception as error:
        logger.warning("load idle subagent failed: %s", type(error).__name__)
        return False
    row = got.get("instance")
    payload = unpack(row.get("payload")) if isinstance(row, dict) else None
    if payload is not None:
        payload[REPORT_CONTENT_KEY] = row.get(REPORT_CONTENT_KEY)
    idle_since = float(item.get("idle_since_ms") or 0) / MS_PER_SECOND
    if idle_since < time.time() - IDLE_INSTANCE_TTL_SECONDS:
        return False
    if payload is None:
        await _delete(parent_thread_id, instance_thread_id)
        return False
    # 等待期间另一路可能已经重建或续上了。
    if registry.find_idle(parent_thread_id, key) is not None:
        return True
    if registry.resolve_live(parent_thread_id, key) or registry.reserved(parent_thread_id, key):
        return False
    try:
        template = _codec[1](payload)
    except Exception:
        logger.exception("decode idle subagent failed")
        template = None
    if template is None:
        await _delete(parent_thread_id, instance_thread_id)
        return False
    idle = IdleInstance(
        parent_thread_id=parent_thread_id,
        instance_thread_id=instance_thread_id,
        worker_id=str(payload.get("worker_id") or ""),
        name=str(payload.get("name") or ""),
        title=str(payload.get("title") or ""),
        dialog=bool(payload.get("dialog")),
        interactive=bool(payload.get("interactive")),
        template=template,
        idle_since=idle_since,
    )
    registry.adopt(idle, [str(worker) for worker in item.get("worker_ids") or []])
    logger.info("idle subagent restored from store instance=%s", instance_thread_id)
    return True


registry.add_forget_hook(forget)


def reset_for_tests() -> None:
    global _codec
    _codec = None
    _pending.clear()
