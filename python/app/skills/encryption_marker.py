"""加密（sealed）企业 Skill 的 Tool Result marker 生成。

协议见后端的「加密 Skill-Tool 标记协议」：Desktop 对 sealed
Skill 的 `load/read_section/list_files/read_file` 不返回正文，而是返回

    STABLEDGE_ENCRYPTION_SKILL_V1:<base64url(JCS payload)>

DAB 在请求 Model Hub 前用真实片段替换。这里只负责"生成一枚 DAB 能严格解析的 marker"，
规则与 DAB `encryption_skills/marker.py` 逐条对拍：

- payload 是 RFC 8785 JCS；字段只有 str / int，`json.dumps(sort_keys=True,
  separators=(",", ":"), ensure_ascii=False)` 的输出即 JCS；
- base64url 无 padding；UUID 小写规范形式；总长 ≤ 2048 字节；
- 字段集合封闭：`load` 不带任何切片参数；`read_section` 只有 `section_id`（+ `offset`/`limit`，
  仅 > 0 时写）；`read_file` 只有 `relative_path`（+ `offset`/`limit`）；`list_files` 只有 `page`
  （仅 > 1 时写）。DAB 对缺省值与工具入参做"任一为 None 即跳过"的一致性比对，因此 0/1
  缺省一律不写，避免模型入参缺省与 marker 显式值互相不一致。
- `skill_request_ref_uuid` 每个 Tool Use 一枚新随机 UUIDv4；同一 `tool_call_id` 的重试复用
  同一枚（进程内 LRU），否则 DAB 会把重试当成新片段重新落锚点。
"""

from __future__ import annotations

import base64
import json
import threading
import uuid
from collections import OrderedDict
from pathlib import PurePosixPath
from typing import Final

from app.hooks.boundary import guard_not_in_hook

MARKER_PREFIX: Final = "STABLEDGE_ENCRYPTION_SKILL_V1:"
MARKER_TYPE: Final = "stabledge.encryption_skill"
MARKER_VERSION: Final = 1
MARKER_MAX_BYTES: Final = 2048

ACTION_LOAD: Final = "load"
ACTION_READ_SECTION: Final = "read_section"
ACTION_LIST_FILES: Final = "list_files"
ACTION_READ_FILE: Final = "read_file"
MARKER_ACTIONS: Final = frozenset({ACTION_LOAD, ACTION_READ_SECTION, ACTION_LIST_FILES, ACTION_READ_FILE})

MAX_SECTION_ID_CHARS: Final = 256
MAX_RELATIVE_PATH_CHARS: Final = 512

_REF_CACHE_MAX: Final = 4096


class MarkerBuildError(ValueError):
    """marker 入参不满足 api/03 的封闭字段规则；调用方原样回给模型，不落 marker。"""


def normalize_relative_path(raw: str) -> str:
    """与 DAB `encryption_skills/paths.normalize_relative_path` 同规则的相对路径规范化。"""
    text = (raw or "").strip().replace("\\", "/")
    if not text or len(text) > MAX_RELATIVE_PATH_CHARS:
        raise MarkerBuildError("relative_path is empty or too long")
    candidate = PurePosixPath(text)
    parts = candidate.parts
    if candidate.is_absolute() or text.startswith("~") or ":" in parts[0]:
        raise MarkerBuildError("relative_path must be relative to the Skill directory")
    if any(part in {"..", "."} or "\x00" in part for part in parts):
        raise MarkerBuildError("relative_path may not traverse directories")
    return candidate.as_posix()


def _canonical_uuid(value: str, field: str) -> str:
    try:
        parsed = uuid.UUID(str(value).strip())
    except (ValueError, AttributeError, TypeError) as exc:
        raise MarkerBuildError(f"{field} must be a UUID") from exc
    return str(parsed)


class RequestRefAllocator:
    """`tool_call_id -> skill_request_ref_uuid` 的进程内 LRU；同一 Tool Use 重试复用同一 ref。"""

    def __init__(self, capacity: int = _REF_CACHE_MAX) -> None:
        self._capacity = capacity
        self._refs: OrderedDict[str, str] = OrderedDict()
        self._lock = threading.Lock()

    def allocate(self, tool_call_id: str | None) -> str:
        guard_not_in_hook("skill_request_ref_uuid")
        if not tool_call_id:
            return str(uuid.uuid4())
        with self._lock:
            existing = self._refs.get(tool_call_id)
            if existing is not None:
                self._refs.move_to_end(tool_call_id)
                return existing
            ref = str(uuid.uuid4())
            self._refs[tool_call_id] = ref
            while len(self._refs) > self._capacity:
                self._refs.popitem(last=False)
            return ref

    def clear(self) -> None:
        with self._lock:
            self._refs.clear()


_default_allocator = RequestRefAllocator()


def build_marker_payload(
    *,
    skill_uuid: str,
    version_uuid: str,
    action: str,
    skill_request_ref_uuid: str,
    section_id: str | None = None,
    relative_path: str | None = None,
    offset: int = 0,
    limit: int = 0,
    page: int = 1,
) -> dict[str, str | int]:
    """按 action 组装封闭字段集合的 payload（未编码）。"""
    if action not in MARKER_ACTIONS:
        raise MarkerBuildError(f"action '{action}' cannot be delivered through a marker")
    payload: dict[str, str | int] = {
        "type": MARKER_TYPE,
        "version": MARKER_VERSION,
        "skill_request_ref_uuid": _canonical_uuid(skill_request_ref_uuid, "skill_request_ref_uuid"),
        "skill_uuid": _canonical_uuid(skill_uuid, "skill_uuid"),
        "version_uuid": _canonical_uuid(version_uuid, "version_uuid"),
        "action": action,
    }
    if action == ACTION_READ_SECTION:
        cleaned = (section_id or "").strip()
        if not cleaned or len(cleaned) > MAX_SECTION_ID_CHARS:
            raise MarkerBuildError("read_section requires a section_id (<= 256 chars)")
        payload["section_id"] = cleaned
        _put_slice(payload, offset, limit)
    elif action == ACTION_READ_FILE:
        payload["relative_path"] = normalize_relative_path(relative_path or "")
        _put_slice(payload, offset, limit)
    elif action == ACTION_LIST_FILES:
        if page < 1:
            raise MarkerBuildError("page must be >= 1")
        if page > 1:
            payload["page"] = int(page)
    return payload


def _put_slice(payload: dict[str, str | int], offset: int, limit: int) -> None:
    if offset < 0 or limit < 0:
        raise MarkerBuildError("offset/limit must be >= 0")
    if offset > 0:
        payload["offset"] = int(offset)
    if limit > 0:
        payload["limit"] = int(limit)


def encode_marker(payload: dict[str, str | int]) -> str:
    """JCS + base64url(no pad) + 前缀；超过 2048 字节视为入参非法。"""
    canonical = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    encoded = base64.urlsafe_b64encode(canonical).rstrip(b"=").decode("ascii")
    marker = MARKER_PREFIX + encoded
    if len(marker.encode("utf-8")) > MARKER_MAX_BYTES:
        raise MarkerBuildError("marker exceeds 2048 bytes")
    return marker


def build_marker(
    *,
    skill_uuid: str,
    version_uuid: str,
    action: str,
    tool_call_id: str | None,
    section_id: str | None = None,
    relative_path: str | None = None,
    offset: int = 0,
    limit: int = 0,
    page: int = 1,
    allocator: RequestRefAllocator | None = None,
) -> str:
    """为一次 sealed Skill Tool Use 生成 marker 字符串。"""
    guard_not_in_hook("encryption marker")
    ref = (allocator or _default_allocator).allocate(tool_call_id)
    payload = build_marker_payload(
        skill_uuid=skill_uuid,
        version_uuid=version_uuid,
        action=action,
        skill_request_ref_uuid=ref,
        section_id=section_id,
        relative_path=relative_path,
        offset=offset,
        limit=limit,
        page=page,
    )
    return encode_marker(payload)


def decode_marker(marker: str) -> dict[str, object]:
    """测试/诊断用：把 marker 解回 payload（不做 DAB 侧的严格校验）。"""
    if not marker.startswith(MARKER_PREFIX):
        raise MarkerBuildError("marker prefix is missing")
    encoded = marker[len(MARKER_PREFIX) :]
    raw = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    return json.loads(raw)


__all__ = [
    "ACTION_LIST_FILES",
    "ACTION_LOAD",
    "ACTION_READ_FILE",
    "ACTION_READ_SECTION",
    "MARKER_ACTIONS",
    "MARKER_MAX_BYTES",
    "MARKER_PREFIX",
    "MARKER_TYPE",
    "MARKER_VERSION",
    "MarkerBuildError",
    "RequestRefAllocator",
    "build_marker",
    "build_marker_payload",
    "decode_marker",
    "encode_marker",
    "normalize_relative_path",
]
